import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { documentOutline } from '../ui/documentOutline.js'

const scratch = await mkdtemp(join(tmpdir(), 'chert-data-'))
const root = join(scratch, '车身控制')
const profile = join(scratch, 'profile')
const output = resolve('artifacts/r125c/screens')
const config = process.argv.includes('--config')
const sources = resolve(process.env.CHERT_TEST_PACKS ?? 'artifacts/r125packs/offline')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page, editor
const button = name => page.getByRole('button', { name, exact: true })
const press = key => page.keyboard.press(key)
const shot = name => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
const tree = name => page.getByRole('group', { name: '项目文件', exact: true }).getByRole('button', { name, exact: true })
const status = label => page.locator('.compilation-status').filter({ hasText: label }).first().waitFor()
const finding = severity => page.locator('.cm-chert-diagnostic[data-severity="' + severity + '"]').first()
const waitText = text => page.waitForFunction(text => Array.from(document.querySelectorAll('.code-host .cm-content .cm-line'))
  .map(line => line.textContent).join('\n').includes(text), text)
const choice = label => page.getByRole('option', { name: label, exact: true })
async function launch(project, path, expected) {
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, project, path] })
  await app.evaluate(() => {
    const threads = process.getBuiltinModule('node:worker_threads')
    globalThis.dataThreads = { created: 0, running: 0 }
    threads.Worker = class extends threads.Worker {
      constructor(file, options) {
        super(file, options)
        if (String(file).endsWith('dataWorker.cjs')) {
          globalThis.dataThreads.created++
          globalThis.dataThreads.running++
          this.once('exit', () => globalThis.dataThreads.running--)
        }
      }
    }
  })
  page = await app.firstWindow()
  page.on('pageerror', reason => { errors.push(reason.stack); console.log(reason.stack) })
  page.setDefaultTimeout(13000)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setBounds({ width: 1460, height: 900, x: -3500, y: 50 })
  })
  editor = page.locator('.code-host .cm-content').first()
  await waitText(expected)
}
async function install(language, name) {
  await button('工作台设置').click()
  await page.getByRole('tab', { name: '语言工具', exact: true }).click()
  await page.locator('#language-directory').getByRole('button', { name: language, exact: true }).click()
  const box = page.locator('.support-box[aria-label="' + name + ' 语言工具"]')
  const installer = language === 'JSON' ? box : page.locator('.package-box')
  if (process.argv.includes('--online')) await installer.getByRole('button', { name: /安装并启用|安装语言包/ }).click()
  else {
    await app.evaluate(({ dialog }, sources) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sources] })
    }, sources)
    await installer.getByRole('button', { name: /离线安装/ }).click()
  }
  await box.getByRole('switch', { name: name + ' 服务' }).waitFor({ timeout: 45000 })
  if (language === 'TOML') {
    const schema = box.getByRole('switch', { name: /TOML Schema/ })
    assert.equal(await schema.getAttribute('aria-checked'), 'false')
    await schema.click()
  }
  await button('完成').click()
  console.log(language, '安装成功')
}
const markup = '<Vehicle xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="Vehicle.xsd">'
const sample = markup + '\n  <Speed>12</Speed>\n</Vehicle>'
async function edit(value) {
  await editor.click()
  await press('Control+a')
  await page.keyboard.insertText(value)
}
const workers = () => app.evaluate(() => globalThis.dataThreads)
const suggestion = label => page.locator('.cm-completionLabel').filter({ hasText: label }).first()
async function checkStructure(label) {
  await button('当前文件大纲').click()
  await choice(label).first().waitFor()
  await press('Escape')
  await page.locator('.cm-foldGutter .fold-marker.is-expanded').first().click({ force: true })
  await page.locator('.cm-foldPlaceholder').first().click()
}

async function accept(label, expected, screenshot) {
  await press('Control+Space')
  await suggestion(label).waitFor()
  await page.waitForTimeout(110)
  if (screenshot) await shot(screenshot)
  await suggestion(label).click()
  await waitText(expected)
}

