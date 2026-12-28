import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { DOMParser, type Element } from '@xmldom/xmldom'
import { within } from './workspace.cjs'

const run = promisify(execFile)
const databaseName = 'compile_commands.json'
const sourcePattern = /\.(c|cc|cpp|cxx)$/i
const windows = process.platform === 'win32'
const processOptions = { windowsHide: true, timeout: 15_000 }
const pathKey = (path: string) => windows ? path.toLowerCase() : path
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const file = (path: string) => stat(path).then(info => info.isFile(), () => false)

export type IarTarget = {
  id: string
  project: string
  name: string
  browse: string | null
  output: string
  toolchain: string
  device: string
  digest: string
}

type Entry = { file: string; directory: string; arguments: string[] }
type Generated = {
  database: string
  source: string
  count: number
  skipped: number
  revision: string
  origin: 'iarbuild' | 'browse'
}
const pending = new Map<string, Promise<Generated>>()

export function isIarProject(path: string) {
  return /\.(ewp|eww)$/i.test(path)
}

function children(node: Element, tag: string) {
  return Array.from(node.childNodes).filter((child): child is Element =>
    child.nodeType === 1 && child.nodeName === tag,
  )
}
const text = (node: Element, tag: string) => children(node, tag)[0]?.textContent?.trim() || ''

async function readProject(path: string, tag: string) {
  const contents = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '')
  if (/<!DOCTYPE/i.test(contents)) throw Error('IAR 工程不能包含外部 XML 声明。')
  const document = new DOMParser({ onError(level, message) {
    if (level !== 'warning') throw Error(message)
  } }).parseFromString(contents, 'application/xml').documentElement
  if (document?.tagName !== tag) throw Error('无法读取 IAR 工程配置。' + basename(path))
  return { document, digest: createHash('sha256').update(contents).digest('hex') }
}

function iarPath(value: string, directory: string, variable: 'PROJ_DIR' | 'WS_DIR') {
  const expanded = value.replaceAll('$' + variable + '$', directory)
  if (/\$[^$]+\$/.test(expanded)) throw Error('IAR 路径含有未解析的变量：' + value)
  return resolve(directory, expanded.replaceAll('\\', '/'))
}

export async function iarTargets(root: string, entry?: string): Promise<IarTarget[]> {
  let projects: string[]
  if (entry && extname(entry).toLowerCase() === '.ewp') {
    projects = [entry]
  } else {
    const entries = entry ? [entry] : (await readdir(root, { withFileTypes: true }))
      .filter(item => item.isFile() && isIarProject(item.name))
      .map(item => join(root, item.name))
    const workspaces = entries.filter(path => extname(path).toLowerCase() === '.eww')
    projects = entries.filter(path => extname(path).toLowerCase() === '.ewp')
    for (const workspace of workspaces) {
      const { document } = await readProject(workspace, 'workspace')
      for (const project of children(document, 'project')) {
        const path = text(project, 'path')
        if (path) projects.push(iarPath(path, dirname(workspace), 'WS_DIR'))
      }
    }
  }
  const resolved = new Map<string, string>()
  for (const project of projects) {
    let path
    try {
      path = await realpath(project)
    } catch (error) {
      if (!missing(error)) throw error
      continue
    }
    if (extname(path).toLowerCase() === '.ewp' && within(root, path)) resolved.set(pathKey(path), path)
  }
  if (entry && !resolved.size)
    throw Error('在此 IAR 工作区目录下找不到可用的 .ewp。可以直接打开对应的 .ewp 工程文件。')
  const targets: IarTarget[] = []
  for (const path of resolved.values()) {
    const { document, digest } = await readProject(path, 'project')
    for (const item of children(document, 'configuration')) {
      const name = text(item, 'name')
      if (!name || name === '*') continue
      const settings = children(item, 'settings').flatMap(setting =>
        children(setting, 'data').flatMap(data => children(data, 'option')),
      )
      const option = (key: string) => text(settings.find(item => text(item, 'name') === key) ?? item, 'state')
      const browse = option('BrowseInfoPath')
      const project = relative(root, path)
      const toolchain = children(item, 'toolchain')[0]
      targets.push({
        id: JSON.stringify([project, name]), project, name,
        browse: browse ? iarPath(browse, dirname(path), 'PROJ_DIR') : null,
        toolchain: toolchain ? text(toolchain, 'name') : '',
        output: option('ExePath'),
        device: option('OGChipSelectEditMenu').split(/\s+/)[0],
        digest,
      })
    }
  }
  return targets
}

