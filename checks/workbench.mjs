import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { execFileSync } from 'node:child_process'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

for (const file of await readdir('ui', { recursive: true })) {
  if (!file.endsWith('.vue')) continue
  const markup = await readFile(join('ui', file), 'utf8')
  if (file !== 'MicaSelect.vue') {
    assert.doesNotMatch(markup, /<(?:select|datalist)\b/i, file + ' 请使用 MicaSelect，避免系统下拉样式')
  }
  if (file !== 'MicaCheckbox.vue') {
    assert.doesNotMatch(markup, /<input\b[^>]*\btype=["']checkbox["']|\brole=["']checkbox["']/i, file + ' 请使用 MicaCheckbox')
  }
}

const runDir = await mkdtemp(join(tmpdir(), 'chert-dev-check-'))
const project = join(runDir, '动力控制')
const screenshots = resolve('artifacts', 'windows-preview')
await mkdir(project)
await mkdir(screenshots, { recursive: true })
const file = join(project, 'main.c')
const header = join(project, 'counter.h')
const source = '#include "counter.h"\r\nint main(void) {\r\n    return add_one(3);\r\n}\r\n'
await writeFile(file, '\uFEFF' + source)
await writeFile(join(project, 'signal.rs'), '// 信号路由\n// 🚗 计数器\nfn main() {}\n')
await mkdir(join(project, 'target'))
await writeFile(join(project, 'target', 'ignored.rs'), '计数器')
await writeFile(join(project, 'binary.dat'), Buffer.from('二进制\x00计数器'))
await writeFile(
  header,
  '#pragma once\nstatic inline int add_one(int value) { return value + 1; }\n',
)
await writeFile(join(project, 'compile_flags.txt'), '-xc\n-std=c11\n')
async function windowsTree(app) {
  if (process.platform !== 'win32') return null
  const args = [
    '-NoProfile',
    '-File',
    resolve('checks/windows-processes.ps1'),
    '-RootProcess',
    String(await app.evaluate(() => process.pid)),
  ]
  const options = { encoding: 'utf8', windowsHide: true, timeout: 20000 }
  let output
  try {
    output = execFileSync('powershell.exe', args, options)
  } catch (error) {
    if (error.code !== 'ETIMEDOUT') throw error
    console.warn('Windows 内存采样超时，本次仅记录进程树。')
    output = execFileSync('powershell.exe', [...args, '-InventoryOnly'], options)
  }
  return JSON.parse(output.replace(/^\uFEFF/, ''))
}
const errors = []
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
if (env.CHERT_TEST_NO_CLANGD === '1') env.CHERT_CLANGD = join(runDir, 'missing-clangd')
async function launch(name, ...paths) {
  const start = performance.now()
  const app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(runDir, name), ...paths],
    env,
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.on('pageerror', (error) => {
    errors.push(error.message)
    console.error('界面异常', error)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('界面日志', msg.text())
  })
  page.on('requestfailed', (request) =>
    console.error('资源加载失败', request.url(), request.failure()),
  )
  page.setDefaultTimeout(12000)
  return { app, page, start }
}
const welcome = await launch('welcome')
try {
  await welcome.page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  assert.equal(await welcome.page.locator('.welcome .recent').count(), 0)
  const actions = welcome.page.getByRole('group', { name: '开始', exact: true }).getByRole('button')
  const boxes = await actions.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()))
  assert.equal(boxes.length, 3)
  assert.ok(boxes.every((box, index) => box.x === boxes[0].x && (!index || box.y > boxes[index - 1].bottom)),
    '没有最近工程时，三个入口应当独立成行')
  assert.equal(await welcome.page.evaluate(() => window.chert.preloadEditor), false)
  assert.equal(await welcome.page.evaluate(() => Array.from(document.styleSheets)
    .some(sheet => /\/(EditorPane|SettingsDialog)-/.test(sheet.href))), false)
  await welcome.page.screenshot({ path: join(screenshots, 'welcome.png') })
  const toolbarButton = name => welcome.page.getByRole('button', { name, exact: true })
  await toolbarButton('源代码管理').click()
  await toolbarButton('打开 Git 工程…').waitFor()
  await toolbarButton('源代码管理').click()
  await toolbarButton('集成终端').click()
  await welcome.page.getByRole('region', { name: '集成终端' }).getByRole('button', { name: '打开工程…' }).waitFor()
  await toolbarButton('隐藏终端面板').click()
  const openSettings = welcome.page.getByRole('button', { name: '工作台设置', exact: true })
  const settingsBackdrop = () =>
    welcome.page
      .getByRole('dialog', { name: '工作台设置' })
      .evaluate((element) => getComputedStyle(element, '::backdrop').animationName)
  await welcome.page.emulateMedia({ reducedMotion: 'reduce' })
  await openSettings.click()
  assert.equal(await settingsBackdrop(), 'none')
  await welcome.page.keyboard.press('Escape')
  await welcome.page.emulateMedia({ reducedMotion: 'no-preference' })
  await openSettings.click()
  assert.equal(await settingsBackdrop(), 'chert-modal-fade-in')
  assert.equal(
    await welcome.page.getByRole('dialog', { name: '工作台设置' }).evaluate(
      (element) => getComputedStyle(element).animationName,
    ),
    'none',
  )
  await welcome.page.getByRole('button', { name: '深色', exact: true }).click()
  assert.equal(await welcome.page.locator('html').getAttribute('data-theme'), 'dark')
  await welcome.page.screenshot({ path: join(screenshots, 'appearance.png') })
  const prefs = welcome.page.getByRole('dialog')
  const measureSettings = () => prefs.evaluate((dialog) => {
    const appearance = dialog.querySelector('#prefs-appearance')
    const theme = appearance.querySelector('.theme-options button')
    const icon = theme.querySelector('svg').getBoundingClientRect()
    const label = theme.querySelector('strong').getBoundingClientRect()
    const footer = dialog.querySelector('.prefs-foot').getBoundingClientRect()
    const frame = dialog.getBoundingClientRect()
    return {
      width: frame.width,
      height: frame.height,
      availableWidth: window.innerWidth - 40,
      availableHeight: window.innerHeight - 40,
      appearanceOverflow: appearance.scrollHeight - appearance.clientHeight,
      themeAligned: label.left > icon.right && Math.abs(label.y + label.height / 2 - icon.y - icon.height / 2) < 1,
      footerInside: footer.bottom <= frame.bottom,
    }
  })
  for (const size of [[1240, 800], [952, 528]]) {
    const [width, height] = size
    await welcome.app.evaluate(
      ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height),
      size,
    )
    await welcome.page.waitForFunction(
      ([width, height]) => Math.abs(window.innerWidth - width) <= 4 && Math.abs(window.innerHeight - height) <= 4,
      [width, height],
    )
    const settings = await measureSettings()
    assert.ok(Math.abs(settings.width - Math.min(1140, settings.availableWidth)) < 1)
    assert.ok(Math.abs(settings.height - Math.min(716, settings.availableHeight)) < 1)
    assert.equal(settings.appearanceOverflow, 0)
    assert.ok(settings.themeAligned)
    assert.ok(settings.footerInside)
  }
  await welcome.page.getByRole('tab', { name: '编辑器' }).click()
  const editorSettings = prefs.getByRole('tabpanel', { name: '编辑器' })
  await editorSettings.getByRole('group', { name: '代码字体' }).scrollIntoViewIfNeeded()
  assert.ok(await editorSettings.evaluate((element) => element.scrollTop > 0))
  assert.ok((await measureSettings()).footerInside)
  await welcome.page.getByRole('tab', { name: '外观' }).click()
  await welcome.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 800))
  console.log('工作台设置的默认尺寸、矮窗口外观完整显示及编辑设置滚动通过。')
  await welcome.page.mouse.click(5, 90)
  assert.ok(await prefs.isVisible())
  await welcome.page.getByRole('button', { name: '完成', exact: true }).focus()
  await welcome.page.keyboard.press('Tab')
  assert.equal(await welcome.page.evaluate(() => document.activeElement.id), 'tab-appearance')
  await welcome.page.keyboard.press('Shift+Tab')
  assert.equal(await welcome.page.evaluate(() => document.activeElement.textContent), '完成')
  await welcome.page.getByRole('tab', { name: '编辑器' }).click()
  await welcome.page.getByRole('switch', { name: '长行自动折行' }).click()
  await welcome.page.getByRole('switch', { name: '显示行号' }).click()
  await welcome.page.getByRole('button', { name: '增大字号' }).click()
  await welcome.page.keyboard.press('Escape')
  assert.ok(
    await welcome.page
      .getByRole('button', { name: '工作台设置' })
      .evaluate((el) => el === document.activeElement),
  )
  await welcome.page.getByRole('button', { name: '新建文件', exact: false }).click()
  await welcome.page.getByLabel('代码编辑区').waitFor()
  await welcome.page.locator('.cm-lineWrapping').waitFor()
  assert.equal(await welcome.page.locator('.cm-lineNumbers').count(), 0)
  assert.equal(
    await welcome.page
      .locator('.code-host')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--code-size')),
    '15px',
  )
  await welcome.page.keyboard.insertText('开发验证')
  assert.ok(await welcome.page.locator('.dirty').count())
  const created = join(project, 'draft.c')
  await welcome.app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
  }, created)
  await welcome.page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await welcome.page.locator('.tab-current').filter({ hasText: 'draft.c' }).waitFor()
  assert.equal(await readFile(created, 'utf8'), '开发验证')

  await welcome.page.keyboard.insertText('未保存修改')
  const discard = welcome.page.getByRole('alertdialog', { name: '放弃未保存的修改？' })
  const closeTab = welcome.page.getByRole('button', { name: '关闭 draft.c', exact: true })
  const continueEditing = discard.getByRole('button', { name: '继续编辑' })
  await closeTab.click()
  await discard.getByText('「draft.c」的修改将丢失。').waitFor()
  assert.equal(
    await discard.evaluate((element) => getComputedStyle(element, '::backdrop').animationName),
    'chert-modal-fade-in',
  )
  await continueEditing.evaluate((button) => {
    if (button !== document.activeElement) throw Error('确认框必须聚焦安全操作')
  })
  await welcome.page.screenshot({ path: join(screenshots, 'discard-dark.png') })
  await welcome.page.keyboard.press('Enter')
  await discard.waitFor({ state: 'hidden' })
  assert.equal(await closeTab.evaluate((button) => button === document.activeElement), true)
  const draftText = welcome.page.getByLabel('代码编辑区', { exact: true }).getByText('开发验证未保存修改', { exact: true })
  await draftText.waitFor()
  await closeTab.click()
  await discard.getByRole('button', { name: '关闭提示' }).click()
  await discard.waitFor({ state: 'hidden' })
  await draftText.waitFor()
  await closeTab.click()
  await discard.getByRole('button', { name: '放弃修改' }).click()
  await closeTab.waitFor({ state: 'hidden' })
  assert.equal(await readFile(created, 'utf8'), '开发验证')

  const sessionFolder = join(runDir, 'welcome', 'sessions')
  const [session] = (await readdir(sessionFolder)).filter((name) => name.endsWith('.json'))
  assert.ok(session)
  const blockedWrite = join(sessionFolder, session + '.tmp')
  // The previous tab close can still be atomically replacing this session via the same .tmp file.
  const deadline = performance.now() + 2000
  for (;;) {
    try {
      await mkdir(blockedWrite)
      break
    } catch (error) {
      if (error.code !== 'EEXIST' || performance.now() >= deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  try {
    await welcome.page.getByRole('button', { name: '关闭窗口', exact: true }).click()
    const failure = welcome.page.getByRole('alertdialog', { name: '无法保存窗口会话' })
    await failure.getByText('窗口仍然打开。你可以继续编辑或另存文件。').waitFor()
    await failure.getByRole('button', { name: '关闭', exact: true }).click()
    await failure.waitFor({ state: 'hidden' })
    assert.equal(welcome.page.isClosed(), false)
  } finally {
    await rmdir(blockedWrite)
  }
  console.log('Chert 放弃修改和会话保存失败弹窗通过。')
} catch (error) {
  console.error(await welcome.page.locator('body').innerText().catch(String), errors)
  throw error
} finally {
  await welcome.app.close()
}

const recentRoots = [project, ...Array.from({ length: 7 }, (_, index) => join(runDir, '控制器-' + index, 'IAR'))]
await mkdir(join(runDir, 'recent'))
await Promise.all(recentRoots.slice(1).map(path => mkdir(path, { recursive: true })))
await writeFile(join(runDir, 'recent', 'recent.json'), JSON.stringify(recentRoots))
const recentWindow = await launch('recent', project)
try {
  const { page, app } = recentWindow
  const home = page.locator('.welcome')
  const entries = home.locator('.recent')
  await entries.last().waitFor()
  assert.deepEqual(await entries.evaluateAll(items => items.map(item => item.title)), recentRoots)
  assert.match(await entries.last().locator('small').innerText(), /控制器-6$/)
  for (const [width, height, columns] of [[1280, 760, 2], [740, 480, 1]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height])
    await page.waitForFunction(width => Math.abs(innerWidth - width) <= 4, width)
    const layout = await home.evaluate(element => {
      const list = element.querySelector('.welcome-projects')
      return {
        columns: getComputedStyle(list).gridTemplateColumns.split(' ').length,
        overflow: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
        scrollable: list.scrollHeight > list.clientHeight,
      }
    })
    assert.deepEqual(layout, { columns, overflow: false, scrollable: columns === 1 })
  }
  await entries.last().click()
  await electron.trust(page)
  await page.waitForFunction(path => document.querySelector('.project-chip')?.title === path, recentRoots.at(-1))
} finally {
  await recentWindow.app.close()
}

const restored = await launch('welcome', project)
try {
  const { page, app } = restored
  await page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.keyboard.press('Control+Shift+f')
  await page.getByLabel('搜索文件内容').fill('计数器')
  await page.locator('.match-list .match-hit').filter({ hasText: '🚗' }).click()
  await page.locator('.shell > footer').filter({ hasText: '行 2，列 7' }).waitFor()
  await page.locator('.cm-lineWrapping').waitFor()
  assert.equal(await page.locator('.cm-lineNumbers').count(), 0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(740, 480))
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: '编辑器' }).click()
  const frame = await page.getByRole('dialog').boundingBox()
  const apply = await page.getByRole('button', { name: '完成' }).boundingBox()
  const viewport = await page.evaluate(() => [innerWidth, innerHeight])
  assert.ok(
    frame.x >= 0 &&
      frame.y >= 0 &&
      frame.x + frame.width <= viewport[0] &&
      apply.y + apply.height <= viewport[1],
  )
  assert.equal(await page.getByLabel('代码字号').inputValue(), '15')
  await page.keyboard.press('Escape')
} finally {
  await restored.app.close()
}
const { app, page, start } = await launch('editor', project, file)
try {
  const editor = page.getByLabel('代码编辑区')
  await editor.waitFor()
  await page.locator('.cm-line').filter({ hasText: 'return add_one' }).waitFor()
  const editableMs = Math.round(performance.now() - start)
  assert.equal(await page.evaluate(() => window.chert.preloadEditor), true)
  const stats = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((p) => ({ type: p.type, workingSetKiB: p.memory.workingSetSize })),
  )
  if (process.env.CHERT_TEST_NO_CLANGD !== '1')
    await page.locator('.cm-content [data-clangd-kind]').getByText('add_one', { exact: true }).waitFor()
  const idleTree = await windowsTree(app)
  if (idleTree) {
    assert.ok(idleTree.some((p) => p.name === 'chert-core.exe'))
    assert.equal(idleTree.some((p) => p.name === 'clangd.exe'), process.env.CHERT_TEST_NO_CLANGD !== '1')
  }
  await page.screenshot({ path: join(screenshots, 'workbench.png') })
  await page.getByRole('button', { name: '工作台设置', exact: true }).click()
  await page.getByRole('button', { name: '浅色', exact: true }).click()
  await page.screenshot({ path: join(screenshots, 'settings-light.png') })
  await page.getByRole('tab', { name: '编辑器' }).click()
  await page.screenshot({ path: join(screenshots, 'settings-editor.png') })
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await page.keyboard.press('Control+g')
  await page.getByLabel('跳转到行', { exact: true }).fill('300')
  await page.keyboard.press('Enter')
  await page.getByRole('alert').filter({ hasText: '有效的行号' }).waitFor()
  await page.getByLabel('跳转到行', { exact: true }).fill('3:5')
  await page.keyboard.press('Enter')
  const status = page.locator('.shell > footer')
  await status.filter({ hasText: '行 3，列 5' }).waitFor()
  const tabStrip = page.getByLabel('打开的文件')
  await tabStrip.locator('.tab-current').waitFor()
  assert.equal(await tabStrip.getByRole('button', { name: /^(前进|后退)$/ }).count(), 0)
  const fold = page.locator('.cm-foldGutter [title="折叠行"]:visible')
  const declaration = editor.locator('.cm-line').filter({ hasText: 'int main' })
  await fold.waitFor()
  const marker = await fold.boundingBox()
  const code = await declaration.boundingBox()
  const numbers = await page.locator('.cm-lineNumbers').boundingBox()
  assert.ok(marker && code && numbers)
  assert.ok(Math.abs(marker.y + marker.height / 2 - (code.y + code.height / 2)) <= 1)
  assert.ok(marker.x >= numbers.x + numbers.width && code.x - (marker.x + marker.width) >= 3)
  await fold.click()
  await editor.locator('.cm-foldPlaceholder').waitFor()
  await page.locator('.cm-foldGutter [title="展开行"]:visible').click()
  await editor.locator('.cm-line').filter({ hasText: 'return add_one' }).waitFor()
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('// 中文保存验证')
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => !document.querySelector('.dirty'))
  const written = await readFile(file, 'utf8')
  assert.equal(written, '\uFEFF' + source + '// 中文保存验证')
  await page.keyboard.press('Control+p')
  await page.getByLabel('搜索文件名').fill('coun')
  await page.locator('.result').filter({ hasText: 'counter.h' }).waitFor()
  await page.keyboard.press('Control+Shift+f')
  await page.getByLabel('搜索文件内容').fill('计数器')
  const hits = page.locator('.match-list .match-hit').filter({ hasText: '计数器' })
  await page.locator('.search-results[aria-busy="false"]').waitFor()
  assert.equal(await hits.count(), 2)
  await hits.filter({ hasText: '🚗' }).click()
  await page.locator('.tab-current').filter({ hasText: 'signal.rs' }).waitFor()
  await page.locator('.shell > footer').filter({ hasText: '行 2，列 7' }).waitFor()
  await page.screenshot({ path: join(screenshots, 'project-search.png') })
  await page.keyboard.press('Alt+ArrowLeft')
  assert.equal(await page.locator('.tab-current .document-name').textContent(), 'signal.rs')
  await page.locator('.tab > button:first-child').filter({ hasText: 'main.c' }).click()
  await page.getByRole('button', { name: '工程文件树', exact: true }).click()
  await editor.click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Home')
  // Home can land on indentation or the start of the line. Select the identifier by text offset.
  const point = await editor.evaluate((el) => {
    const line = [...el.querySelectorAll('.cm-line')].find((row) =>
      row.textContent.includes('return add_one'),
    )
    const nodes = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      const i = node.textContent.indexOf('add_one')
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(node, i + 2)
      range.setEnd(node, i + 3)
      const rect = range.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }
    throw Error('没有找到函数名')
  })
  await page.mouse.click(point.x, point.y)
  await page.keyboard.press('F12')
  if (process.env.CHERT_TEST_NO_CLANGD === '1') {
    await page.getByRole('alert').filter({ hasText: 'clangd' }).waitFor()
  } else {
    await page.locator('.tab-current').filter({ hasText: 'counter.h' }).waitFor()
    await page.locator('footer').filter({ hasText: '行 2' }).waitFor()
    await page.screenshot({ path: join(screenshots, 'definition.png') })
  }
  const languageTree = await windowsTree(app)
  if (languageTree && process.env.CHERT_TEST_NO_CLANGD !== '1')
    assert.ok(languageTree.some((p) => p.name === 'clangd.exe'))
  await page.locator('.tab>button:first-child').filter({ hasText: 'main.c' }).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('；继续编辑')
  await page.keyboard.press('Control+Shift+f')
  await page.getByLabel('搜索文件内容').fill('继续编辑')
  await page.locator('.match-list button').filter({ hasText: '继续编辑' }).waitFor()
  await page.getByRole('button', { name: '工程文件树', exact: true }).click()
  await writeFile(file, '/* 来自其他程序 */\r\n')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, file)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+o' : 'Control+o')
  await page.locator('.tab-current').filter({ hasText: 'main.c' }).waitFor()
  await page.keyboard.press('Control+s')
  await page.getByRole('alert').filter({ hasText: '其他程序修改' }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '/* 来自其他程序 */\r\n')
  assert.equal(await page.locator('.dirty').count(), 1)
  assert.deepEqual(errors, [])
  const evidence = {
    editableMs,
    electronProcesses: stats,
    idleTree,
    languageTree,
    checks: [
      '欢迎页',
      '设置遮罩、关闭焦点、字号、行号、折行',
      '行列跳转、标签栏和折叠边栏对齐',
      '跨文件正文搜索、UTF-16 列和未保存编辑',
      '新建',
      '真实编辑与保存',
      'BOM 与 CRLF',
      '工程文件搜索',
      process.env.CHERT_TEST_NO_CLANGD === '1' ? 'clangd 缺失提示' : '跨文件 F12',
      '外部修改保护',
    ],
    screenshots,
  }
  const name = process.env.CHERT_TEST_NO_CLANGD === '1' ? 'missing-clangd.json' : 'acceptance.json'
  await writeFile(join(screenshots, name), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence, null, 2))
} catch (error) {
  await page.screenshot({ path: join(screenshots, 'failed.png') }).catch(console.error)
  console.error(await page.locator('body').innerText().catch(String), errors)
  throw error
} finally {
  await app.close()
}