async function configFixtures() {
  const toml = join(root, 'vehicle.toml')
  const directive = '#:schema ./vehicle.json\n'
  const settings = directive + 'network = "CAN"\nbitrate = 500000\n\n[controller]\nname = "车身"\n\n[[frames]]\nid = 18\n'
  const header = '# yaml-language-server: $schema=./vehicle.json\n'
  const mapping = header + 'network: CAN\nbitrate: 500000\ncontroller:\n  name: 车身\n  frames:\n    - id: 18\n'
  await writeFile(join(root, 'vehicle.json'), JSON.stringify({
    type: 'object', properties: {
      network: { type: 'string', enum: ['CAN', 'LIN'] },
      bitrate: { type: 'integer', description: '总线速率' },
    },
  }))
  await writeFile(toml, settings)
  await writeFile(join(root, 'bus.yaml'), mapping)
  await writeFile(join(root, 'large.yml'), '# metadata\n' + 'a: true\n'.repeat(32768))
  await launch(root, toml, 'network')
  assert.equal((await workers()).created, 0)
  await install('TOML', 'Taplo')
  await checkStructure('controller')
  await status('Taplo 已连接')
  await edit(directive + 'bit')
  await accept('bitrate', 'bitrate =')
  await edit(directive + 'network = ')
  await accept('LIN', 'network = "LIN"', 'toml-values')
  await edit(settings)
  await press('Control+Home')
  await press('ArrowDown')
  await press('End')
  await press('ArrowLeft')
  await press('Shift+ArrowLeft')
  await press('Shift+ArrowLeft')
  await press('Shift+ArrowLeft')
  await page.keyboard.type('L')
  await finding('error').waitFor()
  await accept('LIN', 'network = "LIN"', 'toml-completion')
  await finding('error').waitFor({ state: 'hidden' })
  await edit('speed = 2\nspeed = 5')
  await finding('error').waitFor()
  await edit('[controller]\nname="车身"')
  await finding('error').waitFor({ state: 'hidden' })
  await press('Control+Alt+l')
  await waitText('name = "车身"')
  await press('Control+z')
  await waitText('name="车身"')
  await edit('conflict = 1\nconflict = 2')
  await finding('error').waitFor()
  await edit(settings)
  await press('Control+s')
  console.log('TOML 表大纲、折叠、键和值补全、重复键、格式化及撤销通过')
  await tree('bus.yaml').dblclick()
  await waitText('network: CAN')
  assert.equal((await workers()).created, 0)
  await install('YAML', 'YAML Language Server')
  await checkStructure('frames')
  await status('YAML · Schema')
  await button('问题').click()
  await page.locator('#chert-problems').getByText('vehicle.toml').waitFor({ state: 'hidden' })
  await button('问题').click()
  await edit(mapping.replace('CAN', 'unknown'))
  await finding('warning').waitFor()
  await shot('yaml-schema')
  await edit('speed: 2\nspeed: 5')
  await finding('error').waitFor()
  await edit(mapping.replace('./vehicle.json', 'https://example.invalid/vehicle.json'))
  await status('YAML · 仅语法')
  await page.locator('.cm-chert-diagnostic').first().waitFor({ state: 'hidden' })
  await edit(header + 'bit')
  await accept('bitrate', 'bitrate:')
  await edit(mapping.replace('CAN', ''))
  await press('Control+Home')
  await press('ArrowDown')
  await press('End')
  await accept('LIN', 'network: LIN', 'yaml-values')
  // Send large edits through CodeMirror's paste handler. Input.insertText creates a DOM node per line.
  await press('Control+a')
  await editor.evaluate(element => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', Array.from({ length: 8000 },
      (_, index) => 'frame_' + index + ':\n  id: ' + index + '\n  enabled: true\n').join(''))
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    if (element.dispatchEvent(event)) throw Error('编辑器未处理粘贴')
  })
  await status('YAML Language Server · 已暂停')
  await waitText('frame_7999:')
  await press('Control+z')
  await waitText('network: LIN')
  console.log('YAML 大文件暂停分析、撤销及恢复通过')
  await edit('frames: [1,2,3]\n# 保留注释')
  await press('Control+Alt+l')
  await waitText('[1, 2, 3]')
  await waitText('# 保留注释')
  await press('Control+z')
  await waitText('[1,2,3]')
  await edit(mapping)
  await press('Control+s')
  await status('YAML · Schema')
  assert.equal((await workers()).created, 1)
  if (process.argv.includes('--idle')) {
    const until = Date.now() + 36000
    while ((await workers()).running && Date.now() < until) await page.waitForTimeout(500)
    assert.equal((await workers()).running, 0)
    await edit(mapping.replace('CAN', 'unknown'))
    await finding('warning').waitFor()
    assert.equal((await workers()).running, 1)
    await edit(mapping)
    await press('Control+s')
    await finding('warning').waitFor({ state: 'hidden' })
    console.log('YAML 空闲释放及重新激活通过')
  }
  await button('工作台设置').click()
  await page.getByRole('tab', { name: '语言工具', exact: true }).click()
  const select = language => page.locator('#language-directory').getByRole('button', { name: language, exact: true }).click()
  await select('YAML')
  const service = page.getByRole('switch', { name: 'YAML Language Server 服务' })
  await service.click()
  await page.locator('[aria-label="YAML Language Server 服务"][aria-checked="false"]').waitFor()
  await button('完成').click()
  await tree('large.yml').dblclick()
  await waitText('# metadata')
  assert.equal((await workers()).running, 0)
  const created = (await workers()).created
  await button('工作台设置').click()
  await page.getByRole('tab', { name: '语言工具', exact: true }).click()
  await select('YAML')
  await service.click()
  await page.locator('[aria-label="YAML Language Server 服务"][aria-checked="true"]').waitFor()
  await button('完成').click()
  await status('YAML Language Server · 已暂停')
  assert.equal((await workers()).created, created)
  await tree('bus.yaml').dblclick()
  await status('YAML · Schema')
  assert.equal((await workers()).running, 1)
  console.log('YAML 键大纲、折叠、补全、诊断、远程 Schema 降级、格式化与撤销、停用释放及大文件跳过通过')
}

