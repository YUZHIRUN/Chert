import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import { EditorView, highlightWhitespace, keymap } from '@codemirror/view'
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

const hashComment = { line: '#' }
function fileKind(tab) {
  const file = (tab.path || tab.name).split(/[\\/]/).pop().toLowerCase()
  if (tab.language !== 'text') return tab.language
  if (file === 'makefile' || file === 'dockerfile') return 'shell'
  return file.split('.').pop()
}
const fallbackComments = {
  python: hashComment,
  py: hashComment,
  sh: hashComment,
  bash: hashComment,
  shell: hashComment,
  rb: hashComment,
  yaml: hashComment,
  yml: hashComment,
  toml: hashComment,
  ps1: { line: '#', block: { open: '<#', close: '#>' } },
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

export function editingGuides(whitespace, ruler, column) {
  const at = Math.max(1, Math.min(1000, Number(column) || 80))
  return [
    whitespace ? highlightWhitespace() : [],
    ruler
      ? EditorView.contentAttributes.of({
          class: 'cm-chert-ruler',
          style: '--chert-ruler-x: calc(8px + ' + at + 'ch)',
        })
      : [],
  ]
}
