import { parentPort, workerData } from 'node:worker_threads'
import { readFile, stat, opendir } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localParsers, type LocalLanguage } from './languages.js'
import { verifyLocal } from './localAssets.cjs'

type Request = {
  id: number
  language: LocalLanguage
  method: 'syncDocument' | 'completion' | 'definition' | 'formatDocument'
  text: string
  path: string
  root?: string
  line: number
  column: number
  options?: { tabSize?: number; insertSpaces?: boolean }
}
type Point = { row: number; column: number }
type Node = {
  type: string; startPosition: Point; endPosition: Point; startIndex: number; endIndex: number
  isError: boolean; isMissing: boolean; hasError: boolean; isNamed: boolean
  childForFieldName(field: string): Node | null
  children: Node[]
}
type Capture = { name: string; node: Node }
type Target = { label: string; line: number; column: number }
type Issue = { code: string; message: string; severity: number; line: number; column: number; endLine: number; endColumn: number }
type Token = [number, number, string]

const directory: string = workerData
const { Language, Parser, Query } = require(join(directory, 'web-tree-sitter/web-tree-sitter.cjs'))
const ready = Parser.init()
const loaded = new Map<LocalLanguage, {
  parser: { parse(text: string): { rootNode: Node; delete(): void } }
  query: { captures(root: Node, options: { matchLimit: number }): Capture[] }
  keywords: Set<string>
}>()
const extraWords: Partial<Record<LocalLanguage, string>> = {
  powershell: 'Get-ChildItem Get-Content Get-Command Get-Help Get-Process Get-Service Get-Item Get-Location New-Item Remove-Item Set-Location Select-Object Sort-Object Where-Object Write-Host Write-Output Write-Error ForEach-Object Test-Path',
  shell: 'cd echo export printf read source test local shift unset set trap exit return',
  dockerfile: 'FROM RUN CMD COPY ADD WORKDIR EXPOSE ENV ENTRYPOINT LABEL ARG ONBUILD USER VOLUME HEALTHCHECK SHELL STOPSIGNAL',
  make: 'include define endef ifdef ifndef ifeq ifneq endif export override',
}

async function load(language: LocalLanguage) {
  const existing = loaded.get(language)
  if (existing) return existing
  await ready
  const name = localParsers[language]
  const pack = '@lumis-sh/wasm-' + name
  await verifyLocal(directory, pack)
  const file = join(directory, pack)
  const spec = JSON.parse(await readFile(join(file, 'lumis.json'), 'utf8'))
  const grammar = await Language.load(await readFile(join(file, 'tree-sitter-' + name + '.wasm')))
  const query = new Query(grammar, spec.languages[name].highlights)
  const keywords = new Set((extraWords[language] ?? '').split(' ').filter(Boolean))
  for (let index = 0; index < grammar.nodeTypeCount; index++) {
    const kind = grammar.nodeTypeForId(index)
    if (!kind) continue
    if (language === 'sql' && /^keyword_[a-z]+$/.test(kind)) keywords.add(kind.slice(8).toUpperCase())
    else if (!grammar.nodeTypeIsNamed(index) && /^[A-Za-z]{2,}$/.test(kind)) keywords.add(kind)
  }
  const parser = new Parser()
  parser.setLanguage(grammar)
  const result = { parser, query, keywords }
  loaded.set(language, result)
  return result
}

const scopes: Record<string, string> = {
  type: 'type', module: 'type', namespace: 'type', constructor: 'type', tag: 'type', attribute: 'directive',
  keyword: 'key', 'keyword.directive': 'directive', 'function.macro': 'macro', function: 'call',
  comment: 'comment', string: 'string', character: 'string', number: 'number', float: 'number',
  boolean: 'number', constant: 'macro', operator: 'operator', punctuation: 'punctuation', property: 'member',
  'variable.member': 'member', 'variable.parameter': 'parameter', 'variable.builtin': 'macro',
}
const declarations = new Set([
  'function_definition', 'function_declaration', 'function_statement', 'class_declaration',
  'interface_declaration', 'method_declaration', 'method', 'singleton_method', 'class', 'module',
  'enum_declaration', 'struct_declaration', 'variable_declarator', 'function_item', 'type_declaration',
  'parameter', 'formal_parameter', 'property_declaration', 'rule', 'variable_assignment', 'cte',
])

