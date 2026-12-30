import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const work = await mkdtemp(join(tmpdir(), 'chert-cpp-edits-'))
const actual = process.argv[2] && resolve(process.argv[2])
const artifacts = process.argv[3] && resolve(process.argv[3])
const root = actual || join(work, 'project')
const source = actual ? join(root, 'ASW', 'CDD', 'CDD_DRV8705.c') : join(root, 'sample.cpp')
const header = actual ? join(root, 'ASW', 'CDD', 'CDD_DRV8705.h') : join(root, 'sample.h')
const database = actual ? join(root, '.chert', 'compile', 'Debug', 'compile_commands.json') : join(root, 'compile_commands.json')
const symbol = actual ? 'CDD_DRV8705_Init' : 'sampleValue'
const renamed = symbol + '_Preview'
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
let app
let success = false
try {
  if (!actual) {
    await mkdir(root)
    await writeFile(header, 'int sampleValue();\n')
    await writeFile(source, [
      '#include "sample.h"',
      'int sampleValue() {',
      '    int frame = 1;',
      '    return frame;',
      '}',
      'int other() {',
      '    int sampleValue = 5;',
      '    return sampleValue;',
      '}',
      '',
    ].join('\n'))
    await writeFile(join(root, '.clang-format'), 'BasedOnStyle: LLVM\nIndentWidth: 4\nBreakBeforeBraces: Allman\n')
    await writeFile(database, JSON.stringify([{ directory: root, file: source, arguments: ['clang++', '-c', source] }]))
  }
  if (artifacts) await mkdir(artifacts, { recursive: true })
  const before = await readFile(source)
  const headerBefore = await readFile(header)
  const contents = new TextDecoder().decode(before).replaceAll('\r\n', '\n')
  const lines = contents.split('\n')

  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(work, 'profile'), root, source],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const rename = page.getByRole('dialog', { name: '重命名符号', exact: true })
  const problems = page.locator('#chert-problems')
  const hover = page.locator('.cm-diagnostic-tooltip')
  const diagnostic = editor.locator('.cm-chert-diagnostic[data-severity="error"]').first()
  const indentStatus = page.getByRole('button', { name: '设置文件缩进', exact: true })
  const indentPicker = page.getByRole('dialog', { name: '文件缩进', exact: true })
  const headerName = actual ? 'CDD_DRV8705.h' : 'sample.h'

  if (actual) {
    const prompt = page.locator('dialog.iar-target-prompt')
    await prompt.getByRole('button', { name: '选择配置', exact: true }).click()
    await prompt.getByRole('button', { name: 'Debug', exact: true }).click()
    await prompt.waitFor({ state: 'hidden' })
  }
  await editor.waitFor()
  await page.waitForFunction(path => [...document.querySelectorAll('.compilation-status')].some(
    item => item.title.toLowerCase() === path.toLowerCase(),
  ), database, { timeout: 90000 })

  if (actual) {
    await page.locator('.compilation-status').click()
    await page.getByText('后台索引完成', { exact: true }).waitFor({ timeout: 120000 })
    await page.getByRole('button', { name: '完成', exact: true }).click()
    if (artifacts) {
      await page.getByRole('button', { name: '切换主题' }).click()
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
    }
  }

  async function position(fragment, offset) {
    const index = lines.findIndex(line => line.includes(fragment))
    assert.ok(index >= 0, fragment)
    await editor.focus()
    await page.keyboard.press(modifier + '+g')
    const input = page.getByLabel('跳转到行', { exact: true })
    await input.fill((index + 1) + ':' + (lines[index].indexOf(fragment) + offset + 1))
    await input.press('Enter')
    await editor.locator('.cm-activeLine').filter({ hasText: fragment }).waitFor()
  }

  async function previewRename() {
    await position(symbol + '(', 2)
    await page.keyboard.press('F2')
    const field = rename.getByRole('textbox', { name: '新名称' })
    await field.waitFor()
    assert.equal(await field.inputValue(), symbol)
    await field.fill(renamed)
    await rename.getByRole('button', { name: '预览修改' }).click()
    await rename.getByText(headerName, { exact: !actual }).waitFor()
    if (actual) await rename.getByText(/CtAppAdapter\.c/).waitFor()
    await rename.getByRole('button', { name: '应用重命名' }).waitFor()
  }

  await position('return frame;', -3)
  await page.keyboard.press('F2')
  await page.getByText('请将光标放到要重命名的符号上', { exact: true }).first().waitFor()
  assert.equal(await rename.isVisible(), false)
  const dismissNotice = page.getByRole('button', { name: '收起通知提示' })
  if (await dismissNotice.isVisible()) await dismissNotice.click()

  await previewRename()
  if (artifacts) await page.screenshot({ path: join(artifacts, 'rename-preview.png'), animations: 'disabled' })
  await rename.getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual(await readFile(source), before)
  assert.deepEqual(await readFile(header), headerBefore)
  if (!actual) {
    await previewRename()
    await writeFile(header, 'int sampleValue();\n// edited externally after preview\n')
    await rename.getByRole('button', { name: '应用重命名' }).click()
    await rename.getByRole('alert').filter({ hasText: /已变化/ }).waitFor()
    assert.deepEqual(await readFile(source), before)
    await rename.getByRole('button', { name: '取消', exact: true }).click()
    await writeFile(header, headerBefore)

    await previewRename()
    await chmod(header, 0o444)
    try {
      await rename.getByRole('button', { name: '应用重命名' }).click()
      await rename.getByRole('alert').filter({ hasText: /只读/ }).waitFor()
      assert.equal(await page.locator('.tab-dirty').count(), 0)
      assert.deepEqual(await readFile(source), before)
    } finally {
      await chmod(header, 0o666)
    }
    await rename.getByRole('button', { name: '取消', exact: true }).click()

    await previewRename()
    await rename.getByRole('button', { name: '应用重命名' }).click()
    await rename.waitFor({ state: 'hidden' })
    await editor.locator('.cm-line').filter({ hasText: 'int ' + renamed + '() {' }).waitFor()
    await editor.locator('.cm-line').filter({ hasText: 'int sampleValue = 5;' }).waitFor()
    assert.equal(await page.locator('.tab-dirty').count(), 2)
    assert.deepEqual(await readFile(source), before)
    assert.deepEqual(await readFile(header), headerBefore)
    await editor.focus()
    await page.keyboard.press(modifier + '+z')
    await editor.locator('.cm-line').filter({ hasText: 'int sampleValue() {' }).waitFor()
    await page.locator('.tab').filter({ hasText: headerName }).locator('button').first().click()
    await editor.locator('.cm-line').filter({ hasText: renamed }).waitFor()
    await editor.focus()
    await page.keyboard.press(modifier + '+z')
    await page.locator('.tab-dirty').waitFor({ state: 'detached' })
    await page.locator('.tab').filter({ hasText: 'sample.cpp' }).locator('button').first().click()
  }
  console.log(actual ? 'S32K324 IAR Debug：重命名预览包含声明、定义和调用，取消后源文件不变。'
    : '跨文件重命名：预览、保护、取消、应用和撤销通过。')

  async function removeSemicolon() {
    await position('return frame;', 'return frame;'.length)
    await page.keyboard.press('Backspace')
    await diagnostic.waitFor()
  }
  const correction = (choices) => choices.getByRole('button', { name: /[Ii]nsert|[Aa]dd|;/ }).first()

  async function applyQuickFix(choices, capture, keyboard = false) {
    const option = correction(choices)
    await option.waitFor()
    if (artifacts) await page.screenshot({ path: join(artifacts, capture), animations: 'disabled' })
    if (keyboard) await option.press('Enter')
    else await option.click()
    await editor.locator('.cm-line').filter({ hasText: 'return frame;' }).waitFor()
    await diagnostic.waitFor({ state: 'detached' })
    await page.locator('.tab-current .tab-dirty').waitFor({ state: 'detached' })
  }

  await removeSemicolon()
  await diagnostic.hover()
  await hover.getByRole('button', { name: '快速修复', exact: true }).click()
  await applyQuickFix(hover.getByRole('group', { name: '可用修复' }), 'quick-fix-hover.png')
  await removeSemicolon()
  await page.getByRole('button', { name: '问题', exact: true }).click()
  const row = problems.locator('.problem-row').filter({ hasText: /expected.*;/i })
  const lamp = row.getByRole('button', { name: '快速修复' })
  const menu = row.getByRole('dialog', { name: '可用修复' })
  const group = row.locator('xpath=../..')
  const beforeOpen = await group.boundingBox()
  assert.ok(beforeOpen)
  await lamp.click()
  await correction(menu).waitFor()
  assert.deepEqual(await group.boundingBox(), beforeOpen)
  const anchor = await lamp.boundingBox()
  const popup = await menu.boundingBox()
  assert.ok(Math.abs(popup.x + popup.width - anchor.x - anchor.width) <= 9)
  assert.ok(Math.abs(popup.y - anchor.y - anchor.height - 6) <= 1 ||
    Math.abs(popup.y + popup.height - anchor.y + 6) <= 1)
  await problems.getByRole('heading', { name: '问题', exact: true }).click()
  await menu.waitFor({ state: 'hidden' })

  await lamp.press('ArrowDown')
  await correction(menu).waitFor()
  await correction(menu).press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await lamp.evaluate(button => button === document.activeElement), true)
  await lamp.press('ArrowDown')
  await applyQuickFix(menu, 'quick-fix-panel.png', true)
  await page.getByRole('button', { name: '关闭问题面板' }).click()
  console.log('诊断快速修复：从正文悬浮提示和问题列表中补齐分号，诊断同步消失。')

  await position('return frame;', 0)
  await page.keyboard.insertText('   ')
  await editor.locator('.cm-activeLine').filter({ hasText: 'return frame;' }).waitFor()
  const unfixed = await editor.locator('.cm-activeLine').textContent()
  assert.match(unfixed, /^\s{7}return frame;/)
  await page.keyboard.press('Control+Alt+l')
  await page.waitForFunction(() => {
    const text = document.querySelector('.cm-activeLine')?.textContent
    return text?.includes('return frame;') && !/^\s{7}return frame;/.test(text)
  })
  if (artifacts) {
    await page.screenshot({ path: join(artifacts, 'formatted.png'), animations: 'disabled' })
    await indentStatus.click()
    await indentPicker.waitFor()
    await page.screenshot({ path: join(artifacts, 'indentation.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await editor.focus()
  }
  await page.keyboard.press(modifier + '+z')
  await page.waitForFunction(() => /^\s{7}return frame;/.test(document.querySelector('.cm-activeLine')?.textContent || ''))
  if (!actual) {
    async function chooseIndentation(label) {
      await indentStatus.click()
      await indentPicker.getByRole('option', { name: label, exact: true }).click()
      await editor.focus()
      assert.equal((await indentStatus.textContent()).trim(), label)
    }
    assert.equal((await indentStatus.textContent()).trim(), '空格 · 4')
    await chooseIndentation('空格 · 2')
    await page.keyboard.press('Control+Alt+l')
    await page.waitForFunction(() => /^ {2}return frame;$/.test(document.querySelector('.cm-activeLine')?.textContent || ''))
    await editor.locator('.cm-line').filter({ hasText: /^int sampleValue\(\)$/ }).waitFor()
    await chooseIndentation('制表符 · 4')
    await page.keyboard.press('Control+Alt+l')
    await page.waitForFunction(() => /^\treturn frame;$/.test(document.querySelector('.cm-activeLine')?.textContent || ''))
    await chooseIndentation('空格 · 4')
    await page.keyboard.press(modifier + '+,')
    await page.locator('dialog.preferences').getByRole('tab', { name: '语言工具', exact: true }).click()
    await page.getByRole('switch', { name: '保存时格式化', exact: true }).click()
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await editor.focus()
    await page.keyboard.press(modifier + '+s')
    await page.locator('.tab-current .tab-dirty').waitFor({ state: 'detached' })
    assert.match(await readFile(source, 'utf8'), /^    return frame;$/m)
    console.log('格式化：自动检测、2/4 空格与制表符、保留工程括号样式、撤销和保存时格式化通过。')
  } else {
    await editor.focus()
    await page.keyboard.press(modifier + '+a')
    await page.keyboard.insertText(contents)
    await page.locator('.tab-current .tab-dirty').waitFor({ state: 'detached' })
    assert.deepEqual(await readFile(source), before)
    assert.deepEqual(await readFile(header), headerBefore)
    console.log('S32K324 IAR Debug：手动格式化与撤销通过，磁盘源码未修改。')
  }
  assert.deepEqual(errors, [])
  success = true
} catch (error) {
  console.error(error)
  if (artifacts && app) await (await app.firstWindow()).screenshot({ path: join(artifacts, 'failure.png') }).catch(console.error)
  throw error
} finally {
  if (success) await app?.close()
  else if (app) {
    const child = app.process()
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve))
      child.kill()
      await exited
    }
  }
  await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
}
