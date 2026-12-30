import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { basename, join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { spawnTerminal } from './coreProcess.cjs'

const maxSessions = 12
type Session = {
  directory: string
  child: ChildProcessWithoutNullStreams
  stopped: Promise<void>
  pendingChunk: number
  sequence: number
  closing: boolean
}
type TerminalEvent =
  | { type: 'output'; text: string; sequence: number }
  | { type: 'exit'; code: number | null; error: string }
  | { type: 'revoked' }

export class WindowTerminals {
  private readonly sessions = new Map<number, Session>()
  private closed = false

  constructor(private readonly window: BrowserWindow) {}

  private send(id: number, event: TerminalEvent) {
    if (!this.window.isDestroyed()) this.window.webContents.send('chert:terminalEvent', { id, ...event })
  }

  open(id: number, directory: string, columns: number, rows: number) {
    if (this.closed) throw Error('窗口正在关闭。')
    if (!Number.isSafeInteger(id) || id < 1 || this.sessions.has(id)) throw Error('终端会话无效。')
    if (this.sessions.size >= maxSessions) throw Error('此窗口最多可同时打开 12 个终端。')
    this.validateSize(columns, rows)
    const env = process.platform === 'win32'
      ? { ...process.env, CHERT_POWERSHELL_GIT_MODULE: join(__dirname, '../dist/terminal/posh-git/posh-git.psd1') }
      : process.env
    const child = spawnTerminal(directory, columns, rows, env)
    let errorMessage = ''
    let resolveStopped!: () => void
    const stopped = new Promise<void>((resolve) => { resolveStopped = resolve })
    const session = { directory, child, stopped, pendingChunk: 0, sequence: 0, closing: false }
    this.sessions.set(id, session)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => {
      if (session.closing) return
      child.stdout.pause()
      session.pendingChunk = ++session.sequence
      this.send(id, { type: 'output', text, sequence: session.pendingChunk })
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => {
      errorMessage = (errorMessage + text).slice(-2048)
    })
    child.stdin.on('error', (error) => {
      if (!session.closing && (error as NodeJS.ErrnoException).code !== 'EPIPE')
        errorMessage = error.message
    })
    child.on('error', (error) => { errorMessage = error.message })
    child.once('close', (code) => {
      this.sessions.delete(id)
      resolveStopped()
      if (!session.closing) this.send(id, {
        type: 'exit',
        code,
        error: code === 0 ? '' : errorMessage.trim(),
      })
    })
    return {
      name: process.platform === 'win32' ? 'PowerShell' : basename(process.env.SHELL || 'sh'),
    }
  }

  private validateSize(columns: number, rows: number) {
    if (!Number.isInteger(columns) || columns < 2 || columns > 500 ||
        !Number.isInteger(rows) || rows < 2 || rows > 300) throw Error('终端尺寸无效。')
  }

  private command(id: number, control: object) {
    const session = this.sessions.get(id)
    if (!session || session.closing || !session.child.stdin.writable) return
    return new Promise<void>((resolve, reject) => {
      session.child.stdin.write(JSON.stringify(control) + '\n', (error) => {
        if (error && !session.closing && (error as NodeJS.ErrnoException).code !== 'EPIPE')
          reject(error)
        else resolve()
      })
    })
  }

  write(id: number, text: string) {
    if (typeof text !== 'string' || text.length > 1024 * 1024) throw Error('终端输入过长或无效。')
    return this.command(id, { kind: 'write', text })
  }

  resize(id: number, columns: number, rows: number) {
    this.validateSize(columns, rows)
    return this.command(id, { kind: 'resize', columns, rows })
  }

  acknowledge(id: number, sequence: number) {
    const session = this.sessions.get(id)
    if (!session || session.pendingChunk !== sequence || session.closing) return
    session.pendingChunk = 0
    session.child.stdout.resume()
  }

  async close(id: number) {
    const session = this.sessions.get(id)
    if (!session) return
    if (!session.closing) {
      session.closing = true
      session.child.stdout.resume()
      session.child.stdin.end()
      const timeout = setTimeout(() => session.child.kill(), 3000)
      await session.stopped
      clearTimeout(timeout)
    } else await session.stopped
  }

  async closeProject(root: string) {
    await Promise.all([...this.sessions].map(async ([id, session]) => {
      if (session.directory !== root) return
      await this.close(id)
      this.send(id, { type: 'revoked' })
    }))
  }

  async shutdown() {
    this.closed = true
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)))
  }
}
