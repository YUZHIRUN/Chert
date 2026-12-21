import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { Text } from '@codemirror/state'
import { clangdDecorations, decodeClangdTokens, withInactiveRegions } from '../ui/clangdTokens.js'

const project = process.argv[2] && resolve(process.argv[2])
if (!project) throw Error('用法：node checks/clangd-bsw.mjs <包含 bsw 的工程目录> [编译数据库目录]')
const database = process.argv[3] ? resolve(process.argv[3]) : process.env.CHERT_CLANGD_COMPILE_COMMANDS
const databaseFile = database && join(database, 'compile_commands.json')
if (databaseFile) await readFile(databaseFile)
const env = { ...process.env }
delete env.CHERT_CLANGD_COMPILE_COMMANDS
const suffix = process.platform === 'win32' ? '.exe' : ''
const local = resolve('target/tools/clangd/bin', 'clangd' + suffix)
const clangd = env.CHERT_CLANGD || (existsSync(local) ? local : 'clangd')
env.CHERT_CLANGD = clangd

function peer(command, args, framed) {
  const child = spawn(command, args, { cwd: project, env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map()
  const diagnostics = new Map()
  const regions = new Map()
  const fail = (error) => {
    for (const callback of pending.values()) callback.reject(error)
    pending.clear()
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.on('close', (code) => fail(Error(command + ' exited: ' + code)))
  let sequence = 0
  function send(value) {
    const payload = JSON.stringify(value)
    child.stdin.write(framed
      ? 'Content-Length: ' + Buffer.byteLength(payload) + '\r\n\r\n' + payload
      : payload + '\n')
  }
  function receive(value) {
    if (value.method === 'textDocument/inactiveRegions')
      regions.set(value.params.textDocument.uri, value.params.regions)
    if (value.event === 'inactiveRegions')
      regions.set(value.path, value.regions)
    if (value.method === 'textDocument/publishDiagnostics')
      diagnostics.set(value.params.uri, value.params.diagnostics)
    if (value.method && value.id != null) {
      send({ jsonrpc: '2.0', id: value.id, error: { code: -32601, message: 'Unsupported' } })
      return
    }
    const callback = pending.get(value.id)
    if (!callback) return
    pending.delete(value.id)
    if (value.error) callback.reject(Error(value.error.message ?? value.error))
    else callback.resolve(framed ? value.result : value.value)
  }
  if (framed) {
    let buffer = Buffer.alloc(0)
    child.stdout.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const boundary = buffer.indexOf('\r\n\r\n')
        if (boundary < 0) return
        const header = buffer.subarray(0, boundary).toString('ascii')
        const match = /^Content-Length:\s*(\d+)/im.exec(header)
        if (!match) return fail(Error('Invalid LSP header'))
        const end = boundary + 4 + Number(match[1])
        if (buffer.length < end) return
        receive(JSON.parse(buffer.subarray(boundary + 4, end).toString('utf8')))
        buffer = buffer.subarray(end)
      }
    })
  } else {
    createInterface({ input: child.stdout }).on('line', (line) => receive(JSON.parse(line)))
  }
  return {
    diagnostics, regions,
    notify(method, params) {
      send({ jsonrpc: '2.0', method, params })
    },
    call(method, params = {}) {
      const id = ++sequence
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(Error(method + ' timed out'))
        }, 30_000)
        pending.set(id, {
          resolve(value) { clearTimeout(timer); resolve(value) },
          reject(error) { clearTimeout(timer); reject(error) },
        })
        send(framed ? { jsonrpc: '2.0', id, method, params } : { id, method, ...params })
      })
    },
    close() { child.stdin.end() },
  }
}

