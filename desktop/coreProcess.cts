import { spawn } from 'node:child_process'
import { join } from 'node:path'

export const coreExecutable = join(
  __dirname,
  '..',
  'target',
  'debug',
  process.platform === 'win32' ? 'chert-core.exe' : 'chert-core',
)

export function spawnTerminal(directory: string, columns: number, rows: number, env: NodeJS.ProcessEnv,
    command: string[] = []) {
  return spawn(coreExecutable, ['--terminal', String(columns), String(rows), ...command], {
    cwd:directory, env, stdio:['pipe','pipe','pipe'], windowsHide:true,
  })
}
