import { execFile } from 'node:child_process'
import type { Agent } from './agentProtocol.cjs'
import { homedir } from 'node:os'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

function outsideProjects(file: string, roots: string[]) {
  return roots.every(root => {
    const path = relative(root, file)
    return isAbsolute(path) || /^\.\.([\\/]|$)/.test(path)
  })
}

function absent(error: unknown) {
  return ['ENOENT','ENOTDIR','EACCES','EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')
}

async function versions(folder: string) {
  try {
    return (await readdir(folder, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && /^\d{4}\.\d{1,2}\.\d{1,2}(?:-[\da-f-]+)?$/i.test(entry.name))
      .map(entry => entry.name).sort((a,b) => b.localeCompare(a, 'en', { numeric:true })).slice(0, 5)
  } catch (error) {
    if (!absent(error)) throw error
    return []
  }
}

async function packaged(directory: string, roots: string[]) {
  if (!outsideProjects(directory, roots)) return
  try {
    // Use the CLI's own Node binary, never a command shell or a project-local runtime.
    const entry = join(directory, 'index.js')
    for (const file of [entry, join(directory, 'node.exe'), join(directory, 'package.json')]) {
      if (relative(file, await realpath(file)) !== '' || !(await stat(file)).isFile()) return
    }
    const manifest = join(directory, 'package.json')
    if ((await stat(manifest)).size > 65536) return
    if (JSON.parse(await readFile(manifest, 'utf8')).name === '@anysphere/agent-cli-runtime') return entry
  } catch (error) {
    if (!(error instanceof SyntaxError) && !absent(error)) throw error
  }
}

export async function cursorExecutable(paths: string[], roots: string[]) {
  const windows = process.platform === 'win32'
  const local = process.env.LOCALAPPDATA
  const roaming = process.env.APPDATA
  const locations = new Set(paths.map(item => item.replace(/^"|"$/g, '')).filter(path =>
    isAbsolute(path) && (!windows || !/^[\\/]{2}/.test(path))))
  if (windows && local && isAbsolute(local)) locations.add(join(local, 'cursor-agent'))
  if (!windows) locations.add(join(homedir(), '.local', 'bin'))

  for (const directory of locations) {
    if (!outsideProjects(directory, roots)) continue
    for (const name of windows ? ['cursor-agent.exe'] : ['cursor-agent','agent']) {
      try {
        const file = await realpath(join(directory, name))
        // "agent" is also a common name for unrelated system utilities.
        if (name === 'agent' && !/(^|\/)cursor-agent(\/|$)/.test(file)) continue
        if (outsideProjects(file, roots) && (await stat(file)).isFile()) return file
      } catch (error) {
        if (!absent(error)) throw error
      }
    }
  }
  if (windows) {
    for (const directory of locations) {
      if (basename(directory).toLowerCase() !== 'cursor-agent' || !outsideProjects(directory, roots)) continue
      const bundled = await packaged(directory, roots)
      if (bundled) return bundled
      const folder = join(directory, 'versions')
      for (const version of await versions(folder)) {
        const file = await packaged(join(folder, version), roots)
        if (file) return file
      }
    }
    if (roaming && isAbsolute(roaming)) {
      const folder = join(roaming, 'orca', 'agent-runtimes', 'cursor')
      if (outsideProjects(folder, roots)) for (const version of await versions(folder)) {
        const file = await packaged(join(folder, version, 'dist-package'), roots)
        if (file) return file
      }
    }
  }
  throw Error('找不到 Cursor CLI，请先安装 Cursor Agent。')
}

export function cursorCommand(file: string, args: string[]) {
  if (process.platform === 'win32' && basename(file) === 'index.js')
    return { program:join(dirname(file), 'node.exe'), args:[file, ...args] }
  return { program:file, args }
}

export async function loginAgent(file: string, agent: Agent, signal: AbortSignal, enterprise = false) {
  const { program, args } = agent === 'cursor' ? cursorCommand(file, ['login'])
    : { program: file, args: agent === 'trae' ? ['login',enterprise ? '--enterprise' : '--personal'] : ['login'] }
  const env = { ...process.env }
  delete env.NO_OPEN_BROWSER
  await new Promise<void>((resolve,reject) => {
    execFile(program, args, { windowsHide:true, cwd:homedir(), env, signal, timeout:12 * 60 * 1000, maxBuffer:131072 }, error => {
      if (error) reject(Error(error.killed ? '登录等待超时，请重新登录。' : '未完成浏览器授权，请重试。'))
      else resolve()
    })
  })
}
