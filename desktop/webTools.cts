import { app, dialog, utilityProcess, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { Worker } from 'node:worker_threads'
import { isLocalLanguage } from './languages.js'
import { gunzip } from 'node:zlib'
import { downloadBytes, npmMembers, readPackage } from './languagePacks.cjs'
import { npmUrl, workerPackages, xmlSchema, type WorkerPack } from './languageReleases.cjs'

const unpack = promisify(gunzip)

function vueMember(name: string, member: string) {
  if (name === '@vue/language-core' && /^types\/[\w-]+\.d\.ts$/.test(member)) return true
  if (name === 'typescript') return /^(?:lib\/(?:typescript\.js|lib[\w.]*\.d\.ts)|package\.json|LICENSE\.txt|ThirdPartyNoticeText\.txt)$/.test(member)
  return /^[\w./-]+$/.test(member) && !member.split('/').includes('..') &&
    /(?:\.(?:c?js|json)$|^licen[cs]e(?:\.\w+)?$)/i.test(member) && !/^(?:tests?|__tests__|esm|es)\//.test(member)
}

function yamlMember(name: string, file: string) {
  if (/^(?:package\.json|license(?:\.\w+)?|notice(?:\.\w+)?)$/i.test(file)) return true
  if (name === 'prettier') return /^(?:standalone|plugins\/(?:yaml|estree))\.mjs$/.test(file)
  return !/^(?:test|tests|examples|browser|coverage|__tests__)\//.test(file) && /\.(?:[cm]?js|json)$/.test(file)
}

export async function installMarkup(win: BrowserWindow, target: string, offline: boolean, tool: WorkerPack, sourceDirectory?: string) {
  const types = tool === 'vue-language-tools'
  const data = tool === 'xml-tools' || tool === 'vscode-json'
  const label = { 'yaml-language-server': 'YAML', 'web-markup': 'HTML / CSS / Vue', 'vue-language-tools': 'Vue Language Tools', 'xml-tools': 'XML', 'vscode-json': 'JSON' }[tool]
  let directory = sourceDirectory
  if (offline && !directory) {
    const choice = await dialog.showOpenDialog(win, { title: '选择 ' + label + ' 离线包目录', properties: ['openDirectory'] })
    directory = choice.filePaths[0]
    if (choice.canceled || !directory) return false
  }
  const dependencies = workerPackages[tool]
  for (const [name, version, checksum] of dependencies) {
    const limit = (name === 'typescript' || name === 'prettier' ? 8 : 1) * 1024 * 1024
    const file = name.split('/').pop() + '-' + version + '.tgz'
    const archive = await (directory ? readPackage(join(directory, file), limit) :
      downloadBytes(npmUrl(name, version), limit))
      .catch(() => { throw Error((offline ? '无法读取 ' : '无法下载 ') + file) })
    if (createHash('sha512').update(archive).digest('base64') !== checksum)
      throw Error(file + ' 校验失败，请使用官方原包。')
    const tar = await unpack(archive, { maxOutputLength: 8 * limit })
    for (const [member, bytes] of npmMembers(tar)) {
      const protocol = tool === 'yaml-language-server' && name === 'vscode-languageserver-protocol' && member === 'lib/common/protocol.$.js'
      if (member.split('/').includes('..') || (!protocol && !/^[\w./-]+$/.test(member))) continue
      const required = tool === 'yaml-language-server' ? yamlMember(name, member) :
        data ? /^(?:lib\/umd\/[\w./-]+|dist\/cjs\/[\w./-]+\.js|package\.json|license(?:\.\w+)?|COPYING|saxes\.js|xml(?:ns)?\/[\w./-]+\.js|dist\/main\.js|index-node\.js|xmllint-node\.js|xmllint\.wasm)$/i.test(member) :
        types ? vueMember(name, member) : /^(?:lib\/umd\/[\w./-]+|dist\/(?:main|htmlhint)\.js|package\.json|LICENSE\.md|License\.txt|thirdpartynotices\.txt)$/.test(member)
      // Extra notices live outside the pinned module tree so existing installations keep the same digest.
      if (!required && !/^(?:thirdpartynotices\.txt|THIRD-PARTY-NOTICES\.md)$/i.test(member)) continue
      const path = join(target, required ? 'node_modules' : 'notices', name, member)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, { flag: 'wx' })
    }
  }
  if (tool === 'xml-tools') {
    const standard = directory ? await readPackage(join(directory, 'xml.xsd'), 32768) :
      await downloadBytes(xmlSchema.url, 32768)
    if (createHash('sha512').update(standard).digest('base64') !== xmlSchema.archive)
      throw Error('W3C xml.xsd 校验失败。')
    await writeFile(join(target, 'node_modules', 'xml.xsd'), standard, { flag: 'wx' })
  }
  return true
}

export async function markupDigest(folder: string) {
  const base = join(folder, 'node_modules')
  const files = []
  for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw Error('语言包中存在无效文件。')
    files.push(relative(base, join(entry.parentPath, entry.name)).split(sep).join('/'))
  }
  const digest = createHash('sha256')
  for (const file of files.sort()) digest.update(file).update('\0').update(await readFile(join(base, file))).update('\0')
  return digest.digest('hex')
}

