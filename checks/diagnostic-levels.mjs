import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { sourceDirectory } from './bundle-fixtures.mjs'

const invalid = 'int sample(void) { int unused = 1; return 0; }'
const valid = 'int sample(void) { return 0; }'
const script = 'export function test() { const unused = 1; return 0 }'
const fixed = 'export function test() { return 0 }'
const cases = [
  ['sample.c', invalid, valid, '-Wunused-variable', 2, 'hint'],
  ['sample.cpp', invalid, valid, '-Wunused-variable', 2, 'hint'],
  ['test.ts', script, fixed, '6133', 1, 'error'],
  ['check.js', '// @ts-check\n' + script, '// @ts-check\n' + fixed, '6133', 1, 'error'],
  ['settings.toml', '[invalid', '[valid]', null, 1, 'error'],
  ['test.py', 'import os\n', 'pass\n', 'reportUnusedImport', 1, 'error'],
  ['test.css', '.test {}', '.test { color: red }', 'emptyRules', 2, 'hint'],
  ['app.vue', '<template><p>Hi</p></template>\n<style>.test {}</style>', '<template><p>Hi</p></template>', 'emptyRules', 2, 'hint'],
  ['page.html', '<p id="a">1</p><p id="a">2</p>', '<p>OK</p>', 'id-unique', 2, 'warning'],
  ['bus.xml', '<a></b>', '<a/>', 'xml-syntax', 1, 'error'],
  ['bus.json', '{"a":0,"a":1}', '{"a":0}', 'json-duplicate', 2, 'warning'],
  ['bus.yaml', 'a: 0\na: 1', 'a: 0', 'yaml-syntax', 1, 'error'],
  ['main.rs', 'fn main() { let value: bool = 7; }', 'fn main() {}', 'E0308', 1, 'error'],
]
const local = [
  ['java', 'Test.java', 'class Test { int x = ; }', 'class Test {}'],
  ['csharp', 'Test.cs', 'class Test { int x = ; }', 'class Test {}'],
  ['swift', 'test.swift', 'func read( {', 'func read() {}'],
  ['php', 'test.php', '<?php echo ;', '<?php echo 1;'],
  ['ruby', 'test.rb', 'def sample\n', 'def sample\nend\n'],
  ['powershell', 'test.ps1', 'function Read-Sensor {', 'function Read-Sensor {}'],
  ['sql', 'query.sql', 'SELECT (id FROM users;', 'SELECT id FROM users;'],
  ['make', 'Makefile', 'build:\n    cc -o app app.c\n', 'build:\n\tcc -o app app.c\n'],
  ['dockerfile', 'Dockerfile', 'FROM\n', 'FROM alpine\n'],
  ['shell', 'test.sh', 'if true; then\n', 'echo ready\n'],
]
for (const [id, file, text, clean] of local) {
  const warning = id === 'sql' || id === 'powershell'
  cases.push([file, text, clean, undefined, warning ? 2 : 1, warning ? 'warning' : 'error'])
}

const temp = await mkdtemp(join(tmpdir(), 'chert-levels-'))
const root = join(temp, '工程')
const profile = join(temp, 'profile')
const env = { ...process.env, CARGO_NET_OFFLINE: 'true' }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
const errors = []
let app, page
const editor = () => page.getByLabel('代码编辑区', { exact: true })
const button = name => page.getByRole('button', { name, exact: true })
const tree = file => page.locator('.tree-row').getByText(file, { exact: true })
const options = rule => page.locator('#prefs-languages [data-rule=' + JSON.stringify(rule) + ']')

async function launch(...paths) {
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, ...paths] })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForFunction(() => !!window.chert)
  await page.evaluate(() => {
    window.reports = {}
    window.chert.onDiagnostics(({ path, items }) => { window.reports[path] = items })
  })
}

async function install() {
  await launch()
  for (const [directory, ids] of [
    [sourceDirectory, ['web', 'toml', 'python', 'css', 'html', 'vue', 'xml', 'yaml', 'rust']],
    [resolve(process.env.CHERT_LOCAL_PACKS ?? 'artifacts/r125d/offline'), local.map(([id]) => id)],
  ]) {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, directory)
    for (const id of ids) await page.evaluate(id => window.chert.changeLanguage(id, 'offline'), id)
    if (directory === sourceDirectory) await page.evaluate(() => window.chert.changeSupport('jsonService', 'offline'))
  }
  await app.close()
  app = null
}

async function selectFile(file) {
  await tree(file).dblclick()
  await page.locator('.tab-current').filter({ hasText: file }).waitFor()
  await editor().waitFor()
}

async function levels() {
  await button('工作台设置').click()
  await page.locator('#tab-languages').click()
  await button('诊断级别').click()
}

async function replace(text) {
  await editor().focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
}

async function expectMarks(file, level) {
  await page.waitForFunction(({ path, level }) => {
    const one = selector => document.querySelector(selector)
    const tree = one('.tree-row[data-path=' + JSON.stringify(path) + ']')
    const selectors = ['.cm-chert-diagnostic', '.diagnostic-tick', '.problem-item', '.problems-trigger span[data-severity]']
    if (!tree || (tree.dataset.diagnostic ?? null) !== level) return false
    return selectors.every(selector => level
      ? one(selector + '[data-severity=' + level + ']')
      : !one(selector))
  }, { path: join(root, file), level })
}