async function browseRecords(directory: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (missing(error)) return []
    throw error
  }
  const found = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await browseRecords(path))
    else if (entry.isFile() && /\.xcl$/i.test(entry.name)) found.push(path)
  }
  return found.sort()
}

let exporters: Promise<string[]> | undefined
export async function iarCandidates() {
  const executable = windows ? 'iarbuild.exe' : 'iarbuild'
  const candidates = (process.env.PATH || '').split(delimiter).filter(isAbsolute)
    .map(folder => join(folder, executable))
  if (windows) {
    for (const programFiles of new Set([process.env.ProgramFiles, process.env['ProgramFiles(x86)']])) {
      if (!programFiles) continue
      const folder = join(programFiles, 'IAR Systems')
      let products
      try { products = await readdir(folder, { withFileTypes: true }) }
      catch (error) { if (missing(error)) continue; throw error }
      for (const product of products) {
        if (product.isDirectory()) candidates.push(join(folder, product.name, 'common', 'bin', executable))
      }
    }
  }
  return new Set(candidates)
}

async function findExporters() {
  const capable = []
  for (const path of await iarCandidates()) {
    if (!await file(path)) continue
    const help = await run(path, [], { ...processOptions, timeout: 3000 })
      .catch((error: { stdout?: string; stderr?: string }) => ({ stdout: error.stdout, stderr: error.stderr }))
    if (/-compdb\b/i.test((help.stdout || '') + (help.stderr || ''))) capable.push(path)
  }
  return capable
}

// IAR exports both the argument-array form and, in some tool versions, a quoted command.
function commandArguments(command: string) {
  const args: string[] = []
  let word = ''
  let quote = ''
  let started = false
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]
    if (character === '\\' && quote !== "'") {
      let end = index
      while (command[end] === '\\') end += 1
      const count = end - index
      if (windows && command[end] !== '"') {
        word += '\\'.repeat(count)
        index = end - 1
      } else {
        word += '\\'.repeat(Math.floor(count / 2))
        index = end - 1
        if (count % 2 && end < command.length) word += command[++index]
      }
      started = true
    } else if (character === quote || (!quote && (character === '"' || (!windows && character === "'")))) {
      quote = quote ? '' : character
      started = true
    } else if (!quote && /\s/.test(character)) {
      if (started) args.push(word)
      word = ''
      started = false
    } else {
      word += character
      started = true
    }
  }
  if (quote) throw Error('IAR 导出的编译命令包含未闭合的引号。')
  if (started) args.push(word)
  return args
}

