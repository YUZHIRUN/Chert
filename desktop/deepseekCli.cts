import { fork, spawn } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import type { TurnReview } from './assistantReview.cjs'

export type DeepSeekCli = { program: string; args: string[] }

function outsideProjects(file: string, roots: string[]) {
  return roots.every(root => {
    const path = relative(root, file)
    return isAbsolute(path) || /^\.\.([\\/]|$)/.test(path)
  })
}

async function installedFile(file: string, roots: string[]) {
  if (!outsideProjects(file, roots)) return
  try {
    const path = await realpath(file)
    if (outsideProjects(path, roots) && (await stat(path)).isFile()) return path
  } catch (error) {
    if (!['ENOENT','ENOTDIR','EACCES','EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
}

export async function deepseekExecutable(paths: string[], roots: string[], roaming = process.env.APPDATA): Promise<DeepSeekCli> {
  const windows = process.platform === 'win32'
  const directories = new Set(paths.map(path => path.replace(/^"|"$/g,'')).filter(path =>
    isAbsolute(path) && !/^[\\/]{2}/.test(path) && !/(^|[\\/])node_modules([\\/]|$)/i.test(path) && outsideProjects(path, roots)))
  if (windows && roaming && isAbsolute(roaming)) directories.add(join(roaming,'npm'))
  // Resolve the npm package itself. Never execute a .cmd shim, or a homonymous distributed-shell binary.
  for (const directory of directories) {
    const folder = join(directory, windows ? 'node_modules' : '../lib/node_modules', '@deepseek-ai', 'dsh')
    const file = await installedFile(join(folder,'lib','bin.js'), roots)
    if (!file || relative(join(folder,'lib','bin.js'), file)) continue
    const manifest = await installedFile(join(folder,'package.json'), roots)
    if (!manifest || relative(join(folder,'package.json'),manifest) || (await stat(manifest)).size > 65536) continue
    try {
      const metadata = JSON.parse(await readFile(manifest,'utf8'))
      if (metadata.name !== '@deepseek-ai/dsh' || !/^(\.\/)?lib\/bin\.js$/.test(metadata.bin?.dsh)) continue
    } catch (error) {
      if (error instanceof SyntaxError) continue
      throw error
    }
    for (const location of directories) {
      const program = await installedFile(join(location, windows ? 'node.exe' : 'node'), roots)
      if (program) return { program, args:[file] }
    }
    throw Error('找不到 Node.js，请在助手设置中改用 Chert 管理。')
  }
  throw Error('找不到 DeepSeek Harness CLI，请在助手设置中安装。')
}

type Packet = Record<string, any>

export function deepSeekWallets(result: Packet) {
  if (result?.error === 'signedOut') throw Error('未登录或登录已失效')
  if (result?.error === 'missingKey') throw Error('未配置官方 API 密钥')
  if (result?.error === 'invalidKey') throw Error('API 密钥无效')
  if (result?.error === 'forbidden') throw Error('无权查询余额（403）')
  if (result?.error === 'rateLimited') throw Error('请求过于频繁，请稍后重试')
  if (result?.error === 'timeout') throw Error('连接超时，请重试')
  if (result?.error === 'unavailable') throw Error('查询失败，请检查网络或稍后重试')
  if (result?.error === 'unsupported') throw Error('当前 DeepSeek CLI 未提供余额服务，请更新 CLI。')
  if (!Array.isArray(result?.wallets) || !result.wallets.length || result.wallets.length > 12)
    throw Error('无法读取 DeepSeek 余额，请检查网络和 CLI 版本。')
  const labels = new Map([['normal','充值余额'],['bonus','赠送余额'],['total','可用余额']])
  return result.wallets.map((wallet: Packet) => {
    const name = labels.get(wallet?.kind)
    const {currency, amount} = wallet ?? {}
    if (!name || !['CNY','USD'].includes(currency) || typeof amount !== 'string' ||
        !/^-?(?:\d{1,16}(?:\.\d{0,24})?|\.\d{1,24})(?:e[+-]?\d{1,3})?$/i.test(amount) || !Number.isFinite(Number(amount)))
      throw Error('DeepSeek 返回的余额格式无法识别。')
    return {name, currency, amount}
  })
}

async function requestBalance(program: string, entry: string | undefined, route: string, signal: AbortSignal) {
  if (!isAbsolute(program) || !entry || !isAbsolute(entry)) throw Error('找不到 DeepSeek Harness CLI。')
  signal.throwIfAborted()
  return new Promise<Packet>((resolve,reject) => {
    const child = fork(join(__dirname, 'deepseekBalance.cjs'), [entry,route], {
      execPath:program, execArgv:[], cwd:homedir(), stdio:['pipe','ignore','ignore','ipc'],
      env:{...process.env, DSH_TELEMETRY_DISABLED:'1', DSH_PERMISSION_MODE:'read-only'},
    })
    let settled = false
    const stop = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
    const finish = (error?: string, reply?: Packet) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (error) {
        stop()
        reject(Error(error))
      } else {
        // Give the CLI a chance to close its profile before enforcing a hard timeout.
        const shutdown = setTimeout(stop, 3000).unref()
        child.once('exit', () => clearTimeout(shutdown))
        resolve(reply ?? {})
      }
    }
    const cancel = () => finish('已取消余额查询。')
    const timer = setTimeout(() => finish('DeepSeek 余额查询超时，请稍后刷新。'), 25000)
    signal.addEventListener('abort',cancel,{once:true})
    child.once('message', data => finish(undefined, data as Packet))
    child.once('error', () => finish('无法启动 DeepSeek 余额查询。'))
    child.once('exit', () => finish('DeepSeek 余额查询已退出，请检查 CLI 版本。'))
  })
}

function connection(result: Packet, success: string) {
  try {
    return {ok:true, message:success, balances:deepSeekWallets(result), available:result.available === false ? false : undefined}
  } catch (error) {
    return {ok:false, message:error instanceof Error ? error.message : '验证失败', balances:[]}
  }
}

export async function verifyDeepSeek(cli: DeepSeekCli, signal: AbortSignal) {
  const result = await requestBalance(cli.program, cli.args[0], 'verify', signal)
  return {account:connection(result.account ?? result, '已登录'), api:connection(result.api ?? result, '密钥有效')}
}

export async function readDeepSeekBalance(program: string, entry: string | undefined, model: string, signal: AbortSignal) {
  let route
  try { route = JSON.parse(model)?.[0] } catch { route = undefined }
  if (route !== 'deepseek-account' && route !== 'deepseek-official')
    throw Error('仅 DeepSeek 官方账户和官方 API 支持查询余额。')
  const result = await requestBalance(program, entry, route, signal)
  if (route === 'deepseek-account') return {balances:deepSeekWallets(result), plan:'账号'}
  const api = connection(result, '密钥有效')
  if (api.ok) return {balances:api.balances, plan:'API', notice:api.available === false ? 'API 余额不足。' : ''}
  const account = connection(await requestBalance(program,entry,'deepseek-account',signal), '已登录')
  if (!account.ok) throw Error(api.message + '。账号查询失败，' + account.message)
  return {balances:account.balances, plan:'账号', fallback:true,
    notice:api.message + '。仅显示账号余额，当前模型仍使用 API。'}
}

const kinds: Record<string,string> = {
  read:'read', read_image:'read', grep:'search', glob:'search', bash:'execute', pwsh:'execute',
  edit:'edit', write:'edit', apply_patch:'edit', web_fetch:'fetch', web_search:'fetch',
}

function permissionText(tool: string, input: Packet) {
  const { file_path, old_string, new_string, replace_all, justification, sandbox_permissions, ...other } = input
  if (tool !== 'edit' || typeof file_path !== 'string' || !file_path ||
      typeof old_string !== 'string' || !old_string || typeof new_string !== 'string' ||
      Object.keys(other).length || [file_path, old_string, new_string, justification].some(
        value => value !== undefined && (typeof value !== 'string' || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(value) || value !== value.trim())))
    return tool + '\n' + JSON.stringify(input, null, 2)
  const scope = sandbox_permissions === 'workspace-write' ? '工作区写入' :
    sandbox_permissions === 'danger-full-access' ? '完全访问' : ''
  if (!scope || (replace_all !== undefined && typeof replace_all !== 'boolean'))
    return tool + '\n' + JSON.stringify(input, null, 2)
  return [(replace_all ? '全部替换' : '修改') + ' ' + file_path + ' · ' + scope,
    justification, '', '− ' + old_string, '+ ' + new_string].filter(line => line !== undefined).join('\n')
}

export class DeepSeekTools {
  private calls = new Map<string, { details: string; edit?: Packet }>()

  clear() { this.calls.clear() }

  // Harness supplies only the call ID when requesting permission. Never infer the command from a later message.
  permission(id: unknown) {
    if (typeof id !== 'string') return ''
    const call = this.calls.get(id)
    if (!call) return ''
    const details = call.details
    call.details = ''
    return details
  }

  update(event: Packet, review?: TurnReview) {
    const { toolCallId:id, title, rawInput:input, status } = event
    if (typeof id !== 'string' || !id || id.length > 512) return event
    if (event.sessionUpdate === 'tool_call_update') {
      const call = this.calls.get(id)
      if (status === 'completed' || status === 'failed') this.calls.delete(id)
      if (status === 'completed' && call?.edit && !(Array.isArray(event.content) && event.content.some((part: Packet) => part?.type === 'diff'))) {
        const { file_path, old_string, new_string } = call.edit
        const diff = review?.literalEdit(file_path, old_string, new_string)
        if (diff) return { ...event, content:[diff] }
      }
      return event
    }
    if (event.sessionUpdate !== 'tool_call' || typeof title !== 'string' || event.kind !== 'other') return event
    if (this.calls.has(id)) throw Error('DeepSeek 重复使用了工具编号，已停止本轮。')
    const kind = Object.hasOwn(kinds, title) ? kinds[title] : 'tool'
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ...event, kind }
    const path = typeof input.file_path === 'string' ? input.file_path : ''
    const details = permissionText(title, input)
    if (this.calls.size < 32 && details.length <= 8192 && Object.keys(input).length && kind !== 'tool') {
      const edit = title === 'edit' && path && !input.replace_all ? input : undefined
      this.calls.set(id, { details, edit })
    }
    if (title === 'apply_patch' && typeof input.input === 'string') {
      const paths = String(input.input).slice(0,131072).split(/\r?\n/).flatMap(line =>
        line.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/)?.slice(1) ?? [])
      review?.prepare(paths)
    }
    const label = path || (kind === 'execute' ? input.command : input.pattern) || title
    return { ...event, kind, title:label, ...(kind === 'edit' && path ? {locations:[{path}]} : {}) }
  }
}

