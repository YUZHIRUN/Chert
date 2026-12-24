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
  syntax?: 'cpp' | 'javascript' | 'rust' | 'json' | 'xml' | 'toml' | 'yaml' | 'python' | 'markdown' | 'html' | 'css' | 'vue'
}
export const languages: Record<string, Language> = {
  c: { label: 'C', extensions: ['c'], toolchain: 'cpp', syntax: 'cpp' },
  cpp: { label: 'C++', extensions: ['h', 'cc', 'cpp', 'cxx', 'hpp', 'hh'], toolchain: 'cpp', syntax: 'cpp' },
  javascript: { label: 'JavaScript', extensions: ['js', 'jsx', 'mjs', 'cjs'], toolchain: 'web', syntax: 'javascript' },
  typescript: { label: 'TypeScript', extensions: ['ts', 'tsx', 'mts', 'cts'], toolchain: 'web', syntax: 'javascript' },
  python: { label: 'Python', extensions: ['py', 'pyi', 'pyw'], toolchain: 'python', syntax: 'python' },
  rust: { label: 'Rust', extensions: ['rs'], toolchain: 'rust', syntax: 'rust' },
  vue: { label: 'Vue', extensions: ['vue'], syntax: 'vue' },
  html: { label: 'HTML', extensions: ['html', 'htm'], syntax: 'html' },
  css: { label: 'CSS', extensions: ['css'], syntax: 'css' },
  json: { label: 'JSON', extensions: ['json'], syntax: 'json' },
  markdown: { label: 'Markdown', extensions: ['md', 'markdown', 'mdown'], syntax: 'markdown' },
  toml: { label: 'TOML', extensions: ['toml'], syntax: 'toml' },
  xml: { label: 'XML', extensions: ['xml', 'arxml', 'xsd', 'xsl', 'xslt'], syntax: 'xml' },
  yaml: { label: 'YAML', extensions: ['yaml', 'yml'], syntax: 'yaml' },
  java: { label: 'Java', extensions: ['java'] },
  csharp: { label: 'C#', extensions: ['cs', 'csx'] },
  powershell: { label: 'PowerShell', extensions: ['ps1', 'psm1', 'psd1'] },
  ruby: { label: 'Ruby', extensions: ['rb'] },
  shell: { label: 'Shell', extensions: ['sh', 'bash', 'zsh'] },
  sql: { label: 'SQL', extensions: ['sql'] },
  swift: { label: 'Swift', extensions: ['swift'] },
  php: { label: 'PHP', extensions: ['php', 'phtml'] },
  dockerfile: { label: 'Dockerfile', extensions: ['dockerfile', 'containerfile'] },
  make: { label: 'Makefile', extensions: ['mk', 'mak'] },
  text: { label: '纯文本', extensions: [] },
}
const byExtension = new Map<string, string>()
for (const [id, language] of Object.entries(languages)) {
  for (const extension of language.extensions) byExtension.set(extension, id)
}

export function languageOf(path?: string) {
  const file = path?.split(/[\\/]/).pop() ?? ''
  const suffix = file.match(/\.([^.]+)$/)?.[1]?.toLowerCase()
  if (suffix && byExtension.has(suffix)) return byExtension.get(suffix) ?? 'text'
  if (/^(?:dockerfile|containerfile)(?:\..+)?$/i.test(file)) return 'dockerfile'
  if (/^(?:gnu|bsd)?makefile(?:\..+)?$/i.test(file)) return 'make'
  if (/^\.(?:bashrc|bash_profile|profile)$/.test(file)) return 'shell'
  if (/^(?:Gemfile|Rakefile)$/.test(file)) return 'ruby'
  return 'text'
}

const assistance = ['定义跳转', '自动补全', '签名提示', '查找引用', '跨文件重命名', '实时诊断']
const markupPack = { tool: 'web-markup', license: 'MIT', version: '1.0.0', size: '0.93 MiB',
  source: 'npm · VS Code HTML 5.6.2 / CSS 6.3.10 · HTMLHint 1.9.2' } as const
