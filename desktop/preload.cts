import { contextBridge, ipcRenderer } from 'electron'
const methods = [
  'git',
  'gitFile',
  'openGitWorktree',
  'assistant',
  'assistantMedia',
  'enableAssistant',
  'openTerminal',
  'writeTerminal',
  'resizeTerminal',
  'closeTerminal',
  'acknowledgeTerminal',
  'writeClipboardText',
  'readClipboardText',
  'initial',
  'projectTrust',
  'chooseRoot',
  'addRoot',
  'removeRoot',
  'newWindow',
  'saveSession',
  'restoreFile',
  'recent',
  'chooseFile',
  'chooseCompileDatabase',
  'iarTargets',
  'generateIarDatabase',
  'indexCompilation',
  'indexProgress',
  'stopIndexing',
  'markdownLink',
  'markdownImage',
  'imagePreview',
  'pdfRange',
  'firmware',
  'list',
  'findFile',
  'findContent',
  'cancelSearch',
  'previewReplace',
  'applyReplace',
  'open',
  'save',
  'redecode',
  'create',
  'treeCreate',
  'treeRename',
  'treeTransfer',
  'treeCopyPath',
  'treeReveal',
  'treeTrash',
  'refreshFile',
  'closeFile',
  'definition',
  'hover',
  'references',
  'workspaceSymbols',
  'implementation',
  'completion',
  'tailwindCompletion',
  'signatureHelp',
  'inlayHints',
  'changeLanguage',
  'inspectSupport',
  'changeSupport',
  'languageTools',
  'chooseLanguageTool',
  'prepareRename',
  'renameSymbol',
  'codeActions',
  'formatDocument',
  'editSnapshots',
  'semanticTokens',
  'syncDocument',
  'formatLanguageDocument',
  'compilationStatus',
  'syntaxTokens',
  'discard',
  'setDirty',
  'minimize',
  'maximize',
  'closeWindow',
] as const
const bridge = Object.fromEntries(
  methods.map((method) => [
    method,
    (...args: unknown[]) => ipcRenderer.invoke('chert:' + method, ...args),
  ]),
)
contextBridge.exposeInMainWorld('chert', {
  ...bridge,
  preloadEditor: process.argv.includes('--chert-preload-editor'),
  onProjectTrustChanged(listener: (trust: Record<string, boolean | null>) => void) {
    const receive = (_event: Electron.IpcRendererEvent, trust: Record<string, boolean | null>) => listener(trust)
    ipcRenderer.on('chert:projectTrustChanged', receive)
    return () => ipcRenderer.removeListener('chert:projectTrustChanged', receive)
  },
  onAssistantEnabled(listener: (enabled: boolean) => void) {
    const receive = (_event: Electron.IpcRendererEvent, enabled: boolean) => listener(enabled)
    ipcRenderer.on('chert:assistantEnabled', receive)
    return () => ipcRenderer.removeListener('chert:assistantEnabled', receive)
  },
  onAssistantEvent(listener: (event: unknown) => void) {
    const receive = (_event: Electron.IpcRendererEvent, event: unknown) => listener(event)
    ipcRenderer.on('chert:assistantEvent', receive)
    return () => ipcRenderer.removeListener('chert:assistantEvent', receive)
  },
  onLanguagesChanged(listener: (settings: unknown) => void) {
    const receive = (_event: Electron.IpcRendererEvent, settings: unknown) => listener(settings)
    ipcRenderer.on('chert:languagesChanged', receive)
    return () => ipcRenderer.removeListener('chert:languagesChanged', receive)
  },
  onLanguageToolChanged(listener: (name: string) => void) {
    const receive = (_event: Electron.IpcRendererEvent, name: string) => listener(name)
    ipcRenderer.on('chert:languageToolChanged', receive)
    return () => ipcRenderer.removeListener('chert:languageToolChanged', receive)
  },
  onTerminalEvent(listener: (data: unknown) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要终端事件处理函数。')
    const receive = (_event: Electron.IpcRendererEvent, data: unknown) => listener(data)
    ipcRenderer.on('chert:terminalEvent', receive)
    return () => ipcRenderer.removeListener('chert:terminalEvent', receive)
  },
  onSessionFlush(listener: () => Promise<void>) {
    if (typeof listener !== 'function') throw new TypeError('需要会话保存函数。')
    const onFlush = async (_event: Electron.IpcRendererEvent, token: number) => {
      try {
        await listener()
        ipcRenderer.send('chert:sessionFlushed', token, null)
      } catch (error) {
        ipcRenderer.send('chert:sessionFlushed', token, String(error))
      }
    }
    ipcRenderer.on('chert:flushSession', onFlush)
    ipcRenderer.send('chert:sessionListener', true)
    return () => {
      ipcRenderer.removeListener('chert:flushSession', onFlush)
      ipcRenderer.send('chert:sessionListener', false)
    }
  },
  onWorkbenchDialog(listener: (request: unknown) => Promise<boolean>) {
    if (typeof listener !== 'function') throw new TypeError('需要弹窗处理函数。')
    const onDialog = async (_event: Electron.IpcRendererEvent, request: { token?: number }) => {
      let confirmed = false
      try {
        confirmed = (await listener(request)) === true
      } catch (error) {
        console.error('显示工作台弹窗失败', error)
      }
      if (typeof request.token === 'number')
        ipcRenderer.send('chert:dialogAnswered', request.token, confirmed)
    }
    ipcRenderer.on('chert:workbenchDialog', onDialog)
    ipcRenderer.send('chert:dialogListener', true)
    return () => {
      ipcRenderer.removeListener('chert:workbenchDialog', onDialog)
      ipcRenderer.send('chert:dialogListener', false)
    }
  },
  onSearchBatch(listener: (batch: unknown) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要搜索结果处理函数。')
    const onBatch = (_event: Electron.IpcRendererEvent, batch: unknown) => listener(batch)
    ipcRenderer.on('chert:searchBatch', onBatch)
    return () => ipcRenderer.removeListener('chert:searchBatch', onBatch)
  },
  onLanguageRefresh(listener: (packet: unknown) => void) {
    const receive = (_event: Electron.IpcRendererEvent, packet: unknown) => listener(packet)
    ipcRenderer.on('chert:languageRefresh', receive)
    return () => ipcRenderer.removeListener('chert:languageRefresh', receive)
  },
  onInactiveRegions(listener: (packet: unknown) => void) {
    const receive = (_event: Electron.IpcRendererEvent, packet: unknown) => listener(packet)
    ipcRenderer.on('chert:inactiveRegions', receive)
    return () => ipcRenderer.removeListener('chert:inactiveRegions', receive)
  },
  onDiagnostics(listener: (packet: unknown) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要语言诊断处理函数。')
    const receive = (_event: Electron.IpcRendererEvent, packet: unknown) => listener(packet)
    ipcRenderer.on('chert:diagnostics', receive)
    return () => ipcRenderer.removeListener('chert:diagnostics', receive)
  },
  onCodeHistory(listener: (direction: -1 | 1) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要代码导航处理函数。')
    const receive = (_event: Electron.IpcRendererEvent, direction: unknown) => {
      if (direction === -1 || direction === 1) listener(direction)
    }
    ipcRenderer.on('chert:codeHistory', receive)
    return () => ipcRenderer.removeListener('chert:codeHistory', receive)
  },
  onFileChanges(listener: (change: unknown) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要文件变化处理函数。')
    const onChange = (_event: Electron.IpcRendererEvent, change: unknown) => listener(change)
    ipcRenderer.on('chert:filesChanged', onChange)
    return () => ipcRenderer.removeListener('chert:filesChanged', onChange)
  },
})
