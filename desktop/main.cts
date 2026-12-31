import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  protocol,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { writeFile, rename, rm, mkdir, realpath, stat, open as openHandle } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gitRequest } from './git.cjs'
import { retireUnusedWorkers, stopLanguageWorkers } from './webTools.cjs'
import { generateIarDatabase, iarTargets, isIarProject, type IarTarget } from './iar.cjs'
import { ProjectTrust } from './projectTrust.cjs'
import { WindowTerminals } from './terminal.cjs'
import { Backend } from './backend.cjs'
import { WindowWorkspace, within } from './workspace.cjs'
import { changePackage, cppEnabled, languageState, loadPackages } from './languagePacks.cjs'
import { loadSupport, tailwindCompletion, changeSupport, inspectSupport, supportState, invalidateSupport, formatWithTool } from './languageSupport.cjs'
import { chooseTool, describeTools, formatterPath, loadLanguageTools } from './languageTools.cjs'
import { bundleFor, usesWorker, languageOf, serviceFor, serviceForGroup, type Tool, type Toolchain } from './languages.js'
import { formatCppDocument } from './formatting.cjs'
import { WindowSession, blankWindow, readWindows, type SavedWindow } from './session.cjs'

app.setName('Chert')
if (app.isPackaged && process.platform === 'win32') {
  app.setAppUserModelId('Chert.Workbench')
  if (!app.commandLine.hasSwitch('user-data-dir') && existsSync(join(process.resourcesPath, 'portable'))) {
    const directory = join(dirname(process.execPath), 'data')
    try {
      mkdirSync(directory, { recursive: true })
      app.setPath('userData', directory)
      app.setPath('sessionData', directory)
    } catch (error) {
      dialog.showErrorBox('无法打开便携版', '请将 Chert 解压到可写目录后再启动。\n' + String(error))
      app.exit(1)
    }
  }
}
protocol.registerSchemesAsPrivileged([{
  scheme: 'chert-mode', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}])
const resource = join(__dirname, '../dist/index.html')

