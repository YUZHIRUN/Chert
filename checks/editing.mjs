import assert from 'node:assert/strict'
import { enableScriptSyntax } from './bundle-fixtures.mjs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const sandbox = await mkdtemp(join(tmpdir(), 'chert-r06-'))
const project = join(sandbox, '动力软件')
const folder = join(project, 'src', '控制器')
const source = join(folder, 'signals.js')
const markdown = join(folder, '标定说明.md')
const plain = join(folder, '普通文本.txt')
const readOnly = join(folder, '只读.js')
const longFile = join(folder, '长行.txt')
const readOnlyText = 'const frozen = 1\n'
const longLine = '标'.repeat(1600) + 'x'.repeat(3300)
const screenshots = resolve('artifacts/windows-preview')
const activeGroup = '.editor-group[data-active="true"]'
const initialSource = [
  'export class PowerManager {',
  '  applyCalibration(value) {',
  '    return value * 2',
  '  }',
  '}',
  '',
  'export function readSignal() {',
  '  return 42',
  '}',
].join('\n')
const initialDoc = '# 标定说明\n\n## 校准流程\n\n~~~js\n// sample\n# 代码块里的伪标题\n~~~\n'
const errors = []
let app, page

const group = () => page.locator(activeGroup)
const editor = () => group().getByLabel('代码编辑区', { exact: true })
const dialog = (name) => page.getByRole('dialog', { name, exact: true })
const footer = () => page.locator('.shell > footer')

async function openFile(path) {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] })
  }, path)
  await page.keyboard.press('Control+o')
  await group().locator('.tab-current').getByTitle(path, { exact: true }).waitFor()
  await editor().focus()
}

async function expectText(text, groupSelector = activeGroup) {
  const readLines = ([groupSelector, expected]) => {
    const nodes = document.querySelectorAll(groupSelector + ' .cm-content .cm-line')
    return Array.from(nodes, (node) => node.textContent).join('\n') === expected
  }
  try {
    await page.waitForFunction(readLines, [groupSelector, text])
  } catch (error) {
    const actual = await page.locator(groupSelector + ' .cm-content .cm-line').allTextContents()
    assert.equal(actual.join('\n'), text)
    throw error
  }
}

async function setText(text) {
  await editor().focus()
  await page.keyboard.press('Control+a')
  if (text) await page.keyboard.insertText(text)
  else await page.keyboard.press('Backspace')
  await expectText(text)
}

async function goTo(line, column) {
  await page.keyboard.press('Control+g')
  await page.getByLabel('跳转到行', { exact: true }).fill(line + ':' + column)
  await page.keyboard.press('Enter')
  await footer()
    .filter({ hasText: '行 ' + line + '，列 ' + column })
    .waitFor()
}

async function commands(search) {
  await page.keyboard.press('Control+Shift+p')
  const palette = dialog('命令面板')
  const input = palette.getByRole('combobox', { name: '搜索命令' })
  await input.fill(search)
  return palette
}

async function editorSettings() {
  await page.getByRole('button', { name: '工作台设置', exact: true }).click()
  const settings = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('tab', { name: '编辑器' }) })
  await settings.getByRole('tab', { name: '编辑器' }).click()
  return settings
}

