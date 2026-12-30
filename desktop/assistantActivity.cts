import { diff } from 'node:util'
import { localPath, type TurnReview } from './assistantReview.cjs'

type Packet = Record<string, any>
type Change = { path: string; added?: number; removed?: number; preview?: string }
type Step = {
  label: string; status: string; kind: string; at: number; detail?: string
  recovered?: boolean; launchFailed?: boolean; fileCount?: number
}
type Context = { used: number; size?: number }
export type Activity = {
  steps: Step[]; changes: Change[]; summary: string; context?: Context; incomplete: boolean
}

function hunk(path: string, patch: string): Change {
  let added = 0, removed = 0
  const preview: string[] = []
  let body = !patch.includes('@@')
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) body = true
    else if (body && line[0] === '+') added++
    else if (body && line[0] === '-') removed++
    else continue
    if (preview.length < 24) preview.push(line.slice(0, 300))
  }
  return added || removed ? { path, added, removed, preview: preview.join('\n').slice(0, 3000) } : { path }
}

function compare(path: string, oldText: unknown, newText: unknown): Change {
  if (typeof newText !== 'string' || (oldText != null && typeof oldText !== 'string')) return { path }
  const first = oldText ?? ''
  if (first.length + newText.length > 128 * 1024 || typeof diff !== 'function') return { path }
  const lines = (text: string) => text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : []
  const before = lines(first), after = lines(newText)
  if (before.length + after.length > 2000) return { path }
  const changes = diff(after, before).filter(([kind]) => kind)
  return { path, added: changes.filter(([kind]) => kind === 1).length,
    removed: changes.filter(([kind]) => kind === -1).length,
    preview: changes.slice(0, 24).map(([kind, line]) => (kind === 1 ? '+' : '-') + line).join('\n').slice(0, 3000) }
}

export class TurnActivity {
  review?: TurnReview
  private steps = new Map<string, Step>()
  private files = new Map<string, Change>()
  private pending = new Map<string, Change[]>()
  private first = new Map<string, string>()
  private summary = ''
  private context?: Context
  private incomplete = false
  private aggregate = false
  private timer?: NodeJS.Timeout
  private processed = 0
  private position = 0
  private attempt?: { id: string; command: string; cwd: string; failed: string[] }
  constructor(private readonly root: string, private readonly send: (activity: Activity) => void) {}

  start() {
    this.steps.clear()
    this.attempt = undefined
    this.files.clear()
    this.pending.clear()
    this.first.clear()
    this.summary = ''
    this.incomplete = this.aggregate = false
    this.processed = this.position = 0
  }

  private step(id: unknown, text: unknown, status?: string, kind?: string, detail?: unknown) {
    if (typeof id !== 'string' || id.length > 512) return
    const previous = this.steps.get(id)
    if (!previous && this.steps.size >= 512) return
    const label = typeof text === 'string' && text ? text.slice(0, 160) : previous?.label
    if (!label) return
    const command = typeof detail === 'string' && detail ? detail.slice(0, 1024) : previous?.detail
    if ((kind ?? previous?.kind) !== 'execute' && kind !== 'plan') this.attempt = undefined
    this.steps.set(id, {
      ...previous,
      label, status: status ?? previous?.status ?? 'running', at: previous?.at ?? this.position,
      kind: kind ?? previous?.kind ?? 'tool', detail: command,
    })
  }

  // Compare the original command, never the clipped display label. A parallel
  // invocation or an intervening operation cannot confirm a successful retry.
  private execution(id: string, first: boolean, input: Packet, output?: unknown) {
    const step = this.steps.get(id)
    if (!step || step.kind !== 'execute') return
    if (step.status === 'failed' && typeof output === 'string' &&
        /failed to create unified exec process|app runtime provisioning service is unavailable/i.test(output.slice(0, 1024))) {
      step.launchFailed = true
    }
    const last = this.attempt
    if (!first && last?.id !== id) return
    const command = input.command ?? (first ? undefined : last?.command)
    const cwd = input.cwd ?? input.workdir ?? (first ? this.root : last?.cwd)
    if (typeof command !== 'string' || !command.trim() || command.length > 16384 || typeof cwd !== 'string') {
      this.attempt = undefined
      return
    }
    const same = last && last.command === command && last.cwd === cwd
    const failed = same && (!first || this.steps.get(last.id)?.status === 'failed') ? last.failed : []
    this.attempt = { id, command, cwd, failed }
    if (step.status === 'failed' && failed.at(-1) !== id) failed.push(id)
    if (step.status !== 'completed') return
    for (const key of failed) {
      const prior = this.steps.get(key)
      if (prior?.status === 'failed') this.steps.set(key, { ...prior, recovered:true })
    }
    this.attempt = undefined
  }

