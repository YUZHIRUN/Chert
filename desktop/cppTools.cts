import { app, dialog, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { findFormatter, supportsIndentationOverrides } from './formatting.cjs'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const names = ['clangd', 'clang-format'] as const
type Tool = typeof names[number]
const settingsPath = () => join(app.getPath('userData'), 'cpp-tools.json')
const selected: Partial<Record<Tool, string>> = {}
let formatter: Promise<string> | undefined
let choosing = false

export async function loadCppTools() {
  try {
    const saved = JSON.parse(await readFile(settingsPath(), 'utf8'))
    for (const name of names) {
      const path = saved?.[name]
      if (typeof path === 'string' && isAbsolute(path) && validName(name, path)) selected[name] = path
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('读取 C/C++ 工具链设置失败', error)
  }
}

function validName(name: Tool, path: string) {
  const file = basename(path)
  const suffix = windows ? '\\.exe' : ''
  return new RegExp('^' + name + '(-[0-9.]+)?' + suffix + '$', windows ? 'i' : '').test(file)
}

function resolveTool(command: string) {
  if (isAbsolute(command)) return command
  const name = windows && !command.toLowerCase().endsWith('.exe') ? command + '.exe' : command
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    const folder = directory.replace(/^"|"$/g, '')
    if (!isAbsolute(folder)) continue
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

async function version(name: Tool, path: string) {
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile())
    throw Error('找不到 ' + name + '，请安装 LLVM 或选择本机已有的程序。')
  const { stdout } = await run(path, ['--version'], { windowsHide: true, timeout: 4000, maxBuffer: 65536 })
    .catch(() => { throw Error('无法运行 ' + name + '，请检查程序和执行权限。') })
  const match = stdout.match(new RegExp('\\b' + name + ' version ([0-9][\\w.\\-]*)', 'i'))
  if (!match) throw Error('无法确认 ' + name + ' 的版本，请重新选择。')
  if (name === 'clang-format' && !await supportsIndentationOverrides(path))
    throw Error('此版本不支持工程缩进设置，请选择更新的 clang-format。')
  return match[1]
}

export async function describeTools() {
  return Promise.all(names.map(async name => {
    const path = name === 'clangd' ? clangdPath() : await formatterPath()
    const info = { name, path, manual: !!selected[name] }
    try {
      return { ...info, version: await version(name, path) }
    } catch (error) {
      return { ...info, error: (error as Error).message }
    }
  }))
}

export async function chooseTool(win: BrowserWindow, name: Tool, automatic: boolean) {
  if (!names.includes(name) || typeof automatic !== 'boolean') throw Error('未知工具。')
  if (choosing) throw Error('请先完成其他窗口中的工具选择。')
  choosing = true
  try {
    let path: string | undefined
    if (!automatic) {
      const result = await dialog.showOpenDialog(win, {
        title: '选择 ' + name, properties: ['openFile'],
        filters: windows ? [{ name, extensions: ['exe'] }] : undefined,
      })
      if (result.canceled) return false
      path = result.filePaths[0]
      if (!path || !isAbsolute(path) || !validName(name, path)) throw Error('请选择 ' + name + ' 可执行文件。')
      await version(name, path)
    }
    const file = settingsPath()
    await writeFile(file + '.tmp', JSON.stringify({ ...selected, [name]: path }))
    await rename(file + '.tmp', file)
    selected[name] = path
    if (name === 'clangd') detectedClangd = undefined
    else formatter = undefined
    return true
  } finally {
    choosing = false
  }
}
