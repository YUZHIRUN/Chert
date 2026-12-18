import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, delimiter } from 'node:path'
import { spawnSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'

const sources = resolve('artifacts/r124/sources')
const shots = resolve('artifacts/r124/screens')
const online = process.argv.includes('--online')
const work = await mkdtemp(join(tmpdir(), 'chert-r124-'))
const profile = join(work, 'profile')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
if (process.argv.includes('--builtin-node')) {
  const key = Object.keys(env).find(key => key.toLowerCase() === 'path')
  env[key] = env[key].split(delimiter).filter(entry => !/nodejs|CodexPrimaryRuntime/i.test(entry)).join(delimiter)
}
const errors = []
let app, page, editor, currentSource
const shot = async name => page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
const panel = () => page.locator('#prefs-languages')
const tool = name => panel().locator('.support-box').filter({ has: page.getByRole('heading', { name, exact: true }) })
const diagnostic = () => editor.locator('.cm-chert-diagnostic[data-severity="error"]').first()
async function settings() {
  await page.keyboard.press('Control+,')
  await page.locator('#tab-languages').click()
  await panel().waitFor()
}
async function done() {
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await panel().waitFor({ state: 'hidden' })
}
async function install(name, files, fail = false) {
  const box = tool(name)
  if (online && !fail) await box.getByRole('button', { name: /安装并启用|使用本机版本/ }).click()
  else {
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
    }, files.map(file => join(sources, file)))
    await box.getByRole('button', { name: /离线安装/ }).click()
  }
  await box.locator('[role="status"]').waitFor({ state: 'hidden', timeout: 110000 })
  if (fail) {
    await box.getByRole('alert').waitFor()
    return
  }
  assert.equal(await box.getByRole('alert').count(), 0, await box.innerText())
  await box.getByRole('switch', { name: name + ' 服务', exact: true }).waitFor()
  console.log(name, '已启用')
}
async function position(line, column) {
  await editor.focus()
  await page.keyboard.press('Control+g')
  const input = page.getByLabel('跳转到行', { exact: true })
  await input.fill(line + ':' + column)
  await input.press('Enter')
  await input.waitFor({ state: 'hidden' })
}
async function replace(text) {
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
}
async function clean() {
  await replace(currentSource)
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
}
async function toggle(name) {
  const box = tool(name)
  const control = box.getByRole('switch', { name: name + ' 服务', exact: true })
  const enabled = await control.getAttribute('aria-checked')
  await control.click()
  await control.and(box.locator('[aria-checked="' + (enabled !== 'true') + '"]')).waitFor()
}
const levelRow = key => panel().locator('[data-rule="' + key + '"]')
const levelOption = (key, value) => levelRow(key).locator('[data-level="' + value + '"]')
const assignment = 'code:reportAssignmentType'

async function openLevels() {
  await settings()
  await panel().getByRole('button', { name: '诊断级别', exact: true }).click()
}