  private path(value: unknown) {
    return localPath(this.root, value)
  }

  private add(change: Change) {
    if (!change.path) return
    if (this.files.size < 40 || this.files.has(change.path)) this.files.set(change.path, change)
    else this.incomplete = true
  }

  private patch(text: unknown) {
    if (typeof text !== 'string' || text.length > 1024 * 1024) { this.incomplete = true; return }
    this.aggregate = true
    this.files.clear()
    const parts = text.split(/^diff --git /m)
    if (parts.length > 41) this.incomplete = true
    for (const part of parts.slice(0, 41)) {
      if (!part) continue
      const match = part.match(/^\+\+\+ b\/(.+?)\r?$/m) || part.match(/^--- a\/(.+?)\r?$/m)
      const path = this.path(match?.[1])
      if (!path) { this.incomplete = true; continue }
      this.add(hunk(path, part))
    }
  }

  private usage(used: unknown, size: unknown) {
    if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0) return
    this.context = { used, size: typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : undefined }
  }

  acp(update: Packet, position = 0) {
    this.position = position
    if (update.sessionUpdate === 'usage_update') this.usage(update.used, update.size)
    else if (update.sessionUpdate === 'plan' && Array.isArray(update.entries)) {
      update.entries.slice(0, 16).forEach((entry: Packet, i: number) => this.step('plan' + i, entry?.content, entry?.status, 'plan'))
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const id = update.toolCallId
      if (typeof id !== 'string' || id.length > 512) return
      const previous = this.steps.get(id)
      const kind = update.kind || previous?.kind || 'tool'
      if (update.sessionUpdate === 'tool_call' && kind === 'edit' && Array.isArray(update.locations))
        this.review?.prepare(update.locations.slice(0, 40).map((location: Packet) => location?.path))
      this.review?.acp(id, update.status, update.content)
      const title = typeof update.title === 'string' ? update.title : ''
      const labels: Record<string,string> = { execute:'执行命令', read:'读取文件', edit:'编辑文件', search:'搜索工程', fetch:'获取资料' }
      const label = Object.hasOwn(labels, kind) ? labels[kind] : previous?.label ?? '调用工具'
      this.step(id, label, update.status, kind, title)
      if (kind === 'execute') this.execution(id, !previous, update.rawInput ?? {}, update.rawOutput?.message)
      if (Array.isArray(update.content) && this.pending.size < 40) {
        const edits: Change[] = []
        for (const item of update.content.slice(0, 40)) {
          if (item?.type !== 'diff') continue
          const path = this.path(item.path)
          if (!path) continue
          if (++this.processed > 100) { this.incomplete = true; break }
          const old = item.oldText ?? ''
          if (!this.first.has(path) && this.first.size < 40 && typeof old === 'string' && old.length < 32768)
            this.first.set(path, old)
          edits.push(compare(path, this.first.get(path) ?? old, item.newText))
        }
        if (edits.length) this.pending.set(id, edits)
      }
      if (update.status === 'completed') {
        const files = this.pending.get(id) ?? []
        for (const file of files) this.add(file)
        const step = this.steps.get(id)
        if (step && files.length) step.fileCount = new Set(files.map(file => file.path)).size
        this.pending.delete(id)
      }
      if (update.status === 'failed') this.pending.delete(id)
    } else return
    this.schedule()
  }

  codex(method: string, params: Packet, position = 0) {
    this.position = position
    const item = params.item
    if (method === 'thread/tokenUsage/updated') this.usage(params.tokenUsage?.last?.totalTokens, params.tokenUsage?.modelContextWindow)
    else if (method === 'turn/diff/updated') {
      this.patch(params.diff)
      this.review?.aggregate(params.diff)
    }
    else if (method === 'item/reasoning/summaryTextDelta' && typeof params.delta === 'string') {
      this.summary = (this.summary + params.delta).slice(0, 2800)
    } else if (method === 'turn/plan/updated' && Array.isArray(params.plan)) {
      params.plan.slice(0, 16).forEach((entry: Packet, i: number) => this.step('plan' + i, entry?.step, entry?.status, 'plan'))
    } else if (method === 'item/started' || method === 'item/completed') {
      const done = method === 'item/completed'
      if (!done && item?.type === 'fileChange' && Array.isArray(item.changes))
        this.review?.prepare(item.changes.slice(0, 40).map((file: Packet) => file?.path))
      const title: Record<string, string> = { commandExecution: '执行命令', fileChange: '修改文件', mcpToolCall: '调用工具', webSearch: '搜索资料', dynamicToolCall: '执行工具' }
      if (done && item?.type === 'reasoning' && Array.isArray(item.summary) && !this.summary)
        this.summary = item.summary.filter((s: unknown) => typeof s === 'string').join('\n').slice(0, 2800)
      if (!item || !Object.hasOwn(title, item.type)) { if (this.summary) this.schedule(); return }
      const failed = ['failed', 'declined', 'cancelled'].includes(item.status) ||
        (item.type === 'commandExecution' && typeof item.exitCode === 'number' && item.exitCode !== 0)
      const kind = item.type === 'commandExecution' ? 'execute' : item.type === 'fileChange' ? 'edit' : 'tool'
      const detail = item.command || item.tool || item.query || this.path(item.changes?.[0]?.path)
      const first = !this.steps.has(item.id)
      this.step(item.id, title[item.type], !done ? 'running' : failed ? 'failed' : 'completed', kind, detail)
      if (kind === 'execute') {
        if (item.status === 'declined' || item.status === 'cancelled') this.attempt = undefined
        else this.execution(item.id, first, item, item.aggregatedOutput ?? item.error?.message)
      }
      if (done && item.type === 'fileChange' && item.status === 'completed' && Array.isArray(item.changes) && item.changes.length <= 40) {
        this.review?.codex(item.changes)
        const step = this.steps.get(item.id)
        const count = new Set(item.changes.map((file: Packet) => this.path(file?.path)).filter(Boolean)).size
        if (step && count) step.fileCount = count
      }
      if (!this.aggregate && done && item.type === 'fileChange' && item.status === 'completed' && Array.isArray(item.changes)) {
        for (const file of item.changes.slice(0, 40)) {
          const path = this.path(file?.path)
          if (path && typeof file.diff === 'string') {
            if (file.kind?.type === 'add' || file.kind?.type === 'delete')
              this.add(file.kind.type === 'add' ? compare(path, '', file.diff) : compare(path, file.diff, ''))
            else this.add(hunk(path, file.diff))
          }
        }
      }
    } else return
    this.schedule()
  }

  private schedule() {
    this.timer ??= setTimeout(() => this.flush(), 100)
  }

  private changes(review = this.review) {
    const changes = [...this.files.values()]
    if (!review) return changes
    // A turn-wide diff can include the user's edits. Only count lines from an isolated tool edit.
    return changes.flatMap<Change>(file => {
      const edits = review.concurrentEdits(file.path)
      if (!edits) return [file]
      if (!edits.length) return []
      const edit = edits.length === 1 ? edits[0] : undefined
      if (edit && !this.aggregate) return [file]
      if (edit && 'patch' in edit && edit.patch.length <= 128 * 1024) return [hunk(file.path, edit.patch)]
      return [{ path: file.path }]
    })
  }

  flush() {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.send({ steps: [...this.steps.values()], changes: this.changes(), summary: this.summary, context: this.context, incomplete: this.incomplete })
  }

  record(duration: number, review = this.review) {
    return {
      duration, context: this.context, summary: this.summary, incomplete: this.incomplete,
      steps: [...this.steps.values()].map(({ detail, ...step }) => step),
      changes: this.changes(review).map(({ preview, ...file }) => file),
    }
  }
}