async function verify([file, , clean, code, severity, level], restore) {
  await selectFile(file)
  const path = join(root, file)
  await page.waitForFunction(path => window.reports[path]?.length, path)
  const items = await page.evaluate(path => window.reports[path], path)
  const item = items.find(item => item.severity === severity && (code === undefined || item.code === code))
  assert.ok(item, file + ' ' + JSON.stringify(items))
  const rule = item.code ? 'code:' + item.code : 'error'
  await expectMarks(file, restore ? null : level)
  await levels()
  const row = options(rule)
  assert.equal(await row.locator('[aria-pressed=true]').getAttribute('data-level'), restore ? 'hidden' : level)
  if (restore) await row.getByRole('button', { name: /^重置/ }).click()
  else await row.locator('[data-level=hidden]').click()
  await button('完成').click()
  await expectMarks(file, restore ? level : null)
  if (restore) {
    await replace(clean)
    await page.keyboard.press('Control+s')
    await page.waitForFunction(path => window.reports[path]?.length === 0, path)
    await expectMarks(file, null)
  }
  console.log(file, item.code ?? 'no code', severity, level, restore ? 'reset and fixed' : 'hidden')
  await closeFile(file)
}

async function closeFile(file) {
  await editor().focus()
  await page.keyboard.press('Control+w')
  await page.locator('.tab-current').filter({ hasText: file }).waitFor({ state: 'detached' })
}

async function unused(file, level) {
  const group = page.locator('.problem-group').filter({ has: page.locator('.problem-file[title=' + JSON.stringify(join(root, file)) + ']') })
  await group.locator('.problem-item[data-severity=' + level + '][title$="-Wunused-variable"]').waitFor()
}

async function mixedLevels() {
  await selectFile('mixed.c')
  await expectMarks('mixed.c', 'hint')
  await unused('strict.c', 'error')
  await unused('mixed.c', 'hint')
  await levels()
  const rule = options('code:-Wunused-variable')
  await rule.getByText('按文件显示').waitFor()
  assert.equal(await rule.locator('[aria-pressed=true]').count(), 0)
  await rule.locator('[data-level=warning]').click()
  await button('完成').click()
  await expectMarks('mixed.c', 'warning')
  await unused('strict.c', 'warning')
  await unused('mixed.c', 'warning')
  await levels()
  await rule.getByRole('button', { name: /^重置/ }).click()
  await button('完成').click()
  await unused('strict.c', 'error')
  await unused('mixed.c', 'hint')
  await levels()
  await options('warning').locator('[data-level=error]').click()
  await button('完成').click()
  await expectMarks('mixed.c', 'error')
  await unused('mixed.c', 'error')
  await levels()
  await options('warning').getByRole('button', { name: /^重置/ }).click()
  await button('完成').click()
  await unused('mixed.c', 'hint')
  await closeFile('mixed.c')
}

async function strictCases() {
  for (const file of ['strict.c', 'strict.cpp']) {
    await selectFile(file)
    await expectMarks(file, 'error')
    await unused(file, 'error')
    await levels()
    assert.equal(await options('code:-Wunused-variable').locator('[aria-pressed=true]').getAttribute('data-level'), 'error')
    await button('完成').click()
    if (file === 'strict.c') await mixedLevels()
    await closeFile(file)
  }
  await selectFile('project.py')
  for (const [code, level] of [['reportAssignmentType', 'hint'], ['reportUndefinedVariable', 'warning']])
    await page.locator('.problem-item[data-severity=' + level + '][title$="' + code + '"]').first().waitFor()
  assert.equal(await page.locator('.problem-item[title$="reportUnusedVariable"]').count(), 0)
  await closeFile('project.py')
  await selectFile('unchecked.js')
  await page.waitForFunction(path => window.reports[path]?.length === 0, join(root, 'unchecked.js'))
  await expectMarks('unchecked.js', null)
}

try {
  await mkdir(root)
  const write = (file, contents) => writeFile(join(root, file), contents)
  for (const [file, source] of cases) await write(file, source)
  await write('strict.c', invalid)
  await write('strict.cpp', invalid)
  await write('mixed.c', invalid)
  await write('compile_commands.json', JSON.stringify(['sample.c', 'sample.cpp', 'strict.c', 'strict.cpp', 'mixed.c'].map(name => ({
    directory: root, file: join(root, name),
    arguments: [name.endsWith('cpp') ? 'clang++' : 'clang', '-Wall',
      ...(name.startsWith('strict') ? ['-Werror'] : []), '-c', join(root, name)],
  }))))
  await write('Cargo.toml', '[package]\nname="diagnostic_levels"\nversion="0.1.0"\nedition="2021"\n[[bin]]\nname="test"\npath="main.rs"\n')
  await write('unchecked.js', 'export function test() { return missing(); }\n')
  await write('tsconfig.json', JSON.stringify({
    compilerOptions: { allowJs: true, checkJs: false, noUnusedLocals: true, noEmit: true },
    include: ['*.js', '*.ts'],
  }))
  await write('pyrightconfig.json', JSON.stringify({
    reportUnusedImport: 'error', reportUnusedVariable: 'none', reportAssignmentType: 'information', reportUndefinedVariable: 'warning',
  }))
  await write('project.py', 'def test():\n    unused = 1\n    mode: int = "idle"\n    return missing\n')
  await install()
  for (const restore of [false, true]) {
    await launch(root)
    if ((await button('问题').getAttribute('aria-expanded')) !== 'true') await button('问题').click()
    for (const sample of cases) await verify(sample, restore)
    if (restore) await strictCases()
    await app.close()
    app = null
  }
  assert.deepEqual(errors, [])
  console.log(cases.length + ' 种语言的原始级别、设置覆盖、重启、重置与修复清除通过。')
} catch (error) {
  if (page && !page.isClosed())
    console.error(await page.locator('.tab-current, .compilation-status, .problem-item, .language-diagnostics').allInnerTexts())
  throw error
} finally {
  if (app) await app.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
