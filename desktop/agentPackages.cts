import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { download, latest, isProvider, type Progress, type Provider, type Release, type Transport } from './agentReleases.cjs'
import { cursorCommand } from './cursorCli.cjs'

const execute = promisify(execFile)
const binaries = {
  cursor: 'dist-package/index.js', antigravity: 'agy.exe', codex: 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  trae: 'traex.exe', kimi: 'kimi.exe', deepseek: 'app/node_modules/@deepseek-ai/dsh/lib/bin.js',
}
const slotName = /^build-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
type Receipt = { slot: string; version: string; digest: string }
type Job = { id: Provider; owner: number; controller: AbortController }
const failure = (error: unknown) => (error as NodeJS.ErrnoException)?.code

function outsideProjects(path: string, roots: string[]) {
  for (const root of roots) {
    for (const subpath of [relative(root, path), relative(path, root)]) {
      if (!isAbsolute(subpath) && !/^\.\.([\\/]|$)/.test(subpath)) throw Error('助手安装位置不能与工程目录重叠。')
    }
  }
}

async function checked(path: string, directory = false) {
  const info = await lstat(path)
  if ((directory ? !info.isDirectory() : !info.isFile()) || relative(path, await realpath(path)) !== '')
    throw Error('助手目录或文件已被替换，请检查本机安装。')
  return info
}

async function unpack(archive: string, target: string, signal: AbortSignal, node = false) {
  const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  const options = { cwd: target, signal, windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }
  const { stdout } = await execute(tar, ['-tvf', archive], options)
  const entries = stdout.trim().split(/\r?\n/)
  if (entries.length > 15000 || entries.some(line => !/^[-d]/.test(line))) throw Error('安装包包含不支持的文件。')
  const listing = await execute(tar, ['-tf', archive], options)
  const paths = listing.stdout.trim().split(/\r?\n/)
  if (paths.length !== entries.length || paths.some(path => /[\\:\x00-\x1f]|^\/|(^|\/)\.{1,2}(\/|$)/.test(path)))
    throw Error('安装包路径无效。')
  await execute(tar, ['-xf', archive, ...(node ? ['--strip-components', '1'] : [])], options)
}

function cleanEnvironment() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(?:node_options|node_path|npm_config_.*|npm_token|node_auth_token|electron_run_as_node)$/i.test(key)) delete env[key]
  }
  return env
}

