import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

// The fixture exercises server-initiated requests, delayed diagnostics and crashes deterministically.
function fixture() {
  const state = { pid: process.pid, documents: {}, saves: [], closed: [] }
  function send(message) {
    const content = JSON.stringify({ jsonrpc: '2.0', ...message })
    process.stdout.write('Content-Length: ' + Buffer.byteLength(content) + '\r\n\r\n' + content)
  }
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }
  function handle({ id, method, params, result }) {
    if (id === 'settings') {
      state.settings = result
      return
    }
    if (method === 'initialize') {
      state.root = params.rootUri
      state.options = params.initializationOptions
      send({ id, result: { capabilities: {
        textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
        hoverProvider: true, completionProvider: { triggerCharacters: ['@'] },
      } } })
    } else if (method === 'initialized') {
      send({ id: 'settings', method: 'workspace/configuration', params: { items: [{ section: 'demo.limit' }, { section: 'missing' }] } })
    } else if (method === 'textDocument/didOpen') {
      const doc = params.textDocument
      state.documents[doc.uri] = doc
      send({ method: 'textDocument/publishDiagnostics', params: {
        uri: doc.uri, version: doc.version, diagnostics: [{ range, code: 73, message: 'initial' }],
      } })
    } else if (method === 'textDocument/didChange') {
      const { uri, version } = params.textDocument
      const doc = state.documents[uri]
      const change = params.contentChanges[0]
      state.range = change.range
      send({ method: 'textDocument/publishDiagnostics', params: {
        uri, version: doc.version, diagnostics: [{ range, message: 'outdated' }],
      } })
      doc.version = version
      const offset = position => doc.text.split('\n').slice(0, position.line)
        .reduce((length, line) => length + line.length + 1, position.character)
      doc.text = doc.text.slice(0, offset(change.range.start)) + change.text + doc.text.slice(offset(change.range.end))
      state.replacement = change.text
      send({ method: 'textDocument/publishDiagnostics', params: { uri, version, diagnostics: [] } })
    } else if (method === 'textDocument/didSave') {
      state.saves.push(params.text)
    } else if (method === 'textDocument/didClose') {
      state.closed.push(params.textDocument.uri)
      delete state.documents[params.textDocument.uri]
    } else if (method === 'textDocument/hover') {
      if (params.position.line === 90) process.exit(17)
      send({ id, result: { contents: JSON.stringify(state) } })
    } else if (method === 'textDocument/completion') {
      send({ id, result: [{ label: JSON.stringify(params.context) }] })
    } else if (method === 'shutdown') {
      send({ id, result: null })
    } else if (method === 'exit') process.exit(0)
    else if (id !== undefined) send({ id, error: { code: -32601, message: 'unexpected ' + method } })
  }
  let buffer = Buffer.alloc(0)
  process.stdin.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const start = buffer.indexOf('\r\n\r\n')
      if (start < 0) return
      const length = Number(buffer.subarray(0, start).toString().split(':')[1])
      if (buffer.length < start + 4 + length) return
      handle(JSON.parse(buffer.subarray(start + 4, start + 4 + length)))
      buffer = buffer.subarray(start + 4 + length)
    }
  })
}

if (process.argv[2] === '--fixture') {
  fixture()
  await once(process.stdin, 'end')
  process.exit(0)
}

const windows = process.platform === 'win32'
const suffix = windows ? '.exe' : ''
const root = await mkdtemp(join(tmpdir(), 'chert-lsp-'))
const core = spawn(resolve('target/debug/chert-core' + suffix), [], {
  windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
})
const exit = once(core, 'exit')
const pending = new Map()
const diagnostics = []
let serial = 0
createInterface({ input: core.stdout }).on('line', line => {
  const packet = JSON.parse(line)
  if (packet.event === 'diagnostics') {
    diagnostics.push(packet)
    return
  }
  const { resolve, reject, timer } = pending.get(packet.id)
  clearTimeout(timer)
  pending.delete(packet.id)
  if (packet.error) reject(Error(packet.error))
  else resolve(packet.value)
})

