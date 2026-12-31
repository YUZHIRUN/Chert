import { app, dialog, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { findFormatter, supportsIndentationOverrides } from './formatting.cjs'
import { packageManifest } from './languagePacks.cjs'
import { toolchains, type Tool, type Toolchain } from './languages.js'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const settingsPath = () => join(app.getPath('userData'), 'language-tools.json')
const selected: Partial<Record<Tool, string>> = {}
const toolSettings = packageManifest<typeof selected>(settingsPath)
let formatter: Promise<string> | undefined
let choosing = false

type Program = { label: string; file: RegExp; version: RegExp }
const programs: Record<Exclude<Tool, 'typescript'>, Program> = {
  clangd: { label: '语言服务', file: /^clangd(?:-[0-9.]+)?$/, version: /\bclangd version ([\w.-]+)/i },
  'clang-format': { label: '代码格式化', file: /^clang-format(?:-[0-9.]+)?$/, version: /\bclang-format version ([\w.-]+)/i },
  node: { label: 'Node.js 运行时', file: /^node(?:js)?$/, version: /^v(\d+\.[\w.-]+)/ },
  python: { label: 'Python 解释器', file: /^python(?:3(?:\.\d+)?)?$/, version: /^Python (3\.[\w.-]+)/ },
  cargo: { label: '构建工具', file: /^cargo$/, version: /^cargo ([\w.-]+)/ },
  'rust-analyzer': { label: '语言服务', file: /^rust-analyzer$/, version: /^rust-analyzer ([\w.-]+)/ },
  rustfmt: { label: '代码格式化', file: /^rustfmt$/, version: /^rustfmt ([\w.-]+)/ },
}

function validName(name: Tool, path: string) {
  const file = windows ? basename(path).toLowerCase() : basename(path)
  if (name === 'typescript') return file === 'tsserver.js'
  if (windows && !file.endsWith('.exe')) return false
  return programs[name].file.test(windows ? file.slice(0, -4) : file)
}

export async function loadLanguageTools() {
  try {
    const saved = await toolSettings.load(() => readFile(join(app.getPath('userData'), 'cpp-tools.json'), 'utf8')
      .catch(error => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      }))
    for (const group of Object.values(toolchains)) {
      for (const name of group.tools) {
        const path = saved?.[name]
        if (typeof path === 'string' && isAbsolute(path) && validName(name, path)) selected[name] = path
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('读取语言工具设置失败', error)
  }
}

export function manualSdk() {
  return selected.typescript
}

export function selectedRustTool(name: 'rust-analyzer' | 'cargo' | 'rustfmt') {
  return selected[name]
}

export async function localAnalyzer() {
  const tool = await inspect('rust-analyzer')
  if (tool.version) return { path: tool.path, version: tool.version }
  if (selected['rust-analyzer']) throw Error(tool.error)
}

export async function runtime(name: 'node' | 'python') {
  const tool = await inspect(name)
  if (tool.error) {
    if (name === 'node' && !selected.node) return process.execPath
    throw Error(tool.error)
  }
  return tool.path
}

function pathDirectories() {
  return (process.env.PATH ?? '').split(delimiter).map(folder => folder.replace(/^"|"$/g, '')).filter(isAbsolute)
}

function resolveTool(command: string) {
  if (isAbsolute(command)) return command
  const name = windows && !command.toLowerCase().endsWith('.exe') ? command + '.exe' : command
  for (const folder of pathDirectories()) {
    const file = join(folder, name)
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file
  }
  return command
}

function cppOverride(name: 'clangd' | 'clang-format') {
  const override = name === 'clangd' ? process.env.CHERT_CLANGD : process.env.CHERT_CLANG_FORMAT
  return selected[name] ?? (override ? resolveTool(override) : undefined)
}

async function automaticPath(name: 'clangd' | 'clang-format') {
  const result = await inspect(name)
  if (result.error) throw Error(result.error)
  return result.path
}

let detectedClangd: Promise<string> | undefined
export function clangdPath() {
  return cppOverride('clangd') ?? (detectedClangd ??= automaticPath('clangd'))
}
export function formatterPath() {
  return cppOverride('clang-format') ?? (formatter ??= automaticPath('clang-format'))
}

async function isFile(path: string) {
  return isAbsolute(path) && await stat(path).then(info => info.isFile(), () => false)
}

type Probe = { path: string; source?: string; version?: string; error?: string }

async function* registeredPython() {
  const windowsRoot = process.env.SystemRoot || 'C:\\Windows'
  const launchers = [join(windowsRoot, 'py.exe')]
  if (process.env.LOCALAPPDATA) launchers.push(join(process.env.LOCALAPPDATA, 'Programs/Python/Launcher/py.exe'))
  const options = { cwd: windowsRoot, windowsHide: true, timeout: 2500, maxBuffer: 128 * 1024 }
  for (const launcher of launchers) {
    if (!await isFile(launcher)) continue
    const list = await run(launcher, ['-0p'], options).catch(() => null)
    if (!list) continue
    const entries = (list.stdout + '\n' + list.stderr).split(/\r?\n/)
    // Keep the launcher's default, then prefer native installations over 32-bit fallbacks.
    const priority = (line: string) => line.includes('*') ? 0 : process.arch !== 'ia32' && /-32\s/.test(line) ? 2 : 1
    for (const line of entries.sort((a, b) => priority(a) - priority(b))) {
      const path = line.match(/([A-Za-z]:[\\/].*?python(?:3(?:\.\d+)?)?\.exe)\s*\*?\s*$/i)?.[1]
      if (path) yield { path, source: 'Python 启动器' }
    }
  }
  // Some installations register an interpreter without installing py.exe.
  for (const hive of ['HKCU', 'HKLM']) {
    const registry = await run(join(windowsRoot, 'System32/reg.exe'),
      ['query', hive + '\\Software\\Python', '/s', '/v', 'ExecutablePath'], options).catch(() => null)
    for (const line of registry?.stdout.split(/\r?\n/) ?? []) {
      const path = line.match(/^\s*ExecutablePath\s+REG_SZ\s+([A-Za-z]:[\\/].*\.exe)\s*$/i)?.[1]
      if (path && validName('python', path)) yield { path, source: 'Windows 注册表' }
    }
  }
}

async function* candidates(name: Tool) {
  if (name === 'clangd') {
    const executable = windows ? 'clangd.exe' : 'clangd'
    if (windows && app?.isPackaged) {
      yield { path: join(process.resourcesPath, 'clangd', 'code.exe'), source: 'Chert' }
    } else if (process.resourcesPath) {
      yield { path: join(process.resourcesPath, 'tools', executable), source: 'Chert' }
    }
    yield { path: join(__dirname, '../target/tools/clangd/bin', executable), source: 'Chert' }
    if (windows && process.env.ProgramFiles)
      yield { path: join(process.env.ProgramFiles, 'LLVM/bin', executable), source: 'LLVM' }
  }
  if (name === 'clang-format') {
    const path = await findFormatter()
    if (isAbsolute(path)) yield { path, source: '' }
  }
  const directories = new Map(pathDirectories().map(path => [path, 'PATH']))
  if (name === 'typescript' && windows && process.env.APPDATA)
    directories.set(join(process.env.APPDATA, 'npm'), 'npm')
  if (name === 'cargo' || name === 'rust-analyzer' || name === 'rustfmt')
    directories.set(join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin'), 'Cargo')
  const commands = name === 'python' ? (windows ? ['python', 'python3'] : ['python3', 'python'])
    : name === 'node' && !windows ? ['node', 'nodejs'] : [name]
  for (const [directory, source] of directories) {
    if (name === 'typescript') {
      const base = windows ? directory : join(directory, '../lib')
      yield { path: join(base, 'node_modules/typescript/lib/tsserver.js'), source }
    } else {
      for (const command of commands)
        yield { path: join(directory, command + (windows ? '.exe' : '')), source }
    }
  }
  if (windows && name === 'python') {
    yield* registeredPython()
    if (process.env.LOCALAPPDATA) {
      const base = join(process.env.LOCALAPPDATA, 'Programs/Python')
      const folders = await readdir(base, { withFileTypes: true }).catch(() => [])
      const installs = folders.filter(item => item.isDirectory() && /^Python3\d+(?:-32)?$/i.test(item.name))
      for (const item of installs.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true })))
        yield { path: join(base, item.name, 'python.exe'), source: '用户安装目录' }
    }
  }
}