async function checkPythonLevels() {
  const example = 'from typing import List\ndef encode(msg: List):\n    msg = " ".join(msg)\n    return msg\n'
  const problem = page.locator('.problem-item')
  const file = page.locator('.tree-row').filter({ hasText: 'main.py' })
  const status = page.locator('.problems-trigger')
  async function expectLevel(level) {
    const selector = '[data-severity=' + level + ']'
    await problem.and(page.locator(selector)).filter({ hasText: 'is not assignable' }).waitFor()
    assert.equal(await problem.count(), 1)
    await editor.locator('.cm-chert-diagnostic' + selector).first().waitFor()
    await page.locator('.diagnostic-tick' + selector).waitFor()
    await file.and(page.locator('[data-diagnostic=' + level + ']')).waitFor()
    assert.equal(await status.locator(selector).innerText(), '1')
  }
  await replace(example)
  await expectLevel('warning')
  await openLevels()
  assert.equal(await levelOption(assignment, 'warning').getAttribute('aria-pressed'), 'true')
  await levelOption(assignment, 'error').click()
  await done()
  await expectLevel('error')
  await openLevels()
  await levelOption(assignment, 'hint').click()
  await done()
  await expectLevel('hint')
  assert.equal(await editor.locator('.cm-chert-diagnostic').first().evaluate(el => getComputedStyle(el).textDecorationStyle), 'dotted')
  await settings()
  await page.getByRole('tab', { name: '编辑器', exact: true }).click()
  const hints = page.getByRole('switch', { name: '显示一般提示', exact: true })
  await hints.click()
  await problem.waitFor({ state: 'detached' })
  await hints.click()
  await done()
  await expectLevel('hint')
  await openLevels()
  await levelOption(assignment, 'hidden').click()
  await done()
  await problem.waitFor({ state: 'detached' })
  assert.equal(await editor.locator('.cm-chert-diagnostic').count(), 0)
  assert.equal(await page.locator('.diagnostic-tick').count(), 0)
  assert.equal(await file.getAttribute('data-diagnostic'), null)
  await openLevels()
  await panel().locator('.language-diagnostics .reset').click()
  await done()
  await expectLevel('warning')
  await replace('import os\nimport chert_nonexistent_package\ndef voltage(pin: int):\n    unused = 2\n    return missing_value\n\nvoltage("left")\n')
  for (const [rule, severity] of [
    ['reportUnusedVariable', 'hint'], ['reportUnusedImport', 'hint'], ['reportArgumentType', 'warning'],
    ['reportMissingImports', 'error'], ['reportUndefinedVariable', 'error'],
  ]) await page.locator('.problem-item[data-severity=' + severity + '][title*="' + rule + '"]').first().waitFor()
  assert.equal(await file.getAttribute('data-diagnostic'), 'error')
  await shot('py-diagnostic-levels')
  await replace('if True\n    pass\n')
  await page.locator('.problem-item[data-severity=error]').filter({ hasText: 'Expected' }).first().waitFor()
  await clean()
  await problem.first().waitFor({ state: 'detached' })
  await openLevels()
  await levelOption('warning', 'hidden').click()
  await done()
  console.log('Python 诊断分级、覆盖与重置、全局筛选、正文/树/概览/问题/状态栏同步通过。')
}

async function checkLanguageIsolation(extension) {
  await openLevels()
  const choices = panel().getByRole('group', { name: '选择诊断语言' })
  if (extension === 'ts') {
    await levelOption('error', 'warning').click()
    await choices.getByRole('button', { name: 'JavaScript', exact: true }).click()
    assert.equal(await levelOption('error', 'error').getAttribute('aria-pressed'), 'true')
    await done()
    await page.locator('.problem-item[data-severity=warning]').filter({ hasText: 'unknown_sensor' }).waitFor()
    await openLevels()
    await panel().locator('.language-diagnostics .reset').click()
    await levelOption('code:2304', 'hint').click()
    await done()
    await page.locator('.problem-item[data-severity=hint]').filter({ hasText: 'unknown_sensor' }).waitFor()
  } else {
    assert.equal(await levelOption('code:2304', 'error').getAttribute('aria-pressed'), 'true')
    await choices.getByRole('button', { name: 'TypeScript', exact: true }).click()
    assert.equal(await levelOption('code:2304', 'hint').getAttribute('aria-pressed'), 'true')
    await panel().locator('.language-diagnostics .reset').click()
    await done()
    console.log('JS 和 TS 同一诊断码的独立配置、重启恢复与清除通过。')
  }
}

async function checkInterpreter(file) {
  const environment = join(work, 'python env')
  const result = spawnSync('python', ['-I', '-m', 'venv', '--without-pip', environment], { windowsHide: true, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const executable = join(environment, 'Scripts', 'python.exe')
  const module = join(environment, 'Lib/site-packages/chert_temp_sensor.py')
  await writeFile(module, 'def read_sensor() -> int:\n    return 7\n')
  await replace('from chert_temp_sensor import read_sensor\nlevel = read_sensor()\n')
  await diagnostic().waitFor()
  await settings()
  await app.evaluate(({ dialog }, executable) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [executable] })
  }, executable)
  const row = panel().locator('[data-tool="python"]')
  await row.getByText('选择程序…').click()
  await row.getByText(executable, { exact: true }).waitFor()
  await done()
  await page.getByRole('button', { name: '查看语言工具', exact: true }).filter({ hasText: '已连接' }).waitFor()
  const response = await page.evaluate(file => window.chert.definition(file, 1, 10, {
    [file]: 'from chert_temp_sensor import read_sensor\nlevel = read_sensor()\n',
  }, [file]), file)
  assert.equal(response?.path.toLowerCase(), module.toLowerCase(), JSON.stringify(response))
  await diagnostic().waitFor({ state: 'hidden' })
  await settings()
  await row.getByRole('button', { name: '自动检测', exact: true }).click()
  await row.getByText(executable, { exact: true }).waitFor({ state: 'hidden' })
  await done()
  await diagnostic().waitFor()
  await clean()
  await diagnostic().waitFor({ state: 'hidden' })
  console.log('切换独立虚拟环境后解析专有依赖，切回自动检测后重新报告缺少导入。')
}

