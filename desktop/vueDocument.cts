import { parse, parseCache, babelParse, extractIdentifiers, type SFCDescriptor, type SFCBlock } from 'vue/compiler-sfc'
import type { Expression } from '@babel/types'
import { ErrorCodes, NodeTypes, type TemplateChildNode } from '@vue/compiler-core'
import { hyphenate, camelize } from '@vue/shared'

type Notice = { code: string; message: string; offset: number; length: number }
type Binding = { offset: number; source?: string; kind: number }
type Span = { start: number; end: number }
const inside = (block: SFCBlock | null, offset: number) =>
  !!block && block.loc.start.offset <= offset && offset <= block.loc.end.offset
const isCss = (block: SFCBlock) => !block.src && (!block.lang || block.lang === 'css')

function collectProps(expression: Expression | null | undefined, base: number, bindings: Map<string, Binding>): void {
  if (expression?.type !== 'CallExpression' || expression.callee.type !== 'Identifier') return
  const argument = expression.arguments[0]
  if (expression.callee.name === 'withDefaults' && argument?.type === 'CallExpression')
    return collectProps(argument, base, bindings)
  if (expression.callee.name !== 'defineProps') return
  const type = expression.typeParameters?.params[0]
  const properties = type?.type === 'TSTypeLiteral' ? type.members :
    argument?.type === 'ObjectExpression' ? argument.properties :
    argument?.type === 'ArrayExpression' ? argument.elements : []
  for (const property of properties) {
    const key = property?.type === 'StringLiteral' ? property :
      property && 'key' in property && !property.computed ? property.key : null
    if (key?.type !== 'Identifier' && key?.type !== 'StringLiteral') continue
    const name = key.type === 'Identifier' ? key.name : key.value
    if (!bindings.has(name)) bindings.set(name, { offset: base + (key.start ?? 0), kind: 10 })
  }
}

const directives = [
  'v-if', 'v-else-if', 'v-else', 'v-for', 'v-show', 'v-model', 'v-bind', 'v-on', 'v-slot',
  'v-text', 'v-html', 'v-pre', 'v-once', 'v-memo', 'v-cloak', ':class', ':style', ':key',
  '@click', '@input', '@change', '@submit', '@keydown', '@keyup', '@focus', '@blur',
].map(name => ({ name, valueSet: ['v-else', 'v-pre', 'v-once', 'v-cloak'].includes(name) ? 'v' : undefined }))

function collectScript(block: SFCBlock, bindings: Map<string, Binding>, components: Map<string, Binding>,
  imports: (Span & { source: string })[], notices: Notice[]) {
  const lang = block.lang || 'js'
  if (block.src || !['js', 'jsx', 'ts', 'tsx'].includes(lang)) return
  const base = block.loc.start.offset
  const report = (error: unknown) => {
    const { message, pos } = error as { message: string; pos?: number }
    // At EOF Babel points after the script, which would underline the closing HTML tag.
    const position = pos != null && pos >= block.content.length
      ? Math.max(0, block.content.trimEnd().length - 1) : pos ?? 0
    notices.push({ code: 'vue-script', message: message.replace(/ \(\d+:\d+\)$/, ''),
      offset: base + position, length: 1 })
  }
  let program
  try {
    const parsed = babelParse(block.content, {
      sourceType: 'module', errorRecovery: true,
      plugins: lang === 'ts' ? ['typescript'] : lang === 'tsx' ? ['typescript', 'jsx'] : ['jsx'],
    })
    program = parsed.program
    parsed.errors?.forEach(report)
  } catch (error) {
    report(error)
    return
  }
  const add = (id: { name: string; start?: number | null }, kind: number, source?: string) => {
    const binding = { offset: base + (id.start ?? 0), kind, source }
    bindings.set(id.name, binding)
    if (source && (source.endsWith('.vue') || (/^[A-Z]/.test(id.name) && !/\.[^/]+$/.test(source))))
      components.set(id.name, binding)
  }
  for (const statement of program.body) {
    const node = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (node?.type === 'ImportDeclaration') {
      const { value, start, end } = node.source
      imports.push({ start: base + (start ?? 0), end: base + (end ?? 0), source: value })
      if (node.importKind === 'type') continue
      const source = /^(?:\.\.?\/|@\/)/.test(value) || value.endsWith('.vue') ? value : undefined
      for (const item of node.specifiers) {
        if (item.type === 'ImportSpecifier' && item.importKind === 'type') continue
        add(item.local, 9, item.type === 'ImportDefaultSpecifier' ? source : undefined)
      }
    } else if (node?.type === 'ExpressionStatement' && 'setup' in block.attrs) {
      collectProps(node.expression, base, bindings)
    } else if (node?.type === 'VariableDeclaration') {
      for (const item of node.declarations) {
        const call = item.init
        if ('setup' in block.attrs) collectProps(call, base, bindings)
        if (call?.type === 'CallExpression' && call.callee.type === 'Identifier' &&
            call.callee.name === 'defineAsyncComponent' && item.id.type === 'Identifier') {
          const loader = call.arguments[0]
          const body = loader?.type === 'ArrowFunctionExpression' ? loader.body : undefined
          const path = body?.type === 'CallExpression' && body.callee.type === 'Import' ? body.arguments[0] : undefined
          if (path?.type === 'StringLiteral' && path.value.endsWith('.vue')) {
            add(item.id, 9, path.value)
            imports.push({ start: base + (path.start ?? 0), end: base + (path.end ?? 0), source: path.value })
            continue
          }
        }
        for (const id of extractIdentifiers(item.id)) add(id, 6)
      }
    } else if ((node?.type === 'FunctionDeclaration' || node?.type === 'ClassDeclaration') && node.id) {
      add(node.id, node.type === 'FunctionDeclaration' ? 3 : 7)
    }
  }
  for (const statement of program.body) {
    if (statement.type !== 'ExportDefaultDeclaration') continue
    const value = statement.declaration
    const options = value.type === 'CallExpression' ? value.arguments[0] : value
    if (options?.type !== 'ObjectExpression') continue
    for (const field of options.properties) {
      if (field.type !== 'ObjectProperty' || field.key.type !== 'Identifier' ||
          field.key.name !== 'components' || field.value.type !== 'ObjectExpression') continue
      for (const entry of field.value.properties) {
        if (entry.type !== 'ObjectProperty' || entry.computed || entry.value.type !== 'Identifier') continue
        const key = entry.key.type === 'StringLiteral' ? entry.key.value :
          entry.key.type === 'Identifier' ? entry.key.name : undefined
        const target = bindings.get(entry.value.name)
        if (key && target?.source) components.set(key, target)
      }
    }
  }
}

