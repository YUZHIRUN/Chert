import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

const executable = join(
  __dirname,
  '..',
  'target',
  'debug',
  process.platform === 'win32' ? 'chert-core.exe' : 'chert-core',
)
function launch() {
  const env = { ...process.env }
  const localClangd = join(
    __dirname,
    '../target/tools/clangd/bin',
    process.platform === 'win32' ? 'clangd.exe' : 'clangd',
  )
  if (!env.CHERT_CLANGD && existsSync(localClangd)) env.CHERT_CLANGD = localClangd
  const child = spawn(executable, [], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    env,
  })
  const pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >()
  const rejectAll = (error: Error) => {
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  child.on('error', rejectAll)
  child.stdin.on('error', rejectAll)
  child.once('close', () => {
    rejectAll(new Error('文件服务已退出，请重新打开工作台。'))
    if (current?.child === child) current = undefined
  })
  const output = createInterface({ input: child.stdout })
  output.on('line', (line) => {
    try {
      const response = JSON.parse(line)
      const request = pending.get(response.id)
      if (!request) return
      pending.delete(response.id)
      if (response.error) request.reject(new Error(response.error))
      else request.resolve(response.value)
    } catch {
      rejectAll(new Error('文件服务返回了无效的数据。'))
    }
  })
  return { child, pending }
}
let current: ReturnType<typeof launch> | undefined
let serial = 0
export function request(method: string, data: Record<string, unknown> = {}): Promise<unknown> {
  const service = (current ??= launch())
  const id = ++serial
  return new Promise((resolve, reject) => {
    service.pending.set(id, { resolve, reject })
    service.child.stdin.write(JSON.stringify({ ...data, method, id }) + '\n', (error) => {
      if (error) {
        service.pending.delete(id)
        reject(error)
      }
    })
  })
}
export function shutdown() {
  const previous = current
  current = undefined
  previous?.child.stdin.end()
}
