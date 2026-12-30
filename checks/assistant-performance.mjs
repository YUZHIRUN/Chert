import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import executablePath from 'electron'
import { fixtureElectron as electron } from './fixture-electron.mjs'

const [baseline, folder, rounds = '7'] = process.argv.slice(2)
assert.ok(process.platform === 'win32' && baseline && folder && /^[1-9]\d?$/.test(rounds),
  'node checks/assistant-performance.mjs <baseline app> <project> [rounds] [--file=...] [--label=...] [--previous=...] [--database=...] [--startup|--panel|--long-history]')
const startupOnly = process.argv.includes('--startup')
const panelOnly = process.argv.includes('--panel')
const longHistory = process.argv.includes('--long-history')
assert.ok([startupOnly, panelOnly, longHistory].filter(Boolean).length <= 1)
const option = name => process.argv.find(value => value.startsWith(name + '='))?.slice(name.length + 1)
const label = option('--label') ?? 'chat'
assert.match(label, /^[a-zA-Z0-9_-]+$/)
const project = await realpath(folder)
const file = await realpath(resolve(project, option('--file') ?? 'bsw/LICENSE.txt'))
const localPath = relative(project, file)
assert.ok(localPath && !isAbsolute(localPath) && !/^\.\.([\\/]|$)/.test(localPath))
const original = await readFile(file)
const previous = option('--previous')
const databasePath = option('--database')
const database = databasePath && await realpath(resolve(project, databasePath))
const databaseKey = project.replaceAll('\\', '/').toLowerCase()
const databaseDigest = async () => createHash('sha256').update(await readFile(database)).digest('hex')
const originalDigest = database && await databaseDigest()
assert.ok(!database || startupOnly, '固定编译数据库仅用于启动测试')
const output = resolve('artifacts/r13', label)
await mkdir(output, { recursive: true })
const temp = await mkdtemp(join(tmpdir(), 'chert-r13-benchmark-'))
const cases = panelOnly ? (previous ? ['before', 'available'] : ['available'])
  : ['baseline', previous ? 'before' : 'disabled', 'available']
const hasAssistant = mode => mode === 'before' || mode === 'available'
const entryFor = mode => resolve(mode === 'baseline' ? baseline : mode === 'before' ? previous : '.')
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
  assert.ok(items.some(item => item.name === 'chert-core') && items.every(item => item.privateWorkingSetBytes >= 0),
    '进程采样不完整 ' + JSON.stringify(items))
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
  const entry = entryFor(mode)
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
    await checkTarget(page)
    if (!startupOnly && hasAssistant(mode)) await dismissTargetPrompt(page)
    if (database) {
      const selected = await page.evaluate(key =>
        JSON.parse(localStorage.getItem('chert.cppCompileDatabases') || '{}')[key]?.selected, databaseKey)
      assert.equal(selected, database)
    }
    assert.equal(await button(page, 'Chert Agent').count(), hasAssistant(mode) ? 1 : 0)
    // Chromium may omit file:// scripts from Resource Timing. Check the active stylesheets too.
    const panelLoaded = await page.evaluate(() =>
      performance.getEntriesByType('resource').some(resource => resource.name.includes('AssistantPanel')) ||
      Array.from(document.styleSheets).some(sheet => sheet.href?.includes('AssistantPanel-')))
    assert.equal(panelLoaded, false)
    const row = { mode, round, ms, launch, renderer, memory, items }
    if (startupOnly) {
      // Git and the indexer may be active at the normal sampling point.
      await wait(4000)
      const later = await sample(app)
      row.laterMemory = later.memory
      row.laterItems = later.items
      if (database) {
        const servers = later.items.filter(item => item.name === 'clangd')
        assert.equal(servers.length, 1)
        row.clangd = total(servers)
        row.excludingClangd = later.memory - row.clangd
      }
    }
    if (round) records.push(row)
    console.log(mode, round, ms, memory)
    if (!startupOnly && hasAssistant(mode) && round) {
      // The IAR configuration prompt can close between the startup and panel measurements.
      row.panelBase = (await sample(app)).memory
      await page.evaluate(() => localStorage.setItem('chert.assistant.setup', '1'))
      await button(page, 'Chert Agent').click()
      await page.locator('.thread .reply').nth(49).waitFor()
      await wait(700)
      assert.equal(await page.locator('.thread .reply').count(), 50)
      row.panel = (await sample(app)).memory
      await writeFile(join(output, 'comparison.json'), JSON.stringify(records, null, 2))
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
            settled.extended = [settled.memory]
            for (let count = 0; count < 2; count++) {
              await wait(2000)
              settled.extended.push((await sample(app)).memory)
            }
            settled.attached = await page.evaluate(() => document.querySelectorAll('*').length)
            if (index === 0) row.firstSettled = settled
            else row.lastSettled = settled
          }
        }
        row.byPid = await processTypes(app)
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

