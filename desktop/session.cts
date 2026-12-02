import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type SavedWindow = {
  id: string
  roots: string[]
  permittedFiles: string[]
  snapshot: unknown
  dirty: boolean
  lastFocused: number
}

function directory() {
  return join(app.getPath('userData'), 'sessions')
}

export function blankWindow(): SavedWindow {
  return {
    id: randomUUID(),
    roots: [],
    permittedFiles: [],
    snapshot: null,
    dirty: false,
    lastFocused: Date.now(),
  }
}

export async function readWindows() {
  let names: string[]
  try {
    names = await readdir(directory())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const saved: SavedWindow[] = []
  for (const name of names.filter((name) => /^[0-9a-f-]{36}\.json$/.test(name))) {
    try {
      const record = JSON.parse(await readFile(join(directory(), name), 'utf8')) as SavedWindow
      if (
        record.id + '.json' !== name ||
        !Array.isArray(record.roots) ||
        !record.roots.every((path) => typeof path === 'string') ||
        !Array.isArray(record.permittedFiles) ||
        !record.permittedFiles.every((path) => typeof path === 'string')
      ) {
        throw Error('窗口记录无效。')
      }
      saved.push(record)
    } catch (error) {
      console.error('读取窗口会话失败', name, error)
    }
  }
  return saved.sort((left, right) => left.lastFocused - right.lastFocused)
}

export class WindowSession {
  private writes: Promise<void> = Promise.resolve()
  constructor(readonly record: SavedWindow) {}

  save(snapshot: unknown, roots: string[], opened: Set<string>, dirty: boolean) {
    const documents = (snapshot as { documents?: { path?: string; dirty?: boolean }[] })?.documents
    if (!Array.isArray(documents)) throw Error('窗口会话缺少文档列表。')
    const permitted = new Set([...this.record.permittedFiles, ...opened])
    this.record.snapshot = snapshot
    this.record.roots = [...roots]
    this.record.dirty = dirty || documents.some((document) => document?.dirty === true)
    this.record.permittedFiles = documents.flatMap((document) =>
      typeof document?.path === 'string' && permitted.has(document.path) ? [document.path] : [],
    )
    const data = JSON.stringify(this.record)
    const file = join(directory(), this.record.id + '.json')
    const write = this.writes.then(async () => {
      await mkdir(directory(), { recursive: true })
      await writeFile(file + '.tmp', data, { mode: 0o600 })
      await rename(file + '.tmp', file)
    })
    this.writes = write.catch(() => {})
    return write
  }

  async remove() {
    await this.writes
    await rm(join(directory(), this.record.id + '.json'), { force: true })
  }
}
