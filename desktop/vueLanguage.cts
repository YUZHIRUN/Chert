import type * as TS from 'typescript'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { statSync } from 'node:fs'
import { parse, parseCache } from 'vue/compiler-sfc'

type Input = { path: string; root: string; text: string; documents: Record<string, string> }
type Settings = { tabSize: number; insertSpaces: boolean }
const slash = (path: string) => path.replaceAll('\\', '/')
const modified = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs
const key = (file: string) => process.platform === 'win32' ? slash(file).toLowerCase() : slash(file)

function staticAliases(ts: typeof TS, path: string, options: TS.CompilerOptions) {
  const source = ts.sys.readFile(path)
  if (!source) return
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  const statement = file.statements.find(ts.isExportAssignment)
  const expression = statement?.expression
  const config = expression && ts.isCallExpression(expression) ? expression.arguments[0] : expression
  function field(parent: TS.Expression | undefined, name: string) {
    if (parent && ts.isObjectLiteralExpression(parent)) {
      for (const prop of parent.properties)
        if (ts.isPropertyAssignment(prop) && prop.name.getText(file) === name) return prop.initializer
    }
  }
  const aliases = field(field(config, 'resolve'), 'alias')
  if (!aliases || !ts.isObjectLiteralExpression(aliases)) return
  const directory = dirname(path)
  const paths = options.paths ??= {}
  // Read literal Vite aliases without importing the project's executable config.
  for (const entry of aliases.properties) {
    if (!ts.isPropertyAssignment(entry) || !(ts.isStringLiteral(entry.name) || ts.isIdentifier(entry.name))) continue
    let node = entry.initializer
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'fileURLToPath' && node.arguments[0])
      node = node.arguments[0]
    let target
    if (ts.isNewExpression(node) && node.expression.getText(file) === 'URL' && node.arguments?.[0] &&
        ts.isStringLiteral(node.arguments[0]) && node.arguments[1]?.getText(file) === 'import.meta.url')
      target = node.arguments[0].text
    else if (ts.isCallExpression(node) && /^(?:path\.)?(?:resolve|join)$/.test(node.expression.getText(file)) &&
        node.arguments[0]?.getText(file) === '__dirname' && node.arguments[1] &&
        node.arguments.length === 2 && ts.isStringLiteral(node.arguments[1])) target = node.arguments[1].text
    else if (ts.isStringLiteral(node)) target = node.text
    if (!target || /^[\w-]+:\/\//.test(target)) continue
    const alias = entry.name.text.replace(/\/$/, '')
    const location = slash(resolve(directory, target))
    paths[alias] ??= [location]
    paths[alias + '/*'] ??= [location + '/*']
  }
}

function configuration(ts: typeof TS, file: string, root: string) {
  const directory = dirname(file)
  const watched = new Map<string, number | undefined>()
  const track = (path: string) => {
    const stamp = modified(path)
    watched.set(path, stamp)
    return stamp != null
  }
  const host: TS.ParseConfigFileHost = {
    ...ts.sys,
    readFile(path) {
      track(path)
      return ts.sys.readFile(path)
    },
    onUnRecoverableConfigFileDiagnostic(error) {
      throw Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
    },
  }
  const seen = new Set<string>()
  function read(path: string): TS.ParsedCommandLine | undefined {
    if (seen.has(path) || seen.size >= 24) return
    seen.add(path)
    const settings = ts.getParsedCommandLineOfConfigFile(path, {}, host, undefined, undefined, [
      { extension: '.vue', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred },
    ])
    if (!settings) return
    for (const ref of settings.projectReferences ?? []) {
      const target = ts.resolveProjectReferencePath(ref)
      if (!track(target)) continue
      const child = read(target)
      if (child?.fileNames.some(name => key(name) === key(file))) return child
    }
    return settings
  }
  let parsed, vite, configDirectory = directory
  for (let folder = directory; ; folder = dirname(folder)) {
    vite ??= ['ts', 'js', 'mts', 'mjs'].map(ext => slash(join(folder, 'vite.config.' + ext))).find(track)
    const config = ['tsconfig.json', 'jsconfig.json'].map(name => slash(join(folder, name))).find(track)
    if (config) {
      configDirectory = folder
      parsed = read(config)
      break
    }
    if (key(folder) === key(root) || dirname(folder) === folder) break
  }
  const options: TS.CompilerOptions = {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve, allowJs: true, ...parsed?.options,
    // This host supplies only the active file and its dependency graph. Composite build checks require every root.
    allowNonTsExtensions: true, noEmit: true, composite: false, skipLibCheck: true, plugins: [],
  } as TS.CompilerOptions
  // Do not load config scripts or vueCompilerOptions.plugins from the workspace.
  if (vite) staticAliases(ts, vite, options)
  const vue = parsed?.raw?.vueCompilerOptions
  const members = new Set(parsed?.fileNames.filter(name => name.endsWith('.vue')).map(key))
  const accepted = new Set([key(file)])
  function valid(next: string) {
    if ([...watched].some(([path, stamp]) => modified(path) !== stamp)) return false
    if (accepted.has(key(next))) return true
    if (accepted.size >= 8 || !members.has(key(next))) return false
    for (let folder = dirname(next); key(folder) !== key(configDirectory); folder = dirname(folder)) {
      if (dirname(folder) === folder || ['tsconfig.json', 'jsconfig.json', 'vite.config.ts', 'vite.config.js',
        'vite.config.mts', 'vite.config.mjs'].some(name => track(join(folder, name)))) return false
    }
    accepted.add(key(next))
    return true
  }
  return {
    options, strict: vue?.strictTemplates === true, target: typeof vue?.target === 'number' ? vue.target : undefined,
    ambient: parsed?.fileNames.filter(name => /\.d\.[cm]?ts$/.test(name)) ?? [],
    valid,
  }
}