function clangEntry(source: string, directory: string, input: string[], target: IarTarget): Entry {
  const argumentsList = ['clang']
  const inputs = new Map([
    ['-I', '-I'], ['-D', '-D'], ['-U', '-U'], ['-isystem', '-isystem'],
    ['-include', '-include'], ['-imacros', '-imacros'], ['--preinclude', '-include'],
    ['--include_path', '-I'], ['--define', '-D'],
  ])
  let architecture = ''
  let cpu = ''
  let explicitTarget = false
  for (let index = 0; index < input.length; index += 1) {
    const flag = input[index]
    const paired = inputs.get(flag)
    if (paired && input[index + 1] !== undefined) {
      argumentsList.push(paired, input[++index])
    } else if (flag === '--cpu' || flag.startsWith('--cpu=')) {
      cpu = flag === '--cpu' ? input[++index] || '' : flag.slice(6)
    } else if (flag === '-target' || flag === '--target') {
      if (input[index + 1]) {
        argumentsList.push('--target=' + input[++index])
        explicitTarget = true
      }
    } else if (flag.startsWith('--target=')) {
      argumentsList.push(flag)
      explicitTarget = true
    } else if (/^-D__CORE__=/.test(flag)) {
      if (flag.includes('__ARM7EM__')) architecture = 'armv7e-m'
      else if (flag.includes('__ARM7M__')) architecture = 'armv7-m'
      else if (flag.includes('__ARM6M__')) architecture = 'armv6-m'
      argumentsList.push(flag)
    } else if (/^-(?:[IDU].+|std=.+|mcpu=.+|march=.+|mthumb|marm|mfloat-abi=.+|mfpu=.+|f(?:unsigned|signed)-char|fshort-(?:enums|wchar))$/.test(flag)) {
      argumentsList.push(flag)
    } else if (flag === '--dlib_config' && input[index + 1]) {
      argumentsList.push('-include', input[++index])
    } else if (flag === '--endian' && input[index + 1]) {
      if (input[++index].toLowerCase() === 'big') argumentsList.push('-mbig-endian')
    } else if (flag === '--c++') {
      argumentsList.push('-xc++')
    } else if (flag === '--c89' || flag === '--c99') {
      argumentsList.push('-std=' + flag.slice(2))
    } else if (flag.includes('=')) {
      const separator = flag.indexOf('=')
      const mapped = inputs.get(flag.slice(0, separator))
      if (mapped) argumentsList.push(mapped, flag.slice(separator + 1))
    }
  }
  if (!explicitTarget && /^arm$/i.test(target.toolchain)) argumentsList.push('--target=arm-none-eabi')
  if (!argumentsList.some(flag => /^-m(cpu|arch)=/.test(flag))) {
    const cortex = /^(cortex-[amr]\d+[+]?)(?:[._].*)?$/i.exec(cpu)?.[1].toLowerCase()
    if (cortex) argumentsList.push('-mcpu=' + cortex.replace('+', 'plus'))
    else if (/^S32K3\d\d$/i.test(target.device)) argumentsList.push('-mcpu=cortex-m7')
    else if (architecture) argumentsList.push('-march=' + architecture)
  }
  if (/^arm$/i.test(target.toolchain)) {
    argumentsList.push('-D__intrinsic=', '-D__nounwind=__attribute__((nothrow))')
  }
  return { directory, file: source, arguments: [...argumentsList, '-c', source] }
}

async function readCommands(database: string, target: IarTarget) {
  const records: unknown = JSON.parse((await readFile(database, 'utf8')).replace(/^\uFEFF/, ''))
  if (!Array.isArray(records)) throw Error('IAR 导出的编译数据库格式无效。')
  return records.flatMap(record => {
    if (!record || typeof record.file !== 'string' || typeof record.directory !== 'string' ||
      !sourcePattern.test(record.file)) return []
    const directory = resolve(record.directory)
    const args = Array.isArray(record.arguments) && record.arguments.every((item: unknown) => typeof item === 'string')
      ? record.arguments : typeof record.command === 'string' ? commandArguments(record.command) : []
    return args.length ? [clangEntry(resolve(directory, record.file), directory, args.slice(1), target)] : []
  })
}

async function readBrowse(records: string[], directory: string, target: IarTarget) {
  const entries = []
  for (const record of records) {
    const [source, ...args] = (await readFile(record, 'utf8')).split(/\r?\n/)
    const path = source.replace(/^\uFEFF/, '').replace(/^"|"$/g, '')
    if (!sourcePattern.test(path)) continue
    entries.push(clangEntry(resolve(directory, path), directory, args, target))
  }
  return entries
}

const directoryName = (name: string) =>
  /^[\p{L}\p{N}_-]+$/u.test(name) && !/^(?:aux|con|nul|prn|com[0-9]|lpt[0-9])$/i.test(name)
    ? name : createHash('sha256').update(name).digest('hex').slice(0, 16)

