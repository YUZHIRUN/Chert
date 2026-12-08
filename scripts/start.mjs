import { spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createRequire } from 'node:module'

function newest(path) {
  const info = statSync(path)
  if (!info.isDirectory()) return info.mtimeMs
  return readdirSync(path).reduce(
    (last, name) => Math.max(last, newest(join(path, name))),
    info.mtimeMs,
  )
}
const stamp = 'target/chert-dev-ready'
const outputs = [
  'dist/index.html',
  'dist/chert-window.png',
  'dist-shell/main.cjs',
  'dist-shell/preload.cjs',
  'dist-shell/terminal.cjs',
  'dist-shell/git.cjs',
  'target/debug/chert-core' + (process.platform === 'win32' ? '.exe' : ''),
]
if (process.platform === 'win32') {
  const completion = 'public/terminal/posh-git'
  for (const file of readdirSync(completion, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) outputs.push(join('dist', relative('public', join(file.parentPath, file.name))))
  }
}
const inputs = [
  'backend',
  'desktop',
  'ui',
  'public',
  'scripts',
  'index.html',
  'package.json',
  'package-lock.json',
  'Cargo.toml',
  'Cargo.lock',
  'vite.config.mjs',
  'tsconfig.json',
]
if (
  !existsSync(stamp) ||
  outputs.some((path) => !existsSync(path)) ||
  inputs.some((path) => newest(path) > statSync(stamp).mtimeMs)
)
  await import('./build.mjs')
const electron = createRequire(import.meta.url)('electron')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env })
child.on('error', (error) => {
  console.error(error.message)
  process.exitCode = 1
})
child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
