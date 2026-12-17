import { app, dialog, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { findFormatter, supportsIndentationOverrides } from './formatting.cjs'
import { toolchains, type Tool, type Toolchain } from './languages.js'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const settingsPath = () => join(app.getPath('userData'), 'language-tools.json')
const selected: Partial<Record<Tool, string>> = {}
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
    const content = await readFile(settingsPath(), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return readFile(join(app.getPath('userData'), 'cpp-tools.json'), 'utf8')
    })
    const saved = JSON.parse(content)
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

function automaticClangd() {
  if (process.env.CHERT_CLANGD) return resolveTool(process.env.CHERT_CLANGD)
  const name = windows ? 'clangd.exe' : 'clangd'
  const candidates = [join(process.resourcesPath, 'tools', name), join(__dirname, '../target/tools/clangd/bin', name)]
  if (windows && process.env.ProgramFiles) candidates.push(join(process.env.ProgramFiles, 'LLVM/bin', name))
  return candidates.find(file => statSync(file, { throwIfNoEntry: false })?.isFile()) ?? resolveTool(name)
}

let detectedClangd: string | undefined
export function clangdPath() {
  return selected.clangd ?? (detectedClangd ??= automaticClangd())
}
export function formatterPath() {
  return selected['clang-format'] ?? (formatter ??= findFormatter().then(resolveTool))
}

async function isFile(path: string) {
  return isAbsolute(path) && await stat(path).then(info => info.isFile(), () => false)
}

export async function toolPath(name: Tool): Promise<string> {
  if (name === 'clangd') return clangdPath()
  if (name === 'clang-format') return formatterPath()
  if (selected[name]) return selected[name]
  const directories = new Set(pathDirectories())
  if (name === 'typescript') {
    if (windows && process.env.APPDATA) directories.add(join(process.env.APPDATA, 'npm'))
    for (const directory of directories) {
      const base = windows ? directory : join(directory, '../lib')
      const file = join(base, 'node_modules/typescript/lib/tsserver.js')
      if (await isFile(file)) return file
    }
    return ''
  }
  if (name === 'cargo' || name === 'rust-analyzer' || name === 'rustfmt')
    directories.add(join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin'))
  const candidates = name === 'python' ? (windows ? ['python', 'python3'] : ['python3', 'python']) : [name]
  for (const directory of directories) {
    if (windows && name === 'python' && /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(directory)) continue
    for (const candidate of candidates) {
      const path = join(directory, candidate + (windows ? '.exe' : ''))
      if (await isFile(path)) return path
    }
  }
  return ''
}

async function version(name: Tool, path: string) {
  if (name === 'typescript') {
    if (!await isFile(path)) throw Error(path
      ? '所选的 tsserver.js 已不可用，请重新选择。'
      : '未检测到全局 TypeScript，可选择已安装的 typescript/lib/tsserver.js。')
    const manifest = await readFile(join(dirname(path), '../package.json'), 'utf8')
      .then(text => JSON.parse(text)).catch(() => null)
    if (manifest?.name !== 'typescript' || typeof manifest.version !== 'string' || !/^\d+\.\d+\.[\w.-]+$/.test(manifest.version))
      throw Error('无法确认 TypeScript 版本，请选择完整安装目录中的 tsserver.js。')
    return manifest.version as string
  }
  if (!await isFile(path)) throw Error('找不到 ' + name + '，请安装或选择本机已有的程序。')
  const args = name === 'python' ? ['-I', '-S', '--version'] : ['--version']
  const { stdout, stderr } = await run(path, args, {
    cwd: dirname(path), windowsHide: true, timeout: 4000, maxBuffer: 65536,
    env: { ...process.env, NODE_OPTIONS: '', RUSTUP_AUTO_INSTALL: '0' },
  }).catch(error => {
    if (name === 'rust-analyzer' && /unknown binary|not installed|not a component/i.test(error.stderr ?? ''))
      throw Error('当前 Rust 工具链缺少 rust-analyzer 组件，可安装该组件或选择独立程序。')
    throw Error('无法运行 ' + name + '，请检查安装和执行权限。')
  })
  const match = (stdout.trim() || stderr.trim()).match(programs[name].version)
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
    const info = { name, label, path: '', manual: !!selected[name] }
    try {
      info.path = await toolPath(name)
      return { ...info, version: await version(name, info.path) }
    } catch (error) {
      return { ...info, error: (error as Error).message }
    }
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
    const file = settingsPath()
    await writeFile(file + '.tmp', JSON.stringify({ ...selected, [name]: path }))
    await rename(file + '.tmp', file)
    selected[name] = path
    pending.delete(group)
    if (name === 'clangd') detectedClangd = undefined
    if (name === 'clang-format') formatter = undefined
    return true
  } finally {
    choosing = false
  }
}
