import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { writeLanguageRelease } from './language-release.mjs'

const require = createRequire(import.meta.url)
const windows = process.platform === 'win32'

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function buildCore(release = false) {
  if (!windows) return run('cargo', ['build', '--locked'])
  const directories = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  directories.push(join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin'))
  const cargo = directories
    .map(directory => join(directory.replace(/^"|"$/g, ''), 'cargo.exe'))
    .find(path => statSync(path, { throwIfNoEntry: false })?.isFile())
  if (!cargo) {
    console.error('构建 Chert 后端需要 Rust。请安装 Rust stable，或将 cargo.exe 所在的目录加入 PATH 后重试。')
    process.exit(1)
  }
  const args = ['build', '--locked']
  const env = { ...process.env }
  if (release) {
    args.push('--release', '--target', 'x86_64-pc-windows-msvc')
    // Clean Windows installations may not have the Visual C++ redistributable.
    env.RUSTFLAGS = [env.RUSTFLAGS, '-C target-feature=+crt-static'].filter(Boolean).join(' ')
    env.CARGO_PROFILE_RELEASE_STRIP = 'symbols'
  }
  if (!process.env.VCToolsInstallDir) {
    const locator = join(
      process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)',
      'Microsoft Visual Studio/Installer/vswhere.exe',
    )
    const studio = existsSync(locator) && spawnSync(locator, [
      '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath',
    ], { encoding: 'utf8' }).stdout?.trim()
    if (studio) {
      const setup = join(studio, 'Common7/Tools/VsDevCmd.bat')
      const architecture = process.arch === 'arm64' ? 'arm64' : 'amd64'
      // VsDevCmd can replace PATH, so keep the resolved Cargo path across the call.
      return run('cmd.exe', ['/d', '/c',
        'call "%CHERT_BUILD_VS_SETUP%" -no_logo -arch=' + architecture + ' && "%CHERT_BUILD_CARGO%" ' + args.join(' '),
      ], {
        windowsVerbatimArguments: true,
        env: { ...env, CHERT_BUILD_CARGO: cargo, CHERT_BUILD_VS_SETUP: setup },
      })
    }
  }
  run(cargo, args, { env })
}

function newest(path) {
  const info = statSync(path)
  if (!info.isDirectory()) return info.mtimeMs
  return readdirSync(path).reduce(
    (last, name) => Math.max(last, newest(join(path, name))), info.mtimeMs,
  )
}

function buildAssets(shell, ui, manifest) {
  if (shell) run(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'])
  if (ui) run(process.execPath, [join(require.resolve('vite/package.json'), '../bin/vite.js'), 'build'])
  if (manifest) writeLanguageRelease()
}

export function buildWindowsRelease() {
  if (!windows || process.arch !== 'x64') throw Error('请在 Windows x64 环境构建发行版。')
  buildCore(true)
  buildAssets(true, true, true)
}

export function buildDevelopmentApp({ onlyIfNeeded = false } = {}) {
  const stamp = 'target/chert-dev-ready'
  const lastBuild = statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity
  const started = new Date()
  const needsBuild = (inputs, outputs) => !onlyIfNeeded || outputs.some(path => !existsSync(path)) ||
    inputs.some(path => newest(path) > lastBuild)
  const packageInputs = ['package.json', 'package-lock.json', 'scripts/build.mjs']
  const core = needsBuild(['backend', 'Cargo.toml', 'Cargo.lock', 'scripts/build.mjs'], [
    'target/debug/chert-core' + (windows ? '.exe' : ''),
  ])
  const shellOutputs = readdirSync('desktop', { recursive: true })
    .filter(name => name.endsWith('.cts')).map(name => join('dist-shell', name.slice(0, -4) + '.cjs'))
  const registry = 'desktop/languages.ts'
  const shell = needsBuild(['desktop', 'tsconfig.json', ...packageInputs], [...shellOutputs, 'dist-shell/languages.js'])
  const uiOutputs = ['dist/index.html', 'dist/chert-window.png', 'dist/language-licenses.txt', 'dist/pdf/LICENSE']
  if (windows) {
    for (const file of readdirSync('public/terminal/posh-git', { recursive: true, withFileTypes: true })) {
      if (file.isFile()) uiOutputs.push(join('dist', relative('public', join(file.parentPath, file.name))))
    }
  }
  const ui = needsBuild(['ui', registry, 'public', 'index.html', 'vite.config.mjs', ...packageInputs], uiOutputs)
  const manifest = shell || ui || needsBuild(['scripts/language-release.mjs', 'LICENSE-GPL', 'Cargo.lock',
    'backend/queries/UPSTREAM.md', 'backend/queries/doxygen/LICENSE'], ['dist/language-packages.json', 'dist/language-core-licenses.txt'])
  if (!core && !manifest) return
  if (core) buildCore()
  buildAssets(shell, ui, manifest)
  writeFileSync(stamp, '')
  // An input edited during the build must still be newer than the successful build stamp.
  utimesSync(stamp, started, started)
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  buildDevelopmentApp()
}