class WindowState {
  workspace: WindowWorkspace
  readonly firmwareViews = new Map<string, FirmwareView>()
  terminals: WindowTerminals
  session: WindowSession
  dirty: boolean
  dirtyPaths = new Set<string>()
  iarEntries = new Map<string, string>()
  imageRequests?: Map<string, AbortController>
  iarBuilder?: import('./iarBuild.cjs').IarBuildTools
  iarChoices = new Map<string, IarTarget[]>()
  listening = false
  allowClose = false
  closing = false
  flushTask?: Promise<void>
  initialized = false
  dialogReady = false
  confirmation?: { token: number; resolve: (confirmed: boolean) => void }
  flush?: { token: number; resolve: () => void; reject: (error: Error) => void }
  constructor(
    readonly win: BrowserWindow,
    record: SavedWindow,
    readonly paths: string[],
    backend?: Backend,
  ) {
    this.workspace = new WindowWorkspace(win, join(app.getPath('userData'), 'file-index-v1'), backend)
    this.workspace.backend.checkLanguage = (path) => {
      const root = this.workspace.roots.filter(folder => within(folder, path)).sort((a, b) => b.length - a.length)[0]
      if (root) requireTrusted(this, root)
      else if (!this.workspace.opened.has(path) || !projectTrust.permitsStandalone(path)) throw Error(limitedMessage)
    }
    this.terminals = new WindowTerminals(win)
    this.session = new WindowSession(record)
    this.dirty = record.dirty
    const saved = record.snapshot as {
      documents?: { path?: string; dirty?: boolean }[]
      iarEntries?: Record<string, unknown>
    } | null
    for (const [root, entry] of Object.entries(saved?.iarEntries ?? {})) {
      if (record.roots.includes(root) && typeof entry === 'string' && within(root, entry) && isIarProject(entry))
        this.iarEntries.set(root, entry)
    }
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
let nextConfirmation = 0
let quitting = false
let quitReady = false

let languageWarning: string | undefined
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
  const entry = isIarProject(path) && (await stat(path)).isFile() ? await realpath(path) : undefined
  if (!append) await releaseAssistant(state)
  const directory = entry ? dirname(entry) : path
  const folder = append && state.workspace.roots.includes(directory)
    ? directory
    : await state.workspace.root(directory, append)
  if (entry) state.iarEntries.set(folder, entry)
  else state.iarEntries.delete(folder)
  state.iarChoices.delete(folder)
  remember(folder)
  if (state.dialogReady) announceTrust(state)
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

const projectTrust = new ProjectTrust(app.getPath('userData'))
const limitedMessage = '工程处于受限模式。请在「文件 → 工程信任」中确认信任后重试。'

function requireTrusted(state: WindowState, root: string) {
  if (!state.workspace.roots.includes(root)) throw Error('请先打开对应工程。')
  if (!projectTrust.get(root)) throw Error(limitedMessage)
}

function announceTrust(state: WindowState) {
  if (!state.win.isDestroyed())
    state.win.webContents.send('chert:projectTrustChanged', projectTrust.list(state.workspace.roots))
}

handle('projectTrust', async (state, root: string, intent: 'first' | 'enable' | 'revoke') => {
  const open = () => !state.closing && !state.win.isDestroyed() && state.workspace.roots.includes(root)
  if (!open()) throw Error('工程已关闭。')
  const previous = projectTrust.get(root)
  const revoke = intent === 'revoke'
  if ((intent === 'first' && previous !== undefined) || revoke !== (previous === true)) return previous === true
  if (!state.dialogReady || state.confirmation) throw Error('请先完成当前对话框中的操作。')
  const affected = () => [...windows.values()].filter(other => other.workspace.roots.some(path => fileKey(path) === fileKey(root)))
  const accepted = await confirmAction(state, {
    icon: 'trust', project: root, primary: !revoke,
    title: revoke ? '撤销对此工程的信任？' : '信任此工程吗？',
    detail: revoke ? '将关闭此工程在所有窗口中的终端和语言服务，并停用 Git 和助手。已打开的文件和编辑内容会保留。'
      : '信任后，语言服务、Git、终端和助手可运行工程脚本。\n受限模式下仍可查看、编辑和搜索文件。',
    confirmLabel: revoke ? '撤销信任' : '信任工程',
    cancelLabel: revoke ? '取消' : intent === 'first' ? '受限打开' : '保持受限',
  })
  if (!open()) return false
  if (projectTrust.get(root) !== previous) return !!projectTrust.get(root)
  if (!accepted && previous !== undefined) return previous
  const trusted = accepted && !revoke
  const owners = affected()
  if (revoke && owners.some(other => assistant?.owns(other.win.id, root) && assistant.busy(other.win.id)))
    throw Error('请先停止该工程中正在运行的助手任务，再撤销信任。')
  projectTrust.set(root, trusted)
  for (const other of owners) announceTrust(other)
  if (revoke) {
    // Terminals can outlive their project tab in another window.
    const closing: Promise<unknown>[] = [...windows.values()].map(other => other.terminals.closeProject(root))
    for (const other of owners) {
      other.workspace.gitParents.delete(root)
      other.iarChoices.delete(root)
      other.iarBuilder = undefined
      const allowed = other.workspace.roots.filter(folder => projectTrust.get(folder))
      closing.push(releaseAssistant(other, root),
        other.workspace.backend.request('retainLanguageRoots', { files: allowed }))
    }
    checkWorkerUsage()
    await Promise.all(closing)
  }
  return trusted
})

let assistant: import('./assistant.cjs').Assistant | undefined
let assistantPackages: import('./agentPackages.cjs').AgentPackages | undefined
let agentLogin: { owner: number; controller: AbortController } | undefined
const deepSeekChecks = new Map<number, AbortController>()

function cancelAgentSetup(owner?: number) {
  for (const [id, controller] of deepSeekChecks) {
    if (owner === undefined || id === owner) controller.abort()
  }
  assistantPackages?.cancel(owner)
  if (agentLogin && (owner === undefined || agentLogin.owner === owner)) agentLogin.controller.abort()
}

let cursorTrust = new WeakMap<WindowState, { root: string; identity: string }>()
let assistantEnabled = true
let changingAssistant = false
const disabledFlag = () => join(app.getPath('userData'), 'assistant-disabled')

async function releaseAssistant(state: WindowState, removing?: string) {
  state.imageRequests?.forEach(request => request.abort())
  if (!removing || cursorTrust.get(state)?.root === removing) cursorTrust.delete(state)
  if (!assistant?.busy(state.win.id)) assistant?.reviews.release(state.win.id, removing)
  if (removing && !assistant?.owns(state.win.id, removing)) return
  if (assistant?.busy(state.win.id)) throw Error('请先停止该窗口中的助手任务。')
  if (assistant) {
    const current = state.workspace.roots.find(root => assistant?.owns(state.win.id, root))
    if (!current) return
    await assistant.shutdown(state.win.id)
    if (!state.win.isDestroyed()) state.win.webContents.send('chert:assistantEvent', { root: current, type: 'reset' })
  }
}

handle('enableAssistant', async (state, enabled: boolean) => {
  if (typeof enabled !== 'boolean' || changingAssistant) throw Error('助手设置正在更新。')
  if (enabled === assistantEnabled) return
  changingAssistant = true
  try {
    if (enabled) await rm(disabledFlag(), { force: true })
    else {
      if (assistant?.busy() && !await confirmAction(state, {
        title: '停止当前任务并关闭 Chert Agent？', detail: '此设置会对所有窗口生效。', confirmLabel: '停止并关闭', cancelLabel: '取消',
      })) return
      await writeFile(disabledFlag(), '')
      cancelAgentSetup()
      await assistant?.shutdown()
      assistant?.reviews.release()
      cursorTrust = new WeakMap()
    }
    assistantEnabled = enabled
    for (const other of windows.values()) {
      if (!enabled) other.imageRequests?.forEach(request => request.abort())
      if (!other.win.isDestroyed()) other.win.webContents.send('chert:assistantEnabled', enabled)
    }
  } finally {
    changingAssistant = false
  }
})

handle('assistantMedia', async (state, query) => {
  const { root, action, id } = query ?? {}
  const current = () => assistantEnabled && !changingAssistant && !state.closing &&
    !state.win.isDestroyed() && state.workspace.roots.includes(root)
  if (action === 'cancel') {
    state.imageRequests?.get(id)?.abort()
    return
  }
  requireTrusted(state, root)
  if (!current()) throw Error('请先打开对应工程。')
  if (action === 'external') {
    const active = state.imageRequests ??= new Map()
    if (typeof id !== 'string' || id.length > 64 || active.has(id) || active.size >= 2) throw Error('请稍后再加载图片。')
    const controller = new AbortController()
    active.set(id,controller)
    try {
      const { externalPicture } = await import('./assistantMedia.cjs')
      if (!current() || controller.signal.aborted) throw Error('已取消。')
      const result = await externalPicture(query.url,controller.signal)
      if (current() && !controller.signal.aborted) return result
      throw Error('已取消。')
    } finally {
      active.delete(id)
    }
  }
  const { picture, projectFile } = await import('./assistantMedia.cjs')
  if (!current()) throw Error('工程已关闭。')
  const file = await projectFile(root,query.path)
  if (!current()) throw Error('工程已关闭。')
  if (action === 'file') return file
  if (action !== 'image' || !/\.(?:png|jpe?g|webp|gif)$/i.test(file)) throw Error('图片格式不支持。')
  const bytes = await readLimitedFile(file,8,'图片')
  if (!current()) throw Error('工程已关闭。')
  return picture(bytes)
})

handle('assistant', async (state, query) => {
  const { win, workspace } = state
  const enabled = () => assistantEnabled && !changingAssistant && !state.closing && !win.isDestroyed()
  if (!enabled()) throw Error('助手未启用。')
  if (query?.action === 'cancelSetup') return cancelAgentSetup(win.id)
  if (query?.agent === 'deepseek' && query.action === 'openDeepSeekKeys')
    return shell.openExternal('https://platform.deepseek.com/api_keys')
  if (['setup', 'checkCli', 'installCli', 'removeCli', 'installSkill', 'loginCli', 'verifyDeepSeek'].includes(query?.action)) {
    const { AgentPackages, setupInfo, skillStatus, providers, isProvider, supportsChat, locate } = await import('./assistant.cjs')
    if (!enabled()) throw Error('助手未启用。')
    const packages = assistantPackages ??= new AgentPackages(join(app.getPath('userData'), 'agent-cli'))
    const { agent, action } = query
    if (action === 'setup') return setupInfo(workspace.roots, packages)
    if (!isProvider(agent)) throw Error('未知助手。')
    if (action === 'verifyDeepSeek') {
      if (agent !== 'deepseek' || packages.changing(agent)) throw Error('请先完成 DeepSeek 安装。')
      const owner = win.id
      deepSeekChecks.get(owner)?.abort()
      const controller = new AbortController()
      deepSeekChecks.set(owner, controller)
      try {
        const cli = await locate(agent, workspace.roots, packages)
        if (typeof cli === 'string') throw Error('找不到 DeepSeek Harness CLI。')
        const { verifyDeepSeek } = await import('./deepseekCli.cjs')
        return await verifyDeepSeek(cli, controller.signal)
      } finally {
        if (deepSeekChecks.get(owner) === controller) deepSeekChecks.delete(owner)
      }
    }
    if (action === 'checkCli' || action === 'installCli' || action === 'removeCli') {
      if (agentLogin || assistant?.using(agent)) throw Error('请先结束此助手的连接和登录。')
      const provider = providers[agent]
      const remove = action === 'removeCli'
      return packages.manage(agent, workspace.roots, win.id, action, async version => {
        if (!enabled()) return false
        const accepted = await confirmAction(state, {
          title: (remove ? '移除 ' : '安装 ') + provider.label + ' CLI ' + version + '？',
          detail: remove ? '仅移除 Chert 管理的版本。保留本机账号、聊天记录和其他安装。'
            : '来源为 ' + provider.source + '。仅供 Chert 使用，不修改系统 PATH。' +
              (agent === 'deepseek' ? '将同时下载独立的 Node.js 和运行依赖。' : ''),
          primary: !remove, confirmLabel: remove ? '确认移除' : '确认安装', cancelLabel: '取消',
        })
        return accepted && enabled() && !assistant?.using(agent)
      }, (stage, received, total) => {
        if (enabled()) win.webContents.send('chert:assistantEvent', { type: 'cliProgress', agent, stage, received, total })
      })
    }
    if (!supportsChat(agent)) throw Error('此助手目前仅提供 CLI 管理。')
    if (action === 'loginCli') {
      if (agentLogin || assistant?.busy() || packages.changing(agent)) throw Error('请先结束当前任务。')
      const controller = new AbortController()
      agentLogin = { owner: win.id, controller }
      try {
        const file = await locate(agent, workspace.roots, packages)
        if (!enabled() || controller.signal.aborted) return { cancelled: true }
        if (typeof file !== 'string') {
          const { configureDeepSeek } = await import('./deepseekCli.cjs')
          await configureDeepSeek(file, controller.signal, async url => {
            if (!enabled() || controller.signal.aborted) return
            await shell.openExternal(url)
            if (enabled() && !controller.signal.aborted)
              win.webContents.send('chert:assistantEvent', { type:'cliProgress', agent, stage:'在浏览器中配置 DeepSeek' })
          })
          return { cancelled:true }
        }
        if (agent === 'kimi') {
          const { loginKimi } = await import('./kimiCli.cjs')
          await loginKimi(file, controller.signal, deviceCode => {
            if (enabled() && !controller.signal.aborted)
              win.webContents.send('chert:assistantEvent', { type: 'cliProgress', agent, stage: '等待浏览器授权', deviceCode })
          })
        } else {
          const { loginAgent } = await import('./cursorCli.cjs')
          await loginAgent(file, agent, controller.signal, agent === 'trae' && query.enterprise === true)
        }
        return { loggedIn: true }
      } catch (error) {
        if (controller.signal.aborted) return { cancelled: true }
        throw error
      } finally { agentLogin = undefined }
    }
    const info = await skillStatus()
    if (info.installed || info.conflict) return info
    if (!await confirmAction(state, {
      title: '安装 Chert 工作台技能？', primary: true, confirmLabel: '确认安装', cancelLabel: '取消',
      detail: '将为支持共享技能的本机助手创建以下说明文件，适用于所有工程。\n' + info.path,
    }) || !enabled()) return { cancelled: true }
    return skillStatus(undefined, true)
  }
  const current = () => assistantEnabled && !changingAssistant && !state.closing && !win.isDestroyed() &&
    workspace.roots.includes(query?.root) && projectTrust.get(query.root) === true
  requireTrusted(state, query?.root)
  if (!current()) throw Error('请先启用助手并打开工程。')
  if (query.action === 'iarBuildOptions') {
    const { IarBuildTools } = await import('./iarBuild.cjs')
    const builder = state.iarBuilder ??= new IarBuildTools()
    let chosen: string | undefined
    if (query.browse) {
      const choice = await dialog.showOpenDialog(win, {
        title: '选择 IarBuild.exe', properties: ['openFile'], filters: [{ name:'IAR', extensions:['exe'] }],
      })
      if (choice.canceled || !current()) return { cancelled:true }
      chosen = choice.filePaths[0]
    }
    const data = await builder.options(query.root, state.iarEntries.get(query.root), workspace.roots, query.refresh === true, chosen)
    if (!current()) throw Error('工程已关闭。')
    return { ...data, chosen }
  }
  if (query.action === 'reference') {
    if (typeof query.path !== 'string' || !isAbsolute(query.path) || !within(query.root, query.path))
      throw Error('请在当前工程中选择文件。')
    const file = await realpath(query.path)
    if (!within(query.root, file) || relative(file, query.path) !== '') throw Error('不支持引用指向其他位置的链接。')
    const bytes = await readLimitedFile(file, 8, '附件')
    if (!current()) throw Error('工程已关闭。')
    return bytes
  }
  if (query.action === 'document') {
    const { readDocument } = await import('./assistantDocuments.cjs')
    const contents = await readDocument(query.format, query.data, query.slots)
    if (!current()) throw Error('工程已关闭。')
    return contents
  }
  const { Assistant, AgentPackages } = await import('./assistant.cjs')
  if (!current()) throw Error('工程已关闭。')
  assistantPackages ??= new AgentPackages(join(app.getPath('userData'), 'agent-cli'))
  assistant ??= new Assistant(join(app.getPath('userData'), 'assistant-v1'), assistantPackages)
  const dirty = (path: string) => [...windows.values()].some(other => other.dirtyPaths.has(fileKey(path)))
  return assistant.request({
    id: win.id, roots: workspace.roots, current,
    opened: workspace.opened, dirty,
    buildInstruction: async selection => {
      const root = query.root
      if (!state.iarBuilder || !current()) throw Error('请重新选择 IAR 工程。')
      const prompt = await state.iarBuilder.prepare(root, state.iarEntries.get(root), workspace.roots, selection)
      if ([...windows.values()].some(other => [...other.dirtyPaths].some(path => within(root, path))))
        throw Error('工程中有未保存的文件，请保存后再编译。')
      return prompt
    },
    observe: listener => {
      workspace.observeEdit = listener
      return () => { if (workspace.observeEdit === listener) workspace.observeEdit = undefined }
    },
    restore: (path, text, replacement) => withFileWrite(path, async () => {
      if (!current() || dirty(path)) throw Error('工程或编辑状态已变化，已取消撤销。')
      return workspace.backend.request('undoAgentEdit', { path, text, replacement })
    }),
    confirmReset: () => confirmAction(state, {
      title: '使用 1 张 Codex 重置卡？', confirmLabel: '使用 1 张', cancelLabel: '取消',
      detail: '这会重置当前登录账号的 Codex 额度。使用后无法撤销。',
    }),
    confirmCursor: async (identity, file) => {
      const previous = cursorTrust.get(state)
      if (previous?.root === query.root && previous?.identity === identity) return true
      const accepted = await confirmAction(state, {
        title: '信任此工程并使用 Cursor？',
        detail: query.root + '\nCursor 可读取工程配置并按所选权限使用工具。本窗口切换工程或关闭后需重新确认。\n' + file,
        confirmLabel: '信任并继续', cancelLabel: '取消',
      })
      if (!current() || !accepted) return false
      cursorTrust.set(state, { root:query.root, identity })
      return true
    },
    confirmFull: (label, file) => confirmAction(state, {
      title: '允许 ' + label + ' 完全访问？',
      detail: query.root + '\n' + file + (query.agent === 'kimi'
        ? '\nKimi 将自动批准包括敏感操作在内的工具调用，仍遵守明确的拒绝规则。此选择将在此工程中保留。'
        : '\n将关闭 CLI 沙箱和操作审批，助手可读写工程外文件并执行命令。此选择将在此工程中保留。'),
      confirmLabel: '允许完全访问', cancelLabel: '取消',
    }),
    send: event => {
      if (!win.isDestroyed()) win.webContents.send('chert:assistantEvent', event)
    },
  }, query)
})

let gitMutations = Promise.resolve<unknown>(undefined)
handle('git', (state, directory: string, action: string, options?: {
  path?: string; paths?: string[]; original?: string; text?: string; staged?: boolean;
  revision?: string; base?: string; previous?: string; offset?: number; current?: boolean; checkout?: boolean;
  line?: number; contents?: string; expected?: string; parentRoot?: string | null;
}) => {
  const workspace = state.workspace
  const approved = workspace.gitParents.get(directory)?.root
  const repositoryRoot = action === 'status' ? options?.parentRoot ?? undefined : approved
  const request = async () => {
    if (state.closing || !workspace.roots.includes(directory)) throw Error('请先打开对应工程。')
    requireTrusted(state, directory)
    if (action !== 'status' && workspace.gitParents.get(directory)?.root !== approved)
      throw Error('Git 仓库已切换，请刷新后重试。')
    if (repositoryRoot && !within(repositoryRoot, directory)) throw Error('父仓库与工程路径不匹配。')
    if (action === 'status' && approved !== repositoryRoot) workspace.gitParents.delete(directory)
    const result = await gitRequest({
      repositoryRoot,
      directory, action, path: options?.path, paths: options?.paths, original: options?.original, text: options?.text, staged: options?.staged,
      revision: options?.revision, base: options?.base, previous: options?.previous,
      offset: options?.offset, current: options?.current, checkout: options?.checkout,
      line: options?.line, contents: options?.contents, expected: options?.expected,
      dirtyPaths: [...windows.values()].flatMap((window) => [...window.dirtyPaths]),
    })
    if (action === 'status' && workspace.roots.includes(directory) && projectTrust.get(directory)) {
      const repository = result as { root?: string; status?: { entries: { path: string }[] } } | null
      if (repositoryRoot && repository?.root && repository.status &&
          fileKey(repositoryRoot) === fileKey(repository.root) && fileKey(directory) !== fileKey(repository.root)) {
        const root = repository.root
        const files = new Set(repository.status.entries.map(entry => fileKey(join(root, entry.path))))
        workspace.gitParents.set(directory, { root, files })
      } else workspace.gitParents.delete(directory)
    }
    return result
  }
  if (['status', 'diff', 'options', 'history', 'commitDetails', 'stashes', 'blame', 'worktrees', 'conflict'].includes(action)) return request()
  const operation = gitMutations.then(request)
  gitMutations = operation.catch(() => undefined)
  return operation
})

handle('gitFile', async (state, directory: string, path: string, reveal = false) => {
  const workspace = state.workspace
  requireTrusted(state, directory)
  const parent = workspace.gitParents.get(directory)
  if (!parent || !within(parent.root, path) || !parent.files.has(fileKey(path)))
    throw Error('文件不在已启用的父仓库变更中。')
  const target = await realpath(path)
  if (state.closing || fileKey(target) !== fileKey(path) || !workspace.roots.includes(directory) ||
      workspace.gitParents.get(directory)?.root !== parent.root) throw Error('请刷新 Git 状态后重试。')
  if (reveal) return shell.showItemInFolder(target)
  return workspace.open(target, true)
})

handle('openGitWorktree', async (state, directory: string, path: string) => {
  if (!state.workspace.roots.includes(directory)) throw Error('请先打开对应工程。')
  requireTrusted(state, directory)
  const repositoryRoot = state.workspace.gitParents.get(directory)?.root
  const worktrees = await gitRequest({ directory, repositoryRoot, action: 'worktrees' }) as {
    path: string; prunable?: boolean; bare?: boolean
  }[]
  const selected = worktrees.find((item) => fileKey(item.path) === fileKey(path))
  if (!selected || selected.prunable || selected.bare || state.closing ||
    state.workspace.gitParents.get(directory)?.root !== repositoryRoot ||
    !state.workspace.roots.includes(directory)) throw Error('所选 Git 工作树已不可用。')
  return openRoot(state, selected.path, true)
})

handle('openTerminal', async (state, id: number, directory: string, columns: number, rows: number) => {
  if (!state.workspace.roots.includes(directory)) throw Error('请先打开终端所在的工程。')
  if (!(await stat(directory)).isDirectory()) throw Error('终端的工程目录已移除。')
  if (!state.workspace.roots.includes(directory)) throw Error('终端的工程已关闭。')
  requireTrusted(state, directory)
  return state.terminals.open(id, directory, columns, rows)
})
handle('writeTerminal', (state, id: number, text: string) => state.terminals.write(id, text))
handle('resizeTerminal', (state, id: number, columns: number, rows: number) =>
  state.terminals.resize(id, columns, rows),
)
handle('closeTerminal', (state, id: number) => state.terminals.close(id))
handle('acknowledgeTerminal', (state, id: number, sequence: number) =>
  state.terminals.acknowledge(id, sequence),
)
handle('writeClipboardText', (_state, text: string) => {
  if (typeof text !== 'string') throw Error('无法复制所选文本。')
  clipboard.writeText(text)
})
handle('readClipboardText', () => clipboard.readText())

handle('syntaxTokens', (state, syntax: unknown) =>
  state.workspace.backend.request('syntaxTokens', { syntax }),
)

handle('initial', async (state) => {
  const warnings: string[] = languageWarning ? [languageWarning] : []
  languageWarning = undefined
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
        if (statSync(path).isDirectory() || isIarProject(path)) await openRoot(state, path, true)
        else files.push(await state.workspace.open(path, true))
      } catch (error) {
        warnings.push('无法打开 ' + path + '。' + String(error))
      }
    }
  }
  return {
    assistantEnabled,
    languageState: { ...languageState(), support: supportState() },
    root: state.workspace.roots[0],
    roots: state.workspace.roots,
    trust: projectTrust.list(state.workspace.roots),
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
handle('removeRoot', async (state, path: string) => {
  await releaseAssistant(state, path)
  state.iarEntries.delete(path)
  state.iarChoices.delete(path)
  return state.workspace.removeRoot(path)
})
handle('recent', (state, path: string) => {
  if (!recent.includes(path)) throw new Error('工程不在最近列表中。')
  return openRoot(state, path)
})
handle('chooseFile', async (state, encoding?: string) => {
  const choice = await dialog.showOpenDialog(state.win, {
    title: '打开文件',
    properties: ['openFile'],
  })
  if (choice.canceled) return null
  const path = choice.filePaths[0]
  return isIarProject(path) ? { root: await openRoot(state, path) } : state.workspace.open(path, true, encoding)
})
handle('iarTargets', async (state, root: string) => {
  requireTrusted(state, root)
  const targets = await iarTargets(root, state.iarEntries.get(root))
  requireTrusted(state, root)
  state.iarChoices.set(root, targets)
  return targets.map(({ id, project, name }) => ({ id, project, name }))
})
handle('generateIarDatabase', async (state, root: string, id: string) => {
  requireTrusted(state, root)
  const targets = state.iarChoices.get(root) ?? []
  const target = targets.find(item => item.id === id)
  if (!target) throw Error('这个 IAR 构建配置已不可用。请重新加载。')
  return generateIarDatabase(root, target, new Set(targets.map(item => item.project)).size > 1)
})
handle('chooseCompileDatabase', async (state, root: string, current?: string) => {
  if (!state.workspace.roots.includes(root)) throw Error('请先打开工程。')
  const choice = await dialog.showOpenDialog(state.win, {
    title: '选择 C/C++ 编译数据库',
    defaultPath: current && isAbsolute(current) ? current : root,
    filters: [{ name: '编译数据库', extensions: ['json'] }],
    properties: ['openFile'],
  })
  if (choice.canceled) return null
  const path = await realpath(choice.filePaths[0])
  if (basename(path) !== 'compile_commands.json' || !(await stat(path)).isFile())
    throw Error('请选择名为 compile_commands.json 的编译数据库文件。')
  return path
})
async function markdownTarget(state: WindowState, source: string, link: string) {
  if (!state.workspace.opened.has(source)) throw Error('请先打开 Markdown 文件。')
  const relativePath = decodeURIComponent(link).replaceAll('\\', '/')
  if (!relativePath || /^\/\/|:|\u0000/.test(relativePath)) throw Error('无法打开此链接。')
  const owning = state.workspace.roots
    .filter((root) => within(root, source))
    .sort((left, right) => right.length - left.length)[0]
  const base = owning || dirname(source)
  const path = relativePath.startsWith('/')
    ? resolve(base, '.' + relativePath)
    : resolve(dirname(source), relativePath)
  if (!within(base, path)) throw Error('链接指向当前工程之外。')
  const canonical = await realpath(path)
  if (!within(base, canonical)) throw Error('链接指向当前工程之外。')
  return canonical
}

handle('markdownLink', async (state, source: string, link: string) => {
  if (/^https?:\/\//i.test(link)) {
    const url = new URL(link)
    if (url.protocol === 'http:' || url.protocol === 'https:') await shell.openExternal(url.href)
    return null
  }
  const path = await markdownTarget(state, source, link)
  return state.workspace.open(
    path,
    !state.workspace.roots.some((root) => within(root, path)),
  )
})

const imageTypes = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
])
async function readImage(path: string, limitMiB: number) {
  const type = imageTypes.get(extname(path).toLowerCase())
  if (!type) throw Error('无法预览此图片格式。')
  const contents = await readLimitedFile(path, limitMiB, '图片')
  return { url: 'data:' + type + ';base64,' + contents.toString('base64'), size: contents.length }
}
async function readLimitedFile(path: string, limitMiB: number, label: string) {
  const handle = await openHandle(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > limitMiB * 1024 * 1024)
      throw Error(label + '不可用或超过 ' + limitMiB + ' MiB。')
    const contents = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < contents.length) {
      const { bytesRead } = await handle.read(contents, offset, contents.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset !== contents.length) throw Error(label + '读取不完整，请重新选择。')
    return contents
  } finally {
    await handle.close()
  }
}
handle('markdownImage', async (state, source: string, link: string) =>
  (await readImage(await markdownTarget(state, source, link), 8)).url,
)
handle('imagePreview', async (state, path: string) => {
  if (!state.workspace.opened.has(path) || relative(path, await realpath(path)) !== '')
    throw Error('请先打开图片文件。')
  return readImage(path, 32)
})

