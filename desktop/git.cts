import { execFile } from 'node:child_process'
import { coreExecutable } from './backend.cjs'

export function gitRequest(request: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      coreExecutable,
      ['--git'],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 24 * 1024 * 1024, timeout: 180000 },
      (error, output) => {
        if (error) {
          reject(Error(error.killed ? 'Git 操作超过了等待时间。' : 'Git 服务启动失败。' + error.message))
          return
        }
        try {
          const reply = JSON.parse(output)
          if (typeof reply.error === 'string')
            reject(Error(reply.error.replace(/(https?:\/\/)[^\s/@]+@/g, '$1')))
          else resolve(reply.value)
        } catch {
          reject(Error('Git 服务返回了无法读取的结果。'))
        }
      },
    )
    child.stdin?.once('error', reject)
    child.stdin?.end(JSON.stringify(request))
  })
}
