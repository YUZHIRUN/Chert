import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'

const temporary = await mkdtemp(join(tmpdir(), 'chert-project-replace-'))
const project = join(temporary, '动力控制')
const screenshots = resolve('artifacts/windows-preview')
const initial = {
  '通道.rs': '\uFEFF// 🚙 code_1、CODE_22\r\n// code_333\r\n',
  '跳过.rs': '// code_4\n',
  '草稿.rs': '// code_5\n',
  '已打开.rs': '// code_6\n',
  '并发.rs': '// 风险_1\n',
  '只读.rs': '// 风险_2\n',
  '预先只读.rs': '// 风险_6\n',
  '已删除.rs': '// 风险_3\n',
  '可写.rs': '// 风险_4\n',
  '边界.rs': '// 清理_标志\n// 稳定',
  '另一窗口.rs': '// 风险_5\n',
}
const pathOf = (name) => join(project, name)
const originalDraft = '// code_5\n// 未保存的标定 code_77'
const updatedDraft = '// signal_5\n// 未保存的标定 signal_77'
const diskAfter = '\uFEFF// 🚙 code_1、signal_22\r\n// 手动_标定\r\n'
const errors = []
let app

function tab(page, name) {
  return page.getByTitle(pathOf(name), { exact: true }).and(page.locator('.tab > button:first-child'))
}
async function openFile(page, name) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, pathOf(name))
  await page.keyboard.press('Control+o')
  await page.locator('.tab-current').getByTitle(pathOf(name), { exact: true }).waitFor()
}
async function setDraft(page, text) {
  const editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
  await page.locator('.tab-current .dirty').waitFor()
}
async function editorContains(page, text) {
  const editor = page.getByLabel('代码编辑区', { exact: true })
  await page.waitForFunction(
    (expected) => [...document.querySelectorAll('.cm-content .cm-line')].map((line) => line.textContent).join('\n') === expected,
    text,
  )
  return editor
}
async function diskEquals(name, text) {
  assert.deepEqual(await readFile(pathOf(name)), Buffer.from(text, 'utf8'), name + ' 的文件字节')
}
function fileGroup(dialog, name) {
  return dialog.locator('section[data-path]').filter({
    has: dialog.page().getByRole('checkbox', { name: '选择文件 ' + name, exact: true }),
  })
}
const reportFor = (dialog, name) =>
  dialog.locator('.replace-report-file[data-path]').filter({
    has: dialog.page().getByText(name, { exact: true }),
  })