handle('pdfRange', async (state, path: string, start: number, length: number, version?: string) => {
  if (!state.workspace.opened.has(path) || extname(path).toLowerCase() !== '.pdf' ||
      relative(path, await realpath(path)) !== '') throw Error('请先打开 PDF 文件。')
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(length) || length < 1 || length > 1024 * 1024)
    throw Error('PDF 读取范围无效。')
  const file = await openHandle(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 512 * 1024 * 1024) throw Error('仅支持不超过 512 MiB 的 PDF 文件。')
    if (!info.size) throw Error('PDF 文件为空。')
    const stamp = [info.ino, info.size, info.mtimeMs, info.ctimeMs].join('-')
    if (version !== undefined && stamp !== version) throw Error('PDF 已更新，请重新加载。')
    if (start >= info.size) throw Error('PDF 读取范围无效。')
    const bytes = new Uint8Array(Math.min(info.size - start, length))
    for (let offset = 0; offset < bytes.length;) {
      const result = await file.read(bytes, offset, bytes.length - offset, start + offset)
      if (!result.bytesRead) throw Error('PDF 读取不完整，请重新加载。')
      offset += result.bytesRead
    }
    return { bytes: bytes.buffer, size: info.size, version: stamp }
  } finally {
    await file.close()
  }
})

