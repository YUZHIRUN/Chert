import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import { readFileSync, statSync } from 'node:fs'
import { writeFile, rename, mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { WindowWorkspace, within } from './workspace.cjs'
import { WindowSession, blankWindow, readWindows, type SavedWindow } from './session.cjs'

app.setName('Chert')
const resource = join(__dirname, '../dist/index.html')

class WindowState {
  workspace: WindowWorkspace
  session: WindowSession
  dirty: boolean
  dirtyPaths = new Set<string>()
  listening = false
  allowClose = false
  closing = false
  flushTask?: Promise<void>
  initialized = false
  flush?: { token: number; resolve: () => void; reject: (error: Error) => void }
  constructor(
    readonly win: BrowserWindow,
    record: SavedWindow,
    readonly paths: string[],
  ) {
    this.workspace = new WindowWorkspace(win)
    this.session = new WindowSession(record)
    this.dirty = record.dirty
    const saved = record.snapshot as { documents?: { path?: string; dirty?: boolean }[] } | null
    for (const document of saved?.documents ?? []) {
      if (document.dirty && document.path) this.dirtyPaths.add(fileKey(document.path))
    }
  }
}

const windows = new Map<number, WindowState>()
let recent: string[] = []
let pendingRecent = Promise.resolve()
const profile = () => join(app.getPath('userData'), 'recent.json')
let nextFlush = 0
let quitting = false
let quitReady = false

function argumentPaths(args: string[], workingDirectory = process.cwd()) {
  const launchArgs = args.slice(1)
  const appIndex = app.isPackaged
    ? -1
    : launchArgs.findIndex(
        (arg) =>
          !arg.startsWith('-') && resolve(workingDirectory, arg) === resolve(app.getAppPath()),
      )
  return launchArgs
    .slice(appIndex + 1)
    .filter((arg) => !arg.startsWith('-'))
    .map((arg) => resolve(workingDirectory, arg))
}
const launchPaths = argumentPaths(process.argv)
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

async function openRoot(state: WindowState, path: string, append = false) {
  const folder = await state.workspace.root(path, append)
  remember(folder)
  return folder
}

function authorized(event: IpcMainInvokeEvent | IpcMainEvent) {
  const state = windows.get(event.sender.id)
  if (
    !state ||
    event.sender !== state.win.webContents ||
    event.senderFrame !== state.win.webContents.mainFrame ||
    event.senderFrame.url !== pathToFileURL(resource).href
  )
    throw new Error('不受支持的窗口请求。')
  return state
}

function handle(name: string, action: (state: WindowState, ...args: any[]) => unknown) {
  ipcMain.handle('chert:' + name, (event, ...args) => action(authorized(event), ...args))
}

handle('initial', async (state) => {
  const warnings: string[] = []
  const files = []
  if (!state.initialized) {
    state.initialized = true
    for (const path of state.session.record.roots) {
      try {
        await state.workspace.root(path, true)
      } catch (error) {
        warnings.push('恢复工程失败。' + String(error))
      }
    }
    for (const path of state.paths) {
      try {
        if (statSync(path).isDirectory()) await openRoot(state, path, true)
        else files.push(await state.workspace.open(path, true))
      } catch (error) {
        warnings.push('无法打开 ' + path + '。' + String(error))
      }
    }
  }
  return {
    root: state.workspace.roots[0],
    roots: state.workspace.roots,
    recent,
    files,
    file: files[0],
    session: state.session.record.snapshot,
    warnings,
  }
})
function chooseRoot(state: WindowState, append: boolean) {
  return dialog
    .showOpenDialog(state.win, {
      title: append ? '添加文件夹到工作区' : '打开工程',
      properties: ['openDirectory'],
    })
    .then((choice) => (choice.canceled ? null : openRoot(state, choice.filePaths[0], append)))
}
handle('chooseRoot', (state) => chooseRoot(state, false))
handle('addRoot', (state) => chooseRoot(state, true))
handle('removeRoot', (state, path: string) => state.workspace.removeRoot(path))
handle('recent', (state, path: string) => {
  if (!recent.includes(path)) throw new Error('工程不在最近列表中。')
  return openRoot(state, path)
})
handle('chooseFile', async (state) => {
  const choice = await dialog.showOpenDialog(state.win, {
    title: '打开文件',
    properties: ['openFile'],
  })
  return choice.canceled ? null : state.workspace.open(choice.filePaths[0], true)
})
handle('restoreFile', async (state, path: string) => {
  if (state.workspace.roots.some((root) => within(root, path))) return state.workspace.open(path)
  if (
    !state.session.record.permittedFiles.includes(path) ||
    relative(path, await realpath(path)) !== ''
  )
    throw Error('请通过“打开文件”选择工程外的文件。')
  return state.workspace.open(path, true)
})
handle('cancelSearch', (state) => state.workspace.backend.request('cancelSearch'))
type SearchFilters = {
  include?: string
  exclude?: string
  respectIgnoreFiles?: boolean
}
type ContentSearchOptions = SearchFilters & {
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
}
handle(
  'findContent',
  (
    state,
    text: string,
    documents: Record<string, string>,
    token?: number,
    filters: ContentSearchOptions = {},
  ) =>
    state.workspace.backend.request(
      'findContent',
      {
        text,
        documents,
        include: filters.include,
        exclude: filters.exclude,
        respectIgnoreFiles: filters.respectIgnoreFiles,
        caseSensitive: filters.caseSensitive,
        wholeWord: filters.wholeWord,
        regex: filters.regex,
      },
      (matches) => {
        if (token !== undefined && !state.win.isDestroyed())
          state.win.webContents.send('chert:searchBatch', { token, matches })
      },
    ),
)
handle('findFile', (state, text: string, details = false, filters: SearchFilters = {}) =>
  state.workspace.backend.request('findFile', {
    text,
    details,
    include: filters.include,
    exclude: filters.exclude,
    respectIgnoreFiles: filters.respectIgnoreFiles,
  }),
)
handle('list', (state, path: string) => state.workspace.backend.request('list', { path }))
handle('open', (state, path: string) => state.workspace.open(path))
handle('closeFile', (state, path: string) => state.workspace.closeFile(path))

// Two windows can edit the same file. Serialize the backend's version check and replacement across workers.
const saves = new Map<string, Promise<unknown>>()
function fileKey(path: string) {
  return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
}
async function withFileWrite(path: string, run: () => Promise<unknown>) {
  const key = fileKey(path)
  const previous = saves.get(key) ?? Promise.resolve()
  const save = previous.catch(() => {}).then(run)
  saves.set(key, save)
  try {
    return await save
  } finally {
    if (saves.get(key) === save) saves.delete(key)
  }
}
handle('save', (state, path: string, text: string, version: string) =>
  withFileWrite(path, () => state.workspace.backend.request('save', { path, text, version })),
)
type ReplaceRequest = ContentSearchOptions & {
  path: string
  text: string
  replacement: string
  sites: unknown[]
  snapshot?: string
  buffer?: string
  version?: string
}
function replaceFile(
  state: WindowState,
  method: 'previewReplace' | 'applyReplace',
  request: ReplaceRequest,
) {
  const {
    path,
    text,
    replacement,
    sites,
    snapshot,
    buffer,
    version,
    caseSensitive,
    wholeWord,
    regex,
  } = request
  if (!state.workspace.roots.some((root) => within(root, path)))
    throw Error('冲突：文件已移出当前工作区。')
  const key = fileKey(path)
  if ([...windows.values()].some((other) => other !== state && other.dirtyPaths.has(key)))
    throw Error('冲突：另一个窗口中有此文件的未保存编辑。')
  return state.workspace.backend.request(method, {
    path,
    text,
    replacement,
    sites,
    snapshot,
    buffer,
    version,
    caseSensitive,
    wholeWord,
    regex,
  })
}
handle('previewReplace', (state, request: ReplaceRequest) =>
  replaceFile(state, 'previewReplace', request),
)
handle('applyReplace', (state, request: ReplaceRequest) =>
  withFileWrite(request.path, () => replaceFile(state, 'applyReplace', request)),
)
handle('treeCreate', (state, path: string, text: string, directory: boolean) =>
  state.workspace.backend.request('treeCreate', { path, text, directory }),
)
handle('treeRename', (state, path: string, text: string) =>
  state.workspace.move(state.workspace.backend.request('treeRename', { path, text })),
)
handle('treeTransfer', (state, path: string, target: string, copy: boolean) => {
  const operation = state.workspace.backend.request('treeTransfer', { path, target, copy })
  return copy ? operation : state.workspace.move(operation)
})
handle('refreshFile', (state, path: string, version: string) =>
  state.workspace.backend.request('refreshFile', { path, text: version }),
)
handle('treeCopyPath', async (state, paths: string[], useRelative: boolean) => {
  const authorized = await Promise.all(
    paths.map(
      (path) =>
        state.workspace.backend.request('treeTarget', { path, directory: true }) as Promise<string>,
    ),
  )
  clipboard.writeText(
    authorized
      .map((path) => {
        const root = [...state.workspace.roots]
          .sort((left, right) => right.length - left.length)
          .find((folder) => within(folder, path))
        if (!root) throw Error('路径不在工作区内。')
        return useRelative ? relative(root, path) || '.' : path
      })
      .join('\n'),
  )
})
handle('treeReveal', async (state, path: string) => {
  const target = (await state.workspace.backend.request('treeTarget', {
    path,
    directory: true,
  })) as string
  if (statSync(target).isDirectory()) {
    const error = await shell.openPath(target)
    if (error) throw new Error('无法在系统文件管理器中打开。' + error)
  } else shell.showItemInFolder(target)
})
handle('treeTrash', async (state, paths: string[]) => {
  const { win, workspace } = state
  const roots = workspace.roots
  const targets = await Promise.all(
    paths.map((path) => workspace.backend.request('treeTarget', { path }) as Promise<string>),
  )
  const choice = await dialog.showMessageBox(win, {
    type: 'warning',
    message: '将选中的 ' + targets.length + ' 个项目移至回收站？',
    buttons: ['取消', '移至回收站'],
    defaultId: 0,
    cancelId: 0,
  })
  if (choice.response !== 1 || roots !== workspace.roots || win.isDestroyed())
    return { removed: [], failures: [] }
  const removed = [],
    failures = []
  for (const path of targets) {
    try {
      await workspace.backend.request('treeTarget', { path })
      await shell.trashItem(path)
      removed.push(path)
    } catch (error) {
      failures.push(basename(path) + '：' + String(error))
    }
  }
  return { removed, failures }
})
handle('create', async (state, text: string, name: string) => {
  const result = await dialog.showSaveDialog(state.win, {
    title: '另存为新文件',
    defaultPath: join(state.workspace.roots[0] ?? app.getPath('documents'), basename(name)),
  })
  if (result.canceled || !result.filePath) return null
  const created = (await state.workspace.backend.request('create', {
    path: result.filePath,
    text,
  })) as {
    path: string
    version: string
  }
  state.workspace.track(created.path)
  return created
})
handle(
  'definition',
  (
    state,
    path: string,
    line: number,
    column: number,
    documents: Record<string, string>,
    files: string[],
  ) => state.workspace.backend.request('definition', { path, line, column, documents, files }),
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

handle('discard', (state) => confirmDiscard(state.win))
handle('setDirty', (state, value: boolean, paths: string[] = []) => {
  state.dirty = Boolean(value)
  state.dirtyPaths = new Set(paths.map(fileKey))
})
handle('saveSession', (state, snapshot: unknown) =>
  state.session.save(snapshot, state.workspace.roots, state.workspace.opened, state.dirty),
)
handle('newWindow', () => {
  makeWindow(blankWindow(), [])
})
handle('minimize', (state) => state.win.minimize())
handle('maximize', (state) =>
  state.win.isMaximized() ? state.win.unmaximize() : state.win.maximize(),
)
handle('closeWindow', (state) => state.win.close())

ipcMain.on('chert:sessionListener', (event, listening: boolean) => {
  authorized(event).listening = Boolean(listening)
})
ipcMain.on('chert:sessionFlushed', (event, token: number, error: unknown) => {
  const state = authorized(event)
  if (state.flush?.token !== token) return
  if (error) state.flush.reject(Error(String(error)))
  else state.flush.resolve()
})

class StayInWindow extends Error {}

async function requestSessionFlush(state: WindowState) {
  if (!state.listening) {
    if (state.dirty && !state.session.record.snapshot && !confirmDiscard(state.win)) {
      throw new StayInWindow()
    }
    return
  }
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      const token = ++nextFlush
      state.flush = { token, resolve, reject }
      timer = setTimeout(() => reject(Error('等待编辑区保存会话超时。')), 30000)
      state.win.webContents.send('chert:flushSession', token)
    })
  } finally {
    clearTimeout(timer)
    state.flush = undefined
  }
}
function flushSession(state: WindowState): Promise<void> {
  if (!state.flushTask) {
    state.flushTask = requestSessionFlush(state).finally(() => {
      state.flushTask = undefined
    })
  }
  return state.flushTask
}
function reportFailure(error: unknown) {
  if (error instanceof StayInWindow) return
  dialog.showErrorBox('无法保存窗口会话', '窗口将保留，以便继续编辑或另存文件。\n' + String(error))
}
async function closeWindow(state: WindowState) {
  if (state.closing) return
  state.closing = true
  try {
    await flushSession(state)
    if (quitting) return
    if (
      !state.dirty &&
      !state.session.record.dirty &&
      [...windows.values()].some((other) => other !== state && !other.closing)
    ) {
      await state.session.remove()
    }
    state.allowClose = true
    state.win.close()
  } catch (error) {
    state.closing = false
    reportFailure(error)
  }
}
function makeWindow(record: SavedWindow, paths: string[]) {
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

  const state = new WindowState(win, record, paths)
  windows.set(win.webContents.id, state)
  const id = win.webContents.id
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.on('focus', () => {
    state.session.record.lastFocused = Date.now()
  })
  win.on('close', (event) => {
    if (!state.allowClose) {
      event.preventDefault()
      if (!quitting) void closeWindow(state)
    }
  })
  win.on('closed', () => {
    state.flush?.reject(Error('窗口已关闭。'))
    windows.delete(id)
    state.workspace.shutdown()
  })
  win.once('ready-to-show', () => win.show())
  win.loadFile(resource).catch((error) => dialog.showErrorBox('工作台启动失败', String(error)))
}

