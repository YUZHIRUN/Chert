import { countColumn, EditorSelection, EditorState, Facet, Prec } from '@codemirror/state'
import { Decoration, EditorView, highlightWhitespace, keymap, ViewPlugin } from '@codemirror/view'
import { getIndentUnit, syntaxTree } from '@codemirror/language'
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  deleteLine,
  moveLineDown,
  moveLineUp,
  toggleBlockComment,
  toggleLineComment,
} from '@codemirror/commands'
import { SearchCursor } from '@codemirror/search'
import { snippet } from '@codemirror/autocomplete'
import { editorCommands } from './editorCommandList.js'

function containsSelection(ranges, from, to) {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (ranges[middle].to <= from) low = middle + 1
    else high = middle
  }
  return low < ranges.length && ranges[low].from < to
}

function occurrence(view, mode) {
  const { state } = view
  const selection = state.selection
  const original = selection.main
  const target = original.empty ? state.wordAt(original.head) : original
  if (!target || target.empty) return false
  const text = state.sliceDoc(target.from, target.to)
  if (mode === 'next' && original.empty) {
    view.dispatch({ selection: selection.replaceRange(target), scrollIntoView: true })
    return true
  }
  if (
    mode === 'all' &&
    !original.empty &&
    selection.ranges.some((range) => state.sliceDoc(range.from, range.to) !== text)
  )
    return false
  const selected = [target]
  for (const [start, end] of [
    [target.to, state.doc.length],
    [0, target.from],
  ]) {
    for (const hit of new SearchCursor(state.doc, text, start, end)) {
      if (state.sliceDoc(hit.from, hit.to) !== text) continue
      const range = EditorSelection.range(hit.from, hit.to)
      if (mode === 'all') selected.push(range)
      else if (!containsSelection(selection.ranges, hit.from, hit.to)) {
        view.dispatch({
          selection: mode === 'skip' ? selection.replaceRange(range) : selection.addRange(range),
          effects: EditorView.scrollIntoView(range),
        })
        return true
      }
    }
  }
  if (mode !== 'all') return false
  view.dispatch({
    selection: EditorSelection.create(selected, 0),
    effects: EditorView.scrollIntoView(target),
  })
  return true
}

const implementations = {
  cursorAbove: addCursorAbove,
  cursorBelow: addCursorBelow,
  selectNext: (view) => occurrence(view, 'next'),
  skipOccurrence: (view) => occurrence(view, 'skip'),
  selectAllOccurrences: (view) => occurrence(view, 'all'),
  moveLineUp,
  moveLineDown,
  copyLineUp,
  copyLineDown,
  deleteLine,
  lineComment: toggleLineComment,
  blockComment: toggleBlockComment,
}
export function canRun(view, id) {
  const command = editorCommands.find((candidate) => candidate.id === id)
  if (!view || !command || (command.edits && view.state.readOnly)) return false
  if (id !== 'lineComment' && id !== 'blockComment') return true
  const key = id === 'lineComment' ? 'line' : 'block'
  return view.state.selection.ranges.every((range) =>
    Boolean(view.state.languageDataAt('commentTokens', range.from, 1)[0]?.[key]),
  )
}
export function runEditingCommand(view, id) {
  return canRun(view, id) && implementations[id](view)
}
// CodeMirror tries the unshifted chord prefix before Shift+K when the keyboard reports a lowercase k.
const skipPrefixes = new WeakMap()
const skipChord = EditorView.domEventHandlers({
  keydown(event, view) {
    if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return false
    const started = skipPrefixes.get(view)
    skipPrefixes.delete(view)
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform)
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey
    if (!modifier || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229)
      return false
    const key = event.key.toLowerCase()
    if (key === 'k') {
      skipPrefixes.set(view, performance.now())
      return true
    }
    return (
      key === 'd' &&
      started !== undefined &&
      performance.now() - started <= 4000 &&
      runEditingCommand(view, 'skipOccurrence')
    )
  },
  blur(_event, view) {
    skipPrefixes.delete(view)
  },
})
export const editingKeys = [
  Prec.high(skipChord),
  keymap.of(
    editorCommands
      .filter(({ id }) => id !== 'skipOccurrence')
      .map(({ id, key }) => ({
        key,
        preventDefault: true,
        run: (view) => runEditingCommand(view, id),
      })),
  ),
]

