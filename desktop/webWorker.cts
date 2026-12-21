import { parentPort, workerData } from 'node:worker_threads'
import { dirname, join } from 'node:path'

type Position = { line: number; character: number }
type Range = { start: Position; end: Position }
type Document = {
  getText(): string
  positionAt(offset: number): Position
  offsetAt(position: Position): number
}
type Diagnostic = { message: string; range: Range; code: string; severity: number }
type Color = { range: Range; color: { red: number; green: number; blue: number; alpha: number } }
type HtmlNode = { tag?: string; start: number; end: number; startTagEnd?: number; endTagStart?: number; closed: boolean; children: HtmlNode[] }
type Request = {
  id: number
  vueFolder?: string
  tailwind?: boolean
  path: string
  root?: string
  documents: Record<string, string>
  language: 'html' | 'css' | 'vue'
  text: string
  method: 'syncDocument' | 'completion' | 'formatDocument' | 'definition'
  line: number
  column: number
  options?: { tabSize: number; insertSpaces: boolean }
}

const folder = workerData ?? process.argv.at(-1)
const load = (name: string) => require(join(folder, 'node_modules', name))
const { TextDocument } = load('vscode-languageserver-textdocument')
const create = (language: string, text: string): Document =>
  TextDocument.create('untitled:document.' + language, language, 1, text)
type Component = ReturnType<typeof import('./vueDocument.cjs').vueDocument>

function htmlService() {
  const html = load('vscode-html-languageservice')
  return { dataProvider: html.newHTMLDataProvider, service: html.getLanguageService({ clientCapabilities: html.ClientCapabilities.LATEST }),
    tokens: html.TokenType }
}
function cssService(tailwind = false) {
  const css = load('vscode-css-languageservice')
  const directives = ['theme', 'utility', 'variant', 'custom-variant', 'source', 'reference', 'apply',
    'config', 'plugin', 'tailwind', 'screen', 'variants', 'responsive']
  return css.getCSSLanguageService({
    clientCapabilities: css.ClientCapabilities.LATEST,
    customDataProviders: tailwind ? [css.newCSSDataProvider({
      version: 1.1, atDirectives: directives.map(name => ({ name: '@' + name })),
    })] : [],
  })
}

// CSS treats Tailwind import modifiers as media queries. Keep the offsets of all subsequent diagnostics.
function tailwindStyles(doc: Document) {
  const source = doc.getText()
  const masked = source.replace(/(@import\s+["']tailwindcss(?:\/[\w.-]+)?["'])((?:\s+(?:theme\((?:static|inline|reference|default)\)|prefix\([a-z]+\)|source\((?:none|"[^"]+"|'[^']+')\)))+)(?=\s*;)/g,
    (_, base, options) => base + options.replace(/[^\r\n]/g, ' '))
  return source === masked ? doc : create('css', masked)
}
let html: ReturnType<typeof htmlService> | undefined
let vue: ReturnType<typeof htmlService> | undefined
let css: ReturnType<typeof cssService> | undefined
let tailwindCss: ReturnType<typeof cssService> | undefined

// Preserve UTF-16 offsets so edits, colors and diagnostics can use the original document positions.
function embeddedStyles(text: string, language: ReturnType<typeof htmlService>, component?: Component) {
  const { service, tokens } = language
  const scanner = service.createScanner(text)
  const ranges: { start: number; end: number; inline: boolean }[] = []
  let style = false
  for (let token; (token = scanner.scan()) !== tokens.EOS;) {
    if (token === tokens.AttributeName) style = scanner.getTokenText().toLowerCase() === 'style'
    else if (token === tokens.Styles || (token === tokens.AttributeValue && style)) {
      const inline = token === tokens.AttributeValue
      let start = scanner.getTokenOffset()
      let end = scanner.getTokenEnd()
      if (inline && (text[start] === '"' || text[start] === "'")) {
        if (text[end - 1] === text[start] && end > start + 1) end--
        start++
      }
      if (!component || component.cssAt(start, inline)) ranges.push({ start, end, inline })
      style = false
    } else if (token === tokens.StartTag) style = false
  }
  if (!ranges.length) return
  const chunks: string[] = []
  let offset = 0
  for (const { start, end, inline } of ranges) {
    const padding = text.slice(offset, start).replace(/[^\r\n]+/g, part => ' '.repeat(part.length))
    // A style attribute may start on the next line. Wrap it without consuming a line break.
    chunks.push(inline ? padding.replace(/ ([\r\n]*) ([\r\n]*)$/, 'a$1{$2') : padding, text.slice(start, end))
    if (inline) chunks.push('}')
    offset = inline && text[end] !== '\r' && text[end] !== '\n' ? end + 1 : end
  }
  return { ranges, doc: create('css', chunks.join('')) }
}