export const supportCatalog = {
  yaml: { tool: 'yaml-language-server', license: 'MIT / ISC / BSD-3-Clause', name: 'YAML Language Server', version: '2.0.0', size: '4.13 MiB',
    source: 'npm · Red Hat YAML Language Server',
    capabilities: ['键名与值补全', '实时诊断', '本地 JSON Schema', '文档格式化'] },
  xml: { tool: 'xml-tools', license: 'MIT / ISC / W3C', name: 'XML Tools', version: '1.0.0', size: '382 KiB',
    source: 'Saxes 6.0.0 · xmllint-wasm 5.3.0 · xml-formatter 3.7.1',
    capabilities: ['标签与属性补全', '实时诊断', '本地 XSD 校验', '文档格式化'] },
  jsonService: { tool: 'vscode-json', license: 'MIT', name: 'VS Code JSON', version: '5.6.4', size: '249 KiB',
    source: 'npm · vscode-json-languageservice', capabilities: ['键名与值补全', '实时诊断', '本地 JSON Schema'] },
  tailwind: { tool: 'tailwindcss', license: 'MIT', name: 'Tailwind CSS', version: '4.3.5', size: '186 KiB',
    source: 'npm · tailwindcss', capabilities: ['类名补全', '响应式与状态变体', '自定义主题'] },
  vueTypes: { tool: 'vue-language-tools', license: 'MIT / Apache-2.0 / ISC / BSD-2-Clause / BSD-3-Clause', name: 'Vue Language Tools', version: '3.4.4', size: '5.68 MiB',
    source: 'npm · Vue Language Tools / Volar · TypeScript 5.9.3', capabilities: ['跨文件类型分析', '成员补全', '路径别名', '脚本格式化'] },
  vue: { ...markupPack, name: 'Vue', capabilities: ['组件跳转', '模板与脚本补全', '分区诊断', '颜色预览', '模板与样式格式化'] },
  html: { ...markupPack, name: 'HTML', capabilities: ['标签与属性补全', '结构诊断', '内嵌 CSS', '文档格式化'] },
  css: { ...markupPack, name: 'CSS', capabilities: ['属性与值补全', '颜色预览', '实时诊断', '文档格式化'] },
  rust: { tool: 'rust-analyzer', license: 'MIT OR Apache-2.0', name: 'rust-analyzer', version: '0.3.3154-standalone',
    capabilities: [...assistance, '语义着色', '行内提示', '快速修复', '文档格式化'],
    source: 'GitHub · rust-lang/rust-analyzer', size: '17.5 MiB' },
  web: { tool: 'typescript-language-server', license: 'Apache-2.0', name: 'TypeScript Language Server', version: '4.4.1',
    capabilities: [...assistance, '文档格式化'], source: 'npm · typescript-language-server + typescript 5.9.3', size: '4.7 MiB' },
  python: { tool: 'pyright', license: 'MIT', name: 'Pyright', version: '1.1.414', capabilities: assistance, source: 'npm · pyright', size: '4.1 MiB' },
  pythonFormat: { tool: 'ruff', license: 'MIT', name: 'Ruff', version: '0.17.8', capabilities: ['文档格式化'], source: 'PyPI · ruff', size: '10 MiB' },
  toml: { tool: 'taplo', license: 'MIT', name: 'Taplo', version: '0.10.0', capabilities: ['键名与值补全', '实时诊断', '文档格式化'], source: 'GitHub · tamasfe/taplo', size: '4.9 MiB' },
  json: { tool: 'prettier', license: 'MIT', name: 'Prettier', version: '3.10.3', capabilities: ['文档格式化'], source: 'npm · prettier', size: '3.2 MiB' },
  markdown: { tool: 'prettier', license: 'MIT', name: 'Prettier', version: '3.10.3', capabilities: ['源码格式化'], source: 'npm · prettier', size: '3.2 MiB' },
} as const
export type SupportGroup = keyof typeof supportCatalog

export const coreLanguages = ['cpp', 'json', 'markdown']

// A language owns its services. Embedded syntax dependencies can be shared without installing another language.
const javascriptModules = ['@lezer/javascript', '@codemirror/lang-javascript']
const cssModules = ['@lezer/css', '@codemirror/lang-css']
const htmlModules = [...javascriptModules, ...cssModules, '@lezer/html', '@codemirror/lang-html']
export const localParsers = {
  shell: 'bash', powershell: 'powershell', ruby: 'ruby', php: 'php', sql: 'sql',
  java: 'java', csharp: 'csharp', swift: 'swift', dockerfile: 'dockerfile', make: 'make',
} as const

export type LocalLanguage = keyof typeof localParsers
export function isLocalLanguage(id: string): id is LocalLanguage {
  return Object.hasOwn(localParsers, id)
}

export const languageBundles: Record<string, { modules: string[]; tools: SupportGroup[] }> = {
  ...Object.fromEntries(Object.keys(localParsers).map(id => [id, { modules: [], tools: [] }])),
  web: { modules: javascriptModules, tools: ['web'] },
  python: { modules: ['@lezer/python', '@codemirror/lang-python'], tools: ['python', 'pythonFormat'] },
  rust: { modules: ['@lezer/rust', '@codemirror/lang-rust'], tools: ['rust'] },
  css: { modules: cssModules, tools: ['css'] },
  html: { modules: htmlModules, tools: ['html'] },
  vue: { modules: [...htmlModules, '@codemirror/lang-vue'], tools: ['vue', 'vueTypes'] },
  xml: { modules: ['@lezer/xml', '@codemirror/lang-xml'], tools: ['xml'] },
  yaml: { modules: ['@lezer/yaml', '@codemirror/lang-yaml'], tools: ['yaml'] },
  toml: { modules: ['lezer-toml'], tools: ['toml'] },
}