async function fixtures() {
  const xml = join(root, 'Vehicle.xml')
  await writeFile(xml, sample)
  await writeFile(join(root, 'large.xml'), sample + '\n<!--' + ' xxxxxxxxxxxxxxxx\n'.repeat(16000) + '-->')
  await writeFile(join(root, 'Vehicle.xsd'), `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
    <xs:element name="Vehicle"><xs:complexType><xs:sequence>
      <xs:element name="Speed" type="xs:unsignedInt"/>
      <xs:element name="Channel" type="xs:string" minOccurs="0"/>
    </xs:sequence></xs:complexType></xs:element>
  </xs:schema>`)
  await writeFile(join(root, 'network.schema.json'), JSON.stringify({
    type: 'object', properties: { network: { enum: ['CAN', 'LIN'] }, bitrate: { type: 'integer' } },
  }))
  const json = '{\n  "$schema": "./network.schema.json",\n  "network": "CAN"\n}'
  await writeFile(join(root, 'network.json'), json)
  await launch(root, xml, 'Vehicle')
  assert.equal((await workers()).created, 0)
  await install('XML', 'XML Tools')
  await button('当前文件大纲').click()
  await choice('Speed').waitFor()
  await press('Escape')
  await status('XML · XSD')
  await edit(sample.replace('12', 'abc'))
  await finding('warning').waitFor()
  await edit(sample.replace('Speed>', 'Other>'))
  await finding('error').waitFor()
  await edit(sample)
  await status('XML · XSD')
  await page.locator('.cm-chert-diagnostic').first().waitFor({ state: 'hidden' })
  await press('Control+End')
  await press('Home')
  await page.keyboard.type('  <Cha')
  await press('Control+Space')
  await suggestion('Channel').waitFor()
  await page.waitForTimeout(110)
  await press('Tab')
  await page.keyboard.type('>')
  await waitText('<Channel></Channel>')
  await edit('<Vehicle><Speed>12</Speed></Vehicle>')
  await press('Control+Alt+l')
  await waitText('<Vehicle>\n  <Speed>12</Speed>')
  await press('Control+z')
  await waitText('<Vehicle><Speed>12</Speed></Vehicle>')
  await edit(sample)
  await press('Control+s')
  console.log('XML 结构、XSD 校验与补全、标签闭合、格式化和撤销通过')
  await tree('large.xml').dblclick()
  await waitText('<Speed>12</Speed>')
  await status('XML · XSD')
  await editor.click()
  await press('Control+Home')
  await press('ArrowDown')
  await press('End')
  for (let index = 0; index < '</Speed>'.length; index++) await press('ArrowLeft')
  await page.keyboard.type('s')
  await waitText('<Speed>12s</Speed>')
  await status('XML · 保存时校验 XSD')
  assert.equal(await finding('warning').count(), 0)
  await press('Control+s')
  await status('XML · XSD')
  await finding('warning').waitFor()
  await press('Backspace')
  await waitText('<Speed>12</Speed>')
  await status('XML · 保存时校验 XSD')
  await press('Control+s')
  await status('XML · XSD')
  await finding('warning').waitFor({ state: 'hidden' })
  console.log('大文档编辑时只校验 XML 语法，保存时重新检查 XSD 通过')
  await tree('network.json').dblclick()
  await waitText('network.schema.json')
  await install('JSON', 'VS Code JSON')
  await status('JSON · Schema')
  await edit(json.replace('CAN', 'FlexRay'))
  await finding('warning').waitFor()
  await edit(json.replace('CAN"', 'CAN",'))
  await finding('error').waitFor()
  await edit(json)
  await page.locator('.cm-chert-diagnostic').first().waitFor({ state: 'hidden' })
  await press('Control+End')
  await press('ArrowUp')
  await press('End')
  await page.keyboard.type(',')
  await press('Enter')
  await page.keyboard.type('"bit')
  await press('Control+Space')
  await suggestion('bitrate').waitFor()
  await page.waitForTimeout(110)
  await shot('json-completion')
  await press('Tab')
  await waitText('"bitrate":')
  await edit('{"$s"}')
  await press('ArrowLeft')
  await press('ArrowLeft')
  await press('Control+Space')
  await suggestion('$schema').waitFor()
  await page.waitForTimeout(110)
  await press('Tab')
  await waitText('"$schema":')
  await edit(json.replace('./network.schema.json', 'https://example.invalid/schema.json'))
  await status('JSON · 仅语法')
  await edit(json.replace('CAN', ''))
  await status('JSON · Schema')
  await press('Control+End')
  await press('ArrowUp')
  await press('End')
  await press('ArrowLeft')
  await press('Control+Space')
  await suggestion('LIN').waitFor()
  await page.waitForTimeout(110)
  await shot('json-values')
  await suggestion('LIN').click()
  await waitText('"network": "LIN"')
  await edit(json)
  await press('Control+s')
  await button('当前文件大纲').click()
  await choice('network').waitFor()
  await press('Escape')
  console.log('JSON 键大纲、语法与 Schema、属性补全通过')
  assert.equal((await workers()).created, 2)
  if (process.argv.includes('--idle')) {
    const until = Date.now() + 36000
    while ((await workers()).running && Date.now() < until) await page.waitForTimeout(500)
    assert.equal((await workers()).running, 0)
    await edit(json.replace('CAN', 'FD'))
    await finding('warning').waitFor()
    assert.equal((await workers()).running, 1)
    await edit(json)
    await press('Control+s')
    await finding('warning').waitFor({ state: 'hidden' })
    console.log('空闲释放两个工作线程，重新编辑仅启动 JSON')
  }
}
async function realConfig(path, language, key, scope) {
  const original = await readFile(path)
  const rows = await documentOutline(null, original.toString('utf8'), language)
  const target = rows.find(row => row.name === key && row.scope === scope)
  assert.ok(target)
  await app.close()
  await launch(dirname(path), path, rows[0].name)
  await status(language === 'toml' ? 'Taplo 已连接' : 'YAML Language Server 就绪')
  if (language === 'yaml') {
    await button('切换主题').click()
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
    if (await button('暂不使用').isVisible()) await button('暂不使用').click()
  }
  await button('当前文件大纲').click()
  if (language === 'toml') {
    await page.getByPlaceholder('筛选文件符号').fill('tree-sitter')
    await choice('git').filter({ hasText: 'tree-sitter-cpp' }).waitFor()
  }
  await choice(key).first().waitFor()
  await shot(language + '-outline')
  await choice(key).first().click()
  await page.locator('.cm-activeLine').filter({ hasText: key }).waitFor()
  await shot(language + '-code')
  assert.ok((await readFile(path)).equals(original))
  console.log(basename(path), rows.length, '项，定位', scope, key, '第', target.line + 1, '行，原文件未改动')
}

