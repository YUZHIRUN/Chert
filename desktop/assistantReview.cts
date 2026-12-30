import { open, realpath, lstat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'

const fileLimit = 512 * 1024
const turnLimit = 4 * 1024 * 1024
type Snapshot = { text: string; version: string }
type Evidence = { patch: string } | { before: string | null; after: string | null }
type Scope = { owner: number; root: string; agent: string; session: string; turn: string }
type Review = {
  path: string; before: string | null; after: string | null; version?: string; observed?: boolean
  state: 'ready' | 'readonly' | 'kept' | 'undone'
}
type Packet = Record<string, any>
export type ReviewClient = {
  opened?: Set<string>
  observe?: (listener: (path: string, source?: 'editor') => void) => () => void
  dirty?: (path: string) => boolean
  restore?: (path: string, expected: string, replacement: string) => Promise<unknown>
}

export function localPath(root: string, value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 1000) return ''
  // ACP edit completion can use a URL pathname (/C:/...) after a native start path.
  const native = process.platform === 'win32' && /^\/[a-z]:\//i.test(value) ? value.slice(1) : value
  if (/[\x00-\x1f]/.test(native) || /^(?:file:|[\\/]{2})/i.test(native)) return ''
  const path = relative(root, resolve(root, native)).replaceAll('\\', '/')
  return isAbsolute(path) || /[:\x00-\x1f]|(^|\/)(?:\.\.|\.git)(?:\/|$)/i.test(path) ? '' : path
}

const key = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path

async function snapshot(root: string, path: string): Promise<Snapshot | undefined> {
  if (!path || localPath(root, path) !== path) return
  const file = resolve(root, path)
  try {
    if (relative(file, await realpath(file)) !== '') return
    const info = await lstat(file, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n || info.size > fileLimit) return
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(Number(info.size) + 1)
      const { bytesRead } = await handle.read(buffer)
      const end = await handle.stat({ bigint: true })
      if (end.ino !== info.ino || end.dev !== info.dev || end.ctimeNs !== info.ctimeNs ||
          bytesRead !== Number(info.size) || end.size !== info.size) return
      const bytes = buffer.subarray(0, bytesRead)
      const text = bytes.toString('utf8')
      if (text.includes('\0') || !Buffer.from(text).equals(bytes)) return
      return { text, version: [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs].join('/') }
    } finally { await handle.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('无法获取审阅版本', (error as NodeJS.ErrnoException).code)
    return
  }
}

// Apply only exact, ordered hunks in reverse. Fuzzy matching can select the user's
// copy of a duplicated line. A turn-wide diff is admissible for display only.
function reversePatch(after: string, patch: string): string | undefined {
  const newline = after.includes('\r\n') ? '\r\n' : '\n'
  const normalized = after.replaceAll('\r\n', '\n')
  if (normalized.includes('\r') || normalized.replaceAll('\n', newline) !== after) return
  const lines = normalized ? normalized.replace(/\n$/, '').split('\n') : []
  const edits = patch.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n')
  const result: string[] = []
  let cursor = 0
  let index = edits.findIndex(line => line.startsWith('@@ '))
  if (index < 0 || edits.slice(0, index).some(line => !/^(?:diff --git |index |--- |\+\+\+ )/.test(line))) return
  let changed = false
  while (index < edits.length) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(edits[index++]!)
    if (!match) return
    const removed = Number(match[2] ?? 1), added = Number(match[4] ?? 1)
    const start = Number(match[3]) - (added ? 1 : 0)
    if (start < cursor || start + added > lines.length) return
    while (cursor < start) result.push(lines[cursor++]!)
    const offset = result.length
    if (offset !== Number(match[1]) - (removed ? 1 : 0)) return
    while (index < edits.length && !edits[index]!.startsWith('@@ ')) {
      const line = edits[index++]!
      if (!/^[ +\-]/.test(line)) return
      const content = line.slice(1)
      if (line[0] !== '-' && lines[cursor++] !== content) return
      if (line[0] !== '+') result.push(content)
      if (line[0] !== ' ') changed = true
    }
    if (cursor !== start + added || result.length !== offset + removed) return
  }
  if (!changed) return
  return result.concat(lines.slice(cursor)).join(newline) + (after.endsWith('\n') ? newline : '')
}

