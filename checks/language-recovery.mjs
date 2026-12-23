import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { sourceDirectory } from './bundle-fixtures.mjs'

const require = createRequire(import.meta.url)
const phase = process.argv[2]
const profile = phase ? process.argv[3] : await mkdtemp(join(tmpdir(), 'chert-recovery-'))
assert.ok(profile && resolve(profile) === join(tmpdir(), basename(profile)) && basename(profile).startsWith('chert-recovery-'))
const support = join(profile, 'language-support')
const packs = join(profile, 'language-packs')
const manifest = join(support, 'services.json')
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
const { loadPackages, languageState } = require('../dist-shell/languagePacks.cjs')
const { changeSupport, formatWithTool, loadSupport, supportState } = require('../dist-shell/languageSupport.cjs')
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

if (phase === 'incompatible') {
  assert.match(await loadSupport(), /markdown/)
  assert.equal(supportState().markdown, undefined)
  assert.equal((await formatWithTool('json', '{"n":1}', null))[0].insert, '{ "n": 1 }\n')
} else if (phase === 'unreadable') {
  assert.match(await loadSupport(), /无法读取/)
  assert.deepEqual(supportState(), {})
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
    assert.deepEqual(await readdir(packs), [])
    choice = null
    assert.equal(await change('json', 'offline'), false)
    choice = join(profile, 'bad.tgz')
    await writeFile(choice, 'incomplete')
    await assert.rejects(change('json', 'offline'), /校验/)
    assert.deepEqual(await entries(), files)
    assert.deepEqual(await settings(), initial)
    await checkOriginal()
    console.log('断网、传输中断、取消和坏包均保留旧版及停用设置')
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
  } finally {
    await rm(profile, { force: true, recursive: true, maxRetries: 4 })
  }
}
