import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir, cpus, totalmem, release } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import executablePath from 'electron'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import { sourceDirectory } from './bundle-fixtures.mjs'
import { quietRelease, releaseEnvironment } from './windows-release.mjs'

const [label, studio, uds, rounds = '3', selection = 'edit,iar,python,vue,mixed'] = process.argv.slice(2)
assert.ok(process.platform === 'win32' && /^[\w-]+$/.test(label ?? '') && studio && uds && /^[1-9]$/.test(rounds),
  'node checks/language-performance.mjs <label> <MicaStudio> <1_UDS_TOOL> [rounds] [edit,iar,python,vue,mixed | search | updates | windows | large] [--verify-release] [--acceptance]')
const acceptance = process.argv.includes('--acceptance')
const output = resolve(acceptance ? 'artifacts/r14' : 'artifacts/r126', label)
const packaged = process.env.CHERT_PERF_EXE
const coreName = packaged ? 'code' : 'chert-core'
const entry = resolve(packaged ?? process.env.CHERT_PERF_APP ?? '.')
const root = resolve(studio)
const iar = join(root, 'SampleProject_S32K324/IAR')
const originalDatabase = join(iar, '.chert/compile/Debug/compile_commands.json')
const sources = {
  edit: join(root, 'bsw/LICENSE.txt'),
  iar: join(iar, 'ASW/CDD/CDD_DRV8705.c'),
  python: resolve(uds, 'CommonClass/CommonFuncs.py'),
  vue: join(root, 'apps/web/src/components/dialogs/AutosarImportDialog.vue'),
}
const elapsed = start => Math.round(performance.now() - start)
const profile = await mkdtemp(join(tmpdir(), 'chert-r126-'))
const database = acceptance ? join(profile, 'compile_commands.json') : originalDatabase
const generation = acceptance ? 0 : 1
const env = packaged
  ? await releaseEnvironment(profile, [process.env.CHERT_TEST_GIT, process.env.CHERT_TEST_PYTHON].filter(Boolean))
  : { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const launch = async paths => {
  const instance = await electron.launch({
    executablePath: packaged ? entry : executablePath, env, cwd: packaged ? profile : process.cwd(),
    args: [...(packaged ? [] : [entry]), '--user-data-dir=' + profile, ...paths],
  })
  if (packaged) await quietRelease(instance)
  return instance
}
const choose = (app, path) => app.evaluate(({ dialog }, path) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
}, path)

async function prepare() {
  const app = await launch([])
  try {
    if (packaged) {
      assert.ok(await app.evaluate(({ app }) => app.isPackaged))
      assert.equal(await app.evaluate(() => process.execPath.toLowerCase()), entry.toLowerCase())
    }
    const page = await app.firstWindow()
    await page.waitForFunction(() => !!window.chert)
    await choose(app, sourceDirectory)
    for (const id of ['python', 'vue']) await page.evaluate(id => window.chert.changeLanguage(id, 'offline'), id)
    const projects = (await readdir(iar)).filter(name => /\.ewp$/i.test(name))
    assert.equal(projects.length, 1)
    // Keep clangd's index and compilation database in the temporary profile, away from the real IAR project.
    if (acceptance) await copyFile(originalDatabase, database)
    await page.evaluate(({ iar, project, selected }) => {
      localStorage.setItem('chert.cppCompileDatabases', JSON.stringify({
        [iar.replaceAll('\\', '/').toLowerCase()]: { selected, known: selected ? [selected] : [], iarTarget: JSON.stringify([project, 'Debug']) },
      }))
    }, { iar, project: projects[0], selected: acceptance ? database : null })
    const system = { os: release(), cpu: cpus()[0].model, logical: cpus().length, bytes: totalmem(),
      electron: await app.evaluate(() => process.versions.electron), entry }
    await writeFile(join(output, 'environment.json'), JSON.stringify(system, null, 2))
  } finally {
    await app.close()
  }
}

const observer = spawn('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('checks/windows-processes.ps1'), '-Stream',
], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
const readings = createInterface({ input: observer.stdout })[Symbol.asyncIterator]()
async function counters(pid) {
  observer.stdin.write(pid + '\n')
  const line = await readings.next()
  assert.ok(!line.done, '进程采样器异常退出')
  return JSON.parse(line.value)
}

