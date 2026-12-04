<script setup>
import { onMounted, onBeforeUnmount, ref, shallowRef, watch, markRaw } from 'vue'
import {
  EditorSelection,
  EditorState,
  Compartment,
  Transaction,
  Text,
  Prec,
} from '@codemirror/state'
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
  isolateHistory,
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
import { javascriptDialect } from './javascriptDialect.js'
import EditorMinimap from './EditorMinimap.vue'
import {
  canRun,
  runEditingCommand,
  editingKeys,
  editingGuides,
  commentFallback,
  snippetsFor,
  applySnippet,
} from './editorEditing.js'

const props = defineProps({
  tab: Object,
  group: Object,
  focused: Boolean,
  dark: Boolean,
  lineNumbers: Boolean,
  wrap: Boolean,
  vimMode: Boolean,
  showWhitespace: Boolean,
  showMinimap: Boolean,
  fontFamily: String,
  showRuler: Boolean,
  rulerColumn: { type: Number, default: 80 },
})
const emit = defineEmits(['position', 'changed', 'view-change', 'error', 'vim-status', 'vim-save'])
const host = ref(null)
const minimapDoc = shallowRef(null)
const minimapRange = ref([1, 1])
const language = new Compartment(),
  appearance = new Compartment(),
  display = new Compartment(),
  vimBindings = new Compartment()
const noVim = []
const vimState = ref('')
let vimLoading, vimExtension
function reportVim(mode) {
  vimState.value = mode
  const labels = { normal: '普通', insert: '插入', visual: '可视', replace: '替换' }
  emit('vim-status', labels[mode.split(' ')[0]] || (mode ? '普通' : ''))
}
async function syncVim() {
  if (!view || !slot) return
  if (props.vimMode && !vimExtension) {
    try {
      vimLoading ??= import('./vimEditing.js')
      const { vimEditing } = await vimLoading
      if (!view || !props.vimMode) return
      vimExtension ??= vimEditing({
        undo: () => runHistory(undo),
        redo: () => runHistory(redo),
        save: () => emit('vim-save', current),
        mode: reportVim,
      })
    } catch (error) {
      vimLoading = null
      emit('error', '加载 Vim 按键失败。' + error.message)
      return
    }
  }
  const configuration = props.vimMode ? vimExtension : noVim
  if (vimBindings.get(view.state) !== configuration)
    view.dispatch({ effects: vimBindings.reconfigure(configuration) })
  if (!props.vimMode) reportVim('')
}
const commandContext = shallowRef(null)
let view, current, slot
function updateCommandContext() {
  if (!view || !current) return
  const lineComment = canRun(view, 'lineComment')
  const blockComment = canRun(view, 'blockComment')
  const previous = commandContext.value
  if (
    previous?.tab !== current ||
    previous.lineComment !== lineComment ||
    previous.blockComment !== blockComment
  )
    commandContext.value = { tab: current, lineComment, blockComment }
}
function commandAvailable(id) {
  const context = commandContext.value
  if (!context || context.tab !== props.tab) return false
  return id === 'lineComment' || id === 'blockComment' ? context[id] : canRun(view, id)
}
const owner = Symbol('editor')
let restoringScroll = false
let restoreTarget
const restoreViewport = EditorView.scrollHandler.of((editor, range) => {
  if (range !== restoreTarget?.range) return false
  const block = editor.lineBlockAt(range.head)
  editor.scrollDOM.scrollTop = block.top + restoreTarget.offset
  editor.scrollDOM.scrollLeft = restoreTarget.left
  restoringScroll = false
  return true
})
let replayingHistory = false
function rememberTransaction(transaction) {
  if (replayingHistory || !current || (!transaction.docChanged && !transaction.selection)) return
  let state = current.documentHistory
  if (!state) return
  if (!state.selection.eq(transaction.startState.selection))
    state = state.update({
      selection: transaction.startState.selection,
      annotations: Transaction.addToHistory.of(false),
    }).state
  const annotations = []
  for (const type of [
    Transaction.userEvent,
    Transaction.time,
    Transaction.addToHistory,
    isolateHistory,
  ]) {
    const value = transaction.annotation(type)
    if (value !== undefined) annotations.push(type.of(value))
  }
  if (transaction.docChanged && current.historyGroup !== props.group.id) {
    annotations.push(isolateHistory.of('before'))
    current.historyGroup = props.group.id
  }
  current.documentHistory = markRaw(
    state.update({
      changes: transaction.changes,
      selection: transaction.selection,
      annotations,
    }).state,
  )
}
function runHistory(command) {
  if (!current?.documentHistory || current.readOnly || !view) return false
  return command({
    state: current.documentHistory,
    dispatch(transaction) {
      replayingHistory = true
      try {
        view.dispatch({
          changes: transaction.changes,
          selection: transaction.newSelection,
          scrollIntoView: true,
        })
        current.documentHistory = markRaw(transaction.state)
      } finally {
        replayingHistory = false
      }
    },
  })
}
const documentHistoryKeys = historyKeymap
  .filter((binding) => binding.run !== undo && binding.run !== redo)
  .map((binding) => ({ ...binding, run: () => runHistory(binding.run) }))
