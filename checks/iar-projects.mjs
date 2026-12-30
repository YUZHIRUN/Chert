import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const directory = await mkdtemp(join(tmpdir(), 'chert-iar-'))
const profile = join(directory, 'profile')
const env = { ...process.env }
delete env.CHERT_CLANGD_COMPILE_COMMANDS
delete env.CHERT_CLANGD
delete env.ELECTRON_RUN_AS_NODE
const normalize = (path) => path.replaceAll('\\', '/').toLowerCase()
const real = process.argv[2] && resolve(process.argv[2])
const fixture = real ? dirname(real) : join(directory, 'fixture')
const project = real || join(fixture, 'fixture.eww')
const database = join(fixture, '.chert', 'compile', 'Debug', 'compile_commands.json')
const errors = []
let app
let page

async function launch(paths = []) {
  app = await electron.launch({
    executablePath, args: ['.', '--user-data-dir=' + profile, ...paths], env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', error => errors.push(error.message))
}

async function close() {
  await app.close()
  app = null
}
const settings = () => page.getByRole('dialog', { name: '工作台设置' })
const target = (name) => settings().getByRole('button', { name: new RegExp('^' + name + '\\b') })
const prompt = () => page.locator('dialog.iar-target-prompt')
const statusChoice = () => page.getByRole('button', { name: '选择 IAR 构建配置', exact: true })
const editor = () => page.getByLabel('代码编辑区', { exact: true })
async function openSettings() {
  if (await settings().isVisible()) return
  await page.getByRole('button', { name: '工作台设置', exact: true }).click()
  await settings().getByRole('tab', { name: '语言工具', exact: true }).click()
  await settings().getByRole('button', { name: 'C/C++', exact: true }).click()
}
async function loaded(expected = database) {
  await settings().getByText(expected, { exact: true }).first().waitFor()
  const progress = settings().getByText('后台索引完成', { exact: true })
  await progress.waitFor({ timeout: 120_000 })
}
async function makeFixture() {
  await mkdir(join(fixture, 'Debug', 'BrowseInfo'), { recursive: true })
  await mkdir(join(fixture, 'Release', 'BrowseInfo'), { recursive: true })
  const projectFile = join(fixture, 'fixture.ewp')
  await writeFile(project, '<workspace><project><path>$WS_DIR$\\fixture.ewp</path></project></workspace>')
  const configuration = (name) => '<configuration><name>' + name +
    '</name><toolchain><name>ARM</name></toolchain><settings><data><option><name>BrowseInfoPath</name>' +
    '<state>$PROJ_DIR$\\' + name + '\\BrowseInfo</state></option></data></settings></configuration>'
  await writeFile(projectFile, '<project>' + configuration('Debug') + configuration('Release') + configuration('Missing') + '</project>')
  const source = join(fixture, 'app.c')
  const include = join(fixture, 'include')
  await mkdir(include)
  await writeFile(join(include, 'board.h'), 'typedef int BoardMode;\n')
  await writeFile(source, '#include "board.h"\nBoardMode mode;\n')
  await writeFile(join(fixture, 'Debug', 'BrowseInfo', 'app.xcl'), '"' + source + '"\n-I\n' + include + '\n-DCHERT_DEBUG=1\n')
  await writeFile(join(fixture, 'Release', 'BrowseInfo', 'app.xcl'), '"' + source + '"\n-I\n' + include + '\n-DCHERT_RELEASE=1\n')
  await writeFile(join(fixture, 'Debug', 'BrowseInfo', 'stale.xcl'), '"' + join(fixture, 'deleted.c') + '"\n')
}

async function verifyDelayedConfiguration() {
  const release = join(fixture, '.chert', 'compile', 'Release', 'compile_commands.json')
  const { result } = JSON.parse(await readFile(join(dirname(release), 'chert-iar.json'), 'utf8'))
  let stderr = ''
  app.process().stderr.on('data', chunk => { stderr += chunk })
  await app.evaluate(({ ipcMain }, generated) => {
    ipcMain.removeHandler('chert:generateIarDatabase')
    ipcMain.handle('chert:generateIarDatabase', () => new Promise(resolve => {
      globalThis.completeIarGeneration = () => resolve(generated)
    }))
  }, result)
  await target('Release').click()
  await settings().getByText(/正在生成 IAR 编译数据库/).first().waitFor()
  // Hold the switch beyond the editor debounce so a premature fallback would miss include/board.h.
  await page.waitForTimeout(1350)
  await app.evaluate(() => globalThis.completeIarGeneration())
  await loaded(release)
  await page.waitForFunction(expected =>
    document.querySelector('.compilation-status')?.title.replaceAll('\\', '/').toLowerCase()
      .split('\n').includes(expected), normalize(release))
  assert.doesNotMatch(stderr, /IncludeCleaner:.*board\.h/)
  assert.equal(await settings().getByText(/找不到 \d+ 个头文件/).count(), 0)
  await settings().getByRole('button', { name: '完成', exact: true }).click()
  await editor().focus()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText('#include "genuine_missing.h"\n')
  const warning = page.getByRole('button', { name: '缺少头文件 · 1', exact: true })
  await warning.waitFor()
  assert.match(await warning.getAttribute('title'), /genuine_missing\.h/)
  await page.keyboard.press('Control+z')
  await warning.waitFor({ state: 'hidden' })
  console.log('IAR · waited for compilation options and preserved genuine missing header diagnostics')
}

try {
  if (!real) {
    await makeFixture()
    await launch()
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, project)
    await page.getByRole('button', { name: '文件', exact: true }).click()
    assert.equal(await page.getByRole('menuitem', { name: '打开 IAR 工程…', exact: true }).count(), 0)
    await page.getByRole('menuitem', { name: /^打开文件…/ }).click()
    await electron.trust(page)
  } else {
    await launch([fixture])
  }
  await prompt().getByRole('heading', { name: '检测到 IAR 工程' }).waitFor()
  assert.equal(await settings().isVisible(), false)
  assert.equal(await editor().count(), 0)
  await prompt().getByRole('button', { name: '选择配置', exact: true }).click()
  await prompt().getByRole('heading', { name: '选择构建配置' }).waitFor()
  await prompt().getByRole('button', { name: '稍后', exact: true }).click()
  await prompt().waitFor({ state: 'hidden' })
  assert.equal(await settings().isVisible(), false)
  await statusChoice().click()
  await prompt().getByRole('heading', { name: '选择构建配置' }).waitFor()
  await prompt().getByRole('button', { name: 'Debug', exact: true }).click()
  await prompt().waitFor({ state: 'hidden' })
  assert.equal(await settings().isVisible(), false)
  await openSettings()
  await loaded()
  assert.equal(await target('Debug').getAttribute('aria-pressed'), 'true')
  const first = await stat(database)
  const entries = JSON.parse(await readFile(database, 'utf8'))
  assert.ok(entries.length >= (real ? 550 : 1))
  assert.ok(entries.every(item => Array.isArray(item.arguments) && item.arguments[0] === 'clang'))
  assert.equal(await editor().count(), 0)
  if (!real) {
    await target('Release').click()
    const release = join(fixture, '.chert', 'compile', 'Release', 'compile_commands.json')
    await loaded(release)
    const releaseEntries = JSON.parse(await readFile(release, 'utf8'))
    assert.ok(releaseEntries[0].arguments.includes('-DCHERT_RELEASE=1'))
    await target('Missing').click()
    await settings().getByText(/没有可用的 IAR BrowseInfo 构建记录|没有指向当前工程的有效/).waitFor()
    await target('Debug').click()
    await loaded()
  }
  await close()

  const source = real ? join(fixture, 'ASW', 'CDD', 'CDD_SMI230.c') : join(fixture, 'app.c')
  assert.ok(entries.some(item => normalize(item.file) === normalize(source)))
  await launch([real ? project : join(fixture, 'fixture.ewp'), source])
  await editor().waitFor()
  await page.waitForFunction(expected =>
    document.querySelector('.compilation-status')?.title.replaceAll('\\', '/').toLowerCase()
      .split('\n').includes(expected), normalize(database))
  assert.equal(await prompt().isVisible(), false)
  await openSettings()
  await loaded()
  const statusBox = settings().locator('.compile-status-box')
  assert.equal(await statusBox.locator('details').first().getAttribute('open'), null)
  assert.equal(await statusBox.evaluate(box =>
    getComputedStyle(box.querySelector('code')).fontFamily === getComputedStyle(box).fontFamily), true)
  assert.equal(await target('Debug').getAttribute('aria-pressed'), 'true')
  assert.equal((await stat(database)).mtimeMs, first.mtimeMs)
  assert.equal(await settings().getByText(/找不到 \d+ 个头文件/).count(), 0)
  if (!real) await verifyDelayedConfiguration()
  assert.deepEqual(errors, [])
  console.log('IAR · ' + entries.length + ' translation units; selected Debug remembered; unchanged database reused; background index completed')
} finally {
  if (app) await close()
  await rm(directory, { recursive: true, force: true })
}
