import { app, BrowserWindow, dialog, ipcMain, Menu, type IpcMainInvokeEvent } from 'electron'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { writeFile, rename, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { request, shutdown } from './backend.cjs'

app.setName('Chert')
const resource = join(__dirname, '../dist/index.html')
let main: BrowserWindow | null = null
let dirty = false
let recent: string[] = []
let openedRoot: string | null = null
let pendingRecent = Promise.resolve()
const profile = () => join(app.getPath('userData'), 'recent.json')
const launchArgs = process.argv.slice(1)
const appIndex = app.isPackaged
  ? -1
  : launchArgs.findIndex(
      (arg) => !arg.startsWith('-') && resolve(arg) === resolve(app.getAppPath()),
    )
const argPaths = launchArgs
  .slice(appIndex + 1)
  .filter((arg) => !arg.startsWith('-'))
  .map((arg) => resolve(arg))
function remember(folder: string) {
  recent = [folder, ...recent.filter((item) => item !== folder)].slice(0, 8)
  const data = JSON.stringify(recent)
  pendingRecent = pendingRecent
    .then(async () => {
      const file = profile()
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file + '.tmp', data)
      await rename(file + '.tmp', file)
    })
    .catch((error) => console.error('保存最近工程失败', error))
}
async function root(path: string) {
  openedRoot = (await request('root', { path })) as string
  remember(openedRoot)
  return openedRoot
}
function authorized(event: IpcMainInvokeEvent) {
  if (
    !main ||
    event.sender !== main.webContents ||
    event.senderFrame !== main.webContents.mainFrame ||
    event.senderFrame.url !== pathToFileURL(resource).href
  )
    throw new Error('不受支持的窗口请求。')
  return main
}
function handle(name: string, action: (win: BrowserWindow, ...args: any[]) => unknown) {
  ipcMain.handle('chert:' + name, (event, ...args) => action(authorized(event), ...args))
}
handle('initial', async () => {
  let file: unknown = null
  const paths = argPaths.splice(0)
  for (const path of paths) if (existsSync(path) && statSync(path).isDirectory()) await root(path)
  for (const path of paths)
    if (existsSync(path) && statSync(path).isFile()) {
      file = await request('chosenFile', { path })
      break
    }
  return { root: openedRoot, recent, file }
})
handle('chooseRoot', async (win) => {
  const choice = await dialog.showOpenDialog(win, {
    title: '打开工程',
    properties: ['openDirectory'],
  })
  return choice.canceled ? null : root(choice.filePaths[0])
})
handle('recent', (_win, path: string) => {
  if (!recent.includes(path)) throw new Error('工程不在最近列表中。')
  return root(path)
})
handle('chooseFile', async (win) => {
  const choice = await dialog.showOpenDialog(win, { title: '打开文件', properties: ['openFile'] })
  return choice.canceled ? null : request('chosenFile', { path: choice.filePaths[0] })
})
handle('cancelSearch', () => request('cancelSearch', {}))
handle('findContent', (_win, text: string, documents: Record<string, string>) =>
  request('findContent', { text, documents }),
)
handle('findFile', (_win, text: string) => request('findFile', { text }))
handle('list', (_win, path: string) => request('list', { path }))
handle('open', (_win, path: string) => request('open', { path }))
handle('closeFile', (_win, path: string) => request('close', { path }))
handle('save', (_win, path: string, text: string) => request('save', { path, text }))
handle('create', async (win, text: string, name: string) => {
  const result = await dialog.showSaveDialog(win, {
    title: '另存为新文件',
    defaultPath: join(openedRoot ?? app.getPath('documents'), basename(name)),
  })
  return result.canceled || !result.filePath
    ? null
    : request('create', { path: result.filePath, text })
})
handle(
  'definition',
  (
    _win,
    path: string,
    line: number,
    column: number,
    documents: Record<string, string>,
    files: string[],
  ) => request('definition', { path, line, column, documents, files }),
)
function confirmDiscard(win: BrowserWindow) {
  return (
    dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: '有尚未保存的修改。',
      detail: '放弃后将无法恢复这些修改。',
      buttons: ['继续编辑', '放弃修改'],
      defaultId: 0,
      cancelId: 0,
    }) === 1
  )
}
handle('discard', (win) => confirmDiscard(win))
handle('setDirty', (_win, value: boolean) => {
  dirty = Boolean(value)
})
handle('minimize', (win) => win.minimize())
handle('maximize', (win) => (win.isMaximized() ? win.unmaximize() : win.maximize()))
handle('closeWindow', (win) => win.close())
function makeWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 740,
    minHeight: 480,
    frame: false,
    icon: join(app.getAppPath(), 'dist', 'chert-window.png'),
    show: false,
    backgroundColor: '#f3f5f8',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, 'preload.cjs'),
    },
  })
  main = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.on('close', (event) => {
    if (dirty && !confirmDiscard(win)) event.preventDefault()
  })
  win.on('closed', () => {
    main = null
    dirty = false
    openedRoot = null
    shutdown()
  })
  win.once('ready-to-show', () => win.show())
  win.loadFile(resource).catch((error) => dialog.showErrorBox('工作台启动失败', String(error)))
}
app.on('open-file', (event, path) => {
  event.preventDefault()
  if (!main) argPaths.push(path)
})
app
  .whenReady()
  .then(() => {
    Menu.setApplicationMenu(null)
    try {
      const entries: unknown = JSON.parse(readFileSync(profile(), 'utf8'))
      if (Array.isArray(entries))
        recent = entries.filter((v): v is string => typeof v === 'string').slice(0, 8)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('读取最近工程失败', error)
    }
    makeWindow()
    app.on('activate', () => {
      if (!main) makeWindow()
    })
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('will-quit', shutdown)
