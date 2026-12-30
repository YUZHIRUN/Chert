import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const work = await mkdtemp(join(tmpdir(), 'chert-hints-'))
const actual = process.argv[2] && process.argv[2] !== '-' && resolve(process.argv[2])
const artifacts = process.argv[3] && resolve(process.argv[3])
const root = actual || join(work, 'signal')
const source = actual ? join(root, 'ASW', 'CDD', 'CDD_L9305.c') : join(root, 'signal.cpp')
const profile = join(work, 'profile')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
let app, page
const errors = []
async function checkHintAlignment(editor) {
  const results = await editor.locator('.cm-cpp-hint').evaluateAll(hints => {
    const host = hints[0].closest('.cm-scroller')
    const sample = document.createElement('div')
    sample.className = 'cm-line'
    sample.style.cssText = 'position:absolute; visibility:hidden; white-space:nowrap'
    const marker = () => {
      const span = document.createElement('span')
      span.style.cssText = 'display:inline-block; vertical-align:baseline; height:0; width:0'
      return span
    }
    const reference = marker()
    sample.append('voltage', reference)
    host.append(sample)
    const failures = []
    try {
      for (const family of ['"JetBrains Mono"', 'Consolas', 'ui-monospace, monospace']) {
        sample.style.fontFamily = family
        for (const size of [10, 12, 14, 16, 18, 22, 26]) {
          sample.style.setProperty('--code-size', size + 'px')
          sample.style.fontSize = size + 'px'
          sample.style.lineHeight = '1.52'
          const originalHeight = sample.getBoundingClientRect().height
          for (const kind of ['type', 'parameter']) {
            const copy = hints.find(hint => hint.dataset.kind === kind).cloneNode(true)
            const baseline = marker()
            copy.append(baseline)
            sample.append(copy)
            const offset = baseline.getBoundingClientRect().top - reference.getBoundingClientRect().top
            const change = sample.getBoundingClientRect().height - originalHeight
            if (Math.abs(offset) > 0.1 || Math.abs(change) > 0.1)
              failures.push({ family, size, kind, offset, change })
            copy.remove()
          }
        }
      }
    } finally {
      sample.remove()
    }
    return failures
  })
  assert.deepEqual(results, [], '提示必须与代码共用基线且保持原有行高')
}