async function openWindows(paths: string[]) {
  const saved = await readWindows()
  if (!paths.length) {
    const active = new Set([...windows.values()].map((state) => state.session.record.id))
    const records = saved.filter((record) => !active.has(record.id))
    for (const record of records) makeWindow(record, [])
    if (!windows.size) makeWindow(blankWindow(), [])
    return
  }

  const folders = new Set<string>()
  const files: string[] = []
  for (const path of paths) {
    try {
      const canonical = await realpath(path)
      if (statSync(canonical).isDirectory()) folders.add(canonical)
      else files.push(canonical)
    } catch {
      // initial reports the failed path in the window alongside the paths that can be opened.
    }
  }
  const active = new Set([...windows.values()].map((state) => state.session.record.id))
  const prior = saved.reverse().find((record) => {
    if (active.has(record.id) || record.roots.length !== folders.size) return false
    if (folders.size)
      return [...folders].every((path) => record.roots.some((root) => relative(root, path) === ''))
    return (
      files.length > 0 &&
      files.every((path) => record.permittedFiles.some((file) => relative(file, path) === ''))
    )
  })
  makeWindow(prior || blankWindow(), paths)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, args, cwd) => {
    const paths = argumentPaths(args, cwd)
    if (!app.isReady()) launchPaths.push(...paths)
    else if (paths.length) void openWindows(paths).catch(reportFailure)
    else makeWindow(blankWindow(), [])
  })
  app.on('open-file', (event, path) => {
    event.preventDefault()
    if (!app.isReady()) launchPaths.push(path)
    else void openWindows([path]).catch(reportFailure)
  })
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null)
      try {
        const entries: unknown = JSON.parse(readFileSync(profile(), 'utf8'))
        if (Array.isArray(entries))
          recent = entries.filter((v): v is string => typeof v === 'string').slice(0, 8)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          console.error('读取最近工程失败', error)
      }
      await openWindows(launchPaths)
      app.on('activate', () => {
        if (!windows.size) void openWindows([]).catch(reportFailure)
      })
    })
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
  app.on('before-quit', (event) => {
    if (quitReady || !windows.size) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    const remaining = [...windows.values()]
    Promise.allSettled(remaining.map(flushSession))
      .then((results) => {
        for (const result of results) if (result.status === 'rejected') throw result.reason
        for (const state of windows.values()) state.allowClose = true
        quitReady = true
        app.quit()
      })
      .catch((error) => {
        quitting = false
        for (const state of windows.values()) state.closing = false
        reportFailure(error)
      })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