async function prepareDeepSeek(folder: string, archive: string, node: NonNullable<Release['node']>,
    signal: AbortSignal, progress: Progress, request: Transport) {
  const runtime = join(folder, 'runtime')
  const app = join(folder, 'app')
  const cache = join(folder, 'cache')
  await mkdir(runtime)
  await mkdir(app)
  const zip = join(folder, 'node.zip')
  await download(node, zip, signal, progress, request)
  progress('准备 Node.js')
  await unpack(zip, runtime, signal, true)
  await rm(zip)
  const npm = join(runtime, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const emptyConfig = join(folder, 'empty.npmrc')
  await writeFile(emptyConfig, '', { flag: 'wx' })
  await writeFile(join(app, 'package.json'), '{"private":true}', { flag: 'wx' })
  progress('安装 DeepSeek 依赖')
  const env = cleanEnvironment()
  try {
    await execute(join(runtime, 'node.exe'), [npm, 'install', archive, '--prefix', app, '--ignore-scripts',
      '--no-audit', '--no-fund', '--no-save', '--no-progress', '--engine-strict', '--fetch-retries=1',
      '--registry=https://registry.npmjs.org/', '--userconfig', emptyConfig, '--globalconfig', join(folder, 'global.npmrc'),
      '--cache', cache], { env, cwd: app, signal, windowsHide: true, timeout: 300000, maxBuffer: 512 * 1024 })
  } catch (error) {
    signal.throwIfAborted()
    throw Error('DeepSeek 依赖安装失败，请检查 npm 网络连接或重试。', { cause: error })
  }
  await rm(cache, { recursive: true, force: true, maxRetries: 3 })
  await rm(join(runtime, 'node_modules'), { recursive: true, force: true, maxRetries: 3 })
  await rm(emptyConfig)
}

async function entry(folder: string, id: Provider) {
  const path = join(folder, binaries[id])
  await checked(folder, true)
  await checked(path)
  if (id === 'cursor') {
    await checked(join(dirname(path), 'node.exe'))
    const manifest = join(dirname(path), 'package.json')
    if ((await checked(manifest)).size > 65536 || JSON.parse(await readFile(manifest, 'utf8')).name !== '@anysphere/agent-cli-runtime')
      throw Error('Cursor 安装包内容无效。')
  }
  if (id === 'trae') {
    for (const name of ['trae-installation.json', 'traex-code-mode-host.exe', 'bdms/metasecml.dll',
      'dependencies/rg.exe', 'traecli-resources/traecli-command-runner.exe',
      'traecli-resources/traecli-windows-sandbox-setup.exe', 'NOTICE']) await checked(join(folder, name))
  }
  if (id === 'deepseek') await checked(join(folder, 'runtime', 'node.exe'))
  return path
}

function command(id: Provider, folder: string, path: string, args: string[]) {
  if (id === 'cursor') return cursorCommand(path, args)
  if (id === 'deepseek') return { program: join(folder, 'runtime', 'node.exe'), args: [path, ...args] }
  return { program: path, args }
}

async function verify(id: Provider, folder: string, version: string, signal: AbortSignal) {
  const file = await entry(folder, id)
  const { program, args } = command(id, folder, file, ['--version'])
  const home = join(folder, 'probe')
  if (id === 'trae') await mkdir(join(home, 'cli'), { recursive: true })
  else await mkdir(home)
  const env = { ...cleanEnvironment(), HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
    CODEX_HOME: home, CURSOR_CONFIG_DIR: home, TRAE_HOME: home, TRAECLI_HOME: join(home, 'cli'), NO_OPEN_BROWSER: '1', NO_COLOR: '1' }
  try {
    const { stdout, stderr } = await execute(program, args, { env, cwd: home, signal, windowsHide: true,
      timeout: 30000, maxBuffer: 131072 })
    const versions = (stdout + '\n' + stderr).match(/\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?/g)
    if (!versions?.includes(version)) throw Error('版本不符')
  } catch (error) {
    signal.throwIfAborted()
    throw Error('CLI 版本验证失败，已保留原安装。', { cause: error })
  }
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}

async function receipt(path: string): Promise<Receipt | undefined> {
  try {
    if ((await checked(path)).size > 1024) throw Error()
    const record = JSON.parse(await readFile(path, 'utf8'))
    if (typeof record?.slot !== 'string' || typeof record.version !== 'string' || typeof record.digest !== 'string' ||
        !slotName.test(record.slot) || !/^[a-zA-Z0-9.-]{1,80}$/.test(record.version) ||
        !/^(?:[0-9a-f]{64}|[0-9a-f]{128})$/.test(record.digest)) throw Error()
    return record
  } catch (error) {
    if (failure(error) === 'ENOENT') return
    throw Error('本机 CLI 安装记录无效，请检查 Chert 数据目录。')
  }
}

async function discard(directory: string, slot: string) {
  if (!slotName.test(slot)) throw Error('无效的安装目录。')
  const folder = join(directory, slot)
  try {
    await checked(folder, true)
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    if (failure(error) !== 'ENOENT') console.warn('无法清理 CLI 目录', folder, failure(error))
  }
}

export class AgentPackages {
  private job?: Job
  readonly supported = process.platform === 'win32' && process.arch === 'x64'

  constructor(private readonly base: string, private readonly request: Transport = fetch) {}

  private directory(id: Provider, roots: string[]) {
    if (!isProvider(id)) throw Error('未知助手。')
    outsideProjects(this.base, roots)
    return join(this.base, id)
  }

  async installed(id: Provider, roots: string[]) {
    const directory = this.directory(id, roots)
    const current = await receipt(join(directory, 'current.json'))
    if (!current) return
    const folder = join(directory, current.slot)
    try {
      const path = await entry(folder, id)
      const launch = command(id, folder, path, [])
      return { path, version: current.version, launch }
    } catch { return { version: current.version, broken: true } }
  }

  async resolve(id: Provider, roots: string[]) {
    const item = await this.installed(id, roots)
    if (item?.broken) throw Error('Chert 管理的 CLI 不完整，请在助手设置中修复。')
    return item?.path
  }

  cancel(owner?: number) {
    if (this.job && (owner === undefined || owner === this.job.owner)) this.job.controller.abort()
  }

  changing(id: Provider) { return this.job?.id === id }

  async manage(id: Provider, roots: string[], owner: number, action: 'checkCli' | 'installCli' | 'removeCli',
    confirm: (version: string) => Promise<boolean>, progress: Progress) {
    if (!this.supported) throw Error('自动安装目前支持 Windows x64。')
    if (!['checkCli','installCli','removeCli'].includes(action)) throw Error('未知 CLI 操作。')
    if (this.job) throw Error('另一项 CLI 操作正在进行。')
    const directory = this.directory(id, roots)
    const marker = join(directory, 'current.json')
    const controller = new AbortController()
    const signal = controller.signal
    this.job = { id, owner, controller }
    try {
      const current = await receipt(marker)
      if (action === 'removeCli') {
        if (!current || !await confirm(current.version)) return { cancelled: true }
        signal.throwIfAborted()
        if ((await receipt(marker))?.slot !== current.slot) throw Error('安装记录已变化，请重新检测。')
        await rm(marker)
        await discard(directory, current.slot)
        return { removed: true }
      }
      progress('检查版本')
      const release = await latest(id, signal, this.request)
      const version = release.version
      const same = current?.version === version && current.digest === release.artifact.digest
      const upToDate = !!same && !(await this.installed(id, roots))?.broken
      if (action === 'checkCli' || upToDate) return { version, upToDate }
      if (action !== 'installCli' || !await confirm(version)) return { cancelled: true }
      signal.throwIfAborted()
      await mkdir(this.base, { recursive: true })
      await checked(this.base, true)
      await mkdir(directory, { recursive: true })
      await checked(directory, true)
      await this.install(id, release, directory, marker, current, signal, progress)
      return { version, installed: true }
    } catch (error) {
      if (signal.aborted) return { cancelled: true }
      if (error instanceof Error && error.name === 'TimeoutError') throw Error('访问官方发布源超时，请稍后重试。')
      if (failure(error) === 'ENOSPC') throw Error('磁盘空间不足，请清理后重试。')
      if (error instanceof Error && /^[\u4e00-\u9fff]|^CLI |^Cursor |^DeepSeek /.test(error.message)) throw error
      throw Error('无法完成 CLI 操作，请检查网络和本机目录后重试。')
    } finally { this.job = undefined }
  }

  private async install(id: Provider, release: Release, directory: string, marker: string, current: Receipt | undefined,
    signal: AbortSignal, progress: Progress) {
    const slot = 'build-' + randomUUID()
    const folder = join(directory, slot)
    const temporary = join(directory, slot + '.tmp')
    const archive = join(folder, id === 'antigravity' ? 'agy.exe' : id === 'deepseek' || id === 'codex' ? 'package.tgz' : 'package.zip')
    await mkdir(folder)
    try {
      await download(release.artifact, archive, signal, progress, this.request)
      if (id !== 'antigravity') progress('解包中')
      if (release.node) await prepareDeepSeek(folder, archive, release.node, signal, progress, this.request)
      else if (id !== 'antigravity') await unpack(archive, folder, signal)
      if (id !== 'antigravity') await rm(archive)
      if (id === 'trae') {
        // Keep CLI updates inside Chert's versioned installation instead of modifying the user's PATH.
        await writeFile(join(folder, 'trae-installation.json'), JSON.stringify({
          channel: 'public', release_channel: 'stable', auto_update: false,
        }), { flag: 'wx' })
      }
      progress('验证版本')
      await verify(id, folder, release.version, signal)
      await writeFile(temporary, JSON.stringify({ slot, version: release.version, digest: release.artifact.digest }), { flag: 'wx' })
      // Keep readers on the working executable until a single, small file can be replaced on Windows.
      for (const delay of [0, 80, 220, 600]) {
        if (delay) await wait(delay, undefined, { signal })
        if ((await receipt(marker))?.slot !== current?.slot) throw Error('安装记录已变化，请重新检测。')
        signal.throwIfAborted()
        try { await rename(temporary, marker); break }
        catch (error) {
          if (delay === 600 || !['EPERM','EACCES','EBUSY'].includes(failure(error) ?? '')) throw error
        }
      }
    } catch (error) {
      await discard(directory, slot)
      await rm(temporary, { force: true }).catch(reason => console.warn('无法清理 CLI 安装记录', failure(reason)))
      throw error
    }
    if (current) await discard(directory, current.slot)
  }
}
