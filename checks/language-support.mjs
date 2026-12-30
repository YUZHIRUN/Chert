import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

import { installLanguage, uninstallLanguage } from './bundle-fixtures.mjs'
const packages = resolve(process.argv[2])
const shots = process.argv[3] && resolve(process.argv[3])
const online = process.argv.includes('--online')
const work = await mkdtemp(join(tmpdir(), 'chert-support-'))
const profile = join(work, 'profile')
const root = join(work, '配置工程')
const cache = join(profile, 'language-support')
const state = async () => JSON.parse(await readFile(join(cache, 'services.json'), 'utf8'))
const toml = join(root, 'settings.toml')
const json = join(root, 'settings.json')
const markdown = join(root, 'README.md')
const bad = '[project]\nname = "Chert"\nname = "second"\n'
const original = '{"version":1,"state":true}'
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page
const panel = () => page.locator('#prefs-languages')
const editor = () => page.getByLabel('代码编辑区', { exact: true })
const box = () => panel().locator('.support-box').filter({ hasNot: page.getByText('VS Code JSON', { exact: true }) })
const button = name => box().getByRole('button', { name, exact: true })
const select = name => panel().locator('.language-list').getByRole('button', { name, exact: true }).click()
const shown = () => editor().locator('.cm-chert-diagnostic').first()
const alert = () => box().getByRole('alert')
async function screenshot(name) {
  if (shots) await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
}
async function prefs() {
  await page.keyboard.press('Control+,')
  await page.locator('#tab-languages').click()
  await panel().waitFor()
}
async function closePrefs() {
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await panel().waitFor({ state: 'hidden' })
}
async function launch(source) {
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, root, source] })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', item => { if (item.type() === 'error') console.log(item.text().slice(0, 240)) })
  if (source === markdown) {
    await editor().waitFor({ state: 'attached' })
    if (!await editor().isVisible()) await page.getByRole('button', { name: 'Markdown 并排预览', exact: true }).click()
  }
  await editor().waitFor()
  await prefs()
}
async function action(name, failure = false) {
  await button(name).click()
  await box().and(page.locator('[aria-busy="false"]')).waitFor({ timeout: 55000 })
  if (!failure) assert.equal(await alert().count(), 0, await box().innerText())
}
async function offline(file, failure = false) {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: !file, filePaths: file ? [file] : [] })
  }, file)
  if (await panel().locator('.package-box').count()) {
    const result = page.evaluate(() => window.chert.changeSupport('toml', 'offline'))
    if (failure) await assert.rejects(result, /校验失败/)
    else await result
  } else await action('离线安装…', failure)
}
async function toggle() {
  await box().getByRole('switch', { name: / 服务$/ }).click()
  await box().and(page.locator('[aria-busy="false"]')).waitFor()
}
async function remove(label = '卸载') {
  await action(label)
  await action('确认卸载')
}
async function close() {
  await app.close()
  app = undefined
}
async function restoreSource() {
  await editor().focus()
  await page.keyboard.press('Control+a')
  const title = await page.locator('.tab-current').innerText()
  await page.keyboard.insertText(title.includes('.json') ? original : title.includes('.md') ? '#  Title\n\n-   Chert\n' : bad)
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
}
try {
  await mkdir(root)
  if (shots) await mkdir(shots, { recursive: true })
  await writeFile(toml, bad)
  await writeFile(json, original)
  await writeFile(markdown, '#  Title\n\n-   Chert\n')
  if (process.platform === 'win32' && process.arch === 'x64') {
    await launch(toml)
    await select('TOML')
    await panel().getByRole('button', { name: '安装语言包', exact: true }).waitFor()
    await assert.rejects(page.evaluate(() => window.chert.changeSupport('../toml', 'install')), /未知/)
    await assert.rejects(page.evaluate(() => window.chert.changeSupport('toml', 'run')), /无效/)
    await offline(null)
    assert.equal(await box().getByRole('switch').count(), 0)
    await offline(join(packages, 'taplo-0.9.3-windows-x86_64.gz'))
    await button('更新至 0.10.0').waitFor()
    await shown().waitFor()
    const before = await state()
    await offline(json, true)
    assert.deepEqual(await state(), before)
    await shown().waitFor()
    console.log('Taplo 离线安装、错误包与取消操作通过，原服务可用。')
    if (online) await action('更新至 0.10.0')
    else await offline(join(packages, 'taplo-0.10.0-windows-x86_64.gz'))
    await installLanguage(app, page)
    assert.equal((await state()).toml.version, '0.10.0')
    assert(!(await readdir(cache)).includes(before.toml.folder))
    await shown().waitFor()
    await screenshot('toml-installed')
    if (process.argv.includes('--syntax')) {
      await panel().getByRole('switch', { name: 'TOML 语法着色' }).waitFor()
      await shown().waitFor()
      await closePrefs()
      await page.getByRole('button', { name: '切换主题' }).click()
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
      await prefs()
      await screenshot('toml-dark')
    }
    await toggle()
    await shown().waitFor({ state: 'hidden' })
    await toggle()
    await shown().waitFor()
    await closePrefs()
    await page.getByRole('button', { name: '问题', exact: true }).click()
    await page.locator('#chert-problems .problem-row').first().waitFor()
    await screenshot('toml-diagnostic')
    await editor().focus()
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText('[project]\nname="Chert"\n')
    await shown().waitFor({ state: 'hidden' })
    await page.keyboard.press('Control+Alt+l')
    await editor().getByText('name = "Chert"', { exact: false }).first().waitFor()
    await restoreSource()
    assert.equal(await readFile(toml, 'utf8'), bad)
    await close()
    await launch(toml)
    await select('TOML')
    await shown().waitFor()
    await uninstallLanguage(page)
    await shown().waitFor({ state: 'hidden' })
    assert.deepEqual(await readdir(cache), ['services.json'])
    await close()
    console.log('Taplo 升级、启停、诊断与修正、Ctrl+Alt+L、重启和卸载通过。')
  }
  await launch(json)
  await select('JSON')
  await offline(join(packages, 'prettier-3.7.4.tgz'))
  const older = await state()
  assert.equal(older.json.version, '3.7.4')
  await offline(json, true)
  assert.deepEqual(await state(), older)
  if (process.platform === 'win32') {
    const record = join(cache, 'services.json')
    const before = await readdir(cache)
    await chmod(record, 0o444)
    try {
      await offline(join(packages, 'prettier-3.10.3.tgz'), true)
      await alert().filter({ hasText: '原有工具和设置已保留' }).waitFor()
      assert.deepEqual(await state(), older)
      assert.deepEqual(await readdir(cache), before)
      const changes = await page.evaluate(file => window.chert.formatDocument(file, '{"n":1}', null), json)
      assert.equal(changes[0].insert, '{ "n": 1 }\n')
      console.log('模拟写入安装记录失败，新目录已清理，旧版仍可格式化。')
    } finally { await chmod(record, 0o666) }
  }
  if (online) await action('更新至 3.10.3')
  else await offline(join(packages, 'prettier-3.10.3.tgz'))
  const entry = (await state()).json
  assert.equal(entry.version, '3.10.3')
  await closePrefs()
  await editor().focus()
  await page.keyboard.press('Control+Alt+l')
  await page.locator('.tab-current .tab-dirty').waitFor()
  assert.match(await editor().innerText(), /"state": true/)
  await page.keyboard.press('Control+z')
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
  await prefs()
  await select('Markdown')
  await action('复用并启用')
  assert.equal((await state()).markdown.folder, entry.folder)
  await screenshot('prettier-shared')
  await select('JSON')
  await remove()
  assert((await readdir(cache)).includes(entry.folder))
  await assert.rejects(page.evaluate(file => window.chert.formatDocument(file, '{}', null), json), /启用/)
  await close()
  const saved = await state()
  await writeFile(join(cache, 'services.json'), JSON.stringify({ ...saved, json: { ...entry, folder: '../invalid' } }))
  await launch(markdown)
  const restored = await page.evaluate(() => window.chert.inspectSupport('json'))
  assert.equal(restored.path, undefined)
  await select('Markdown')
  await closePrefs()
  await editor().focus()
  await page.keyboard.press('Control+Alt+l')
  await page.locator('.tab-current .tab-dirty').waitFor()
  assert.match(await editor().innerText(), /# Title/)
  await page.keyboard.press('Control+z')
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
  await prefs()
  await select('Markdown')
  const format = () => page.evaluate(file => window.chert.formatDocument(file, '#  Heading\n', null), markdown)
  assert.equal((await format())[0].insert, '# Heading\n')
  await toggle()
  await assert.rejects(format(), /启用/)
  await toggle()
  const local = join(work, 'global')
  const localPackage = join(local, process.platform === 'win32' ? '' : '../lib', 'node_modules', 'prettier')
  await mkdir(join(localPackage, 'plugins'), { recursive: true })
  for (const name of ['standalone.js', 'plugins/babel.js', 'plugins/markdown.js', 'plugins/estree.js']) {
    await copyFile(join(cache, entry.folder, name), join(localPackage, name))
  }
  await writeFile(join(cache, entry.folder, 'standalone.js'), 'throw Error("invalid")')
  await assert.rejects(format(), /校验失败/)
  await close()
  await launch(markdown)
  await select('Markdown')
  await button('重新安装').waitFor()
  await offline(join(packages, 'prettier-3.10.3.tgz'))
  assert.equal((await format())[0].insert, '# Heading\n')
  await remove()
  assert.deepEqual(await readdir(cache), ['services.json'])
  await close()
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')
  env[pathKey] = local + delimiter + env[pathKey]
  await launch(json)
  await select('JSON')
  await action('使用本机版本')
  assert.equal((await state()).json.source, 'local')
  await remove('解除关联')
  assert.ok((await readFile(join(localPackage, 'standalone.js'))).length > 0)
  assert.equal(await readFile(json, 'utf8'), original)
  assert.deepEqual(errors, [])
  console.log('Prettier 升级、格式化和撤销、缓存共享、篡改拒绝与修复、最后引用清理、本机复用通过。')
} catch (reason) {
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(-850))
    await screenshot('failure')
  }
  throw reason
} finally {
  if (app) {
    if (await page.locator('.tab-current .tab-dirty').count()) {
      await page.keyboard.press('Escape')
      await restoreSource()
    }
    await close()
  }
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