function request(method, data = {}) {
  const id = ++serial
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(method + ' timed out')), 18000)
    pending.set(id, { resolve, reject, timer })
    core.stdin.write(JSON.stringify({ id, method, ...data }) + '\n')
  })
}

async function until(predicate) {
  for (let index = 0; index < 160; ++index) {
    if (await predicate()) return
    await delay(50)
  }
  throw Error('等待超时 ' + predicate + ' ' + JSON.stringify(diagnostics.slice(-3)))
}

async function open(path, text) {
  await writeFile(path, text)
  return (await request('open', { path })).path
}

const standard = (id, languages, ...args) => ({
  kind: 'standard', id, executable: process.execPath, arguments: args, languages,
})
async function realServices(jsonScript) {
  const server = {
    ...standard('json-test', { json: 'json' }, resolve(jsonScript), '--stdio'),
    initializationOptions: { provideFormatter: true, handledSchemaProtocols: [] },
  }
  const path = await open(join(root, '数据.json'), '{"mode": }')
  const document = { path, server, diagnosticRevisions: { [path]: 100 } }
  const source = await open(join(root, 'sample.c'), 'int add(int value) { return value + 1; }\nint main(void) { return add(1); }\n')
  const cpp = { path: source, line: 1, column: 25, compilation: { clangd: process.env.CHERT_CLANGD || resolve('target/tools/clangd/bin/clangd' + suffix) } }
  const [definition] = await Promise.all([request('definition', cpp), request('syncDocument', document)])
  assert.equal(definition.path, source)
  assert.equal(definition.line, 0)
  await until(() => diagnostics.some(item => item.path === path && item.provider === server.id && item.revision === 100 && item.items.length))
  const fixed = { path, server, diagnosticRevisions: { [path]: 101 }, documents: { [path]: '{"mode":"运行🚀","list":[1,2]}' } }
  const edits = await request('formatDocument', { ...fixed, language_edit: { tabSize: 4, insertSpaces: true } })
  assert.ok(edits.some(edit => edit.newText.includes('\n    ')))
  await until(() => diagnostics.some(item => item.path === path && item.revision === 101 && !item.items.length))
  await request('stopLanguageServices', { provider: server.id })
  assert.equal((await request('definition', cpp)).path, source)
  assert.equal(await readFile(path, 'utf8'), '{"mode": }')
  console.log('真实 JSON 服务与 clangd 同工程并存，诊断、未保存修正、四空格格式化、跨服务独立停用通过。')
}
async function idleCheck() {
  const server = standard('idle', { demo: 'sample' }, fileURLToPath(import.meta.url), '--fixture')
  const path = await open(join(root, 'idle.demo'), 'idle')
  const pid = async () => JSON.parse((await request('hover', { path, server })).contents).pid
  const original = await pid()
  const running = () => {
    try { process.kill(original, 0); return true }
    catch (error) {
      if (error.code === 'ESRCH') return false
      throw error
    }
  }
  await request('close', { path })
  await delay(1000)
  await request('open', { path })
  assert.equal(await pid(), original)
  await delay(5200)
  assert.ok(running(), '重新打开的文档不能被先前的关闭计时器回收')
  const start = Date.now()
  await request('close', { path })
  while (running() && Date.now() - start < 9500) await delay(200)
  assert.ok(!running())
  const elapsed = Math.round((Date.now() - start) / 1000)
  await request('open', { path })
  const fresh = await pid()
  assert.notEqual(fresh, original)
  console.log('空闲回收', original, '退出，耗时', elapsed, '秒，重新打开进程', fresh)
}
async function exerciseProtocol() {
  const server = {
    ...standard('fixture', { demo: 'sample' }, fileURLToPath(import.meta.url), '--fixture'),
    initializationOptions: { mode: 2 }, settings: { demo: { limit: 5 } },
  }
  const path = await open(join(root, '示例.demo'), '第一行\na🚀')
  const sibling = await open(join(root, 'second.demo'), 'else')
  const other = join(root, 'nested')
  await mkdir(other)
  await request('addRoot', { path: other })
  const nested = await open(join(other, 'nested.demo'), 'nested')
  const context = { path, server, files: [path, sibling, nested], diagnosticRevisions: { [path]: 7 } }
  const inspect = async data => JSON.parse((await request('hover', data)).contents)
  assert.equal(await request('inlayHints', { path, server }), null)
  await request('syncDocument', context)
  await until(async () => (await inspect(context)).settings)
  const first = await inspect(context)
  assert.deepEqual(first.options, { mode: 2 })
  assert.equal(Object.keys(first.documents).length, 2)
  assert.ok(Object.values(first.documents).every(doc => doc.languageId === 'sample'))
  assert.deepEqual(first.settings, [5, null])
  assert.ok(diagnostics.some(item => item.provider === server.id && item.revision === 7 && item.items[0]?.code === '73'))
  const second = await inspect({ ...context, path: nested })
  assert.notEqual(first.pid, second.pid)
  assert.notEqual(first.root, second.root)
  assert.equal(Object.keys(second.documents).length, 1)
  const edited = { ...context, files: [path], documents: { [path]: 'fixed' }, diagnosticRevisions: { [path]: 8 } }
  const updated = await inspect(edited)
  assert.equal(updated.pid, first.pid)
  assert.equal(updated.closed.length, 1)
  assert.deepEqual(updated.range.end, { line: 1, character: 3 })
  assert.ok(diagnostics.some(item => item.revision === 8 && item.items.length === 0))
  assert.ok(!diagnostics.some(item => item.items.some(entry => entry.message === 'outdated')))
  assert.equal((await request('completion', { ...edited, triggerCharacter: '@' }))[0].label.includes('@'), true)
  await assert.rejects(request('definition', edited), /不支持/)
  await request('save', { path, text: 'fixed', provider: server.id })
  const saved = await inspect(edited)
  assert.equal(saved.pid, first.pid)
  assert.deepEqual(saved.saves, ['fixed'])
  const partial = await inspect({ ...edited, documents: { [path]: 'fix🚀ed' } })
  assert.equal(partial.replacement, '🚀')
  assert.equal(Object.values(partial.documents)[0].text, 'fix🚀ed')
  const changed = { ...edited, server: { ...server, settings: { demo: { limit: 6 } } } }
  await until(async () => (await inspect(changed)).settings)
  const restarted = await inspect(changed)
  assert.notEqual(restarted.pid, first.pid)
  assert.deepEqual(restarted.settings, [6, null])
  assert.equal((await inspect({ ...context, path: nested })).pid, second.pid)
  await assert.rejects(inspect({ ...changed, line: 90 }), /退出|中断/)
  assert.notEqual((await inspect(changed)).pid, restarted.pid)
  await assert.rejects(inspect({ path, server: { ...server, id: 'clangd' } }), /无效/)
  await assert.rejects(inspect({ path, server: { ...server, executable: 'relative' } }), /无效/)
  await assert.rejects(inspect({ path }), /请先打开/)
  await request('removeRoot', { path: other })
  await request('stopLanguageServices', { provider: server.id })
  console.log('LSP 协议回归通过，覆盖嵌套根、进程复用、配置切换、反向配置查询、UTF-16、过期诊断、保存与异常恢复。')
}
try {
  await request('root', { path: root })
  await exerciseProtocol()
  const jsonServer = process.argv.slice(2).find(argument => argument !== '--idle')
  if (jsonServer) await realServices(jsonServer)
  if (process.argv.includes('--idle')) await idleCheck()
} finally {
  core.stdin.end()
  const [status] = await exit
  assert.ok(root.startsWith(join(tmpdir(), 'chert-lsp-')))
  await rm(root, { recursive: true, force: true })
  assert.equal(status, 0)
}
