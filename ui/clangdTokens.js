import { Prec, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'

const roles = {
  namespace: 'type',
  type: 'type',
  class: 'type',
  enum: 'type',
  interface: 'type',
  struct: 'type',
  typeParameter: 'type',
  builtinType: 'type',
  typeAlias: 'type',
  trait: 'type',
  union: 'type',
  lifetime: 'parameter',
  const: 'macro',
  concept: 'type',
  parameter: 'parameter',
  variable: 'text',
  property: 'member',
  enumMember: 'number',
  function: 'call',
  method: 'call',
  macro: 'macro',
  keyword: 'key',
  modifier: 'modifier',
  string: 'string',
  number: 'number',
  operator: 'operator',
  label: 'member',
}

export function decodeClangdTokens(doc, packet) {
  const { data, legend } = packet
  if (
    !Array.isArray(data) || data.length % 5 ||
    !Array.isArray(legend?.tokenTypes) || !Array.isArray(legend?.tokenModifiers)
  )
    throw Error('clangd 返回了无效的语义标记。')

  const tokens = []
  let line = 1
  let column = 0
  let row = doc.line(line)
  for (let offset = 0; offset < data.length; offset += 5) {
    const [lineDelta, columnDelta, length, index, flags] = data.slice(offset, offset + 5)
    if (![lineDelta, columnDelta, length, index, flags].every(
      (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
    ))
      throw Error('clangd 返回了无效的语义标记位置。')
    if (lineDelta) {
      line += lineDelta
      if (line > doc.lines) throw Error('clangd 标记行超出当前文档。')
      row = doc.line(line)
      column = 0
    }
    column += columnDelta
    const kind = legend.tokenTypes[index]
    if (typeof kind !== 'string' || column + length > row.length)
      throw Error('clangd 标记范围超出当前文档。')
    const modifiers = legend.tokenModifiers.filter((_, bit) => bit < 32 && (flags >>> bit & 1))
    tokens.push({ from: row.from + column, to: row.from + column + length, kind, modifiers })
  }
  return tokens
}

export function clangdDecorations(tokens) {
  const marks = new Map()
  const ranges = []
  for (const { from, to, kind, modifiers } of tokens) {
    // clangd's legacy inactive-branch token is named "comment". Let the syntax
    // grammar color the code and the real comments in those branches.
    if (from === to || kind === 'comment' || kind === 'inactiveCode') continue
    const role = Object.hasOwn(roles, kind) ? roles[kind] : null
    if (!role) continue
    const keys = modifiers.join(' ')
    const key = kind + ' ' + keys
    if (!marks.has(key)) {
      marks.set(key, Decoration.mark({
        class: 'cpp-semantic-token cpp-ink-' + role,
        attributes: { 'data-clangd-kind': kind, 'data-clangd-modifiers': keys },
      }))
    }
    ranges.push(marks.get(key).range(from, to))
  }
  return Decoration.set(ranges, true)
}

class ColorSwatch extends WidgetType {
  constructor(value) {
    super()
    this.value = value
  }
  eq(other) { return other.value === this.value }
  toDOM() {
    const chip = document.createElement('span')
    chip.className = 'cm-chert-color'
    chip.style.setProperty('--swatch', this.value)
    chip.title = this.value
    chip.setAttribute('aria-hidden', 'true')
    return chip
  }
}

export function colorDecorations(doc, colors) {
  const ranges = colors.filter(({ from, to }) => from >= 0 && from < to && to <= doc.length)
    .map(({ from, value }) => Decoration.widget({ widget: new ColorSwatch(value), side: -1 }).range(from))
  return Decoration.set(ranges, true)
}

export function mapUnchangedTokenMarks(marks, changes) {
  if (changes.empty || !marks.size) return marks
  let first = changes.length
  let last = 0
  changes.iterChangedRanges((from, to) => {
    first = Math.min(first, from)
    last = Math.max(last, to)
  })
  return marks.update({
    filterFrom: first,
    filterTo: last,
    filter: (from, to) => !changes.touchesRange(from, to),
  }).map(changes)
}

export const showSemanticMarks = StateEffect.define()
export const semanticMarks = StateField.define({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(showSemanticMarks)) return effect.value
    }
    return transaction.docChanged ? mapUnchangedTokenMarks(marks, transaction.changes) : marks
  },
  provide: (field) => Prec.highest(EditorView.decorations.from(field)),
})