async function checkTarget(page) {
  // An extra launcher tab would measure its editor even if the project file failed to open.
  const tabs = page.locator('.tab-track .tab')
  assert.equal(await tabs.count(), 1, '基准测试应当只打开目标文件')
  const title = await tabs.locator('button[aria-current="page"]').getAttribute('title')
  assert.ok(title && relative(file, resolve(project, title)) === '', '编辑器没有打开待测文件')
}

function processTypes(app) {
  return app.evaluate(({ app }) => Object.fromEntries(
    app.getAppMetrics().map(process => [process.pid, process.type]),
  ))
}

async function checkLongHistory() {
  const profile = join(temp, 'long-history')
  const directory = join(profile, 'assistant-v1')
  await mkdir(directory, { recursive:true })
  const name = createHash('sha256').update(project.toLowerCase()).digest('hex') + '-codex.jsonl'
  const turns = 10000
  const now = Date.now()
  const log = Array.from({ length:turns }, (_, index) => JSON.stringify({
    first:index === 0, session:'sample', key:'turn-' + index, id:'sample', agent:'codex',
    updated:now - 1000 * (turns - index), title:'采样周期 · 分页验收',
    input:'第 ' + (index + 1) + ' 轮，通道 ' + (index % 16) + ' 的采样间隔是多少？',
    text:'采样间隔为 **' + (10 + index % 17) + ' ms**。\n\n固定配置请查看 `SAMPLE_PERIOD_MS`。变更后需检查采样和调度周期是否匹配。',
  }) + '\n').join('')
  await writeFile(join(directory, name), log)
  const app = await electron.launch({ executablePath, env, args:[resolve('.'), '--user-data-dir=' + profile, project, file] })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.getByLabel('代码编辑区', { exact:true }).waitFor()
    await page.evaluate(() => {
      localStorage.setItem('chert.assistant.setup', '1')
      localStorage.setItem('chert.assistant', 'codex')
    })
    await wait(1600)
    await checkTarget(page)
    await dismissTargetPrompt(page)
    const panel = page.locator('#assistant-panel')
    const result = { turns, samples:[], transitions:[] }
    async function measure(phase) {
      const { memory, items } = await sample(app)
      const types = await processTypes(app)
      const byType = {}
      for (const { pid, name, privateWorkingSetBytes } of items) {
        const type = types[pid] ?? name
        byType[type] = (byType[type] ?? 0) + privateWorkingSetBytes
      }
      const mounted = await panel.locator('article[data-turn]').count()
      assert.ok(mounted <= 50)
      result.samples.push({ phase, memory, mounted, byType })
      await writeFile(join(output, 'history.json'), JSON.stringify(result, null, 2))
    }
    await measure('before')
    const start = performance.now()
    await button(page, 'Chert Agent').click()
    const last = panel.locator('[data-turn="turn-' + (turns - 1) + '"] .reply')
    await last.waitFor()
    result.openMs = Math.round(performance.now() - start)
    await wait(700)
    await measure('open')
    const atBottom = () => panel.locator('.thread').evaluate(feed =>
      feed.scrollHeight - feed.clientHeight - feed.scrollTop < 2)
    assert.ok(await atBottom(), '首次显示应停在最新回复')
    result.scroll = await panel.locator('.thread').evaluate(async feed => {
      const limit = feed.scrollHeight - feed.clientHeight
      if (limit <= 0) throw Error('缺少可滚动的历史消息')
      const frames = []
      let previous
      for (let index = 0; index < 120; index++) {
        feed.scrollTop = (index < 60 ? 59 - index : index - 60) * limit / 59
        const timestamp = await new Promise(resolve => requestAnimationFrame(resolve))
        if (previous !== undefined) frames.push(timestamp - previous)
        previous = timestamp
      }
      return frames
    })
    for (let end = turns; end > 50; end -= 50) {
      const elapsed = await panel.locator('.thread').evaluate(async (feed, end) => {
        const current = feed.querySelectorAll('article[data-turn]')
        if (current.length !== 50 || Array.from(current).some((item, index) => item.dataset.turn !== 'turn-' + (end - 50 + index)))
          throw Error('历史顺序错误，结束位置 ' + end)
        const earlier = feed.querySelector('.earlier')
        if (!earlier || earlier.disabled) throw Error('无法翻页，结束位置 ' + end)
        feed.scrollTop = 0
        const start = performance.now()
        earlier.click()
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
        while (!feed.querySelector('[data-turn="turn-' + (end - 100) + '"] .reply')) {
          if (performance.now() - start > 5000) throw Error('历史翻页超时，结束位置 ' + end)
          await frame()
        }
        await frame()
        return performance.now() - start
      }, end)
      result.transitions.push(elapsed)
      if ([20, 100, 199].includes(result.transitions.length)) await measure('page-' + result.transitions.length)
    }
    assert.deepEqual(await panel.locator('article[data-turn]').evaluateAll(rows => rows.map(row => row.dataset.turn)),
      Array.from({ length:50 }, (_, index) => 'turn-' + index))
    assert.equal(await panel.locator('.earlier').count(), 0)
    await panel.locator('.return-latest').click()
    await last.waitFor()
    await wait(1600)
    await measure('returned')
    assert.ok(await atBottom(), '返回最新页后应停在最新回复')
    await button(page, '关闭助手').click()
    await panel.waitFor({ state:'detached', timeout:60000 })
    await wait(2200)
    await measure('unloaded')
    await button(page, 'Chert Agent').click()
    await last.waitFor()
    await measure('reopened')
    assert.deepEqual(errors, [])
    const percentile = samples => [...samples].sort((a,b) => a - b)[Math.ceil(samples.length * 0.95) - 1]
    console.log('History P95 (ms): scroll', percentile(result.scroll), 'page', percentile(result.transitions))
  } finally {
    await app.close()
    assert.ok(original.equals(await readFile(file)))
  }
}

