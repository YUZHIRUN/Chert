import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const work = await mkdtemp(join(tmpdir(), 'chert-symbols-'))
const actual = process.argv[2] && process.argv[2] !== '-' && resolve(process.argv[2])
const artifacts = process.argv[3] && resolve(process.argv[3])
const root = actual || join(work, 'transport')
const start = actual ? join(root, 'ASW', 'CDD', 'CDD_L9305.c') : join(root, 'transport.hpp')
const target = actual ? join(root, 'ASW', 'CDD', 'CDD_DRV8705.c') : join(root, 'can.cpp')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
let app
try {
  if (!actual) {
    await mkdir(join(root, 'include', 'board'), { recursive: true })
    await writeFile(join(root, 'include', 'board', 'device.h'), '#pragma once\n')
    await writeFile(start, [
      '#pragma once', 'namespace board { inline int deviceCount; }', 'struct Transport {',
      '    virtual void openPort() = 0;', '    virtual void transmit() = 0;',
      '    virtual ~Transport() = default;', '};', '',
    ].join('\n'))
    const local = ['can.cpp', 'lin.cpp'].map(name => join(root, name))
    await Promise.all(local.map((file, index) => writeFile(file, [
      '#include "transport.hpp"', '', 'struct ' + (index ? 'LinTransport' : 'CanTransport') + ' : Transport {',
      ...(index ? [] : ['    void openPort() override {}']),
      '    void transmit() override {}', '};', '',
    ].join('\n'))))
    await writeFile(join(root, 'compile_commands.json'), JSON.stringify(local.map(file => ({
      file, directory: root, arguments: ['clang++', '-std=c++17', '-I', join(root, 'include'), '-c', file],
    }))))
  }
  if (artifacts) await mkdir(artifacts, { recursive: true })
  const originals = await Promise.all([start, target].map(file => readFile(file)))
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + join(work, 'profile'), root, ...(actual ? [start] : [])] })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(20000)
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const tab = page.locator('.editor-group[data-active="true"] .tab-current .document-name')
  const picker = page.getByRole('dialog', { name: '工程符号搜索', exact: true })
  const choices = page.getByRole('dialog', { name: '跳转到实现', exact: true })
  const query = picker.getByRole('combobox')
  const activeLine = editor.locator('.cm-activeLine')
  const shot = async name => { if (artifacts) await page.screenshot({ path: join(artifacts, name + '.png') }) }
  const press = key => page.keyboard.press(key)
  const type = value => page.keyboard.type(value, { delay: 35 })
  const lineIs = async text => {
    await page.waitForFunction(value => document.querySelector('.cm-content .cm-activeLine')?.textContent === value, text)
  }
  async function move(line, column) {
    await editor.focus()
    await press('Control+g')
    const field = page.getByLabel('跳转到行', { exact: true })
    await field.fill(line + ':' + column)
    await field.press('Enter')
  }
  if (actual) {
    const prompt = page.locator('dialog.iar-target-prompt')
    await prompt.getByRole('button', { name: '选择配置', exact: true }).click()
    await prompt.getByRole('button', { name: 'Debug', exact: true }).click()
    await prompt.waitFor({ state: 'hidden' })
  }
  if (actual) {
    await editor.waitFor()
    const db = join(root, '.chert', 'compile', 'Debug', 'compile_commands.json')
    await page.waitForFunction(path => [...document.querySelectorAll('.compilation-status')].some(
      item => item.title.toLowerCase() === path.toLowerCase()), db, { timeout: 90000 })
    await page.locator('.compilation-status').click()
    await page.getByText('后台索引完成', { exact: true }).waitFor({ timeout: 120000 })
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await page.getByRole('button', { name: '切换主题' }).click()
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
    await editor.focus()
  } else await page.getByRole('group', { name: '项目文件', exact: true }).waitFor()
  await press('Control+t')
  await picker.getByText('C/C++', { exact: true }).waitFor()
  const symbol = actual ? 'CDD_DRV8705_Init' : 'CanTransport'
  await query.fill(symbol)
  const result = picker.getByRole('option').filter({ hasText: symbol }).filter({ hasText: actual ? /CDD_DRV8705\.[ch]\b/i : /can\.cpp/i }).first()
  await result.waitFor()
  if (actual) await shot('iar_workspace_symbols')
  await result.click()
  await tab.filter({ hasText: actual ? /CDD_DRV8705\.[ch]/i : 'can.cpp' }).waitFor()
  await activeLine.filter({ hasText: symbol }).waitFor()
  console.log('跨文件符号导航', await tab.innerText(), (await activeLine.innerText()).trim())
  if (actual) {
    await press('Alt+ArrowLeft')
    await tab.filter({ hasText: 'CDD_L9305.c' }).waitFor()
  } else {
    await page.getByRole('button', { name: 'transport.hpp', exact: true }).dblclick()
    await tab.filter({ hasText: 'transport.hpp' }).waitFor()
  }

  if (!actual) {
    await move(4, 20)
    await press('Alt+F12')
    await tab.filter({ hasText: 'can.cpp' }).waitFor()
    await activeLine.filter({ hasText: 'openPort() override' }).waitFor()
    assert.equal(await choices.isVisible(), false)
    await shot('cpp_single_implementation')
    await press('Alt+ArrowLeft')
    await tab.filter({ hasText: 'transport.hpp' }).waitFor()
    await move(5, 20)
    await press('Alt+F12')
    await choices.getByRole('option', { name: /can\.cpp/ }).waitFor()
    await choices.getByRole('option', { name: /lin\.cpp/ }).waitFor()
    assert.equal(await choices.getByRole('option').count(), 2)
    await shot('cpp_multiple_implementations')
    await choices.getByRole('option', { name: /lin\.cpp/ }).click()
    await activeLine.filter({ hasText: 'transmit() override' }).waitFor()
    await tab.filter({ hasText: 'lin.cpp' }).waitFor()
    console.log('单实现直达 can.cpp，多实现从两个结果中选择 lin.cpp，返回历史通过')
  }

  await move(1, 1)
  await press('Home')
  await press('Enter')
  await press('ArrowUp')
  await press('Home')
  const options = page.locator('.cm-chert-completion').getByRole('option')
  if (actual) {
    await type('#include "CDD_DRV870')
    const header = options.filter({ hasText: 'CDD_DRV8705.h' }).first()
    await header.waitFor()
    await shot('iar_header_completion')
    await header.click()
    await lineIs('#include "CDD_DRV8705.h"')
    console.log('IAR 头文件候选和结束引号通过')
  } else {
    await type('#include <boa')
    const folder = options.filter({ hasText: 'board/' }).first()
    await folder.click()
    await options.filter({ hasText: 'device.h' }).first().click()
    await lineIs('#include <board/device.h>')
    await press('End')
    await press('Enter')
    for (const [left, right] of [['(', ')'], ['[', ']'], ['{', '}'], ['"', '"'], ["'", "'"]]) {
      await type(left)
      await lineIs(left + right)
      await press('Backspace')
      await lineIs('')
      await type(left + right)
      await lineIs(left + right)
      await press('Home')
      await press('Shift+End')
      await press('Backspace')
    }
    await type('item')
    await press('Home')
    await press('Shift+End')
    await type('(')
    await lineIs('(item)')
    await press('Home')
    await press('Shift+End')
    await press('Backspace')
    await type('{}')
    await press('ArrowLeft')
    await press('Enter')
    assert.match(await activeLine.textContent(), /^\s+$/)
    await press('Control+End')
    await type('int count = board::')
    await options.filter({ hasText: 'deviceCount' }).first().click()
    await lineIs('int count = board::deviceCount')
    console.log('子目录、头文件、作用域补全、配对、越过、成对删除、选区包裹、块内缩进通过')
  }
  assert.deepEqual(await Promise.all([start, target].map(file => readFile(file))), originals)
  assert.deepEqual(errors, [])
} finally {
  await app?.close()
  await rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