const reopened = await launch('editor', project, file)
try {
  const { page } = reopened
  await page.locator('.tab-current .dirty').waitFor()
  await page.locator('.cm-line').filter({ hasText: '继续编辑' }).waitFor()
  assert.equal(await page.locator('.tab>button:first-child').filter({ hasText: 'main.c' }).count(), 1)
  assert.equal(await page.locator('.tree-root').count(), 1)
  assert.equal(await readFile(file, 'utf8'), '/* 来自其他程序 */\r\n')
  assert.deepEqual(errors, [])
} finally {
  await reopened.app.close()
}

const filesProject = join(runDir, '文件操作')
const sourceFolder = join(filesProject, 'src')
const targetFolder = join(filesProject, 'dst')
await mkdir(sourceFolder, { recursive: true })
await mkdir(targetFolder)
await writeFile(join(sourceFolder, 'sample.txt'), '初始内容\n')
await writeFile(join(filesProject, 'batch.txt'), '批量处理\n')
await writeFile(join(filesProject, 'trash-me.txt'), '临时测试文件\n')
const fileCheck = await launch('file-operations', filesProject)
try {
  const { page, app } = fileCheck
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      globalThis.r01Clipboard = text
    }
  })
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  const row = (name) => tree.getByRole('button', { name, exact: true })
  const menu = page.getByRole('menu', { name: '项目文件操作' })
  const action = (name) => menu.getByRole('menuitem', { name, exact: true })
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const active = page.locator('.tab-current .document-name')
  const alert = page.getByRole('alert')
  const context = async (name) => {
    await row(name).click({ button: 'right' })
    await menu.waitFor()
  }
  const naming = async (item, command, name, submit) => {
    await context(item)
    await action(command).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('名称').fill(name)
    await dialog.getByRole('button', { name: submit, exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }

  await context('文件操作')
  assert.equal(await action('移至回收站…').count(), 0)
  await page.keyboard.press('Escape')
  await naming('文件操作', '新建文件夹…', '新目录', '创建')
  await row('新目录').waitFor()
  await naming('新目录', '新建文件…', '新文件.txt', '创建')
  await active.filter({ hasText: '新文件.txt' }).waitFor()
  assert.equal(await readFile(join(filesProject, '新目录', '新文件.txt'), 'utf8'), '')

  await row('src').click()
  await row('dst').click()
  await row('sample.txt').click()
  await editor.focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('未保存内容')
  await page.locator('.tab-current .dirty').waitFor()
  await naming('sample.txt', '重命名…', 'renamed.txt', '重命名')
  await active.filter({ hasText: 'renamed.txt' }).waitFor()
  await editor.getByText('未保存内容', { exact: true }).waitFor()
  assert.equal(await readFile(join(sourceFolder, 'renamed.txt'), 'utf8'), '初始内容\n')

  await row('renamed.txt').focus()
  await page.keyboard.press('Control+x')
  await row('dst').focus()
  await page.keyboard.press('Control+v')
  await tree.getByTitle(join(targetFolder, 'renamed.txt'), { exact: true }).waitFor()
  await tree.getByTitle(join(sourceFolder, 'renamed.txt'), { exact: true }).waitFor({ state: 'hidden' })
  await page.waitForFunction(() =>
    document.querySelector('.tab-current button').title.includes('dst'),
  )
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => !document.querySelector('.tab-current .dirty'))
  assert.equal(await readFile(join(targetFolder, 'renamed.txt'), 'utf8'), '初始内容\n未保存内容')

  await context('renamed.txt')
  await page.screenshot({ path: join(screenshots, 'r01-file-menu.png') })
  await action('复制相对路径').click()
  const relativePath = await app.evaluate(() => globalThis.r01Clipboard)
  assert.equal(relativePath, join('dst', 'renamed.txt'))
  await context('renamed.txt')
  await action('复制路径').click()
  assert.equal(await app.evaluate(() => globalThis.r01Clipboard), join(targetFolder, 'renamed.txt'))
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = (path) => {
      globalThis.r01Revealed = path
    }
  })
  await context('renamed.txt')
  await action('在系统文件管理器中显示').click()
  await app.evaluate(async () => {
    for (let attempt = 0; attempt < 20 && !globalThis.r01Revealed; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 25))
  })
  assert.equal(await app.evaluate(() => globalThis.r01Revealed), join(targetFolder, 'renamed.txt'))

  await context('renamed.txt')
  await action('复制').click()
  await context('dst')
  await action('粘贴').click()
  await row('renamed copy.txt').waitFor()
  const original = join(targetFolder, 'renamed.txt')
  assert.equal(
    await readFile(join(targetFolder, 'renamed copy.txt'), 'utf8'),
    await readFile(original, 'utf8'),
  )

  await row('batch.txt').click()
  await row('trash-me.txt').click({ modifiers: ['Control'] })
  await context('batch.txt')
  await action('复制').click()
  await context('dst')
  await action('粘贴').click()
  await page.waitForFunction(() => {
    const paths = [...document.querySelectorAll('.tree-row')].map(
      (entry) => entry.dataset.path || '',
    )
    return (
      paths.some((path) => path.endsWith('dst\\batch.txt')) &&
      paths.some((path) => path.endsWith('dst\\trash-me.txt'))
    )
  })
  await row('renamed.txt').click()

  await writeFile(join(sourceFolder, 'renamed.txt'), '源不覆盖\n')
  await tree.getByTitle(join(sourceFolder, 'renamed.txt'), { exact: true }).focus()
  await page.keyboard.press('Control+x')
  await row('dst').focus()
  await page.keyboard.press('Control+v')
  const collision = page.locator('.notice-message').filter({ has: alert.filter({ hasText: '部分文件处理失败' }) })
  await collision.locator('summary').click()
  await collision.locator('pre').filter({ hasText: '目标已有同名项' }).waitFor()
  assert.equal(await readFile(original, 'utf8'), '初始内容\n未保存内容')
  assert.equal(await readFile(join(sourceFolder, 'renamed.txt'), 'utf8'), '源不覆盖\n')
  await page.keyboard.press('Escape')

  await writeFile(original, '外部更新\n')
  await editor.getByText('外部更新', { exact: true }).waitFor()
  await page.getByRole('button', { name: '工作台设置', exact: true }).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('tab', { name: '编辑器' }).click()
  await settings.getByRole('switch', { name: '自动保存' }).click()
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await editor.focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('自动保存内容')
  await page.waitForFunction(() => !document.querySelector('.tab-current .dirty'))
  assert.equal(await readFile(original, 'utf8'), '外部更新\n自动保存内容')
  await page.keyboard.insertText('继续修改')
  await writeFile(original, '外部冲突\n')
  await alert.filter({ hasText: '其他程序修改' }).waitFor()
  assert.equal(await readFile(original, 'utf8'), '外部冲突\n')
  await editor.getByText('自动保存内容继续修改', { exact: true }).waitFor()

  const discarded = tree.getByTitle(join(filesProject, 'trash-me.txt'), { exact: true })
  const trash = page.getByRole('alertdialog', { name: '移至回收站？' })
  await page.getByRole('button', { name: '切换主题' }).click()
  await page.getByRole('menuitemradio', { name: '浅色' }).click()
  await discarded.click({ button: 'right' })
  await action('移至回收站…').click()
  await trash.getByText('trash-me.txt', { exact: true }).waitFor()
  await page.screenshot({ path: join(screenshots, 'trash-light.png') })
  await page.mouse.click(5, 90)
  assert.equal(await trash.isVisible(), true)
  await page.keyboard.press('Escape')
  await trash.waitFor({ state: 'hidden' })
  assert.equal(await readFile(join(filesProject, 'trash-me.txt'), 'utf8'), '临时测试文件\n')
  await discarded.click({ button: 'right' })
  await action('移至回收站…').click()
  await trash.getByRole('button', { name: '移至回收站', exact: true }).click()
  await discarded.waitFor({ state: 'hidden' })
  await tree.getByTitle(join(targetFolder, 'trash-me.txt'), { exact: true }).waitFor()
  await assert.rejects(readFile(join(filesProject, 'trash-me.txt')), { code: 'ENOENT' })
  assert.deepEqual(errors, [])
  console.log('R01 菜单、新建、重命名、未保存移动、同名保护、外部刷新、自动保存及系统回收站通过。')
} catch (error) {
  await fileCheck.page.screenshot({ path: join(screenshots, 'r01-failed.png') }).catch(console.error)
  throw error
} finally {
  await fileCheck.app.close()
}