async function dismissTargetPrompt(page) {
  const prompt = page.getByRole('dialog', { name:/IAR/ })
  if (await prompt.count()) {
    await prompt.getByRole('button', { name:'稍后', exact:true }).click()
    await prompt.waitFor({ state:'detached' })
    await wait(1200)
  }
}

async function compare() {
  for (const mode of cases) await mkdir(join(temp, mode))
  if (cases.includes('disabled')) await writeFile(join(temp, 'disabled', 'assistant-disabled'), '')
  const history = join(temp, 'available', 'assistant-v1')
  await mkdir(history)
  const name = createHash('sha256').update(project.toLowerCase()).digest('hex') + '-antigravity.jsonl'
  await writeFile(join(history, name), Array.from({ length: 50 }, (_, i) => JSON.stringify({
    id: '', key: String(i), first: !i, input: '第 ' + i + ' 条消息，如何定位这个问题？', text: '先检查调用位置和返回值，确认当前分支已生效。'.repeat(5),
  }) + '\n').join(''))
  if (cases.includes('before')) {
    const before = join(temp, 'before', 'assistant-v1')
    await mkdir(before)
    await writeFile(join(before, name), await readFile(join(history, name)))
  }
  if (database) {
    for (const mode of cases) {
      const app = await electron.launch({ executablePath, env, args: [entryFor(mode), '--user-data-dir=' + join(temp, mode)] })
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await page.evaluate(({ key, database }) => {
          localStorage.setItem('chert.cppCompileDatabases', JSON.stringify({ [key]: { selected:database, known:[database] } }))
        }, { key:databaseKey, database })
      } finally {
        await app.close()
      }
    }
  }
  for (let round = 0; round <= Number(rounds); round++) {
    const order = round % 2 ? [...cases].reverse() : cases
    const first = order.length > 2 ? round % order.length : 0
    for (let offset = 0; offset < order.length; offset++) await run(order[(first + offset) % order.length], round)
  }
  for (const mode of cases) {
    const results = records.filter(row => row.mode === mode)
    console.log(mode, 'P50', median(results.map(row => row.ms)), median(results.map(row => row.memory)),
      hasAssistant(mode) && !startupOnly ? 'history delta ' + median(results.map(row => row.panel - row.panelBase)) : '')
  }
}

try {
  if (longHistory) await checkLongHistory()
  else await compare()
} finally {
  observer.stdin.end('quit\n')
  await rm(temp, { recursive: true, force: true, maxRetries: 6 })
  if (database) assert.equal(await databaseDigest(), originalDigest, '编译数据库内容发生变化')
}