const slashComment = { line: '//', block: { open: '/*', close: '*/' } }
const hashComment = { line: '#' }
function fileKind(tab) {
  const file = (tab.path || tab.name).split(/[\\/]/).pop().toLowerCase()
  if (tab.language !== 'text') return tab.language
  if (file === 'makefile' || file === 'dockerfile') return 'shell'
  return file.split('.').pop()
}
const fallbackComments = {
  javascript: slashComment,
  typescript: slashComment,
  java: slashComment,
  csharp: slashComment,
  rust: slashComment,
  python: hashComment,
  py: hashComment,
  sh: hashComment,
  bash: hashComment,
  shell: hashComment,
  rb: hashComment,
  ruby: hashComment,
  powershell: { line: '#', block: { open: '<#', close: '#>' } },
  yaml: hashComment,
  yml: hashComment,
  toml: hashComment,
  ps1: { line: '#', block: { open: '<#', close: '#>' } },
  vue: { block: { open: '<!--', close: '-->' } },
  html: { block: { open: '<!--', close: '-->' } },
  xml: { block: { open: '<!--', close: '-->' } },
  css: { block: { open: '/*', close: '*/' } },
  sql: { line: '--', block: { open: '/*', close: '*/' } },
}
export function commentFallback(tab) {
  const commentTokens = fallbackComments[fileKind(tab)]
  return commentTokens ? Prec.lowest(EditorState.languageData.of(() => [{ commentTokens }])) : []
}
const templates = [
  {
    id: 'js-function',
    kinds: ['javascript', 'typescript'],
    label: '函数声明',
    detail: 'function · 名称、参数、函数体',
    template: 'function ${1:name}(${2:parameters}) {\n\t${0}\n}',
  },
  {
    id: 'c-function',
    kinds: ['c', 'cpp'],
    label: '函数定义',
    detail: '返回类型、函数名、参数、函数体',
    template: '${1:void} ${2:function_name}(${3:void}) {\n\t${0}\n}',
  },
  {
    id: 'rust-function',
    kinds: ['rust'],
    label: '函数定义',
    detail: 'fn · 名称、参数、函数体',
    template: 'fn ${1:function_name}(${2}) {\n\t${0}\n}',
  },
  {
    id: 'python-function',
    kinds: ['python', 'py'],
    label: '函数定义',
    detail: 'def · 名称、参数、函数体',
    template: 'def ${1:function_name}(${2}):\n\t${0:pass}',
  },
  {
    id: 'if',
    kinds: ['c', 'cpp', 'javascript', 'typescript'],
    label: '条件判断',
    detail: 'if · 条件和执行语句',
    template: 'if (${1:condition}) {\n\t${0}\n}',
  },
  {
    id: 'markdown-link',
    kinds: ['markdown'],
    label: 'Markdown 链接',
    detail: '链接文字与地址',
    template: '[${1:链接文字}](${2:地址})${0}',
  },
  {
    id: 'json-property',
    kinds: ['json'],
    label: '字符串属性',
    detail: 'JSON · 属性名和字符串值',
    template: '"${1:key}": "${2:value}"${0}',
  },
  { id: 'todo', label: '待办事项', detail: 'TODO · 待办说明', template: 'TODO: ${1:说明}${0}' },
]
export function snippetsFor(tab) {
  return tab && !tab.readOnly
    ? templates.filter((entry) => !entry.kinds || entry.kinds.includes(fileKind(tab)))
    : []
}
export function applySnippet(view, tab, id) {
  const entry = snippetsFor(tab).find((candidate) => candidate.id === id)
  if (!view || !entry || view.state.readOnly) return false
  const { from, to } = view.state.selection.main
  view.focus()
  snippet(entry.template)(view, null, from, to)
  return true
}

const indentSampleLimit = 400
const indentColumnLimit = 96
const blankLineLookaround = 64

function indentation(text, tabSize) {
  const whitespace = /^[\t ]*/.exec(text)[0]
  return whitespace.length === text.length ? null : countColumn(whitespace, tabSize)
}

export const fileIndentWidth = Facet.define({ combine: (values) => values[0] })

function indentationWidth(state) {
  const width = state.facet(fileIndentWidth)
  if (width) return width
  const { doc, tabSize } = state
  const samples = new Uint32Array(9)
  let previous = 0
  for (const text of doc.iterLines(1, Math.min(doc.lines, indentSampleLimit) + 1)) {
    const columns = indentation(text, tabSize)
    if (columns === null) continue
    const difference = columns - previous
    if (difference >= 2 && difference < samples.length) samples[difference] += 1
    previous = columns
  }
  let preferred = getIndentUnit(state)
  let most = 0
  for (let width = 2; width < samples.length; width++) {
    if (samples[width] <= most) continue
    most = samples[width]
    preferred = width
  }
  return preferred
}

const continuationNodes = new Set([
  'ArgumentList',
  'ParameterList',
  'ParenthesizedExpression',
  'SubscriptExpression',
  'ArgList',
  'ParamList',
  'ParenthesizedExpr',
])
const blockNodes = new Set(['CompoundStatement', 'Block', 'Body', 'FieldDeclarationList'])