type Binding = { folder: string; verify: () => Promise<void>; vue?: { folder: string; verify: () => Promise<void> } }
type Job = { resolve: (result: unknown) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout }
type Response = { id: number; result?: unknown; error?: string }
type Session = {
  folder: string
  jobs: Map<number, Job>
  idle?: NodeJS.Timeout
  send: (data: object) => void
  close: () => void
}

function channel(script = 'webWorker.cjs') {
  let session: Session | undefined
  let starting: { folder: string; ready: Promise<void> } | undefined
  let serial = 0
  let retiring = false

  function scheduleRelease(current: Session) {
    clearTimeout(current.idle)
    current.idle = setTimeout(() => {
      if (session === current && !current.jobs.size) stop()
    }, retiring ? 5000 : 30000)
  }

  function retire() {
    if (retiring || (!session && !starting)) return
    retiring = true
    if (session && !session.jobs.size) scheduleRelease(session)
  }

  function stop(error = Error('语言服务已停止。')) {
    starting = undefined
    const current = session
    session = undefined
    if (!current) return
    clearTimeout(current.idle)
    for (const job of current.jobs.values()) {
      clearTimeout(job.timeout)
      job.reject(error)
    }
    current.jobs.clear()
    current.close()
  }

  function start(binding: Binding, folder: string) {
    const entry = join(__dirname, script)
    function receive({ id, result, error }: Response) {
      const job = current.jobs.get(id)
      if (!job) return
      current.jobs.delete(id)
      clearTimeout(job.timeout)
      if (error) job.reject(Error(error))
      else job.resolve(result)
      if (!current.jobs.size) scheduleRelease(current)
    }
    function exited() {
      if (session === current) stop(Error('语言服务异常退出。'))
    }
    let current: Session
    if (binding.vue) {
      // A TypeScript graph can leave hundreds of MB in the Windows process heap after worker termination.
      const child = utilityProcess.fork(entry, [binding.folder], { serviceName: 'Chert Vue Language Tools' })
      current = { folder, jobs: new Map(), send: data => child.postMessage(data), close: () => child.kill() }
      child.on('message', receive)
      child.once('exit', exited)
      child.once('error', exited)
    } else {
      const worker = new Worker(entry, { workerData: binding.folder })
      current = { folder, jobs: new Map(), send: data => worker.postMessage(data), close: () => {
        worker.terminate().catch(reason => console.error('无法释放语言服务', reason))
      } }
      worker.unref()
      worker.on('message', receive)
      worker.once('error', error => { if (session === current) stop(error) })
      worker.once('exit', exited)
    }
    session = current
  }

  async function run(binding: Binding, request: object) {
    retiring = false
    const folder = JSON.stringify([binding.folder, binding.vue?.folder])
    if ((session && session.folder !== folder) || (starting && starting.folder !== folder)) stop()
    if (!session) {
      const pending = starting ??= { folder, ready: Promise.all([binding.verify(), binding.vue?.verify()]).then(() => {}) }
      try {
        await pending.ready
        if (starting === pending) start(binding, folder)
      } finally {
        if (starting === pending) starting = undefined
      }
    }
    const current = session
    if (!current || current.folder !== folder) throw Error('语言服务已切换。')
    clearTimeout(current.idle)
    return new Promise<unknown>((resolve, reject) => {
      const id = ++serial
      const timeout = setTimeout(() => stop(Error('语言分析超时。')), binding.vue ? 30000 : 10000)
      current.jobs.set(id, { resolve, reject, timeout })
      try { current.send({ id, ...request, vueFolder: binding.vue?.folder }) }
      catch (error) { stop(error instanceof Error ? error : Error(String(error))) }
    })
  }
  return { run, stop, retire }
}

export const localChannel = channel('localWorker.cjs')
export const dataChannels = { yaml: channel('dataWorker.cjs'), xml: channel('dataWorker.cjs'), json: channel('dataWorker.cjs') }
app.once('will-quit', () => {
  localChannel.stop()
  dataChannels.yaml.stop()
  dataChannels.xml.stop()
  dataChannels.json.stop()
})
export const tailwindChannel = channel('tailwindWorker.cjs')
app.once('will-quit', () => tailwindChannel.stop())

const markup = channel()
const vue = channel()

export function retireUnusedWorkers(open: Set<string>) {
  if (!open.has('vue')) vue.retire()
  if (![...open].some(isLocalLanguage)) localChannel.retire()
  for (const [language, worker] of Object.entries(dataChannels)) {
    if (!open.has(language)) worker.retire()
  }
  if (!open.has('html') && !open.has('css') && !open.has('vue')) {
    markup.retire()
    if (!open.has('javascript') && !open.has('typescript')) tailwindChannel.retire()
  }
}

export function runMarkup(binding: Binding, request: object) {
  return (binding.vue ? vue : markup).run(binding, request)
}

export function stopVue() {
  vue.stop()
}

export function stopMarkup() {
  markup.stop()
  vue.stop()
}

app.once('will-quit', stopMarkup)
