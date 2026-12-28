import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'

export const providers = {
  cursor: { label: 'Cursor', source: 'Cursor' },
  trae: { label: 'TRAE', source: 'TRAE 中国版' },
  antigravity: { label: 'Antigravity', source: 'Google' },
  codex: { label: 'Codex', source: 'OpenAI · npm' },
  deepseek: { label: 'DeepSeek Harness', source: 'DeepSeek · npm / Node.js' },
  kimi: { label: 'Kimi Code', source: 'Moonshot AI · GitHub' },
}
export type Provider = keyof typeof providers
export function isProvider(value: unknown): value is Provider {
  return typeof value === 'string' && Object.hasOwn(providers, value)
}

export type Artifact = { url: string; digest: string; algorithm: 'sha256' | 'sha512' }
export type Release = { version: string; artifact: Artifact; node?: Artifact }
export type Progress = (stage: string, received?: number, total?: number) => void
export type Transport = (url: string, options: RequestInit) => Promise<Response>
const registry = 'https://registry.npmjs.org/'
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9a-z.-]{1,40})?$/i

function invalid(): never { throw Error('厂商发布信息已变更，暂时无法确认此版本。') }

async function response(url: string, signal: AbortSignal, request: Transport) {
  const options: RequestInit = { signal, redirect: 'manual', credentials: 'omit', headers: { 'User-Agent': 'Chert' } }
  try {
    let result = await request(url, options)
    if (result.status === 302 && new URL(url).hostname === 'github.com') {
      const location = new URL(result.headers.get('location') || 'about:blank')
      await result.body?.cancel()
      if (location.origin !== 'https://release-assets.githubusercontent.com' || location.username || location.password)
        throw Error()
      result = await request(location.href, options)
    }
    if (result.status === 200 && result.body) return result
    await result.body?.cancel()
    throw Error()
  } catch {
    signal.throwIfAborted()
    throw Error('无法访问官方发布源，请检查网络并重试。')
  }
}

async function* bytes(response: Response, limit: number, progress?: Progress) {
  const total = Number(response.headers.get('content-length')) || 0
  if (!response.body) throw Error('发布源没有返回内容。')
  const reader = response.body.getReader()
  let received = 0, last = 0
  try {
    if (total > limit) throw Error('下载内容超出大小限制。')
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      received += part.value.byteLength
      if (received > limit) throw Error('下载内容超出大小限制。')
      if (progress && Date.now() - last >= 180) {
        progress('下载中', received, total)
        last = Date.now()
      }
      yield part.value
    }
  } finally {
    try { await reader.cancel() }
    catch (error) { if (error instanceof Error && error.name !== 'AbortError') console.warn('关闭下载流失败', error.name) }
    reader.releaseLock()
  }
}

export async function download(artifact: Artifact, path: string, signal: AbortSignal, progress: Progress, request: Transport) {
  const hash = createHash(artifact.algorithm)
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)])
  const data = await response(artifact.url, timeout, request)
  async function* parts() {
    for await (const part of bytes(data, 512 * 1024 * 1024, progress)) {
      hash.update(part)
      yield part
    }
  }
  await pipeline(parts(), createWriteStream(path, { flags: 'wx' }), { signal: timeout })
  if (hash.digest('hex') !== artifact.digest) throw Error('安装包校验失败，请重新下载。')
}