function blockCommentIndent(tree, doc, comment, tabSize) {
  const openingLine = doc.lineAt(comment.from)
  const contentStart = openingLine.from + /^[\t ]*/.exec(openingLine.text)[0].length
  let anchor = contentStart
  // A trailing comment can start on the last line of a multiline statement.
  for (let node = tree.resolveInner(contentStart, 1); node && node.to <= comment.from; node = node.parent)
    anchor = node.from
  return indentation(doc.lineAt(anchor).text, tabSize) ?? 0
}

function indentationLimit(tree, doc, line, tabSize, width) {
  const offset = /^[\t ]*/.exec(line.text)[0].length
  for (let node = tree.resolveInner(line.from + offset, 1); node; node = node.parent) {
    if (node.from >= line.from) continue
    if (node.name === 'BlockComment') return blockCommentIndent(tree, doc, node, tabSize)
    if (blockNodes.has(node.name)) break
    if (continuationNodes.has(node.name)) {
      const openingLine = doc.lineAt(node.from)
      return (indentation(openingLine.text, tabSize) ?? 0) + width
    }
  }
  return Infinity
}

function guideDecorations(view, width) {
  const { state } = view
  const { doc, tabSize } = state
  const tree = syntaxTree(state)
  const blanks = new Map()
  const marks = new Map()
  const decorations = []
  let lastNumber = 0

  function guideIndent(line) {
    const columns = indentation(line.text, tabSize)
    return columns >= width ? Math.min(columns, indentationLimit(tree, doc, line, tabSize, width)) : columns
  }

  function blankIndent(number) {
    if (blanks.has(number)) return blanks.get(number)
    let first = number
    let last = number
    let before = 0
    let after = 0
    for (let offset = 1; offset <= blankLineLookaround && number - offset >= 1; offset++) {
      const previous = number - offset
      const line = doc.line(previous)
      const columns = guideIndent(line)
      if (columns !== null) {
        // Blank lines just inside a delimiter belong to its body, one level deeper.
        const opensBlock = /[({\[:]\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/.test(line.text)
        before = opensBlock ? columns + width : columns
        break
      }
      first = previous
    }
    for (let offset = 1; offset <= blankLineLookaround && number + offset <= doc.lines; offset++) {
      const next = number + offset
      const line = doc.line(next)
      const columns = guideIndent(line)
      if (columns !== null) {
        const closesBlock = /^\s*[)}\]]/.test(line.text)
        after = closesBlock ? columns + width : columns
        break
      }
      last = next
    }
    // Bridge indentation shared by the enclosing lines without carrying a guide across a dedent.
    const columns = Math.min(before, after)
    for (let row = first; row <= last; row++) blanks.set(row, columns)
    return columns
  }

  for (const { from, to } of view.visibleRanges) {
    const first = Math.max(lastNumber + 1, doc.lineAt(from).number)
    const last = doc.lineAt(Math.max(from, to - 1)).number
    for (let number = first; number <= last; number++) {
      const line = doc.line(number)
      const columns = guideIndent(line) ?? blankIndent(number)
      const extent = Math.floor(Math.min(columns, indentColumnLimit) / width) * width
      if (extent < width) continue
      let mark = marks.get(extent)
      if (!mark) {
        mark = Decoration.line({
          class: 'cm-chert-indent',
          attributes: {
            style: '--chert-indent-width:' + width + 'ch;--chert-indent-end:' + extent + 'ch',
          },
        })
        marks.set(extent, mark)
      }
      decorations.push(mark.range(line.from))
    }
    lastNumber = Math.max(lastNumber, last)
  }
  return Decoration.set(decorations)
}

const indentGuides = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.width = indentationWidth(view.state)
      this.decorations = guideDecorations(view, this.width)
    }

    update(update) {
      const indentationChanged =
        update.docChanged ||
        update.startState.tabSize !== update.state.tabSize ||
        getIndentUnit(update.startState) !== getIndentUnit(update.state)
      if (indentationChanged) this.width = indentationWidth(update.state)
      if (
        indentationChanged ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.decorations = guideDecorations(update.view, this.width)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

export function editingGuides(whitespace, ruler, column) {
  const at = Math.max(1, Math.min(1000, Number(column) || 80))
  return [
    indentGuides,
    whitespace ? highlightWhitespace() : [],
    ruler
      ? EditorView.contentAttributes.of({
          class: 'cm-chert-ruler',
          style: '--chert-ruler-x: calc(8px + ' + at + 'ch)',
        })
      : [],
  ]
}

export function editorContextEvents(open) {
  function show(event, view) {
    event.preventDefault()
    open(event, view)
    return true
  }
  return EditorView.domEventHandlers({
    contextmenu: show,
    keydown(event, view) {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) return show(event, view)
      return false
    },
  })
}
