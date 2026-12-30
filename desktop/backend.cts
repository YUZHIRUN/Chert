import { verifyLocal } from './localAssets.cjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { coreExecutable } from './coreProcess.cjs'
import { languageState, localDirectory } from './languagePacks.cjs'
import { dataChannels, localChannel, runMarkup } from './webTools.cjs'
import { markupBinding, supportServer } from './languageSupport.cjs'
import { clangdPath, selectedRustTool } from './languageTools.cjs'
import { isDataDocument, isLocalLanguage, usesWorker, analysisLimit, limitMessage, languageOf, languageGroup, serviceFor, serviceForGroup, serverFor, policyGeneration, type Provider } from './languages.js'

export { coreExecutable }
type SearchBatch = { matches: unknown[] } | { paths: string[]; truncated: boolean }

type LanguageEvent = { event: 'diagnostics' | 'languageRefresh' | 'inactiveRegions' }

function launch(onLanguageEvent: (packet: LanguageEvent) => void) {
  // Inheriting stderr on Windows can delay the first file service response by over a second.
  const child = process.platform === 'win32'
    ? spawn(coreExecutable, [], { windowsHide: true, stdio: 'pipe' })
    : spawn(coreExecutable, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  if (child.stderr) {
    child.stderr.on('error', error => console.error('无法读取文件服务日志', error))
    child.stderr.pipe(process.stderr, { end: false })
  }
  const pending = new Map<
    number,
    {
      resolve: (result: unknown) => void
      reject: (error: Error) => void
      onSearchBatch?: (batch: SearchBatch) => void
    }
  >()
  let failure: Error | undefined
  const rejectAll = (error: Error) => {
    // The process can exit before the renderer issues its first request.
    failure ??= error
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  child.on('error', rejectAll)
  child.stdin.on('error', rejectAll)
  child.once('close', () => {
    rejectAll(new Error('文件服务已退出，请重新打开工作台。'))
  })
  const output = createInterface({ input: child.stdout })
  output.on('line', (line) => {
    try {
      const response = JSON.parse(line)
      if (response.event === 'diagnostics' || response.event === 'languageRefresh' || response.event === 'inactiveRegions') {
        onLanguageEvent(response)
        return
      }
      const request = pending.get(response.id)
      if (!request) return
      if (response.event === 'searchBatch') {
        if (Array.isArray(response.matches)) request.onSearchBatch?.({ matches: response.matches })
        else if (Array.isArray(response.paths) && typeof response.truncated === 'boolean')
          request.onSearchBatch?.({ paths: response.paths, truncated: response.truncated })
        else throw new Error('搜索结果批次无效。')
        return
      }
      pending.delete(response.id)
      if (response.error) request.reject(new Error(response.error))
      else request.resolve(response.value)
    } catch {
      rejectAll(new Error('文件服务返回了无效的数据。'))
    }
  })
  return { child, pending, get failure() { return failure } }
}
export class Backend {
  private current?: ReturnType<typeof launch>
  private serial = 0
  private closed = false
  checkLanguage!: (path: string) => void

  constructor(public onLanguageEvent?: (packet: LanguageEvent) => void) {}

  start() {
    if (!this.closed) this.current ??= launch(packet => this.onLanguageEvent?.(packet))
    return this.current
  }

  stopLanguages(provider: Provider) {
    if (provider === 'tree-sitter') {
      localChannel.stop()
      return Promise.resolve()
    }
    if (provider === 'xml-tools' || provider === 'vscode-json' || provider === 'vscode-html' || provider === 'vscode-css' || provider === 'vue-sfc') return Promise.resolve()
    return this.current ? this.request('stopLanguageServices', { provider }) : Promise.resolve()
  }

  async requestLanguage(method: string, data: Record<string, unknown> & { path: string }) {
    this.checkLanguage(data.path)
    const language = method === 'workspaceSymbols' ? String(data.language ?? 'cpp') : languageOf(data.path)
    const group = languageGroup(language)
    const provider = serviceForGroup(group)?.provider
    const operation = serviceFor(language, method)
    if (!provider || (operation !== provider && operation !== 'lsp'))
      throw Error('当前文件尚不支持此语言服务操作。')
    if (usesWorker(language)) {
      const bindingFor = () => {
        if (!isLocalLanguage(language)) return markupBinding(language)
        const state = languageState()
        if (!state.grammars.includes(language) || state.disabled.includes(language)) throw Error('语言包未启用。')
        return { folder: localDirectory(), generation: 0, tailwind: false, vue: undefined,
          verify: () => verifyLocal(localDirectory(), 'web-tree-sitter') }
      }
      const binding = bindingFor()
      const text = (data.documents as Record<string, string>)?.[data.path]
      if (typeof text !== 'string') throw Error('未收到文档内容。')
      if (text.length > analysisLimit(language)) throw Error(limitMessage(language))
      const run = isLocalLanguage(language) ? localChannel.run : isDataDocument(language) ? dataChannels[language].run : runMarkup
      const result = await run(binding, { language, text, method, tailwind: binding.tailwind, line: data.line,
        dirty: (data.compilation as { dirty?: boolean })?.dirty,
        path: data.path, root: data.root, documents: binding.vue ? data.documents : undefined,
        column: data.column, options: data.language_edit })
      this.checkLanguage(data.path)
      if (binding.generation !== bindingFor().generation) throw Error('语言工具已切换。')
      if (method === 'syncDocument') {
        const packet = {
          event: 'diagnostics' as const, provider, path: data.path, root: data.root,
          compilation: { generation: binding.generation },
          revision: (data.diagnosticRevisions as Record<string, number>)?.[data.path],
          items: (result as { items: unknown[] }).items,
        }
        this.onLanguageEvent?.(packet)
      }
      return result
    }
    if (provider === 'clangd' && languageState().disabled.includes(group)) throw Error('语言服务已停用。')
    const managed = provider === 'clangd' ? undefined : await supportServer(group)
    const executable = managed ? managed.executable : await clangdPath()
    if (!executable) throw Error('未找到语言服务器 ' + provider + '，请在语言工具中选择。')
    // Executables and arguments are resolved in the main process, never supplied by the renderer.
    const options = data.compilation as { database?: string; generation?: number; cargoCheck?: boolean; tomlSchema?: boolean } | undefined
    const generation = provider === 'rust-analyzer'
      ? policyGeneration(managed?.generation, options?.cargoCheck === true)
      : provider === 'taplo' ? policyGeneration(managed?.generation, options?.tomlSchema === true) : managed?.generation
    const server = { ...serverFor(group, executable), ...managed?.options }
    if (provider === 'taplo' && options?.tomlSchema)
      server.settings = { evenBetterToml: { schema: { enabled: true, catalogs: [] } } }
    if (provider === 'rust-analyzer') {
      Object.assign(server, {
        cargo: selectedRustTool('cargo'), rustfmt: selectedRustTool('rustfmt'),
        initializationOptions: {
          cachePriming: { enable: false }, numThreads: 2, lru: { capacity: 64 },
          cargo: { allTargets: false, buildScripts: { enable: false } }, procMacro: { enable: false },
          workspace: { symbol: { search: { kind: 'all_symbols', scope: 'workspace' } } },
          checkOnSave: options?.cargoCheck === true,
          check: { command: 'check', workspace: false, allTargets: false, extraArgs: ['--offline', '--jobs', '2'] },
          inlayHints: { chainingHints: { enable: false }, closingBraceHints: { enable: false } },
        },
      })
    }
    this.checkLanguage(data.path)
    return this.request(method, {
      ...data, server,
      compilation: provider === 'clangd'
        ? { database: options?.database, generation: options?.generation, clangd: executable }
        : { generation },
    })
  }

  request(
    method: string,
    data: Record<string, unknown> = {},
    onSearchBatch?: (batch: SearchBatch) => void,
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('窗口已关闭。'))
    const service = this.start()
    if (!service || service.failure) return Promise.reject(service?.failure ?? new Error('文件服务未启动。'))
    const id = ++this.serial
    return new Promise((resolve, reject) => {
      service.pending.set(id, { resolve, reject, onSearchBatch })
      service.child.stdin.write(JSON.stringify({ ...data, method, id }) + '\n', (error) => {
        if (error) {
          service.pending.delete(id)
          reject(error)
        }
      })
    })
  }

  shutdown() {
    this.closed = true
    this.current?.child.stdin.end()
  }
}