async function realProject(project) {
  const path = join(project, 'SampleProject_S32K324/BSW/BSW_Builder/S32K324/Com.arxml')
  const bytes = await readFile(path)
  const rows = await documentOutline(null, bytes.toString('utf8'), 'xml', () => true, path)
  const target = rows.find(row => row.name === 'ASC_CurrentLevel_ASC2')
  assert.ok(target)
  await launch(project, path, 'AUTOSAR')
  await status('XML · XSD')
  const schema = await page.locator('.compilation-status').first().getAttribute('title')
  assert.match(schema, /AUTOSAR_00048\.xsd/)
  assert.equal(await page.locator('.diagnostic-tick').count(), 0)
  const fold = page.locator('.cm-foldGutter .fold-marker.is-expanded').first()
  await fold.click({ force: true })
  await page.locator('.cm-foldPlaceholder').first().waitFor()
  await page.locator('.cm-foldPlaceholder').first().click()
  await button('当前文件大纲').click()
  await choice('ComConfig').waitFor()
  await page.getByPlaceholder('筛选文件符号').fill('ASC2')
  await choice(target.name).waitFor()
  await page.getByPlaceholder('筛选文件符号').press('ArrowDown')
  await page.getByPlaceholder('筛选文件符号').press('ArrowDown')
  await shot('arxml-outline')
  await choice(target.name).click()
  await waitText(target.name)
  await page.locator('.cm-activeLine').filter({ hasText: target.name }).waitFor()
  await shot('arxml-code')
  await button('切换主题').click()
  await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
  await page.mouse.move(12, 475)
  await shot('arxml-dark')
  assert.ok((await readFile(path)).equals(bytes))
  console.log('S32K324 Com.arxml', bytes.length, 'bytes', rows.length, '项，跳转到', target.line + 1, '行，源文件未改动', schema)
  await app.close()
  const extract = join(project, 'SampleProject_S32K324/BSW/ECU_Extract/Ecu_Extract.arxml')
  const original = await readFile(extract)
  await launch(project, extract, 'AUTOSAR')
  await status('XML · XSD')
  await button('问题').click()
  const warnings = page.locator('.problem-item[data-severity="warning"]')
  await warnings.first().waitFor()
  assert.equal(await warnings.count(), 8)
  await warnings.first().click()
  await page.locator('.cm-activeLine').filter({ hasText: '<SYMBOL/>' }).waitFor()
  await finding('warning').waitFor()
  await page.mouse.move(12, 475)
  await page.waitForTimeout(400)
  await shot('arxml-validation')
  assert.ok((await readFile(extract)).equals(original))
  console.log('Ecu_Extract.arxml 的 8 个 XSD 警告与问题跳转通过，源文件未改动')
  await app.close()
  const demo = join(project, 'SampleProject_S32K324/MCAL/demo.arxml')
  const before = await readFile(demo)
  await launch(project, demo, 'AUTOSAR')
  await status('XML · 仅语法')
  assert.match(await page.locator('.compilation-status').first().getAttribute('title'), /AUTOSAR_00050\.xsd/)
  assert.ok((await readFile(demo)).equals(before))
  console.log('demo.arxml 缺少 00050，按语法分析，源文件未改动')
}
try {
  await mkdir(root)
  await mkdir(output, { recursive: true })
  if (config) await configFixtures()
  else await fixtures()
  const workflow = process.argv.find(value => value.startsWith('--workflow='))
  if (config && workflow) {
    await realConfig(resolve('Cargo.toml'), 'toml', 'tree-sitter-cpp', 'dependencies')
    await realConfig(resolve(workflow.slice('--workflow='.length)), 'yaml', 'run_autofix', 'jobs')
  }
  const project = process.argv.find(value => value.startsWith('--project='))
  if (project) {
    await app.close()
    await realProject(resolve(project.slice(10)))
  }
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    try {
      await shot(config ? 'config-failure' : 'data-failure')
      console.log((await page.locator('body').innerText()).slice(-550), errors)
    } catch (reason) {
      console.warn(reason.message)
    }
  }
  throw error
} finally {
  if (app) await app.close()
  assert.equal(dirname(scratch), resolve(tmpdir()))
  assert.ok(basename(scratch).startsWith('chert-data-'))
  await rm(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
}