async function sample(app) {
  // Playwright may wrap the installed executable with cmd.exe on Windows.
  const pid = packaged ? await app.evaluate(() => process.pid) : app.process().pid
  const processes = await counters(pid)
  if (packaged) assert.ok(!processes.some(item => /^(node|npm|rustc|rustup|cargo)$/i.test(item.name)))
  const core = processes.find(item => item.parent === pid && item.name.toLowerCase() === coreName)
  assert.ok(processes.some(item => item.pid === pid) && core, '未找到主进程或文件服务')
  assert.ok(processes.every(item => item.privateWorkingSetBytes >= 0 && Number.isFinite(item.cpuMs)), '缺少进程计数器')
  return { mib: Math.round(processes.reduce((sum, item) => sum + item.privateWorkingSetBytes, 0) / 1048576), processes, core }
}

async function ready(page, id) {
  if (id === 'edit') return
  await page.waitForFunction(({ id, database }) => [...document.querySelectorAll('.compilation-status')].some(item =>
    id === 'iar' ? item.title.toLowerCase() === database.toLowerCase() :
      item.textContent.includes(id === 'vue' ? 'Vue · TS 就绪' : '已连接')), { id, database }, { timeout: 60000 })
}

async function complete(page, id, original) {
  const file = sources[id]
  const [fragment, insert, expected] = {
    python: ['CommonVars.flash_stop_flag', 'CommonVars.§', 'flash_stop_flag'],
    vue: ['</script>', 'autosarImportAnalysis.value?.§\n</script>', 'filesScanned'],
    iar: ['frame = CDD_DRV8705_BuildFrame', 'frame = CDD_DRV8705_Buil§', 'CDD_DRV8705_BuildFrame'],
  }[id]
  assert.ok(original.includes(fragment))
  const source = original.replace(fragment, insert)
  const compilation = id === 'iar' ? { database, generation } : {}
  const start = performance.now()
  const labels = await page.evaluate(async ({ file, source, compilation }) => {
    const lines = source.split('§')[0].split('\n')
    const items = await window.chert.completion(file, lines.length - 1, lines.at(-1).length,
      { [file]: source.replace('§', '') }, [file], compilation)
    return (items.items ?? items).map(item => item.label)
  }, { file, source, compilation })
  const time = elapsed(start)
  assert.ok(labels.some(label => label.trim().split('(')[0].trim() === expected),
    expected + ' 未命中，返回 ' + labels.length + ' 项 ' + labels.slice(0, 3).join(', '))
  return time
}

async function searchSample(page, query, target) {
  const result = await page.evaluate(async ({ query, target }) => {
    const start = performance.now()
    let first, found
    const observe = paths => {
      if (paths?.length) first ??= Math.round(performance.now() - start)
      if (paths?.some(path => path.replaceAll('\\', '/').toLowerCase().endsWith(target)))
        found ??= Math.round(performance.now() - start)
    }
    const dispose = window.chert.onSearchBatch(batch => {
      if (batch.token === 126) observe(batch.paths)
    })
    try {
      const { paths, truncated } = await window.chert.findFile(query, true, {}, 126)
      observe(paths)
      const total = Math.round(performance.now() - start)
      const repeated = await window.chert.findFile(query, true)
      return { first, found, total, repeated: Math.round(performance.now() - start - total),
        stable: truncated === repeated.truncated && JSON.stringify(paths) === JSON.stringify(repeated.paths),
        count: paths.length, truncated, paths }
    } finally {
      dispose()
    }
  }, { query, target: target.toLowerCase() })
  const { paths, ...metrics } = result
  const ranking = createHash('sha256').update(JSON.stringify(paths)).digest('hex')
  const report = { ...metrics, ranking }
  assert.ok(result.found != null && result.stable, JSON.stringify(report))
  assert.ok(paths.some(path => path.replaceAll('\\', '/').toLowerCase().endsWith(target.toLowerCase())))
  return report
}

async function searchCheck() {
  const app = await launch([root, sources.edit])
  try {
    const page = await app.firstWindow()
    await page.getByLabel('代码编辑区', { exact: true }).waitFor()
    const report = await searchSample(page, 'm13', '/docs/requirements/M13.md')
    console.log(report)
    await writeFile(join(output, 'search.json'), JSON.stringify(report, null, 2))
  } finally {
    await app.close()
  }
}

