import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { DOMParser } from '@xmldom/xmldom'

type Indentation = { width: number; tabs: boolean }

const executableName = process.platform === 'win32' ? 'clang-format.exe' : 'clang-format'
const run = promisify(execFile)
let detectedFormatter: Promise<string> | undefined

function visualStudioFormatter(install: string) {
  const llvm = join(install, 'VC/Tools/Llvm')
  return [join(llvm, process.arch === 'arm64' ? 'ARM64' : 'x64', 'bin', executableName),
    join(llvm, 'bin', executableName)].find(existsSync)
}

async function supportsIndentationOverrides(path: string) {
  return run(path, ['--style={BasedOnStyle: InheritParentConfig, IndentWidth: 4}', '--dump-config'],
    { cwd: dirname(path), windowsHide: true, timeout: 4000 })
    .then(() => true, () => false)
}

async function visualStudioInstallations() {
  const x86 = process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)'
  const installer = join(x86, 'Microsoft Visual Studio/Installer/vswhere.exe')
  if (existsSync(installer)) {
    const result = await run(installer, ['-products', '*', '-property', 'installationPath'],
      { windowsHide: true, timeout: 4000 }).catch(() => null)
    for (const install of result?.stdout.trim().split(/\r?\n/).filter(Boolean) ?? []) {
      const tool = visualStudioFormatter(install)
      if (tool && await supportsIndentationOverrides(tool)) return tool
    }
  }

  // Some launches can read installed tools even when vswhere cannot enumerate their components.
  const directories = (path: string) => readdir(path, { withFileTypes: true })
    .then(entries => entries.filter(entry => entry.isDirectory()).map(entry => entry.name))
    .catch(() => [])
  for (const base of new Set([process.env.ProgramFiles ?? 'C:/Program Files', x86])) {
    const studio = join(base, 'Microsoft Visual Studio')
    const versions = (await directories(studio)).filter(name => /^\d+$/.test(name))
      .sort((left, right) => Number(right) - Number(left))
    for (const version of versions) {
      const versionPath = join(studio, version)
      for (const edition of await directories(versionPath)) {
        const tool = visualStudioFormatter(join(versionPath, edition))
        if (tool && await supportsIndentationOverrides(tool)) return tool
      }
    }
  }
}

async function findFormatter() {
  if (process.env.CHERT_CLANG_FORMAT) return process.env.CHERT_CLANG_FORMAT
  const candidates = [
    join(process.resourcesPath, 'tools', executableName),
    join(__dirname, '../target/tools/clang-format/bin', executableName),
    join(__dirname, '../target/tools/clangd/bin', executableName),
  ]
  if (process.env.CHERT_CLANGD) candidates.push(join(dirname(process.env.CHERT_CLANGD), executableName))
  if (process.platform === 'win32' && process.env.ProgramFiles)
    candidates.push(join(process.env.ProgramFiles, 'LLVM/bin', executableName))
  for (const candidate of candidates) {
    if (existsSync(candidate) && await supportsIndentationOverrides(candidate)) return candidate
  }
  return (process.platform === 'win32' ? await visualStudioInstallations() : undefined) ?? executableName
}

export async function formatCppDocument(path: string, text: string, indentation: Indentation | null) {
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length > 32 * 1024 * 1024) throw Error('文档超过 32 MiB，无法格式化。')
  if (indentation && (!Number.isInteger(indentation.width) || indentation.width < 1 ||
      indentation.width > 8 || typeof indentation.tabs !== 'boolean'))
    throw Error('无效的文件缩进设置。')
  const style = indentation
    ? '{BasedOnStyle: InheritParentConfig, IndentWidth: ' + indentation.width +
      ', TabWidth: ' + indentation.width + ', UseTab: ' + (indentation.tabs ? 'ForIndentation' : 'Never') + '}'
    : 'file'
  const executable = await (detectedFormatter ??= findFormatter())
  const xml = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable,
      ['--assume-filename=' + path, '--style=' + style, '--output-replacements-xml'],
      { windowsHide: true, timeout: 15000, maxBuffer: 40 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) resolve(stdout)
        else if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          reject(Error('找不到 clang-format。请安装 LLVM 或在 Chert 的工具目录中提供 clang-format。'))
        else reject(Error('clang-format 无法格式化此文档。' + (stderr.trim() || error.message)))
      },
    )
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin?.end(buffer)
  })
  const result = new DOMParser().parseFromString(xml, 'application/xml').documentElement
  if (result?.tagName !== 'replacements') throw Error('clang-format 返回了无效的修改。')
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let previousByte = 0, previousOffset = 0
  return Array.from(result.getElementsByTagName('replacement')).map((edit) => {
    const start = Number(edit.getAttribute('offset'))
    const end = start + Number(edit.getAttribute('length'))
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < previousByte || end < start || end > buffer.length)
      throw Error('clang-format 返回了无效的文本范围。')
    const from = previousOffset + decoder.decode(buffer.subarray(previousByte, start)).length
    const to = from + decoder.decode(buffer.subarray(start, end)).length
    previousByte = end
    previousOffset = to
    return { from, to, insert: (edit.textContent ?? '').replace(/\r\n/g, '\n') }
  })
}
