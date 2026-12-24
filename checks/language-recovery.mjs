import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { sourceDirectory } from './bundle-fixtures.mjs'

const require = createRequire(import.meta.url)
const release = process.argv[2] === '--release'
const catalog = release || process.argv[2] === '--catalog'
const phase = catalog ? undefined : process.argv[2]
const profile = phase ? process.argv[3] : await mkdtemp(join(tmpdir(), 'chert-recovery-'))
assert.ok(profile && resolve(profile) === join(tmpdir(), basename(profile)) && basename(profile).startsWith('chert-recovery-'))
const support = join(profile, 'language-support')
const packs = join(profile, 'language-packs')
const manifest = join(support, 'services.json')
const syntaxManifest = join(packs, 'installed.json')
const entries = async () => (await readdir(support)).sort()
const settings = async () => JSON.parse(await readFile(manifest, 'utf8'))
const prettier = version => join(sourceDirectory, 'prettier-' + version + '.tgz')
const fs = require('node:fs/promises')
let choice = null
let calls = 0
let download = async () => { throw Error('test offline') }

// Only this test process sees a fake transport. No request can reach the real network.
const electron = require.resolve('electron')
require.cache[electron] = {
  id: electron, filename: electron, loaded: true, exports: {
    app: Object.assign(new EventEmitter(), { getPath(name) { assert.equal(name, 'userData'); return profile } }),
    dialog: { showOpenDialog: async () => ({ canceled: !choice, filePaths: choice ? [choice] : [] }) },
    protocol: { handle() {} },
    net: { fetch: url => { calls++; return download(url) } },
  },
}
const { loadPackages, changePackage, languageState, localDirectory } = require('../dist-shell/languagePacks.cjs')
const { changeSupport, formatWithTool, inspectSupport, loadSupport, supportState } = require('../dist-shell/languageSupport.cjs')
const { chooseTool, loadLanguageTools } = require('../dist-shell/languageTools.cjs')
async function start() {
  assert.equal(await loadPackages(), undefined)
  assert.equal(await loadSupport(), undefined)
  assert.equal(calls, 0)
}
const change = (id, action, whole = false) => changeSupport(null, id, action, async () => {}, whole)
async function checkOriginal() {
  const record = await settings()
  assert.equal(record.json.version, '3.7.4')
  assert.equal(record.markdown.enabled, false)
  assert.equal(record.markdown.folder, record.json.folder)
  assert.equal(supportState().json.folder, record.json.folder)
  const edits = await formatWithTool('json', '{"n":1}', null)
  assert.equal(edits[0].insert, '{ "n": 1 }\n')
}
async function runPhase(name) {
  await promisify(execFile)(process.execPath, [process.argv[1], name, profile], { windowsHide: true, timeout: 60000 })
}

async function checkTypeScript() {
  const { supportServer, invalidateSupport } = require('../dist-shell/languageSupport.cjs')
  const sdk = async () => (await supportServer('web')).options.initializationOptions.tsserver.path
  await loadLanguageTools()
  const managed = await sdk()
  assert.equal(managed, join(support, supportState().web.folder, 'sdk/lib/tsserver.js'))
  choice = resolve('node_modules/typescript/lib/tsserver.js')
  await chooseTool(null, 'web', 'typescript', false)
  invalidateSupport('web')
  assert.equal(await sdk(), choice)
  const incomplete = join(profile, 'incomplete')
  await fs.mkdir(join(incomplete, 'lib'), { recursive: true })
  await writeFile(join(incomplete, 'package.json'), JSON.stringify({ name: 'typescript', version: '5.9.3' }))
  choice = join(incomplete, 'lib/tsserver.js')
  await writeFile(choice, '')
  await chooseTool(null, 'web', 'typescript', false)
  invalidateSupport('web')
  await assert.rejects(sdk(), /本机 TypeScript 文件不完整/)
  await chooseTool(null, 'web', 'typescript', true)
  invalidateSupport('web')
  assert.equal(await sdk(), managed)
}

