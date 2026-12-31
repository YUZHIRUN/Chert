import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { fixtureElectron } from './fixture-electron.mjs'

export async function releaseEnvironment(directory, extraPaths = []) {
  assert.equal(process.platform, 'win32')
  const windows = process.env.SystemRoot
  const system = join(windows, 'System32')
  const home = join(directory, '用户')
  const env = {
    SystemRoot: windows, WINDIR: windows, SystemDrive: process.env.SystemDrive, ComSpec: join(system, 'cmd.exe'),
    NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS, PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE,
    PATH: [system, windows, join(system, 'WindowsPowerShell/v1.0'), ...extraPaths].join(';'), PATHEXT: '.EXE;.CMD;.BAT;.COM',
    USERPROFILE: home, HOME: home, APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'),
    ProgramFiles: join(home, 'Programs'), 'ProgramFiles(x86)': join(home, 'Programs x86'),
    TEMP: join(home, 'Temp'), TMP: join(home, 'Temp'),
  }
  for (const path of [env.APPDATA, env.LOCALAPPDATA, env.TEMP, env.ProgramFiles, env['ProgramFiles(x86)']])
    await mkdir(path, { recursive: true })
  for (const tool of ['node', 'npm', 'rustc', 'cargo', 'rustup', 'clangd']) {
    const result = spawnSync(join(system, 'where.exe'), [tool], { env, cwd: home, windowsHide: true })
    assert.equal(result.status, 1, tool + ' 不应出现在测试路径中')
  }
  return env
}

export async function quietRelease(instance) {
  await instance.evaluate(async electron => {
    const hide = window => {
      window.setSkipTaskbar(true)
      window.setOpacity(0)
      window.webContents.setBackgroundThrottling(false)
      window.show = () => window.showInactive()
    }
    electron.app.on('browser-window-created', (_event, window) => hide(window))
    // The debugger can interrupt Electron in the middle of its lazy BrowserWindow initialization.
    await new Promise(done => setImmediate(done))
    if (electron.app.isReady()) for (const window of electron.BrowserWindow.getAllWindows()) hide(window)
  })
}

function processes(pid) {
  const result = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('checks/windows-processes.ps1'),
    '-RootProcess', String(pid),
  ], { windowsHide: true, timeout: 45000, encoding: 'utf8' })
  const rows = JSON.parse(result.replace(/^\uFEFF/, ''))
  assert.ok(rows.some(row => row.pid === pid && row.privateWorkingSetBytes > 0))
  assert.ok(!rows.some(row => /^(node|npm|rustc|cargo|rustup)\.exe$/i.test(row.name)))
  return { bytes: rows.reduce((sum, row) => sum + row.privateWorkingSetBytes, 0), rows }
}

