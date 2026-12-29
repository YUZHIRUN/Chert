import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import executablePath from 'electron'
import { _electron as electron } from 'playwright-core'

const [baseline, folder, rounds = '7'] = process.argv.slice(2)
assert.ok(process.platform === 'win32' && baseline && folder && /^[1-9]\d?$/.test(rounds),
  'node checks/assistant-performance.mjs <baseline app> <MicaStudio> [rounds]')
const startupOnly = process.argv.includes('--startup')
const project = await realpath(folder)
const file = join(project, 'bsw/LICENSE.txt')
const original = await readFile(file)
const output = resolve('artifacts/r13/chat')
await mkdir(output, { recursive: true })
const temp = await mkdtemp(join(tmpdir(), 'chert-r13-benchmark-'))
const cases = ['baseline', 'disabled', 'available']
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const observer = spawn('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('checks/windows-processes.ps1'), '-Stream',
], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
const readings = createInterface({ input: observer.stdout })[Symbol.asyncIterator]()
const total = items => +(items.reduce((sum, item) => sum + item.privateWorkingSetBytes, 0) / 1048576).toFixed(2)
async function sample(app) {
  observer.stdin.write(app.process().pid + '\n')
  const items = JSON.parse((await readings.next()).value)
  assert.ok(items.some(item => item.name === 'chert-core') && items.every(item => item.privateWorkingSetBytes >= 0))
  assert.ok(!items.some(item => /^(agy|codex|cursor-agent|cursor|kimi|dsh|traex|traecli|node)$/i.test(item.name)), '只读场景不应有助手进程')
  return { memory: total(items), items }
}
const records = []
const median = numbers => {
  const values = [...numbers].sort((a, b) => a - b)
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2
}
const button = (page, name) => page.locator('button[aria-label="' + name + '"]')

async function run(mode, round) {
  const profile = join(temp, mode)
  const entry = mode === 'baseline' ? resolve(baseline) : resolve('.')
  const started = performance.now()
  const app = await electron.launch({ executablePath, env, args: [entry, '--user-data-dir=' + profile, project, file] })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    // Locator retries can add hundreds of milliseconds to the first visible frame.
    const ready = await page.waitForFunction(() => {
      const editor = document.querySelector('[aria-label="代码编辑区"]')
      if (!editor?.getClientRects().length || !editor.isContentEditable) return false
      return { navigation: performance.timeOrigin, renderer: performance.now() }
    })
    const frame = await ready.jsonValue()
    const launch = Math.round(frame.navigation - (performance.timeOrigin + started))
    const renderer = Math.round(frame.renderer)
    const ms = Math.round(frame.navigation + frame.renderer - (performance.timeOrigin + started))
    assert.ok(launch >= 0 && renderer >= 0 && ms > 0)
    await wait(1600)
    const { memory, items } = await sample(app)
    assert.equal(await button(page, 'Chert Agent').count(), mode === 'available' ? 1 : 0)
    // Chromium may omit file:// scripts from Resource Timing. Check the active stylesheets too.
    const panelLoaded = await page.evaluate(() =>
      performance.getEntriesByType('resource').some(resource => resource.name.includes('AssistantPanel')) ||
      Array.from(document.styleSheets).some(sheet => sheet.href?.includes('AssistantPanel-')))
    assert.equal(panelLoaded, false)
    const row = { mode, round, ms, launch, renderer, memory, items }
    if (round) records.push(row)
    console.log(mode, round, ms, memory)
    if (!startupOnly && mode === 'available' && round) {
      await page.evaluate(() => localStorage.setItem('chert.assistant.setup', '1'))
      await button(page, 'Chert Agent').click()
      await page.locator('.thread .reply').nth(49).waitFor()
      await wait(700)
      row.panel = (await sample(app)).memory
      if (round === Number(rounds)) {
        const closed = []
        for (let index = 0; index <= 10; index++) {
          if (index) {
            await button(page, 'Chert Agent').click()
            await page.locator('.thread .reply').nth(49).waitFor()
          }
          await button(page, '关闭助手').click()
          await page.locator('#assistant-panel').waitFor({ state: 'hidden' })
          const hiddenAt = performance.now()
          if (!index || index === 10) await wait(1800)
          closed.push((await sample(app)).memory)
          if (!index || index === 10) {
            await page.locator('#assistant-panel').waitFor({ state: 'detached', timeout: 55_000 })
            const unloadedMs = Math.round(performance.now() - hiddenAt)
            assert.ok(unloadedMs <= 60_000, '助手面板未在一分钟内卸载')
            await wait(2200)
            const settled = { ...await sample(app), unloadedMs }
            if (index === 0) row.firstSettled = settled
            else row.lastSettled = settled
          }
        }
        row.closed = closed
        console.log('10 cycles', closed, 'settled', row.firstSettled.memory, row.lastSettled.memory)
      }
    }
    assert.deepEqual(errors, [])
    await writeFile(join(output, startupOnly ? 'startup.json' : 'comparison.json'), JSON.stringify(records, null, 2))
  } finally {
    await app.close()
    assert.ok(original.equals(await readFile(file)))
  }
}

try {
  for (const mode of cases) await mkdir(join(temp, mode))
  await writeFile(join(temp, 'disabled', 'assistant-disabled'), '')
  const history = join(temp, 'available', 'assistant-v1')
  await mkdir(history)
  const name = createHash('sha256').update(project.toLowerCase()).digest('hex') + '-antigravity.jsonl'
  await writeFile(join(history, name), Array.from({ length: 50 }, (_, i) => JSON.stringify({
    id: '', key: String(i), first: !i, input: '第 ' + i + ' 条消息，如何定位这个问题？', text: '先检查调用位置和返回值，确认当前分支已生效。'.repeat(5),
  }) + '\n').join(''))
  for (let round = 0; round <= Number(rounds); round++) {
    const order = Math.floor(round / cases.length) % 2 ? [...cases].reverse() : cases
    for (let offset = 0; offset < order.length; offset++) await run(order[(round + offset) % order.length], round)
  }
  for (const mode of cases) {
    const results = records.filter(row => row.mode === mode)
    console.log(mode, 'P50', median(results.map(row => row.ms)), median(results.map(row => row.memory)),
      mode === 'available' && !startupOnly ? 'history delta ' + median(results.map(row => row.panel - row.memory)) : '')
  }
} finally {
  observer.stdin.end('quit\n')
  await rm(temp, { recursive: true, force: true, maxRetries: 6 })
}