const shot = async name => {
  if (artifacts) await page.screenshot({ path: join(artifacts, name + '.png') })
}
try {
  if (artifacts) await mkdir(artifacts, { recursive: true })
  if (!actual) {
    await mkdir(root)
    await writeFile(join(root, 'signal.hpp'), 'double convert(int sample, double gain);\n')
    await writeFile(source, [
      '#include "signal.hpp"', '', 'double readSensor() {',
      '    auto voltage = convert(120, 0.25);',
      '    auto channel = 3;',
      '    return voltage * channel;', '}', '',
    ].join('\n'))
    await writeFile(join(root, 'compile_commands.json'), JSON.stringify([
      { file: source, directory: root, arguments: ['clang++', '-std=c++17', '-c', source] },
    ]))
  }
  const before = await readFile(source)
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, root, source] })
  page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  page.on('pageerror', error => errors.push(error.message))
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const press = key => page.keyboard.press(key)
  const parameter = editor.locator('.cm-cpp-hint[data-kind="parameter"]').first()
  const type = editor.locator('.cm-cpp-hint[data-kind="type"]').first()
  if (actual) {
    const prompt = page.locator('dialog.iar-target-prompt')
    await prompt.getByRole('button', { name: '选择配置', exact: true }).click()
    await prompt.getByRole('button', { name: 'Debug', exact: true }).click()
    await prompt.waitFor({ state: 'hidden' })
    const database = join(root, '.chert', 'compile', 'Debug', 'compile_commands.json')
    await page.waitForFunction(path => [...document.querySelectorAll('.compilation-status')].some(
      item => item.title.toLowerCase() === path.toLowerCase()), database, { timeout: 90000 })
    await page.getByRole('button', { name: '切换主题' }).click()
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
    await editor.focus()
    await press('Control+g')
    const field = page.getByLabel('跳转到行', { exact: true })
    await field.fill('108:1')
    await field.press('Enter')
    await editor.locator('.cm-activeLine .cm-cpp-hint[data-label*="poly_value"]').waitFor()
  } else {
    await type.waitFor()
    assert.match(await type.getAttribute('data-label'), /double/)
    assert.match(await parameter.getAttribute('data-label'), /sample/)
    await checkHintAlignment(editor)
  }
  await parameter.waitFor()
  console.log('行内提示', await editor.locator('.cm-cpp-hint').evaluateAll(nodes => nodes.map(node => node.dataset.label)))
  await shot(actual ? 'iar-hints' : 'cpp-hints')
  if (!actual) {
    await editor.focus()
    await press('Control+End')
    await page.keyboard.insertText('// edit')
    await parameter.waitFor()
    await press('Control+z')
    await type.waitFor()
    await press('Control+a')
    await press('Control+c')
    assert.equal((await page.evaluate(() => window.chert.readClipboardText())).replaceAll('\r\n', '\n'), before.toString())
    await page.keyboard.insertText('int data = 1;\n')
    await type.waitFor({ state: 'detached' })
    await parameter.waitFor({ state: 'detached' })
    await press('Control+z')
    await type.waitFor()
    await parameter.waitFor()
    await page.getByRole('button', { name: 'signal.hpp', exact: true }).dblclick()
    await editor.getByText('convert', { exact: true }).first().waitFor()
    await parameter.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'signal.cpp', exact: true }).first().dblclick()
    await parameter.waitFor()
    await press('Control+,')
    await page.locator('#tab-languages').click()
    await page.locator('#switch-type-hints').click()
    await type.waitFor({ state: 'detached' })
    await parameter.waitFor()
    await page.locator('#switch-parameter-hints').click()
    await parameter.waitFor({ state: 'detached' })
    await page.locator('#switch-type-hints').click()
    await type.waitFor()
    assert.equal(await parameter.count(), 0)
    await page.locator('#switch-parameter-hints').click()
  } else {
    await press('Control+,')
    await page.locator('#tab-languages').click()
  }
  const tools = page.locator('.cpp-tools')
  await tools.locator('[data-tool="clangd"]').waitFor()
  if (actual && artifacts) {
    await page.locator('dialog.preferences').screenshot({ path: join(artifacts, 'iar-language.png') })
    await page.locator('.cpp-options').evaluate(element => element.scrollIntoView({ block: 'center' }))
    await page.locator('dialog.preferences').screenshot({ path: join(artifacts, 'iar-options.png') })
  }
  if (!actual && process.platform === 'win32' && process.env.CHERT_CHECK_PROCESSES === '1') {
    const mainPid = await app.evaluate(() => process.pid)
    const clangdProcesses = () => {
      const command = `$cores = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${mainPid}" | Select-Object -ExpandProperty ProcessId)
        Get-CimInstance Win32_Process -Filter "Name = 'clangd.exe'" | Where-Object { $cores -contains $_.ParentProcessId } | Select-Object -ExpandProperty ProcessId`
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
        { encoding: 'utf8', windowsHide: true }).trim().split(/\s+/).filter(Boolean)
    }
    const toggle = page.getByRole('switch', { name: 'C/C++ 语言服务', exact: true })
    await parameter.waitFor()
    const before = clangdProcesses()
    assert.equal(before.length, 1)
    await toggle.click()
    await parameter.waitFor({ state: 'detached' })
    assert.deepEqual(clangdProcesses(), [])
    await toggle.click()
    await parameter.waitFor()
    const after = clangdProcesses()
    assert.equal(after.length, 1)
    assert.notDeepEqual(after, before)
    console.log('clangd:', before, '→ [] →', after)
  }
  await tools.scrollIntoViewIfNeeded()
  console.log(await tools.innerText())
  await shot(actual ? 'iar-tools' : 'cpp-tools')
  assert.equal(await tools.locator('.compile-error').count(), 0)
  if (!actual) {
    const choose = async path => app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, path)
    const clangd = tools.locator('[data-tool="clangd"]')
    await choose(source)
    await clangd.getByText('选择程序…').click()
    await tools.getByRole('alert').waitFor()
    for (const name of ['clangd', 'clang-format']) {
      const row = tools.locator('[data-tool="' + name + '"]')
      const path = await row.locator('.cpp-tool-path').innerText()
      await choose(path)
      await row.getByText('选择程序…').click()
      await row.locator('button[aria-pressed="true"]').filter({ hasText: '选择程序' }).waitFor()
      const saved = async () => JSON.parse(await readFile(join(profile, 'language-tools.json'), 'utf8'))
      assert.equal((await saved())[name], path)
      await row.getByText('自动检测').click()
      await row.locator('button[aria-pressed="true"]').filter({ hasText: '自动检测' }).waitFor()
      assert.equal((await saved())[name], undefined)
    }
  }
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await parameter.waitFor()
  if (!actual) {
    const installed = await page.evaluate(() => window.chert.languageTools('cpp'))
    const clangd = installed.find(tool => tool.name === 'clangd').path
    await app.close()
    app = undefined
    const missing = { ...env, CHERT_CLANGD: join(work, 'missing-clangd'), CHERT_CLANG_FORMAT: join(work, 'missing-format') }
    for (const restart of [false, true]) {
      app = await electron.launch({ executablePath, env: missing, args: ['.', '--user-data-dir=' + profile, root, source] })
      page = await app.firstWindow()
      page.setDefaultTimeout(18000)
      page.on('pageerror', error => errors.push(error.message))
      const main = page.getByLabel('代码编辑区', { exact: true })
      await main.waitFor()
      if (!restart) {
        await page.locator('.compilation-status').filter({ hasText: 'clangd 不可用' }).click()
        await page.getByText(/找不到 clang-format/).first().waitFor()
        const service = page.locator('[data-tool="clangd"]')
        await service.getByText(/找不到 clangd/).waitFor()
        await app.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
        }, clangd)
        await service.getByText('选择程序…').click()
        await service.locator('button[aria-pressed="true"]').filter({ hasText: '选择程序' }).waitFor()
        await page.getByRole('button', { name: '完成', exact: true }).click()
      }
      await main.locator('.cm-cpp-hint[data-kind="type"]').first().waitFor()
      if (!restart) {
        await app.close()
        app = undefined
      }
    }
    console.log('工具缺失提示、手动切换、立即恢复和重启复用通过。')
  }
  assert.deepEqual(await readFile(source), before)
  assert.deepEqual(errors, [])
  console.log('通过，磁盘源码一致。')
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(errors, await page.locator('body').innerText().then(text => text.slice(-450)))
    await shot(actual ? 'iar-error' : 'cpp-error')
  }
  throw error
} finally {
  await app?.close()
  await rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
