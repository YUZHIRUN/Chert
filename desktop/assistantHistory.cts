import { randomUUID } from 'node:crypto'
import { appendFile, open, rename, stat, unlink, type FileHandle } from 'node:fs/promises'

import type { Agent } from './agentProtocol.cjs'

export type Turn = {
  agent?: Agent
  branch?: { session: string; title: string; turn: string; position: number }
  steers?: string[]
  replyImages?: import('./assistantMedia.cjs').ReplyImage[]
  key: string; id: string; input: string; text: string; stopped: boolean; interrupted?: boolean; first: boolean
  session?: string; updated?: number; title?: string; attachments?: string[]; offsets?: (number | null)[]
}
export type SearchCursor = { session: string; before: number }
type Hit = {
  key: string; title: string; turn: string; position: number; role: string; pageEnd?: number
  prefix: string; match: string; suffix: string; updated?: number; lastAgent?: Agent; speaker?: Agent
}

function excerpt(turn: Turn, needle: string) {
  const fields = [turn.input, ...(turn.steers ?? []), turn.text]
  for (const [index, text] of fields.entries()) {
    const offset = text.toLowerCase().indexOf(needle)
    if (offset < 0) continue
    const end = offset + needle.length
    return {
      role: index === 0 ? '提问' : index === fields.length - 1 ? '回复' : '追加',
      prefix: (offset > 20 ? '…' : '') + text.slice(Math.max(0,offset - 20),offset),
      match: text.slice(offset,end),
      suffix: text.slice(end,end + 52) + (end + 52 < text.length ? '…' : ''),
    }
  }
}

type Span = { start: number; end: number }
type Conversation = { key: string; title: string; lastAgent?: Agent; updated?: number; spans: Span[] }
type Index = { size: number; modified: number; sessions: Map<string, Conversation>; latest: string; lastId: string }
const pageBytes = 4 * 1024 * 1024
const pageTurns = 50

function parse(bytes: Buffer): Turn {
  const turn = JSON.parse(bytes.toString('utf8'))
  if (typeof turn?.input !== 'string' || typeof turn.text !== 'string' ||
      typeof turn.key !== 'string' || !turn.key || typeof turn.id !== 'string' ||
      (turn.session !== undefined && typeof turn.session !== 'string')) throw Error('无法识别对话记录。')
  return turn
}

export function conversationTitle(turn: Turn) {
  const title = turn.title || turn.input.trim().replace(/\s+/g, ' ') || turn.attachments?.[0] || '无标题会话'
  return Array.from(title).slice(0, 80).join('')
}

function add(index: Index, turn: Turn, end: number) {
  // Legacy logs only marked the start of a conversation. Its first message key stays stable across rewrites.
  const key = turn.session || (turn.first || !index.latest || turn.id !== index.lastId ? turn.key : index.latest)
  let session = index.sessions.get(key)
  if (!session) {
    session = { key, title: conversationTitle(turn), spans: [] }
  }
  session.spans.push({ start: index.size, end })
  session.updated = turn.updated
  session.lastAgent = turn.agent
  if (index.latest !== key) {
    index.sessions.delete(key)
    index.sessions.set(key, session)
  }
  index.latest = key
  index.lastId = turn.id
  index.size = end
}

async function readSpan(file: FileHandle, start: number, end: number) {
  const bytes = Buffer.allocUnsafe(end - start)
  let count = 0
  while (count < bytes.length) {
    const { bytesRead } = await file.read(bytes, count, bytes.length - count, start + count)
    if (!bytesRead) throw Error('对话记录已变化，请刷新。')
    count += bytesRead
  }
  return bytes
}

export class ConversationLog {
  private indexes = new Map<string, Index>()

