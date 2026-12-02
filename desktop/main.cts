import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  shell,
  type IpcMainInvokeEvent,
} from 'electron'
import { readFileSync, existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import { writeFile, rename, mkdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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
const openedFiles = new Set<string>()
const fileWatches = new Map<string, { watcher: FSWatcher; timer?: ReturnType<typeof setTimeout> }>()
function unwatchFile(path: string) {
  const entry = fileWatches.get(path)
  if (!entry) return
  entry.watcher.close()
  clearTimeout(entry.timer)
  fileWatches.delete(path)
}
function watchFile(path: string) {
  if (fileWatches.has(path)) return
  try {
    const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (name && name !== basename(path)) return
      const entry = fileWatches.get(path)
      if (!entry || entry.watcher !== watcher) return
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => {
        main?.webContents.send('chert:filesChanged', { paths: [path], structure: false })
      }, 120)
    })
    fileWatches.set(path, { watcher })
    watcher.on('error', (error) => {
      console.warn('停止监听文件', path, error)
      if (fileWatches.get(path)?.watcher === watcher) unwatchFile(path)
    })
  } catch (error) {
    console.warn('无法监听文件', path, error)
  }
}
function watchIfOutsideProject(path: string) {
  const location = openedRoot && relative(openedRoot, path)
  if (!location || isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) {
    watchFile(path)
  } else {
    unwatchFile(path)
  }
}
function trackFile(path: string) {
  openedFiles.add(path)
  watchIfOutsideProject(path)
}
async function openDocument(path: string, chosen = false) {
  const file = (await request(chosen ? 'chosenFile' : 'open', { path })) as { path: string }
  trackFile(file.path)
  return file
}
async function moveDocumentPaths(operation: Promise<unknown>) {
  const result = (await operation) as { from: string; path: string }
  for (const path of [...openedFiles]) {
    const nested = relative(result.from, path)
    if (isAbsolute(nested) || nested === '..' || nested.startsWith('..' + sep)) continue
    openedFiles.delete(path)
    unwatchFile(path)
    trackFile(join(result.path, nested))
  }
  return result
}

let watcher: FSWatcher | undefined
let watchTimer: ReturnType<typeof setTimeout> | undefined
let changedPaths = new Set<string>()
let structureChanged = false

function closeWatcher() {
  watcher?.close()
  watcher = undefined
  clearTimeout(watchTimer)
  changedPaths.clear()
  structureChanged = false
}

function watchProject(folder: string) {
  closeWatcher()
  try {
    const current = watch(folder, { recursive: true }, (event, name) => {
      const parts = name?.split(/[\\/]/) ?? []
      if (parts.includes('.git')) return
      if (name) changedPaths.add(join(folder, name))
      structureChanged ||= event === 'rename' || !name
      clearTimeout(watchTimer)
      watchTimer = setTimeout(() => {
        if (main && openedRoot === folder) {
          main.webContents.send('chert:filesChanged', {
            paths: [...changedPaths],
            structure: structureChanged,
          })
        }
        changedPaths.clear()
        structureChanged = false
      }, 120)
    })
    watcher = current
    current.on('error', (error) => {
      if (watcher !== current) return
      closeWatcher()
      main?.webContents.send('chert:filesChanged', { error: '无法监听工程目录。' + error.message })
    })
  } catch (error) {
    main?.webContents.send('chert:filesChanged', { error: '无法监听工程目录。' + String(error) })
  }
}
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
  watchProject(openedRoot)
  for (const path of openedFiles) watchIfOutsideProject(path)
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
      file = await openDocument(path, true)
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
  return choice.canceled ? null : openDocument(choice.filePaths[0], true)
})
handle('cancelSearch', () => request('cancelSearch', {}))
handle('findContent', (_win, text: string, documents: Record<string, string>) =>
  request('findContent', { text, documents }),
)
handle('findFile', (_win, text: string) => request('findFile', { text }))
handle('list', (_win, path: string) => request('list', { path }))
handle('open', (_win, path: string) => openDocument(path))
handle('closeFile', (_win, path: string) => {
  openedFiles.delete(path)
  unwatchFile(path)
  return request('close', { path })
})
handle('save', (_win, path: string, text: string, version: string) =>
  request('save', { path, text, version }),
)
handle('treeCreate', (_win, path: string, text: string, directory: boolean) =>
  request('treeCreate', { path, text, directory }),
)
handle('treeRename', (_win, path: string, text: string) =>
  moveDocumentPaths(request('treeRename', { path, text })),
)
handle('treeTransfer', (_win, path: string, target: string, copy: boolean) => {
  const operation = request('treeTransfer', { path, target, copy })
  return copy ? operation : moveDocumentPaths(operation)
})
handle('refreshFile', (_win, path: string, version: string) =>
  request('refreshFile', { path, text: version }),
)
handle('treeCopyPath', async (_win, paths: string[], useRelative: boolean) => {
  const root = openedRoot
  if (!root) throw new Error('请先打开工程。')
  const authorized = await Promise.all(
    paths.map((path) => request('treeTarget', { path, directory: true }) as Promise<string>),
  )
  clipboard.writeText(
    authorized.map((path) => (useRelative ? relative(root, path) || '.' : path)).join('\n'),
  )
})
handle('treeReveal', async (_win, path: string) => {
  const target = (await request('treeTarget', { path, directory: true })) as string
  if (statSync(target).isDirectory()) {
    const error = await shell.openPath(target)
    if (error) throw new Error('无法在系统文件管理器中打开。' + error)
  } else shell.showItemInFolder(target)
})
handle('treeTrash', async (win, paths: string[]) => {
  const root = openedRoot
  const targets = await Promise.all(
    paths.map((path) => request('treeTarget', { path }) as Promise<string>),
  )
  const choice = await dialog.showMessageBox(win, {
    type: 'warning',
    message: '将选中的 ' + targets.length + ' 个项目移至回收站？',
    buttons: ['取消', '移至回收站'],
    defaultId: 0,
    cancelId: 0,
  })
  if (choice.response !== 1 || root !== openedRoot || win.isDestroyed())
    return { removed: [], failures: [] }
  const removed = [],
    failures = []
  for (const path of targets) {
    try {
      await request('treeTarget', { path })
      await shell.trashItem(path)
      removed.push(path)
    } catch (error) {
      failures.push(basename(path) + '：' + String(error))
    }
  }
  return { removed, failures }
})
handle('create', async (win, text: string, name: string) => {
  const result = await dialog.showSaveDialog(win, {
    title: '另存为新文件',
    defaultPath: join(openedRoot ?? app.getPath('documents'), basename(name)),
  })
  if (result.canceled || !result.filePath) return null
  const created = (await request('create', { path: result.filePath, text })) as {
    path: string
    version: string
  }
  trackFile(created.path)
  return created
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
    closeWatcher()
    for (const path of fileWatches.keys()) unwatchFile(path)
    openedFiles.clear()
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