// Send the same change sets to the real backend even while other tools write into the project.
async function replayIndex(build, query) {
  const core = spawn(join(entry, 'target/debug/chert-core.exe'), [], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
  })
  const closed = new Promise((resolve, reject) => {
    core.once('error', reject)
    core.once('close', resolve)
  })
  const replies = createInterface({ input: core.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method, data) {
    core.stdin.write(JSON.stringify({ method, id: ++id, ...data }) + '\n')
    const message = await replies.next()
    assert.ok(!message.done, '索引服务已退出')
    const reply = JSON.parse(message.value)
    assert.equal(reply.id, id)
    assert.ok(!reply.error, reply.error)
    return reply.value
  }
  try {
    await request('root', { path: root })
    await request('addRoot', { path: build })
    let version = 1
    await query(async (text, changes = []) => {
      const base = version
      if (changes.length) version++
      return request('findFile', { text, details: true, fileListGeneration: version,
        fileListBase: base, fileChanges: changes, fileIndexCache: join(profile, 'index.json') })
    }, async () => {
      const backend = (await counters(core.pid)).find(item => item.pid === core.pid)
      assert.ok(backend && Number.isFinite(backend.cpuMs), '未取得后端进程计数器')
      return { cpuMs: backend.cpuMs, privateMiB: Math.round(backend.privateWorkingSetBytes / 1048576) }
    })
  } finally {
    core.stdin.end()
    assert.equal(await closed, 0)
  }
}

async function desktopIndex(outputRoot, query) {
  const app = await launch([root, outputRoot, sources.edit])
  try {
    const page = await app.firstWindow()
    await page.getByLabel('代码编辑区', { exact: true }).waitFor()
    await page.evaluate(folder => {
      const events = { build: 0, external: 0, refresh: 0, unknown: 0 }
      window.chert.onFileChanges(change => {
        if (change.refreshFileIndex) events.refresh++
        if (change.structure) {
          for (const path of change.paths) {
            if (path === folder) events.unknown++
            if (path.startsWith(folder)) events.build++
            else events.external++
          }
        }
      })
      window.readEvents = () => {
        const sample = { ...events }
        events.external = events.build = events.refresh = events.unknown = 0
        return sample
      }
    }, outputRoot)
    await query(text => page.evaluate(name => window.chert.findFile(name, true), text),
      () => page.evaluate(() => window.readEvents()))
  } finally {
    await app.close()
  }
}

async function updateCheck() {
  const outputRoot = join(profile, 'build')
  const generated = join(outputRoot, 'generated')
  const moved = join(outputRoot, 'previous')
  const common = join(root, 'bsw/Common')
  const source = join(common, 'src/Mica_MemLib.c')
  const original = await readFile(source)
  await mkdir(generated, { recursive: true })
  const run = process.argv.includes('--replay') ? replayIndex : desktopIndex
  const measurements = []
  await run(outputRoot, async (find, sampleStage) => {
    const search = async changes => {
      const start = performance.now()
      const result = await find('m13', changes)
      return { paths: result.paths, ms: elapsed(start), pending: !!result.pendingChanges }
    }
    const initial = await search()
    const target = /[\\/]docs[\\/]requirements[\\/]M13\.md$/i
    assert.ok(initial.paths.some(path => target.test(path)))
    const rank = paths => createHash('sha256').update(JSON.stringify(paths)).digest('hex')
    const ranking = rank(initial.paths)
    console.log('m13', initial.ms, ranking)
    const checkpoint = async (stage, file, changes, absent = false) => {
      await wait(250)
      const start = performance.now()
      let result = await search(changes)
      const first = result.ms
      const deferred = result.pending
      while (result.pending) {
        assert.ok(elapsed(start) < 90000, stage + ' 未完成增量更新')
        await wait(500)
        result = await search()
      }
      const total = elapsed(start)
      const sample = await sampleStage()
      const record = { stage, first, total, deferred, same: rank(result.paths) === ranking, ...sample }
      console.log(JSON.stringify(record))
      measurements.push(record)
      await writeFile(join(output, 'updates.json'), JSON.stringify({ ranking, initial: initial.ms, measurements }, null, 2))
      assert.ok(result.paths.some(path => target.test(path)))
      if (file) {
        const { paths } = await find(basename(file))
        assert.equal(paths.includes(file), !absent, stage + ' ' + file)
      }
    }
    const compile = async index => {
      const base = join(generated, 'chert126_unit' + index)
      await promisify(execFile)('gcc', ['-std=c99', '-I', join(common, 'include'), '-c', source,
        '-MMD', '-MF', base + '.d', '-o', base + '.o'], { windowsHide: true, cwd: generated })
    }
    await checkpoint('cached')
    for (let round = 0; round < 4; round++) {
      const outputs = []
      for (let unit = 0; unit < 6; unit++) {
        const index = round * 6 + unit
        await compile(index)
        outputs.push(join(generated, 'chert126_unit' + index + '.o'), join(generated, 'chert126_unit' + index + '.d'))
      }
      await checkpoint('gcc' + round, outputs[0], outputs)
    }
    const header = index => join(generated, 'chert126_cfg_' + index + '.h')
    const generate = async (offset, count) => {
      for (let start = offset; start < offset + count; start += 16) {
        await Promise.all(Array.from({ length: Math.min(16, offset + count - start) },
          (_, index) => writeFile(header(start + index), '#define CHANNEL ' + (start + index) + '\n')))
        await wait(8)
      }
    }
    for (const [offset, count] of [[0, 128], [128, 512], [640, 1200]]) {
      await generate(offset, count)
      await checkpoint('create' + count, header(offset + count - 1), Array.from({ length: count }, (_, i) => header(offset + i)))
    }
    await generate(0, 128)
    await checkpoint('rewrite128', header(0))
    await rename(generated, moved)
    await checkpoint('rename', join(moved, basename(header(127))), [generated, moved])
    await rm(moved, { recursive: true })
    await checkpoint('delete', join(moved, basename(header(1839))), [moved], true)
    assert.ok(measurements.every(item => item.same), 'm13 结果或排序发生变化，请核对工程是否同时在更新')
  })
  assert.ok((await readFile(source)).equals(original))
}