const files = (await readdir(join(project, 'bsw'), { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && /\.(?:c|h|cc|cpp|cxx|hpp|hh)$/i.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name)).sort()
assert.ok(files.length, 'BSW folder has no C/C++ files')
const direct = peer(clangd, [
  '--background-index', '--log=error', ...(database ? ['--compile-commands-dir=' + database] : []),
], true)
const core = peer(resolve('target/debug', 'chert-core' + suffix), [], false)
const results = { files: files.length, compared: 0, empty: 0, tokens: 0, zeroWidth: 0, regions: 0, syntaxOnly: 0, colored: 0, fallbackKinds: {}, errors: [], mismatches: [] }
try {
  const initialized = await direct.call('initialize', {
    processId: process.pid,
    rootUri: pathToFileURL(project).href,
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      textDocument: { inactiveRegionsCapabilities: { inactiveRegions: true }, semanticTokens: {
        requests: { full: true }, formats: ['relative'], augmentsSyntaxTokens: true,
        tokenTypes: [
          'namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter',
          'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method',
          'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator',
        ],
        tokenModifiers: [
          'declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async',
          'modification', 'documentation', 'defaultLibrary',
        ],
        multilineTokenSupport: false, overlappingTokenSupport: false,
      } },
    },
  })
  const legend = initialized.capabilities.semanticTokensProvider.legend
  direct.notify('initialized', {})
  await core.call('root', { path: project })
  for (const candidate of files) {
    const file = relative(project, candidate).split(sep).join('/')
    let opened
    let uri
    try {
      opened = await core.call('open', { path: candidate })
      uri = pathToFileURL(opened.path).href
      const doc = Text.of(opened.text.split('\n'))
      const textDocument = {
        uri, version: 1, text: opened.text, languageId: candidate.endsWith('.c') ? 'c' : 'cpp',
      }
      direct.notify('textDocument/didOpen', { textDocument })
      const [upstream, chert] = await Promise.all([
        direct.call('textDocument/semanticTokens/full', { textDocument: { uri } }),
        core.call('semanticTokens', {
          path: opened.path, files: [opened.path], diagnosticRevisions: { [opened.path]: 1 },
          compilation: databaseFile ? { database: databaseFile } : undefined,
        }),
      ])
      assert.deepEqual(chert.legend, legend, 'legend')
      assert.deepEqual(chert.data, upstream?.data ?? [], 'upstream spans and modifiers')
      const expected = []
      const offsets = [0]
      const lines = opened.text.split('\n')
      for (const line of lines) offsets.push(offsets.at(-1) + line.length + 1)
      let row = 0
      let column = 0
      const data = upstream?.data ?? []
      for (let index = 0; index < data.length; index += 5) {
        const [lineDelta, characterDelta, length, kind, flags] = data.slice(index, index + 5)
        row += lineDelta
        column = (lineDelta ? 0 : column) + characterDelta
        assert.ok(row < lines.length && column + length <= lines[row].length, 'upstream UTF-16 range')
        const modifiers = legend.tokenModifiers.filter((_, bit) => bit < 32 && (flags >>> bit & 1))
        const from = offsets[row] + column
        expected.push({ from, to: from + length, kind: legend.tokenTypes[kind], modifiers })
      }
      assert.deepEqual(decodeClangdTokens(doc, chert), expected, 'editor offsets and categories')
      const native = !!initialized.capabilities.inactiveRegionsProvider
      assert.equal(chert.inactiveRegionsProvider, native)
      const regions = direct.regions.get(uri)
      assert.deepEqual(core.regions.get(opened.path), regions, 'server and Chert inactive ranges')
      const base = clangdDecorations(expected, 'clangd', native)
      const { ranges } = withInactiveRegions({ doc, ...base }, regions?.map(({ start, end }) => ({
        line: start.line, column: start.character, endLine: end.line, endColumn: end.character,
      })))
      const indexed = new Set(expected.map(({ from, to, kind, modifiers }) =>
        JSON.stringify([from, to, kind, modifiers.join(' ')]),
      ))
      let colored = 0
      const represented = new Set()
      const inactive = new Set()
      ranges.between(0, doc.length, (from, to, mark) => {
        if (mark.spec.inactive) {
          assert.equal(mark.spec.class, 'cm-inactive-code')
          inactive.add(from + ':' + to)
          return
        }
        const attributes = mark.spec.attributes
        const identity = JSON.stringify([from, to, attributes['data-clangd-kind'], attributes['data-clangd-modifiers']])
        assert.ok(indexed.has(identity), 'editor must preserve the upstream token identity')
        represented.add(identity)
        colored++
      })
      for (const { start, end } of regions ?? []) {
        const from = offsets[start.line] + start.character
        const to = offsets[end.line] + end.character
        if (from < to) {
          assert.ok(inactive.delete(from + ':' + to), 'native region must reach the editor')
          results.regions++
        }
      }
      for (const { from, to, kind, modifiers } of expected) {
        if (from === to) {
          results.zeroWidth++
          continue
        }
        const painted = represented.has(JSON.stringify([from, to, kind, modifiers.join(' ')]))
        if (kind === 'comment' || kind === 'inactiveCode') {
          assert.ok(!painted, 'inactive code must retain its lexical colors')
          if (!native) assert.ok(inactive.delete(from + ':' + to), 'all skipped tokens must be dimmed')
          results.syntaxOnly++
        } else if (!painted) {
          results.fallbackKinds[kind] = (results.fallbackKinds[kind] ?? 0) + 1
        }
      }
      assert.equal(inactive.size, 0, 'active code must not be dimmed')
      const errors = direct.diagnostics.get(uri)?.filter(({ severity }) => severity === 1) ?? []
      if (errors.length) results.errors.push({ file, errors: errors.length, firstCode: errors[0].code })
      results.compared++
      results.tokens += expected.length
      results.colored += colored
      if (!expected.length) results.empty++
    } catch (error) {
      const detail = error instanceof assert.AssertionError ? error.message.split('\n')[0] : String(error.message)
      results.mismatches.push({ file, error: detail })
    } finally {
      if (uri) direct.notify('textDocument/didClose', { textDocument: { uri } })
      if (opened) await core.call('close', { path: opened.path })
    }
  }
  console.log(JSON.stringify({ ...results, filesWithDiagnostics: results.errors.length, errors: results.errors.slice(0, 12) }, null, 2))
  assert.equal(results.compared, results.files, 'every BSW file must match the direct clangd reference')
  assert.ok(results.colored > 0, 'the BSW corpus must exercise rendered semantic markers')
  assert.deepEqual(
    Object.keys(results.fallbackKinds).filter((kind) => kind !== 'unknown'),
    [],
    'recognized upstream kinds must reach the editor palette',
  )
} finally {
  try {
    await direct.call('shutdown', null)
    direct.notify('exit')
  } finally {
    direct.close()
    core.close()
  }
}
