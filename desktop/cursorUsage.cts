import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { spawnTerminal } from './coreProcess.cjs'
import { cursorCommand } from './cursorCli.cjs'

type Limit = { name: string; left: number; qualifier?: string }
type Usage = { at: number; plan: string; limits: Limit[]; resetLabel: string; count: 0; canUse: false }
const unavailable = '当前 Cursor CLI 未提供可识别的用量数据。'

function parsePanel(text: string): Usage {
  const title = text.match(/Usage\s*[•·]\s*([\w +.-]{1,42}?)\s+(?:Resets\s+([\p{L}\p{N}., /-]{1,28}?)|Current period)\s+(?:Monthly plan|Personal spend|Category)/u)
  if (!title) throw Error(unavailable)
  const limits: Limit[] = []
  const labels = { Included:'套餐', Auto:'Auto', API:'API' }
  for (const match of text.matchAll(/\b(Included|Auto|API)\s+([<>]?)(\d{1,3}(?:\.\d+)?)%\s+used\b/g)) {
    const name = labels[match[1] as keyof typeof labels]
    const used = Number(match[3])
    if (used > 100 || limits.some(item => item.name === name)) throw Error(unavailable)
    const qualifier = match[2] === '<' ? '>' : match[2] === '>' ? '<' : ''
    limits.push({ name, left: Number((100-used).toFixed(1)), qualifier })
  }
  const demand = text.match(/On-Demand\s+\$([\d,.]+)\s*\/\s*\$([\d,.]+)/i)
  if (demand) {
    const used = Number(demand[1].replaceAll(',',''))
    const limit = Number(demand[2].replaceAll(',',''))
    if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0)
      limits.push({name:'按量付费',left:Math.max(0,Math.round((1-used/limit)*100))})
  }
  if (!limits.length) throw Error(unavailable)
  return { at:Date.now(), plan:title[1].trim(), limits, resetLabel:title[2]?.trim() || '', count:0, canUse:false }
}

export class CursorUsageReader {
  private buffer = ''
  private phase: 'prompt' | 'command' | 'result' = 'prompt'
  private received = 0
  constructor(private readonly write: (text: string) => void) {}

  feed(data: string) {
    this.received += data.length
    if (this.received > 262144) throw Error(unavailable)
    const cursorQuery = '\x1b[6n'
    if ((this.buffer.slice(-3) + data).includes(cursorQuery)) this.write('\x1b[1;1R')
    this.buffer += data
    // ConPTY compresses the blank space between columns into cursor movements.
    const text = stripVTControlCharacters(this.buffer.replace(/\x1b\[[\d;]*[CXHGf]/g, ' ')).replace(/\s+/g, ' ')
    if (/Not logged in\. Run \/login/i.test(text)) throw Error('请先登录 Cursor。')
    if (this.phase === 'prompt' && /(?:Cursor Agent|Grok Build)\b/i.test(text) && /Ask \(shift\+tab to cycle\)/i.test(text)) {
      this.phase = 'command'
      this.buffer = ''
      this.write('/usage')
    } else if (this.phase === 'command' && /→\s*\/usage\s+Show plan and on-demand usage\b/i.test(text)) {
      // Never press Enter on an unrecognized slash command: that would send a chat prompt.
      this.phase = 'result'
      this.buffer = ''
      this.write('\r')
    } else if (this.phase === 'result') {
      if (text.includes('Failed to load usage data')) throw Error('Cursor 用量查询失败，请稍后重试。')
      if (/Esc to close/i.test(text)) return parsePanel(text)
    }
  }
}

async function query(file: string, directory: string, signal: AbortSignal) {
  // The CLI only exposes /usage interactively. Never run its trust flow in the user's project.
  const {program, args} = cursorCommand(file, ['--mode','ask','--trust'])
  signal.throwIfAborted()
  const child = spawnTerminal(directory, 100, 36, {
    ...process.env, TERM:'xterm-256color', COLORTERM:'truecolor', NO_OPEN_BROWSER:'1',
  }, [program,...args])
  child.stderr.resume()
  return new Promise<Usage>((resolve,reject) => {
    let stopping = false
    let result: Usage | undefined
    let failure: Error | undefined
    let killTimer: NodeJS.Timeout | undefined
    const stop = (error?: Error) => {
      if (stopping) return
      stopping = true
      failure = error
      clearTimeout(timeout)
      child.stdin.end()
      killTimer = setTimeout(() => child.kill(), 3000)
    }
    const cancel = () => stop(Error('已取消用量查询。'))
    const timeout = setTimeout(() => stop(Error('Cursor 用量查询超时，请稍后刷新。')), 30000)
    const reader = new CursorUsageReader(text => {
      child.stdin.write(JSON.stringify({kind:'write',text})+'\n')
    })
    signal.addEventListener('abort',cancel,{once:true})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(chunk:string) => {
      if (stopping) return
      try {
        result = reader.feed(chunk)
        if (result) stop()
      } catch (error) {
        stop(error instanceof Error ? error : Error(unavailable))
      }
    })
    const interrupted = () => stop(Error('无法运行 Cursor 用量查询。'))
    child.once('error',interrupted)
    child.stdin.once('error',interrupted)
    child.stdout.once('error',interrupted)
    child.stderr.once('error',interrupted)
    child.once('close',() => {
      signal.removeEventListener('abort',cancel)
      clearTimeout(timeout)
      clearTimeout(killTimer)
      if (result) resolve(result)
      else reject(failure ?? Error(unavailable))
    })
  })
}

export async function readCursorUsage(file: string, signal: AbortSignal) {
  if (!isAbsolute(file)) throw Error('找不到 Cursor CLI。')
  signal.throwIfAborted()
  const directory = await mkdtemp(join(tmpdir(),'chert-cursor-usage-'))
  try {
    return await query(file, directory, signal)
  } finally {
    await rm(directory, {recursive:true, force:true, maxRetries:3})
  }
}
