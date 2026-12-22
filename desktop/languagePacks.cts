import { app, dialog, net, protocol, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile, open } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { latestModeVersion, modeCatalog, toolchains, type LanguageState } from './languages.js'

const approved = new Map([
  ['6.5.5', '9ltT214oMb3Y1w5eAZMSigzrjzZnMI2Wa3Feq73rU/i4C56MkwrpfswfQYOr28C5pXr6dWwspNTMyeHXlzWMxg=='],
  ['6.5.4', '/cZr6qZyl08iYNLGsJ862CXXNI51LryRFRE40ejgoIjXZz0C1rGkD3/Ek5jM/8w1ceRjqtt4qx/KLMh4zBTgew=='],
])
const directory = () => join(app.getPath('userData'), 'language-packs')
const preferences = () => join(directory(), 'installed.json')
const archive = (version: string) => join(directory(), 'legacy-modes-' + version + '.tgz')
const limit = 1024 * 1024
const groups = new Set([...Object.keys(toolchains), ...Object.keys(modeCatalog), 'json', 'xml', 'yaml', 'toml', 'markdown', 'html', 'css', 'vue'])
let state: LanguageState = { disabled: [], packages: {} }
let busy = false

export function languageState() { return state }
export function cppEnabled() { return !state.disabled.includes('cpp') }

function verifiedVersion(bytes: Buffer) {
  const hash = createHash('sha512').update(bytes).digest('base64')
  for (const [version, digest] of approved) if (digest === hash) return version
  throw Error('语言包校验失败。请选择原版 @codemirror/legacy-modes 6.5.4 或 6.5.5 压缩包。')
}

export async function readPackage(path: string, maxBytes = limit) {
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > maxBytes) throw Error('语言包大小无效。')
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) throw Error('语言包不完整。')
      offset += bytesRead
    }
    return bytes
  } finally { await file.close() }
}

// Callers check pinned archive hashes first and select only the expected package members.
export function* npmMembers(tar: Buffer): Generator<[string, Buffer]> {
  for (let offset = 0; offset + 512 <= tar.length;) {
    const name = tar.toString('ascii', offset, offset + 100).split('\0')[0]
    const size = parseInt(tar.toString('ascii', offset + 124, offset + 136), 8)
    if (!name || !Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) break
    if (name.startsWith('package/') && (tar[offset + 156] === 48 || tar[offset + 156] === 0))
      yield [name.slice(8), tar.subarray(offset + 512, offset + 512 + size)]
    offset += 512 + Math.ceil(size / 512) * 512
  }
}

function moduleSource(bytes: Buffer, version: string, file: string) {
  if (verifiedVersion(bytes) !== version) throw Error('语言包版本不匹配。')
  const tar = gunzipSync(bytes, { maxOutputLength: 4 * limit })
  for (const [name, content] of npmMembers(tar))
    if (name === 'mode/' + file + '.js') return content.toString('utf8')
  throw Error('语言包中缺少对应的语法模块。')
}

export async function downloadBytes(url: string, maxBytes: number, redirect: RequestRedirect = 'error') {
  const response = await net.fetch(url, {
    signal: AbortSignal.timeout(45000), redirect, credentials: 'omit',
  })
  if (!response.ok || !response.body) throw Error('下载失败，HTTP ' + response.status)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxBytes) {
      await reader.cancel()
      throw Error('文件过大')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

async function download() {
  const version = latestModeVersion
  try {
    const cached = await readPackage(archive(version))
    if (verifiedVersion(cached) === version) return cached
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('语言包缓存失效', error)
  }
  try {
    return await downloadBytes('https://registry.npmjs.org/@codemirror/legacy-modes/-/legacy-modes-' + version + '.tgz', limit)
  } catch {
    throw Error('无法下载语言包，请检查网络，或从本地安装官方 .tgz 文件。')
  }
}

export async function loadPackages() {
  let warning: string | undefined
  try {
    const saved = JSON.parse(await readFile(preferences(), 'utf8'))
    const packages: Record<string, string> = {}
    for (const id of Object.keys(modeCatalog)) {
      const version = saved?.packages?.[id]
      if (approved.has(version)) packages[id] = version
    }
    state = { packages, disabled: [...groups].filter(id => Array.isArray(saved?.disabled) && saved.disabled.includes(id)) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      state = { disabled: ['cpp'], packages: {} }
      warning = '无法读取语言包配置。已暂时停用 C/C++ 服务和可选语法包，请检查「语言工具」。'
      console.error(warning, error)
    }
  }
  protocol.handle('chert-mode', async request => {
    const url = new URL(request.url)
    const id = url.hostname
    const version = state.packages[id]
    if (!Object.hasOwn(modeCatalog, id) || !version || url.pathname !== '/' + version + '.js' || state.disabled.includes(id))
      return new Response(null, { status: 404 })
    try {
      const source = moduleSource(await readPackage(archive(version)), version, modeCatalog[id].file)
      return new Response(source, { headers: {
        'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store',
      } })
    } catch (error) {
      console.error('语言包加载失败', error)
      return new Response(null, { status: 400 })
    }
  })
  return warning
}

async function replace(path: string, bytes: string | Buffer) {
  await writeFile(path + '.tmp', bytes)
  await rename(path + '.tmp', path)
}

export async function changePackage(win: BrowserWindow, id: string, action: string) {
  if (!groups.has(id)) throw Error('未知语言。')
  if (busy) throw Error('请等待上一次语言设置完成。')
  busy = true
  try {
    const previous = state.packages[id]
    const packages = { ...state.packages }
    const disabled = new Set(state.disabled)
    await mkdir(directory(), { recursive: true })
    if (action === 'enable' || action === 'disable') {
      if (Object.hasOwn(modeCatalog, id) && !previous && id !== 'python') throw Error('请先安装语法包。')
      if (action === 'disable') disabled.add(id)
      else disabled.delete(id)
    } else {
      if (!Object.hasOwn(modeCatalog, id)) throw Error('内置语言无法卸载或替换。')
      if (action === 'uninstall') {
        delete packages[id]
        disabled.delete(id)
      } else if (action === 'install' || action === 'offline') {
        let bytes: Buffer
        if (action === 'offline') {
          const choice = await dialog.showOpenDialog(win, {
            title: '选择 CodeMirror 官方语法包', properties: ['openFile'],
            filters: [{ name: '@codemirror/legacy-modes', extensions: ['tgz'] }],
          })
          if (choice.canceled || !choice.filePaths[0]) return false
          bytes = await readPackage(choice.filePaths[0])
        } else bytes = await download()
        const version = verifiedVersion(bytes)
        if (action === 'install' && version !== latestModeVersion) throw Error('下载的语言包版本不匹配。')
        moduleSource(bytes, version, modeCatalog[id].file)
        await replace(archive(version), bytes)
        packages[id] = version
        if (!previous) disabled.delete(id)
      } else throw Error('未知语言包操作。')
    }
    const next = { disabled: [...disabled], packages }
    await replace(preferences(), JSON.stringify(next))
    state = next
    if (previous && !Object.values(packages).includes(previous)) {
      await unlink(archive(previous)).catch(error => {
        if (error.code !== 'ENOENT') console.warn('清理旧语言包缓存失败', error)
      })
    }
    return true
  } finally { busy = false }
}