export async function latest(id: Provider, parent: AbortSignal, request: Transport = fetch): Promise<Release> {
  if (!isProvider(id)) throw Error('未知助手。')
  const signal = AbortSignal.any([parent, AbortSignal.timeout(30000)])
  async function text(url: string) {
    const result = await response(url, signal, request)
    const chunks = []
    for await (const part of bytes(result, 1024 * 1024)) chunks.push(part)
    return Buffer.concat(chunks).toString('utf8')
  }
  async function json(url: string) {
    const content = await text(url)
    try { return JSON.parse(content) } catch { return invalid() }
  }
  async function npm(name: string, tag = 'latest') {
    const data = await json(registry + name.replace('/', '%2f') + '/' + tag)
    if (data?.name !== name || typeof data.version !== 'string' || !versionPattern.test(data.version)
      || (tag !== 'latest' && data.version !== tag)) invalid()
    return data
  }
  if (id === 'cursor') {
    // Read only the release identifier. Never execute the installer or follow URLs embedded in it.
    const script = await text('https://cursor.com/install')
    const releases = [...script.matchAll(/^DOWNLOAD_URL="https:\/\/downloads\.cursor\.com\/lab\/(\d{4}\.\d{2}\.\d{2}-[a-f0-9]{6,40})\//gm)]
    const version = releases.length === 1 && releases[0]?.[1]
    if (!version) invalid()
    const url = 'https://downloads.cursor.com/lab/' + version + '/windows/x64/agent-cli-package.zip'
    const digest = (await text(url + '.sha256')).trim().match(/^([a-f0-9]{64})\s+\*?agent-cli-package\.zip$/i)?.[1]
    if (!digest) invalid()
    return { version, artifact: { url, digest: digest.toLowerCase(), algorithm: 'sha256' } }
  }
  if (id === 'antigravity') {
    const data = await json('https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json')
    if (!versionPattern.test(data?.version) || !/^[a-f0-9]{128}$/i.test(data.sha512)
      || !/^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\/[\d.]+-\d+\/windows-x64\/cli_windows_x64\.exe$/.test(data.url)
      || !data.url.includes('/' + data.version + '-')) invalid()
    return { version: data.version, artifact: { url: data.url, digest: data.sha512.toLowerCase(), algorithm: 'sha512' } }
  }
  if (id === 'trae') {
    const base = 'https://lf-cdn.trae.com.cn/obj/trae-com-cn/trae-cli/v2'
    const data = await json(base + '/public/stable/latest.json')
    if (data?.product !== 'traecli' || data.schema_version !== 1 || data.distribution !== 'public' ||
        data.channel !== 'public' || data.release_channel !== 'stable' || typeof data.version !== 'string' ||
        !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(data.version) || !Array.isArray(data.artifacts)) invalid()
    const files = data.artifacts.filter((item: { platform?: string }) => item?.platform === 'windows-x86_64')
    const file = files[0]
    const url = base + '/releases/' + data.version + '/traex-windows-x86_64.zip'
    if (files.length !== 1 || file.layout_version !== 1 || file.compression !== 'zip' ||
        file.filename !== 'traex-windows-x86_64.zip' || file.url !== url ||
        typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(file.sha256)) invalid()
    return { version: data.version, artifact: { url, digest: file.sha256.toLowerCase(), algorithm: 'sha256' } }
  }
  if (id === 'kimi') {
    // GitHub's "latest" can refer to the desktop app in this repository.
    const { version } = await npm('@moonshot-ai/kimi-code')
    if (version.includes('-')) invalid()
    const tag = encodeURIComponent('@moonshot-ai/kimi-code@' + version)
    const url = 'https://github.com/MoonshotAI/kimi-code/releases/download/' + tag + '/kimi-code-win32-x64.zip'
    // GitHub's public API quota is shared by everyone behind the same proxy.
    const checksum = (await text(url + '.sha256')).trim()
    const digest = /^([a-f0-9]{64})[ \t]+\*?kimi-code-win32-x64\.zip$/i.exec(checksum)?.[1]
    if (!digest) invalid()
    return { version, artifact: { url, digest: digest.toLowerCase(), algorithm: 'sha256' } }
  }
  const name = id === 'codex' ? '@openai/codex' : '@deepseek-ai/dsh'
  const data = await npm(name)
  const version: string = data.version
  const pkg = id === 'codex' ? await npm(name, version + '-win32-x64') : data
  const url = registry + name + '/-/' + name.split('/')[1] + '-' + pkg.version + '.tgz'
  if (pkg.dist?.tarball !== url || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.dist.integrity)) invalid()
  const artifact: Artifact = { url, algorithm: 'sha512', digest: Buffer.from(pkg.dist.integrity.slice(7), 'base64').toString('hex') }
  if (id === 'codex') return { version, artifact }
  const nodeHashes = await text('https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt')
  const match = nodeHashes.match(/^([a-f0-9]{64})\s+node-(v26\.\d+\.\d+)-win-x64\.zip$/m)
  if (!match) invalid()
  return { version, artifact, node: { url: 'https://nodejs.org/dist/' + match[2] + '/node-' + match[2] + '-win-x64.zip',
    digest: match[1], algorithm: 'sha256' } }
}
