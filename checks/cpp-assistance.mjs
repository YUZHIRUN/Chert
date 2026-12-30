import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const work = await mkdtemp(join(tmpdir(), 'chert-cpp-assistance-'))
const actual = process.argv[2] && resolve(process.argv[2])
const artifacts = process.argv[3] && resolve(process.argv[3])
const root = actual || join(work, 'project')
const source = actual ? join(root, 'ASW', 'CDD', 'CDD_DRV8705.c') : join(root, 'sample.cpp')
const database = actual ? join(root, '.chert', 'compile', 'Debug', 'compile_commands.json') : join(root, 'compile_commands.json')
if (!actual) {
  await mkdir(root)
  await writeFile(source, [
    'using uint8 = unsigned char;',
    'struct Control { int spi; int channel; };',
    'struct Debounce { bool confirmed; int count; };',
    'static Control drv8705_obj;',
    'int CDD_DRV8705_BuildFrame(uint8 is_read, uint8 addr, uint8 data) {',
    '    return is_read + addr + data;',
    '}',
    'int read_frame(uint8 is_read, uint8 addr, uint8 data, Debounce *deb) {',
    '    int frame = CDD_DRV8705_BuildFrame(is_read, addr, data);',
    '    drv8705_obj.spi = frame;',
    '    if (false == deb->confirmed) frame += 1;',
    '    return frame;',
    '}',
    '',
  ].join('\n'))
  await writeFile(database, JSON.stringify([{ directory: root, file: source, arguments: ['clang++', '-c', source] }]))
}
if (artifacts) await mkdir(artifacts, { recursive: true })
const before = await readFile(source)
const contents = new TextDecoder().decode(before).replaceAll('\r\n', '\n')
const lines = contents.split('\n')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
let app
try {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(work, 'profile'), root, source],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const completions = page.locator('.cm-chert-completion')
  const signature = page.getByLabel('函数参数提示', { exact: true })
  const activeParameter = signature.locator('.cm-chert-active-parameter')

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
  if (artifacts) {
    await page.getByRole('button', { name: '切换主题' }).click()
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
  }

  async function editLineAt(fragment, endOf) {
    const index = lines.findIndex(line => line.includes(fragment))
    assert.ok(index >= 0, fragment)
    const start = lines[index].indexOf(endOf)
    assert.ok(start >= 0, endOf)
    await editor.focus()
    await page.keyboard.press(modifier + '+g')
    const input = page.getByLabel('跳转到行', { exact: true })
    await input.fill((index + 1) + ':' + (start + endOf.length + 1))
    await input.press('Enter')
    await editor.locator('.cm-activeLine').filter({ hasText: fragment }).waitFor()
    await page.keyboard.press('Shift+End')
    await page.keyboard.press('Backspace')
  }

  async function pick(name, key, capture) {
    const options = completions.getByRole('option')
    const row = options.filter({ has: page.locator('.cm-completionLabel').getByText(name, { exact: true }) })
    await row.waitFor()
    // CodeMirror ignores navigation keys briefly after opening the menu.
    await page.waitForTimeout(100)
    for (let index = 0; (await row.getAttribute('aria-selected')) !== 'true' && index < 12; index++)
      await page.keyboard.press('ArrowDown')
    assert.equal(await row.getAttribute('aria-selected'), 'true')
    if (capture && artifacts) await page.screenshot({ path: join(artifacts, capture) })
    await page.keyboard.press(key)
    await completions.waitFor({ state: 'hidden' })
  }

  async function restore() {
    await page.keyboard.press('Escape')
    await editor.focus()
    await page.keyboard.press(modifier + '+a')
    await page.keyboard.insertText(contents)
    await page.locator('.tab-current .tab-dirty').waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
  }

  await editLineAt('return frame;', 'return ')
  await page.keyboard.type('fra', { delay: 35 })
  await pick('frame', 'Tab', 'completion_scope.png')
  await editor.locator('.cm-activeLine').filter({ hasText: /return frame$/ }).waitFor()
  await restore()

  await editLineAt('drv8705_obj.spi', 'drv8705_obj')
  await page.keyboard.type('.')
  await pick('spi', 'Enter', 'completion_members.png')
  await editor.locator('.cm-activeLine').filter({ hasText: /drv8705_obj\.spi$/ }).waitFor()
  await restore()

  await editLineAt('deb->confirmed)', 'deb')
  await page.keyboard.type('->', { delay: 45 })
  await pick('confirmed', 'Tab')
  await editor.locator('.cm-activeLine').filter({ hasText: /deb->confirmed$/ }).waitFor()
  await restore()

  await editLineAt('return frame;', 'return ')
  await page.keyboard.type('f')
  await page.keyboard.press('Control+Space')
  await pick('frame', 'Enter')
  await editor.locator('.cm-activeLine').filter({ hasText: /return frame$/ }).waitFor()
  await restore()

  await editLineAt('frame = CDD_DRV8705_BuildFrame(', 'CDD_DRV8705_BuildFrame')
  await page.keyboard.type('(')
  await activeParameter.getByText(/is_read/).waitFor()
  await page.keyboard.type('is_read,', { delay: 22 })
  await activeParameter.getByText(/addr/).waitFor()
  if (artifacts) await page.screenshot({ path: join(artifacts, 'signature_active_parameter.png') })
  await page.keyboard.type(' addr,', { delay: 22 })
  await activeParameter.getByText(/data/).waitFor()
  await page.keyboard.type(' data);', { delay: 22 })
  await signature.waitFor({ state: 'hidden' })
  await restore()
  assert.deepEqual(await readFile(source), before)
  assert.deepEqual(errors, [])
  console.log((actual ? 'S32K324 IAR Debug C' : 'C++ 桌面用例') +
    '：作用域补全、点号/箭头成员、Ctrl+Space、Tab/Enter 与三个参数高亮通过，磁盘源码一致。')
} finally {
  await app?.close()
  await rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
