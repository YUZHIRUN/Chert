import { app, dialog, net, protocol, type BrowserWindow } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { localDependencies, localReleases, verifyLocal } from './localAssets.cjs'
import { access, rm, rmdir, mkdir, readdir, readFile, rename, unlink, writeFile, open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import { bundleFor, latestModeVersion, modeCatalog, coreLanguages, languageBundles, type LanguageState } from './languages.js'

const approved = new Map([
  ['6.5.5', '9ltT214oMb3Y1w5eAZMSigzrjzZnMI2Wa3Feq73rU/i4C56MkwrpfswfQYOr28C5pXr6dWwspNTMyeHXlzWMxg=='],
  ['6.5.4', '/cZr6qZyl08iYNLGsJ862CXXNI51LryRFRE40ejgoIjXZz0C1rGkD3/Ek5jM/8w1ceRjqtt4qx/KLMh4zBTgew=='],
])
const directory = () => join(app.getPath('userData'), 'language-packs')
const preferences = () => join(directory(), 'installed.json')
const archive = (version: string) => join(directory(), 'legacy-modes-' + version + '.tgz')
const limit = 1024 * 1024
const groups = new Set([...coreLanguages, ...Object.keys(languageBundles), ...Object.keys(modeCatalog)])
let state: LanguageState = { disabled: [], packages: {} }
let busy = false

// Keep the persisted document separate from the subset this release can run.
export function packageManifest<T extends object>(path: () => string, valid?: (record: T) => boolean) {
  let original: string | null | undefined
  const read = () => readFile(path(), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  async function check() {
    if (await read() !== original) throw Error('安装记录已更改，请重启 Chert 后重试。')
  }
  return {
    async load(legacy?: () => Promise<string | undefined>) {
      original = undefined
      const text = await read()
      const record = JSON.parse(text ?? await legacy?.() ?? '{}')
      if (!record || typeof record !== 'object' || Array.isArray(record) || (valid && !valid(record)))
        throw Error('安装记录格式无效。')
      original = text
      return record as T
    },
    copy(): T {
      if (original === undefined)
        throw Error('安装记录无法读取，请检查 ' + path() + ' 后重启 Chert。')
      return JSON.parse(original ?? '{}')
    },
    check,
    async save(record: T, operation?: string) {
      const text = JSON.stringify(record)
      await replace(path(), text, operation, check)
      original = text
    },
  }
}

const syntaxManifest = packageManifest<Partial<LanguageState>>(preferences, saved =>
  (saved.disabled === undefined || Array.isArray(saved.disabled)) &&
  (saved.packages === undefined || !!saved.packages && typeof saved.packages === 'object' && !Array.isArray(saved.packages)))

const grammarReleases: Record<string, [string, string]> = {
  '@codemirror/lang-css': ['6.3.1', 'kr5fwBGiGtmz6l0LSJIbno9QrifNMUusivHbnA1H6Dmqy4HZFte3UAICix1VuKo0lMPKQr2rqB+0BkKi/S3Ejg=='],
  '@codemirror/lang-html': ['6.4.12', 'pw2ReWKUqSkbvh76RAT4NYxiogRu+PWkR2ukAwO9uOgrm8uipkzjtKKtNpyeAQwHOqxEeSvAXZ6vr3AfyB9y/w=='],
  '@codemirror/lang-javascript': ['6.2.5', 'zD4e5mS+50htS7F+TYjBPsiIFGanfVqg4HyUz6WNFikgOPf2BgKlx+TQedI1w6n/IqRBVBbBWmGFdLB/7uxO4A=='],
  '@codemirror/lang-python': ['6.2.1', 'IRjC8RUBhn9mGR9ywecNhB51yePWCGgvHfY1lWN/Mrp3cKuHr0isDKia+9HnvhiWNnMpbGhWrkhuWOc09exRyw=='],
  '@codemirror/lang-rust': ['6.0.2', 'EZaGjCUegtiU7kSMvOfEZpaCReowEf3yNidYu7+vfuGTm9ow4mthAparY5hisJqOHmJowVH3Upu+eJlUji6qqA=='],
  '@codemirror/lang-vue': ['0.1.3', 'QSKdtYTDRhEHCfo5zOShzxCmqKJvgGrZwDQSdbvCRJ5pRLWBS7pD/8e/tH44aVQT6FKm0t6RVNoSUWHOI5vNug=='],
  '@codemirror/lang-xml': ['6.1.0', '3z0blhicHLfwi2UgkZYRPioSgVTo9PV5GP5ducFH6FaHy0IAJRg+ixj5gTR1gnT/glAIC8xv4w2VL1LoZfs+Jg=='],
  '@codemirror/lang-yaml': ['6.1.4', 'JbApYqMivIa6ZwP8kCqqAU70QVehZqypbf8wpsdFh1GpPjEdJD54plnduHpd4SgsTdrWoTo2xJdCS1BpE6yBxw=='],
  '@lezer/css': ['1.3.9', 'ZmzgvTOBdJWGIsY/ItAfN7UW8DV802oZG+jeG6E508SwEzz5YhuAajptpWPICvIyqYAD2+VjMdOS40GgGkyEOQ=='],
  '@lezer/html': ['1.3.13', 'oI7n6NJml729m7pjm9lvLvmXbdoMoi2f+1pwSDJkl9d68zGr7a9Btz8NdHTGQZtW2DA25ybeuv/SyDb9D5tseg=='],
  '@lezer/javascript': ['1.5.7', 'o3Rn+TzKuN25sdILOZFXi8hz4K/ed4OK0I+QrAi7Zzn3tXRBZmfsQrZpLX47ZYK/rZU8Vu4jLkz4SOSYRzBfjw=='],
  '@lezer/python': ['1.1.22', 'GWrnkZE2KAHPIcuMXiWlYsqR8yMj/1Nb2zQCeA4KpdmQWoJLPnXAVHRL2sZlJVCsgEfgAuyQF/n2hVmPyn7zEw=='],
  '@lezer/rust': ['1.0.3', 'XxErOjZzQ7yJt1agUT4fu9qQvESZ3acgoxpPaPTPOiUx+duCjaVAtZGFIgphkHxlN05djdVAIOy/wItShMEjqQ=='],
  '@lezer/xml': ['1.0.7', 'hsbTCF0KaRBCdr51nZckW0LWyuv5tD9gvW1wHYHfesCsp7OCR7Y48Vs+tAKW8E2fKU+LcCBoI9eziZkLwOH72w=='],
  '@lezer/yaml': ['1.1.0', 'BQYEPmT/2aOJM5mJ0dwDmGp33CyQb9XBAEh389zSnsvO/4WgPx1HGNqz5ZwP8hYkZaDNf757XyHIjAf2gUu49w=='],
  'lezer-toml': ['1.0.0', 'WRzDzRWuXUU2L0RLUSkb5o9nRhMntko8Z2PF6QIHZV+y81RNSZ3XsmECyevYHazA5S9Q4iRLM7njyXNngzILyQ=='],
}
const grammarFile = (name: string) => name.replace('@', '').replace('/', '-') + '-' + grammarReleases[name][0] + '.tgz'
const grammarPath = (name: string) => join(directory(), grammarFile(name))
const dependencies = (ids: string[]) => new Set(ids.flatMap(id => bundleFor(id)?.modules ?? []))
let grammars: string[] = []

function grammarSource(name: string, bytes: Buffer) {
  if (createHash('sha512').update(bytes).digest('base64') !== grammarReleases[name][1])
    throw Error(grammarFile(name) + ' 校验失败。')
  const tar = gunzipSync(bytes, { maxOutputLength: 4 * limit })
  for (const [file, data] of npmMembers(tar)) {
    if (file === 'dist/index.cjs') {
      // Use the renderer’s CodeMirror instances. A second copy breaks extension identity.
      return 'export default function(require, exports) {\n' + data.toString('utf8') + '\n}\n'
    }
  }
  throw Error(name + ' 缺少语法模块。')
}

export const localDirectory = () => join(directory(), 'tools-v1', 'node_modules')

async function prepareLocal(name: string, operation: string, offline?: string) {
  const root = localDirectory()
  try {
    await verifyLocal(root, name)
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('语言工具需修复', error)
  }
  const release = localReleases[name]
  const file = name.split('/').pop() + '-' + release.version + '.tgz'
  const url = 'https://registry.npmjs.org/' + name + '/-/' + file
  const bytes = await (offline ? readPackage(join(offline, file), 2 * limit) : downloadBytes(url, 2 * limit))
    .catch(() => { throw Error((offline ? '无法读取 ' : '无法下载 ') + file) })
  if (createHash('sha512').update(bytes).digest('base64') !== release.archive) throw Error(file + ' 校验失败。')
  const tar = gunzipSync(bytes, { maxOutputLength: 20 * limit })
  for (const [entry, data] of npmMembers(tar)) {
    if (!release.files.includes(entry)) continue
    const path = join(root, name, entry)
    await mkdir(dirname(path), { recursive: true })
    await replace(path, data, operation)
  }
  await verifyLocal(root, name)
}

export async function prepareGrammar(id: string, operation: string, offline?: string) {
  for (const name of localDependencies([id])) await prepareLocal(name, operation, offline)

  await mkdir(directory(), { recursive: true })
  for (const name of dependencies([id])) {
    try {
      grammarSource(name, await readPackage(grammarPath(name)))
      continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('语法模块需修复', error)
    }
    const file = grammarFile(name)
    const url = 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').pop() + '-' + grammarReleases[name][0] + '.tgz'
    const bytes = await (offline ? readPackage(join(offline, file)) : downloadBytes(url, limit))
      .catch(() => { throw Error((offline ? '无法读取 ' : '无法下载 ') + file) })
    grammarSource(name, bytes)
    await replace(grammarPath(name), bytes, operation)
  }
}

export async function restoreGrammars(ids: unknown) {
  if (!Array.isArray(ids) || !ids.length) return
  const files = new Set(await readdir(directory()).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  }))
  const available = new Set<string>()
  for (const name of localDependencies(ids)) {
    try {
      await Promise.all(localReleases[name].files.map(file => access(join(localDirectory(), name, file))))
      available.add(name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('语言工具不可用', error)
    }
  }
  activateGrammars(ids.filter(id => typeof id === 'string' &&
    bundleFor(id)?.modules.every(name => files.has(grammarFile(name))) &&
    [...localDependencies([id])].every(name => available.has(name))))
}

export function activateGrammars(ids: string[]) {
  grammars = ids.filter(id => !!bundleFor(id))
}

export async function releaseGrammars(id: string, retained: string[], interrupted?: string) {
  const shared = localDependencies(retained)
  const removed = localDependencies([id])
  const root = localDirectory()
  for (const name of removed) {
    if (!shared.has(name)) await rm(join(root, name), { force: true, recursive: true })
    else if (interrupted) {
      for (const file of localReleases[name].files)
        await rm(join(root, name, file) + '.' + interrupted + '.tmp', { force: true })
    }
  }
  if (!shared.size && removed.size) {
    for (const dir of [join(root, '@lumis-sh'), join(root, '@wasm-fmt'), root, dirname(root)]) {
      await rmdir(dir).catch(error => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error
      })
    }
  }
  const keep = dependencies(retained)
  for (const name of dependencies([id])) {
    if (interrupted) await rm(grammarPath(name) + '.' + interrupted + '.tmp', { force: true })
    if (!keep.has(name)) await rm(grammarPath(name), { force: true })
  }
}

