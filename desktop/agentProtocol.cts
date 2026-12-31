import { inlinePicture, maxImageSize, projectPath, type ReplyImage } from './assistantMedia.cjs'
import { TurnActivity, type Activity } from './assistantActivity.cjs'
import { cursorCommand, cursorExecutable } from './cursorCli.cjs'
import { deepseekExecutable, DeepSeekTools, type DeepSeekCli } from './deepseekCli.cjs'
import { homedir } from 'node:os'
import { kimiApproval, kimiUpdate } from './kimiCli.cjs'
import { SessionControls } from './assistantOptions.cjs'
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

export type Agent = keyof typeof agents
export type Access = 'ask' | 'auto' | 'full'
export type ImageInput = { mimeType: string; data: string }

const traePermissions = { ask:'default', auto:'auto', full:'bypass_permissions' } as const

export function launchOptions(agent: Agent, access: Access) {
  if (agent === 'trae') return ['--permission-mode', traePermissions[access], ...agents.trae.args]
  if (agent === 'antigravity') return access === 'full'
    ? ['acp', '--disable-telemetry', '--dangerously-skip-permissions'] : agents.antigravity.args
  if (agent === 'cursor') {
    const policy = access === 'full' ? ['--sandbox','disabled','--force'] :
      ['--sandbox','enabled', ...(access === 'auto' ? ['--auto-review'] : [])]
    return [...policy, ...agents.cursor.args]
  }
  return agents[agent].args
}
export const agents = {
  trae: { transport: 'acp', label: 'TRAE', command: 'traex', args: ['acp','serve'] },
  kimi: { transport: 'acp', label: 'Kimi Code', command: 'kimi', args: ['acp'] },
  deepseek: { transport: 'acp', label: 'DeepSeek Harness', command: 'dsh', args: ['--profile', 'acp'] },
  cursor: { transport: 'acp', label: 'Cursor', command: 'cursor-agent', args: ['acp'] },
  antigravity: { transport: 'acp', label: 'Antigravity', command: 'agy', args: ['acp', '--disable-telemetry', '--sandbox'] },
  codex: { transport: 'app-server', label: 'Codex', command: 'codex', args: ['app-server', '--listen', 'stdio://'] },
}

