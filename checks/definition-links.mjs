import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const fixture = await mkdtemp(join(tmpdir(), 'chert-definition-links-'))
const project = join(fixture, '导航工程')
const header = join(project, 'scale.h')
const implementation = join(project, 'scale.c')
const caller = join(project, 'main.c')
const peer = join(project, 'peer.c')
const missing = join(project, 'missing.c')
const bulk = join(project, 'many.c')
await mkdir(project)
await Promise.all([
  writeFile(header, '#pragma once\n/** Scale a sample for the feature channel. */\nint scale_sample(int value);\n'),
  writeFile(implementation, '#include "scale.h"\n\nint scale_sample(int value) {\n    return value * 3;\n}\n'),
  writeFile(caller, '#include "scale.h"\n\nint main(void) {\n    int input = 5;\n    return scale_sample(input);\n}\n' + '\n'.repeat(90)),
  writeFile(peer, '#include "scale.h"\n\nint peer(void) {\n    return scale_sample(8);\n}\n'),
  writeFile(missing, '#include "missing_header.h"\nint main(void) { return 0; }\n'),
  writeFile(bulk, ['static int many_references(void) { return 1; }', 'void use_many(void) {',
    ...Array.from({ length: 2020 }, () => '    (void)many_references();'), '}'].join('\n')),
  writeFile(join(project, 'compile_commands.json'), JSON.stringify([caller, implementation, peer, missing, bulk].map((file) => ({
    directory: project, file, arguments: ['clang', '-I', project, '-c', file],
  })))),
])
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
let app
try {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(fixture, 'profile'), project, caller],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const current = page.locator('.editor-group[data-active="true"] .tab-current .document-name')
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const hint = page.locator('.cm-definition-target')
  await editor.getByText(/scale_sample/).waitFor()
  await page.locator('.compilation-status').filter({ hasText: '编译数据库' }).waitFor()

  async function symbol(name, rowText, offset = 2) {
    return editor.locator('.cm-line').filter({ hasText: rowText }).first().evaluate((row, { name, offset }) => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      let remaining = row.textContent.indexOf(name) + offset
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (remaining >= node.length) {
          remaining -= node.length
          continue
        }
        const range = document.createRange()
        range.setStart(node, remaining)
        range.setEnd(node, remaining + 1)
        const bounds = range.getBoundingClientRect()
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
      }
      throw Error('No visible symbol ' + name)
    }, { name, offset })
  }

  const includePoint = await symbol('scale.h', '#include "scale.h"', 5)
  await page.keyboard.down(modifier)
  await page.mouse.click(includePoint.x, includePoint.y)
  await page.keyboard.up(modifier)
  await current.filter({ hasText: 'scale.h' }).waitFor()
  await page.locator('.tab > button:first-child').filter({ hasText: 'main.c' }).click()
  const callPoint = await symbol('scale_sample', 'return scale_sample')
  const inputPoint = await symbol('input', 'int input =')
  await page.mouse.click(inputPoint.x, inputPoint.y)
  await page.mouse.move(callPoint.x, callPoint.y)
  assert.equal(await hint.count(), 0)
  const symbolInfo = page.locator('.cm-symbol-hover')
  await symbolInfo.getByText('Scale a sample for the feature channel.', { exact: true }).waitFor()
  assert.match(await symbolInfo.innerText(), /int scale_sample\(int value\)/)
  await page.keyboard.down(modifier)
  await symbolInfo.waitFor({ state: 'hidden' })
  await hint.waitFor()
  await editor.locator('.cm-definition-link').filter({ hasText: 'scale_sample' }).waitFor()
  await page.keyboard.up(modifier)
  await hint.waitFor({ state: 'hidden' })
  assert.equal(await editor.locator('.cm-definition-link').count(), 0)

  await page.keyboard.down('Alt')
  await page.mouse.click(callPoint.x, callPoint.y)
  await page.keyboard.up('Alt')
  await page.waitForFunction(() => document.querySelectorAll('.cm-editor .cm-cursor').length === 2)
  await page.mouse.click(inputPoint.x, inputPoint.y)
  assert.equal(await current.textContent(), 'main.c')
  await page.keyboard.down(modifier)
  await page.mouse.move(callPoint.x, callPoint.y)
  await editor.locator('.cm-definition-link').filter({ hasText: 'scale_sample' }).waitFor()
  await page.mouse.click(callPoint.x, callPoint.y)
  await page.keyboard.up(modifier)
  await current.filter({ hasText: 'scale.c' }).waitFor()
  await page.locator('.shell > footer').filter({ hasText: '行 3，列 5' }).waitFor()
  await editor.getByText(/value \* 3/).waitFor()

  await page.locator('.tab > button:first-child').filter({ hasText: 'main.c' }).click()
  const f12Point = await symbol('scale_sample', 'return scale_sample')
  await page.mouse.click(f12Point.x, f12Point.y)
  await page.keyboard.press('F12')
  await current.filter({ hasText: 'scale.c' }).waitFor()
  await page.locator('.tab > button:first-child').filter({ hasText: 'main.c' }).click()
  const scroller = page.locator('.editor-group[data-active="true"] .cm-scroller')
  await scroller.evaluate(element => { element.scrollTop = 32 })
  const referencePoint = await symbol('scale_sample', 'return scale_sample')
  await page.mouse.click(referencePoint.x, referencePoint.y)
  const caret = page.locator('.shell > footer').getByText(/^行 \d+，列 \d+$/)
  const originalCaret = await caret.textContent()
  const originalScroll = await scroller.evaluate(element => element.scrollTop)
  assert.ok(originalScroll > 0)
  async function appCommand(command) {
    const consumed = await app.evaluate(({ BrowserWindow }, command) => {
      let consumed = false
      BrowserWindow.getAllWindows().find(window => window.isVisible()).emit(
        'app-command', { preventDefault() { consumed = true } }, command,
      )
      return consumed
    }, command)
    assert.equal(consumed, true)
  }
  async function sideButton(button) {
    const prevented = await page.evaluate(button => !window.dispatchEvent(
      new MouseEvent('mouseup', { button, bubbles: true, cancelable: true }),
    ), button)
    assert.equal(prevented, true)
  }
  await page.keyboard.press('Shift+F12')
  const references = page.getByRole('dialog', { name: '查找引用', exact: true })
  await references.getByRole('option', { name: /scale\.h/ }).waitFor()
  await appCommand('browser-backward')
  await references.waitFor({ state: 'hidden' })
  assert.equal(await current.textContent(), 'main.c')
  await page.keyboard.press('Shift+F12')
  await references.getByRole('option', { name: /scale\.h/ }).waitFor()
  await references.getByRole('option', { name: /peer\.c/ }).waitFor()
  await references.getByRole('option', { name: /peer\.c/ }).locator('mark').getByText('scale_sample').waitFor()
  await references.getByRole('textbox', { name: '筛选文件或代码' }).fill('scale_sample(8')
  assert.equal(await references.getByRole('option').count(), 1)
  await references.getByRole('option', { name: /peer\.c/ }).click()
  await current.filter({ hasText: 'peer.c' }).waitFor()
  await page.locator('.shell > footer').filter({ hasText: '行 4，列 12' }).waitFor()

  await appCommand('browser-backward')
  await current.filter({ hasText: 'main.c' }).waitFor()
  await page.locator('.shell > footer').getByText(originalCaret, { exact: true }).waitFor()
  await page.waitForFunction((original) => Math.abs(document
    .querySelector('.editor-group[data-active="true"] .cm-scroller')?.scrollTop - original) <= 1,
  originalScroll)
  await sideButton(4)
  await current.filter({ hasText: 'peer.c' }).waitFor()
  await page.locator('.shell > footer').filter({ hasText: '行 4，列 12' }).waitFor()

  const closeSource = page.getByRole('button', { name: '关闭 main.c', exact: true })
  await page.locator('.tab').filter({ has: closeSource }).hover()
  await closeSource.click()
  await closeSource.waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+ArrowLeft')
  await current.filter({ hasText: 'main.c' }).waitFor()
  await page.locator('.shell > footer').getByText(originalCaret, { exact: true }).waitFor()
  await sideButton(4)
  await current.filter({ hasText: 'peer.c' }).waitFor()

  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  const files = page.getByRole('button', { name: '工程文件树', exact: true })
  if ((await files.getAttribute('aria-pressed')) !== 'true') await files.click()
  await tree.getByRole('button', { name: 'many.c', exact: true }).dblclick()
  await current.filter({ hasText: 'many.c' }).waitFor()
  const many = await symbol('many_references', 'static int many_references')
  await page.mouse.click(many.x, many.y)
  await page.keyboard.press('Shift+F12')
  await references.getByText('前 2000 处 · 1 个文件', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await references.waitFor({ state: 'hidden' })
  await tree.getByRole('button', { name: 'missing.c', exact: true }).dblclick()
  const missingHeaders = page.getByRole('button', { name: '缺少头文件 · 1', exact: true })
  await missingHeaders.waitFor()
  assert.match(await missingHeaders.getAttribute('title'), /missing_header\.h/)
  await missingHeaders.click()
  const settings = page.getByRole('dialog', { name: '工作台设置' })
  const cpp = settings.getByRole('button', { name: 'C/C++', exact: true })
  assert.equal(await cpp.getAttribute('aria-pressed'), 'true')
  await settings.getByRole('button', { name: '诊断级别', exact: true }).click()
  const diagnosticLanguages = settings.getByRole('group', { name: '选择诊断语言' })
  assert.equal(await diagnosticLanguages.getByRole('button', { name: 'C', exact: true }).getAttribute('aria-pressed'), 'true')
  const headerRule = settings.locator('[data-rule="code:pp_file_not_found"]')
  await headerRule.locator('[data-level="hidden"]').click()
  await settings.getByText('找不到 1 个头文件', { exact: true }).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.compilation-status').filter({ hasText: '缺少头文件' }).count(), 0)
  await diagnosticLanguages.getByRole('button', { name: 'C++', exact: true }).click()
  assert.equal(await headerRule.count(), 0)
  await diagnosticLanguages.getByRole('button', { name: 'C', exact: true }).click()
  assert.equal(await headerRule.locator('[data-level="hidden"]').getAttribute('aria-pressed'), 'true')
  await settings.locator('.language-diagnostics .reset').click()
  await settings.getByRole('button', { name: '诊断级别', exact: true }).click()
  await settings.getByText('找不到 1 个头文件', { exact: true }).click()
  await settings.getByText(/missing_header\.h/).waitFor()
  await settings.getByRole('switch', { name: '语法着色', exact: true }).click()
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await missingHeaders.waitFor()
  await page.locator('.compilation-status').filter({ hasText: '编译数据库' }).waitFor()
  await editor.focus()
  await page.keyboard.press(modifier + '+a')
  await page.keyboard.insertText('int main(void) { return 0; }')
  await missingHeaders.waitFor({ state: 'hidden' })

  assert.deepEqual(errors, [])
  console.log('C/C++ 定义、引用和鼠标／键盘导航历史通过，含光标、滚动位置、关闭标签后重新打开。')
} finally {
  await app?.close()
  await rm(fixture, { recursive: true, force: true })
}