async function sharedVueCheck() {
  const app = await launch([root, sources.vue])
  const original = await readFile(sources.vue, 'utf8')
  const workerIds = () => app.evaluate(({ app }) => app.getAppMetrics()
    .filter(item => item.name === 'Chert Vue Language Tools' || item.serviceName === 'Chert Vue Language Tools')
    .map(item => item.pid))
  try {
    const first = await app.firstWindow()
    await ready(first, 'vue')
    const ids = await workerIds()
    assert.equal(ids.length, 1)
    const opened = app.waitForEvent('window')
    await first.evaluate(() => window.chert.newWindow())
    const second = await opened
    await second.getByRole('button', { name: '关闭窗口', exact: true }).waitFor()
    await choose(app, sources.vue)
    await second.keyboard.press('Control+o')
    await ready(second, 'vue')
    await second.keyboard.press('Control+w')
    await second.getByLabel('代码编辑区', { exact: true }).waitFor({ state: 'hidden' })
    await first.bringToFront()
    await wait(6500)
    assert.deepEqual(await workerIds(), ids)
    await complete(first, 'vue', original.replaceAll('\r', ''))
    await first.keyboard.press('Control+w')
    await first.getByLabel('代码编辑区', { exact: true }).waitFor({ state: 'hidden' })
    await wait(7500)
    assert.deepEqual(await workerIds(), [])
    await choose(app, sources.vue)
    await first.keyboard.press('Control+o')
    await first.getByLabel('代码编辑区', { exact: true }).waitFor()
    await ready(first, 'vue')
    const fresh = await workerIds()
    assert.equal(fresh.length, 1)
    assert.notEqual(fresh[0], ids[0])
    await complete(first, 'vue', original.replaceAll('\r', ''))
    console.log('Vue 双窗口复用、最后关闭回收、重新打开后跨文件补全通过')
  } catch (error) {
    for (const page of app.windows()) console.error(await page.evaluate(() => ({
      focus: document.hasFocus(),
      status: [...document.querySelectorAll('.compilation-status,dialog[open]')].map(item => item.textContent.slice(0, 180)),
      file: document.querySelector('.cm-content')?.dataset.language,
    })))
    throw error
  } finally {
    await app.close()
    assert.equal(await readFile(sources.vue, 'utf8'), original)
  }
}

