import { parentPort, workerData } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile, realpath, readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

type Request = {
  id: number
  language: 'xml' | 'json' | 'yaml'
  method: 'syncDocument' | 'completion' | 'formatDocument'
  text: string
  path: string
  root?: string
  dirty?: boolean
  line: number
  column: number
  options?: { tabSize: number; insertSpaces: boolean }
}
type Position = { line: number; character: number }
type Finding = {
  line: number; column: number; endLine: number; endColumn: number
  message: string; code: string; severity: number
}
type Status = { label: string; detail: string; warning?: boolean }
const tools = createRequire(join(workerData, 'worker.cjs'))

function inside(root: string, file: string) {
  const path = relative(root, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

async function localFile(root: string | undefined, file: string, limit: number) {
  if (!root || !inside(root, file)) return
  try {
    const [workspace, target] = await Promise.all([realpath(root), realpath(file)])
    if (!inside(workspace, target)) return
    const info = await stat(target)
    if (info.isFile() && info.size <= limit) return { path: target, size: info.size }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function localText(root: string | undefined, file: string, limit: number) {
  const local = await localFile(root, file, limit)
  if (local) return (await readFile(local.path, 'utf8')).replace(/^\uFEFF/, '')
}

type Issue = {
  range: { start: Position; end: Position }; message: string; severity: number; code?: number; source?: string
}

function yamlValues(text: string) {
  const { parseAllDocuments } = tools('yaml')
  return parseAllDocuments(text, { intAsBigInt: true }).map((doc: { errors: unknown[]; toJS: (options: object) => unknown }) => {
    if (doc.errors.length) throw Error('请先修复 YAML 语法。')
    return doc.toJS({ mapAsMap: true, maxAliasCount: 50 })
  })
}

async function structuredDocument(request: Request) {
  const yaml = request.language === 'yaml'
  const base = 'yaml-language-server/out/src/languageservice/'
  const { TextDocument } = tools('vscode-languageserver-textdocument')
  const { getLanguageService, ErrorCode } = tools(yaml ? base + 'yamlLanguageService.js' : 'vscode-json-languageservice')
  const doc = TextDocument.create(pathToFileURL(request.path).href, request.language, request.id, request.text)
  const language = request.language.toUpperCase()
  let schema: Status | undefined
  let files = 0
  const service = getLanguageService({
    clientCapabilities: { textDocument: { completion: { completionItem: { snippetSupport: true } } } },
    workspaceContext: {
      resolveRelativePath(reference: string, resource: string) {
        return new URL(reference, resource).href
      },
    },
    async schemaRequestService(uri: string) {
      const url = new URL(uri)
      if (url.protocol === 'file:' && !url.host && ++files <= 12) {
        const file = fileURLToPath(url)
        if (/\.json$/i.test(file)) {
          const contents = await localText(request.root, file, 512 * 1024)
          if (contents !== undefined) {
            schema ??= { label: language + ' · Schema', detail: file }
            return contents
          }
        }
      }
      schema = { label: language + ' · 仅语法', detail: '未加载工程内的本地 Schema', warning: true }
      throw Error(schema.detail)
    },
  })
  // The upstream cache otherwise keeps every visited YAML document for the lifetime of a busy worker.
  if (yaml) tools(base + 'parser/yaml-documents.js').yamlDocumentsCache.clear()
  if (yaml) service.configure({ validate: true, completion: true, format: true, yamlVersion: '1.2' })
  if (yaml && request.method === 'formatDocument') {
    const before = yamlValues(request.text)
    const edits = await service.doFormat(doc, { tabSize: request.options?.tabSize ?? 2 })
    if (edits.length && (edits.length !== 1 || !isDeepStrictEqual(before, yamlValues(edits[0].newText))))
      throw Error('格式化会改变 YAML 内容，已保留原文。')
    return edits
  }
  const tree = yaml ? undefined : service.parseJSONDocument(doc)
  if (request.method === 'completion') {
    const result = await service.doComplete(doc, { line: request.line, character: request.column }, tree)
    return result.items.slice(0, 300).map((item: { label: string; command?: { command: string } }) => ({
      ...item, filterText: item.label.replace(/^"|"$/g, ''), suggest: item.command?.command === 'editor.action.triggerSuggest',
    }))
  }
  const diagnostics: Issue[] = yaml ? await service.doValidation(doc) : await service.doValidation(doc, tree, {
    comments: 'error', trailingCommas: 'error', schemaValidation: 'warning', schemaRequest: 'warning',
  })
  const schemaError = yaml ? tools(base + 'jsonLanguageTypes.js').ErrorCode.SchemaResolveError : ErrorCode.SchemaResolveError
  const items: Finding[] = []
  for (const { code, source, message, severity, range: { start, end } } of diagnostics) {
    let rule = String(code ?? 0)
    if (code === schemaError) {
      schema = { label: language + ' · 仅语法', detail: message, warning: true }
      continue
    }
    if (yaml) {
      if (source?.startsWith('yaml-schema')) {
        if (schema?.warning) continue
        rule = 'yaml-schema'
      } else if (severity === 1) rule = 'yaml-syntax'
    } else if (code === ErrorCode.DuplicateKey) rule = 'json-duplicate'
    else if (code === ErrorCode.EnumValueMismatch || (schema && (!code || code === ErrorCode.Deprecated)))
      rule = 'json-schema'
    items.push({
      line: start.line, column: start.character, endLine: end.line, endColumn: end.character,
      severity, message, code: rule,
    })
    if (items.length >= 200) break
  }
  return { items, schema }
}

type Attribute = { name: string; local: string; uri: string; value: string }
type Element = { name: string; local: string; uri: string; attributes: Record<string, Attribute> }
const xsi = 'http://www.w3.org/2001/XMLSchema-instance'
const xsd = 'http://www.w3.org/2001/XMLSchema'
function schemaLocation(tag: Element) {
  for (const attribute of Object.values(tag.attributes)) {
    if (attribute.uri !== xsi) continue
    if (!tag.uri && attribute.local === 'noNamespaceSchemaLocation') return attribute.value.trim()
    if (tag.uri && attribute.local === 'schemaLocation') {
      const pairs = attribute.value.trim().split(/\s+/)
      for (let index = 0; index + 1 < pairs.length; index += 2)
        if (pairs[index] === tag.uri) return pairs[index + 1]
    }
  }
}

async function locateSchema(request: Request, reference: string) {
  if (!request.root || !/\.xsd$/i.test(reference) || /^(?:[a-z]+:|[/\\])/i.test(reference)) return
  const root = request.root
  const folder = dirname(request.path)
  const direct = resolve(folder, reference)
  if (!inside(root, direct)) return
  const limit = 10 * 1024 * 1024
  const match = await localFile(root, direct, limit)
  if (match) return match
  if (basename(reference) !== reference) return
  // Generated ARXML often stores just the basename. Only visit schema directories, never crawl the workspace.
  let current = folder
  const candidates = []
  while (inside(root, current)) {
    if (current !== folder) candidates.push(current)
    if (current === dirname(current)) break
    current = dirname(current)
  }
  for (const parent of [folder, root]) {
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (candidates.length >= 24) break
      if (entry.isDirectory() && /(?:^xsd$|schemas?$|platforms$)/i.test(entry.name))
        candidates.push(join(parent, entry.name))
    }
  }
  for (const parent of candidates.slice()) {
    if (!/platforms$/i.test(parent)) continue
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (candidates.length >= 24) break
      if (entry.isDirectory() && /schemas?$/i.test(entry.name)) candidates.push(join(parent, entry.name))
    }
  }
  let found
  for (const directory of new Set(candidates)) {
    const path = join(directory, reference)
    const file = await localFile(root, path, limit)
    if (!file) continue
    if (found && found.path !== file.path) return
    found = file
  }
  return found
}

type Vocabulary = Map<string, Set<string>>
function attributes(vocabulary: Vocabulary, name: string) {
  if (!vocabulary.has(name) && vocabulary.size < 600) vocabulary.set(name, new Set())
  return vocabulary.get(name)
}
function parseXml(text: string, formatting = false) {
  const { SaxesParser } = tools('saxes')
  const parser = new SaxesParser({ xmlns: true })
  let root: Element | undefined
  const vocabulary: Vocabulary = new Map()
  const items: Finding[] = []
  const signature = formatting ? createHash('sha256') : undefined
  const preserve = [false]
  let elementOpened = false
  let whitespace = ''
  parser.on('opentag', (tag: Element) => {
    root ??= tag
    const attrs = attributes(vocabulary, tag.name)
    for (const key of Object.keys(tag.attributes)) if (attrs && attrs.size < 64) attrs.add(key)
    if (!signature) return
    elementOpened = true
    whitespace = ''
    signature.update(JSON.stringify([tag.name, Object.values(tag.attributes).map(a => [a.name, a.value])]))
    preserve.push(tag.attributes['xml:space']?.value === 'preserve' || !!preserve.at(-1))
  })
  if (signature) {
    parser.on('closetag', () => {
      // Whitespace may be the entire value of a leaf element.
      if (elementOpened && whitespace) signature.update(JSON.stringify(whitespace))
      elementOpened = false
      signature.update('/')
      preserve.pop()
    })
    parser.on('text', (value: string) => {
      if (preserve.at(-1) || value.trim() || !value.includes('\n')) signature.update(JSON.stringify(value))
      else if (elementOpened) whitespace = value
    })
    for (const event of ['comment', 'cdata', 'processinginstruction', 'xmldecl'])
      parser.on(event, (value: unknown) => signature.update(event + JSON.stringify(value)))
  }
  let doctype = false
  parser.on('doctype', () => { doctype = true })
  try {
    parser.write(text).close()
  } catch (error) {
    const position = Math.max(0, Math.min(text.length, parser.position))
    const before = text.slice(0, position)
    const line = before.split('\n').length - 1
    const last = before.lastIndexOf('\n') + 1
    const endColumn = position - last
    const tag = before.lastIndexOf('<')
    const column = tag >= last && tag > before.lastIndexOf('>', position - 2) ? tag - last : Math.max(0, endColumn - 1)
    items.push({ code: 'xml-syntax', message: (error as Error).message.replace(/^\d+:\d+:\s*/, ''),
      severity: 1, line, column, endLine: line, endColumn })
  }
  return { items, vocabulary, doctype, reference: root && schemaLocation(root), signature: signature?.digest('hex') }
}

function formatXml(request: Request) {
  const { text, options } = request
  const before = parseXml(text, true)
  if (before.doctype) throw Error('不自动格式化含 DTD 的 XML。')
  if (before.items.length) throw Error('请先修复 XML 语法。')
  const format = tools('xml-formatter')
  const width = Math.max(1, Math.min(16, options?.tabSize ?? 2))
  const result = format(text, {
    indentation: options?.insertSpaces === false ? '\t' : ' '.repeat(width),
    collapseContent: true, lineSeparator: '\n', throwOnFailure: true,
  }) + (text.endsWith('\n') ? '\n' : '')
  if (result === text) return []
  const after = parseXml(result, true)
  if (after.items.length || before.signature !== after.signature)
    throw Error('格式化会改变 XML 内容，已保留原文。')
  const lines = text.split('\n')
  const end = { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 }
  return [{ range: { start: { line: 0, character: 0 }, end }, newText: result }]
}

type Resource = { fileName: string; contents: string }
type ValidationError = { loc?: { fileName: string; lineNumber: number }; message: string }
async function checkSchema(request: Request, reference: string, vocabulary: Vocabulary, items: Finding[]): Promise<Status> {
  const unavailable = (detail: string) => ({ label: 'XML · 仅语法', detail, warning: true })
  const main = await locateSchema(request, reference)
  if (!main) return unavailable('无法唯一匹配工程内的 ' + reference)
  if (request.dirty && (main.size > 512 * 1024 || request.text.length > 256 * 1024))
    return { label: 'XML · 保存时校验 XSD', detail: main.path }
  const lint = tools('xmllint-wasm')
  const preload: Resource[] = [{ fileName: 'xml.xsd',
    contents: await readFile(join(workerData, 'node_modules/xml.xsd'), 'utf8') }]
  const { SaxesParser } = tools('saxes')
  const files: Resource[] = [{ fileName: 'schema.xsd', contents: (await readFile(main.path, 'utf8')).replace(/^\uFEFF/, '') }]
  // Large supplier schemas are validated by libxml2 without constructing another schema tree.
  if (main.size <= 512 * 1024) {
    for (const file of files) {
      const imports = new Set<string>()
      const parents: Array<Set<string> | undefined> = []
      const parser = new SaxesParser({ xmlns: true })
      parser.on('opentag', (tag: Element) => {
        if (tag.uri !== xsd) return
        const name = tag.attributes.name?.value
        if (tag.local === 'element') parents.push(name ? attributes(vocabulary, name) : undefined)
        const current = parents.at(-1)
        if (tag.local === 'attribute' && name && current && current.size < 64) current.add(name)
        const location = tag.attributes.schemaLocation?.value
        if (location && (tag.local === 'include' || tag.local === 'import')) imports.add(location)
      })
      parser.on('closetag', (tag: Element) => {
        if (tag.uri === xsd && tag.local === 'element') parents.pop()
      })
      try { parser.write(file.contents).close() }
      catch { return unavailable('无法解析 ' + file.fileName) }
      for (const name of imports) {
        if (name === 'xml.xsd' || files.some(item => item.fileName === name)) continue
        if (files.length >= 12 || !/^[\w][\w.-]*\.xsd$/i.test(name)) return unavailable('未加载 Schema 引用 ' + name)
        const contents = await localText(request.root, join(dirname(main.path), name), 512 * 1024)
        if (!contents) return unavailable('缺少 ' + name)
        files.push({ fileName: name, contents })
      }
    }
  }
  const result = await lint.validateXML({
    xml: { fileName: 'input.xml', contents: request.text }, schema: files[0],
    preload: [...preload, ...files.slice(1)], maxMemoryPages: 2560,
    modifyArguments: (args: string[]) => ['--nonet', ...args],
  })
  if (!result.valid) {
    const errors: ValidationError[] = result.errors.filter((error: ValidationError) => error.loc?.fileName === 'input.xml')
    if (!errors.length) return unavailable('无法载入 XSD。' + result.rawOutput.slice(0, 240))
    const lines = request.text.split('\n')
    for (const error of errors.slice(0, 100)) {
      const line = (error.loc?.lineNumber ?? 0) - 1
      const source = lines[line]
      if (!source) continue
      const column = source.length - source.trimStart().length
      items.push({ code: 'xml-schema', message: error.message.replace(/^(?:element .*?: )?Schemas validity error : /, ''),
        severity: 2, line, column, endLine: line, endColumn: source.length })
    }
  }
  return { label: 'XML · XSD', detail: main.path }
}

async function xmlDocument(request: Request) {
  if (request.method === 'formatDocument') return formatXml(request)
  const { items, reference, vocabulary, doctype } = parseXml(request.text)
  let schema: Status | undefined
  if (doctype) {
    schema = { label: 'XML · DTD', detail: '未加载 DTD，仅提供语法着色与结构导航。' }
    items.length = 0
  } else if (!items.length && reference) {
    try { schema = await checkSchema(request, reference, vocabulary, items) }
    catch (error) { schema = { label: 'XML · 仅语法', detail: String(error).slice(0, 300), warning: true } }
  }
  const elements = Array.from(vocabulary, ([name, list]) => ({ name, attributes: [...list] }))
  return { items, elements, schema, incomplete: items.some(item => item.code === 'xml-syntax') }
}

parentPort?.on('message', async (request: Request) => {
  try {
    const result = await (request.language === 'xml' ? xmlDocument(request) : structuredDocument(request))
    parentPort?.postMessage({ id: request.id, result })
  } catch (error) {
    parentPort?.postMessage({ id: request.id, error: String(error) })
  }
})