const firmwareExtensions = ['bin', 'hex', 'ihex', 's19', 's28', 's37', 'srec', 'mot', 's1', 's2', 's3']
const isFirmware = (path: string) => firmwareExtensions.includes(extname(path).slice(1).toLowerCase())

class FirmwareView {
  private worker: Worker
  private serial = 0
  private pending = new Map<number, {resolve(value: unknown): void; reject(error: Error): void}>()
  private closed = false

  constructor(readonly path: string) {
    this.worker = new Worker(join(__dirname, 'firmware.cjs'), { workerData: { firmware: path } })
    this.worker.on('message', ({ id, error, result }) => {
      const pending = this.pending.get(id)
      this.pending.delete(id)
      if (error) pending?.reject(Error(error))
      else pending?.resolve(result)
    })
    this.worker.on('error', error => this.finish(error))
    this.worker.on('exit', () => this.finish(Error('固件预览已关闭。')))
  }

  private finish(error: Error) {
    this.closed = true
    for (const job of this.pending.values()) job.reject(error)
    this.pending.clear()
  }

  request(request: unknown, comparison?: string) {
    if (this.closed) throw Error('固件预览已结束，请重新加载。')
    const id = ++this.serial
    return new Promise((resolve, reject) => {
      this.worker.postMessage({ id, request, comparison })
      this.pending.set(id, { resolve, reject })
    })
  }