function inspect(root: Node, request: Request) {
  const items: Issue[] = []
  const targets: Target[] = []
  const stack = [root]
  const { text, language } = request
  const zsh = language === 'shell' && /\.zsh$/i.test(request.path)
  while (stack.length) {
    const node = stack.pop()
    if (!node) break
    if (node.isError || node.isMissing) {
      const { row: line, column } = node.startPosition
      const end = node.endPosition
      // PowerShell accepts unquoted paths like $repo/HEAD. The grammar can split them at the slash.
      const pathArgument = language === 'powershell' && node.isError && end.row === line &&
        /\$[\w:]+\/[\w.-][\w./-]*$/.test(text.slice(node.startIndex - Math.min(column, 128), node.endIndex))
      if (!zsh && items.length < 50) items.push({
        code: pathArgument ? 'path-argument' : node.isMissing ? 'missing-token' : 'syntax',
        message: pathArgument ? '无法确认路径参数的语法' : node.isMissing ? '缺少 ' + node.type : '无法解析此处的语法',
        severity: ['sql', 'powershell'].includes(language) ? 2 : 1,
        line, column, endLine: end.row, endColumn: end.column,
      })
      continue
    }
    if (targets.length < 2000 && declarations.has(node.type)) {
      const name = node.childForFieldName('name') ?? node.children.find(child =>
        child.type === 'function_name' || child.type === 'targets' || child.type === 'pattern')
      if (name && name.endIndex - name.startIndex <= 128) {
        const label = text.slice(name.startIndex, name.endIndex)
        if (/^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(label))
          targets.push({ label, line: name.startPosition.row, column: name.startPosition.column })
      }
    }
    for (const child of node.children) {
      if (child.isNamed || child.isMissing || child.hasError) stack.push(child)
    }
  }
  return { items, targets }
}

function analyze(root: Node, captures: Capture[], request: Request) {
  const { text, path } = request
  const { targets, items } = inspect(root, request)
  const declarationsByIndex = new Set(targets.map(t => t.line + ':' + t.column))
  const tokens = new Map<string, Token>()
  const words = new Set<string>()
  for (const { name, node } of captures) {
    const { startIndex: from, endIndex: to } = node
    if (from >= to || name.startsWith('_')) continue
    const value = to - from <= 100 ? text.slice(from, to) : ''
    let role = scopes[name] ?? scopes[name.split('.')[0]]
    if (name === 'variable' && request.language === 'shell' &&
        declarationsByIndex.has(node.startPosition.row + ':' + node.startPosition.column)) role = 'definition'
    if (request.language === 'sql' && role === 'string' && /^\d+(\.\d+)?$/.test(value)) role = 'number'
    if (role) tokens.set(from + ':' + to, [from, to, role])
    if (words.size < 1500 && /^(variable|function|type|property)/.test(name) &&
        /^[\p{L}_][\p{L}\p{N}_-]+$/u.test(value)) words.add(value)
  }
  return { text, path, items, tokens: [...tokens.values()], words, targets, end: root.endPosition }
}

function assist(request: Request, analysis: ReturnType<typeof analyze>, keywords: Set<string>) {
  const { text, tokens, targets, words } = analysis
  const lines = text.split('\n', request.line + 1)
  const currentLine = lines.pop() ?? ''
  const offset = lines.reduce((total, line) => total + line.length + 1, request.column)
  if (tokens.some(([from, to, role]) => (role === 'comment' || role === 'string') && from < offset && to >= offset))
    return request.method === 'definition' ? null : []
  const hyphens = ['make', 'powershell', 'shell'].includes(request.language)
  const left = currentLine.slice(0, request.column).match(hyphens ? /[\p{L}\p{N}_-]+$/u : /[\p{L}\p{N}_$]+$/u)?.[0] ?? ''
  const right = currentLine.slice(request.column).match(hyphens ? /^[\p{L}\p{N}_-]+/u : /^[\p{L}\p{N}_$]+/u)?.[0] ?? ''
  if (request.method === 'definition') {
    const fold = (value: string) => ['powershell', 'sql'].includes(request.language) ? value.toLowerCase() : value
    const matches = targets.filter(item => fold(item.label) === fold(left + right))
    return matches.length === 1 ? { path: request.path, ...matches[0] } : null
  }
  const options = new Map<string, { label: string; kind: number; detail: string }>()
  function add(label: string, kind: number, detail: string) {
    if (options.size < 200 && !options.has(label) && label !== left &&
        label.toLowerCase().startsWith(left.toLowerCase())) options.set(label, { label, kind, detail })
  }
  for (const { label } of targets) add(label, 3, '当前文件')
  for (const keyword of keywords) add(keyword, 14, '语言')
  for (const word of words) add(word, 6, '当前文件')
  return [...options.values()]
}