try {
  await mkdir(project)
  await mkdir(screenshots, { recursive: true })
  await Promise.all(Object.entries(initial).map(([name, text]) => writeFile(pathOf(name), text)))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(temporary, 'profile'), project, pathOf('已打开.rs')],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(14000)
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const preview = page.getByRole('dialog', { name: '替换预览' })
  const openPreview = button('预览替换')
  const apply = preview.getByRole('button', { name: '应用所选替换', exact: true })
  const finish = preview.getByRole('button', { name: '关闭替换预览', exact: true })
  const field = page.getByLabel('搜索文件内容', { exact: true })
  const replacement = page.getByRole('textbox', { name: '替换为', exact: true })
  await tab(page, '已打开.rs').waitFor()
  await openFile(page, '草稿.rs')
  await setDraft(page, originalDraft)
  await page.keyboard.press('Control+Shift+h')
  await replacement.waitFor()
  await button('正则表达式').click()
  await field.fill('code_([0-9]+)')
  await replacement.fill('signal_$1')
  await page.locator('.search-summary').filter({ hasText: '4 个文件，7 处匹配' }).waitFor()
  await openPreview.click()
  await preview.waitFor()
  const core = fileGroup(preview, '通道.rs')
  const changes = core.locator('.replace-hit')
  if (!(await changes.first().isVisible())) await core.locator('button[aria-expanded]').first().click()
  assert.equal(await changes.count(), 3)
  const second = changes.nth(1)
  assert.match(await second.innerText(), /CODE_22/)
  assert.match(await second.innerText(), /signal_22/)
  await preview.getByRole('checkbox', { name: '选择全部匹配', exact: true }).uncheck()
  assert.equal(await apply.isDisabled(), true)
  await preview.getByRole('checkbox', { name: '选择全部匹配', exact: true }).check()
  await preview.getByRole('checkbox', { name: '选择文件 跳过.rs', exact: true }).uncheck()
  await changes.first().getByRole('checkbox').uncheck()
  const third = changes.nth(2)
  await third.getByRole('button', { name: /编辑.*替换文本/ }).click()
  await preview.getByRole('textbox', { name: '单处替换文本' }).fill('手动_标定')
  await preview.getByRole('button', { name: '完成编辑', exact: true }).click()
  assert.match(await third.innerText(), /手动_标定/)
  for (const [name, text] of Object.entries(initial)) await diskEquals(name, text)
  await page.screenshot({ path: join(screenshots, 'r05-replace-preview.png') })
  await apply.click()
  await reportFor(preview, '通道.rs').waitFor()
  assert.match(await reportFor(preview, '草稿.rs').innerText(), /待保存|未保存|缓冲/)
  assert.match(await preview.getByRole('status').innerText(), /已应用 5 处替换/)
  await diskEquals('通道.rs', diskAfter)
  await diskEquals('跳过.rs', initial['跳过.rs'])
  await diskEquals('草稿.rs', initial['草稿.rs'])
  await diskEquals('已打开.rs', '// signal_6\n')
  await finish.click()
  await tab(page, '已打开.rs').click()
  await editorContains(page, '// signal_6\n')
  assert.equal(await page.locator('.tab-current .dirty').count(), 0)
  await tab(page, '草稿.rs').click()
  const editor = await editorContains(page, updatedDraft)
  await page.locator('.tab-current .dirty').waitFor()
  await editor.focus()
  await page.keyboard.press('Control+z')
  await editorContains(page, originalDraft)
  await diskEquals('草稿.rs', initial['草稿.rs'])
  console.log('正则捕获、差异预览、按文件和单条筛选、手改单条、BOM/CRLF、已打开文件同步、草稿和撤销通过。')

  const newWindow = app.waitForEvent('window')
  await page.keyboard.press('Control+Shift+n')
  const other = await newWindow
  other.on('pageerror', (error) => errors.push(error.message))
  await other.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  await openFile(other, '另一窗口.rs')
  const otherDraft = '// 风险_5\n// 另一窗口未保存的编辑'
  await page.bringToFront()
  await chmod(pathOf('预先只读.rs'), 0o444)
  await button('切换主题').click()
  await page.getByRole('menuitemradio', { name: '深色' }).click()
  await page.locator('html[data-theme=dark]').waitFor({ state: 'attached' })
  await page.keyboard.press('Control+Shift+h')
  await field.fill('风险_([0-9]+)')
  await replacement.fill('确认_$1')
  await page.locator('.search-summary').filter({ hasText: '6 个文件，6 处匹配' }).waitFor()
  await openPreview.click()
  await fileGroup(preview, '并发.rs').waitFor()
  assert.ok(await preview.getByRole('checkbox', { name: '选择文件 预先只读.rs', exact: true }).isDisabled())
  await other.bringToFront()
  await setDraft(other, otherDraft)
  await page.bringToFront()
  const external = '// 第三方刚写入\n// 风险_1\n'
  await writeFile(pathOf('并发.rs'), external)
  await chmod(pathOf('只读.rs'), 0o444)
  await rm(pathOf('已删除.rs'))
  await apply.click()
  await reportFor(preview, '可写.rs').waitFor()
  assert.match(await preview.getByRole('status').innerText(), /已应用 1 处替换.*3 个文件冲突.*2 个文件失败/)
  assert.match(await reportFor(preview, '并发.rs').innerText(), /冲突|变更|改变|变化|已修改/)
  assert.match(await reportFor(preview, '只读.rs').innerText(), /只读|权限/)
  assert.match(await reportFor(preview, '已删除.rs').innerText(), /失败|删除|不存在|找不到|无法|冲突/)
  assert.match(await reportFor(preview, '另一窗口.rs').innerText(), /冲突|其他窗口|另一窗口|未保存/)
  assert.match(await reportFor(preview, '预先只读.rs').innerText(), /只读|权限/)
  await diskEquals('预先只读.rs', initial['预先只读.rs'])
  await diskEquals('并发.rs', external)
  await diskEquals('只读.rs', initial['只读.rs'])
  await assert.rejects(readFile(pathOf('已删除.rs')), { code: 'ENOENT' })
  await diskEquals('可写.rs', '// 确认_4\n')
  await diskEquals('另一窗口.rs', initial['另一窗口.rs'])
  await editorContains(other, otherDraft)
  await page.screenshot({ path: join(screenshots, 'r05-replace-report.png') })
  await finish.click()
  console.log('混合成功/冲突/失败实机验收通过；外部修改、只读、已删除和另一窗口草稿均获得保护。')

  await button('路径筛选').click()
  await page.getByLabel('包含的文件', { exact: true }).fill('边界.rs')
  await field.fill('清理_标志$')
  await replacement.fill('')
  await page.locator('.search-summary').filter({ hasText: '1 个文件，1 处匹配' }).waitFor()
  await openPreview.click()
  await fileGroup(preview, '边界.rs').waitFor()
  await finish.click()
  await diskEquals('边界.rs', initial['边界.rs'])
  await openPreview.click()
  await apply.click()
  await reportFor(preview, '边界.rs').waitFor()
  await finish.click()
  await diskEquals('边界.rs', '// \n// 稳定')
  await field.fill('^')
  await replacement.fill('✓ ')
  await page.locator('.search-summary').filter({ hasText: '1 个文件，2 处匹配' }).waitFor()
  await openPreview.click()
  await apply.click()
  await reportFor(preview, '边界.rs').waitFor()
  await diskEquals('边界.rs', '✓ // \n✓ // 稳定')
  await finish.click()
  assert.deepEqual(errors, [])
  console.log('取消预览保持原文件、空替换删除、零宽正则插入和路径限定通过。')
} catch (error) {
  if (app) {
    for (const page of app.windows())
      console.error(await page.locator('body').innerText().catch(String))
  }
  throw error
} finally {
  if (app) {
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy()
    })
    await app.close()
  }
  for (const name of ['只读.rs', '预先只读.rs']) {
    await chmod(pathOf(name), 0o666).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
