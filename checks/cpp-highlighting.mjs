import assert from 'node:assert/strict'
import { Backend } from '../dist-shell/backend.cjs'

const lines = [
  '/**',
  ' * @brief Project documentation.',
  ' * @product Demo',
  ' * @param[in] value Input.',
  ' */',
  '/* @product ordinary comment */',
  'typedef unsigned int ModeType;',
  '#define DEFAULT_MODE ((ModeType)0x00u)',
  '#if 0',
  'typedef enum { Disabled } Mode;',
  '/* 中文 🚗 */ const int value = 23u; // actual comment',
  '#endif',
  'const char* text = "(not a bracket pair)";',
  'int nested(void) { return (1 + (2)); }',
  '',
]
const source = lines.join('\n')
const backend = new Backend()
const request = (syntax) => backend.request('syntaxTokens', { syntax })
const row = ({ viewport, roles }, line, content = lines[line - 1]) => {
  const { from, offsets, tokens } = viewport
  const index = line - from
  const spans = []
  for (let offset = offsets[index]; offset < offsets[index + 1]; offset += 4) {
    const [start, end, capture, depth] = tokens.slice(offset, offset + 4)
    spans.push({ text: content.slice(start, end), scope: roles[capture - 1], start, depth })
  }
  return spans
}
const has = (result, line, text, scope) => {
  const span = row(result, line).find((item) => item.text === text && item.scope === scope)
  assert.ok(span, 'Missing ' + scope + ' for ' + text + ' in ' + lines[line - 1])
  return span
}

try {
  if (process.platform === 'win32') {
    assert.ok(backend.start()?.child.stderr, 'Windows 文件服务需要独立的错误输出管道，继承句柄会拖慢首次请求')
  }
  for (const [editor, language] of ['c', 'cpp'].entries()) {
    const query = { editor, language, revision: 1, from: 1, to: lines.length }
    assert.equal((await request(query)).needsSource, true)
    const result = await request({ ...query, source, overview: 11 })
    assert.equal(result.overview.offsets.length, 12)
    has(result, 2, '@brief', 'comment.doc.tag')
    has(result, 3, '@product', 'comment.doc.tag')
    has(result, 4, '@param', 'comment.doc.tag')
    has(result, 4, 'value', 'parameter')
    has(result, 6, lines[5], 'comment')
    has(result, 8, 'ModeType', 'type')
    has(result, 8, '0x00u', 'number')
    has(result, 10, 'typedef', 'keyword')
    assert.equal(row(result, 10).some(({ scope }) => scope.startsWith('comment')), false)
    assert.equal(has(result, 11, '23u', 'number').start, lines[10].indexOf('23u'))
    has(result, 11, '// actual comment', 'comment')
    assert.ok(row(result, 13).some(({ scope, text }) => scope === 'string' && text.includes('bracket')))
    assert.equal(row(result, 13).some(({ depth }) => depth > 0), false)
    const nested = row(result, 14).filter(({ depth }) => depth > 0)
    assert.deepEqual(nested.map(({ depth }) => depth), [1, 1, 1, 2, 3, 3, 2, 1])
    const scrolled = await request({ ...query, from: 8, to: 10 })
    assert.deepEqual(row(scrolled, 8), row(result, 8))
    assert.equal((await request({ ...query, revision: 2 })).needsSource, true)
    const edited = await request({ ...query, revision: 2, source: source.replace('23u', '99u') })
    const numeric = row(edited, 11, lines[10].replace('23u', '99u'))
      .find(({ scope }) => scope === 'number')
    assert.equal(numeric.text, '99u')
    assert.equal(numeric.start, lines[10].indexOf('23u'))
    assert.equal(edited.needsSource, undefined)
  }

  for (let editor = 2; editor <= 7; editor++) {
    await request({ editor, revision: 1, language: 'c', from: 1, to: 1, source: 'int value;' })
  }
  assert.equal((await request({ editor: 0, revision: 2, language: 'c', from: 1, to: 1 })).needsSource, true)
} finally {
  backend.shutdown()
}
console.log('C/C++ upstream scopes, Doxygen, inactive branches, UTF-16 and cached viewports passed.')
