import { execFile, spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { localPath, type TurnReview } from './assistantReview.cjs'

type Packet = Record<string, any>

export function kimiLimits(payload: Packet) {
  if (payload?.code !== 0 || payload.data?.kind !== 'ok') {
    if ([401,403].includes(payload?.data?.status)) throw Error('请重新登录 Kimi Code 后刷新用量。')
    throw Error('无法获取 Kimi 会员额度，请检查登录状态和会员权益。')
  }
  const usages = payload.data.quota?.usages
  const limits = []
  for (const [key, name] of [['limit5h','5 小时'], ['limit7d','每周'], ['monthTotal','每月']]) {
    const entry = usages?.[key]
    const ratio = entry?.usedRatio
    if (!Number.isFinite(ratio) || ratio < 0) continue
    const reset = typeof entry.resetAt === 'string' ? Date.parse(entry.resetAt) : NaN
    limits.push({ name, left: Math.max(0, Math.round((1 - ratio) * 100)),
      reset: Number.isFinite(reset) && reset > 0 ? reset : undefined })
  }
  if (!limits.length) throw Error('Kimi 未返回会员额度，请在 Kimi Code 中使用 /usage 核实。')
  return limits
}

export async function readKimiLimits(program: string, cancel: AbortSignal) {
  if (!isAbsolute(program)) throw Error('找不到 Kimi Code CLI。')
  cancel.throwIfAborted()
  const controller = new AbortController()
  const signal = AbortSignal.any([cancel, controller.signal, AbortSignal.timeout(20000)])
  // The CLI owns OAuth. JSON mode only exposes a temporary token scoped to this loopback server.
  const child = spawn(program, ['server','--json','--host','127.0.0.1','--port','0'], {
    cwd: homedir(), windowsHide:true, stdio:['ignore','pipe','ignore'],
    env:{ ...process.env, KIMI_DISABLE_TELEMETRY:'1', NO_OPEN_BROWSER:'1' },
  })
  const stopped = () => controller.abort()
  child.once('error', stopped)
  child.once('exit', stopped)
  child.stdout.once('error', stopped)
  let data
  try {
    const ready = await new Promise<Packet>((resolve,reject) => {
      let buffer = ''
      signal.addEventListener('abort', () => reject(Error('closed')), {once:true})
      child.stdout.setEncoding('utf8').on('data', chunk => {
        buffer += chunk
        if (buffer.length > 16384) return stopped()
        const end = buffer.indexOf('\n')
        if (end < 0) return
        child.stdout.pause()
        try { resolve(JSON.parse(buffer.slice(0,end))) } catch { stopped() }
      })
    })
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(ready?.origin) ||
        typeof ready.token !== 'string' || !/^[a-zA-Z0-9_-]{20,256}$/.test(ready.token)) throw Error('invalid server')
    const response = await fetch(ready.origin + '/api/v1/oauth/usage', {
      signal, redirect:'error', headers:{Authorization:'Bearer ' + ready.token},
    })
    if (!response.ok) throw Error('usage unavailable')
    data = await response.json()
  } catch {
    if (cancel.aborted) throw Error('已取消用量查询。')
    if (signal.reason?.name === 'TimeoutError') throw Error('Kimi 用量查询超时，请稍后刷新。')
    throw Error('无法读取 Kimi 用量，请更新 Kimi Code CLI 并确认已登录。')
  } finally {
    controller.abort()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  return kimiLimits(data)
}

export function loginKimi(program: string, signal: AbortSignal, show: (code: string) => void) {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(program, ['login'], {
      cwd: homedir(), windowsHide: true, signal, timeout: 12 * 60_000, maxBuffer: 128 * 1024,
      env: { ...process.env, NO_COLOR: '1', KIMI_DISABLE_TELEMETRY: '1' },
    }, error => {
      if (error) reject(Error('Kimi 登录未完成，请重新登录或更新 CLI。'))
      else resolve()
    })
    child.stdin?.end()
    // Only the short device code may cross into the renderer. The CLI owns the browser and tokens.
    let buffer = ''
    child.stderr?.setEncoding('utf8').on('data', chunk => {
      buffer = (buffer + chunk).slice(-2048)
      const code = buffer.match(/(?:^|\n)If the browser did not open, paste the URL above and enter code: ([A-Za-z0-9-]{4,24})\r?\n/)?.[1]
      if (code && !signal.aborted) {
        buffer = ''
        show(code)
      }
    })
  })
}

export function kimiApproval(tool: Packet | undefined, root: string, review?: TurnReview) {
  if (!tool || !Array.isArray(tool.content) || tool.content.length > 40) return ''
  const locations = Array.isArray(tool.locations) ? tool.locations : []
  if (locations.length > 40 || locations.some((item: Packet) => typeof item?.path !== 'string')) return ''
  const paths = new Set<string>(locations.map((item: Packet) => item.path))
  const details: string[] = []
  for (const item of tool.content) {
    if (item?.type === 'diff' && typeof item.path === 'string' && typeof item.newText === 'string' &&
        (item.oldText == null || typeof item.oldText === 'string')) {
      paths.add(item.path)
      details.push(item.path, '− ' + (item.oldText ?? ''), '+ ' + item.newText)
    } else if (item?.type === 'content' && item.content?.type === 'text' && typeof item.content.text === 'string') {
      details.push(item.content.text)
    } else return ''
  }
  if (!details.some(line => line.trim())) return ''
  if (paths.size) review?.prepare([...paths])
  const [diff, message] = tool.content
  if (tool.title === 'Edit' && paths.size === 1 && tool.content.length === 2 && diff?.type === 'diff') {
    const file = localPath(root, diff.path)
    if (file && message?.content?.text === 'Requesting approval to Editing ' + file &&
        [diff.oldText, diff.newText, file].every(value => typeof value === 'string' && value &&
          value === value.trim() && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(value)))
      return ['修改 ' + file, '', '− ' + diff.oldText, '+ ' + diff.newText].join('\n')
  }
  return [tool.title, ...[...paths].filter(path => !details.includes(path)), ...details].filter(Boolean).join('\n')
}

export function kimiUpdate(update: Packet, review?: TurnReview) {
  if (review && update.sessionUpdate === 'tool_call_update' && update.kind === 'read' &&
      update.status === 'in_progress' && Array.isArray(update.locations))
    review.prepare(update.locations.slice(0, 40).map((item: Packet) => item?.path))
  const input = update.rawInput
  if (!review || update.sessionUpdate !== 'tool_call_update' || update.kind !== 'edit' ||
      !input?.old_string || input.replace_all || !Array.isArray(update.content)) return update
  // Edit reports just the matched substring. Only expand an unambiguous match in our own snapshot.
  const content = update.content.map((part: Packet) => {
    if (part?.type !== 'diff' || part.oldText !== input.old_string || part.newText !== input.new_string) return part
    return review.literalEdit(part.path, part.oldText, part.newText) ?? part
  })
  return { ...update, content }
}