export function languageState() { return { ...state, grammars } }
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
    const saved = await syntaxManifest.load()
    const packages: Record<string, string> = {}
    for (const id of Object.keys(modeCatalog)) {
      const version = saved?.packages?.[id]
      if (version && approved.has(version)) packages[id] = version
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
    if (id === 'grammar') {
      const name = url.pathname.slice(1)
      if (!dependencies(grammars).has(name)) return new Response(null, { status: 404 })
      try {
        const source = grammarSource(name, await readPackage(grammarPath(name)))
        return new Response(source, { headers: {
          'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store',
        } })
      } catch (error) {
        console.error('语法模块加载失败', error)
        return new Response(null, { status: 400 })
      }
    }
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

async function publishPackageFile(temporary: string, path: string, check?: () => Promise<void>) {
  // On Windows a short-lived reader can block replacement even after our write handle closes.
  const delays = [0, 60, 150, 350, 750]
  for (const delay of delays) {
    if (delay) await wait(delay)
    if (check) await check()
    try {
      await rename(temporary, path)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || !code || !['EBUSY', 'EPERM', 'EACCES'].includes(code)) throw error
      if (delay === delays.at(-1))
        throw Error('无法更新 ' + basename(path) + '，文件被占用或没有写入权限。请稍后重试。', { cause: error })
    }
  }
}

