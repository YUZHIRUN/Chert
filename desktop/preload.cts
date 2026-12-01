import { contextBridge, ipcRenderer } from 'electron'
const methods = [
  'initial',
  'chooseRoot',
  'recent',
  'chooseFile',
  'list',
  'findFile',
  'findContent',
  'cancelSearch',
  'open',
  'save',
  'create',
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
contextBridge.exposeInMainWorld('chert', bridge)