  close() {
    if (this.closed) return
    this.finish(Error('固件预览已关闭。'))
    this.worker.terminate().catch(error => console.warn('释放固件预览失败', error))
  }
}

function releaseFirmware(state: WindowState, path?: string) {
  for (const [id, view] of state.firmwareViews) {
    if (path && path !== view.path) continue
    state.firmwareViews.delete(id)
    view.close()
  }
}

handle('firmware', async (state, id: string, path: string, request: { action: string }) => {
  const views = state.firmwareViews
  const view = views.get(id)
  if (request.action === 'close') {
    views.delete(id)
    view?.close()
    return
  }
  if (!state.workspace.opened.has(path) || !isFirmware(path))
    throw Error('请先打开固件文件。')
  if (request.action === 'open') {
    if (view || typeof id !== 'string' || views.size >= 8) throw Error('请先关闭其他固件预览。')
    const current = new FirmwareView(path)
    views.set(id, current)
    try { return await current.request(request) }
    catch (error) {
      if (views.get(id) === current) views.delete(id)
      current.close()
      throw error
    }
  }
  if (!view || view.path !== path) throw Error('请重新打开固件预览。')
  if (request.action === 'compare') {
    const choice = await dialog.showOpenDialog(state.win, {
      title: '选择要对比的固件', defaultPath: dirname(path), properties: ['openFile'],
      filters: [{ name: '固件', extensions: firmwareExtensions }],
    })
    if (choice.canceled || !choice.filePaths.length || views.get(id) !== view) return null
    const comparison = await realpath(choice.filePaths[0])
    if (fileKey(comparison) === fileKey(path)) throw Error('请选择另一份固件。')
    return view.request(request, comparison)
  }
  return view.request(request)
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
handle('cancelSearch', (state) => state.workspace.cancelSearch())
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
      (batch) => {
        if (token !== undefined && !state.win.isDestroyed())
          state.win.webContents.send('chert:searchBatch', { token, ...batch })
      },
    ),
)
handle('findFile', (state, text: string, details = false, filters: SearchFilters = {}, token?: number, refresh = false, files: string[] = []) => {
  const search = (update: object) => state.workspace.backend.request('findFile', {
    text,
    details,
    progress: token !== undefined,
    ...update,
    files,
    include: filters.include,
    exclude: filters.exclude,
    respectIgnoreFiles: filters.respectIgnoreFiles,
  }, (batch) => {
    if (token !== undefined && !state.win.isDestroyed())
      state.win.webContents.send('chert:searchBatch', { token, ...batch })
  })
  return filters.respectIgnoreFiles || filters.include || filters.exclude
    ? search({}) : state.workspace.searchFiles(refresh, search)
})
handle('list', (state, path: string) => state.workspace.list(path))
handle('open', (state, path: string) => state.workspace.open(path))
let checkingWorkers = false
function checkWorkerUsage() {
  if (checkingWorkers) return
  checkingWorkers = true
  // A close-all can remove many tabs in one turn. Workers are shared across windows.
  setImmediate(() => {
    checkingWorkers = false
    const open = new Set<string>()
    for (const state of windows.values()) {
      for (const path of state.workspace.opened) {
        if (!state.workspace.roots.some(root => within(root, path) && !projectTrust.get(root))) open.add(languageOf(path))
      }
    }
    retireUnusedWorkers(open)
  })
}