function createProject(folder: string, input: Input) {
  const load = createRequire(join(folder, 'package.json'))
  const ts: typeof TS = load('typescript')
  const core = load('@vue/language-core')
  const volar = load('@volar/typescript')
  const plugin = load('@vue/typescript-plugin/lib/common')
  const root = slash(input.root)
  const config = configuration(ts, slash(input.path), root)
  const vueOptions = core.getDefaultCompilerOptions(config.target, 'vue', config.strict)
  const vue = core.createVueLanguagePlugin(ts, config.options, vueOptions, (name: string) => name)
  const scripts = new core.FileMap(ts.sys.useCaseSensitiveFileNames)
  const snapshots = new Map<string, { snapshot: TS.IScriptSnapshot; version: number; stamp?: number }>()
  let active = '', revision = 0
  let open = new Map<string, string>()
  const snapshot = (file: string) => {
    const name = key(file)
    const current = snapshots.get(name)
    if (current) return current
    const buffer = open.get(name)
    const text = buffer ?? ts.sys.readFile(file)
    if (text == null) return
    const next = { snapshot: ts.ScriptSnapshot.fromString(text), version: revision,
      stamp: buffer == null && !name.includes('/node_modules/') ? modified(file) : undefined }
    snapshots.set(name, next)
    return next
  }
  const language = core.createLanguage([vue, { getLanguageId: volar.resolveFileLanguageId }], scripts, (name: string) => {
    const source = snapshot(name)
    if (source) language.scripts.set(name, source.snapshot)
    else language.scripts.delete(name)
  })
  const cache = ts.createModuleResolutionCache(root, key, config.options)
  const host: TS.LanguageServiceHost = {
    ...ts.sys, useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCurrentDirectory: () => root, getCompilationSettings: () => config.options,
    getScriptFileNames: () => [active, ...config.ambient],
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getProjectVersion: () => String(revision),
    getScriptSnapshot: name => snapshot(name)?.snapshot,
    getScriptVersion: name => String(snapshot(name)?.version ?? ''),
    fileExists: name => open.has(key(name)) || ts.sys.fileExists(name),
    getScriptKind: file => /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.jsx$/i.test(file) ? ts.ScriptKind.JSX :
      /\.[cm]?js$/i.test(file) ? ts.ScriptKind.JS : /\.json$/i.test(file) ? ts.ScriptKind.JSON : ts.ScriptKind.TS,
    // Volar decorates the host resolver to support .vue imports, including paths mapped by tsconfig.
    resolveModuleNameLiterals: (imports, from, reference, options, containing) => imports.map(item =>
      ts.resolveModuleName(item.text, from, options, host, cache, reference, ts.getModeForUsageLocation(containing, item, options))),
  }
  volar.decorateLanguageServiceHost(ts, language, host)
  const original = ts.createLanguageService(host)
  const adapter = volar.createProxyLanguageService(plugin.preprocessLanguageService(ts, original, () => language))
  adapter.initialize(language)
  const service: TS.LanguageService = plugin.postprocessLanguageService(ts, language, adapter.proxy, vueOptions, (name: string) => name)
  const resolveImport = load('@volar/typescript/lib/resolveModuleName').createResolveModuleName(
    ts, ts.sys.getFileSize, ts.sys, [vue], (file: string) => language.scripts.get(file))
  return {
    valid(next: Input) {
      return key(next.root) === key(root) && config.valid(slash(next.path))
    },
    update(next: Input) {
      const buffers = new Map(Object.entries(next.documents).map(([path, value]) => [key(path), value]))
      buffers.set(key(next.path), next.text)
      let changed = active !== slash(next.path)
      for (const [file, entry] of snapshots) {
        if (buffers.get(file) !== open.get(file) || (entry.stamp != null && modified(file) !== entry.stamp)) {
          snapshots.delete(file)
          changed = true
        }
      }
      open = buffers
      active = slash(next.path)
      if (changed) revision++
    },
    diagnostics() {
      const result = []
      for (const item of service.getSemanticDiagnostics(active)) {
        if (item.start == null || item.file && key(item.file.fileName) !== key(active)) continue
        const message = ts.flattenDiagnosticMessageText(item.messageText, '\n')
        if (message.includes('__VLS_')) continue
        result.push({ offset: item.start, length: item.length || 1, message, code: 'TS' + item.code,
          severity: item.category === ts.DiagnosticCategory.Error ? 1 : 2 })
        if (result.length >= 250) break
      }
      return result
    },
    complete(offset: number) {
      const result = service.getCompletionsAtPosition(active, offset, { includeCompletionsForModuleExports: false })
      const kinds: Record<string, number> = { method: 2, function: 3, property: 10, class: 7, interface: 8, keyword: 14, const: 21 }
      return result?.entries.filter(entry => !entry.name.startsWith('__VLS_') && !entry.hasAction)
        .map(entry => ({ label: entry.name, kind: kinds[entry.kind] ?? 6, sortText: entry.sortText }))
    },
    definition(offset: number, source?: string) {
      if (source && !source.startsWith('/') && !source.includes(':')) {
        for (const specifier of [source, source + '.vue', source + '/index.vue']) {
          const file = resolveImport(specifier, active, config.options).resolvedModule?.resolvedFileName
          if (file && !file.includes('/node_modules/')) return { path: file, line: 0, column: 0 }
        }
      }
      for (const target of service.getDefinitionAtPosition(active, offset) ?? []) {
        if (target.name.startsWith('__VLS_') || target.fileName.includes('/node_modules/')) continue
        const location = snapshot(target.fileName)?.snapshot
        if (!location) continue
        const prefix = location.getText(0, target.textSpan.start)
        const lines = prefix.split('\n')
        return { path: target.fileName, line: lines.length - 1, column: lines.at(-1)?.length ?? 0 }
      }
    },
    dispose() {
      original.dispose()
      volar.disposeGeneratedCode(scripts)
    },
  }
}