async function missingPython() {
  const root = join(work, '示例工程 py')
  const file = join(root, 'main.py')
  const isolated = { ...env }
  const missing = join(work, 'deleted env', 'Scripts', 'python.exe')
  await writeFile(join(profile, 'language-tools.json'), JSON.stringify({ python: missing }))
  for (const key of Object.keys(isolated)) {
    if (key.toLowerCase() === 'path') isolated[key] = join(process.env.SystemRoot, 'System32')
  }
  app = await electron.launch({ executablePath, env: isolated, args: ['.', '--user-data-dir=' + profile, root, file] })
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const status = page.getByRole('button', { name: '查看语言工具', exact: true })
  await status.filter({ hasText: 'Pyright 不可用' }).waitFor()
  assert.match(await status.getAttribute('title'), /Python 3 解释器/)
  await status.click()
  await panel().locator('.level-header').click()
  assert.equal(await levelOption('warning', 'hidden').getAttribute('aria-pressed'), 'true')
  await panel().locator('.language-diagnostics .reset').click()
  await panel().locator('.level-header').click()
  const row = panel().locator('[data-tool="python"]')
  await row.getByText(/所选 Python 3 解释器已不可用/).waitFor()
  await row.getByText(missing, { exact: true }).waitFor()
  const edits = await page.evaluate(file => window.chert.formatDocument(file, 'channel=2', null), file)
  assert.equal(edits[0].insert, 'channel = 2\n')
  await row.getByRole('button', { name: '自动检测', exact: true }).click()
  await row.getByText(missing, { exact: true }).waitFor({ state: 'hidden' })
  await done()
  if (process.argv.includes('--registered-python')) {
    const [tool] = await page.evaluate(() => window.chert.languageTools('python'))
    assert.match(tool.source, /Python 启动器|Windows 注册表|用户安装目录/)
    assert.match(tool.version, /^3\./)
    await status.filter({ hasText: 'Pyright 已连接' }).waitFor({ state: 'attached' })
    console.log('仅保留 System32 后恢复自动检测并连接 Pyright', tool)
  }
  await app.close()
  app = undefined
  console.log('手选环境失效时保留用户选择并提示，Ruff 仍可用。')
}

async function realProject(root, path, fragment, expected) {
  const file = join(root, path)
  const target = join(root, expected)
  const original = await readFile(file)
  const originalTarget = await readFile(target)
  const lines = original.toString().split('\n')
  const line = lines.findIndex(text => text.includes(fragment))
  assert.ok(line >= 0)
  const column = lines[line].indexOf(fragment) + 2
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, root, file] })
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => errors.push(error.message))
  editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.waitFor()
  await page.getByRole('button', { name: '查看语言工具', exact: true }).filter({ hasText: '已连接' }).waitFor()
  const result = await page.evaluate(({ file, line, column }) => window.chert.definition(file, line, column, {}, [file]),
    { file, line, column })
  assert.equal(result?.path.toLowerCase(), target.toLowerCase(), JSON.stringify(result))
  assert.ok(originalTarget.toString().split('\n')[result.line].includes(fragment.split(/[.(]/)[0]))
  console.log(path, line + 1, '→', expected, result.line + 1)
  await app.close()
  app = undefined
  assert.deepEqual(await readFile(file), original)
  assert.deepEqual(await readFile(target), originalTarget)
}

