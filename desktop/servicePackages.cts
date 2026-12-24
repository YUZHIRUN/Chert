import { type BrowserWindow, dialog } from 'electron'
import { execFile } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'
import { downloadBytes, readPackage } from './languagePacks.cjs'
import { runtime } from './languageTools.cjs'

export const nodeReleases = {
  'typescript-language-server': {
    version: '4.4.1',
    url: 'https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-4.4.1.tgz',
    archive: 'vEvDw+cjY75afMN2rhx0z8sQtFDAUHoBniksBmB6NUZlDt0rEIwQq01VMiqyXFm9uZwcED2475cmDeXxoDHleg==',
    files: 'bcb82fdf7c0d389fff60d7e3188672c625733c37081f802ae58189dbdbe91646',
  },
  pyright: {
    version: '1.1.414',
    url: 'https://registry.npmjs.org/pyright/-/pyright-1.1.414.tgz',
    archive: 'FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==',
    files: '5447618cbe7ec02e523f821fb99953516c02a1d89e354324f2422b817ef77bb7',
  },
}
export const ruffRelease = {
  version: '0.17.8',
  url: 'https://files.pythonhosted.org/packages/78/5d/dea1523ad4c93242561f12253f1abf8007da8f065670190e1262fc6144a5/ruff-0.17.8-py3-none-win_amd64.whl',
  archive: '8113402adfdac5d658656755bc8c56f457d28a9396aa6668c97d14df7f6a46d2',
  files: '545e51b64a1caa3136a6347b6c058b2ed49093b30766ed57f44a56b1c031cf7e',
}
export const sdk = {
  url: 'https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz',
  archive: 'jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==',
  files: '14486f61cd8266b7c1f379f50cfb085af3760ca22dbe72e10d8d1afce32f1806',
}
export const programs = {
  'typescript-language-server': ['lib/cli.mjs'],
  pyright: ['langserver.index.js', 'dist/pyright-langserver.js', 'dist/pyright-internal.js', 'dist/vendor.js'],
  ruff: ['ruff.exe'],
  typescript: ['lib/tsserver.js', 'lib/_tsserver.js', 'lib/typescript.js', 'lib/typingsInstaller.js', 'lib/_typingsInstaller.js', 'lib/watchGuard.js'],
}
type Package = Exclude<keyof typeof programs, 'typescript'>

function execute(file: string, args: string[], input: Buffer, cwd: string, name: string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(file, args, { cwd, timeout: 45000, windowsHide: true, maxBuffer: 40 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(Error(name + ' 失败。' + (stderr.trim() || error.message).slice(0, 400)))
        else resolve(stdout)
      })
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin?.end(input)
  })
}

export async function extractAnalyzer(target: string, bytes: Buffer) {
  const archive = join(target, 'rust-analyzer.zip')
  const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  await writeFile(archive, bytes, { flag: 'wx' })
  try {
    await execute(tar, ['-xf', archive, 'rust-analyzer.exe'], Buffer.alloc(0), target, '解包 rust-analyzer')
    await writeFile(join(target, 'LICENSE-MIT'), analyzerLicense)
  } finally { await rm(archive) }
}

const analyzerLicense = `Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
`

export async function installService(win: BrowserWindow, tool: Package, target: string, offline: boolean, sourceDirectory?: string) {
  const release = tool === 'ruff' ? ruffRelease : nodeReleases[tool]
  const web = tool === 'typescript-language-server'
  const required = web ? [release, sdk] : [release]
  const limit = 12 * 1024 * 1024
  let packages: Buffer[]
  if (offline) {
    const result = sourceDirectory ? { canceled: false, filePaths: required.map(item =>
      join(sourceDirectory, basename(new URL(item.url).pathname))) } : await dialog.showOpenDialog(win, {
      title: web ? '同时选择语言服务和 TypeScript 5.9.3 两个原包' : '选择 ' + tool + ' 官方原包',
      properties: web ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: tool, extensions: [tool === 'ruff' ? 'whl' : 'tgz'] }],
    })
    if (result.canceled) return false
    if (result.filePaths.length !== required.length) throw Error(web ? '请同时选择两个 .tgz 原包。' : '请选择一个官方原包。')
    packages = await Promise.all(result.filePaths.map(file => readPackage(file, limit)
      .catch(() => { throw Error('无法读取 ' + basename(file)) })))
  } else {
    packages = await Promise.all(required.map(item => downloadBytes(item.url, limit))).catch(() => {
      throw Error('下载失败，请检查网络或选择离线安装。')
    })
  }
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  const verified = new Map(packages.map(bytes => [
    tool === 'ruff' ? createHash('sha256').update(bytes).digest('hex') : createHash('sha512').update(bytes).digest('base64'),
    bytes,
  ]))
  if (!required.every(item => verified.has(item.archive))) throw Error(tool + ' 校验失败，请使用指定版本的官方原包。')
  for (const item of required) {
    const bytes = verified.get(item.archive)
    if (!bytes) throw Error('工具包不完整。')
    const folder = item === sdk ? join(target, 'sdk') : target
    if (item === sdk) await mkdir(folder)
    const args = tool === 'ruff'
      ? ['--strip-components=2', 'ruff-' + release.version + '.data/scripts/ruff.exe', 'ruff-' + release.version + '.dist-info/licenses/LICENSE']
      : ['--strip-components=1', ...(web && item !== sdk ? ['package/lib/cli.mjs', 'package/LICENSE', 'package/package.json'] : [])]
    if (tool === 'ruff') {
      // Windows tar needs a seekable ZIP to read all entries in a wheel.
      const archive = join(folder, 'ruff.whl')
      await writeFile(archive, bytes, { flag: 'wx' })
      try {
        await execute(tar, ['-xf', archive, ...args], Buffer.alloc(0), folder, '解包 Ruff')
      } finally { await rm(archive) }
    } else await execute(tar, ['-xf', '-', ...args], bytes, folder, '解包 ' + tool)
  }
  return true
}

export async function nodeOptions(tool: keyof typeof nodeReleases, folder: string, typescript?: string) {
  const executable = await runtime('node')
  const transport = { electronNode: executable === process.execPath, arguments: [join(folder, programs[tool][0]), '--stdio'] }
  if (tool === 'pyright') {
    const pythonPath = await runtime('python')
    return { executable, options: {
      ...transport,
      settings: {
        python: {
          pythonPath,
          analysis: {
            diagnosticMode: 'openFilesOnly',
            typeCheckingMode: 'basic',
            // Pyright applies project and file rules over these editor defaults.
            diagnosticSeverityOverrides: {
              reportAssignmentType: 'warning', reportArgumentType: 'warning',
              reportUnusedImport: 'information', reportUnusedVariable: 'information',
            },
          },
        },
      },
    } }
  }
  const path = typescript ?? join(folder, 'sdk', 'lib', 'tsserver.js')
  return { executable, options: {
    ...transport, initializationOptions: { disableAutomaticTypingAcquisition: true, tsserver: { path, useSyntaxServer: 'never' } },
  } }
}

export async function formatPython(folder: string, text: string, indentation: { width: number; tabs: boolean } | null) {
  const args = ['format', '--isolated', '--no-cache', '--stdin-filename', 'document.py']
  if (indentation) args.push('--config', 'indent-width=' + indentation.width, '--config',
    'format.indent-style="' + (indentation.tabs ? 'tab' : 'space') + '"')
  return (await execute(join(folder, 'ruff.exe'), [...args, '-'], Buffer.from(text), folder, 'Ruff 格式化')).replace(/\r\n/g, '\n')
}
