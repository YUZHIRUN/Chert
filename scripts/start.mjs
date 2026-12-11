import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { buildDevelopmentApp } from './build.mjs'

buildDevelopmentApp({ onlyIfNeeded: true })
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