export class TurnReview {
  private initial = new Map<string, string>()
  private seen = new Map<string, string>()
  private editorWrites = new Set<string>()
  private proposed = new Map<string, string>()
  private attempted = new Set<string>()
  private captures: Promise<void>[] = []
  private capacity = turnLimit
  private edits = new Map<string, Evidence[]>()
  private pending = new Map<string, { path: string; edit: Evidence }[]>()
  private patches = new Map<string, string>()
  private remaining = turnLimit
  private incomplete = false

  constructor(private readonly root: string, private readonly client: ReviewClient) {}

  async capture(attachments: string[]) {
    const files = new Set([...attachments.map(name => name.replace(/#L\d+(?:-L\d+)?$/, '')), ...this.client.opened ?? []])
    for (const file of [...files].slice(0, 40)) await this.captureFile(file)
  }

  private async captureFile(file: unknown) {
    const path = localPath(this.root, file)
    if (!path || this.attempted.has(key(path)) || this.capacity <= 0 || this.seen.has(key(path))) return
    this.attempted.add(key(path))
    if (this.client.dirty?.(resolve(this.root, path))) return
    const original = await snapshot(this.root, path)
    if (!original || original.text.length * 2 > this.capacity) return
    this.capacity -= original.text.length * 2
    this.initial.set(key(path), original.text)
  }

  prepare(paths: unknown[]) {
    for (const path of paths.slice(0, 40)) {
      if (this.captures.length >= 40) break
      const local = localPath(this.root,path)
      if (local) this.proposed.set(key(local),local)
      const previous = this.captures.at(-1)
      this.captures.push(previous ? previous.then(() => this.captureFile(path)) : this.captureFile(path))
    }
  }

  observe() {
    return this.client.observe?.((name, source) => {
      if (this.seen.size >= 80 && source !== 'editor') return
      const path = localPath(this.root, name)
      if (!path) return
      const id = key(path)
      if (source === 'editor' && this.editorWrites.size < 80) this.editorWrites.add(id)
      if (this.seen.size < 80 && !/(^|\/)(?:\.|node_modules\/|target\/)/i.test(path)) this.seen.set(id, path)
    })
  }

  private editorTouched(id: string) {
    // After a bulk replacement we cannot rule out an editor write beyond the tracking limit.
    return this.editorWrites.size >= 80 || this.editorWrites.has(id)
  }

  concurrentEdits(path: string): readonly Evidence[] | undefined {
    const id = key(path)
    if (this.editorTouched(id)) return this.edits.get(id) ?? []
  }

  private remember(path: string, edit: Evidence) {
    const list = this.edits.get(key(path)) ?? []
    if (list.length >= 40 || this.edits.size >= 40) { this.incomplete = true; return }
    list.push(edit)
    this.edits.set(key(path), list)
  }

  aggregate(diff: unknown) {
    this.patches.clear()
    if (typeof diff !== 'string' || diff.length > 1024 * 1024) return
    for (const part of diff.split(/^diff --git /m).slice(1, 41)) {
      const path = localPath(this.root, part.match(/^\+\+\+ b\/(.+?)\r?$/m)?.[1])
      if (path) this.patches.set(key(path), part.slice(part.indexOf('\n') + 1))
    }
  }

  codex(files: Packet[]) {
    for (const file of files) {
      const path = localPath(this.root, file?.path)
      if (!path) continue
      if (typeof file.diff !== 'string' || (this.remaining -= file.diff.length * 2) < 0 ||
          file.kind?.move_path || file.kind?.movePath) { this.incomplete = true; continue }
      if (file.kind?.type === 'update') this.remember(path, { patch: file.diff })
      else if (file.kind?.type === 'add') this.remember(path, { before: null, after: file.diff })
      else if (file.kind?.type === 'delete') this.remember(path, { before: file.diff, after: null })
      else this.incomplete = true
    }
  }

  // Some ACP servers report literal replacements but no diff. Reconstruct only an unambiguous edit
  // against the captured version. finish() still requires an exact match with the file on disk.
  literalEdit(file: unknown, from: unknown, to: unknown) {
    const path = localPath(this.root, file)
    if (!path || typeof from !== 'string' || !from || typeof to !== 'string' || from === to) return
    const last = this.edits.get(key(path))?.at(-1)
    const oldText = last ? ('after' in last ? last.after : null) : this.initial.get(key(path))
    if (oldText == null || oldText.length + to.length > fileLimit) return
    const index = oldText.indexOf(from)
    if (index < 0 || oldText.lastIndexOf(from) !== index) return
    return { type:'diff', path, oldText, newText:oldText.replace(from, () => to) }
  }

  acp(id: string, status: string, content: unknown) {
    if (Array.isArray(content)) {
      const edits = []
      for (const item of content.slice(0, 40)) {
        if (item?.type !== 'diff') continue
        const path = localPath(this.root, item.path)
        if (!path) continue
        const before = item.oldText ?? null, after = item.newText
        if ((before !== null && typeof before !== 'string') || typeof after !== 'string' ||
            (this.remaining -= ((before?.length ?? 0) + after.length) * 2) < 0 || this.pending.size >= 40) {
          this.incomplete = true
          continue
        }
        edits.push({ path, edit: { before, after } })
      }
      if (edits.length) this.pending.set(id, edits)
    }
    if (status === 'completed') for (const { path, edit } of this.pending.get(id) ?? []) this.remember(path, edit)
    if (status === 'failed' || status === 'completed') this.pending.delete(id)
  }

  async finish(changes: readonly { path: string }[], includeObserved = true, interrupted = false) {
    await this.captures.at(-1)
    // A CLI can exit before either the completed tool event or the file watcher arrives.
    if (interrupted) {
      for (const [id,path] of this.proposed) if (this.initial.has(id)) this.seen.set(id,path)
    }
    const reviews: Review[] = []
    let budget = turnLimit
    const candidates: { path: string; observed?: boolean }[] = changes.slice(0, 40)
    const reported = new Set(candidates.map(change => key(change.path)))
    for (const [id, path] of this.seen) {
      if (!includeObserved || candidates.length >= 40) break
      // File watchers can report metadata changes and reads. Without a baseline there is nothing to compare.
      if (this.initial.has(id) && !reported.has(id) && !this.editorTouched(id)) candidates.push({ path, observed: true })
    }
    for (const { path, observed } of candidates) {
      if (!path || localPath(this.root, path) !== path) continue
      const id = key(path)
      const initial = this.initial.get(id)
      const current = await snapshot(this.root, path)
      const dirty = this.client.dirty?.(resolve(this.root, path))
      if (observed && (dirty || !current || current.text === initial)) continue
      const edits = observed ? [] : this.edits.get(id) ?? []
      const last = edits.at(-1)
      const after = last && 'after' in last ? last.after : current?.text
      if (after === undefined) continue
      let before: string | null | undefined = after
      for (const edit of edits.slice().reverse()) {
        if ('patch' in edit) before = before == null ? undefined : reversePatch(before, edit.patch)
        else before = edit.after === before ? edit.before : undefined
        if (before === undefined || (before?.length ?? 0) > fileLimit) break
      }
      const verified = !observed && !this.incomplete && edits.length > 0 && edits.every(edit =>
        'patch' in edit || (edit.before !== null && edit.after !== null)) &&
        initial !== undefined && initial === before && current?.text === after &&
        !dirty && !this.editorTouched(id)
      if (!edits.length || before === undefined) {
        if (this.editorTouched(id)) continue
        const patch = this.patches.get(id)
        before = initial ?? (patch && after != null ? reversePatch(after, patch) : undefined)
      }
      if (before === undefined || before === after) continue
      const cost = 2 * ((before?.length ?? 0) + (after?.length ?? 0))
      if (cost > budget || Math.max(before?.length ?? 0, after?.length ?? 0) > fileLimit) continue
      budget -= cost
      reviews.push({ path, before, after, observed, version: current?.version, state: verified ? 'ready' : 'readonly' })
    }
    return reviews
  }
}

type Entry = { scope: Scope; files: Review[]; cost: number }

export class ReviewBook {
  private entries = new Map<string, Entry>()

  store(scope: Scope, files: Review[]) {
    if (!files.length) return
    const cost = files.reduce((sum, file) => sum + 2 * ((file.before?.length ?? 0) + (file.after?.length ?? 0)), 0)
    this.entries.set(scope.turn, { scope, files, cost })
    let total = 0
    for (const [id, entry] of [...this.entries].reverse()) {
      total += entry.cost
      if (total > 16 * 1024 * 1024) this.entries.delete(id)
    }
    while (this.entries.size > 24) this.entries.delete(this.entries.keys().next().value!)
  }

  release(owner?: number, root?: string, agent?: string, session?: string) {
    for (const [id, { scope }] of this.entries) {
      if ((owner == null || owner === scope.owner) && (!root || root === scope.root) &&
          (!agent || agent === scope.agent) && (!session || session === scope.session)) this.entries.delete(id)
    }
  }

  private files(scope: Scope) {
    const entry = this.entries.get(scope.turn)
    if (!entry || entry.scope.root !== scope.root || entry.scope.session !== scope.session ||
        entry.scope.agent !== scope.agent || entry.scope.owner !== scope.owner) return
    return entry.files
  }

  private find(scope: Scope, path: string) {
    return this.files(scope)?.find(file => file.path === path)
  }

  describe(scope: Scope, changes?: { path: string; observed?: boolean }[]) {
    const files = this.files(scope)
    return {
      // Older transcripts mixed unverified watch notifications into the agent's edits.
      changes: changes?.filter(change => !change.observed).map(change => {
        const file = files?.find(file => file.path === change.path)
        return file ? { ...change, review: file.state } : change
      }),
      otherChanges: files?.filter(file => file.observed).map(({ path, state }) => ({ path, review: state, observed: true })),
    }
  }

  async request(scope: Scope, path: string, action: 'reviewFile' | 'keepFile' | 'undoFile', client: ReviewClient) {
    const file = this.find(scope, path)
    if (!file) throw Error('此审阅版本已过期，请查看当前文件。')
    if (file.observed && action !== 'reviewFile') throw Error('同期文件变化仅可查看。')
    const absolute = resolve(scope.root, path)
    const current = await snapshot(scope.root, path)
    if (this.find(scope, path) !== file) throw Error('此审阅已关闭。')
    const reason = client.dirty?.(absolute) ? '文件有未保存的编辑' :
      current?.version !== file.version || (current?.text ?? null) !== file.after ? '文件已在任务后更改' :
      file.state === 'readonly' ? '无法核实全部修改来源' : ''
    if (action === 'undoFile') {
      if (file.state !== 'ready' || reason || file.before === null || file.after === null || !client.restore)
        throw Error((reason || '当前版本不可撤销') + '，已保留当前内容。')
      await client.restore(absolute, file.after, file.before)
      file.state = 'undone'
    } else if (action === 'keepFile' && file.state !== 'undone') file.state = 'kept'
    return { path, absolute, observed: file.observed, state: file.state, before: file.before, after: file.after,
      reason: file.state === 'undone' || file.state === 'kept' ? '' : reason,
      current: action === 'reviewFile' && current && current.text !== file.after ? current.text : undefined }
  }
}