handle('closeFile', (state, path: string) => {
  releaseFirmware(state, path)
  const result = state.workspace.closeFile(path)
  checkWorkerUsage()
  return result
})

// Two windows can edit the same file. Serialize the backend's version check and replacement across workers.
const saves = new Map<string, Promise<unknown>>()
function fileKey(path: string) {
  return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
}
async function withFileWrite(path: string, run: () => Promise<unknown>) {
  const key = fileKey(path)
  const previous = saves.get(key) ?? Promise.resolve()
  const save = previous.catch(() => {}).then(() => {
    for (const state of windows.values()) state.workspace.observeEdit?.(path, 'editor')
    return run()
  })
  saves.set(key, save)
  try {
    return await save
  } finally {
    if (saves.get(key) === save) saves.delete(key)
  }
}
handle('redecode', (state, path: string, version: string, encoding?: string) =>
  state.workspace.backend.request('redecode', { path, version, encoding }),
)
handle('save', (state, path: string, text: string, version: string, encoding?: string) =>
  withFileWrite(path, () => state.workspace.backend.request('save', { path, text, version, encoding, provider: serviceFor(languageOf(path)) })),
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
  const confirmed = await confirmAction(state, {
    title: '移至回收站？',
    icon: 'trash',
    detail: targets.length === 1 ? basename(targets[0]) : '已选中 ' + targets.length + ' 个项目。',
    confirmLabel: '移至回收站',
    cancelLabel: '取消',
  })
  if (!confirmed || roots !== workspace.roots || win.isDestroyed())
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
handle('create', async (state, text: string, name: string, encoding?: string, eol?: string) => {
  const result = await dialog.showSaveDialog(state.win, {
    title: '另存为新文件',
    defaultPath: join(state.workspace.roots[0] ?? app.getPath('documents'), basename(name)),
  })
  if (result.canceled || !result.filePath) return null
  const created = (await state.workspace.backend.request('create', {
    path: result.filePath,
    encoding,
    eol,
    text,
  })) as {
    path: string
    version: string
  }
  state.workspace.track(created.path)
  return created
})
handle('tailwindCompletion', (state, path: string, prefix: string, stylesheet?: string) => {
  state.workspace.backend.checkLanguage(path)
  if (!state.workspace.opened.has(path) || !/\.(?:html?|vue|css|[jt]sx)$/i.test(path) ||
      typeof prefix !== 'string' || prefix.length > 160 ||
      (stylesheet !== undefined && (typeof stylesheet !== 'string' || stylesheet.length > 262144 || languageOf(path) !== 'css')))
    return null
  const root = state.workspace.roots.filter(folder => within(folder, path)).sort((a, b) => b.length - a.length)[0]
  return root ? tailwindCompletion(root, path, prefix, stylesheet) : null
})
handle('inspectSupport', (_state, group: string) => inspectSupport(group))
async function updateSupport(win: BrowserWindow, id: string, action: string, whole = false) {
  let committed = false
  try {
    return await changeSupport(win, id, action, async () => {
      committed = true
      const provider = serviceForGroup(id)?.provider
      if (provider) await Promise.all([...windows.values()].map(other =>
        other.win.isDestroyed() ? undefined : other.workspace.backend.stopLanguages(provider)))
      if (whole && languageState().packages[id])
        await changePackage(win, id, 'retire')
    }, whole)
  } finally {
    if (committed) {
      for (const other of windows.values()) {
        if (!other.win.isDestroyed())
          other.win.webContents.send('chert:languagesChanged', { ...languageState(), support: supportState() })
      }
    }
  }
}
handle('changeSupport', (state, group: string, action: string) =>
  updateSupport(state.win, group, action),
)
handle('changeLanguage', async (state, id: string, action: string) => {
  if (bundleFor(id) && ['install', 'offline', 'uninstall'].includes(action))
    return updateSupport(state.win, id, action, true)
  if (!await changePackage(state.win, id, action)) return
  const tasks = []
  const provider = serviceForGroup(id)?.provider
  for (const other of windows.values()) {
    if (other.win.isDestroyed()) continue
    if (provider === 'clangd' && languageState().disabled.includes(id)) tasks.push(other.workspace.backend.stopLanguages(provider))
    other.win.webContents.send('chert:languagesChanged', { ...languageState(), support: supportState() })
  }
  await Promise.all(tasks)
})
handle('languageTools', (_state, group: Toolchain) => describeTools(group))
handle('chooseLanguageTool', async (state, group: Toolchain, name: Tool, automatic: boolean) => {
  if (!await chooseTool(state.win, group, name, automatic)) return
  const groups = name === 'node' ? ['web', 'python'] : ['web', 'python', 'rust'].filter(id => id === group)
  for (const id of groups) invalidateSupport(id)
  await Promise.all([...windows.values()].map(async other => {
    if (other.win.isDestroyed()) return
    try {
      for (const id of groups) {
        const provider = serviceForGroup(id)?.provider
        if (provider) await other.workspace.backend.stopLanguages(provider)
      }
    } finally {
      if (!other.win.isDestroyed()) {
        if (groups.length) other.win.webContents.send('chert:languagesChanged', { ...languageState(), support: supportState() })
        other.win.webContents.send('chert:languageToolChanged', name)
      }
    }
  }))
})
handle('inlayHints', (state, path: string, hint_range: unknown, compilation: CompilationOptions) =>
  state.workspace.backend.requestLanguage('inlayHints', { path, hint_range, compilation }),
)
type CompilationOptions = { database?: string; generation?: number }
for (const method of ['indexCompilation', 'indexProgress', 'stopIndexing']) {
  handle(method, (state, root: string, path: string, compilation?: CompilationOptions) => {
    requireTrusted(state, root)
    if (!within(root, path)) throw Error('请先打开对应工程。')
    return state.workspace.backend.requestLanguage(method, { target: root, path, compilation })
  })
}
handle('workspaceSymbols', (state, root: string, query: string, compilation?: CompilationOptions, language = 'cpp') => {
  if (!state.workspace.roots.includes(root)) throw Error('请先打开对应工程。')
  return state.workspace.backend.requestLanguage('workspaceSymbols', { target: root, path: root, text: query, compilation, language })
})
async function vueLocation(roots: string[], file: string, result: unknown) {
  if (!result) return null
  const { path, source, line, column } = result as { path?: string; source?: string; line: number; column: number }
  if (path) {
    const target = resolve(path)
    if (!/\.(?:vue|[cm]?[jt]sx?)$/i.test(target) || !roots.some(root => within(root, target))) return null
    const canonical = await realpath(target)
    for (const root of roots) {
      if (within(root, target) && within(await realpath(root), canonical)) return { path: target, line, column }
    }
    return null
  }
  if (!source) return { path: file, line, column }
  const root = roots.filter(folder => within(folder, file)).sort((a, b) => b.length - a.length)[0]
  if (!root || !/^(?:\.\.?\/|@\/)/.test(source) || /[\\:?#\0]/.test(source)) return null
  const target = source.startsWith('@/') ? resolve(root, 'src', source.slice(2)) : resolve(dirname(file), source)
  if (!within(root, target)) return null
  const candidates = extname(target) === '.vue' ? [target] :
    extname(target) ? [] : [target + '.vue', join(target, 'index.vue')]
  for (const path of candidates) {
    try {
      if (within(await realpath(root), await realpath(path)) && (await stat(path)).isFile())
        return { path, line: 0, column: 0 }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  return null
}

for (const method of ['definition', 'implementation', 'hover', 'references', 'completion', 'signatureHelp'])
  handle(
    method,
    (
      state,
      path: string,
      line: number,
      column: number,
      documents: Record<string, string>,
      files: string[],
      compilation?: CompilationOptions,
      triggerCharacter?: string,
      headerCompletion?: boolean,
    ) => {
      const result = state.workspace.backend.requestLanguage(method, { path, line, column, documents, files, compilation, triggerCharacter, headerCompletion,
        root: usesWorker(languageOf(path)) ? state.workspace.roots.filter(folder => within(folder, path)).sort((a, b) => b.length - a.length)[0] : undefined })
      return method === 'definition' && languageOf(path) === 'vue'
        ? result.then(target => vueLocation(state.workspace.roots, path, target)) : result
    },
  )
for (const method of ['prepareRename', 'renameSymbol', 'codeActions', 'formatLanguageDocument'])
  handle(method, (state, path: string, line: number, column: number, documents: Record<string, string>,
    files: string[], compilation?: CompilationOptions, language_edit?: unknown) =>
    state.workspace.backend.requestLanguage(method === 'formatLanguageDocument' ? 'formatDocument' : method, { path, line, column, documents, files, compilation, language_edit }),
  )
handle('formatDocument', async (state, path: string, text: string, indentation: Parameters<typeof formatCppDocument>[2]) => {
  if (!state.workspace.opened.has(path) || relative(path, await realpath(path)) !== '') throw Error('请先打开文件。')
  const language = languageOf(path)
  state.workspace.backend.checkLanguage(path)
  const formatter = serviceFor(language, 'formatDocument')
  if (formatter === 'prettier' || formatter === 'ruff') return formatWithTool(language, text, indentation)
  if (formatter !== 'clang-format') throw Error('此文件没有可用的格式化工具。')
  if (!cppEnabled()) throw Error('C/C++ 语言服务已停用。')
  const executable = await formatterPath()
  state.workspace.backend.checkLanguage(path)
  return formatCppDocument(path, text, indentation, executable)
})
handle('editSnapshots', (state, path: string, files: string[]) =>
  state.workspace.backend.request('editSnapshots', { path, files }),
)
for (const method of ['semanticTokens', 'compilationStatus', 'syncDocument'])
  handle(
    method,
    (
      state,
      path: string,
      documents: Record<string, string>,
      files: string[],
      compilation?: CompilationOptions,
      diagnosticRevisions?: Record<string, number>,
    ) => state.workspace.backend.requestLanguage(method, {
      path, documents, files, compilation, diagnosticRevisions,
      root: method === 'syncDocument' && usesWorker(languageOf(path))
        ? state.workspace.roots.filter(root => within(root, path)).sort((a, b) => b.length - a.length)[0] : undefined,
    }),
  )
type Confirmation = {
  title: string
  detail: string
  confirmLabel: string
  cancelLabel: string
  icon?: 'trash' | 'trust'
  project?: string
  primary?: boolean
}

function confirmAction(state: WindowState, confirmation: Confirmation): Promise<boolean> {
  const { win } = state
  if (!state.dialogReady || win.isDestroyed() || state.confirmation) return Promise.resolve(false)
  return new Promise((resolve, reject) => {
    const token = ++nextConfirmation
    state.confirmation = { token, resolve }
    try {
      win.webContents.send('chert:workbenchDialog', { ...confirmation, token })
    } catch (error) {
      state.confirmation = undefined
      reject(error)
    }
  })
}

function finishConfirmation(state: WindowState, confirmed: boolean) {
  const pending = state.confirmation
  state.confirmation = undefined
  pending?.resolve(confirmed)
}

function confirmDiscard(state: WindowState, name?: string) {
  return confirmAction(state, {
    title: '放弃未保存的修改？',
    detail: name ? '「' + name + '」的修改将丢失。' : '尚未保存的修改将丢失。',
    confirmLabel: '放弃修改',
    cancelLabel: '继续编辑',
  })
}

handle('discard', (state, name: unknown) =>
  confirmDiscard(state, typeof name === 'string' ? name : undefined),
)

ipcMain.on('chert:dialogListener', (event, listening: boolean) => {
  const state = authorized(event)
  state.dialogReady = listening === true
  if (!state.dialogReady) finishConfirmation(state, false)
})
ipcMain.on('chert:dialogAnswered', (event, token: number, confirmed: boolean) => {
  const state = authorized(event)
  if (state.confirmation?.token === token) finishConfirmation(state, confirmed === true)
})
handle('setDirty', (state, value: boolean, paths: string[] = []) => {
  state.dirty = Boolean(value)
  state.dirtyPaths = new Set(paths.map(fileKey))
})
handle('saveSession', (state, snapshot: unknown) =>
  state.session.save({
    ...(snapshot as object),
    iarEntries: Object.fromEntries(state.workspace.roots.flatMap(root => {
      const entry = state.iarEntries.get(root)
      return entry ? [[root, entry]] : []
    })),
  }, state.workspace.roots, state.workspace.opened, state.dirty),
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
  if (assistant?.busy(state.win.id) && !await confirmAction(state, {
    title: '停止 Chert Agent 并关闭窗口？', detail: '此窗口还有进行中的任务。', confirmLabel: '停止并关闭', cancelLabel: '继续任务',
  })) throw new StayInWindow()
  if (!state.listening) {
    if (state.dirty && !state.session.record.snapshot && !(await confirmDiscard(state))) {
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
function reportFailure(error: unknown, state?: WindowState) {
  if (error instanceof StayInWindow) return
  console.error(error)
  const target = state ?? [...windows.values()].find((candidate) => candidate.dialogReady)
  if (!target?.dialogReady || target.win.isDestroyed()) return
  target.win.webContents.send('chert:workbenchDialog', {
    title: state ? '无法保存窗口会话' : '无法恢复工作台',
    detail: state ? '窗口仍然打开。你可以继续编辑或另存文件。' : '打开工程或恢复窗口时出现错误。',
    technicalDetail: error instanceof Error ? error.message : String(error),
  })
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
      !(state.session.record.snapshot as { assistantDrafts?: unknown[] })?.assistantDrafts?.length &&
      [...windows.values()].some((other) => other !== state && !other.closing)
    ) {
      await state.session.remove()
    }
    await Promise.all([state.terminals.shutdown(), assistant?.shutdown(state.win.id)])
    state.allowClose = true
    state.win.close()
  } catch (error) {
    state.closing = false
    reportFailure(error, state)
  }
}
function makeWindow(record: SavedWindow, paths: string[], files: string[] = [], backend?: Backend) {
  const opensText = (path: string) => !imageTypes.has(extname(path).toLowerCase()) &&
    !isFirmware(path) && !/\.(pdf|csv|tsv)$/i.test(path) && !isIarProject(path)
  const preloadEditor = record.permittedFiles.some(opensText) || files.some(opensText)
  const win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 740,
    minHeight: 480,
    frame: false,
    icon: app.isPackaged && process.platform === 'win32'
      ? join(process.resourcesPath, 'Chert.ico')
      : join(app.getAppPath(), 'dist', 'chert-window.png'),
    show: false,
    backgroundColor: '#f3f5f8',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, 'preload.cjs'),
      additionalArguments: preloadEditor ? ['--chert-preload-editor'] : [],
    },
  })

  const state = new WindowState(win, record, paths, backend)
  if (paths.length || record.roots.length || record.permittedFiles.length) state.workspace.backend.start()
  windows.set(win.webContents.id, state)
  const id = win.webContents.id
  const windowId = win.id
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const startupError = join(__dirname, '../dist/startup-error.html')
  const startupErrorUrl = pathToFileURL(startupError).href
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
    if (win.webContents.getURL() === startupErrorUrl && event.url === startupErrorUrl + '?close')
      win.close()
  })
  win.webContents.on('render-process-gone', () => {
    void assistant?.shutdown(win.id)
    void state.terminals.shutdown()
    state.dialogReady = false
    state.listening = false
    finishConfirmation(state, false)
    state.flush?.reject(Error('编辑区已停止响应。'))
  })
  win.on('app-command', (event, command) => {
    if (command !== 'browser-backward' && command !== 'browser-forward') return
    event.preventDefault()
    if (!state.closing && win.webContents.getURL() === pathToFileURL(resource).href)
      win.webContents.send('chert:codeHistory', command === 'browser-backward' ? -1 : 1)
  })
  win.on('focus', () => {
    state.session.record.lastFocused = Date.now()
  })
  win.on('close', (event) => {
    if (!state.allowClose) {
      event.preventDefault()
      if (!quitting) void closeWindow(state)
    }
  })
  win.webContents.on('render-process-gone', () => releaseFirmware(state))
  win.webContents.on('did-start-loading', () => {
    state.imageRequests?.forEach(request => request.abort())
    releaseFirmware(state)
  })
  win.on('closed', () => {
    releaseFirmware(state)
    finishConfirmation(state, false)
    state.flush?.reject(Error('窗口已关闭。'))
    state.imageRequests?.forEach(request => request.abort())
    cancelAgentSetup(windowId)
    assistant?.reviews.release(windowId)
    void assistant?.shutdown(windowId)
    windows.delete(id)
    if (windows.size) checkWorkerUsage()
    void state.terminals.shutdown()
    state.workspace.shutdown()
  })
  win.once('ready-to-show', () => win.show())
  win.loadFile(resource).catch(async (error) => {
    console.error('工作台启动失败', error)
    if (win.isDestroyed()) return
    state.allowClose = true
    try {
      await win.loadFile(startupError)
      if (!win.isDestroyed()) win.show()
    } catch (fallbackError) {
      console.error('无法显示启动失败页面', fallbackError)
      if (!win.isDestroyed()) win.close()
    }
  })
}