async function checkRelease(saved, localSource, tailwind) {
  const { languageRelease } = await import('../scripts/language-release.mjs')
  const { npmMembers } = require('../dist-shell/languagePacks.cjs')
  const { localReleases } = require('../dist-shell/localAssets.cjs')
  const { manifest: published, notices } = languageRelease()
  assert.deepEqual(JSON.parse(await readFile('dist/language-packages.json', 'utf8')), published)
  assert.equal(await readFile('dist/language-core-licenses.txt', 'utf8'), notices.replaceAll('\r\n', '\n'))
  const supplement = await readFile('dist/language-licenses.txt', 'utf8')
  assert.equal(supplement, await readFile('public/language-licenses.txt', 'utf8'))
  const optional = new Set(Object.values(published.bundles).flatMap(bundle => bundle.resources))
  const compat = new Set(Object.values(published.tools).flatMap(tool => tool.compatible))
  let count = 0
  for (const [key, entry] of Object.entries(published.archives)) {
    const name = key.slice(0, key.lastIndexOf('@'))
    const legacy = published.legacy.includes(key)
    const local = Object.hasOwn(localReleases, name)
    let path = join(local ? localSource : sourceDirectory, entry.file)
    if (name === 'tailwindcss') path = tailwind
    else if (legacy) path = join('artifacts/r12-sources', 'codemirror-' + entry.file)
    else if (compat.has(key) && name === 'rust-analyzer') path = 'artifacts/r125a/sources/previous.zip'
    else if (compat.has(key) && name === 'taplo') path = join('artifacts/r12-support/sources', entry.file)
    if (process.env.CHERT_RELEASE_PACKS) path = join(process.env.CHERT_RELEASE_PACKS, key, entry.file)
    const bytes = await readFile(path)
    const hash = entry.integrity.startsWith('sha256:') ? 'sha256:' + createHash('sha256').update(bytes).digest('hex')
      : 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    assert.equal(hash, entry.integrity, key)
    if (!entry.file.endsWith('.tgz')) continue
    const members = new Map(npmMembers(gunzipSync(bytes, { maxOutputLength: 96 * 1024 * 1024 })))
    const metadata = JSON.parse(members.get('package.json'))
    assert.equal(metadata.name + '@' + metadata.version, key)
    assert.equal(metadata.license, entry.license, key)
    if (name.startsWith('@lumis-sh/wasm-')) {
      const { parser } = JSON.parse(members.get('lumis.json'))
      assert.ok(supplement.includes('/' + parser.revision + '/LICENSE'), key)
      const wasm = members.get('tree-sitter-' + name.slice('@lumis-sh/wasm-'.length) + '.wasm')
      assert.equal(createHash('sha256').update(wasm).digest('hex'), parser.sha256, key)
    }
    const documents = [...members.keys()].filter(file => /^(?:licen[cs]e|copying|notice|third[-_]?party)[^/]*$/i.test(file))
    if (!documents.length) assert.ok(supplement.includes(name + ' ' + metadata.version + '\n'), key)
    if (legacy || compat.has(key)) continue
    if (optional.has(key) && !local) {
      assert.deepEqual(await readFile(join(packs, entry.file)), bytes, key)
      continue
    }
    const targets = new Map()
    if (local) targets.set(join(localDirectory(), name), null)
    for (const [id, tool] of Object.entries(published.tools)) {
      if (!tool.resources.includes(key)) continue
      const folder = join(support, saved[id].folder)
      if (name === 'typescript' && id === 'web') targets.set(join(folder, 'sdk'), null)
      else if (tool.tool === name && !['yaml-language-server', 'tailwindcss'].includes(name)) targets.set(folder, null)
      else targets.set(join(folder, 'node_modules', name), join(folder, 'notices', name))
    }
    assert.ok(targets.size, key)
    for (const [root, extra] of targets) {
      for (const file of documents) {
        const content = await readFile(join(root, file)).catch(error => {
          if (error.code !== 'ENOENT' || !extra) throw error
          return readFile(join(extra, file))
        })
        assert.deepEqual(content, members.get(file), key + ' ' + file)
        count++
      }
    }
  }
  for (const [id, file] of [['rust', 'LICENSE-MIT'], ['toml', 'LICENSE'], ['pythonFormat', 'LICENSE']])
    assert.match(await readFile(join(support, saved[id].folder, file), 'utf8'), /Permission is hereby granted/i)
  assert.ok(supplement.includes('https://www.w3.org/2001/xml.xsd'))
  console.log('随版清单、来源摘要、许可与安装声明通过', { archives: Object.keys(published.archives).length, documents: count })
}