async function inspect(name: Tool): Promise<Probe> {
  const fixed = name === 'clangd' || name === 'clang-format' ? cppOverride(name) : selected[name]
  if (fixed) {
    try { return { path: fixed, version: await version(name, fixed) } }
    catch (error) { return { path: fixed, error: (error as Error).message } }
  }
  const checked = new Set<string>()
  let firstError: Probe | undefined
  for await (const candidate of candidates(name)) {
    const path = candidate.path
    if (windows && name === 'python' && /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(path)) continue
    const key = windows ? path.toLowerCase() : path
    if (checked.has(key)) continue
    checked.add(key)
    if (!await isFile(path)) continue
    try {
      return { ...candidate, version: await version(name, path, true) }
    } catch (error) {
      firstError ??= { ...candidate, error: (error as Error).message }
    }
  }
  const error = name === 'typescript' ? '未检测到全局 TypeScript，可选择已安装的 typescript/lib/tsserver.js。'
    : name === 'python' ? '找不到可用的 Python 3 解释器，请选择解释器或安装 Python 3。'
    : '找不到 ' + name + '，请安装或选择本机已有的程序。'
  return firstError ?? { path: '', error }
}

export async function typescriptPath() {
  const tool = await inspect('typescript')
  return tool.version ? tool.path : ''
}