const optionalEnd = new Set(['html','head','body','li','p','dt','dd','rt','rp','option','optgroup',
  'colgroup','thead','tbody','tfoot','tr','td','th'])
function validateHtml(doc: Document, roots: HtmlNode[]) {
  const text = doc.getText()
  const diagnostics: Diagnostic[] = []
  const { service, tokens } = html ??= htmlService()
  const hint = load('htmlhint').HTMLHint
  const closing = new Set<number>()
  const stack = [...roots]
  while (stack.length && diagnostics.length < 250) {
    const node = stack.pop()!
    if (node.endTagStart != null) closing.add(node.endTagStart)
    if (node.tag && node.startTagEnd != null && !node.closed && !optionalEnd.has(node.tag.toLowerCase())) {
      const from = node.start + 1
      diagnostics.push({ code: 'tag-pair', severity: 1, message: '缺少结束标签 </' + node.tag + '>。',
        range: { start: doc.positionAt(from), end: doc.positionAt(from + node.tag.length) } })
    }
    for (const child of node.children) stack.push(child)
  }
  const scanner = service.createScanner(text)
  for (let token; diagnostics.length < 250 && (token = scanner.scan()) !== tokens.EOS;) {
    if (token !== tokens.EndTagOpen || closing.has(scanner.getTokenOffset())) continue
    const start = scanner.getTokenOffset()
    if (scanner.scan() === tokens.EndTag)
      diagnostics.push({ code: 'tag-pair', severity: 1, message: '没有对应的开始标签 <' + scanner.getTokenText() + '>。',
        range: { start: doc.positionAt(start), end: doc.positionAt(scanner.getTokenEnd()) } })
  }
  for (const issue of hint.verify(text, { 'attr-no-duplication': true, 'id-unique': true })) {
    const start = { line: issue.line - 1, character: issue.col - 1 }
    const end = doc.positionAt(doc.offsetAt(start) + Math.max(1, issue.raw?.length ?? 1))
    diagnostics.push({ code: issue.rule.id, severity: issue.rule.id === 'id-unique' ? 2 : 1,
      message: issue.message, range: { start, end } })
    if (diagnostics.length >= 250) break
  }
  return diagnostics
}

function matchesPrefix(label: string, query: string) {
  let offset = 0
  const lower = label.toLowerCase()
  for (const character of query) {
    const next = lower.indexOf(character, offset)
    if (next < 0) return false
    offset = next + 1
  }
  return true
}