async function checkSelectionFill() {
  await setText('alpha            omega\nbeta             theta\nthird')
  const selections = group().locator('.cm-selectionBackground')
  const measurements = []
  const themeButton = page.getByRole('button', { name: '切换主题', exact: true })
  const chooseTheme = async (name) => {
    await themeButton.click()
    await page.getByRole('menu', { name: '外观主题' }).getByText(name, { exact: true }).click()
  }
  async function pixelAt({ x, y }) {
    const image = await page.screenshot({
      clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 },
      scale: 'css',
    })
    return app.evaluate(({ nativeImage }, encoded) => {
      const pixel = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64')).getBitmap()
      return [pixel[2], pixel[1], pixel[0]]
    }, image.toString('base64'))
  }
  for (const theme of ['浅色', '深色']) {
    await chooseTheme(theme)
    const editorShell = group().locator('.code-editor')
    const points = await editorShell.evaluate((element) => {
      const lines = element.querySelectorAll('.cm-content .cm-line')
      const position = (number, column) => {
        const line = lines[number]
        const text = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()
        const cursor = document.createRange()
        cursor.setStart(text, column)
        cursor.collapse(true)
        const rect = cursor.getBoundingClientRect()
        const row = line.getBoundingClientRect()
        return { x: rect.left, y: row.top + row.height / 2 }
      }
      const rgb = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16))
      const styles = getComputedStyle(element)
      return {
        start: position(0, 5), end: position(0, 15), second: position(1, 15),
        firstSample: position(0, 9), secondSample: position(1, 9),
        selection: rgb(styles.getPropertyValue('--code-selection').trim()),
        activeLine: rgb(styles.getPropertyValue('--code-line').trim()),
      }
    })
    await page.mouse.move(points.start.x, points.start.y)
    await page.mouse.down()
    try {
      await page.mouse.move(points.end.x, points.end.y, { steps: 5 })
      await selections.first().waitFor()
      measurements.push([theme + '单行拖选', await pixelAt(points.firstSample), points.selection])
      await page.mouse.move(points.second.x, points.second.y, { steps: 5 })
      await selections.nth(1).waitFor()
      measurements.push([theme + '跨行起点', await pixelAt(points.firstSample), points.selection])
      measurements.push([theme + '跨行末行', await pixelAt(points.secondSample), points.selection])
    } finally {
      await page.mouse.up()
    }
    await page.keyboard.press('ArrowRight')
    await selections.first().waitFor({ state: 'detached' })
    measurements.push([theme + '取消选择后当前行', await pixelAt(points.secondSample), points.activeLine])
  }
  await chooseTheme('跟随系统')
  const mismatches = measurements.filter(([, actual, expected]) =>
    actual.some((channel, index) => Math.abs(channel - expected[index]) > 1),
  )
  assert.deepEqual(mismatches, [])
  console.log('深浅主题的单行拖选、跨行选区颜色以及取消选择后的当前行背景通过。')
}

