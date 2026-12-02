import { contextBridge, ipcRenderer } from 'electron'
const methods = [
  'initial',
  'chooseRoot',
  'addRoot',
  'removeRoot',
  'newWindow',
  'saveSession',
  'restoreFile',
  'recent',
  'chooseFile',
  'list',
  'findFile',
  'findContent',
  'cancelSearch',
  'previewReplace',
  'applyReplace',
  'open',
  'save',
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
  onSearchBatch(listener: (batch: unknown) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要搜索结果处理函数。')
    const onBatch = (_event: Electron.IpcRendererEvent, batch: unknown) => listener(batch)
    ipcRenderer.on('chert:searchBatch', onBatch)
    return () => ipcRenderer.removeListener('chert:searchBatch', onBatch)
  },
  onFileChanges(listener: (change: unknown) => void) {
    if (typeof listener !== 'function') throw new TypeError('需要文件变化处理函数。')
    const onChange = (_event: Electron.IpcRendererEvent, change: unknown) => listener(change)
    ipcRenderer.on('chert:filesChanged', onChange)
    return () => ipcRenderer.removeListener('chert:filesChanged', onChange)
  },
})