async function largeDocument() {
  const folder = join(profile, 'sample')
  await mkdir(folder)
  const file = join(folder, 'trace.txt')
  const rows = 200000
  const record = '  CAN1  RX  0x725  8  01 02 03 04 05 06 07 08    status=ready    channel=3    value=0123456789\n'
  const line = number => String(number).padStart(6, '0') + record
  const input = Buffer.from(Array.from({ length:rows }, (_, index) => line(index + 1)).join(''))
  await writeFile(file, input)
  const start = performance.now()
  const app = await launch([folder, file])
  const errors = []
  try {
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    const editor = page.getByLabel('代码编辑区', { exact:true })
    await editor.getByText(line(1).trim(), { exact:true }).waitFor()
    const ready = elapsed(start)
    const initial = await sample(app)
    const measurement = await editor.evaluate(async (node, rows) => {
      const scroller = node.closest('.cm-scroller')
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      const times = []
      let maxLines = 0
      for (let index = 0; index < 60; index++) {
        const start = performance.now()
        const ratio = (index % 2 ? 0.75 : 0.25) + (index % 10) / 100
        scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * ratio
        const expected = ratio * rows
        for (;;) {
          await frame()
          const lines = node.querySelectorAll('.cm-line')
          maxLines = Math.max(maxLines, lines.length)
          const middle = Number(lines[Math.floor(lines.length / 2)]?.textContent.slice(0, 6))
          if (Math.abs(middle - expected) <= 150) break
          if (performance.now() - start > 4000) throw Error('滚动后目标行未出现 ' + [index, expected, middle])
        }
        times.push(Math.round(performance.now() - start))
      }
      scroller.scrollTop = scroller.scrollHeight
      return { times, maxLines }
    }, rows)
    await editor.getByText(line(rows).trim(), { exact:true }).waitFor()
    const active = await sample(app)
    await page.keyboard.press('Control+w')
    await editor.waitFor({state:'hidden'})
    await wait(10000)
    const closed = await sample(app)
    const sorted = measurement.times.toSorted((a, b) => a - b)
    const result = { bytes:input.length, rows, ready, p50:sorted[29], p95:sorted[56], max:sorted.at(-1),
      rendered:measurement.maxLines, initial:initial.mib, active:active.mib, closed:closed.mib }
    console.log(JSON.stringify(result))
    await writeFile(join(output, 'large.json'), JSON.stringify({ result, measurement, initial, active, closed }, null, 2))
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
    assert.ok((await readFile(file)).equals(input))
  }
}