async function checkCatalog() {
  const { languageBundles, supportCatalog, isLocalLanguage } = require('../dist-shell/languages.js')
  const { localDependencies, verifyLocal } = require('../dist-shell/localAssets.cjs')
  const bundles = Object.keys(languageBundles)
  const localSource = resolve(process.env.CHERT_LOCAL_PACKS ?? 'artifacts/r125d/offline')
  for (const id of bundles) {
    choice = isLocalLanguage(id) ? localSource : sourceDirectory
    assert.equal(await change(id, 'offline', true), true, id)
  }
  const tools = Object.keys(supportCatalog)
  const bundled = new Set(Object.values(languageBundles).flatMap(bundle => bundle.tools))
  assert.deepEqual(Object.keys(supportState()).sort(), [...bundled].sort())
  const additional = tools.filter(id => !bundled.has(id))
  const files = {
    tailwind: resolve(process.env.CHERT_TAILWIND_PACK ?? 'artifacts/r125tailwind/sources/tailwindcss-' + supportCatalog.tailwind.version + '.tgz'),
    json: prettier(supportCatalog.json.version),
    markdown: prettier(supportCatalog.markdown.version),
  }
  for (const id of additional) {
    choice = files[id] ?? sourceDirectory
    assert.equal(await change(id, 'offline'), true, id)
  }
  const saved = await settings()
  assert.deepEqual(saved.$syntax.toSorted(), bundles.toSorted())
  assert.deepEqual(Object.keys(supportState()).sort(), tools.toSorted())
  for (const id of tools) {
    assert.equal(saved[id].version, supportCatalog[id].version, id)
    const state = await inspectSupport(id)
    assert.equal(state.error, undefined, id + ' ' + state.error)
    assert.equal(state.available, true, id)
  }
  if (release) await checkRelease(saved, localSource, files.tailwind)
  await checkTypeScript()
  const dependencies = localDependencies(bundles)
  for (const dependency of dependencies) await verifyLocal(localDirectory(), dependency)
  assert.equal(saved.html.folder, saved.vue.folder)
  assert.equal(saved.html.folder, saved.css.folder)
  assert.equal(saved.json.folder, saved.markdown.folder)
  const folders = new Set(tools.map(id => saved[id].folder))
  assert.equal(folders.size, new Set(tools.map(id => supportCatalog[id].tool)).size)
  for (const id of bundles.toReversed()) await change(id, 'uninstall', true)
  for (const id of additional) await change(id, 'uninstall')
  assert.equal(calls, 0)
  assert.deepEqual(await settings(), {})
  assert.deepEqual(await entries(), ['services.json'])
  assert.deepEqual(await readdir(packs), [])
  console.log('离线安装、版本与卸载通过', { bundles: bundles.length, tools: tools.length, folders: folders.size, dependencies: dependencies.size })
}

async function checkSharedUpgrade(shared) {
  const upgraded = await settings()
  assert.equal(upgraded.json.folder, upgraded.markdown.folder)
  assert.equal(upgraded.markdown.enabled, false)
  assert.ok(!(await entries()).includes(shared))
  const external = { ...upgraded, future: { ...upgraded.json, version: '7.0.0' },
    markdown: { ...upgraded.markdown, version: '7.0.0' }, $syntax: ['python', 'future'] }
  const rename = fs.rename
  let attempts = 0
  fs.rename = async (from, to) => {
    if (to !== manifest) return rename(from, to)
    attempts++
    if (attempts > 1) return rename(from, to)
    await writeFile(manifest, JSON.stringify(external))
    throw Object.assign(Error('another writer'), { code: 'EBUSY' })
  }
  try {
    await assert.rejects(change('json', 'disable'), process.platform === 'win32' ? /记录已更改/ : /原有工具和设置已保留/)
    assert.equal(attempts, 1)
  } finally { fs.rename = rename }
  await assert.rejects(change('json', 'disable'), /记录已更改/)
  assert.deepEqual(await settings(), external)
  assert.equal(supportState().json.enabled, true)
}