async function verify(executablePath, welcomeOnly) {
  const base = dirname(executablePath)
  const portable = existsSync(join(base, 'resources/portable'))
  const type = portable ? 'portable' : 'installed'
  const data = join(base, 'data')
  const unseeded = portable && !welcomeOnly && !existsSync(data)
  assert.equal(basename(executablePath), 'Chert.exe')
  const corePath = join(base, 'resources/tools/chert-core.exe')
  const clangdPath = join(base, 'resources/tools/clangd.exe')
  for (const path of [corePath, clangdPath]) assert.ok(existsSync(path), path)
  assert.ok(!existsSync(join(base, 'resources/tools/code.exe')))
  assert.ok(!existsSync(join(base, 'resources/clangd/code.exe')))
  const output = resolve('artifacts/r143')
  await mkdir(output, { recursive: true })
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'chert-release-')))
  const profile = unseeded ? data : join(directory, '配置')
  const folder = join(directory, '中文 工程')
  const source = join(folder, '入口.c')
  const result = { type, unseeded }
  const errors = []
  let instance
  try {
    const env = await releaseEnvironment(directory)
    await mkdir(folder)
    await writeFile(source, '#include <stdint.h>\nuint32_t sample_count = 42;\n')
    const launch = async (...files) => {
      const started = performance.timeOrigin + performance.now()
      instance = await _electron.launch({
        executablePath, cwd: directory, env, args: [...(unseeded ? [] : ['--user-data-dir=' + profile]), ...files],
      })
      await quietRelease(instance)
      const page = await instance.firstWindow()
      page.setDefaultTimeout(20000)
      page.on('pageerror', error => errors.push(error.message))
      const application = await instance.evaluate(({ app }) => ({
        packaged: app.isPackaged, executable: process.execPath, profile: app.getPath('userData'),
        path: process.env.PATH, pid: process.pid, electron: process.versions.electron,
      }))
      assert.ok(application.packaged)
      assert.equal(application.executable.toLowerCase(), executablePath.toLowerCase())
      assert.equal(application.profile.toLowerCase(), profile.toLowerCase())
      assert.equal(application.path, env.PATH)
      await page.waitForFunction(() => !!window.chert)
      return { page, application, started }
    }
    const home = await launch()
    await home.page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
    result.welcomeMs = Math.round(await home.page.evaluate(() => performance.timeOrigin + performance.now()) - home.started)
    result.electron = home.application.electron
    await wait(2000)
    result.idle = processes(home.application.pid)
    assert.ok(result.idle.rows.some(row => row.pid === home.application.pid && row.name.toLowerCase() === 'chert.exe'))
    assert.ok(!result.idle.rows.some(row => /^(code|chert-core|clangd)\.exe$/i.test(row.name)))
    if (!welcomeOnly) await home.page.screenshot({ path: join(output, type + '-welcome.png') })
    await instance.close()
    instance = undefined
    if (welcomeOnly) {
      result.reopen = []
      for (let round = 0; round < 3; round++) {
        const next = await launch()
        await next.page.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
        const elapsed = await next.page.evaluate(() => performance.timeOrigin + performance.now()) - next.started
        result.reopen.push(Math.round(elapsed))
        await instance.close()
        instance = undefined
      }
      assert.deepEqual(errors, [])
      await writeFile(join(output, type + '-startup.json'), JSON.stringify(result, null, 2))
      console.log(type, 'new profile', result.welcomeMs, 'ms, subsequent', result.reopen, 'ms')
      return
    }
    const { page, application } = await launch(folder, source)
    await fixtureElectron.trust(page)
    const editor = page.getByLabel('代码编辑区', { exact: true })
    await editor.waitFor()
    assert.match(await editor.innerText(), /sample_count/)
    const tools = await page.evaluate(async () => (await Promise.all(['cpp', 'rust', 'web'].map(group =>
      window.chert.languageTools(group)))).flat())
    for (const key of ['cargo', 'node']) {
      const probe = tools.find(tool => tool.name === key)
      assert.ok(probe?.error && !probe.path, JSON.stringify(probe))
    }
    const clangd = tools.find(tool => tool.name === 'clangd')
    assert.equal(clangd?.path.toLowerCase(), clangdPath.toLowerCase())
    assert.ok(clangd.version)
    result.clangd = clangd.version
    const paths = await page.evaluate(async () => (await window.chert.findFile('入口', true)).paths)
    assert.ok(paths.some(path => path.endsWith('入口.c')))
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('// 保存验证')
    await page.keyboard.press('Control+s')
    for (let attempt = 0; attempt < 100 && !(await readFile(source, 'utf8')).includes('// 保存验证'); attempt++) await wait(50)
    assert.match(await readFile(source, 'utf8'), /\/\/ 保存验证/)
    await page.keyboard.press('Control+Backquote')
    const outputContains = expected => [...document.querySelectorAll('.xterm-rows > div')]
      .map(row => row.textContent.replaceAll('\u00a0', ' ')).join('\n').includes(expected)
    await page.waitForFunction(outputContains, 'PS ')
    await page.locator('.terminal-host:visible .xterm-helper-textarea').focus()
    await page.keyboard.insertText("Write-Output ('r143-' + (6 * 7))")
    await page.keyboard.press('Enter')
    await page.waitForFunction(outputContains, 'r143-42')
    result.active = processes(application.pid)
    const hosts = result.active.rows.filter(row =>
      row.parent === application.pid && row.path?.toLowerCase() === corePath.toLowerCase())
    assert.ok(hosts.length >= 2, '缺少文件服务或终端进程')
    const servers = result.active.rows.filter(row => row.path?.toLowerCase() === clangdPath.toLowerCase())
    assert.equal(servers.length, 1, '单工程应复用同一个内置 clangd')
    assert.ok(hosts.some(host => host.pid === servers[0].parent), 'clangd 应由文件服务启动')
    assert.ok(!result.active.rows.some(row => /^code\.exe$/i.test(row.name)))
    await page.screenshot({ path: join(output, type + '-workbench.png') })
    await instance.close()
    instance = undefined
    const again = await launch(folder, source)
    await again.page.getByLabel('代码编辑区', { exact: true }).waitFor()
    await again.page.waitForFunction(() => document.querySelector('[aria-label="代码编辑区"]')?.innerText.includes('保存验证'))
    assert.equal(await again.page.locator('dialog.trust-dialog[open]').count(), 0)
    assert.deepEqual(errors, [])
    await writeFile(join(output, type + '.json'), JSON.stringify(result, null, 2))
    console.log(type, 'welcome', result.welcomeMs, 'ms', result.idle.bytes, 'bytes, clangd', result.clangd,
      'trust, search, save, terminal and restart OK')
  } catch (error) {
    const page = instance?.windows()[0]
    if (page && !page.isClosed()) {
      console.error(await page.locator('body').innerText({ timeout: 3000 }).then(text => text.slice(-1100)), errors)
      await page.screenshot({ path: join(output, type + '-failure.png') })
    }
    throw error
  } finally {
    if (instance) await instance.close()
    assert.equal(dirname(directory), await realpath(tmpdir()))
    assert.ok(basename(directory).startsWith('chert-release-'))
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const welcomeOnly = process.argv[2] === '--welcome'
  const paths = process.argv.slice(welcomeOnly ? 3 : 2)
  assert.ok(paths.length, 'node checks/windows-release.mjs [--welcome] <Chert.exe> [...]')
  for (const file of paths) await verify(await realpath(file), welcomeOnly)
}
