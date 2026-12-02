import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'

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
  const output = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-File',
      resolve('checks/windows-processes.ps1'),
      '-RootProcess',
      String(await app.evaluate(() => process.pid)),
    ],
    { encoding: 'utf8', windowsHide: true },
  )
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
async function finish(app) {
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.destroy()
  })
  await app.close()
}
const welcome = await launch('welcome')
try {
  await welcome.page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  await welcome.page.screenshot({ path: join(screenshots, 'welcome.png') })
  await welcome.page.getByRole('button', { name: '工作台设置', exact: true }).click()
  await welcome.page.getByRole('button', { name: '深色', exact: true }).click()
  assert.equal(await welcome.page.locator('html').getAttribute('data-theme'), 'dark')
  await welcome.page.screenshot({ path: join(screenshots, 'appearance.png') })
  const prefs = welcome.page.getByRole('dialog')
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
} catch (error) {
  console.error(await welcome.page.locator('body').innerText(), errors)
  throw error
} finally {
  await finish(welcome.app)
}

const restored = await launch('welcome', project)
try {
  const { page, app } = restored
  await page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.keyboard.press('Control+Shift+f')
  await page.getByLabel('搜索文件内容').fill('计数器')
  await page.locator('.match-list button').filter({ hasText: '计数器' }).click()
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
  await finish(restored.app)
}
const { app, page, start } = await launch('editor', project, file)
try {
  const editor = page.getByLabel('代码编辑区')
  await editor.waitFor()
  await page.locator('.cm-line').filter({ hasText: 'return add_one' }).waitFor()
  const editableMs = Math.round(performance.now() - start)
  const stats = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((p) => ({ type: p.type, workingSetKiB: p.memory.workingSetSize })),
  )
  const idleTree = await windowsTree(app)
  if (idleTree) {
    assert.ok(idleTree.some((p) => p.name === 'chert-core.exe'))
    assert.ok(!idleTree.some((p) => p.name === 'clangd.exe'))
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
  const hit = page.locator('.match-list button').filter({ hasText: '计数器' })
  await hit.waitFor()
  assert.equal(await hit.count(), 1)
  await hit.click()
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
  await page.screenshot({ path: join(screenshots, 'failed.png') })
  console.error(await page.locator('body').innerText(), errors)
  throw error
} finally {
  await finish(app)
}