const historyEvents = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event) {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey)
      )
        return false
      const letter = event.key.toLowerCase()
      if (letter !== 'z' && (letter !== 'y' || event.shiftKey)) return false
      runHistory(letter === 'y' || event.shiftKey ? redo : undo)
      return true
    },
    beforeinput(event) {
      if (!['historyUndo', 'historyRedo'].includes(event.inputType)) return false
      runHistory(event.inputType === 'historyUndo' ? undo : redo)
      return true
    },
  }),
)
function javascriptLanguage(tab) {
  return import('@codemirror/lang-javascript').then((module) =>
    module.javascript(javascriptDialect(tab.language, tab.path)),
  )
}
function languageKey(tab) {
  if (tab.language === 'text') return 'text:' + (tab.path || tab.name)
  if (tab.language === 'javascript' || tab.language === 'typescript') {
    return tab.language + (javascriptDialect(tab.language, tab.path).jsx ? ':jsx' : '')
  }
  return tab.language
}
const langs = {
  c: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  cpp: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  rust: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  javascript: javascriptLanguage,
  typescript: javascriptLanguage,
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
  return [
    props.lineNumbers ? lineNumbers() : [],
    props.wrap ? EditorView.lineWrapping : [],
    editingGuides(props.showWhitespace, props.showRuler, props.rulerColumn),
  ]
}
function updateMinimap() {
  if (!view || !props.showMinimap) return
  const { doc } = view.state
  minimapDoc.value = doc
  const top = view.scrollDOM.scrollTop
  const from = doc.lineAt(view.lineBlockAtHeight(top).from).number
  const to = doc.lineAt(view.lineBlockAtHeight(top + view.scrollDOM.clientHeight).from).number
  if (minimapRange.value[0] !== from || minimapRange.value[1] !== to)
    minimapRange.value = [from, to]
}
function revealFromMinimap(line) {
  if (!view) return
  const { doc } = view.state
  view.dispatch({ effects: EditorView.scrollIntoView(doc.line(Math.min(doc.lines, line)).from, { y: 'center' }) })
}
function rememberScroll() {
  updateMinimap()
  if (!current || !view || restoringScroll || !props.group.ids.includes(current.id)) return
  const previous = props.group.views[current.id] || {}
  const { scrollTop, scrollLeft } = view.scrollDOM
  if (scrollTop === previous.scrollTop && scrollLeft === previous.scrollLeft) return
  const block = view.lineBlockAtHeight(scrollTop)
  props.group.views[current.id] = {
    ...previous,
    scrollTop,
    scrollLeft,
    scrollAnchor: block.from,
    scrollOffset: scrollTop - block.top,
  }
  emit('view-change')
}
function report() {
  if (!view || !current) return
  const { anchor, head } = view.state.selection.main
  const previous = props.group.views[current.id] || {}
  if (previous.anchor !== anchor || previous.head !== head) {
    props.group.views[current.id] = { ...previous, anchor, head }
    emit('view-change')
  }
  const line = view.state.doc.lineAt(head)
  emit('position', { line: line.number, column: head - line.from + 1 })
}
function dispatchTransactions(transactions, editor) {
  editor.update(transactions)
  if (!current || !slot) return
  for (const transaction of transactions) rememberTransaction(transaction)
  if (transactions.some((transaction) => transaction.scrollIntoView || transaction.selection)) {
    restoringScroll = false
    restoreTarget = null
  }
  slot.state = editor.state
  const changes = transactions.filter((transaction) => transaction.docChanged)
  if (changes.length) {
    current.state = markRaw(editor.state)
    current.dirty = current.missing || current.conflict || !editor.state.doc.eq(current.baseline)
    for (const other of current.editors.values()) {
      if (other === slot || other.revision !== current.fileRevision) continue
      for (const transaction of changes) {
        const mapped = other.state.update({
          changes: transaction.changes,
          annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
        })
        other.state = mapped.state
        if (other.apply) other.apply(mapped)
      }
    }
    emit('changed', current)
  }
  if (
    changes.length ||
    transactions.some((transaction) => transaction.selection || transaction.reconfigured)
  )
    updateCommandContext()
  if (changes.length || transactions.some((transaction) => transaction.selection)) report()
}
function show(tab) {
  if (!view || !tab) return
  if (current && current !== tab) rememberScroll()
  if (slot) slot.apply = null
  current = tab
  let cached = tab.editors.get(props.group.id)
  if (!cached || cached.owner !== owner || cached.revision !== tab.fileRevision) {
    const doc = tab.state?.doc ?? Text.of(tab.text.split('\n'))
    const memo = props.group.views[tab.id] || {}
    const bound = (value) => Math.max(0, Math.min(doc.length, Number(value) || 0))
    const state = EditorState.create({
      doc,
      selection: EditorSelection.single(bound(memo.anchor), bound(memo.head)),
      extensions: [
        display.of(editorDisplay()),
        EditorView.updateListener.of((update) => {
          if (update.viewportChanged || update.geometryChanged || update.docChanged) updateMinimap()
        }),
        foldControls,
        fileSearch,
        historyEvents,
        vimBindings.of(props.vimMode && vimExtension ? vimExtension : noVim),
        editingKeys,
        restoreViewport,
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
        tab.readOnly ? EditorState.changeFilter.of(() => false) : [],
        EditorView.editable.of(!tab.readOnly),
        EditorState.phrases.of(phrases),
        EditorView.contentAttributes.of({ 'aria-label': '代码编辑区', spellcheck: 'false' }),
        keymap.of([indentWithTab, ...defaultKeymap, ...documentHistoryKeys, ...searchKeymap]),
      ],
    })
    cached = { owner, revision: tab.fileRevision, state, language: null, apply: null }
    tab.editors.set(props.group.id, cached)
    if (!tab.state) {
      tab.documentHistory =
        tab.pendingHistory ??
        markRaw(
          EditorState.create({
            doc,
            selection: state.selection,
            extensions: [history(), EditorState.allowMultipleSelections.of(true)],
          }),
        )
      tab.pendingHistory = null
      tab.state = markRaw(state)
      tab.baseline =
        tab.baselineText == null ? markRaw(doc) : markRaw(Text.of(tab.baselineText.split('\n')))
      tab.baselineText = null
      tab.text = ''
    }
  }
  slot = cached
  slot.apply = (transaction) => {
    view.update([transaction])
    report()
  }
  const memo = props.group.views[tab.id] || {}
  restoringScroll = true
  view.setState(slot.state)
  updateMinimap()
  view.dispatch({
    effects: [appearance.reconfigure(theme()), display.reconfigure(editorDisplay())],
  })
  function restore(anchor, offset) {
    const range = EditorSelection.cursor(Math.min(view.state.doc.length, Math.max(0, anchor)))
    restoreTarget = { range, offset, left: memo.scrollLeft || 0 }
    // Initial height estimates can differ from the measured font. Anchor to a document line.
    view.dispatch({ effects: EditorView.scrollIntoView(range, { y: 'start' }) })
  }
  if (Number.isFinite(memo.scrollAnchor) || !memo.scrollTop) {
    restore(memo.scrollAnchor || 0, memo.scrollOffset || 0)
  } else {
    view.requestMeasure({
      read: (editor) => editor.lineBlockAtHeight(memo.scrollTop),
      write: (block) =>
        queueMicrotask(() => {
          if (restoringScroll && current === tab && slot === cached)
            restore(block.from, memo.scrollTop - block.top)
        }),
    })
  }
  loadLanguage()
  syncVim()
  updateCommandContext()
  report()
  if (props.focused) view.focus()
}
function loadLanguage() {
  const tab = current
  if (!slot || !tab) return
  const key = languageKey(tab)
  if (slot.language === key) return
  const name = tab.language
  const entry = slot
  const loader = langs[name]
  const apply = (extension) => {
    if (current !== tab || slot !== entry || languageKey(tab) !== key) return
    view.dispatch({ effects: language.reconfigure([extension, commentFallback(tab)]) })
    entry.language = key
  }
  if (loader)
    loader(tab)
      .then(apply)
      .catch((error) => emit('error', '加载语法着色失败。' + error.message))
  else apply([])
}
function currentMatch(doc, row, position, match) {
  const length = match.matchLength ?? match.matched.length
  if (position + length > row.to) return false
  if (doc.sliceString(position, position + match.matched.length) !== match.matched) return false
  if (!length) {
    const { before, after } = match
    const from = position - before.length
    const to = position + after.length
    return (
      from >= row.from &&
      to <= row.to &&
      (before.length > 0 || position === row.from) &&
      (after.length > 0 || position === row.to) &&
      doc.sliceString(from, position) === before &&
      doc.sliceString(position, to) === after
    )
  }
  if (length === match.matched.length) return true
  if (!Number.isInteger(match.matchHash)) return false
  // The backend sends only a preview for long matches. Hash the same UTF-16 units without copying the full range.
  let hash = 2166136261
  for (const chunk of doc.iterRange(position, position + length)) {
    for (let index = 0; index < chunk.length; index++)
      hash = Math.imul(hash ^ chunk.charCodeAt(index), 16777619)
  }
  return hash >>> 0 === match.matchHash
}
function jump(line, column, match) {
  if (!view) return
  const doc = view.state.doc
  const row = doc.line(Math.min(Math.max(1, line + 1), doc.lines))
  const pos = Math.min(row.to, row.from + Math.max(0, column))
  if (
    match &&
    (line !== row.number - 1 || column !== pos - row.from || !currentMatch(doc, row, pos, match))
  ) {
    emit('error', '文件内容已变化，请重新搜索。')
    return
  }
  const length = match ? (match.matchLength ?? match.matched.length) : 0
  view.dispatch({
    selection: { anchor: pos + length, head: pos },
    effects: EditorView.scrollIntoView(pos, { y: 'center' }),
  })
  view.focus()
  report()
}
watch(
  () => props.tab?.fileRevision,
  () => {
    if (view && current === props.tab && slot?.revision !== current.fileRevision) show(props.tab)
  },
)
onMounted(() => {
  view = new EditorView({ parent: host.value, dispatchTransactions })
  view.scrollDOM.addEventListener('scroll', rememberScroll, { passive: true })
  show(props.tab)
})
watch(
  () => props.tab,
  (tab) => show(tab),
  { flush: 'post' },
)
watch([() => props.tab?.language, () => props.tab?.path], loadLanguage)
watch(
  () => [
    props.dark,
    props.lineNumbers,
    props.wrap,
    props.showWhitespace,
    props.showRuler,
    props.rulerColumn,
  ],
  () => {
    if (view)
      view.dispatch({
        effects: [appearance.reconfigure(theme()), display.reconfigure(editorDisplay())],
      })
  },
)
watch(() => props.vimMode, syncVim)
watch(() => props.showMinimap, updateMinimap, { flush: 'post' })
watch(() => props.fontFamily, () => view?.requestMeasure(), { flush: 'post' })
onBeforeUnmount(() => {
  rememberScroll()
  if (slot) slot.apply = null
  current = null
  view?.scrollDOM.removeEventListener('scroll', rememberScroll)
  view?.destroy()
  view = null
})
defineExpose({
  focus: () => view?.focus(),
  jump,
  canRunCommand: commandAvailable,
  runCommand(id) {
    view?.focus()
    return view ? runEditingCommand(view, id) : false
  },
  listSnippets: () =>
    snippetsFor(props.tab).map(({ id, label, detail }) => ({ id, label, detail })),
  insertSnippet: (id) => applySnippet(view, current, id),
  find: () => view && openSearchPanel(view),
  replace: () => view && openReplacePanel(view),
  undo: () => runHistory(undo),
  redo: () => runHistory(redo),
})
</script>
<template>
  <div class="code-editor">
    <div :id="'code-host-' + group.id" ref="host" class="code-host" :data-vim-mode="vimState || undefined" />
    <EditorMinimap
      v-if="showMinimap"
      :controls="'code-host-' + group.id"
      :doc="minimapDoc"
      :range="minimapRange"
      :dark="dark"
      @reveal="revealFromMinimap"
    />
  </div>
</template>

<style scoped>
.code-host :deep(.cm-content.cm-chert-ruler) {
  background-image: linear-gradient(var(--line), var(--line));
  background-repeat: no-repeat;
  background-position: var(--chert-ruler-x) top;
  background-size: 1px 100%;
}
.code-host :deep(.cm-snippetField) {
  background-color: var(--selected);
  border-radius: 2px;
}
.code-host :deep(.cm-highlightSpace) {
  background-image: radial-gradient(circle at 50% 55%, var(--muted) 0.7px, transparent 1px);
}
</style>
