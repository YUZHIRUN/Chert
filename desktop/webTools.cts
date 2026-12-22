import { app, dialog, utilityProcess, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { Worker } from 'node:worker_threads'
import { isLocalLanguage } from './languages.js'
import { gunzip } from 'node:zlib'
import { downloadBytes, npmMembers, readPackage } from './languagePacks.cjs'

const protocolPackages = [
  ['vscode-languageserver-textdocument', '1.0.12', 'cxWNPesCnQCcMPeenjKKsOCKQZ/L6Tv19DTRIGuLWe32lyzWhihGVJ/rcckZXJxfdKCFvRLS3fpBIsV/ZGX4zA=='],
  ['vscode-languageserver-types', '3.17.5', 'Ld1VelNuX9pdF39h2Hgaeb5hEZM2Z3jUrrMgWQAu82jMtZp7p3vJT3BzToKtZI7NgQssZje5o0zryOrhQvzQAg=='],
  ['vscode-uri', '3.1.0', '/BpdSx+yCQGnCvecbyXdxHDkuk55/G3xwnC0GqY4gmQ3j+A+g8kzzgB4Nk/SINjqn6+waqw3EgbVF2QKExkRxQ=='],
  ['@vscode/l10n', '0.0.18', 'KYSIHVmslkaCDyw013pphY+d7x1qV8IZupYfeIfzNA+nsaWHbn5uPuQRvdRFsa9zFzGeudPuoGoZ1Op4jrJXIQ=='],
]
const yamlPackages = [
  ['yaml-language-server', '2.0.0', 'vT6ZEMTkXJA9Ixo07ByLgPkkt/L22fJdVDGAoB3EpPq3DCfKkMYeEeZdK5ECU6alwFUofhETo94/OV8GUxGuBg=='],
  ['@vscode/l10n', '0.0.18', 'KYSIHVmslkaCDyw013pphY+d7x1qV8IZupYfeIfzNA+nsaWHbn5uPuQRvdRFsa9zFzGeudPuoGoZ1Op4jrJXIQ=='],
  ['ajv', '8.20.0', 'Thbli+OlOj+iMPYFBVBfJ3OmCAnaSyNn4M1vz9T6Gka5Jt9ba/HIR56joy65tY6kx/FCF5VXNB819Y7/GUrBGA=='],
  ['fast-deep-equal', '3.1.3', 'f3qQ9oQy9j2AhBe/H9VC91wLmKBCCU/gDOnKNAYG5hswO7BLKj09Hc5HYNz9cGI++xlpDCIgDaitVs03ATR84Q=='],
  ['fast-uri', '3.1.9', 'hS/0Wt3Ya043oKXs0sIxrMpKQITXhMLIrVAKKXi4gozGC9v7YRWVnXIZzjNPTO02M9BdxLCWqK1yRXgNziVyJQ=='],
  ['json-schema-traverse', '1.0.0', 'NM8/P9n3XjXhIZn1lLhkFaACTOURQXjWhV4BA/RnOv8xvgqtqpAX9IO4mRQxSx1Rlo4tqzeqb0sOlruaOy3dug=='],
  ['require-from-string', '2.0.2', 'Xf0nWe6RseziFMu+Ap9biiUbmplq6S9/p+7w7YXP/JBHhrUDDUhwa+vANyubuqfZWTveU//DYVGsDG7RKL/vEw=='],
  ['ajv-draft-04', '1.0.0', 'mv00Te6nmYbRp5DCwclxtt7yV/joXJPGS7nM+97GdxvuttCOfgI3K4U25zboyeX0O+myI8ERluxQe5wljMmVIw=='],
  ['ajv-i18n', '4.2.0', 'v/ei2UkCEeuKNXh8RToiFsUclmU+G57LO1Oo22OagNMENIw+Yb8eMwvHu7Vn9fmkjJyv6XclhJ8TbuigSglPkg=='],
  ['jsonc-parser', '3.3.1', 'HUgH65KyejrUFPvHFPbqOY0rsFip3Bo5wb4ngvdi1EpCYWUQDC5V+Y7mZws+DLkr4M//zQJoanu1SP+87Dv1oQ=='],
  ['picomatch', '4.0.7', 'qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA=='],
  ['prettier', '3.10.3', 'BTnIlluKDaNehpeqxmLdnGWzqQymkp9A7bk0oPcKBeXaTGreVa0Kc/Wmu/T1baKNCbxvDPBVCaRP4ZGCfL16QA=='],
  ['request-light', '0.5.8', '3Zjgh+8b5fhRJBQZoy+zbVKpAQGLyka0MPgW3zruTF4dFFJ8Fqcfu9YsAvi/rvdcaTeWG3MkbZv4WKxAn/84Lg=='],
  ['vscode-languageserver', '10.1.2', 'pXPWde3RytdeBVEs6PulOOT5OpeXC5GkWRpcT11f5rNn41jviQsAYPyAqJ/0oVGETQLKPJtYbHNiMPlfLb0NTQ=='],
  ['vscode-languageserver-protocol', '3.18.4', 'CCXbyr99dafRJzJH/0Ryk7ly5T8XPmSR0//OuF2w4m+9JiOin7zcAT5iET8GRE7Z9taFBejb3GbM0a0mbjdbrg=='],
  ['vscode-jsonrpc', '9.0.3', 'qETYf9PCl1lVfwR+oBmMfc4vP2nqLNA35ABxorw3j06+xlKRgDVxbLgKm4Y/xPL0YWdeDjLoI4ImICIT3nB0zQ=='],
  ['vscode-languageserver-types', '3.18.4', 'nQsacoiijvl0fRf2q28uFDrAVwRhdCa3QveiF7/CX0r18mLR5FU/1WskSsCKOjmEbtteKUnY8x8Yzxop+k0zwg=='],
  ['vscode-languageserver-textdocument', '1.0.16', 'qeNEuOi9a3qkqRf7Gfez2WL2VwlBTLCNekHBGO9kxPVUp9XuY15yfTJ9jwvOwKI0I2MhUUfZq95NSp+LK1CLQg=='],
  ['vscode-uri', '3.2.0', 'm2gXo3bn0G1kT9InzMf07fTbqMbGtyckj3bH5ktLO+1Ssv+yiATZ4dhwaQv9UZWxJh6E9IFGnQyjgWVDWVBDrg=='],
  ['yaml', '2.8.3', 'AvbaCLOO2Otw/lW5bmh9d/WEdcDFdQp2Z2ZUH3pX9U2ihyUY0nvLv7J6TrWowklRGPYbB/IuIMfYgxaCPg5Bpg=='],
]
const jsonPackages = [
  ['vscode-json-languageservice', '5.6.4', 'i0MhkFmnQAbYr+PiE6Th067qa3rwvvAErCEUo0ql+ghFXHvxbwG3kLbwMaIUrrbCLUDEeULiLgROJjtuyYoIsA=='],
  ['jsonc-parser', '3.3.1', 'HUgH65KyejrUFPvHFPbqOY0rsFip3Bo5wb4ngvdi1EpCYWUQDC5V+Y7mZws+DLkr4M//zQJoanu1SP+87Dv1oQ=='],
  ...protocolPackages,
]
const xmlPackages = [
  ['saxes', '6.0.0', 'xAg7SOnEhrm5zI3puOOKyy1OMcMlIJZYNJY7xLBwSze0UjhPLnWfj2GF2EpT0jmzaJKIWKHLsaSSajf35bcYnA=='],
  ['xmlchars', '2.2.0', 'JZnDKK8B0RCDw84FNdDAIpZK+JuJw+s7Lz8nksI7SIuU3UXJJslUthsi+uWBUYOwPFwW7W7PRLRfUKpxjtjFCw=='],
  ['xmllint-wasm', '5.3.0', 'sEgRXdf2t13eYCFCURmCE6h2hwleEOIS9VL/jOh9JJJnez2YXIooi2Ghm05/JZEPXyPawN8sMASPVZlmh8Sd6A=='],
  ['xml-formatter', '3.7.1', 'km3zE1tfiz7NE+5+h9jK2VvYsumFa6yBlTUZwnJ62IIK/wmZv2nUgu61yFsodOrRCTpjacLb7DqEabGnWlVfng=='],
  ['xml-parser-xo', '4.1.7', 'VsSldE7IFuRrPopjIDp4Yunw1zf12iIyD1bPHZOuUeGXbzk4RH9+eOreHqF8NbjVHL/NrS0CdWhFOSAmgEyh/A=='],
]

const packages = [
  ['vscode-html-languageservice', '5.6.2', 'ulCrSnFnfQ16YzvwnYUgEbUEl/ZG7u2eV27YhvLObSHKkb8fw1Z9cgsnUwjTEeDIdJDoTDTDpxuhQwoenoLNMg=='],
  ['vscode-css-languageservice', '6.3.10', 'eq5N9Er3fC4vA9zd9EFhyBG90wtCCuXgRSpAndaOgXMh1Wgep5lBgRIeDgjZBW9pa+332yC9+49cZMW8jcL3MA=='],
  ...protocolPackages,
  ['htmlhint', '1.9.2', 'PweWSPA1Pb+AVFIOSpIGu5KhLdmtk/uf/0CpjvrDf6XUWmdTyqUljlylwSxQ0AWLvPGcBxK2n8uISsI4lCOkBQ=='],
]
const unpack = promisify(gunzip)

const vuePackages = [
  ['typescript', '5.9.3', 'jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw=='],
  ['@vue/language-core', '3.4.4', 'FOsM2fR/K2twyC29ZfMvAf2ldW7w5N+GX7pL7n4oyi9bJDvMC7HKLSBUq8CdKUPtcBnqlS4jC9dD1MPa0oGB2Q=='],
  ['@volar/language-core', '2.4.35', 'mhwxnhBiDawIGKqb6jV2fuE51LdkzqKzfztXKhjpN8KmE1foHa7zi5yRGK/lpFXiXXKgIcUdKC/Jp8ze1g9qZw=='],
  ['@volar/source-map', '2.4.35', 'nu5HHN/pgQQfYAi7pKanGHva9Tp/k/uKSsHF5iMM1Z2NZLd6jUrZvqbYqoph7EHn4Tp/IENDDB++gGicyPxXiA=='],
  ['@vue/compiler-dom', '3.5.48', 'KDOIgoJuUh6kyFpNLG7My2dqSZqlPetdjT7sFXa5WjVgWK07DlBDK17gqhb7uct/OEaxDJ9+CbQKVFbmDZiGEQ=='],
  ['@vue/compiler-core', '3.5.48', 'CmXQCSb3UJMwFzkKU1fHj6q/Ab36BsNwfSmeHF1L1DRNVGwkzOhVoIFtNb3oro0E24OoZWKp2mAe/LYi3wPFjg=='],
  ['@vue/shared', '3.5.48', 'ikUHOOKXU+tw2kbPWqEh++rIOXac/ruO7RCEn+iQV0QrtwZUTdBrfmx+i54QyNXLMx5FKxtXcX8jJolwA1WVgw=='],
  ['entities', '7.0.1', 'TWrgLOFUQTH994YUyl1yT4uyavY5nNB5muff+RtWaqNVCAK408b5ZnnbNAUEWLTCpum9w6arT70i1XdQ4UeOPA=='],
  ['@babel/parser', '7.29.21', 'PBD4t1z/yythmTKxpfqMBzoILri96GfWiGk/oB9N6D9dRdX+8MRgv7SWuS2JKGMgqzPv8OmCRjQndxa0y9km7Q=='],
  ['estree-walker', '2.0.2', 'Rfkk/Mp/DL7JVje3u18FxFujQlTNR2q6QfMSMB7AvCBx91NGj/ba3kCfza0f6dVDbw7YlRf/nDrn7pQrCCyQ/w=='],
  ['source-map-js', '1.3.0', 'pdUVfIWcK0kCgK831ibqkZDcL7I9zljjOu0TQFnA+fiQ6y1CYqYB7RkTOHHO45FGMg5P/Mvk/+4ToQ7gAYAL5Q=='],
  ['muggle-string', '0.4.1', 'VNTrAak/KhO2i8dqqnqnAHOa3cYBwXEZe9h+D5h/1ZqFSTEFHdM65lR7RoIqq3tBBYavsOXV84NoHXZ0AkPyqQ=='],
  ['path-browserify', '1.0.1', 'b7uo2UCUOYZcnF/3ID0lulOJi/bafxa1xPe7ZPsammBSpjSWQkjNxlt635YGS2MiR9GjvuXCtz2emr3jbsz98g=='],
  ['picomatch', '4.0.7', 'qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA=='],
  ['alien-signals', '3.2.1', 'I8FjmltrfnDFoZedi5CG8DghVYNhzb/Ijluz7tCSJH0xpd0484Kowhbb1XDYOxfJpU1p5wnM2X54dA+IfGyD1g=='],
  ['@volar/typescript', '2.4.35', 'vwGTiK/ZEh72+VryIUj7MWJKFmktfsscRGJmLAT9OgymS3v5GSmsv8EkKwypRENed1KVY6VblhiQhSixm2sV1Q=='],
  ['vscode-uri', '3.2.0', 'm2gXo3bn0G1kT9InzMf07fTbqMbGtyckj3bH5ktLO+1Ssv+yiATZ4dhwaQv9UZWxJh6E9IFGnQyjgWVDWVBDrg=='],
  ['@vue/typescript-plugin', '3.4.4', 'jy0WOjhGzgDPLqCO9DrROKNyF3dMjpS+GKy/4nvXghpqAUUufbLqsJVPYSyr/WfIqfAwY2HOqGqB/tyMPArpOA=='],
  ['@volar/language-service', '2.4.35', '1fX84XlyaS0FJIf38/Q8MLnaFk3Xcn2EYjwRJvTHpEtRsfY51zJRbmMLbcZARaY3ggsrkBeOJthuOvdylJspwQ=='],
  ['vscode-languageserver-textdocument', '1.0.16', 'qeNEuOi9a3qkqRf7Gfez2WL2VwlBTLCNekHBGO9kxPVUp9XuY15yfTJ9jwvOwKI0I2MhUUfZq95NSp+LK1CLQg=='],
  ['@vue/language-service', '3.4.4', '4kcGQ+JPBE4jgoVu6GUIE1xbr8oucYyvydb823IGhkw8rg8OQa+mHLiFj2QeJloL9vV9EY3G6uQDZN0hO2Nynw=='],
  ['volar-service-typescript', '0.0.72', 'DBXIuTv6ohNxf+Lj3eanvHm/89F1rHBh7y5eREg8dicyFFpNPeLVRp1ERbevCLgnH9H1J3bdHog3RtbqE7jfGw=='],
  ['semver', '7.8.6', '9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw=='],
]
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

type WorkerPack = 'yaml-language-server' | 'web-markup' | 'vue-language-tools' | 'xml-tools' | 'vscode-json'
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
  const dependencies = tool === 'yaml-language-server' ? yamlPackages : tool === 'xml-tools' ? xmlPackages : tool === 'vscode-json' ? jsonPackages : types ? vuePackages : packages
  for (const [name, version, checksum] of dependencies) {
    const limit = (name === 'typescript' || name === 'prettier' ? 8 : 1) * 1024 * 1024
    const file = name.split('/').pop() + '-' + version + '.tgz'
    const archive = await (directory ? readPackage(join(directory, file), limit) :
      downloadBytes('https://registry.npmjs.org/' + name + '/-/' + file, limit))
      .catch(() => { throw Error((offline ? '无法读取 ' : '无法下载 ') + file) })
    if (createHash('sha512').update(archive).digest('base64') !== checksum)
      throw Error(file + ' 校验失败，请使用官方原包。')
    const tar = await unpack(archive, { maxOutputLength: 8 * limit })
    for (const [member, bytes] of npmMembers(tar)) {
      const protocol = tool === 'yaml-language-server' && name === 'vscode-languageserver-protocol' && member === 'lib/common/protocol.$.js'
      if (member.split('/').includes('..') || (!protocol && !/^[\w./-]+$/.test(member))) continue
      if (tool === 'yaml-language-server' ? !yamlMember(name, member) :
        data ? !/^(?:lib\/umd\/[\w./-]+|dist\/cjs\/[\w./-]+\.js|package\.json|license(?:\.\w+)?|COPYING|saxes\.js|xml(?:ns)?\/[\w./-]+\.js|dist\/main\.js|index-node\.js|xmllint-node\.js|xmllint\.wasm)$/i.test(member) :
        types ? !vueMember(name, member) : !/^(?:lib\/umd\/[\w./-]+|dist\/(?:main|htmlhint)\.js|package\.json|LICENSE\.md|License\.txt|thirdpartynotices\.txt)$/.test(member)) continue
      const path = join(target, 'node_modules', name, member)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, { flag: 'wx' })
    }
  }
  if (tool === 'xml-tools') {
    const standard = directory ? await readPackage(join(directory, 'xml.xsd'), 32768) :
      await downloadBytes('https://www.w3.org/2001/xml.xsd', 32768)
    if (createHash('sha512').update(standard).digest('base64') !==
        'OLBWoHdDQLaj+lIfK6hXi9DTQHPqCgXE3XFO1KEQKNKwenTUOLFlbZ39C7mukXQdWhM8jec9/tfidPdzgWut3w==')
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
