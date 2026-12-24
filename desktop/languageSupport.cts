import { dataChannels, installMarkup, markupDigest, stopMarkup, stopVue, tailwindChannel } from './webTools.cjs'
import { app, dialog, type BrowserWindow } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { execFile } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { packageManifest, activateGrammars, languageState, prepareGrammar, releaseGrammars, restoreGrammars, downloadBytes, readPackage, npmMembers } from './languagePacks.cjs'
import { extractAnalyzer, formatPython, installService, nodeOptions, nodeReleases, programs, ruffRelease, sdk } from './servicePackages.cjs'
import { localAnalyzer, selectedRustTool, manualSdk, typescriptPath } from './languageTools.cjs'
import { bundleFor, servicePackage, supportCatalog, type SupportGroup } from './languages.js'

type Tool = typeof supportCatalog[SupportGroup]['tool']
type Release = { version: string; url: string; archive: string; files: string }
type Binding = {
  version: string
  source: 'online' | 'offline' | 'local'
  folder: string
  enabled: boolean
  generation: number
}
const releases: Record<Tool, Release[]> = {
  'yaml-language-server': [{ version: supportCatalog.yaml.version, url: '', archive: '',
    files: '445613fa16fa1dbc8f66c98982a028e9c1ac9e21cb75a09ac64809e324864090' }],
  'xml-tools': [{ version: supportCatalog.xml.version, url: '', archive: '',
    files: 'f86b1ce4dc0d84437ca4c3d748ded6629062141ffd1b24849c2b12e4b65f409c' }],
  'vscode-json': [{ version: supportCatalog.jsonService.version, url: '', archive: '',
    files: '53bc039c9f4fb89d04743a0fb0884ce5679bc675e435dd66982ce7b3180769d8' }],
  tailwindcss: [{ version: supportCatalog.tailwind.version,
    url: 'https://registry.npmjs.org/tailwindcss/-/tailwindcss-4.3.5.tgz',
    archive: 'FcQk9BuffmEHJP2G0XmB2SplU1aLTI7j07Kunk+U74Ny+XiWOtzXz9aujFZ/avntw1e2cOv/3PkgzflQ7gX2vQ==',
    files: '4f68db5e0085da5bbfbedd41eb0ca7c68b78c88f007a3c3eb87a8afd508d5a95' }],
  'vue-language-tools': [{ version: supportCatalog.vueTypes.version, url: '', archive: '',
    files: '05fee53b7e2d3d0d420b4d99cd33ac422c9d04ed6f2569614d40ccb38d228e0b' }],
  'web-markup': [{ version: supportCatalog.html.version, url: '', archive: '',
    files: 'd9af772a0b78eb51e8d4d8e0c18204f2e225523583bca9319569e24c4debf34d' }],
  'typescript-language-server': [nodeReleases['typescript-language-server']],
  pyright: [nodeReleases.pyright],
  ruff: [ruffRelease],
  'rust-analyzer': [
    { version: '0.3.3154-standalone', url: 'https://github.com/rust-lang/rust-analyzer/releases/download/2026-12-14/rust-analyzer-x86_64-pc-windows-msvc.zip',
      archive: '257bd90f70144fd737bd05bce8a465e4935b1dbf9765bfbc451147de65f6e7e5',
      files: '786d571cd70ff7b0129e425e84bc192ef6a8494c80822586627c7299c80a69e8' },
    { version: '0.3.3146-standalone', url: 'https://github.com/rust-lang/rust-analyzer/releases/download/2026-12-07/rust-analyzer-x86_64-pc-windows-msvc.zip',
      archive: 'd64c934956b50792f121edc8286c1995c8d54ab127de6c061b6e5ded99a18fe5',
      files: '49a71bfff849f6365b4586e949d0579da7cc1e65f90eedbfbd080870a30e79af' },
  ],
  taplo: [
    { version: '0.10.0', url: 'https://github.com/tamasfe/taplo/releases/download/0.10.0/taplo-windows-x86_64.gz',
      archive: '550fdc955343f8a196447a05346ecf8827e391726e4ded577bb00a0a36cf220c',
      files: '12660d24becf05a78b39133112e91d1bd319b22b8e49660448c222a6858a6827' },
    { version: '0.9.3', url: 'https://github.com/tamasfe/taplo/releases/download/0.9.3/taplo-full-windows-x86_64.gz',
      archive: '7fe00275adbb6685bcc08d41a12dc29917970daaf41e83568a75de99739eace4',
      files: 'a0a0b60a5c9cfb419d1f1530ce0bd405caa20985e791e84ac6d39ad705578d64' },
  ],
  prettier: [
    { version: '3.10.3', url: 'https://registry.npmjs.org/prettier/-/prettier-3.10.3.tgz',
      archive: 'BTnIlluKDaNehpeqxmLdnGWzqQymkp9A7bk0oPcKBeXaTGreVa0Kc/Wmu/T1baKNCbxvDPBVCaRP4ZGCfL16QA==',
      files: '9d0fcfbfd49f279de2508d243fc8cb81a344fce25fe6a6fb9e9df4c89653d06b' },
    { version: '3.7.4', url: 'https://registry.npmjs.org/prettier/-/prettier-3.7.4.tgz',
      archive: 'v6UNi1+3hSlVvv8fSaoUbggEM5VErKmmpGA7Pl3HF8V6uKY7rvClBOJlH6yNwQtfTueNkGVpOv/mtWL9L4bgRA==',
      files: '8c98bec232dcc60aadddc910e1e2d966fed3597c79921b70373b2dbe25fd430a' },
  ],
}
const files = ['standalone.js', 'plugins/markdown.js', 'plugins/babel.js', 'plugins/estree.js']
const unpack = promisify(gunzip)
const directory = () => join(app.getPath('userData'), 'language-support')
const preferences = () => join(directory(), 'services.json')
type Installed = Partial<Record<SupportGroup, Binding>>
const services = packageManifest<Installed & { $syntax?: string[] }>(preferences, saved =>
  saved.$syntax === undefined || Array.isArray(saved.$syntax) && saved.$syntax.every(id => typeof id === 'string'))