async function measure(id, round) {
  const first = id === 'mixed' ? 'python' : id
  const ids = id === 'mixed' ? ['python', 'vue'] : [first]
  const paths = id === 'mixed' ? [resolve(uds), root] : [id === 'iar' ? iar : id === 'python' ? resolve(uds) : root]
  const originals = new Map()
  for (const key of ids) originals.set(key, await readFile(sources[key]))
  const read = key => originals.get(key).toString().replaceAll('\r', '')
  const errors = []
  const result = { id, round }
  let owned = []
  const start = performance.now()
  const app = await launch([...paths, sources[first]])
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(20000)
    page.on('pageerror', error => errors.push(error.message))
    const editor = page.getByLabel('代码编辑区', { exact: true })
    if (acceptance) {
      const frame = await page.waitForFunction(() => {
        const editor = document.querySelector('[aria-label="代码编辑区"]')
        if (!editor?.isContentEditable || !editor.getClientRects().length || !editor.querySelector('.cm-line')) return false
        return performance.timeOrigin + performance.now()
      })
      result.editor = Math.round(await frame.jsonValue() - (performance.timeOrigin + start))
      assert.ok(result.editor > 0)
      const tabs = page.locator('.tab-track .tab')
      assert.equal(await tabs.count(), 1)
      const title = await tabs.locator('button[aria-current="page"]').getAttribute('title')
      assert.equal(resolve(paths[0], title).toLowerCase(), sources[first].toLowerCase())
    } else {
      await editor.waitFor()
      result.editor = elapsed(start)
    }
    await ready(page, first)
    result.ready = elapsed(start)
    if (first !== 'edit') result.completion = await complete(page, first, read(first))
    if (id === 'iar') {
      for (;;) {
        const status = await page.evaluate(({ iar, file, database, generation }) =>
          window.chert.indexProgress(iar, file, { database, generation }), { iar, file: sources.iar, database, generation })
        if (status.status === 'complete') break
        // A fresh acceptance profile has no clangd shards. Keep the regular warm-index timeout visible.
        if (acceptance && !result.slowIndex && elapsed(start) >= 90000) {
          result.slowIndex = true
          console.warn('IAR index still running after 90 s', status.percentage)
        }
        assert.ok(elapsed(start) < (acceptance ? 240000 : 90000), JSON.stringify(status))
        await wait(250)
      }
      result.index = elapsed(start)
    }
    if (id === 'mixed') {
      await choose(app, sources.vue)
      const switchAt = performance.now()
      await page.keyboard.press('Control+o')
      await ready(page, 'vue')
      result.secondReady = elapsed(switchAt)
      result.secondCompletion = await complete(page, 'vue', read('vue'))
    }
    await wait(1500)
    const initial = await sample(app)
    await wait(2000)
    const active = await sample(app)
    let cores = 0
    for (const item of active.processes) {
      const prior = initial.processes.find(row => row.pid === item.pid && row.started === item.started)
      if (prior) cores += (item.cpuMs - prior.cpuMs) / (item.sampledMs - prior.sampledMs)
    }
    result.cpu = +(cores * 100).toFixed(2)
    result.active = active.mib
    if (acceptance) {
      assert.ok(!active.processes.some(item => /^(agy|codex|cursor-agent|cursor|kimi|dsh|traex|traecli)$/i.test(item.name)))
      const search = {
        edit:['m13','/docs/requirements/M13.md'],
        iar:['w25q128jv','/Driver/w25q128jv.c'],
        python:['CommonFuncs','/CommonClass/CommonFuncs.py'],
      }[id]
      if (round === 1 && search) result.search = await searchSample(page, ...search)
    }
    if (id === 'mixed') {
      const back = performance.now()
      await page.keyboard.press('Control+w')
      await ready(page, 'python')
      result.switchBack = elapsed(back)
      result.repeat = await complete(page, 'python', read('python'))
    }
    const close = performance.now()
    await page.keyboard.press('Control+w')
    await editor.waitFor({ state: 'hidden' })
    result.close = elapsed(close)
    if (acceptance || id !== 'edit') await wait(10000)
    const closed = await sample(app)
    result.closed = closed.mib
    const core = closed.core
    owned = closed.processes.filter(item => item === core || item.name === 'clangd' || item.name === 'node' ||
      (packaged && item.parent === core.pid && /^(main|code)$/i.test(item.name)))
    if (process.argv.includes('--verify-release')) {
      const service = active.core
      if (packaged && first === 'python')
        assert.ok(active.processes.some(item => item.parent === service.pid && /^main$/i.test(item.name)), '未使用内置运行时')
      assert.deepEqual(owned.filter(item => item !== core), [], '关闭后仍有语言服务器')
      assert.ok(!await app.evaluate(({ app }) => app.getAppMetrics().some(item =>
        item.name === 'Chert Vue Language Tools' || item.serviceName === 'Chert Vue Language Tools')), 'Vue 未回收')
    }
    assert.deepEqual(errors, [])
    console.log(JSON.stringify(result))
    await writeFile(join(output, id + '-' + round + '.json'), JSON.stringify({ result, initial, active, closed }, null, 2))
  } catch (error) {
    console.error(id, await app.windows()[0]?.locator('.compilation-status').evaluateAll(nodes => nodes.map(n => [n.innerText, n.title])))
    throw error
  } finally {
    await app.close()
    for (const item of owned) {
      const end = performance.now() + 20000
      while (performance.now() < end) {
        try { process.kill(item.pid, 0) }
        catch (error) {
          if (error.code === 'ESRCH') break
          throw error
        }
        await wait(100)
      }
      assert.ok(performance.now() < end, item.name + ' 未随窗口退出')
    }
    for (const key of ids) assert.ok((await readFile(sources[key])).equals(originals.get(key)), key + ' 源文件发生变化')
  }
}

try {
  await mkdir(output, { recursive: true })
  if (selection !== 'updates' && selection !== 'large') await Promise.all([prepare(), counters(process.pid)])
  if (selection === 'large') await largeDocument()
  else if (selection === 'updates') await updateCheck()
  else if (selection === 'search') await searchCheck()
  else if (selection === 'windows') await sharedVueCheck()
  else {
    for (let round = 1; round <= Number(rounds); round++) {
      for (const id of selection.split(',')) await measure(id, round)
    }
  }
} finally {
  observer.stdin.end('quit\n')
  assert.ok(dirname(profile) === resolve(tmpdir()) && basename(profile).startsWith('chert-r126-'))
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
