export const toolchains = {
  cpp: { label: 'C/C++', tools: ['clangd', 'clang-format'] },
  web: { label: 'JavaScript / TypeScript', tools: ['node', 'typescript'] },
  python: { label: 'Python', tools: ['python'] },
  rust: { label: 'Rust', tools: ['cargo', 'rust-analyzer', 'rustfmt'] },
} as const

export type Toolchain = keyof typeof toolchains
export type Tool = typeof toolchains[Toolchain]['tools'][number]

type Language = {
  label: string
  extensions: string[]
  toolchain?: Toolchain
  syntax?: 'cpp' | 'javascript' | 'rust' | 'json' | 'markdown' | 'html' | 'css'
}
export const languages: Record<string, Language> = {
  c: { label: 'C', extensions: ['c'], toolchain: 'cpp', syntax: 'cpp' },
  cpp: { label: 'C++', extensions: ['h', 'cc', 'cpp', 'cxx', 'hpp', 'hh'], toolchain: 'cpp', syntax: 'cpp' },
  javascript: { label: 'JavaScript', extensions: ['js', 'jsx', 'mjs', 'cjs'], toolchain: 'web', syntax: 'javascript' },
  typescript: { label: 'TypeScript', extensions: ['ts', 'tsx', 'mts', 'cts'], toolchain: 'web', syntax: 'javascript' },
  python: { label: 'Python', extensions: ['py', 'pyi', 'pyw'], toolchain: 'python' },
  rust: { label: 'Rust', extensions: ['rs'], toolchain: 'rust', syntax: 'rust' },
  vue: { label: 'Vue', extensions: ['vue'] },
  html: { label: 'HTML', extensions: ['html', 'htm'], syntax: 'html' },
  css: { label: 'CSS', extensions: ['css'], syntax: 'css' },
  json: { label: 'JSON', extensions: ['json'], syntax: 'json' },
  markdown: { label: 'Markdown', extensions: ['md', 'markdown', 'mdown'], syntax: 'markdown' },
  toml: { label: 'TOML', extensions: ['toml'] },
  xml: { label: 'XML', extensions: ['xml'] },
  yaml: { label: 'YAML', extensions: ['yaml', 'yml'] },
  java: { label: 'Java', extensions: ['java'] },
  csharp: { label: 'C#', extensions: ['cs', 'csx'] },
  powershell: { label: 'PowerShell', extensions: ['ps1', 'psm1', 'psd1'] },
  ruby: { label: 'Ruby', extensions: ['rb'] },
  shell: { label: 'Shell', extensions: ['sh', 'bash', 'zsh'] },
  sql: { label: 'SQL', extensions: ['sql'] },
  text: { label: '纯文本', extensions: [] },
}
const byExtension = new Map<string, string>()
for (const [id, language] of Object.entries(languages)) {
  for (const extension of language.extensions) byExtension.set(extension, id)
}

export function languageOf(path?: string) {
  const suffix = path?.match(/\.([^.\\/]+)$/)?.[1]?.toLowerCase()
  return (suffix && byExtension.get(suffix)) || 'text'
}

type LanguageService = {
  provider: Tool
  formatter?: Tool | 'lsp'
  methods: readonly string[]
  arguments?: readonly string[]
  initializationOptions?: object
  settings?: object
}
const services: Partial<Record<Toolchain, LanguageService>> = {
  cpp: {
    provider: 'clangd', formatter: 'clang-format',
    methods: [
      'definition', 'implementation', 'references', 'hover', 'completion', 'signatureHelp',
      'semanticTokens', 'compilationStatus', 'inlayHints', 'prepareRename', 'renameSymbol',
      'codeActions', 'workspaceSymbols', 'indexCompilation', 'indexProgress', 'stopIndexing',
    ],
  },
}

export function serviceForGroup(group: string) {
  return Object.hasOwn(services, group) ? services[group as Toolchain] : undefined
}

export function serverFor(group: string, executable: string) {
  const service = serviceForGroup(group)
  if (!service) throw Error('未登记语言服务。')
  if (service.provider === 'clangd') return { kind: 'clangd' }
  const ids = Object.entries(languages).filter(([, language]) => language.toolchain === group)
    .flatMap(([id, language]) => language.extensions.map(extension => [extension, id]))
  return {
    kind: 'standard', id: service.provider, executable, languages: Object.fromEntries(ids),
    arguments: service.arguments, initializationOptions: service.initializationOptions, settings: service.settings,
  }
}

export function serviceFor(language: string, method?: string) {
  const group = languages[language]?.toolchain
  const service = group && services[group]
  if (method === 'formatDocument') return service?.formatter
  return service && (!method || method === 'syncDocument' || service.methods.includes(method)) ? service.provider : undefined
}

export function isCpp(language: string) {
  return languages[language]?.toolchain === 'cpp'
}

export const modeCatalog: Record<string, { file: string; parser: string }> = {
  python: { file: 'python', parser: 'python' },
  shell: { file: 'shell', parser: 'shell' },
  powershell: { file: 'powershell', parser: 'powerShell' },
  ruby: { file: 'ruby', parser: 'ruby' },
  java: { file: 'clike', parser: 'java' },
  csharp: { file: 'clike', parser: 'csharp' },
  sql: { file: 'sql', parser: 'standardSQL' },
  yaml: { file: 'yaml', parser: 'yaml' },
  xml: { file: 'xml', parser: 'xml' },
  toml: { file: 'toml', parser: 'toml' },
}
export const latestModeVersion = '6.5.5'
export type LanguageState = { disabled: string[]; packages: Record<string, string> }

export function languageGroup(language: string) {
  return languages[language]?.toolchain ?? language
}
