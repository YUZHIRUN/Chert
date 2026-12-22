import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { javascript } from '@codemirror/lang-javascript'
import { javascriptDialect } from '../ui/javascriptDialect.js'
import { documentOutline } from '../ui/documentOutline.js'

const cases = [
  [
    'toml',
    '# [comment]\n[bus.front]\nspeed = 2\n[[frames]]\nmessage = """\n[ignored]\n"""',
    [['bus.front', 2, 2], ['speed', 3, 1], ['frames', 4, 3], ['message', 5, 1]],
  ],
  [
    'yaml',
    'bus:\n  message: |\n    ignored: 1\n  frames:\n    - id: 18\n---\nnext: true',
    [['bus', 1, 1], ['message', 2, 3], ['frames', 4, 3], ['id', 5, 7], ['next', 7, 1]],
  ],
  [
    'javascript',
    '// class 假 {}\nfunction 你好() {}\nconst run = () => 4;\nclass Test { method() {} }',
    [
      ['你好', 2, 10],
      ['run', 3, 7],
      ['Test', 4, 7],
      ['method', 4, 14],
    ],
  ],
  [
    'typescript',
    'interface Car {drive():void}\ntype Value=number; enum Flag{A}',
    [
      ['Car', 1, 11],
      ['drive', 1, 16],
      ['Value', 2, 6],
      ['Flag', 2, 25],
    ],
  ],
  [
    'c',
    '#define VAL 3\nint *go(int a){return 0;} void api(int a);',
    [
      ['VAL', 1, 9],
      ['go', 2, 6],
      ['api', 2, 32],
    ],
  ],
  [
    'cpp',
    'class Car { void start(); };\nint Car::run(){return 0;}',
    [
      ['Car', 1, 7],
      ['start', 1, 18],
      ['Car::run', 2, 5],
    ],
  ],
  [
    'rust',
    'struct Packet {} enum Foo{One} impl Packet { fn run(&self) {} }',
    [
      ['Packet', 1, 8],
      ['Foo', 1, 23],
      ['One', 1, 27],
      ['impl Packet', 1, 32],
      ['run', 1, 49],
    ],
  ],
  [
    'json',
    '{"🚘": {"名字": 5}}',
    [
      ['🚘', 1, 3],
      ['名字', 1, 10],
    ],
  ],
  [
    'markdown',
    '# 标题\n\n正文\n\n子标题\n----\n\n```\n# 假标题\n```',
    [
      ['标题', 1, 3],
      ['子标题', 5, 1],
    ],
  ],
]
for (const [language, text, expected] of cases) {
  const rows = await documentOutline(null, text, language)
  assert.deepEqual(
    rows.map(({ name, line, column }) => [name, line + 1, column + 1]),
    expected,
    language,
  )
}
const previousLanguage = EditorState.create({ doc: '# 新标题', extensions: [javascript()] })
assert.deepEqual(
  (await documentOutline(previousLanguage, '旧缓冲区', 'markdown')).map((row) => row.name),
  ['新标题'],
)
assert.deepEqual(await documentOutline(null, '# 无语言支持', 'text'), [])
const assertion =
  'interface Foo { label: string }\nconst a = <Foo>bar;\nfunction afterAssertion() {}'
const element = 'const element = <Item value={bar} />;\nfunction afterElement() {}'
for (const suffix of ['ts', 'mts', 'cts', 'tsx', 'js', 'mjs', 'cjs', 'jsx']) {
  const language = ['ts', 'mts', 'cts', 'tsx'].includes(suffix) ? 'typescript' : 'javascript'
  const path = 'src/example.' + suffix
  const jsx = ['jsx', 'tsx'].includes(suffix)
  const typescript = language === 'typescript'
  assert.deepEqual(javascriptDialect(language, path), { jsx, typescript })
  const source = jsx
    ? element
    : typescript
      ? assertion
      : 'const a = 2 < 3;\nfunction afterAssertion() {}'
  const expected = jsx
    ? ['element', 'afterElement']
    : [...(typescript ? ['Foo'] : []), 'a', 'afterAssertion']
  const otherDialect = EditorState.create({
    doc: source,
    extensions: [javascript({ typescript, jsx: !jsx })],
  })
  for (const state of [null, otherDialect]) {
    const symbols = await documentOutline(state, source, language, undefined, path)
    assert.deepEqual(
      symbols.map((symbol) => symbol.name),
      expected,
      path,
    )
    assert.equal(symbols.at(-1).line, source.split('\n').length - 1, path)
  }
}
console.log('文件大纲、TOML 表数组与 YAML 多文档、JSX/TSX 方言、类型断言、中文和 UTF-16 列、代码块及切换语言通过。')
