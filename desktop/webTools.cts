import { dialog, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { Worker } from 'node:worker_threads'
import { gunzip } from 'node:zlib'
import { downloadBytes, npmMembers, readPackage } from './languagePacks.cjs'

const packages = [
  ['vscode-html-languageservice', '5.6.2', 'ulCrSnFnfQ16YzvwnYUgEbUEl/ZG7u2eV27YhvLObSHKkb8fw1Z9cgsnUwjTEeDIdJDoTDTDpxuhQwoenoLNMg=='],
  ['vscode-css-languageservice', '6.3.10', 'eq5N9Er3fC4vA9zd9EFhyBG90wtCCuXgRSpAndaOgXMh1Wgep5lBgRIeDgjZBW9pa+332yC9+49cZMW8jcL3MA=='],
  ['vscode-languageserver-textdocument', '1.0.12', 'cxWNPesCnQCcMPeenjKKsOCKQZ/L6Tv19DTRIGuLWe32lyzWhihGVJ/rcckZXJxfdKCFvRLS3fpBIsV/ZGX4zA=='],
  ['vscode-languageserver-types', '3.17.5', 'Ld1VelNuX9pdF39h2Hgaeb5hEZM2Z3jUrrMgWQAu82jMtZp7p3vJT3BzToKtZI7NgQssZje5o0zryOrhQvzQAg=='],
  ['vscode-uri', '3.1.0', '/BpdSx+yCQGnCvecbyXdxHDkuk55/G3xwnC0GqY4gmQ3j+A+g8kzzgB4Nk/SINjqn6+waqw3EgbVF2QKExkRxQ=='],
  ['@vscode/l10n', '0.0.18', 'KYSIHVmslkaCDyw013pphY+d7x1qV8IZupYfeIfzNA+nsaWHbn5uPuQRvdRFsa9zFzGeudPuoGoZ1Op4jrJXIQ=='],
  ['htmlhint', '1.9.2', 'PweWSPA1Pb+AVFIOSpIGu5KhLdmtk/uf/0CpjvrDf6XUWmdTyqUljlylwSxQ0AWLvPGcBxK2n8uISsI4lCOkBQ=='],
]
const unpack = promisify(gunzip)

export async function installMarkup(win: BrowserWindow, target: string, offline: boolean) {
  let directory: string | undefined
  if (offline) {
    const choice = await dialog.showOpenDialog(win, { title: '选择 HTML / CSS 离线包目录', properties: ['openDirectory'] })
    directory = choice.filePaths[0]
    if (choice.canceled || !directory) return false
  }
  for (const [name, version, checksum] of packages) {
    const file = name.split('/').pop() + '-' + version + '.tgz'
    const archive = await (directory ? readPackage(join(directory, file)) :
      downloadBytes('https://registry.npmjs.org/' + name + '/-/' + file, 1024 * 1024))
      .catch(() => { throw Error((offline ? '无法读取 ' : '无法下载 ') + file) })
    if (createHash('sha512').update(archive).digest('base64') !== checksum)
      throw Error(file + ' 校验失败，请使用官方原包。')
    const tar = await unpack(archive, { maxOutputLength: 8 * 1024 * 1024 })
    for (const [member, bytes] of npmMembers(tar)) {
      if (!/^(?:lib\/umd\/[\w./-]+|dist\/(?:main|htmlhint)\.js|package\.json|LICENSE\.md|License\.txt|thirdpartynotices\.txt)$/.test(member) ||
        member.split('/').includes('..')) continue
      const path = join(target, 'node_modules', name, member)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, { flag: 'wx' })
    }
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

type Binding = { folder: string; verify: () => Promise<void> }
type Job = { resolve: (result: unknown) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout }
let session: { worker: Worker; folder: string; idle?: NodeJS.Timeout; jobs: Map<number, Job> } | undefined
let starting: { folder: string; ready: Promise<void> } | undefined
let serial = 0

export function stopMarkup(error = Error('HTML / CSS 服务已停止。')) {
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
  current.worker.terminate().catch(reason => console.error('无法释放 HTML / CSS 服务', reason))
}

function start(binding: Binding) {
  const worker = new Worker(join(__dirname, 'webWorker.cjs'), { workerData: binding.folder })
  const current: NonNullable<typeof session> = { worker, folder: binding.folder, jobs: new Map() }
  session = current
  worker.unref()
  worker.on('message', ({ id, result, error }) => {
    const job = current.jobs.get(id)
    if (!job) return
    current.jobs.delete(id)
    clearTimeout(job.timeout)
    if (error) job.reject(Error(error))
    else job.resolve(result)
    if (!current.jobs.size) current.idle = setTimeout(() => stopMarkup(), 30000)
  })
  worker.once('error', error => { if (session === current) stopMarkup(error) })
  worker.once('exit', () => { if (session === current) stopMarkup(Error('HTML / CSS 服务异常退出。')) })
}

export async function runMarkup(binding: Binding, request: object) {
  if ((session && session.folder !== binding.folder) || (starting && starting.folder !== binding.folder)) stopMarkup()
  if (!session) {
    const pending = starting ??= { folder: binding.folder, ready: binding.verify() }
    try {
      await pending.ready
      if (starting === pending) start(binding)
    } finally {
      if (starting === pending) starting = undefined
    }
  }
  const current = session
  if (!current || current.folder !== binding.folder) throw Error('语言服务已切换。')
  clearTimeout(current.idle)
  return new Promise<unknown>((resolve, reject) => {
    const id = ++serial
    const timeout = setTimeout(() => stopMarkup(Error('HTML / CSS 分析超时。')), 10000)
    current.jobs.set(id, { resolve, reject, timeout })
    current.worker.postMessage({ id, ...request })
  })
}