async function analyze(request: Request) {
  const { text, language, method, options } = request
  const doc = create(language, text)
  const position = { line: request.line, character: request.column }
  const offset = method === 'completion' || method === 'definition' ? doc.offsetAt(position) : 0
  const component = language === 'vue'
    ? (require('./vueDocument.cjs') as typeof import('./vueDocument.cjs')).vueDocument(text,
        method === 'completion' ? offset : undefined) : undefined
  const tools = component && request.vueFolder ?
    require('./vueLanguage.cjs') as typeof import('./vueLanguage.cjs') : undefined
  const project = () => tools && request.vueFolder ? tools.vueProject(request.vueFolder, {
    root: request.root ?? dirname(request.path), path: request.path, documents: request.documents, text,
  }) : undefined
  if (method === 'definition') {
    const target = component?.definition(offset)
    const resolved = project()?.definition(offset, target?.source)
    if (resolved) return resolved
    if (!target) return null
    const { line, character } = doc.positionAt(target.offset)
    return { source: target.source, line, column: character }
  }
  const provider = component ? (vue ??= htmlService()) : language === 'html' ? (html ??= htmlService()) : undefined
  const markup = provider?.service
  if (method === 'formatDocument') {
    const formatter = markup ?? (css ??= cssService())
    const settings = { insertSpaces: options?.insertSpaces !== false, tabSize: options?.tabSize ?? 2 }
    const formatted = tools && request.vueFolder
      ? await tools.formatScripts(request.vueFolder, request.path, text, settings) : text
    const input = formatted === text ? doc : create(language, formatted)
    const edits = formatter.format(input, undefined, {
      ...settings,
      wrapLineLength: 120, preserveNewLines: true, endWithNewline: text.endsWith('\n'),
      ...(component ? { unformatted: component.unformatted, templating: ['handlebars'] } : {}),
    })
    if (component) {
      const result = TextDocument.applyEdits(input, edits)
      if (formatted !== text) {
        const { vueDocument } = require('./vueDocument.cjs') as typeof import('./vueDocument.cjs')
        vueDocument(formatted).checkFormat(result)
        return [{ range: { start: doc.positionAt(0), end: doc.positionAt(text.length) }, newText: result }]
      }
      if (edits.length) component.checkFormat(result)
    }
    return edits
  }
  const embedded = provider ? embeddedStyles(text, provider, component) : undefined
  const inStyle = !markup || embedded?.ranges.some(({ start, end }) => offset >= start && offset <= end)
  let styleDoc = markup ? embedded?.doc : doc
  const useCss = styleDoc && (method === 'syncDocument' || inStyle)
  const tailwind = request.tailwind && useCss && /@(?:import\s+["']tailwindcss|apply\b|config\b|tailwind\b|reference\b|theme\b|utility\b)/.test(text)
  if (tailwind && styleDoc) styleDoc = tailwindStyles(styleDoc)
  const style = !useCss ? undefined : tailwind ? (tailwindCss ??= cssService(true)) : (css ??= cssService())
  const sheet = style?.parseStylesheet(styleDoc)
  if (method === 'completion') {
    let local = !inStyle && component ? component.completion(offset) : undefined
    if (local && tools) {
      const entries = project()?.complete(offset)
      if (entries?.length) local = entries
      else if (/\.[\w$]*$/.test(text.slice(Math.max(0, offset - 128), offset))) return []
    }
    if (component && !inStyle && !local)
      markup.setDataProviders(true, [provider?.dataProvider('vue', component.data)])
    const result = inStyle ? style.doComplete(styleDoc, position, sheet) :
      local ? { items: local } : markup.doComplete(doc, position, markup.parseHTMLDocument(doc))
    // Only discard impossible matches before IPC. CodeMirror still does the fuzzy ranking.
    const query = text.slice(Math.max(0, offset - 250), offset).match(/[-\w]+$/)?.[0].toLowerCase()
    const shorthand = component && !inStyle && !local
      ? text.slice(Math.max(0, offset - 250), offset).match(/\s([@:])[-\w]*$/)?.[1] : undefined
    const items = query || shorthand ? result.items.filter((item: { filterText?: string; label: string }) =>
      (!shorthand || item.label.startsWith(shorthand)) && (!query || matchesPrefix(item.filterText || item.label, query))) : result.items
    return (local && tools ? items.slice(0, 500) : items).map(({ label, kind, textEdit, insertText, insertTextFormat, filterText, sortText, command }: {
      label: string; kind: number; textEdit?: unknown; insertText?: string; insertTextFormat?: number
      filterText?: string; sortText?: string; command?: { command: string }
    }) => ({ label, kind, textEdit, insertText, insertTextFormat, filterText, sortText,
      symbol: local ? undefined : inStyle ? (kind === 10 ? 'cssProperty' : undefined) :
        kind === 10 ? 'htmlTag' : kind === 12 ? 'htmlAttribute' : undefined,
      suggest: command?.command === 'editor.action.triggerSuggest' }))
  }
  const diagnostics: Diagnostic[] = component ? component.notices.slice(0, 250).map(({ offset, length, message, code }) => {
    const start = Math.min(offset, Math.max(0, text.length - 1))
    return { message, code, severity: 1, range: { start: doc.positionAt(start), end: doc.positionAt(start + length) } }
  }) : markup ? validateHtml(doc, markup.parseHTMLDocument(doc).roots) : []
  if (tools && component && !component.notices.length) {
    for (const item of project()?.diagnostics() ?? []) {
      if (diagnostics.length >= 250) break
      diagnostics.push({ code: item.code, message: item.message, severity: item.severity,
        range: { start: doc.positionAt(item.offset), end: doc.positionAt(item.offset + item.length) } })
    }
  }
  const colors = []
  if (styleDoc) {
    for (const item of style.doValidation(styleDoc, sheet) as Diagnostic[]) {
      if (diagnostics.length >= 250) break
      diagnostics.push(item)
    }
    for (const { range, color } of style.findDocumentColors(styleDoc, sheet) as Color[]) {
      const channels = [color.red, color.green, color.blue].map(value => Math.round(255 * value))
      colors.push({ from: doc.offsetAt(range.start), to: doc.offsetAt(range.end),
        value: 'rgba(' + [...channels, color.alpha].join(',') + ')' })
      if (colors.length >= 1000) break
    }
  }
  const items = diagnostics.map(({ code, message, severity, range: { start, end } }) => ({
    line: start.line, column: start.character, endLine: end.line, endColumn: end.character,
    code, message, severity,
  }))
  return { items, colors }
}

const port = parentPort ?? process.parentPort
async function respond(request: Request) {
  try { port.postMessage({ id: request.id, result: await analyze(request) }) }
  catch (error) { port.postMessage({ id: request.id, error: String(error) }) }
}
if (parentPort) parentPort.on('message', respond)
else process.parentPort.on('message', event => respond(event.data))
