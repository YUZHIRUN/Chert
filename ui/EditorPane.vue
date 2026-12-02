<script setup>
import { onMounted, onBeforeUnmount, ref, watch, markRaw } from 'vue'
import { EditorSelection, EditorState, Compartment } from '@codemirror/state'
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  highlightSpecialChars,
} from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  undo,
  redo,
} from '@codemirror/commands'
import { searchKeymap, openSearchPanel } from '@codemirror/search'
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  foldGutter,
} from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { fileSearch, openReplacePanel } from './FileFind'

const props = defineProps({ tab: Object, dark: Boolean, lineNumbers: Boolean, wrap: Boolean })
const emit = defineEmits(['position', 'error'])
const host = ref(null)
const language = new Compartment(),
  appearance = new Compartment(),
  display = new Compartment()
let view, current
const langs = {
  c: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  cpp: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  rust: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  javascript: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  typescript: () =>
    import('@codemirror/lang-javascript').then((m) =>
      m.javascript({ typescript: true, jsx: true }),
    ),
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
}
const ink = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword],
    color: 'var(--syntax-key)',
    fontWeight: '600',
  },
  { tag: [tags.typeName, tags.className], color: 'var(--syntax-type)' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--syntax-fn)',
  },
  { tag: [tags.string, tags.character, tags.special(tags.string)], color: 'var(--syntax-str)' },
  { tag: [tags.number, tags.bool, tags.atom], color: 'var(--syntax-num)' },
  { tag: [tags.comment, tags.meta], color: 'var(--muted)' },
  { tag: tags.heading, color: 'var(--primary)', fontWeight: 'bold' },
])
const phrases = {
  Find: '查找',
  Replace: '替换',
  Search: '查找',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则表达式',
  'by word': '全词匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'Go to line': '跳转到行',
  Go: '跳转',
  'current match': '当前匹配',
  'on line': '所在行',
  'fold line': '折叠行',
  'unfold line': '展开行',
  'Fold line': '折叠行',
  'Unfold line': '展开行',
}
function foldMarker(expanded) {
  const marker = document.createElement('span')
  marker.className = expanded ? 'fold-marker is-expanded' : 'fold-marker'
  marker.title = expanded ? '折叠行' : '展开行'
  return marker
}
const foldControls = foldGutter({ markerDOM: foldMarker })

function theme() {
  return EditorView.theme({}, { dark: props.dark })
}
function editorDisplay() {
  return [props.lineNumbers ? lineNumbers() : [], props.wrap ? EditorView.lineWrapping : []]
}
function report() {
  if (!view || !current) return
  const head = view.state.selection.main.head,
    line = view.state.doc.lineAt(head)
  emit('position', { line: line.number, column: head - line.from + 1 })
}
function show(tab, selection) {
  if (!view || !tab) return
  if (current) current.scrollTop = view.scrollDOM.scrollTop
  current = tab
  if (!tab.state) {
    const state = EditorState.create({
      doc: tab.text,
      selection:
        selection &&
        EditorSelection.single(
          Math.min(selection.anchor, tab.text.length),
          Math.min(selection.head, tab.text.length),
        ),
      extensions: [
        display.of(editorDisplay()),
        foldControls,
        history(),
        fileSearch,
        EditorState.allowMultipleSelections.of(true),
        drawSelection(),
        highlightSpecialChars(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(ink),
        language.of([]),
        appearance.of(theme()),
        EditorState.readOnly.of(tab.readOnly),
        EditorView.editable.of(!tab.readOnly),
        EditorState.phrases.of(phrases),
        EditorView.contentAttributes.of({ 'aria-label': '代码编辑区', spellcheck: 'false' }),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        EditorView.updateListener.of((update) => {
          tab.state = markRaw(update.state)
          if (update.docChanged) tab.dirty = !update.state.doc.eq(tab.baseline)
          if (update.docChanged || update.selectionSet) report()
        }),
      ],
    })
    tab.state = markRaw(state)
    tab.baseline = markRaw(state.doc)
    tab.highlighted = false
    tab.text = ''
  }
  view.setState(tab.state)
  view.dispatch({
    effects: [appearance.reconfigure(theme()), display.reconfigure(editorDisplay())],
  })
  view.scrollDOM.scrollTop = tab.scrollTop ?? 0
  const loader = langs[tab.language]
  if (loader && !tab.highlighted)
    loader()
      .then((extension) => {
        if (current === tab && view) {
          view.dispatch({ effects: language.reconfigure(extension) })
          tab.highlighted = true
        }
      })
      .catch((e) => emit('error', '加载语法着色失败。' + e.message))
  report()
  view.focus()
}
function jump(line, column, needle = '') {
  if (!view) return
  const row = view.state.doc.line(Math.min(Math.max(1, line + 1), view.state.doc.lines))
  const pos = Math.min(row.to, row.from + Math.max(0, column))
  if (
    needle &&
    (pos + needle.length > row.to || view.state.sliceDoc(pos, pos + needle.length) !== needle)
  ) {
    emit('error', '文件内容已变化，请重新搜索。')
    return
  }
  view.dispatch({
    selection: { anchor: pos + needle.length, head: pos },
    effects: EditorView.scrollIntoView(pos, { y: 'center' }),
  })
  view.focus()
  report()
}
watch(
  () => props.tab?.fileRevision,
  () => {
    if (view && current === props.tab && !props.tab.state)
      show(props.tab, view.state.selection.main)
  },
)
onMounted(() => {
  view = new EditorView({ parent: host.value })
  show(props.tab)
})
watch(
  () => props.tab,
  (tab) => show(tab),
  { flush: 'post' },
)
watch(
  () => props.tab?.language,
  () => {
    if (view && current === props.tab && !current.highlighted) {
      view.dispatch({ effects: language.reconfigure([]) })
      show(current)
    }
  },
)
watch(
  () => [props.dark, props.lineNumbers, props.wrap],
  () => {
    if (view)
      view.dispatch({
        effects: [appearance.reconfigure(theme()), display.reconfigure(editorDisplay())],
      })
  },
)
onBeforeUnmount(() => {
  current = null
  view?.destroy()
  view = null
})
defineExpose({
  focus: () => view?.focus(),
  jump,
  find: () => view && openSearchPanel(view),
  replace: () => view && openReplacePanel(view),
  undo: () => view && undo(view),
  redo: () => view && redo(view),
})
</script>
<template><div ref="host" class="code-host" /></template>