  private async index(path: string) {
    const info = await stat(path).catch(error => { if (error.code !== 'ENOENT') throw error })
    const cached = this.indexes.get(path)
    if (info && cached && cached.size === info.size && cached.modified === info.mtimeMs) return cached
    const index: Index = { size: 0, modified: info?.mtimeMs ?? 0, sessions: new Map(), latest: '', lastId: '' }
    if (info) {
      const file = await open(path, 'r')
      try {
        let remainder = Buffer.alloc(0)
        for (let position = 0; position < info.size; position += 256 * 1024) {
          const chunk = await readSpan(file, position, Math.min(info.size, position + 256 * 1024))
          const bytes = remainder.length ? Buffer.concat([remainder, chunk]) : chunk
          let start = 0
          for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
            add(index, parse(bytes.subarray(start, end)), index.size + end + 1 - start)
            start = end + 1
          }
          remainder = bytes.subarray(start)
          if (remainder.length > pageBytes) throw Error('单条对话记录过长。')
        }
        if (remainder.length) throw Error('本机对话记录不完整。')
      } finally { await file.close() }
    }
    if (!info) this.indexes.delete(path)
    else this.indexes.set(path, index)
    if (this.indexes.size > 3) this.indexes.delete(this.indexes.keys().next().value!)
    return index
  }

  async list(path: string) {
    const index = await this.index(path)
    return Array.from(index.sessions.values(), ({ key, title, updated, spans, lastAgent }) =>
      ({ key, title, updated, count: spans.length, lastAgent })).reverse()
  }

  private async openLog(path: string, index: Index) {
    const file = await open(path, 'r')
    try {
      const info = await file.stat()
      if (info.size !== index.size || info.mtimeMs !== index.modified) throw Error('对话记录已变化，请刷新。')
      return file
    } catch (error) {
      await file.close()
      throw error
    }
  }

  private async readPage(file: FileHandle, entry: Conversation, end: number, limit = pageTurns) {
    const { spans } = entry
    if (!Number.isSafeInteger(end) || end <= 0 || end > spans.length) throw Error('对话记录已变化，请刷新。')
    let start = end
    let length = 0
    while (start > 0 && end - start < limit) {
      const span = spans[start - 1]
      length += span.end - span.start
      if (length > pageBytes) break
      start--
    }
    if (start === end) throw Error('单条对话记录过长。')
    const turns: Turn[] = []
    for (let position = start; position < end;) {
      const first = position++
      while (position < end && spans[position].start === spans[position - 1].end) position++
      const offset = spans[first].start
      const bytes = await readSpan(file, offset, spans[position - 1].end)
      for (let row = first; row < position; row++) {
        const span = spans[row]
        turns.push(parse(bytes.subarray(span.start - offset, span.end - offset)))
      }
    }
    return { session: entry.key, title:entry.title, turns, before:start }
  }

  async page(path: string, requested?: string, before?: number, limit = pageTurns) {
    const index = await this.index(path)
    const session = requested || index.latest
    const entry = index.sessions.get(session)
    if (!entry && requested) throw Error('会话已删除，请重新选择。')
    if (!entry) return { session:'', title:'', turns:[], before:0 }
    const file = await this.openLog(path, index)
    try { return await this.readPage(file, entry, before ?? entry.spans.length, limit) }
    finally { await file.close() }
  }

  async search(path: string, text: string, only: string | undefined, cursor: SearchCursor | undefined, current: () => boolean) {
    const index = await this.index(path)
    const hits: Hit[] = []
    if (!index.size || !current()) return { hits }
    const needle = text.toLowerCase()
    const file = await this.openLog(path, index)
    try {
      const entries = only ? [index.sessions.get(only)] : Array.from(index.sessions.values()).reverse()
      let resume = cursor
      for (const entry of entries) {
        if (!entry || (resume && entry.key !== resume.session)) continue
        let end = resume?.before ?? entry.spans.length
        resume = undefined
        while (end > 0) {
          if (!current()) return { hits:[] }
          if (hits.length >= 24) return { hits, cursor:{session:entry.key, before:end} }
          const page = await this.readPage(file, entry, end)
          for (const turn of page.turns.reverse()) {
            const part = excerpt(turn, needle)
            if (part) hits.push({
              key:entry.key, title:entry.title, lastAgent:entry.lastAgent, speaker:turn.agent,
              updated:turn.updated, turn:turn.key, position:end, ...part,
              pageEnd:entry.spans.length - end >= pageTurns ? end : undefined,
            })
            end--
            if (hits.length >= 24) break
          }
        }
      }
      return { hits }
    } finally { await file.close() }
  }

  async fork(path: string, session: string, position: number, key: string, owner: Agent) {
    const page = await this.page(path, session, position, 4)
    const selected = page.turns.at(-1)
    if (!selected || selected.key !== key || !selected.text || selected.stopped)
      throw Error('该回复已变化，请刷新后重新选择。')
    const branch = { session, position, turn:key, title:page.title }
    const newSession = randomUUID()
    const title = Array.from(page.title).slice(0, 73).join('') + ' · 分支'
    const updated = Date.now()
    const clip = (text: string) => text.length > 6000 ? text.slice(0, 3000) + '\n…\n' + text.slice(-3000) : text
    // Copy only visible text. Native IDs, tool actions and undo handles belong to the source session.
    const copies = page.turns.map((turn,index): Turn => ({
      key: randomUUID(), session:newSession, id:'', first:index === 0, agent:turn.agent ?? owner,
      title:index === 0 ? title : undefined, input:clip(turn.input), text:clip(turn.text),
      steers:turn.steers?.map(clip), stopped:!!turn.stopped, updated, branch,
    }))
    await this.write(path, copies)
    return { key:newSession, title, lastAgent:selected.agent ?? owner }
  }

  async append(path: string, turn: Turn) {
    await this.write(path, [turn])
  }

  private async write(path: string, turns: Turn[]) {
    const rows = turns.map(turn => Buffer.from(JSON.stringify(turn) + '\n'))
    const bytes = rows.length === 1 ? rows[0] : Buffer.concat(rows)
    if (bytes.length > pageBytes) throw Error('单条对话记录过长。')
    const index = this.indexes.get(path)
    await appendFile(path, bytes, { mode: 0o600 })
    if (index) {
      const info = await stat(path)
      if (info.size !== index.size + bytes.length) this.indexes.delete(path)
      else {
        turns.forEach((turn, row) => add(index, turn, index.size + rows[row].length))
        index.modified = info.mtimeMs
      }
    }
  }

  async edit(path: string, key: string, title?: string) {
    const index = await this.index(path)
    const session = index.sessions.get(key)
    if (!session) throw Error('会话已删除，请刷新。')
    const temporary = path + '.' + randomUUID()
    const output = await open(temporary, 'wx', 0o600)
    try {
      try {
        const file = await open(path, 'r')
        try {
          let offset = 0
          const copyUntil = async (end: number) => {
            while (offset < end) {
              const bytes = await readSpan(file, offset, Math.min(offset + 256 * 1024, end))
              await output.writeFile(bytes)
              offset += bytes.length
            }
          }
          for (const { start, end } of session.spans) {
            await copyUntil(start)
            offset = end
            if (title) {
              const turn = parse(await readSpan(file, start, end))
              await output.writeFile(JSON.stringify({ ...turn, title }) + '\n')
              break
            }
          }
          await copyUntil(index.size)
          await output.sync()
        } finally { await file.close() }
      } finally { await output.close() }
      const info = await stat(path)
      if (info.size !== index.size || info.mtimeMs !== index.modified) throw Error('对话记录已变化，请刷新。')
      await rename(temporary, path)
      this.indexes.delete(path)
    } catch (error) {
      await unlink(temporary).catch(cleanup => console.warn('清理临时对话记录失败', cleanup.code))
      throw error
    }
  }
}
