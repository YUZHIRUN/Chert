import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const temporary = resolve(tmpdir())
const fixture = await mkdtemp(join(temporary, 'chert-compile-databases-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
delete env.CHERT_CLANGD
let app, page
const errors = []
const normalized = (path) => path.replaceAll('\\', '/').toLowerCase()

async function launch(project, file, profile = join(fixture, 'profile')) {
  app = await electron.launch({
    executablePath, args: ['.', '--user-data-dir=' + profile, project, file], env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (error) => errors.push(error.message))
  await editor().waitFor()
}
async function close() {
  await app.close()
  app = null
}
const editor = () => page.getByLabel('代码编辑区', { exact: true })
const status = () => page.locator('.compilation-status')
const settings = () => page.getByRole('dialog', { name: '工作台设置' })
const compiler = (name) => settings().getByRole('group', { name, exact: true })
const control = (name) => page.getByRole('button', { name, exact: true })
async function openSettings() {
  await control('工作台设置').click()
  await settings().getByRole('tab', { name: '语言工具', exact: true }).click()
  await settings().getByRole('button', { name: 'C/C++', exact: true }).click()
}
async function choose(project, file) {
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
  }, file)
  await compiler(project).getByRole('button', { name: '选择编译数据库…' }).click()
}
async function loaded(path) {
  await page.waitForFunction((expected) =>
    document.querySelector('.compilation-status')?.title.replaceAll('\\', '/').toLowerCase()
      .split('\n').includes(expected),
  normalized(path))
}
async function containsPath(parent, path) {
  const current = parent.locator('code').filter({ hasText: 'compile_commands.json' })
  await current.first().waitFor()
  assert.ok((await current.allTextContents()).some((value) => normalized(value) === normalized(path)))
}
async function jumpToLine(number) {
  await editor().focus()
  await page.keyboard.press('Control+g')
  const line = page.getByLabel('跳转到行', { exact: true })
  await line.fill(String(number))
  await line.press('Enter')
}
async function makeProject(name) {
  const root = join(fixture, name)
  const source = join(root, 'main.c')
  await mkdir(root)
  await writeFile(source, [
    '#include "mode.h"', 'Mode current;',
    '#ifdef BOARD', 'int boardOnly;', '#else', 'int hostOnly;', '#endif', '',
  ].join('\n'))
  return { root, source }
}
async function makeDatabase(project, folder, variant) {
  const include = join(project.root, variant + '-include')
  const database = join(folder, 'compile_commands.json')
  const header = join(include, 'mode.h')
  await mkdir(folder, { recursive: true })
  await mkdir(include)
  await writeFile(header, 'typedef int Mode;\n' + (variant === 'board' ? '#define BOARD\n' : ''))
  await writeFile(database, JSON.stringify([{
    directory: project.root, file: project.source,
    arguments: ['clang', '-x', 'c', '-I' + include, '-c', project.source],
  }]))
  return { database, header }
}

try {
  const project = await makeProject('variants')
  const host = await makeDatabase(project, join(fixture, 'host'), 'host')
  const board = await makeDatabase(project, join(fixture, 'board'), 'board')
  const automatic = await makeProject('automatic')
  const discovered = await makeDatabase(automatic, join(automatic.root, 'build'), 'auto')

  await launch(project.root, project.source)
  await status().getByText('编译数据库未找到', { exact: true }).waitFor()
  await openSettings()
  await compiler('variants').getByText(/正在使用默认编译参数/).waitFor()
  await choose('variants', host.database)
  await loaded(host.database)
  await containsPath(compiler('variants'), host.database)
  const inactive = name => editor().locator('.cm-line').filter({ hasText: name }).locator('.cm-inactive-code').first()
  await inactive('boardOnly').waitFor({ state: 'attached' })
  assert.equal(await inactive('hostOnly').count(), 0)
  await choose('variants', board.database)
  await loaded(board.database)
  await containsPath(compiler('variants'), board.database)
  await inactive('hostOnly').waitFor({ state: 'attached' })
  assert.equal(await inactive('boardOnly').count(), 0)
  const targets = compiler('variants').getByRole('list', { name: '构建目标' })
  const options = targets.getByRole('button')
  const order = () => options.evaluateAll(buttons => buttons.map(button => button.title))
  assert.equal(await targets.getByRole('listitem').count(), 2)
  const initialOrder = await order()
  assert.equal(await targets.locator('button[aria-pressed=true] svg.lucide-check').count(), 1)
  assert.equal(await targets.locator('svg.lucide-database').count(), 2)
  assert.ok(await options.evaluateAll(buttons => buttons.every(button =>
    button.offsetWidth === button.parentElement.clientWidth && button.offsetTop === buttons[0].offsetTop)))
  await compiler('variants').getByRole('button', {name: host.database, exact: true}).click()
  await loaded(host.database)
  assert.deepEqual(await order(), initialOrder)
  await compiler('variants').getByRole('button', {name: board.database, exact: true}).click()
  await loaded(board.database)
  assert.deepEqual(await order(), initialOrder)
  await settings().getByRole('button', { name: '完成', exact: true }).click()
  await editor().locator('[data-clangd-kind="type"]').getByText('Mode', { exact: true }).waitFor()
  await jumpToLine(2)
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('F12')
  await page.locator('.tab-current').getByTitle(board.header, { exact: true }).waitFor()
  await close()

  await launch(project.root, project.source)
  await page.locator('.tabs').getByTitle(project.source, { exact: true }).first().click()
  await loaded(board.database)
  await openSettings()
  assert.equal(await compiler('variants').getByRole('button', {
    name: board.database, exact: true,
  }).getAttribute('aria-pressed'), 'true')
  const nested = await makeDatabase(project, join(project.root, 'build', 'LongBuildName'.repeat(5), 'board'), 'nested')
  await choose('variants', nested.database)
  await loaded(nested.database)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(810, 720))
  await page.waitForFunction(() => document.querySelector('.compile-choices')?.clientWidth < 430)
  const savedTargets = compiler('variants').getByRole('list', { name: '构建目标' })
  assert.equal(await savedTargets.getByRole('button', { name: nested.database, pressed: true }).count(), 1)
  assert.equal(await savedTargets.evaluate(list => new Set(Array.from(list.querySelectorAll('strong'), label => label.textContent)).size), 3)
  assert.ok(await savedTargets.evaluate(list => {
    const detail = list.closest('.language-detail')
    return detail.scrollWidth === detail.clientWidth &&
      Array.from(list.querySelectorAll('button')).every(button => button.offsetWidth === list.clientWidth)
  }))
  await compiler('variants').getByRole('button', { name: '自动查找' }).click()
  await status().getByText('编译数据库未找到', { exact: true }).waitFor()
  await close()

  await launch(automatic.root, automatic.source)
  await loaded(discovered.database)
  await openSettings()
  await containsPath(compiler('automatic'), discovered.database)
  assert.equal(await compiler('automatic').getByRole('button', {
    name: '自动查找', exact: true,
  }).getAttribute('aria-pressed'), 'true')
  await close()

  const [bswRoot, bswDatabase, preview] = process.argv.slice(2)
  if (bswRoot && bswDatabase) {
    const source = join(bswRoot, 'bsw/BswM/src/BswM.c')
    const profile = join(fixture, 'bsw')
    if (preview) await mkdir(resolve(preview), { recursive: true })
    await launch(bswRoot, source, profile)
    await status().getByText('编译数据库未找到', { exact: true }).waitFor()
    await openSettings()
    await choose(basename(bswRoot), resolve(bswDatabase))
    await loaded(bswDatabase)
    await containsPath(compiler(basename(bswRoot)), bswDatabase)
    if (preview) await page.screenshot({ path: join(resolve(preview), 'bsw-compile-settings.png') })
    await close()
    await launch(bswRoot, source, profile)
    await loaded(bswDatabase)
    const declaration = editor().locator('.cm-line').filter({ hasText: 'BswM_Internal_GetLifecycleStatus(void)' })
    await jumpToLine(208)
    await declaration.locator('[data-clangd-kind="macro"]').getByText('FUNC', { exact: true }).waitFor()
    await declaration.locator('[data-clangd-kind="function"]')
      .getByText('BswM_Internal_GetLifecycleStatus', { exact: true }).waitFor()
    if (preview) await page.screenshot({ path: join(resolve(preview), 'bsw-compile-active.png') })
    console.log('MicaStudio BswM.c: default fallback, graphical selection, loaded path, restart and semantic roles verified.')
  }
  assert.deepEqual(errors, [])
  console.log('Compilation database auto discovery, graphical selection, target switching, definition, persistence and project isolation passed.')
} catch (error) {
  if (page && !page.isClosed())
    console.error((await page.locator('body').innerText().catch(String)).slice(-4800))
  throw error
} finally {
  if (app) await close()
  if (dirname(fixture) === temporary && basename(fixture).startsWith('chert-compile-databases-'))
    await rm(fixture, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