function templateContext(nodes: TemplateChildNode[], offset: number, locals: Map<string, Binding>): 'expression' | 'tag' | undefined {
  for (const node of nodes) {
    if (offset < node.loc.start.offset || offset > node.loc.end.offset) continue
    if (node.type === NodeTypes.INTERPOLATION) return 'expression'
    if (node.type !== NodeTypes.ELEMENT) continue
    const opening = node.loc.start.offset + 1
    const closing = node.loc.end.offset - node.tag.length - 1
    if ((offset >= opening && offset <= opening + node.tag.length) ||
        (!node.isSelfClosing && node.loc.source.endsWith('</' + node.tag + '>') && offset >= closing)) return 'tag'
    for (const prop of node.props) {
      if (prop.type !== NodeTypes.DIRECTIVE || !prop.forParseResult) continue
      const { source, value, key, index } = prop.forParseResult
      if (source && offset >= source.loc.start.offset && offset <= source.loc.end.offset) continue
      for (const alias of [value, key, index]) {
        if (alias?.type === NodeTypes.SIMPLE_EXPRESSION)
          locals.set(alias.content, { offset: alias.loc.start.offset, kind: 6 })
      }
    }
    if (node.props.some(prop => prop.type === NodeTypes.DIRECTIVE && prop.exp &&
        offset >= prop.exp.loc.start.offset && offset <= prop.exp.loc.end.offset)) return 'expression'
    return templateContext(node.children, offset, locals)
  }
}

function templateExpressions(descriptor: SFCDescriptor) {
  const expressions: string[] = []
  function visit(nodes: TemplateChildNode[]) {
    for (const node of nodes) {
      if (node.type === NodeTypes.INTERPOLATION) expressions.push(node.loc.source)
      if (node.type !== NodeTypes.ELEMENT) continue
      for (const prop of node.props) {
        if (prop.type === NodeTypes.DIRECTIVE && prop.exp) expressions.push(prop.exp.loc.source)
      }
      visit(node.children)
    }
  }
  visit(descriptor.template?.ast?.children ?? [])
  return expressions
}

function protectedBlocks(descriptor: SFCDescriptor) {
  return [descriptor.script, descriptor.scriptSetup, ...descriptor.customBlocks,
    descriptor.template?.lang && descriptor.template.lang !== 'html' ? descriptor.template : null,
    ...descriptor.styles.filter(block => !isCss(block))].filter(block => !!block)
}