export async function executable(agent: Agent, roots: string[]) {
  const { command } = agents[agent]
  const name = process.platform === 'win32' ? command + '.exe' : agent === 'trae' ? 'traecli' : command
  // Windows also searches the working directory when given a bare executable name.
  const paths = (process.env.PATH ?? '').split(delimiter)
  if (agent === 'deepseek') return deepseekExecutable(paths, roots)
  if (agent === 'cursor') return cursorExecutable(paths, roots)
  if (agent === 'trae') {
    if (process.platform === 'win32' && process.env.LOCALAPPDATA)
      paths.push(join(process.env.LOCALAPPDATA, 'Programs', 'TraeCLI', 'bin'))
    else paths.push(join(homedir(), '.local', 'bin'))
  } else if (agent === 'kimi') paths.push(join(homedir(), '.local', 'bin'), join(homedir(), '.kimi-code', 'bin'))
  else if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    paths.push(join(process.env.LOCALAPPDATA, agent === 'antigravity' ? 'agy/bin' : 'Programs/OpenAI/Codex/bin'))
  }
  for (const item of paths) {
    const directory = item.replace(/^"|"$/g, '')
    if (!isAbsolute(directory)) continue
    try {
      const file = await realpath(join(directory, name))
      if (roots.some(root => {
        const path = relative(root, file)
        return !isAbsolute(path) && !/^\.\.([\\/]|$)/.test(path)
      })) continue
      if ((await stat(file)).isFile()) return file
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  throw Error('找不到 ' + name + '，请先安装 ' + agents[agent].label + ' CLI 并将它加入 PATH。')
}

type RequestId = number | string
type Packet = Record<string, any>
type Pending = { method?: string; resolve: (value: Packet) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }
type Approval = { id: RequestId; token: string; details: string; answer: (allow: boolean) => object }
export type AgentEvent =
  | { type: 'activity'; activity: Activity }
  | { type: 'picture'; image: ReplyImage; file?: ImageInput }
  | { type: 'text' | 'warning' | 'closed'; text: string }
  | { type: 'approval'; token: string; details: string }
  | { type: 'ready'; version: string }
  | { type: 'quotaChanged' }
  | { type: 'steerReady'; enabled: boolean }

function failure(message: unknown) {
  const text = String(message ?? '')
  if (/authenticat|log[ -]?in|not signed|unauthorized|401\b|credential/i.test(text))
    return Error('请先在本机终端登录此 CLI，再重新连接。')
  if (/quota|rate limit|429\b/i.test(text)) return Error('服务额度不足或请求过于频繁，请稍后重试。')
  return Error(text.replace(/https?:\/\/\S+|Bearer\s+\S+|sk-[\w-]{10,}/gi, '[已隐藏]').slice(0, 360) || '助手请求失败。')
}

export class AgentLink {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly exited: Promise<void>
  private ending?: Promise<void>
  private closed = false
  private serial = 0
  private readonly pending = new Map<RequestId, Pending>()
  private readonly approvals: Approval[] = []
  private frame = ''
  private version = ''
  private session = ''
  private turn = ''
  private acpSteering = false
  private active = false
  private usageReceived = false
  private onUsage?: () => void
  private cancelled = false
  private text = ''
  private buffer = ''
  private flushTimer?: NodeJS.Timeout
  private stopTimer?: NodeJS.Timeout
  private completion?: Pending
  private readonly items = new Map<string, number>()
  private readonly deepseekTools?: DeepSeekTools
  private readonly changes = new Map<string, string>()
  private early: Packet[] = []
  private earlySize = 0
  private earlyImageSize = 0
  private messageId = ''
  finalOffset?: number
  private canResume = false
  private images = false
  private imageBytes = 0
  replyImages: ReplyImage[] = []
  readonly controls: SessionControls
  readonly activity: TurnActivity
  get sessionKey() { return this.session }

  constructor(
    readonly agent: Agent,
    readonly root: string,
    file: string | DeepSeekCli,
    private readonly emit: (event: AgentEvent) => void,
    launch = (program: string, args: string[]) => spawn(program, args, {
      cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      ...(agent === 'kimi' ? { env: { ...process.env, KIMI_DISABLE_TELEMETRY: '1' } } : {}),
      ...(agent === 'deepseek' ? { env: { ...process.env,
        DSH_PERMISSION_MODE: access === 'ask' ? 'read-only' : access === 'full' ? 'danger-full-access' : 'workspace-write',
      } } : {}),
      ...(agent === 'cursor' ? { env: { ...process.env, NO_OPEN_BROWSER:'1', CURSOR_INVOKED_AS:'cursor-agent' } } : {}),
    }),
    readonly access: Access = 'ask',
    trustWorkspace = false,
  ) {
    if (agent === 'deepseek') this.deepseekTools = new DeepSeekTools()
    const program = typeof file === 'string' ? file : file.program
    this.controls = new SessionControls(agent, program, root,
      (method, params, timeout) => this.call(method, params, timeout, true), typeof file === 'string' ? undefined : file.args[0])
    this.activity = new TurnActivity(root, activity => {
      this.flush()
      this.emit({ type: 'activity', activity })
    })
    const options = launchOptions(agent, access)
    const command = agent === 'cursor' ? cursorCommand(program, trustWorkspace ? ['--trust', ...options] : options) :
      { program, args:typeof file === 'string' ? options : [...file.args, ...options] }
    const child = this.child = launch(command.program, command.args)
    this.exited = new Promise(resolve => {
      child.once('exit', () => resolve())
      child.once('close', () => resolve())
    })
    child.stderr.resume()
    child.on('error', error => this.fail(Error('无法启动助手。' + error.message)))
    child.on('exit', () => this.fail(Error('助手进程已退出，请检查本机 CLI 的版本和登录状态。')))
    child.stdin.on('error', () => this.fail(Error('无法写入助手进程。')))
    child.stdout.on('error', () => this.fail(Error('助手输出中断。')))
    child.stderr.on('error', () => this.fail(Error('助手进程通信失败。')))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      try {
        let offset = 0
        while (!this.closed && offset < chunk.length) {
          const end = chunk.indexOf('\n', offset)
          this.frame += chunk.slice(offset, end < 0 ? chunk.length : end)
          // A single 8 MiB image travels as base64 in one JSON line.
          if (this.frame.length > 12 * 1024 * 1024) throw Error('助手单条消息超过限制。')
          if (end < 0) return
          if (this.frame.trim()) {
            const packet = JSON.parse(this.frame)
            if (this.frame.length > 4 * 1024 * 1024 &&
                !(packet?.method === 'item/completed' && packet.params?.item?.type === 'imageGeneration') &&
                !(packet?.method === 'session/update' && packet.params?.update?.content?.type === 'image'))
              throw Error('助手单条消息超过限制。')
            this.receive(packet)
          }
          this.frame = ''
          offset = end + 1
        }
      } catch (error) {
        this.fail(error instanceof SyntaxError ? Error('无法识别助手协议，请检查 CLI 版本。') : error as Error)
      }
    })
    child.stdout.once('end', () => this.fail(Error('助手连接已断开。')))
  }

  get connected() { return !this.closed && !!this.session }
  get conversation() { return this.canResume ? this.session : '' }
  get response() { return this.text }
  get stopped() { return this.cancelled }
  private get acp() { return agents[this.agent].transport === 'acp' }

  private write(body: object) {
    if (this.closed) return
    const stream = this.child.stdin
    if (!stream.writable || stream.writableLength > 512 * 1024) {
      this.fail(Error('助手未能及时接收请求。'))
      return
    }
    stream.write(JSON.stringify(this.acp ? { jsonrpc: '2.0', ...body } : body) + '\n')
  }

  private call(method: string, params: object, timeout = 30000, optional = false) {
    return new Promise<Packet>((resolve, reject) => {
      if (this.closed) return reject(Error('助手连接已关闭。'))
      const id = ++this.serial
      const timer = timeout ? setTimeout(() => {
        const error = Error('等待助手响应超时。')
        if (!optional) return this.fail(error)
        this.pending.delete(id)
        reject(error)
      }, timeout) : undefined
      this.pending.set(id, { method, resolve, reject, timer })
      this.write({ id, method, params })
    })
  }

  private validateSession(id: unknown, previous: string) {
    if (typeof id !== 'string' || !id || id.length > 512) throw Error('助手未返回有效会话。')
    if (previous && id !== previous) throw Error('助手恢复了其他会话，已终止连接。')
    return id
  }

  async connect(previous: string) {
    const clientInfo = { name: 'chert', version: '0.1.0' }
    const hello = await this.call('initialize', this.acp
      ? { clientInfo, protocolVersion: 1, clientCapabilities: this.agent === 'cursor'
        ? { _meta: { parameterizedModelPicker:true } } : {} }
      : { clientInfo: { ...clientInfo, title: 'Chert' } })
    if (this.acp) {
      if (hello.protocolVersion !== 1) throw Error('不兼容的 ACP 协议版本。')
      if (this.agent === 'deepseek' && hello.agentInfo?.name !== 'deepseek-harness-acp')
        throw Error('未识别到 DeepSeek Harness ACP，请更新 CLI。')
      if (this.agent === 'trae' && hello.agentInfo?.name !== 'traecli-acp')
        throw Error('未识别到 TRAE CLI，请更新 CLI。')
      if (this.agent === 'kimi' && hello.agentInfo?.name !== 'Kimi Code CLI')
        throw Error('未识别到 Kimi Code CLI，请更新 CLI。')
      const capabilities = hello.agentCapabilities
      this.acpSteering = hello._meta?.steering?.supported === true
      this.images = capabilities?.promptCapabilities?.image === true
      this.canResume = !!capabilities?.sessionCapabilities?.resume || !!capabilities?.loadSession
      if (previous && !this.canResume) throw Error('此版本不能恢复对话，请新建对话。')
      this.version = 'ACP · ' + (hello.agentInfo?.version || 'v1')
      if (this.agent === 'cursor') {
        if (!Array.isArray(hello.authMethods) || !hello.authMethods.some((entry: Packet) => entry?.id === 'cursor_login'))
          throw Error('当前 CLI 未提供 Cursor 登录方式，请更新 Cursor CLI。')
        await this.call('authenticate', { methodId:'cursor_login' })
      }
      const method = previous ? (capabilities.sessionCapabilities?.resume ? 'session/resume' : 'session/load') : 'session/new'
      const result = await this.call(method, { cwd: this.root, mcpServers: [], sessionId: previous || undefined })
      const sessionId = this.validateSession(result.sessionId ?? previous, previous)
      this.controls.initialize(result)
      const mode = this.agent === 'trae' ? traePermissions[this.access]
        : this.agent === 'kimi' ? ({ ask: 'default', auto: 'yolo', full: 'auto' } as const)[this.access]
        : this.access === 'auto' ? 'auto' : 'default'
      const option = result.configOptions?.find((entry: Packet) => entry.id === 'mode')
      const activeMode = option?.currentValue ?? result.modes?.currentModeId
      if ((this.agent === 'trae' || this.agent === 'kimi' || (this.agent === 'antigravity' && this.access !== 'full')) && activeMode !== mode) {
        const label = agents[this.agent].label
        if (option?.options?.some((entry: Packet) => entry.value === mode)) {
          const changed = await this.call('session/set_config_option', { sessionId, configId: 'mode', value: mode })
          if (changed.configOptions?.find((entry: Packet) => entry.id === 'mode')?.currentValue !== mode)
            throw Error(label + ' 未确认权限模式，请重新连接。')
          this.controls.config(changed.configOptions)
        } else if (this.agent === 'trae' || this.agent === 'kimi' || activeMode || this.access === 'auto') {
          const fallback = this.agent === 'trae' ? '工作区编辑' : '请求批准'
          throw Error('此版本的 ' + label + ' 不支持所选权限，请改用「' + fallback + '」或更新 CLI。')
        }
      }
      this.session = sessionId
    } else {
      this.write({ method: 'initialized', params: {} })
      const account = await this.call('account/read', { refreshToken: false })
      if (!account.account && account.requiresOpenaiAuth !== false) throw failure('login')
      const automatic = this.access === 'auto'
      const full = this.access === 'full'
      const approvalPolicy = full ? 'never' : 'on-request'
      const sandbox = full ? 'danger-full-access' : automatic ? 'workspace-write' : 'read-only'
      const result = await this.call(previous ? 'thread/resume' : 'thread/start', {
        cwd: this.root, approvalPolicy, sandbox, approvalsReviewer: automatic ? 'auto_review' : 'user',
        ...(previous ? { threadId: previous, excludeTurns: true } : {}),
      })
      const reviewer = result.approvalsReviewer ?? 'user'
      if (result.sandbox?.type !== (full ? 'dangerFullAccess' : automatic ? 'workspaceWrite' : 'readOnly') ||
          result.approvalPolicy !== approvalPolicy || (automatic ? !['auto_review','guardian_subagent'].includes(reviewer) : !full && reviewer !== 'user') ||
          typeof result.cwd !== 'string' || relative(this.root, result.cwd) !== '')
        throw Error('Codex 返回的工程或权限与请求不符，已终止连接。')
      const sessionId = this.validateSession(result.thread?.id, previous)
      this.controls.initialize(result, account.account?.planType)
      this.version = 'App Server · ' + (result.model || 'Codex')
      this.canResume = true
      this.session = sessionId
    }
    if (this.closed) throw Error('助手连接已关闭。')
    this.emit({ type: 'ready', version: this.version.slice(0, 100) })
  }

  async prompt(input: string, images: ImageInput[] = [], onStart?: () => void) {
    if (this.active || !this.connected) throw Error('助手尚未就绪。')
    if (images.length && !(this.acp ? this.images : this.controls.acceptsImages()))
      throw Error('当前模型未声明图片支持，请换一个支持图片的模型或移除图片。')
    onStart?.()
    this.active = true
    this.usageReceived = false
    this.activity.start()
    this.cancelled = false
    this.text = ''
    this.items.clear()
    this.changes.clear()
    this.early = []
    this.earlySize = 0
    this.earlyImageSize = 0
    this.messageId = ''
    this.finalOffset = undefined
    this.imageBytes = 0
    this.replyImages = []
    try {
      if (this.acp) {
        if (this.acpSteering) this.emit({ type: 'steerReady', enabled: true })
        const result = await this.call('session/prompt', {
          sessionId: this.session, prompt: [{ type: 'text', text: input },
            ...images.map(image => ({ type: 'image', mimeType: image.mimeType, data: image.data }))],
        }, 0)
        if (result.stopReason === 'cancelled') this.cancelled = true
        else if (result.stopReason !== 'end_turn') throw failure('生成中断 · ' + result.stopReason)
        // Kimi sends usage just after the prompt response, sometimes in a separate pipe read.
        if (this.agent === 'kimi' && !this.cancelled && !this.usageReceived) {
          await new Promise<void>(resolve => {
            const timeout = setTimeout(resolve, 100)
            this.onUsage = () => { clearTimeout(timeout); resolve() }
          })
          this.onUsage = undefined
        }
      } else {
        const completed = new Promise<Packet>((resolve, reject) => { this.completion = { resolve, reject } })
        // A fast server may send the entire turn before the start response is awaited.
        const [start, result] = await Promise.all([
          this.call('turn/start', {
            threadId: this.session, ...this.controls.overrides(),
            input: [{ type: 'text', text: input, text_elements: [] },
              ...images.map(image => ({ type: 'image', url: 'data:' + image.mimeType + ';base64,' + image.data }))],
          }),
          completed,
        ])
        if (start.turn?.id !== result.id) throw Error('Codex 回合不匹配。')
        if (result.status === 'interrupted') this.cancelled = true
        else if (result.status !== 'completed') throw failure(result.error?.message)
      }
    } finally {
      clearTimeout(this.stopTimer)
      this.active = false
      this.emit({ type: 'steerReady', enabled: false })
      this.items.clear()
      this.changes.clear()
      this.deepseekTools?.clear()
      this.turn = ''
      this.early = []
      this.completion = undefined
      this.activity.flush()
      this.flush()
      this.dismissApprovals()
    }
  }

  async steer(text: string) {
    if (!this.active || this.cancelled || !this.connected) throw Error('本轮已结束，追加内容未发送。')
    if (this.acp) {
      if (!this.acpSteering) throw Error('当前助手不支持即时追加。')
      const result = await this.call('_session/steering', {
        sessionId: this.session, prompt: [{ type: 'text', text }],
      }, 10000)
      if (result.outcome !== 'injected') throw Error('助手未确认追加，请检查当前回复。')
    } else {
      const turn = this.turn
      if (!turn) throw Error('请等待当前回合开始。')
      const result = await this.call('turn/steer', {
        threadId: this.session, expectedTurnId: turn, input: [{ type: 'text', text, text_elements: [] }],
      }, 10000)
      if (result.turnId !== turn) throw Error('未能确认追加到当前回合，请检查回复。')
    }
  }

  stop() {
    if (!this.active || this.cancelled) return
    this.cancelled = true
    this.dismissApprovals()
    if (this.acp) this.write({ method: 'session/cancel', params: { sessionId: this.session } })
    else if (this.turn) this.interrupt()
    this.stopTimer = setTimeout(() => this.fail(Error('助手没有响应停止请求，连接已关闭。')), 4000)
  }

  private interrupt() {
    this.call('turn/interrupt', { threadId: this.session, turnId: this.turn }, 4000)
      .catch(error => { if (this.cancelled && this.active) this.fail(error) })
  }

  private receive(packet: Packet) {
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw Error('助手协议数据无效。')
    const { id, method, params = {} } = packet
    if (!method) {
      const pending = this.pending.get(id)
      if (!pending) return
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (packet.error && this.agent === 'cursor' && (packet.error.code === -32000 ||
          pending.method === 'authenticate' && /login|authenticate|browser|credentials/i.test(String(packet.error.data?.message || packet.error.message)))) {
        pending.reject(Error('请先登录 Cursor CLI，再重试。'))
      } else if (packet.error && this.agent === 'trae') {
        const message = [packet.error.data?.message,packet.error.message].filter(value => typeof value === 'string').join(' ')
        if (/entitlement|subscription|会员可使用|升级权益|订阅权限/i.test(message))
          pending.reject(Error('当前账号没有 TRAE CLI 使用权限，请切换至已开通的个人或企业账号。'))
        else if (packet.error.code === -32000 || /authenticat|unauthorized|401\b|未登录/i.test(message))
          pending.reject(Error('请先登录 TRAE，再重试。'))
        else if (/quota|rate limit|429\b|额度/i.test(message)) pending.reject(failure('quota'))
        else if (/403\b/i.test(message)) pending.reject(Error('TRAE 拒绝了本次请求，请检查账号权限。'))
        else if (['session/resume','session/load'].includes(pending.method ?? ''))
          pending.reject(Error('无法恢复 TRAE 会话，请确认工程与账号或新建对话。'))
        else pending.reject(Error('TRAE 请求未完成，请检查账号权限、网络和 CLI 版本。'))
      } else if (packet.error && this.agent === 'kimi') {
        const message = String(packet.error.message ?? '')
        if (packet.error.code === -32000 || /unauthorized|401\b|authenticat|log[ -]?in/i.test(message))
          pending.reject(Error('请先登录 Kimi Code，再重试。'))
        else if (/quota|rate limit|429\b/i.test(message)) pending.reject(failure('quota'))
        else if (packet.error.data?.code === 'turn.agent_busy') pending.reject(Error('Kimi 正在处理上一条消息，请稍后重试。'))
        else if (pending.method === 'session/resume' || pending.method === 'session/load')
          pending.reject(Error('无法恢复 Kimi 会话，请确认工程与 CLI 版本或新建对话。'))
        else pending.reject(Error('Kimi 请求未完成，请检查模型配置、网络和 CLI 版本。'))
      } else if (packet.error && this.agent === 'deepseek') {
        const message = String(packet.error.message ?? '')
        if (/no api key|api.?key|unauthorized|credential|authenticat|401\b|log[ -]?in/i.test(message))
          pending.reject(Error('DeepSeek 认证不可用。请在助手设置中打开「配置 DeepSeek」，登录或设置 API 密钥后重试。'))
        else if (/quota|rate limit|429\b/i.test(message)) pending.reject(failure('quota'))
        else if (pending.method === 'session/resume') pending.reject(Error('无法恢复 DeepSeek 会话，请确认工程与 CLI 版本或新建对话。'))
        else pending.reject(Error('DeepSeek 请求未完成，请检查模型配置、网络和 CLI 版本。'))
      } else if (packet.error) pending.reject(failure(packet.error.message))
      else {
        if (pending.method === 'turn/start') {
          const turn = packet.result?.turn
          if (typeof turn?.id !== 'string' || !turn.id) return pending.reject(Error('Codex 未返回有效的回合。'))
          this.beginTurn(turn.id)
        }
        pending.resolve(packet.result ?? {})
      }
      return
    }
    const matches = this.active && !this.cancelled && (this.acp
      ? params.sessionId === this.session
      : params.threadId === this.session && !!this.turn && (params.turnId ?? params.turn?.id) === this.turn)
    if (id != null) {
      if ((typeof id !== 'number' && typeof id !== 'string') || String(id).length > 256) throw Error('助手请求标识无效。')
      if (matches && this.permission(id, method, params)) return
      this.write({ id, error: { code: -32601, message: 'Unsupported or inactive request' } })
      return
    }
    if (this.connected && !this.acp && method === 'account/rateLimits/updated') {
      this.emit({ type: 'quotaChanged' })
      return
    }
    if (this.connected && !this.acp && method === 'account/updated')
      return this.fail(Error('Codex 账号状态已变化，请重新连接。'))
    if (!this.active) return
    if (!this.acp && params.threadId === this.session) {
      // The start reply is authoritative. Older turns can still be draining on the same thread.
      if (!this.turn && (params.turnId || params.turn?.id) && (
        ['item/agentMessage/delta','turn/plan/updated','turn/completed','turn/diff/updated','error'].includes(method)
        || (['item/started','item/completed'].includes(method) && params.item?.type !== 'reasoning')
      )) {
        if (method === 'item/completed' && params.item?.type === 'imageGeneration')
          this.earlyImageSize += this.frame.length
        else this.earlySize += this.frame.length
        if (this.earlySize > 2 * 1024 * 1024 || this.earlyImageSize > 12 * 1024 * 1024 || this.early.length >= 512)
          throw Error('回合确认前收到过多消息，请重试。')
        this.early.push(packet)
        return
      }
      if (method === 'turn/completed' && this.turn && params.turn?.id === this.turn)
        this.completion?.resolve(params.turn)
      if (method === 'serverRequest/resolved') this.removeApproval(params.requestId)
      if (method === 'error' && !params.willRetry && params.turnId === this.turn)
        this.completion?.reject(failure(params.error?.message))
    }
    if (!matches) return
    if (this.acp && method === 'session/update') {
      const update = params.update
      // The CLI sends this advisory as assistant text just before the actual RPC error.
      if (this.agent === 'trae' && update?.sessionUpdate === 'agent_message_chunk' &&
          typeof update.content?.text === 'string' && update.content.text.trim() === 'Warning: Automatic continuation of background results is paused after this turn failed. Resolve the error, then send a message to continue.') return
      if (update?.sessionUpdate === 'config_option_update') this.controls.config(update.configOptions)
      if (update?.sessionUpdate === 'usage_update') {
        this.usageReceived = true
        this.onUsage?.()
      }
      if (update) {
        const event = this.agent === 'kimi' ? kimiUpdate(update, this.activity.review)
          : this.deepseekTools?.update(update, this.activity.review) ?? update
        this.activity.acp(event, this.text.length)
      }
      if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
        this.append(update.content.text, typeof update.messageId === 'string' ? update.messageId : '')
      if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'image')
        this.outputImage(update.content.data, update.content.mimeType)
    } else if (!this.acp) {
      this.activity.codex(method, params, this.text.length)
      const item = params.item
      if ((method === 'item/started' || method === 'item/completed') &&
          item?.type === 'agentMessage' && item.phase === 'final_answer') {
        // Some versions only report the phase after the final deltas have streamed.
        this.finalOffset ??= this.text.length - (this.items.get(item.id) ?? 0)
      }
      if (method === 'item/agentMessage/delta') {
        if (typeof params.delta !== 'string' || !params.delta) return
        if (typeof params.itemId !== 'string' || params.itemId.length > 512 || this.items.size > 512)
          throw Error('助手消息标识无效。')
        this.append(params.delta, params.itemId)
        this.items.set(params.itemId, (this.items.get(params.itemId) || 0) + params.delta.length)
      }
      if (method === 'item/completed' && item?.type === 'agentMessage' && typeof item.text === 'string') {
        const seen = this.items.get(item.id) ?? 0
        this.append(item.text.slice(seen), item.id)
        this.items.delete(item.id)
      }
      if (method === 'item/completed' && item?.type === 'imageGeneration')
        this.outputImage(item.result, undefined, item.savedPath, !!item.failure || item.status === 'failed')
      if (method === 'item/started' && item?.type === 'fileChange') {
        if (this.changes.size < 8) this.changes.set(item.id, JSON.stringify(item.changes ?? []).slice(0, 8193))
      }
    }
  }

  private outputImage(data: unknown, mimeType?: unknown, saved?: unknown, failed = false) {
    if (this.replyImages.length > 8) return
    this.activity.flush()
    this.flush()
    const path = projectPath(this.root,saved)
    const image: ReplyImage = { id:randomUUID(), at:this.text.length, path }
    let file: ImageInput | undefined
    if (this.replyImages.length === 8) image.error = '仅展示本轮前 8 张图片。'
    else if (failed) image.error = '图片生成失败。'
    else if (data) {
      try {
        const decoded = inlinePicture(data,mimeType,maxImageSize - this.imageBytes)
        this.imageBytes += decoded.size
        file = decoded.file
      } catch (error) {
        if (!path) image.error = error instanceof Error ? error.message : '无法读取图片。'
      }
    } else if (!path) image.error = saved ? '图片在工程范围之外。' : '助手未返回可预览的图片。'
    this.replyImages.push(image)
    this.emit({ type:'picture', image, file })
  }

  private beginTurn(id: unknown) {
    if (!this.turn && typeof id === 'string' && id) {
      this.turn = id
      if (!this.cancelled) this.emit({ type: 'steerReady', enabled: true })
      if (this.cancelled) this.interrupt()
      for (const packet of this.early.splice(0)) {
        if ((packet.params.turnId ?? packet.params.turn?.id) === id) this.receive(packet)
      }
    }
  }

  private append(chunk: unknown, messageId = '') {
    if (typeof chunk !== 'string' || !chunk) return
    this.activity.flush()
    const text = messageId && this.messageId && messageId !== this.messageId ? '\n\n' + chunk : chunk
    this.messageId = messageId
    if (this.text.length + text.length > 512 * 1024) throw Error('回复超过长度限制，请缩小问题范围。')
    this.text += text
    this.buffer += text
    this.flushTimer ??= setTimeout(() => this.flush(), 32)
  }

  private flush() {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    if (this.buffer) this.emit({ type: 'text', text: this.buffer })
    this.buffer = ''
  }

  private permission(id: RequestId, method: string, params: Packet) {
    let details = ''
    let answer: (allow: boolean) => object
    let allowed = false
    if (this.acp && method === 'session/request_permission') {
      const options = Array.isArray(params.options) ? params.options : []
      const option = (kind: string) => options.find((item: Packet) =>
        item?.kind === kind && typeof item.optionId === 'string')?.optionId
      const allowOnce = option('allow_once')
      const rejectOnce = option('reject_once')
      const tool = params.toolCall
      if (this.agent === 'trae' && (!rejectOnce || !allowOnce || rejectOnce === allowOnce ||
          !tool?.rawInput || typeof tool.rawInput !== 'object' || Object.keys(tool.rawInput).length === 0)) {
        this.write({ id, result: { outcome: { outcome: 'cancelled' } } })
        this.emit({ type: 'warning', text: '无法确认 TRAE 的操作详情，已取消本次请求。' })
        return true
      }
      if (this.agent === 'kimi' && (allowOnce !== 'approve_once' || rejectOnce !== 'reject')) {
        this.write({ id, result: { outcome: { outcome: 'cancelled' } } })
        this.emit({ type: 'warning', text: 'Kimi 请求了暂不支持的选项，已取消本次选择。' })
        return true
      }
      details = this.agent === 'kimi' ? kimiApproval(tool, this.root, this.activity.review)
        : this.deepseekTools ? this.deepseekTools.permission(tool?.toolCallId)
        : [tool?.title, tool?.rawInput && JSON.stringify(tool.rawInput, null, 2)].filter(Boolean).join('\n')
      allowed = !!allowOnce && !!details
      answer = allow => {
        const optionId = allow ? allowOnce : rejectOnce
        return { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
      }
    } else if (!this.acp && (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval')) {
      const network = params.networkApprovalContext
      const target = network ? JSON.stringify(network) : method === 'item/fileChange/requestApproval'
        ? this.changes.get(params.itemId) : params.command
      details = [params.reason, params.cwd, target].filter(Boolean).join('\n')
      allowed = !!target && !params.additionalPermissions && !params.grantRoot &&
        (!params.availableDecisions || (Array.isArray(params.availableDecisions) && params.availableDecisions.includes('accept')))
      answer = allow => ({ decision: allow ? 'accept' : 'decline' })
    } else if (!this.acp && method === 'item/permissions/requestApproval') {
      this.write({ id, result: { permissions: {}, scope: 'turn' } })
      this.emit({ type: 'warning', text: '已拒绝扩大权限范围' })
      return true
    } else return false
    if (!allowed || details.length > 8192 || this.approvals.length >= 8) {
      this.write({ id, result: answer(false) })
      this.emit({ type: 'warning', text: '无法安全确认操作，已拒绝' })
      return true
    }
    this.approvals.push({ id, token: randomUUID(), details, answer })
    if (this.approvals.length === 1) this.showApproval()
    return true
  }

  private showApproval() {
    const next = this.approvals[0]
    this.emit({ type: 'approval', token: next?.token ?? '', details: next?.details ?? '' })
  }

  private removeApproval(id: RequestId) {
    const index = this.approvals.findIndex(item => item.id === id)
    if (index < 0) return
    this.approvals.splice(index, 1)
    if (!index) this.showApproval()
  }

  decide(token: string, allow: boolean) {
    const request = this.approvals[0]
    if (!request || request.token !== token || typeof allow !== 'boolean') throw Error('此授权请求已失效。')
    this.write({ id: request.id, result: request.answer(allow) })
    this.removeApproval(request.id)
  }

  private dismissApprovals() {
    if (!this.approvals.length) return
    for (const request of this.approvals.splice(0)) this.write({ id: request.id, result: request.answer(false) })
    this.showApproval()
  }

  private fail(error: Error) {
    if (this.closed) return
    this.emit({ type: 'closed', text: error.message })
    void this.close(error)
  }

  close(error = Error('助手连接已关闭。')): Promise<void> {
    if (this.ending) return this.ending
    this.closed = true
    this.controls.close()
    this.activity.flush()
    this.flush()
    clearTimeout(this.stopTimer)
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    this.completion?.reject(error)
    this.dismissApprovals()
    const child = this.child
    child.stdin.end()
    const force = setTimeout(() => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
      if (process.platform === 'win32' && process.env.SystemRoot) {
        execFile(join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, timeout: 3000 }, failure => {
            if (failure && child.exitCode === null && child.signalCode === null) child.kill()
          })
      } else child.kill('SIGKILL')
    }, 1200)
    this.ending = this.exited.then(() => {
      clearTimeout(force)
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
    })
    return this.ending
  }
}