async function openWindows(paths: string[], backend?: Backend) {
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
  makeWindow(prior || blankWindow(), paths, files, backend)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  // Overlap the first file service's process startup with Electron initialization.
  let initialBackend = launchPaths.length ? new Backend() : undefined
  initialBackend?.start()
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
      assistantEnabled = !statSync(disabledFlag(), { throwIfNoEntry: false })
      // Service recovery reconciles its grammar bindings against the loaded syntax manifest.
      const [, syntaxWarning] = await Promise.all([loadLanguageTools(), loadPackages()])
      languageWarning = syntaxWarning
      const supportWarning = await loadSupport()
      if (supportWarning) languageWarning = [languageWarning, supportWarning].filter(Boolean).join(' ')
      try {
        const entries: unknown = JSON.parse(readFileSync(profile(), 'utf8'))
        if (Array.isArray(entries))
          recent = entries.filter((v): v is string => typeof v === 'string').slice(0, 8)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          console.error('读取最近工程失败', error)
      }
      await openWindows(launchPaths, initialBackend)
      initialBackend = undefined
      app.on('activate', () => {
        if (!windows.size) void openWindows([]).catch(reportFailure)
      })
    })
    .catch((error) => {
      initialBackend?.shutdown()
      console.error(error)
      app.exit(1)
    })
  app.once('will-quit', stopLanguageWorkers)
  app.on('before-quit', (event) => {
    if (quitReady || !windows.size) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    const remaining = [...windows.values()]
    Promise.allSettled(remaining.map(flushSession))
      .then(async (results) => {
        for (const [index, result] of results.entries()) {
          if (result.status !== 'rejected') continue
          reportFailure(result.reason, remaining[index])
        }
        if (results.some((result) => result.status === 'rejected')) {
          quitting = false
          for (const state of windows.values()) state.closing = false
          return
        }
        await Promise.all([assistant?.shutdown(), ...remaining.map((state) => state.terminals.shutdown())])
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