let recent: { source: string; document: ReturnType<typeof analyzeComponent> } | undefined
export function vueDocument(text: string, cursor?: number) {
  // A partial opening tag can swallow </template> and the following script during completion.
  const before = cursor === undefined ? '' : text.slice(Math.max(0, cursor - 160), cursor)
  const repair = cursor !== undefined && /<[a-zA-Z][^<>]*$/.test(before) &&
    /^\s*<\/template\s*>/i.test(text.slice(cursor, cursor + 160))
  const source = repair ? text.slice(0, cursor) + ' />' + text.slice(cursor) : text
  if (recent?.source === source) return recent.document
  const document = analyzeComponent(source)
  recent = { source, document }
  return document
}

function analyzeComponent(text: string) {
  const { descriptor, errors } = parse(text, { ignoreEmpty: false })
  // The upstream compiler normally keeps hundreds of SFCs. No project cache is needed here.
  parseCache.clear()
  const { template, script, scriptSetup, styles } = descriptor
  const notices: Notice[] = errors.slice(0, 250).map(error => {
    const loc = 'loc' in error ? error.loc : undefined
    const offset = loc?.start.offset ?? 0
    const tag = 'code' in error && (error.code === ErrorCodes.X_MISSING_END_TAG || error.code === ErrorCodes.X_INVALID_END_TAG)
      ? /^<\/?([^\s/>]+)/.exec(text.slice(offset, offset + 160)) : null
    const start = tag ? offset + tag[0].length - tag[1].length : offset
    return { code: inside(template, offset) ? 'vue-template' : 'vue-structure',
      message: error.message, offset: start, length: tag ? tag[1].length : loc ? Math.max(1, loc.end.offset - offset) : 1 }
  })
  const bindings = new Map<string, Binding>()
  const components = new Map<string, Binding>()
  const imports: (Span & { source: string })[] = []
  for (const block of [script, scriptSetup]) {
    if (block) collectScript(block, bindings, components, imports, notices)
  }
  const inScript = (offset: number) => inside(script, offset) || inside(scriptSetup, offset)
  const context = (offset: number, locals: Map<string, Binding>) =>
    template?.ast && templateContext(template.ast.children, offset, locals)
  const protectedContent = protectedBlocks(descriptor)
  return {
    notices,
    cssAt(offset: number, inline: boolean) {
      return inline ? inside(template, offset) : styles.some(block => isCss(block) && inside(block, offset))
    },
    unformatted: ['script', ...protectedContent.map(block => block.type), 'pre', 'textarea'].join(','),
    checkFormat(result: string) {
      const parsed = parse(result, { ignoreEmpty: false })
      parseCache.clear()
      const after = protectedBlocks(parsed.descriptor)
      // HTML whitespace normalization can change string literals inside Vue expressions.
      const original = templateExpressions(descriptor)
      const formatted = templateExpressions(parsed.descriptor)
      if (parsed.errors.length || original.length !== formatted.length ||
          original.some((source, index) => source !== formatted[index]) ||
          after.length !== protectedContent.length ||
          protectedContent.some((block, index) => block.content !== after[index].content))
        throw Error('无法安全格式化此组件，已保留原文。')
    },
    data: {
      version: 1.1, globalAttributes: directives,
      tags: [...new Set(['template', 'script', 'style', 'slot', 'component', 'Transition', 'TransitionGroup',
        'KeepAlive', 'Teleport', 'Suspense', ...[...components.keys()].flatMap(name => [name, hyphenate(name)])])]
        .map(name => ({ name, attributes: [] })),
    },
    completion(offset: number) {
      const locals = new Map<string, Binding>()
      if (inScript(offset) || context(offset, locals) === 'expression') {
        return [...new Map([...bindings, ...locals])].map(([label, binding]) => ({ label, kind: binding.kind }))
      }
      if (styles.some(block => inside(block, offset)) || descriptor.customBlocks.some(block => inside(block, offset)))
        return []
    },
    definition(offset: number) {
      const specifier = imports.find(item => item.start <= offset && offset < item.end)
      if (specifier) return { source: specifier.source, offset: 0 }
      const locals = new Map<string, Binding>()
      const kind = context(offset, locals)
      if (!kind && !inScript(offset)) return
      const part = kind === 'tag' ? /[\w$-]/u : /[$\p{ID_Continue}]/u
      let from = offset, to = offset
      while (from > 0 && part.test(text[from - 1])) from--
      while (to < text.length && part.test(text[to])) to++
      const name = text.slice(from, to)
      if (kind === 'tag') return components.get(name) ?? components.get(camelize('-' + name))
      if (text[from - 1] === '.') return
      return locals.get(name) ?? bindings.get(name)
    },
  }
}