const projectTypes: Partial<Record<LocalLanguage, [RegExp, string[]]>> = {
  java: [/^(pom\.xml|build\.gradle(?:\.kts)?)$/i, ['javac']],
  csharp: [/\.(csproj|sln|slnx)$/i, ['dotnet']],
  swift: [/^Package\.swift$/, ['swift']],
  shell: [/^\.shellcheckrc$/, ['bash', 'sh']],
  powershell: [/\.psd1$/i, ['pwsh', 'powershell']],
  php: [/^composer\.json$/, ['php']],
  ruby: [/^(Gemfile|Rakefile)$/, ['ruby']],
  make: [/^(?:gnu|bsd)?makefile$/i, ['make', 'mingw32-make']],
  dockerfile: [/^(?:docker-)?compose\.ya?ml$/i, ['docker']],
}
const projects = new Map<string, { label: string; detail: string }>()
async function projectStatus({ path, language, root }: Request) {
  const spec = projectTypes[language]
  if (!spec) return { label: 'SQL · 通用语法', detail: 'Tree-sitter · SQL 方言扩展可能显示警告' }
  const [marker, tools] = spec
  const key = JSON.stringify([root, dirname(path), language])
  if (projects.has(key)) return projects.get(key)
  let project = ''
  let directory = dirname(path)
  for (let depth = 0; root && depth < 10 && !project; depth++) {
    const subpath = relative(root, directory)
    if (subpath === '..' || subpath.startsWith('..' + sep) || isAbsolute(subpath)) break
    try {
      let count = 0
      for await (const entry of await opendir(directory)) {
        if (entry.isFile() && marker.test(entry.name)) {
          project = entry.name
          break
        }
        if (++count === 128) break
      }
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
    if (!subpath) break
    directory = dirname(directory)
  }
  // Windows worker environments preserve casing and use case-sensitive lookups.
  const paths = (process.env.Path ?? process.env.PATH ?? '').split(delimiter)
  if (language === 'java' && process.env.JAVA_HOME) paths.unshift(join(process.env.JAVA_HOME, 'bin'))
  if (language === 'csharp' && process.env.DOTNET_ROOT) paths.unshift(process.env.DOTNET_ROOT)
  const programs = process.env.ProgramFiles
  if (process.platform === 'win32' && programs) {
    if (language === 'shell') paths.push(join(programs, 'Git', 'bin'))
    if (language === 'csharp') paths.push(join(programs, 'dotnet'))
    if (language === 'powershell' && process.env.SystemRoot)
      paths.push(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0'))
  }
  let found = ''
  for (const folder of paths) {
    if (!isAbsolute(folder) || folder.startsWith('\\\\')) continue
    for (const tool of tools) {
      const candidate = join(folder, tool + (process.platform === 'win32' ? '.exe' : ''))
      try {
        if ((await stat(candidate)).isFile()) {
          found = candidate
          break
        }
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      }
    }
    if (found) break
  }
  const status = {
    label: (project || 'Tree-sitter') + ' · 文件分析',
    detail: found ? '检测到 ' + found : '未在默认路径找到 ' + tools.join(' / ') + '，仅分析当前文件',
  }
  if (projects.size >= 64) projects.clear()
  projects.set(key, status)
  return status
}

let shellFormat: ((text: string, file: string, options: { indent: number }) => string) | undefined
let sqlFormat: ((text: string, options: { tabWidth: number; useTabs: boolean }) => string) | undefined
async function format({ text, language, options, path }: Request, end: Point) {
  const width = Math.max(1, Math.min(8, options?.tabSize ?? 2))
  const tabs = options?.insertSpaces === false
  let replacement: string
  if (language === 'sql') {
    if (!sqlFormat) {
      await verifyLocal(directory, 'sql-formatter')
      sqlFormat = require(join(directory, 'sql-formatter/dist/sql-formatter.min.js')).format
    }
    if (!sqlFormat) throw Error('SQL 格式化工具不可用。')
    replacement = sqlFormat(text, { tabWidth: width, useTabs: tabs })
  } else if (language === 'shell' && !/\.zsh$/i.test(path)) {
    if (!shellFormat) {
      await verifyLocal(directory, '@wasm-fmt/runtime')
      await verifyLocal(directory, '@wasm-fmt/shfmt')
      shellFormat = (await import(pathToFileURL(join(directory, '@wasm-fmt/shfmt/shfmt_node.js')).href)).format
    }
    if (!shellFormat) throw Error('shfmt 不可用。')
    replacement = shellFormat(text, path, { indent: tabs ? 0 : width })
  } else throw Error('当前脚本不支持格式化。')
  replacement = replacement.replace(/\r\n/g, '\n').replace(/\n+$/, '') + (text.endsWith('\n') ? '\n' : '')
  return replacement === text ? [] : [{ range: {
    start: { line: 0, character: 0 }, end: { line: end.row, character: end.column },
  }, newText: replacement }]
}

// Completion and diagnostics often request the same revision. Retain only one snapshot, never a live parse tree.
let latest: ReturnType<typeof analyze> | undefined
async function processDocument(request: Request) {
  const { parser, query, keywords } = await load(request.language)
  if (!latest || latest.text !== request.text || latest.path !== request.path) {
    const tree = parser.parse(request.text)
    try {
      const root = tree.rootNode
      latest = analyze(root, query.captures(root, { matchLimit: 2048 }), request)
    } finally {
      tree.delete()
    }
  }
  if (request.method === 'formatDocument') return format(request, latest.end)
  if (request.method === 'syncDocument') return { items: latest.items, tokens: latest.tokens, project: await projectStatus(request) }
  return assist(request, latest, keywords)
}

// Serialize loading and parsing so simultaneous editor panes share one WASM runtime.
let pending = Promise.resolve()
parentPort?.on('message', (request: Request) => {
  pending = pending.then(async () => {
    try {
      const result = await processDocument(request)
      parentPort?.postMessage({ id: request.id, result })
    } catch (error) {
      parentPort?.postMessage({ id: request.id, error: String(error) })
    }
  })
})
