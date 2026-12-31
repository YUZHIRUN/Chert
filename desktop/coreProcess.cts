import { app } from 'electron'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const windows = process.platform === 'win32'
export const coreExecutable = app?.isPackaged
  ? join(process.resourcesPath, 'tools', windows ? 'code.exe' : 'chert-core')
  : join(__dirname, '..', 'target', 'debug', windows ? 'chert-core.exe' : 'chert-core')

export function spawnTerminal(directory: string, columns: number, rows: number, env: NodeJS.ProcessEnv,
    command: string[] = []) {
  return spawn(coreExecutable, ['--terminal', String(columns), String(rows), ...command], {
    cwd:directory, env, stdio:['pipe','pipe','pipe'], windowsHide:true,
  })
}