async function replace(path: string, bytes: string | Buffer, operation: string = randomUUID(), check?: () => Promise<void>) {
  const temporary = path + '.' + operation + '.tmp'
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    await publishPackageFile(temporary, path, check)
  } catch (error) {
    await unlink(temporary).catch(reason => {
      if (reason.code !== 'ENOENT') console.warn('清理语言包临时文件失败', reason)
    })
    throw error
  }
}

export async function changePackage(win: BrowserWindow, id: string, action: string) {
  if (!groups.has(id)) throw Error('未知语言。')
  if (busy) throw Error('请等待上一次语言设置完成。')
  busy = true
  try {
    const saved = syntaxManifest.copy()
    const previous = state.packages[id]
    const packages = { ...state.packages }
    const disabled = new Set(state.disabled)
    await mkdir(directory(), { recursive: true })
    if (action === 'enable' || action === 'disable') {
      if (Object.hasOwn(modeCatalog, id) && !previous && !grammars.includes(id) && id !== 'python') throw Error('请先安装语法包。')
      if (action === 'disable') disabled.add(id)
      else disabled.delete(id)
    } else {
      if (!Object.hasOwn(modeCatalog, id)) throw Error('内置语言无法卸载或替换。')
      if (action === 'uninstall' || (bundleFor(id) && action === 'retire')) {
        delete packages[id]
        if (action === 'uninstall') disabled.delete(id)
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
    const retained = { ...saved.packages }
    if (packages[id]) retained[id] = packages[id]
    else if (action === 'uninstall' || action === 'retire') delete retained[id]
    const inactive = (saved.disabled ?? []).filter(key => !groups.has(key))
    await syntaxManifest.save({ ...saved, disabled: [...inactive, ...disabled], packages: retained })
    state = { disabled: [...disabled], packages }
    if (previous && !Object.values(retained).includes(previous)) {
      await unlink(archive(previous)).catch(error => {
        if (error.code !== 'ENOENT') console.warn('清理旧语言包缓存失败', error)
      })
    }
    return true
  } finally { busy = false }
}