async function checkCommandsAndEditing() {
  await setText('first()\nsecond()\nthird()')
  await goTo(2, 1)
  const palette = await commands('行')
  const options = palette.getByRole('option')
  assert.ok((await options.count()) > 1)
  const current = palette.locator('[role="option"][aria-selected="true"]')
  const first = await current.innerText()
  await page.keyboard.press('ArrowDown')
  assert.notEqual(await current.innerText(), first)
  await page.keyboard.press('ArrowUp')
  assert.equal(await current.innerText(), first)
  await palette.getByRole('combobox').fill('Ctrl+Shift+K')
  await palette.getByRole('option').filter({ hasText: '删除行' }).waitFor()
  await palette.getByRole('combobox').fill('上移行')
  await page.keyboard.press('Enter')
  await expectText('second()\nfirst()\nthird()')
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await expectText('second()\nsecond()\nfirst()\nthird()')
  await page.keyboard.press('Control+Shift+k')
  await expectText('second()\nfirst()\nthird()')
  await goTo(1, 1)
  await page.keyboard.press('Control+/')
  await group()
    .locator('.cm-line')
    .filter({ hasText: /^\/\/\s*second\(\)$/ })
    .waitFor()
  await page.keyboard.press('Control+/')
  await expectText('second()\nfirst()\nthird()')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Alt+Shift+a')
  await group()
    .locator('.cm-line')
    .filter({ hasText: /^\/\*.*second\(\).*\*\/$/ })
    .waitFor()
  await page.keyboard.press('Control+z')
  await expectText('second()\nfirst()\nthird()')

  await setText('signal signal signal\nhold')
  await goTo(1, 1)
  for (const key of ['Control+d', 'Control+d', 'Control+k', 'Control+d'])
    await page.keyboard.press(key)
  await page.keyboard.insertText('torque')
  await expectText('torque signal torque\nhold')
  await page.keyboard.press('Control+z')
  await expectText('signal signal signal\nhold')
  await goTo(1, 1)
  await page.keyboard.press('Control+d')
  await page.keyboard.press('Control+Shift+l')
  await page.keyboard.insertText('rpm')
  await expectText('rpm rpm rpm\nhold')

  await setText('')
  await commands('插入代码片段')
  await page.keyboard.press('Enter')
  const snippets = dialog('插入代码片段')
  await snippets.getByRole('combobox', { name: '搜索代码片段' }).fill('函数声明')
  await snippets.getByRole('option').filter({ hasText: '函数声明' }).click()
  await page.keyboard.insertText('calculate')
  await page.keyboard.press('Tab')
  await page.keyboard.insertText('amount')
  await page.keyboard.press('Tab')
  await page.keyboard.insertText('return amount')
  await group()
    .locator('.cm-line')
    .filter({ hasText: /function calculate\(amount\)/ })
    .waitFor()
  await group()
    .locator('.cm-line')
    .filter({ hasText: /return amount/ })
    .waitFor()
  const showcase = await commands('行')
  await showcase.getByRole('option').filter({ hasText: '删除行' }).waitFor()
  await page.screenshot({
    path: join(screenshots, 'r06-command-palette.png'),
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')
  console.log(
    '中文命令、快捷键检索、键盘选择、行操作、注释、选择与跳过相同文本，以及函数片段占位符通过。',
  )
}

async function checkSplitAndSettings() {
  await setText('drive\nbrake')
  await goTo(1, 1)
  await page.keyboard.press('Control+\\')
  const left = page.locator('.editor-group').first()
  const right = page.locator('.editor-group').nth(1)
  await right.getByLabel('代码编辑区').focus()
  await goTo(1, 1)
  await page.keyboard.press('Control+Alt+ArrowDown')
  await page.keyboard.insertText('X')
  await expectText('Xdrive\nXbrake', '.editor-group:first-child')
  await expectText('Xdrive\nXbrake')
  await left.getByLabel('代码编辑区').focus()
  await page.keyboard.press('Control+z')
  await expectText('drive\nbrake')
  await goTo(2, 1)
  await page.keyboard.press('Control+Alt+ArrowUp')
  await page.keyboard.insertText('Y')
  await expectText('Ydrive\nYbrake')
  await page.keyboard.press('Control+z')
  await expectText('drive\nbrake')
  await page.locator('nav.menus').getByRole('button', { name: '视图', exact: true }).click()
  await page.getByRole('menuitem').filter({ hasText: '关闭编辑器组' }).click()
  await page.locator('.editor-group').nth(1).waitFor({ state: 'detached' })

  await setText('engine ready\n  enabled')
  await goTo(1, 1)
  const settings = await editorSettings()
  await settings.getByRole('switch', { name: '显示空白字符', exact: true }).click()
  await settings.getByRole('switch', { name: '显示列参考线', exact: true }).click()
  await settings.getByRole('spinbutton', { name: '参考线列号' }).fill('96')
  await settings.getByRole('switch', { name: 'Vim 模式', exact: true }).click()
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await group().locator('.cm-highlightSpace').first().waitFor({ state: 'attached' })
  const ruler = group().locator('.cm-chert-ruler')
  await ruler.waitFor()
  assert.match(
    await ruler.evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--chert-ruler-x'),
    ),
    /96ch/,
  )
  const host = group().locator('.code-host')
  await host.locator('xpath=self::*[@data-vim-mode="normal"]').waitFor()
  await editor().focus()
  await page.keyboard.press('i')
  await host.locator('xpath=self::*[@data-vim-mode="insert"]').waitFor()
  await page.keyboard.insertText('cal_')
  await page.keyboard.press('Escape')
  await host.locator('xpath=self::*[@data-vim-mode="normal"]').waitFor()
  await expectText('cal_engine ready\n  enabled')
  await page.keyboard.press('d')
  await page.keyboard.press('d')
  await expectText('  enabled')
  await page.keyboard.press('u')
  await expectText('cal_engine ready\n  enabled')
  await page.keyboard.press('F1')
  await dialog('命令面板').waitFor()
  await page.keyboard.press('Escape')

  const restored = await editorSettings()
  assert.equal(await restored.getByRole('spinbutton', { name: '参考线列号' }).inputValue(), '96')
  assert.equal(
    await restored.getByRole('switch', { name: '显示空白字符' }).getAttribute('aria-checked'),
    'true',
  )
  await restored.getByRole('switch', { name: 'Vim 模式', exact: true }).click()
  await restored.getByRole('button', { name: '完成', exact: true }).click()
  console.log('分栏多光标、跨栏撤销、可见空白与列参考线、Vim 普通及插入模式和行删除撤销通过。')
}

async function checkNavigation() {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await setText(initialSource + '\n\nexport function pendingSignal() {}')
  await page.keyboard.press('Control+F12')
  const outline = dialog('当前文件大纲')
  const filter = outline.getByLabel('筛选文件符号')
  await outline.getByRole('option', { name: 'PowerManager', exact: true }).waitFor()
  await outline.getByRole('option', { name: 'applyCalibration', exact: true }).waitFor()
  await outline.getByRole('option', { name: 'pendingSignal', exact: true }).waitFor()
  await page.screenshot({ path: join(screenshots, 'r06-file-outline.png'), animations: 'disabled' })
  await filter.fill('pendingSignal')
  await page.keyboard.press('Enter')
  await footer().filter({ hasText: '行 11，列 17' }).waitFor()
  const crumbs = group().getByRole('navigation', { name: '文件路径' })
  await crumbs.getByRole('button', { name: '浏览目录 src', exact: true }).click()
  const browser = dialog('浏览目录')
  await browser.getByRole('option', { name: '控制器', exact: true }).click()
  await browser.getByRole('option', { name: basename(markdown), exact: true }).waitFor()
  await browser.getByRole('button', { name: '上一级目录', exact: true }).click()
  await browser.getByRole('option', { name: '控制器', exact: true }).click()
  await browser.getByLabel('筛选目录内容').fill(basename(markdown))
  await browser.getByRole('option', { name: basename(markdown), exact: true }).click()
  await group().locator('.tab-current').getByTitle(markdown, { exact: true }).waitFor()
  await group().getByRole('button', { name: 'Markdown 预览', exact: true }).click()
  await setText(initialDoc + '\n### 新增步骤')
  await page.keyboard.press('Control+F12')
  await outline.getByRole('option', { name: '校准流程', exact: true }).waitFor()
  await outline.getByRole('option', { name: '新增步骤', exact: true }).waitFor()
  assert.equal(
    await outline.getByRole('option', { name: '代码块里的伪标题', exact: true }).count(),
    0,
  )
  await filter.fill('新增步骤')
  await page.keyboard.press('Enter')
  await footer().filter({ hasText: '行 10，列 5' }).waitFor()
  console.log('中文目录面包屑打开同级文档、JS 类及方法、未保存的函数与 Markdown 标题跳转通过。')
}

async function checkCompositionAndProtection() {
  await openFile(plain)
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
    await cdp.send('Input.imeSetComposition', {
      text: '输入中文',
      selectionStart: 4,
      selectionEnd: 4,
    })
    await editor().evaluate((element) =>
      element.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'F1',
          code: 'F1',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      ),
    )
    assert.equal(await dialog('命令面板').isVisible(), false, '输入法组合输入时不触发 F1')
    await cdp.send('Input.insertText', { text: '输入中文' })
  } finally {
    await cdp.detach()
  }
  await expectText('输入中文')
  await page.keyboard.press('Control+F12')
  await dialog('当前文件大纲').getByText('当前文件类型尚未提供大纲。', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await openFile(longFile)
  await goTo(1, 4201)
  await page.keyboard.insertText('已定位')
  await page.keyboard.press('Control+s')
  await group().locator('.tab-current .dirty').waitFor({ state: 'detached' })
  assert.equal(
    await readFile(longFile, 'utf8'),
    longLine.slice(0, 4200) + '已定位' + longLine.slice(4200),
  )
  await openFile(readOnly)
  await footer().filter({ hasText: '只读' }).waitFor()
  const disabled = await commands('删除行')
  assert.equal(await disabled.getByRole('option').filter({ hasText: '删除行' }).isDisabled(), true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+k')
  await expectText(readOnlyText)
  assert.equal(await group().locator('.tab-current .dirty').count(), 0)
  assert.equal(await readFile(readOnly, 'utf8'), readOnlyText)
  console.log('Chromium 中文输入法组合事件、长行定位和只读编辑保护通过。')
}

try {
  await mkdir(folder, { recursive: true })
  await mkdir(screenshots, { recursive: true })
  await Promise.all(
    [
      [source, initialSource],
      [markdown, initialDoc],
      [plain, ''],
      [readOnly, readOnlyText],
      [longFile, longLine],
    ].map(([path, contents]) => writeFile(path, contents)),
  )
  await chmod(readOnly, 0o444)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(sandbox, 'profile'), project, source],
    env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await group().locator('.tab-current').getByTitle(source, { exact: true }).waitFor()
  await checkSelectionFill()
  await checkCommandsAndEditing()
  await checkSplitAndSettings()
  await enableScriptSyntax(app, page)
  await checkNavigation()
  await checkCompositionAndProtection()
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText().catch(String)).slice(-4500))
    await page
      .screenshot({ path: join(screenshots, 'r06-editing-failed.png') })
      .catch((captureError) => console.error(captureError))
  }
  throw error
} finally {
  try {
    if (app) await app.close()
  } finally {
    await chmod(readOnly, 0o666).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rm(sandbox, { recursive: true, force: true, maxRetries: 4, retryDelay: 160 })
  }
}