let installed: Installed = {}
let busy = false
let generation = 0

function checkGroup(group: string): asserts group is SupportGroup {
  if (typeof group !== 'string' || !Object.hasOwn(supportCatalog, group)) throw Error('未知语言支持包。')
}
function supported(tool: Tool) {
  return !['taplo', 'ruff', 'rust-analyzer'].includes(tool) || (process.platform === 'win32' && process.arch === 'x64')
}
function location(binding: Binding) {
  return binding.source === 'local' ? binding.folder : join(directory(), binding.folder)
}
const managedName = /^(yaml-language-server|xml-tools|vscode-json|tailwindcss|vue-language-tools|web-markup|rust-analyzer|taplo|prettier|typescript-language-server|pyright|ruff)-[a-f0-9-]{36}$/
function managedOnly(tool: Tool | 'typescript') {
  return workerTool(tool) || tool === 'tailwindcss'
}
function workerTool(tool: Tool | 'typescript') {
  return tool === 'web-markup' || tool === 'vue-language-tools' || tool === 'xml-tools' || tool === 'vscode-json' || tool === 'yaml-language-server'
}
function validBinding(binding: Binding, tool: Tool) {
  if (managedOnly(tool) && binding?.source === 'local') return false
  return binding && typeof binding.folder === 'string' && typeof binding.enabled === 'boolean' &&
    ((tool === 'rust-analyzer' && binding.source === 'local' && typeof binding.version === 'string') ||
      releases[tool].some(release => release.version === binding.version)) &&
    (binding.source === 'local' ? isAbsolute(binding.folder) :
      (binding.source === 'online' || binding.source === 'offline') &&
      binding.folder.startsWith(tool + '-') && managedName.test(binding.folder))
}
async function digest(tool: Tool | 'typescript', folder: string) {
  if (managedOnly(tool)) return markupDigest(folder)
  const hash = createHash('sha256')
  if (tool === 'rust-analyzer') {
    const file = join(folder, 'rust-analyzer.exe')
    const info = await lstat(file)
    if (!info.isFile() || info.size > 96 * 1024 * 1024) throw Error('无效的 rust-analyzer。')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')
  }
  for (const file of tool === 'taplo' ? ['taplo.exe'] : tool === 'prettier' ? files : programs[tool]) {
    const path = join(folder, file)
    const info = await lstat(path)
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw Error('无效的工具文件。')
    hash.update(await readFile(path))
    if (tool !== 'taplo') hash.update('\0')
  }
  return hash.digest('hex')
}
async function identify(tool: Tool, folder: string) {
  const hash = await digest(tool, folder)
  return releases[tool].find(item => item.files === hash)
}
async function localSdk() {
  const entry = await typescriptPath()
  if (!entry) return
  const hash = await digest('typescript', dirname(dirname(entry))).catch(() => '')
  if (hash === sdk.files || hash === 'c2d07124a055ea31252c38fba75ec592fe92411880164dfff1f4a3a64d7e952b') return entry
}
async function verify(tool: Tool, binding: Binding) {
  if (!supported(tool)) throw Error('当前平台暂无匹配的版本。')
  if (tool === 'rust-analyzer' && binding.source === 'local') {
    if (!await localAnalyzer()) throw Error('找不到本机 rust-analyzer，请重新选择或安装。')
    return
  }
  const found = await identify(tool, location(binding)).catch(() => undefined)
  if (found?.version !== binding.version) throw Error('工具文件缺失或校验失败，请重新安装。')
  if (tool === 'typescript-language-server') {
    if (binding.source === 'local') {
      if (!await localSdk()) throw Error('本机 TypeScript 不可用，请重新安装语言服务。')
    } else if (await digest('typescript', join(location(binding), 'sdk')).catch(() => '') !== sdk.files)
      throw Error('TypeScript 校验失败，请重新安装语言服务。')
  }
}

