import { parentPort, workerData } from 'node:worker_threads'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { opendirSync, readFileSync, realpathSync, statSync } from 'node:fs'

type Query = { id: number; root: string; path: string; prefix: string; stylesheet?: string }
type Variant = { name: string; values: string[]; hasDash: boolean }
type Design = {
  theme: { prefix?: string }
  getClassList(): [string, unknown][]
  getVariants(): Variant[]
  resolveThemeValue(key: string): string | undefined
}
const engine = join(workerData, 'node_modules', 'tailwindcss')
const tailwindImport = /@(?:import|reference)\s+["']tailwindcss(?:\/[\w.-]+)?["']/
const legacy = /@tailwind\s+(?:base|components|utilities)\b/
const configDirective = /@config\s+["']\.[^"']+["']\s*;?/
const configNames = ['js', 'cjs', 'mjs', 'ts', 'cts', 'mts'].map(extension => 'tailwind.config.' + extension)
const locations = ['', 'src', 'app', 'styles', 'src/styles', 'src/app', 'assets/css', 'src/assets', 'app/assets/css', 'resources/css']
const entries = ['app.css', 'main.css', 'index.css', 'globals.css', 'style.css', 'tailwind.css', 'input.css', 'styles.css', 'global.css']

// The engine validates @apply eagerly. Partially typed utility names must not invalidate the theme.
function themeSource(css: string) {
  return css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@apply\b[^;{}]*;?/g,
    value => value.startsWith('@apply') || value.startsWith('/*') ? '' : value)
}

function inside(root: string, path: string) {
  const child = relative(root, path)
  return !isAbsolute(child) && !/^\.\.(?:[\\/]|$)/.test(child)
}

function stamp(path: string) {
  const info = statSync(path, { throwIfNoEntry: false })
  return info?.isFile() ? info.mtimeMs + '/' + info.size : undefined
}

function workspace(input: Query) {
  const files = new Map<string, string | undefined>()
  const root = realpathSync.native(input.root)
  let budget = 1024 * 1024
  const folders = new Map<string, number | undefined>()
  function styles(directory: string) {
    const info = statSync(directory, { throwIfNoEntry: false })
    folders.set(directory, info?.mtimeMs)
    if (!info?.isDirectory() || !inside(root, realpathSync.native(directory))) return []
    const dir = opendirSync(directory)
    const css: string[] = []
    try {
      for (let count = 0; count < 256; count++) {
        const file = dir.readSync()
        if (!file) break
        if (file.isFile() && file.name.endsWith('.css') && !file.name.endsWith('.min.css')) css.push(file.name)
      }
    } finally { dir.closeSync() }
    return [...entries.filter(name => css.includes(name)), ...css.filter(name => !entries.includes(name))].slice(0, 20)
  }
  function read(path: string) {
    if (!inside(input.root, path)) return
    const version = stamp(path)
    files.set(path, version)
    if (!version) return
    if (input.stylesheet != null && input.path === path) return input.stylesheet
    const file = realpathSync.native(path)
    if (!inside(root, file)) return
    const size = statSync(file).size
    if (size > 262144 || size > budget) return
    budget -= size
    return readFileSync(file, 'utf8')
  }
  function locate() {
    for (let folder = dirname(input.path); inside(input.root, folder); folder = dirname(folder)) {
      const pkg = read(join(folder, 'package.json'))
      const config = configNames.map(name => join(folder, name)).find(path => read(path) != null)
      if (pkg != null || config || folder === input.root) {
        const entry = (file: string, css: string): { file: string; css: string; config?: string } | undefined => {
          if (tailwindImport.test(css)) return { file, css }
          const directive = css.match(configDirective)?.[0]
          if (directive) return { file, css: '@import "tailwindcss";' + directive }
        }
        const current = input.stylesheet && entry(input.path, input.stylesheet)
        if (current) return current
        for (const location of locations) {
          for (const name of styles(join(folder, location))) {
            const file = join(folder, location, name)
            const css = read(file)
            const result = css && entry(file, themeSource(css))
            if (result) return result
          }
        }
        if (config || /"tailwindcss"\s*:/.test(pkg ?? '') || legacy.test(input.stylesheet ?? ''))
          return { file: join(folder, 'tailwind.css'), css: '@import "tailwindcss";' +
            (config ? ' @config "./' + relative(folder, config) + '";' : ''), config }
        if (pkg != null) return
      }
      if (dirname(folder) === folder) break
    }
  }
  const entry = locate()
  let checked = Date.now()
  return {
    entry, read,
    valid(next: Query) {
      if (next.root !== input.root || dirname(next.path) !== dirname(input.path) ||
          next.stylesheet !== input.stylesheet || (input.stylesheet != null && next.path !== input.path)) return false
      for (const [file, version] of files)
        if (version !== undefined && version !== stamp(file)) return false
      if (Date.now() - checked > 2500) {
        checked = Date.now()
        for (const [path, version] of folders)
          if (statSync(path, { throwIfNoEntry: false })?.mtimeMs !== version) return false
        for (const [file, version] of files)
          if (version === undefined && stamp(file) !== undefined) return false
      }
      return true
    },
  }
}