if (phase === 'versions') {
  await start()
  choice = prettier('3.7.4')
  await change('json', 'offline')
  await change('markdown', 'offline')
  const shared = (await settings()).json.folder
  choice = prettier('3.10.3')
  await change('json', 'offline')
  const record = await settings()
  assert.notEqual(record.json.folder, shared)
  assert.equal(record.json.version, '3.10.3')
  assert.equal(record.markdown.version, '3.7.4')
  assert.equal((await formatWithTool('markdown', '#  Title', null))[0].insert, '# Title\n')
  assert.equal((await formatWithTool('json', '{"n":1}', null))[0].insert, '{ "n": 1 }\n')
  await change('markdown', 'disable')
  await change('markdown', 'offline')
  await checkSharedUpgrade(shared)
} else if (phase === 'future') {
  assert.equal(await loadPackages(), undefined)
  assert.match(await loadSupport(), /markdown/)
  const before = await settings()
  assert.deepEqual(Object.keys(supportState()), ['json'])
  assert.deepEqual(languageState().grammars, [])
  await change('json', 'uninstall')
  const { json, ...rest } = before
  assert.deepEqual(await settings(), rest)
  assert.ok((await entries()).includes(json.folder))
  await changePackage(null, 'cpp', 'disable')
  await changePackage(null, 'sql', 'retire')
  const syntax = JSON.parse(await readFile(syntaxManifest, 'utf8'))
  assert.deepEqual(syntax.packages, { futureMode: '6.5.4', ruby: '9.0.0' })
  assert.ok(syntax.disabled.includes('futureMode'))
  assert.deepEqual(languageState().packages, {})
  await readFile(join(packs, 'legacy-modes-6.5.4.tgz'))
  choice = prettier('3.10.3')
  await change('markdown', 'offline')
  const repaired = await settings()
  assert.equal(repaired.markdown.enabled, false)
  assert.equal(repaired.markdown.version, '3.10.3')
  assert.deepEqual(repaired.future, before.future)
  assert.deepEqual(repaired.$syntax, before.$syntax)
  assert.equal(calls, 0)
} else if (phase === 'incompatible') {
  assert.match(await loadSupport(), /markdown/)
  assert.equal(supportState().markdown, undefined)
  assert.equal((await formatWithTool('json', '{"n":1}', null))[0].insert, '{ "n": 1 }\n')
} else if (phase === 'unreadable') {
  assert.match(await loadSupport(), /无法读取/)
  assert.deepEqual(supportState(), {})
  choice = prettier('3.10.3')
  await assert.rejects(change('json', 'offline'), /记录无法读取/)
  assert.equal(await readFile(manifest, 'utf8'), '{')
  assert.equal(calls, 0)
} else if (phase === 'bad-syntax') {
  assert.match(await loadPackages(), /无法读取/)
  await assert.rejects(changePackage(null, 'cpp', 'enable'), /记录无法读取/)
  assert.equal(await readFile(syntaxManifest, 'utf8'), '{')
  const tools = join(profile, 'language-tools.json')
  await writeFile(tools, '{')
  await loadLanguageTools()
  await assert.rejects(chooseTool(null, 'web', 'typescript', true), /记录无法读取/)
  assert.equal(await readFile(tools, 'utf8'), '{')
} else if (phase) {
  await start()
  if (phase === 'prepare') {
    choice = sourceDirectory
    await change('html', 'offline', true)
    await change('html', 'disable')
  } else if (phase === 'before' || phase === 'after') {
    const rename = fs.rename
    fs.rename = async (from, to) => {
      if (to !== manifest) return rename(from, to)
      if (phase === 'after') await rename(from, to)
      // Exit without running finally, just as an interrupted install would.
      process.exit(0)
    }
    choice = sourceDirectory
    await change('css', 'offline', true)
    assert.fail('未触发模拟中断')
  } else if (phase === 'rollback') {
    await checkOriginal()
    assert.deepEqual(languageState().grammars, ['html'])
    const { html, json } = await settings()
    assert.equal(html.enabled, false)
    assert.deepEqual(await entries(), [json.folder, html.folder, 'services.json'].sort())
    await readFile(join(packs, 'codemirror-lang-css-6.3.1.tgz'))
  } else if (phase === 'committed') {
    await checkOriginal()
    assert.deepEqual(languageState().grammars, ['html', 'css'])
    const { css, html } = await settings()
    assert.equal(css.folder, html.folder)
    assert.equal(supportState().css.folder, css.folder)
    await change('css', 'enable')
    await change('css', 'uninstall', true)
    await change('html', 'enable')
    await change('html', 'uninstall', true)
    assert.deepEqual(await readdir(packs), [])
  } else if (phase === 'cleaned') {
    assert.deepEqual(await entries(), ['services.json'])
    assert.deepEqual(await settings(), {})
  } else assert.fail(phase)
} else {
  try {
    await start()
    if (catalog) await checkCatalog()
    choice = prettier('3.7.4')
    await change('json', 'offline')
    await change('markdown', 'offline')
    await change('markdown', 'disable')
    const initial = await settings()
    const files = await entries()
    await checkOriginal()
    await assert.rejects(change('yaml', 'install', true), /下载/)
    assert.equal(calls, 1)
    download = async url => {
      if (url.includes('/@lezer/yaml/')) return new Response(await readFile(join(sourceDirectory, 'lezer-yaml-1.1.0.tgz')))
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array([1, 2])) },
        pull(controller) { controller.error(Error('test interrupted')) },
      }))
    }
    await assert.rejects(change('yaml', 'install', true), /下载/)
    assert.equal(calls, 3)
    download = async () => new Response(null, { status: 503 })
    await assert.rejects(change('yaml', 'install', true), /下载/)
    download = async () => { throw new DOMException('test timeout', 'TimeoutError') }
    await assert.rejects(change('yaml', 'install', true), /下载/)
    download = async () => new Response(await readFile(prettier('3.7.4')))
    await assert.rejects(change('tailwind', 'install'), /校验失败/)
    assert.equal(calls, 6)
    assert.deepEqual(await readdir(packs), [])
    choice = null
    assert.equal(await change('json', 'offline'), false)
    choice = join(profile, 'bad.tgz')
    await writeFile(choice, 'incomplete')
    await assert.rejects(change('json', 'offline'), /校验/)
    assert.deepEqual(await entries(), files)
    assert.deepEqual(await settings(), initial)
    await checkOriginal()
    console.log('模拟断网、传输中断、HTTP 503、超时、错包、取消和坏包均保留旧版及停用设置')
    choice = prettier('3.10.3')
    const workers = require('node:worker_threads')
    const OriginalWorker = workers.Worker
    workers.Worker = class { constructor() { throw Error('test worker startup failed') } }
    try {
      await assert.rejects(change('json', 'offline'), /test worker startup failed/)
    } finally { workers.Worker = OriginalWorker }
    assert.deepEqual(await entries(), files)
    assert.deepEqual(await settings(), initial)
    await checkOriginal()
    console.log('新版格式化线程启动失败，旧版仍可格式化')
    const rename = fs.rename
    let attempts = 0
    fs.rename = async (from, to) => {
      if (to !== manifest) return rename(from, to)
      attempts++
      throw Object.assign(Error('test held manifest'), { code: 'EBUSY' })
    }
    try {
      await assert.rejects(change('json', 'offline'), /原有工具和设置已保留/)
      assert.equal(attempts, process.platform === 'win32' ? 5 : 1)
    } finally { fs.rename = rename }
    assert.deepEqual(await entries(), files)
    assert.deepEqual(await settings(), initial)
    await checkOriginal()
    console.log('写入被占用时保留原安装记录和格式化能力')
    await runPhase('prepare')
    const shared = (await settings()).html.folder
    await runPhase('before')
    assert.equal((await entries()).filter(name => name.startsWith('web-markup-')).length, 2)
    const interrupted = await entries()
    const record = await settings()
    try {
      await writeFile(manifest, '{')
      await runPhase('unreadable')
      assert.deepEqual(await entries(), interrupted)
      await writeFile(manifest, JSON.stringify({ ...record, markdown: { ...record.markdown, version: '999.0.0' } }))
      await runPhase('incompatible')
      assert.deepEqual(await entries(), interrupted)
    } finally { await writeFile(manifest, JSON.stringify(record)) }
    console.log('安装记录损坏时暂停清理，不兼容的版本不影响其他可用服务')
    await runPhase('rollback')
    assert.equal((await settings()).html.folder, shared)
    await runPhase('after')
    assert.ok((await settings()).css)
    await runPhase('committed')
    console.log('切换安装记录前后分别退出，重启后恢复正确版本并清理临时文件')
    await change('markdown', 'uninstall')
    const remove = fs.rm
    let locked = false
    fs.rm = async (path, options) => {
      if (path !== join(support, initial.json.folder)) return remove(path, options)
      locked = true
      throw Object.assign(Error('test held tool'), { code: 'EBUSY' })
    }
    try { await change('json', 'uninstall') } finally { fs.rm = remove }
    assert.ok(locked)
    assert.deepEqual(await settings(), {})
    assert.ok((await entries()).includes(initial.json.folder))
    await runPhase('cleaned')
    console.log('最后一个共享引用卸载后遇占用，重启补清理通过')
    await runPhase('versions')
    await writeFile(join(packs, 'legacy-modes-6.5.4.tgz'), 'shared')
    await writeFile(syntaxManifest, JSON.stringify({
      packages: { sql: '6.5.4', futureMode: '6.5.4', ruby: '9.0.0' }, disabled: ['futureMode'],
    }))
    await runPhase('future')
    await writeFile(syntaxManifest, '{')
    await runPhase('bad-syntax')
    console.log('新旧版本并存、升级复用、未来版本保留、外部改写与损坏记录保护通过')
  } finally {
    await rm(profile, { force: true, recursive: true, maxRetries: 4 })
  }
}