let project: ReturnType<typeof createProject> | undefined
export function vueProject(folder: string, input: Input) {
  if (!project?.valid(input)) {
    project?.dispose()
    project = undefined
    project = createProject(folder, input)
  }
  project.update(input)
  return project
}

export async function formatScripts(folder: string, path: string, text: string, settings: Settings) {
  const load = createRequire(join(folder, 'package.json'))
  const ts: typeof TS = load('typescript')
  const core = load('@vue/language-core')
  const { URI } = load('vscode-uri')
  const language = core.createLanguage([core.createVueLanguagePlugin(ts, {}, core.getDefaultCompilerOptions(),
    (uri: { fsPath: string }) => uri.fsPath)], new Map(), () => {})
  const uri = URI.file(path)
  const source = language.scripts.set(uri, ts.ScriptSnapshot.fromString(text))
  const service = load('@volar/language-service').createLanguageService(language, [
    load('@vue/language-service/lib/plugins/vue-format-per-block').create(),
    load('volar-service-typescript/lib/plugins/syntactic').create(ts),
  ], { workspaceFolders: [URI.file(dirname(path))] }, {})
  try {
    const edits = await service.getDocumentFormattingEdits(uri, settings, undefined, undefined)
    if (!edits?.length) return text
    const { TextDocument } = load('vscode-languageserver-textdocument')
    const formatted = TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vue', 1, text), edits)
    const before = parse(text, { ignoreEmpty: false }).descriptor
    const after = parse(formatted, { ignoreEmpty: false })
    if (after.errors.length) throw Error('格式化后组件结构无效，已保留原文。')
    // The formatter also sees embedded TypeScript inside template expressions. Only take script edits.
    const changes = []
    for (const name of ['script', 'scriptSetup'] as const) {
      const block = before[name]
      if (!block || block.src || !['ts', 'js', 'tsx', 'jsx'].includes(block.lang ?? 'js')) continue
      const next = after.descriptor[name]
      if (!next) throw Error('格式化后脚本区块丢失，已保留原文。')
      changes.push({ from: block.loc.start.offset, to: block.loc.end.offset, value: next.content })
    }
    for (const { from, to, value } of changes.sort((a, b) => b.from - a.from))
      text = text.slice(0, from) + value + text.slice(to)
    return text
  } finally {
    parseCache.clear()
    service.dispose()
    if (source) language.scripts.delete(uri)
  }
}