// Support literal config objects without executing project code, require(), getters or plugins.
function literalConfig(source: string) {
  const { babelParse } = require('vue/compiler-sfc') as typeof import('vue/compiler-sfc')
  const program = babelParse(source, { sourceType: 'unambiguous', plugins: ['typescript'] }).program
  type Node = typeof program.body[number] | import('@babel/types').Node
  function value(node: Node | null, depth = 0): unknown {
    if (!node || depth > 16) return
    switch (node.type) {
      case 'StringLiteral': case 'BooleanLiteral': case 'NumericLiteral': return node.value
      case 'TSSatisfiesExpression': case 'TSAsExpression': return value(node.expression, depth + 1)
      case 'ArrayExpression': return node.elements.map(item => value(item, depth + 1)).filter(item => item !== undefined)
      case 'ObjectExpression': {
        const result: Record<string, unknown> = Object.create(null)
        for (const prop of node.properties) {
          if (prop.type !== 'ObjectProperty' || prop.computed) continue
          const key = prop.key.type === 'Identifier' ? prop.key.name :
            prop.key.type === 'StringLiteral' || prop.key.type === 'NumericLiteral' ? String(prop.key.value) : ''
          if (!key || ['__proto__', 'constructor', 'prototype'].includes(key)) continue
          const item = value(prop.value, depth + 1)
          if (item !== undefined) result[key] = item
        }
        return result
      }
    }
  }
  for (const line of program.body) {
    const expr = line.type === 'ExpressionStatement' && line.expression.type === 'AssignmentExpression' ? line.expression : null
    const left = expr?.left
    const node = line.type === 'ExportDefaultDeclaration' ? line.declaration :
      left?.type === 'MemberExpression' && left.object.type === 'Identifier' && left.object.name === 'module' &&
      left.property.type === 'Identifier' && left.property.name === 'exports' ? expr?.right : null
    if (!node) continue
    const config = value(node) as { theme?: object; prefix?: string } | undefined
    return { theme: config?.theme, prefix: typeof config?.prefix === 'string' ? config.prefix : '' }
  }
}

async function build(project: ReturnType<typeof workspace>) {
  const entry = project.entry
  if (!entry) return
  const tw = require(join(engine, 'dist', 'lib.js'))
  let imports = 0
  let prefix = ''
  const design: Design = await tw.__unstable__loadDesignSystem(entry.css, {
    base: dirname(entry.file),
    async loadStylesheet(id: string, base: string) {
      if (++imports > 32) throw Error('样式引用层级过多。')
      if (/^tailwindcss(?:\/(?:index|theme|preflight|utilities)(?:\.css)?)?$/.test(id)) {
        const file = join(engine, (id.split('/')[1] ?? 'index').replace(/\.css$/, '') + '.css')
        return { path: file, base, content: readFileSync(file, 'utf8') }
      }
      const file = resolve(base, id)
      const css = id.startsWith('.') && id.endsWith('.css') ? project.read(file) : undefined
      return { path: file, base: dirname(file), content: themeSource(css ?? '') }
    },
    async loadModule(id: string, base: string, kind: string) {
      const file = resolve(base, id)
      if (kind === 'config' && id.startsWith('.') && /\.[cm]?[jt]s$/.test(id)) {
        const config = literalConfig(project.read(file) ?? '')
        if (entry.config) prefix = config?.prefix ?? ''
        return { path: file, base, module: config?.theme ? { theme: config.theme } : {} }
      }
      return { path: file, base, module: () => {} }
    },
  })
  const names = design.getClassList().map(([name]) => prefix && name.startsWith('-') ? '-' + prefix + name.slice(1) : prefix + name)
  const variants = new Set<string>()
  for (const variant of design.getVariants()) {
    if (!variant.values.length) variants.add(variant.name + ':')
    for (const value of variant.values) variants.add(variant.name + (variant.hasDash ? '-' : '') + value + ':')
  }
  function detail(name: string) {
    const color = name.slice(prefix.length).match(/^(?:bg|text|border|ring|fill|from|via|to|outline|stroke|shadow)-([\w-]+)$/)?.[1]
    const value = color && design.resolveThemeValue('--color-' + color)
    return value ? value.slice(0, 72) : ''
  }
  return (token: string) => {
    const parts = token.split(':')
    const query = parts.pop() ?? ''
    const required = design.theme.prefix
    if (required && parts[0] !== required)
      return !parts.length && required.startsWith(query) ? [{ label: required + ':', detail: '前缀' }] : []
    const picks: { label: string; detail: string }[] = []
    for (const label of variants) {
      if (picks.length >= 24) break
      if (label.startsWith(query) && !parts.includes(label.slice(0, -1))) picks.push({ label, detail: '变体' })
    }
    for (const label of names) {
      if (label.startsWith(query) && (query || !label.startsWith('-'))) picks.push({ label, detail: detail(label) })
      if (picks.length >= 192) break
    }
    const exact = picks.findIndex(item => item.label === query)
    if (exact > 0) picks.unshift(...picks.splice(exact, 1))
    return picks
  }
}

async function create(input: Query) {
  const project = workspace(input)
  return { valid: project.valid, complete: await build(project) }
}

let active: Awaited<ReturnType<typeof create>> | undefined
let queue = Promise.resolve()
parentPort?.on('message', (input: Query) => {
  queue = queue.then(async () => {
    if (input.stylesheet) input.stylesheet = themeSource(input.stylesheet)
    if (!active?.valid(input)) active = await create(input)
    parentPort?.postMessage({ id: input.id, result: active.complete?.(input.prefix) ?? null })
  }).catch(error => {
    active = undefined
    parentPort?.postMessage({ id: input.id, error: String(error) })
  })
})