async function project(extension) {
  const python = extension === 'py'
  const ts = extension === 'ts'
  const root = join(work, '示例工程 ' + extension)
  const main = join(root, 'main.' + extension)
  const module = 'sensor.' + extension
  const source = join(root, module)
  const dependency = python
    ? 'def scale_sample(value: int) -> int:\n    return value * 2\n'
    : 'export function scale_sample(value' + (ts ? ': number' : '') + ') { return value * 2; }\n'
  const prefix = python ? 'from sensor import scale_sample\n' : 'import { scale_sample } from "./sensor";\n'
  const call = python ? 'result=scale_sample(4)' : 'const result=scale_sample(4);'
  const record = python ? 'class Sensor:\n    voltage: int = 3\nprobe = Sensor()\n' : 'const probe = { voltage: 3 };\n'
  currentSource = prefix + call + '\n' + record
  await mkdir(root)
  await writeFile(main, currentSource)
  await writeFile(source, dependency)
  if (!python) await writeFile(join(root, ts ? 'tsconfig.json' : 'jsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, allowJs: true, checkJs: true, noEmit: true }, include: ['*.' + extension] }))

  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, root, main] })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', entry => { if (['warning', 'error'].includes(entry.type())) console.log(entry.text().slice(0, 300)) })
  editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.waitFor()
  const service = python ? 'Pyright' : 'TypeScript Language Server'
  if (python) {
    const later = page.getByRole('button', { name: '稍后', exact: true })
    await later.click()
  }
  if (extension !== 'js') {
    await assert.rejects(page.evaluate(file => window.chert.definition(file, 1, 10, {}, [file]), main), /请在语言工具中启用/)
    await settings()
    if (process.argv.includes('--builtin-node')) {
      const runtime = await page.evaluate(async () => (await window.chert.languageTools('web')).find(tool => tool.name === 'node'))
      assert.equal(runtime.path, '')
    }
    if (python) {
      if (process.argv.includes('--syntax')) {
        await app.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
        }, resolve('artifacts/r12-sources/codemirror-legacy-modes-6.5.5.tgz'))
        await panel().locator('.package-box').getByRole('button', { name: '离线安装…' }).click()
        await panel().getByRole('switch', { name: 'Python 语法着色' }).waitFor()
      }
      await install('Pyright', ['pyright-1.1.414.tgz'])
      await assert.rejects(page.evaluate(file => window.chert.formatDocument(file, 'a=1', null), main), /Ruff/)
      await install('Ruff', ['ruff-0.17.8-py3-none-win_amd64.whl'])
      await tool('Pyright').scrollIntoViewIfNeeded()
    } else {
      const packages = ['typescript-5.9.3.tgz', 'typescript-language-server-4.4.1.tgz']
      await install(service, packages.slice(1), true)
      await install(service, packages)
    }
    await shot(extension + '-settings')
    await done()
  }
  const status = page.getByRole('button', { name: '查看语言工具', exact: true })
  await status.filter({ hasText: '已连接' }).waitFor()
  const column = call.indexOf('scale_sample') + 3
  const check = async (method, line, at, option) => page.evaluate(async ({ file, line, at, method, option }) =>
    window.chert[method](file, line, at, {}, [file], {}, option), { file: main, line, at, method, option })
  const target = await check('definition', 1, column - 1)
  assert.equal(target?.path?.toLowerCase(), source.toLowerCase(), JSON.stringify(target))
  const hover = await check('hover', 1, column - 1)
  assert.match(JSON.stringify(hover), /scale_sample/)
  const signature = await check('signatureHelp', 1, call.indexOf('(') + 1)
  assert.match(JSON.stringify(signature), /value/)
  console.log(extension, '定义、悬停、签名通过')
  await position(2, column)
  await page.keyboard.press('F12')
  await page.locator('.tab-current').filter({ hasText: module }).waitFor()
  await page.keyboard.press('Alt+ArrowLeft')
  await page.locator('.tab-current').filter({ hasText: 'main.' + extension }).waitFor()
  await position(2, column)
  await page.keyboard.press('Shift+F12')
  const references = page.getByRole('dialog', { name: '查找引用', exact: true })
  await references.getByRole('option', { name: new RegExp(module) }).first().waitFor()
  await references.getByRole('option', { name: new RegExp('main.' + extension) }).first().waitFor()
  await shot(extension + '-references')
  await page.keyboard.press('Escape')
  await references.waitFor({ state: 'hidden' })
  await position(2, column)
  await page.keyboard.press('F12')
  await page.locator('.tab-current').filter({ hasText: module }).waitFor()
  await position(1, dependency.indexOf('scale_sample') + 3)
  await page.keyboard.press('F2')
  const rename = page.getByRole('dialog', { name: '重命名符号', exact: true })
  const field = rename.getByRole('textbox', { name: '新名称' })
  await field.waitFor()
  assert.equal(await field.inputValue(), 'scale_sample')
  await field.fill('read_voltage')
  await rename.getByRole('button', { name: '预览修改' }).click()
  await rename.getByText(module, { exact: true }).waitFor()
  await rename.getByText('main.' + extension, { exact: true }).waitFor()
  await shot(extension + '-rename')
  await rename.getByRole('button', { name: '应用重命名' }).click()
  await rename.waitFor({ state: 'hidden' })
  await editor.locator('.cm-line').filter({ hasText: 'read_voltage(' }).waitFor()
  assert.equal(await page.locator('.tab-dirty').count(), 2)
  await editor.focus()
  await page.keyboard.press('Control+z')
  await editor.locator('.cm-line').filter({ hasText: 'scale_sample(' }).waitFor()
  await page.locator('.tab').filter({ hasText: 'main.' + extension }).locator('button').first().click()
  await editor.locator('.cm-line').filter({ hasText: 'read_voltage(4)' }).waitFor()
  await editor.focus()
  await page.keyboard.press('Control+z')
  await page.locator('.tab-dirty').first().waitFor({ state: 'hidden' })
  await page.locator('.tab-current').filter({ hasText: 'main.' + extension }).waitFor()
  console.log(extension, 'F12、返回、引用、跨文件重命名预览、应用与撤销通过')
  await editor.focus()
  await page.keyboard.press('Control+Alt+l')
  await editor.locator('.cm-line').filter({ hasText: 'result = scale_sample(4)' }).waitFor()
  await page.keyboard.press('Control+z')
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
  await replace(currentSource + 'probe')
  await page.keyboard.type('.')
  const item = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'voltage' }).first()
  await item.waitFor()
  await shot(extension + '-completion')
  await page.keyboard.press('Tab')
  await editor.locator('.cm-line').filter({ hasText: 'probe.voltage' }).waitFor()
  await replace(currentSource + 'unknown_sensor()\n')
  await diagnostic().waitFor()
  await page.getByRole('button', { name: '问题', exact: true }).click()
  await page.locator('#chert-problems .problem-row').filter({ hasText: 'unknown_sensor' }).first().waitFor()
  await shot(extension + '-diagnostics')
  await settings()
  await toggle(service)
  await diagnostic().waitFor({ state: 'hidden' })
  if (python) {
    const edits = await page.evaluate(file => window.chert.formatDocument(file, 'a=1', null), main)
    assert.equal(edits[0].insert, 'a = 1\n')
  }
  await toggle(service)
  await diagnostic().waitFor()
  await done()
  if (!python) await checkLanguageIsolation(extension)
  await clean()
  await page.locator('.problem-item').filter({ hasText: 'unknown_sensor' }).first().waitFor({ state: 'detached' })
  await diagnostic().waitFor({ state: 'hidden' })
  if (ts) await page.locator('.problem-item[data-severity=hint][title$="6133"]').first().waitFor()
  if (python) {
    await checkInterpreter(main)
    await checkPythonLevels()
  }
  assert.equal(await readFile(main, 'utf8'), currentSource)
  assert.equal(await readFile(source, 'utf8'), dependency)
  await status.click()
  const formatSwitch = tool(python ? 'Ruff' : service).getByRole('switch', { name: /保存时格式化/ })
  await formatSwitch.waitFor()
  assert.equal(await formatSwitch.getAttribute('aria-checked'), 'false')
  await formatSwitch.click()
  await done()
  await replace(currentSource + (python ? 'speed=42\n' : 'const speed=42;\n'))
  await page.keyboard.press('Control+s')
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
  assert.match(await readFile(main, 'utf8'), /speed = 42/)
  await status.click()
  await formatSwitch.click()
  await done()
  console.log(extension, '保存时格式化通过')
  console.log(extension, '格式化及撤销、成员补全、诊断联动与清除、独立启停通过')
  await app.close()
  app = undefined
}

try {
  await mkdir(shots, { recursive: true })
  for (const ext of process.argv.includes('--python') ? ['py'] : ['ts', 'js', 'py']) await project(ext)
  await missingPython()
  if (process.argv.includes('--real')) {
    if (!process.argv.includes('--python')) {
      await realProject(process.cwd(), 'ui/editorCppAssist.js', 'offsetAt(', 'ui/editorTextEdits.js')
      await realProject(process.cwd(), 'desktop/backend.cts', 'languageOf(', 'desktop/languages.ts')
    }
    const uds = process.argv.find(option => option.startsWith('--uds='))
    if (uds) await realProject(resolve(uds.slice(6)), 'CommonClass/CommonFuncs.py', 'CommonVars.flash_stop_flag', 'CommonClass/CommonVarClass.py')
  }
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(-1400))
    console.log(await page.locator('.compilation-status').first().getAttribute('title', { timeout: 500 }).catch(() => ''))
    await shot(process.argv.includes('--python') ? 'python-failure' : 'failure')
  }
  throw error
} finally {
  if (app) {
    await app.evaluate(({ app }) => app.exit(0)).catch(error => console.warn(error.message))
  }
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