export function supportState() {
  return installed
}

export async function loadSupport() {
  try {
    const saved = await services.load()
    const entries = await readdir(directory(), { withFileTypes: true })
    const folders = new Set(entries.filter(entry => entry.isDirectory()).map(entry => entry.name))
    await restoreGrammars(saved?.$syntax)
    const invalid: string[] = []
    for (const group of Object.keys(supportCatalog) as SupportGroup[]) {
      const binding = saved?.[group] as Binding
      if (!binding) continue
      const { tool } = supportCatalog[group]
      if (!validBinding(binding, tool) || (binding.source !== 'local' && !folders.has(binding.folder))) {
        invalid.push(group)
        continue
      }
      const { source, folder, version, enabled } = binding
      installed[group] = { source, folder, version, enabled, generation: ++generation }
    }
    if (invalid.length) return '已跳过无效的语言工具记录，请在设置中重新关联 ' + invalid.join('、') + '。'
    // The committed manifest is authoritative on either side of an interrupted rename.
    for (const entry of entries) {
      const match = entry.isFile() && /^pending-([a-f0-9-]{36})\.json$/.exec(entry.name)
      if (!match) continue
      try {
        const record = JSON.parse((await readPackage(join(directory(), entry.name), 4096)).toString('utf8'))
        if (!Array.isArray(record?.folders) || !record.folders.every((folder: unknown) =>
          typeof folder === 'string' && managedName.test(folder)) ||
          (record.grammar !== undefined && !bundleFor(record.grammar))) throw Error('无效的待清理记录。')
        await finishChange(match[1], record, true)
      } catch (error) {
        console.warn('暂时无法清理上次语言包操作的文件', error)
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      installed = {}
      activateGrammars([])
      console.error('读取语言支持包记录失败', error)
      return '语言支持包记录无法读取。已暂停使用可选工具，请检查语言工具设置。'
    }
  }
}

async function findLocal(tool: Tool) {
  if (managedOnly(tool)) return
  if (tool === 'rust-analyzer') {
    const local = await localAnalyzer()
    if (local) return { folder: dirname(local.path), version: local.version, source: 'local' as const, enabled: true, generation: 0 }
    return
  }
  const paths = new Set((process.env.PATH ?? '').split(delimiter)
    .map(path => path.replace(/^"|"$/g, '')).filter(isAbsolute))
  if (tool === 'typescript-language-server' && !await localSdk()) return
  if (tool === 'taplo') paths.add(join(homedir(), '.cargo', 'bin'))
  else if (process.env.APPDATA) paths.add(join(process.env.APPDATA, 'npm'))
  for (const path of paths) {
    const folder = tool === 'taplo' || tool === 'ruff' ? path : join(path, process.platform === 'win32' ? '.' : '../lib', 'node_modules', tool)
    const match = await identify(tool, folder).catch(() => undefined)
    if (match) return { folder, version: match.version, source: 'local' as const, enabled: true, generation: 0 }
  }
}

async function reusable(group: SupportGroup) {
  const { tool, version } = supportCatalog[group]
  const current = installed[group]
  for (const id of Object.keys(installed) as SupportGroup[]) {
    const candidate = installed[id]
    if (id === group || !candidate || supportCatalog[id].tool !== tool ||
        candidate.version !== version) continue
    if (await verify(tool, candidate).then(() => true, () => false)) return candidate
  }
  const local = await findLocal(tool)
  if (local && (!current || local.version === version)) return local
}

export async function inspectSupport(group: string) {
  checkGroup(group)
  const { tool } = supportCatalog[group]
  const available = supported(tool)
  const current = installed[group]
  if (tool === 'rust-analyzer' && current && (current.source === 'local' || selectedRustTool(tool))) {
    const local = await localAnalyzer()
    if (local) return { available, localVersion: local.version, path: local.path, reuse: null }
  }
  const error = current && await verify(tool, current).then(() => undefined, reason => String(reason.message))
  const item = available && (!current || error || current.version !== supportCatalog[group].version) && await reusable(group)
  return {
    available, error, versions: releases[tool].map(r => r.version),
    reuse: item ? { source: item.source, version: item.version } : null,
    path: current && location(current),
  }
}

// npm archives are verified before parsing. Only catalogued members can become files on disk.
function prettierMembers(tar: Buffer) {
  const members = new Map<string, Buffer>()
  const wanted = [...files, 'LICENSE']
  for (const [name, bytes] of npmMembers(tar)) {
    if (wanted.includes(name)) members.set(name, bytes)
  }
  if (members.size !== wanted.length) throw Error('格式化工具包不完整。')
  return members
}

async function stage(win: BrowserWindow, group: SupportGroup, offline: boolean, operation: string, sourceDirectory?: string) {
  const { tool, name, version } = supportCatalog[group]
  if (!supported(tool)) throw Error('当前平台暂无匹配的版本。')
  if (workerTool(tool) || tool === 'typescript-language-server' || tool === 'pyright' || tool === 'ruff') {
    if (!offline) {
      const reused = await reusable(group)
      if (reused) return { ...reused }
    }
    const binding: Binding = { source: offline ? 'offline' : 'online', folder: tool + '-' + operation, version, enabled: true, generation: 0 }
    const target = location(binding)
    await mkdir(target)
    const ready = workerTool(tool)
      ? await installMarkup(win, target, offline, tool, sourceDirectory) :
      await installService(win, tool, target, offline, sourceDirectory)
    if (!ready) return
    await verify(tool, binding)
    if (tool === 'web-markup' && offline) {
      const shared = await reusable(group)
      if (shared) return { ...shared }
    }
    return binding
  }
  const analyzer = tool === 'rust-analyzer'
  const maxArchive = (analyzer ? 24 : 8) * 1024 * 1024
  let bytes: Buffer
  if (offline) {
    const result = sourceDirectory ? { canceled: false, filePaths: [
      join(sourceDirectory, analyzer ? 'rust-analyzer-x86_64-pc-windows-msvc.zip' : 'taplo-0.10.0-windows-x86_64.gz'),
    ] } : await dialog.showOpenDialog(win, {
      title: '选择 ' + name + ' 官方压缩包', properties: ['openFile'],
      filters: [{ name, extensions: [analyzer ? 'zip' : tool === 'taplo' ? 'gz' : 'tgz'] }],
    })
    if (result.canceled || !result.filePaths[0]) return
    bytes = await readPackage(result.filePaths[0], maxArchive).catch(() => { throw Error('无法读取 ' + name + ' 离线包。') })
  } else {
    const reused = await reusable(group)
    if (reused) return { ...reused }
    const release = releases[tool].find(item => item.version === version)
    if (!release) throw Error('未登记所需版本。')
    try { bytes = await downloadBytes(release.url, maxArchive, analyzer || tool === 'taplo' ? 'follow' : 'error') }
    catch { throw Error('无法下载 ' + name + '，请检查网络或选择离线安装。') }
  }
  const digest = analyzer || tool === 'taplo' ? createHash('sha256').update(bytes).digest('hex') :
    createHash('sha512').update(bytes).digest('base64')
  const release = releases[tool].find(item => item.archive === digest)
  if (!release || (!offline && release.version !== version))
    throw Error(name + ' 校验失败，请选择支持版本的官方原包。')
  for (const id of Object.keys(installed) as SupportGroup[]) {
    const candidate = installed[id]
    if (candidate && candidate.source !== 'local' && supportCatalog[id].tool === tool &&
        candidate.version === release.version && await verify(tool, candidate).then(() => true, () => false))
      return { ...candidate }
  }
  const folder = tool + '-' + operation
  const target = join(directory(), folder)
  const binding: Binding = { source: offline ? 'offline' : 'online', folder, version: release.version, enabled: true, generation: 0 }
  await mkdir(target)
  if (analyzer) await extractAnalyzer(target, bytes)
  else {
    const payload = await unpack(bytes, { maxOutputLength: 24 * 1024 * 1024 })
    if (tool === 'taplo') {
      await writeFile(join(target, 'taplo.exe'), payload)
      await writeFile(join(target, 'LICENSE'), taploLicense)
    } else if (tool === 'tailwindcss') {
      const folder = join(target, 'node_modules', tool)
      await mkdir(join(folder, 'dist'), { recursive: true })
      for (const [file, data] of npmMembers(payload)) {
        if (/^(?:dist\/[\w-]+\.js|[\w-]+\.css|package\.json|LICENSE)$/.test(file))
          await writeFile(join(folder, file), data, { flag: 'wx' })
      }
    } else {
      await mkdir(join(target, 'plugins'))
      for (const [file, data] of prettierMembers(payload)) await writeFile(join(target, file), data)
    }
  }
  await verify(tool, binding)
  if (tool === 'taplo') {
    const { stdout } = await promisify(execFile)(join(target, 'taplo.exe'), ['lsp', '--help'],
      { cwd: target, windowsHide: true, timeout: 6000, maxBuffer: 65536 })
    if (!stdout.includes('stdio')) throw Error('此 Taplo 构建不支持语言服务。')
  } else if (analyzer) {
    const { stdout } = await promisify(execFile)(join(target, 'rust-analyzer.exe'), ['--version'],
      { cwd: target, windowsHide: true, timeout: 6000, maxBuffer: 65536 })
    if (!stdout.startsWith('rust-analyzer ' + binding.version + ' ')) throw Error('无法确认 rust-analyzer 版本。')
  } else if (tool !== 'tailwindcss') await runFormatter(target, group, group === 'json' ? '{}' : '# Test', 2, false)
  return binding
}

type PendingChange = { folders: string[]; grammar?: string }
const pendingFile = (operation: string) => join(directory(), 'pending-' + operation + '.json')

async function finishChange(operation: string, record: PendingChange, interrupted = false) {
  const saved = services.copy()
  if (interrupted) {
    const temporary = preferences() + '.' + operation
    await rm(temporary, { force: true })
    await rm(temporary + '.tmp', { force: true })
  }
  if (record.grammar) await releaseGrammars(record.grammar, saved.$syntax ?? [], interrupted ? operation : undefined)
  for (const folder of record.folders) {
    if (!managedName.test(folder) || Object.values(saved).some(item => !Array.isArray(item) && item?.folder === folder)) continue
    await rm(join(directory(), folder), { force: true, recursive: true, maxRetries: 2, retryDelay: 100 })
  }
  await rm(pendingFile(operation), { force: true })
}

function stopChanged(group: SupportGroup, previous?: Binding) {
  if (group === 'yaml') dataChannels.yaml.stop()
  if (group === 'xml') dataChannels.xml.stop()
  if (group === 'jsonService') dataChannels.json.stop()
  if (group === 'tailwind') {
    tailwindChannel.stop()
    for (const language of ['html', 'css', 'vue']) invalidateSupport(language)
  }
  if (group === 'vueTypes') {
    invalidateSupport('vue')
    stopVue()
  } else if (group === 'vue' && previous && installed.vueTypes?.enabled) stopVue()
  if (supportCatalog[group].tool === 'web-markup' && previous &&
      ![installed.html, installed.css, installed.vue].some(item => item?.enabled && item.folder === previous.folder))
    stopMarkup()
}

export async function changeSupport(win: BrowserWindow, group: string, action: string, changed: () => Promise<void>, whole = false) {
  if (!whole) checkGroup(group)
  if (busy) throw Error('请等待上一次工具操作完成。')
  const bundle = whole ? bundleFor(group) : undefined
  if (whole && (!bundle || !['install', 'offline', 'uninstall'].includes(action))) throw Error('无效的语言包操作。')
  const groups = bundle?.tools ?? [group as SupportGroup]
  const grammarIds = new Set(languageState().grammars)
  const before = installed
  const next = { ...before }
  const operation = randomUUID()
  const saved = services.copy()
  let pending: PendingChange | undefined
  busy = true
  try {
    await mkdir(directory(), { recursive: true })
    let sourceDirectory: string | undefined
    if (bundle && action === 'uninstall') grammarIds.delete(group)
    if (bundle && action === 'offline') {
      const choice = await dialog.showOpenDialog(win, { title: '选择完整语言包目录', properties: ['openDirectory'] })
      sourceDirectory = choice.filePaths[0]
      if (choice.canceled || !sourceDirectory) return false
    }
    // Only remember directories owned by this operation. Never sweep unknown folders on startup.
    const folders = new Set<string>()
    for (const key of groups) {
      const previous = before[key]
      if (previous && previous.source !== 'local') folders.add(previous.folder)
      if (action === 'install' || action === 'offline') folders.add(supportCatalog[key].tool + '-' + operation)
    }
    const record: PendingChange = { folders: [...folders], grammar: bundle ? group : undefined }
    await writeFile(pendingFile(operation), JSON.stringify(record), { flag: 'wx' })
    pending = record
    if (bundle && action !== 'uninstall') {
      await prepareGrammar(group, operation, sourceDirectory)
      grammarIds.add(group)
    }
    for (const key of groups) {
      const previous = before[key]
      if (action === 'install' || action === 'offline') {
        if (bundle && previous && await verify(supportCatalog[key].tool, previous).then(() => true, () => false)) continue
        const candidate = await stage(win, key, action === 'offline', operation, sourceDirectory)
        if (!candidate) return false
        next[key] = { ...candidate, enabled: previous?.enabled ?? (saved[key]?.enabled !== false), generation: ++generation }
      } else if (action === 'uninstall' && (previous || bundle)) delete next[key]
      else if ((action === 'enable' || action === 'disable') && previous) {
        if (action === 'enable') await verify(supportCatalog[key].tool, previous)
        next[key] = { ...previous, enabled: action === 'enable', generation: ++generation }
      } else throw Error('无效的工具操作。')
    }
    for (const key of groups) {
      if (!next[key]) delete saved[key]
      else if (next[key] !== before[key]) saved[key] = { ...saved[key], ...next[key] }
    }
    if (bundle) {
      const retained = new Set(saved.$syntax)
      if (action === 'uninstall') retained.delete(group)
      else retained.add(group)
      if (retained.size) saved.$syntax = [...retained]
      else delete saved.$syntax
    }
    try {
      await services.save(saved, operation)
    } catch (error) {
      console.error('保存语言工具安装记录失败', error)
      const reason = error instanceof Error && !('code' in error) ? error.message : '无法保存安装记录。'
      throw Error(reason + '原有工具和设置已保留。', { cause: error })
    }
    installed = next
    activateGrammars([...grammarIds])
    for (const key of groups) {
      if (before[key] !== installed[key]) stopChanged(key, before[key])
    }
    await changed()
    return true
  } finally {
    try {
      if (pending) {
        // A different writer may now own a previously unused syntax dependency.
        if (installed !== next) await services.check()
        await finishChange(operation, pending)
      }
    } catch (error) {
      // Locked files can outlive an uninstall. Preserve its outcome and retry on next launch.
      console.warn('语言包文件将在下次启动时重试清理', error)
    } finally { busy = false }
  }
}

type ServerInfo = { executable: string; options?: object }
const verified = new WeakMap<Binding, { stamp: string; server: ServerInfo }>()

export function invalidateSupport(group: string) {
  if (!Object.hasOwn(supportCatalog, group)) return
  const key = group as SupportGroup
  const item = installed[key]
  if (item) installed[key] = { ...item, generation: ++generation }
}

export async function tailwindCompletion(root: string, path: string, prefix: string, stylesheet?: string) {
  const item = installed.tailwind
  if (!item?.enabled) return null
  const result = await tailwindChannel.run({ folder: location(item), verify: () => verify('tailwindcss', item) },
    { root, path, prefix, stylesheet })
  return installed.tailwind === item ? result : null
}

export function markupBinding(language: 'html' | 'css' | 'vue' | 'xml' | 'json' | 'yaml') {
  const group = servicePackage(language) as SupportGroup
  const item = installed[group]
  if (!item?.enabled) throw Error('请在语言工具中启用 ' + supportCatalog[group].name + '。')
  const tools = group === 'vue' && installed.vueTypes
  return { folder: location(item), generation: item.generation, verify: () => verify(supportCatalog[group].tool, item),
    tailwind: !!installed.tailwind?.enabled,
    vue: tools && tools.enabled ? { folder: location(tools), verify: () => verify('vue-language-tools', tools) } : undefined }
}

export async function supportServer(group: string) {
  checkGroup(group)
  const { tool, name } = supportCatalog[group]
  if (managedOnly(tool) || tool === 'ruff' || tool === 'prettier') throw Error('此工具不提供语言服务。')
  const item = installed[group]
  if (!item?.enabled) throw Error('请在语言工具中启用 ' + name + '。')
  const folder = location(item)
  if (tool === 'rust-analyzer' && (item.source === 'local' || selectedRustTool(tool))) {
    let cached = verified.get(item)
    if (!cached) {
      // Re-resolve from the tool settings, never launch a path supplied by the install record.
      const local = await localAnalyzer()
      if (!local) throw Error('找不到本机 rust-analyzer，请在语言工具中重新选择或安装。')
      cached = { stamp: '', server: { executable: local.path } }
      verified.set(item, cached)
    }
    if (item !== installed[group]) throw Error('语言服务已切换。')
    return { ...cached.server, generation: item.generation }
  }
  const paths = tool === 'rust-analyzer' ? ['rust-analyzer.exe'] : tool === 'taplo' ? ['taplo.exe'] : [...programs[tool]]
  const local = tool === 'typescript-language-server'
    ? manualSdk() ?? (item.source === 'local' ? await typescriptPath() : undefined) : undefined
  const files = paths.map(path => join(folder, path))
  if (tool === 'typescript-language-server') {
    const root = local ? dirname(dirname(local)) : join(folder, 'sdk')
    files.push(...programs.typescript.map(path => join(root, path)))
  }
  const stamp = (await Promise.all(files.map(async (path, index) => {
    const info = await lstat(path).catch(() => {
      if (index >= paths.length && local)
        throw Error('本机 TypeScript 文件不完整，请重新选择 tsserver.js 或切换至自动检测。')
      throw Error('找不到 ' + name + '，请在语言工具中重新安装。')
    })
    return [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')
  }))).join('/')
  let cached = verified.get(item)
  if (cached?.stamp !== stamp) {
    await verify(tool, item)
    if (local && !await localSdk()) throw Error('所选 TypeScript 未通过校验，请切换至自动检测或选择官方 5.8.3、5.9.3。')
    const server = tool === 'rust-analyzer' || tool === 'taplo' ? { executable: files[0] } : await nodeOptions(tool, folder, local)
    cached = { stamp, server }
    verified.set(item, cached)
  }
  if (item !== installed[group]) throw Error('语言服务已切换。')
  return { ...cached.server, generation: item.generation }
}

async function runFormatter(folder: string, group: string, text: string, width: number, tabs: boolean) {
  const worker = new Worker(join(__dirname, 'prettierWorker.cjs'), {
    workerData: { folder, group, text, width, tabs }, execArgv: [],
  })
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('格式化超时。')), 15000)
      worker.once('message', result => result.error ? reject(Error(result.error)) : resolve(result.text))
      worker.once('error', reject)
      worker.once('exit', () => {
        clearTimeout(timer)
        reject(Error('格式化工具已退出。'))
      })
    })
  } finally { await worker.terminate() }
}

export async function formatWithTool(group: string, text: string, indentation: { width: number; tabs: boolean } | null) {
  if (group !== 'json' && group !== 'markdown' && group !== 'python') throw Error('不支持此文件类型。')
  const key = group === 'python' ? 'pythonFormat' : group
  const binding = installed[key]
  if (!binding?.enabled) throw Error('请在语言工具中启用 ' + supportCatalog[key].name + '。')
  const { width, tabs } = indentation ?? { width: 2, tabs: false }
  if (!Number.isInteger(width) || width < 1 || width > 8 || typeof tabs !== 'boolean' ||
      typeof text !== 'string' || Buffer.byteLength(text) > 32 * 1024 * 1024) throw Error('无效的文档或缩进设置。')
  await verify(supportCatalog[key].tool, binding)
  const result = group === 'python' ? await formatPython(location(binding), text, indentation)
    : await runFormatter(location(binding), group, text, width, tabs)
  if (binding !== installed[key]) throw Error('格式化工具已切换。')
  return result === text ? [] : [{ from: 0, to: text.length, insert: result }]
}

const taploLicense = "MIT License\n\nCopyright (c) 2020 Ferenc Tamás\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n"