export function bundleFor(id: string) {
  return Object.hasOwn(languageBundles, id) ? languageBundles[id] : undefined
}

export type Provider = 'tree-sitter' | 'yaml-language-server' | 'xml-tools' | 'vscode-json' | 'vue-sfc' | 'vscode-html' | 'vscode-css' | 'rust-analyzer' | 'clangd' | 'taplo' | 'typescript-language-server' | 'pyright'

type LanguageService = {
  provider: Provider
  formatter?: Tool | 'lsp' | 'ruff'
  methods: readonly string[]
  arguments?: readonly string[]
  initializationOptions?: object
  settings?: object
}
const navigation = [
  'definition', 'references', 'hover', 'completion', 'signatureHelp', 'prepareRename', 'renameSymbol',
]
export function analysisLimit(language: string) {
  if (isLocalLanguage(language) || language === 'yaml') return 256 * 1024
  return (language === 'xml' ? 4 : 2) * 1024 * 1024
}
export function limitMessage(language: string) {
  return '文档超过 ' + analysisLimit(language).toLocaleString('en-US') + ' 个字符，已暂停智能分析。'
}

export function servicePackage(group: string) {
  return group === 'json' ? 'jsonService' : group
}

export function isDataDocument(language: string): language is 'xml' | 'json' | 'yaml' {
  return language === 'xml' || language === 'json' || language === 'yaml'
}

export function usesWorker(language: string): language is LocalLanguage | 'html' | 'css' | 'vue' | 'xml' | 'json' | 'yaml' {
  return isLocalLanguage(language) || language === 'html' || language === 'css' || language === 'vue' || isDataDocument(language)
}

const services: Record<string, LanguageService> = {
  ...Object.fromEntries(Object.keys(localParsers).map(id => [id, {
    provider: 'tree-sitter',
    methods: id === 'dockerfile' ? ['completion'] : ['completion', 'definition'],
    formatter: id === 'shell' || id === 'sql' ? 'lsp' : undefined,
  } satisfies LanguageService])),
  yaml: { provider: 'yaml-language-server', formatter: 'lsp', methods: ['completion'] },
  xml: { provider: 'xml-tools', formatter: 'lsp', methods: ['completion'] },
  json: { provider: 'vscode-json', methods: ['completion'] },
  vue: { provider: 'vue-sfc', formatter: 'lsp', methods: ['completion', 'definition'] },
  html: { provider: 'vscode-html', formatter: 'lsp', methods: ['completion'] },
  css: { provider: 'vscode-css', formatter: 'lsp', methods: ['completion'] },
  rust: {
    provider: 'rust-analyzer', formatter: 'lsp',
    methods: [...navigation, 'implementation', 'semanticTokens', 'inlayHints', 'codeActions', 'workspaceSymbols'],
  },
  web: {
    provider: 'typescript-language-server', formatter: 'lsp', methods: navigation,
  },
  python: {
    provider: 'pyright', formatter: 'ruff', methods: navigation,
  },
  toml: {
    provider: 'taplo', formatter: 'lsp', methods: ['completion'], arguments: ['lsp', 'stdio'],
    settings: { evenBetterToml: { schema: { enabled: false, catalogs: [] } } },
  },
  cpp: {
    provider: 'clangd', formatter: 'clang-format',
    methods: [
      'definition', 'implementation', 'references', 'hover', 'completion', 'signatureHelp',
      'semanticTokens', 'compilationStatus', 'inlayHints', 'prepareRename', 'renameSymbol',
      'codeActions', 'workspaceSymbols', 'indexCompilation', 'indexProgress', 'stopIndexing',
    ],
  },
}

export function policyGeneration(generation = 0, enabled = false) {
  // A policy change restarts the server. Reject diagnostics from the previous session.
  return generation * 2 + Number(enabled)
}

export function serviceForGroup(group: string) {
  return Object.hasOwn(services, group) ? services[group] : undefined
}

export function serverFor(group: string, executable: string) {
  const service = serviceForGroup(group)
  if (!service) throw Error('未登记语言服务。')
  if (service.provider === 'clangd') return { kind: 'clangd' }
  const ids = Object.entries(languages).filter(([id]) => languageGroup(id) === group)
    .flatMap(([id, language]) => language.extensions.map(extension =>
      [extension, extension === 'jsx' || extension === 'tsx' ? id + 'react' : id]))
  return {
    kind: 'standard', id: service.provider, executable, languages: Object.fromEntries(ids),
    arguments: service.arguments, initializationOptions: service.initializationOptions, settings: service.settings,
  }
}

export function serviceFor(language: string, method?: string) {
  const group = languageGroup(language)
  if (method === 'formatDocument' && (group === 'json' || group === 'markdown')) return 'prettier'
  const service = serviceForGroup(group)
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
}
export const latestModeVersion = '6.5.5'
export type LanguageState = { disabled: string[]; packages: Record<string, string> }

export function languageGroup(language: string) {
  return languages[language]?.toolchain ?? language
}
