import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
function run(command, args) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    windowsVerbatimArguments: command === 'cmd.exe',
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (process.platform === 'win32' && !process.env.VCToolsInstallDir) {
  const locator = join(
    process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)',
    'Microsoft Visual Studio/Installer/vswhere.exe',
  )
  const query =
    existsSync(locator) &&
    spawnSync(
      locator,
      [
        '-latest',
        '-products',
        '*',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property',
        'installationPath',
      ],
      { encoding: 'utf8' },
    )
  const studio = query?.stdout?.trim()
  if (studio) {
    const setup = join(studio, 'Common7/Tools/VsDevCmd.bat')
    const architecture = process.arch === 'arm64' ? 'arm64' : 'amd64'
    run('cmd.exe', [
      '/d',
      '/c',
      'call "' + setup + '" -no_logo -arch=' + architecture + ' && cargo build --locked',
    ])
  } else run('cargo', ['build', '--locked'])
} else run('cargo', ['build', '--locked'])
run(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'])
run(process.execPath, [join(require.resolve('vite/package.json'), '../bin/vite.js'), 'build'])
writeFileSync('target/chert-dev-ready', '')