async function version(name: Tool, path: string, exists = false) {
  if (!exists && !await isFile(path)) {
    if (name === 'typescript') throw Error('所选的 tsserver.js 已不可用，请重新选择。')
    if (name === 'python') throw Error('所选 Python 3 解释器已不可用，请重新选择或恢复自动检测。')
    throw Error('找不到 ' + name + '，请安装或选择本机已有的程序。')
  }
  if (name === 'typescript') {
    const manifest = await readFile(join(dirname(path), '../package.json'), 'utf8')
      .then(text => JSON.parse(text)).catch(() => null)
    if (manifest?.name !== 'typescript' || typeof manifest.version !== 'string' || !/^\d+\.\d+\.[\w.-]+$/.test(manifest.version))
      throw Error('无法确认 TypeScript 版本，请选择完整安装目录中的 tsserver.js。')
    if (!['5.8.3', '5.9.3'].includes(manifest.version))
      throw Error('当前语言服务支持 TypeScript 5.8.3 或 5.9.3，可切换至自动检测。')
    return manifest.version as string
  }
  const args = name === 'python' ? ['-I', '-S', '--version'] : ['--version']
  const { stdout, stderr } = await run(path, args, {
    cwd: dirname(path), windowsHide: true, timeout: 4000, maxBuffer: 65536,
    env: { ...process.env, NODE_OPTIONS: '', RUSTUP_AUTO_INSTALL: '0' },
  }).catch(error => {
    if (name === 'rust-analyzer' && /unknown binary|not installed|not a component/i.test(error.stderr ?? ''))
      throw Error('当前工具链未安装 rust-analyzer。')
    throw Error('无法运行 ' + name + '，请检查安装和执行权限。')
  })
  const match = (stdout.trim() || stderr.trim()).match(programs[name].version)
  if (name === 'node' && match && parseInt(match[1], 10) < 18)
    throw Error('语言服务需要 Node.js 18 或更新版本，请切换运行时或恢复自动检测。')
  if (!match) throw Error('无法确认 ' + name + ' 的版本，请重新选择。')
  if (name === 'clang-format' && !await supportsIndentationOverrides(path))
    throw Error('此版本不支持工程缩进设置，请选择更新的 clang-format。')
  return match[1]
}

function groupTools(group: Toolchain): readonly Tool[] {
  if (typeof group !== 'string' || !Object.hasOwn(toolchains, group)) throw Error('未知语言工具组。')
  return toolchains[group].tools
}

const pending = new Map<Toolchain, ReturnType<typeof inspectTools>>()
export function describeTools(group: Toolchain) {
  const active = pending.get(group)
  if (active) return active
  const request = inspectTools(group).finally(() => {
    if (pending.get(group) === request) pending.delete(group)
  })
  pending.set(group, request)
  return request
}

async function inspectTools(group: Toolchain) {
  return Promise.all(groupTools(group).map(async name => {
    const label = name === 'typescript' ? 'TypeScript 服务入口' : programs[name].label
    return { name, label, manual: !!selected[name], ...await inspect(name) }
  }))
}

export async function chooseTool(win: BrowserWindow, group: Toolchain, name: Tool, automatic: boolean) {
  if (!groupTools(group).includes(name) || typeof automatic !== 'boolean') throw Error('未知工具。')
  if (choosing) throw Error('请先完成其他窗口中的工具选择。')
  choosing = true
  try {
    let path: string | undefined
    if (!automatic) {
      const extensions = name === 'typescript' ? ['js'] : windows ? ['exe'] : undefined
      const result = await dialog.showOpenDialog(win, {
        title: '选择 ' + (name === 'typescript' ? 'tsserver.js' : name), properties: ['openFile'],
        filters: extensions ? [{ name, extensions }] : undefined,
      })
      if (result.canceled) return false
      path = result.filePaths[0]
      if (!path || !isAbsolute(path) || !validName(name, path))
        throw Error(name === 'typescript' ? '请选择 tsserver.js 文件。' : '请选择 ' + name + ' 可执行文件。')
      await version(name, path)
    }
    await toolSettings.save({ ...toolSettings.copy(), ...selected, [name]: path })
    selected[name] = path
    pending.delete(group)
    if (name === 'clangd') detectedClangd = undefined
    if (name === 'clang-format') formatter = undefined
    return true
  } finally {
    choosing = false
  }
}