async function makeDirectory(parent: string, name: string) {
  const path = join(parent, name)
  await mkdir(path).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('无法写入 Chert 编译目录：' + path)
  return path
}

async function generate(root: string, target: IarTarget, severalProjects: boolean): Promise<Generated> {
  const project = resolve(root, target.project)
  const directory = dirname(project)
  const records = target.browse ? await browseRecords(target.browse) : []
  const available = await (exporters ??= findExporters())
  if (!records.length && !available.length)
    throw Error('此配置没有可用的 IAR BrowseInfo 构建记录，当前环境也未找到支持导出的 IAR 工具。请先在 IAR 中构建此配置。')

  let destination = await makeDirectory(await makeDirectory(directory, '.chert'), 'compile')
  const siblingProjects = (await readdir(directory, { withFileTypes: true }))
    .filter(item => item.isFile() && extname(item.name).toLowerCase() === '.ewp')
  if (severalProjects || siblingProjects.length > 1)
    destination = await makeDirectory(destination, directoryName(basename(project, extname(project))))
  destination = await makeDirectory(destination, directoryName(target.name))
  const database = join(destination, databaseName)
  const cachePath = join(destination, 'chert-iar.json')
  const fingerprint = createHash('sha256').update(JSON.stringify([
    1, target.digest, target.id, available,
    await Promise.all(available.map(async path => [path, (await stat(path)).mtimeMs])),
    await Promise.all(records.map(async path => {
      const info = await stat(path)
      return [path, info.size, info.mtimeMs]
    })),
  ])).digest('hex')
  try {
    const cache = JSON.parse(await readFile(cachePath, 'utf8'))
    if (cache.fingerprint === fingerprint && cache.result?.revision === fingerprint && cache.result.database === database &&
      typeof cache.result.source === 'string' && within(root, cache.result.source) &&
      Number.isInteger(cache.result.count) && cache.result.count > 0 &&
      await file(database) && await file(cache.result.source)) return cache.result
  } catch (error) {
    if (!(error instanceof SyntaxError) && !missing(error)) throw error
  }

  const temporary = await mkdtemp(join(destination, 'generate-'))
  try {
    let entries: Entry[] = []
    let exportError
    for (const exporter of available) {
      try {
        const output = join(temporary, 'iar-commands.json')
        await run(exporter, [project, '-compdb', target.name, '-output', output], { ...processOptions, cwd: directory })
        entries = await readCommands(output, target)
        if (entries.length) break
      } catch (error) { exportError = error }
    }
    const origin = entries.length ? 'iarbuild' : 'browse'
    if (!entries.length && records.length) entries = await readBrowse(records, directory, target)
    const valid = new Map<string, Entry>()
    for (const entry of entries) {
      if (await file(entry.file)) valid.set(pathKey(entry.file), entry)
    }
    const source = [...valid.values()].find(entry => within(root, entry.file))?.file
    if (!source) {
      const detail = exportError instanceof Error ? '\n' + exportError.message : ''
      throw Error('此 IAR 配置没有指向当前工程的有效 C/C++ 源文件。请在 IAR 中重新生成此配置的构建记录。' + detail)
    }
    const result = { database, source, count: valid.size, skipped: entries.length - valid.size, origin, revision: fingerprint } as const
    const staged = join(temporary, databaseName)
    await writeFile(staged, JSON.stringify([...valid.values()]))
    await rename(staged, database)
    const manifest = join(temporary, 'manifest.json')
    await writeFile(manifest, JSON.stringify({ fingerprint, result }))
    await rename(manifest, cachePath)
    return result
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

export function generateIarDatabase(root: string, target: IarTarget, severalProjects: boolean) {
  const key = pathKey(resolve(root, target.project)) + '\0' + target.name
  const previous = pending.get(key)
  const current = (previous ? previous.catch(() => undefined) : Promise.resolve())
    .then(() => generate(root, target, severalProjects))
    .finally(() => { if (pending.get(key) === current) pending.delete(key) })
  pending.set(key, current)
  return current
}