export function configureDeepSeek(cli: DeepSeekCli, signal: AbortSignal, open: (url: string) => Promise<void>) {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cli.program, [...cli.args, '--profile','web','--host','127.0.0.1','--port','0','--no-open'], {
      cwd:homedir(), windowsHide:true, stdio:['ignore','pipe','ignore'],
    })
    let failure: Error | undefined
    let opening = false
    let output = ''
    const stop = (message?: string) => {
      if (message) failure = Error(message)
      if (!child.killed) child.kill()
    }
    const cancel = () => stop()
    let timer = setTimeout(() => stop('启动配置页超时，请更新 DeepSeek CLI。'), 30000)
    signal.addEventListener('abort', cancel, { once:true })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (opening || signal.aborted || child.killed) return
      // The CLI prints a private, short-lived browser URL. Keep it out of renderer IPC and logs.
      output = (output + chunk).slice(-8192)
      const match = /(?:^|\n)dsh web: (http:\/\/127\.0\.0\.1:\d{1,5}\/\?token=[A-Za-z0-9_-]+)\r?\n/.exec(output)
      if (!match) return
      opening = true
      output = ''
      clearTimeout(timer)
      timer = setTimeout(() => stop('配置页已超时，若未保存请重新打开。'), 600000)
      open(match[1]).catch(() => stop('无法打开 DeepSeek 配置页。'))
    })
    child.stdout.on('error', () => stop('读取 DeepSeek 配置入口失败。'))
    child.on('error', () => stop('无法启动 DeepSeek CLI，请检查安装。'))
    child.on('close', () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) resolve()
      else reject(failure ?? Error('DeepSeek 配置服务已退出。'))
    })
  })
}
