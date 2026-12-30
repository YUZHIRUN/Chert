import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { clangdDecorations, withInactiveRegions } from '../ui/clangdTokens.js'

for (const kind of ['comment', 'inactiveCode']) {
  const tokens = [{ from: 0, to: 8, kind, modifiers: [] }]
  const legacy = clangdDecorations(tokens, 'clangd', false)
  assert.equal(legacy.ranges.size, 0)
  assert.equal(withInactiveRegions(legacy).ranges.size, 1)
  assert.equal(withInactiveRegions(clangdDecorations(tokens, 'clangd', true)).ranges.size, 0)
  assert.equal(withInactiveRegions(clangdDecorations(tokens, 'rust-analyzer', false)).ranges.size, 0)
}

const temporary = resolve(tmpdir())
const fixture = await mkdtemp(join(temporary, 'chert-semantic-tabs-'))
const root = join(fixture, '工程')
await mkdir(root)
const header = join(root, 'types.h')
const main = join(root, 'main.c')
const cpp = join(root, 'sample.cpp')
const inactiveBranches = [
  '#define TX_PDU_COUNT 0',
  '#if (TX_PDU_COUNT > 0)',
  'typedef enum { TxIdle } TxState;',
  'const int alternateTarget = 23; // genuine comment 中文 🚗',
  '#endif',
  '#if 0',
  'const int literalOff = 24;',
  '#endif',
  '',
].join('\n')
await Promise.all([
  writeFile(header, 'typedef struct { int count; } Counter;\n'),
  writeFile(main, '#include "types.h"\n/* 中文 🚗 */ Counter current;\nint inspect(Counter input) { return input.count; }\n' + inactiveBranches),
  writeFile(cpp, 'struct Sample { int member; };\nSample sample;\n' + inactiveBranches),
  writeFile(join(root, 'right.txt'), 'right\n'),
  writeFile(join(root, 'compile_commands.json'), JSON.stringify([main, cpp, header].map((file) => ({
    directory: root, file, arguments: [file === cpp ? 'clang++' : 'clang', '-x',
      file === cpp ? 'c++' : 'c', '-I', root, '-c', file],
  })))),
])
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
let app, page
try {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(fixture, 'profile'), root, main],
    env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const editor = () => page.locator('.editor-group[data-active="true"]').getByLabel('代码编辑区', { exact: true })
  const mark = (name, kind) => editor().locator('[data-clangd-kind="' + kind + '"]')
    .getByText(name, { exact: true }).first()
  const treeFile = (name) => page.getByRole('group', { name: '项目文件', exact: true })
    .getByRole('button', { name, exact: true })
  const open = async (name) => {
    await treeFile(name).dblclick()
    await page.locator('.editor-group[data-active="true"] .tab-current').getByTitle(join(root, name)).waitFor()
  }
  const tab = (name, group = page) => group.locator('.tab').getByTitle(join(root, name), { exact: true })
  const choose = async (file, action, group = page) => {
    await tab(file, group).click({ button: 'right' })
    await page.getByRole('menu', { name: '标签操作' }).getByRole('menuitem', { name: action, exact: true }).click()
  }
  const group = (number) => page.getByRole('region', { name: '编辑器组 ' + number, exact: true })
  const dirtyDialog = () => page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })


  async function checkInactiveBranches() {
    const number = (row, text) => editor().locator('.cm-line').filter({ hasText: row })
      .locator('.cpp-syntax-token.cpp-ink-number').getByText(text, { exact: true })
    await number('alternateTarget', '23').waitFor()
    await number('literalOff', '24').waitFor()
    const enumRow = editor().locator('.cm-line').filter({ hasText: 'TxState' })
    await enumRow.locator('.cpp-syntax-token.cpp-ink-key').getByText('typedef', { exact: true }).waitFor()
    await enumRow.locator('.cm-inactive-code').first().waitFor()
    assert.equal(await enumRow.locator('[data-clangd-kind="comment"], .cpp-ink-comment').count(), 0)
    assert.equal(await editor().locator('.cm-line').filter({ hasText: '#endif' }).locator('.cm-inactive-code').count(), 0)
    const value = number('literalOff', '24')
    const fill = await value.evaluate(node => {
      const style = getComputedStyle(node)
      return [style.color, style.webkitTextFillColor, style.fontStyle]
    })
    assert.notEqual(fill[0], fill[1], 'inactive syntax keeps its hue with a muted text fill')
    assert.equal(fill[2], 'normal')
    const comment = editor().locator('.cm-line').filter({ hasText: 'alternateTarget' })
      .locator('.cpp-syntax-token.cpp-ink-comment')
    assert.equal((await comment.innerText()).trim(), '// genuine comment 中文 🚗')
    assert.equal(await number('alternateTarget', '23').evaluate((node) => getComputedStyle(node).fontStyle), 'normal')
  }

  await mark('Counter', 'class').waitFor()
  await checkInactiveBranches()
  const activeComment = editor().locator('.cm-line').filter({ hasText: 'Counter current' })
  assert.equal(await activeComment.locator('.cm-inactive-code').count(), 0)
  await page.keyboard.press('Control+,')
  const settings = page.getByRole('dialog', { name: '工作台设置' })
  await settings.getByRole('tab', { name: '语言工具', exact: true }).click()
  await settings.getByRole('button', { name: 'C/C++', exact: true }).click()
  const dim = settings.getByRole('switch', { name: '淡化未参与编译的代码', exact: true })
  assert.ok(await dim.isChecked())
  await dim.click()
  await editor().locator('.cm-inactive-code').first().waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => localStorage.getItem('chert.dimInactiveCode')), 'false')
  await mark('current', 'variable').waitFor({ state: 'attached' })
  await editor().locator('.cpp-ink-key').getByText('typedef', { exact: true }).first().waitFor({ state: 'attached' })
  await dim.click()
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await checkInactiveBranches()
  await mark('current', 'variable').waitFor()
  await mark('input', 'parameter').waitFor()
  await mark('count', 'property').waitFor()
  const typed = activeComment
    .locator('[data-clangd-kind="class"]').getByText('Counter', { exact: true })
  await typed.waitFor()
  const rgb = await typed.evaluate((node) => {
    const value = getComputedStyle(node).getPropertyValue('--syntax-type').trim()
    const probe = document.createElement('span')
    probe.style.color = value
    node.appendChild(probe)
    const expected = getComputedStyle(probe).color
    probe.remove()
    return [getComputedStyle(node).color, expected]
  })
  assert.equal(rgb[0], rgb[1])
  await editor().focus()
  await page.keyboard.press('Control+End')
  const initialTabWidth = await page.locator('.tab-current').evaluate((tab) => tab.getBoundingClientRect().width)
  await page.evaluate(() => {
    window.editSamples = new Promise((resolve) => {
      const frames = []
      let firstEdit
      const started = performance.now()
      function sample(time) {
        const editor = document.querySelector('.editor-group[data-active="true"] .cm-editor')
        const line = [...(editor?.querySelectorAll('.cm-line') ?? [])].find(
          (row) => row.textContent.includes('Counter pending'),
        )
        if (line) {
          firstEdit ??= time
          const box = editor.getBoundingClientRect()
          const font = (element, weight) => {
            const style = getComputedStyle(element)
            return [style.fontFamily, style.fontSize, weight ?? style.fontWeight, style.fontStyle].join('/')
          }
          const content = document.createRange()
          content.selectNodeContents(line)
          frames.push({
            width: content.getBoundingClientRect().width,
            font: font(line),
            keywordFont: font(line, '600'),
            markedFonts: [...line.querySelectorAll('.cpp-syntax-token, .cpp-semantic-token')].map(token => ({
              text: token.textContent, font: font(token),
            })),
            syntax: editor.querySelectorAll('.cpp-syntax-token').length,
            semantic: editor.querySelectorAll('.cpp-semantic-token').length,
            compileStatus: document.querySelector('.compilation-status')?.textContent,
            top: box.top,
            height: box.height,
            tabWidth: document.querySelector('.tab-current')?.getBoundingClientRect().width,
          })
        }
        if ((firstEdit !== undefined && time - firstEdit >= 480) || time - started >= 2000) {
          resolve(frames)
        } else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
  })
  await page.keyboard.insertText('static Counter pending; // live note\n')
  const samples = await page.evaluate(() => window.editSamples)
  assert.ok(samples.length >= 8, '记录编辑期间连续画面')
  assert.ok(samples.every((sample) => sample.syntax && sample.semantic && sample.compileStatus),
    '新着色到达前保留未改动标记和编译状态')
  assert.equal(new Set(samples.map(({ top, height }) => top + ':' + height)).size, 1,
    '着色更新期间编辑区位置和高度稳定')
  assert.ok(samples.every((sample) => sample.tabWidth === initialTabWidth), '未保存标记不改变标签宽度')
  assert.ok(samples.some(({ markedFonts }) => markedFonts.length), '当前行确实获得了着色')
  // Chromium rounds each text run separately when syntax and semantic spans arrive.
  const widths = samples.map(sample => sample.width)
  assert.ok(Math.max(...widths) - Math.min(...widths) < 0.125, '关键字着色时行宽变化应小于 1/8 像素')
  assert.ok(samples.some(sample => sample.markedFonts.some(token => token.text === 'static')))
  assert.ok(samples.every(({ font, keywordFont, markedFonts }) =>
    markedFonts.every(token => token.font === (token.text === 'static' ? keywordFont : font))),
    '只有关键字使用半粗体，其他标记在着色前后保持相同的字体、字重和字形')
  await mark('pending', 'variable').waitFor()
  await open('types.h')
  await mark('Counter', 'class').waitFor()
  await editor().focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('typedef int Counter;\n')
  await mark('Counter', 'type').waitFor()
  await page.keyboard.press('Control+s')
  await page.locator('.tab-current .dirty').waitFor({ state: 'detached' })
  await open('main.c')
  await mark('Counter', 'type').waitFor()
  await open('sample.cpp')
  await mark('Sample', 'class').first().waitFor()
  await mark('sample', 'variable').waitFor()
  await checkInactiveBranches()
  await open('right.txt')
  await choose('main.c', '固定标签')
  await choose('sample.cpp', '关闭右侧标签')
  assert.equal(await tab('right.txt').count(), 0)
  await open('right.txt')
  await choose('sample.cpp', '关闭其他标签')
  assert.equal(await tab('main.c').count(), 1)
  assert.equal(await tab('right.txt').count(), 0)
  await tab('main.c').click()
  await tab('main.c').press('Shift+F10')
  await page.getByRole('menu', { name: '标签操作' }).getByRole('menuitem', { name: '向右拆分编辑器' }).click()
  assert.equal(await tab('main.c').count(), 2)
  await choose('main.c', '关闭本组全部标签', group(2))
  assert.equal(await tab('main.c').count(), 1)
  await mark('pending', 'variable').waitFor()
  await choose('sample.cpp', '关闭全部标签')
  await dirtyDialog().getByRole('button', { name: '继续编辑' }).click()
  assert.equal(await tab('main.c').count(), 1)
  assert.equal(await tab('sample.cpp').count(), 1)
  await choose('main.c', '向右拆分编辑器')
  assert.equal(await tab('main.c').count(), 2)
  await choose('sample.cpp', '关闭全部标签')
  await dirtyDialog().getByRole('button', { name: '放弃修改' }).click()
  await page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  assert.equal(await page.locator('.tab .document-name').count(), 0)
  console.log('clangd C/C++ 语义标记、UTF-16、未保存更新、批量关闭/固定/分栏及取消保护通过。')
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(await page.locator('.shell > footer').innerText().catch(String))
    console.error(await page.locator('[data-clangd-kind]').evaluateAll((nodes) =>
      nodes.slice(0, 24).map((node) => [node.textContent, node.dataset.clangdKind]),
    ).catch(String))
    console.error(await page.locator('.shell > footer [title]').evaluateAll((nodes) =>
      nodes.map((node) => node.title),
    ).catch(String))
  }
  throw error
} finally {
  if (app) await app.close()
  if (dirname(fixture) === temporary && basename(fixture).startsWith('chert-semantic-tabs-'))
    await rm(fixture, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
