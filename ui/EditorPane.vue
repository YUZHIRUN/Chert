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
  Decoration,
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
  syntaxTree,
  ensureSyntaxTree,
  language as editorLanguage,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  foldGutter,
} from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { fileSearch, openReplacePanel } from './FileFind'
import { javascriptDialect } from './javascriptDialect.js'
import { semanticMarks, showSemanticMarks } from './clangdTokens.js'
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
  viewId: String,
  mountMerge: Function,
  contentLabel: { type: String, default: '代码编辑区' },
  focused: Boolean,
  dark: Boolean,
  lineNumbers: Boolean,
  wrap: Boolean,
  vimMode: Boolean,
  showWhitespace: Boolean,
  showMinimap: Boolean,
  cppHighlighting: Boolean,
  semantic: Object,
  fontFamily: String,
  showRuler: Boolean,
  rulerColumn: { type: Number, default: 80 },
})
const emit = defineEmits(['position', 'changed', 'view-change', 'error', 'vim-status', 'vim-save'])
const host = ref(null)
const minimapSyntax = shallowRef(null)
const minimapCppSyntax = shallowRef(null)
const minimapRange = ref([1, 1])
const minimapParseLimit = 320_000
let minimapIdle = 0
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
const slotKey = props.viewId ? props.group.id + '/' + props.viewId : props.group.id
const viewId = (tab) => props.viewId || tab.id
let destroyMerge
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
  if (transaction.docChanged && current.historyGroup !== slotKey) {
    annotations.push(isolateHistory.of('before'))
    current.historyGroup = slotKey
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
function isCpp(languageName) {
  return languageName === 'c' || languageName === 'cpp'
}
function languageKey(tab) {
  if (isCpp(tab.language) && props.cppHighlighting) return tab.language + ':tree-sitter'
  if (tab.language === 'text') return 'text:' + (tab.path || tab.name)
  if (tab.language === 'javascript' || tab.language === 'typescript') {
    return tab.language + (javascriptDialect(tab.language, tab.path).jsx ? ':jsx' : '')
  }
  return tab.language
}
const loadCpp = () => import('@codemirror/lang-cpp').then(({ cpp }) => cpp())
const langs = {
  c: loadCpp,
  cpp: loadCpp,
  rust: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  javascript: javascriptLanguage,
  typescript: javascriptLanguage,
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
}
const ink = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword],
    color: 'var(--syntax-key)',
    fontWeight: '600',
  },
  { tag: tags.modifier, color: 'var(--syntax-key)', fontWeight: '600', fontStyle: 'italic' },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
    color: 'var(--syntax-type)',
    fontWeight: 'var(--code-symbol-weight)',
  },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], color: 'var(--syntax-member)' },
  { tag: tags.processingInstruction, color: 'var(--syntax-directive)' },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.function(tags.definition(tags.variableName)),
      tags.macroName,
    ],
    color: 'var(--syntax-fn)',
    fontWeight: 'var(--code-symbol-weight)',
  },
  {
    tag: [tags.string, tags.character, tags.regexp, tags.attributeValue, tags.escape],
    color: 'var(--syntax-str)',
  },
  {
    tag: [tags.number, tags.bool, tags.atom, tags.null, tags.constant(tags.variableName)],
    color: 'var(--syntax-num)',
  },
  { tag: tags.meta, color: 'var(--syntax-comment)' },
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: tags.operator, color: 'var(--syntax-operator)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket], color: 'var(--syntax-punctuation)' },
  { tag: tags.heading, color: 'var(--syntax-type)', fontWeight: '650' },
  { tag: [tags.link, tags.url], color: 'var(--syntax-type)' },
  { tag: tags.monospace, color: 'var(--syntax-str)' },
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
  return [
    EditorView.theme({}, { dark: props.dark }),
    isCpp(current?.language) ? [] : syntaxHighlighting(ink),
  ]
}
function editorDisplay() {
  return [
    props.lineNumbers ? lineNumbers() : [],
    props.wrap ? EditorView.lineWrapping : [],
    editingGuides(props.showWhitespace, props.showRuler, props.rulerColumn),
  ]
}
function cancelMinimapParse() {
  cancelIdleCallback(minimapIdle)
  minimapIdle = 0
}
function updateMinimapSyntax() {
  if (!view || !props.showMinimap) return
  const { state } = view
  const { doc, tabSize } = state
  const activeLanguage = state.facet(editorLanguage)
  const currentTree = syntaxTree(state)
  const previous = minimapSyntax.value
  const cpp = isCpp(current?.language)
  const sameSource =
    previous?.doc === doc &&
    previous.activeLanguage === activeLanguage &&
    previous.cpp === cpp
  if (!sameSource) cancelMinimapParse()
  const tree = sameSource && previous.tree.length > currentTree.length ? previous.tree : currentTree
  const target = Math.min(doc.length, minimapParseLimit)
  if (!sameSource || tree !== previous.tree || tabSize !== previous.tabSize)
    minimapSyntax.value = { doc, tabSize, activeLanguage, tree, target, cpp }

  if (!activeLanguage || tree.length >= target || minimapIdle || cpp) return

  // Advance CodeMirror's own parse in short idle slices when the minimap needs
  // lines beyond the editor viewport. Very large files keep a plain overview there.
  function advance() {
    minimapIdle = 0
    const liveState = view?.state
    if (!liveState || liveState.doc !== doc || liveState.facet(editorLanguage) !== activeLanguage)
      return
    const parsed = ensureSyntaxTree(liveState, target, 5)
    if (parsed) {
      const snapshot = minimapSyntax.value
      if (parsed.length >= snapshot.tree.length && parsed !== snapshot.tree)
        minimapSyntax.value = { ...snapshot, tree: parsed }
    } else {
      minimapIdle = requestIdleCallback(advance)
    }
  }
  minimapIdle = requestIdleCallback(advance)
}
function updateMinimap() {
  if (!view || !props.showMinimap) return
  const { doc } = view.state
  const top = view.scrollDOM.scrollTop
  const from = doc.lineAt(view.lineBlockAtHeight(top).from).number
  const to = doc.lineAt(view.lineBlockAtHeight(top + view.scrollDOM.clientHeight).from).number
  if (minimapRange.value[0] !== from || minimapRange.value[1] !== to)
    minimapRange.value = [from, to]
}
function revealFromMinimap(line) {
  if (!view) return
  const { doc } = view.state
  view.dispatch({
    effects: EditorView.scrollIntoView(doc.line(Math.min(doc.lines, line)).from, { y: 'center' }),
  })
}
function rememberScroll() {
  updateMinimap()
  if (!current || !view || restoringScroll || !props.group.ids.includes(current.id)) return
  const previous = props.group.views[viewId(current)] || {}
  const { scrollTop, scrollLeft } = view.scrollDOM
  if (scrollTop === previous.scrollTop && scrollLeft === previous.scrollLeft) return
  const block = view.lineBlockAtHeight(scrollTop)
  props.group.views[viewId(current)] = {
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
  const previous = props.group.views[viewId(current)] || {}
  if (previous.anchor !== anchor || previous.head !== head) {
    props.group.views[viewId(current)] = { ...previous, anchor, head }
    emit('view-change')
  }
  const line = view.state.doc.lineAt(head)
  emit('position', { line: line.number, column: head - line.from + 1 })
}
function dispatchTransactions(transactions, editor) {
  editor.update(transactions)
  recordTransactions(transactions, editor)
}
function recordTransactions(transactions, editor) {
  if (!current || !slot) return
  transactions = transactions.filter((transaction) => !transaction.annotation(Transaction.remote))
  slot.state = editor.state
  if (!transactions.length) return
  for (const transaction of transactions) rememberTransaction(transaction)
  if (transactions.some((transaction) => transaction.scrollIntoView || transaction.selection)) {
    restoringScroll = false
    restoreTarget = null
  }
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
  if (!tab) return
  if (current && current !== tab) rememberScroll()
  if (slot) slot.apply = null
  if (destroyMerge) {
    view.scrollDOM.removeEventListener('scroll', rememberScroll)
    destroyMerge()
    destroyMerge = null
    view = null
  }
  current = tab
  minimapCppSyntax.value = null
  let cached = tab.editors.get(slotKey)
  if (props.mountMerge || !cached || cached.owner !== owner || cached.revision !== tab.fileRevision) {
    const doc = tab.state?.doc ?? Text.of(tab.text.split('\n'))
    const memo = props.group.views[viewId(tab)] || {}
    const bound = (value) => Math.max(0, Math.min(doc.length, Number(value) || 0))
    const config = {
      doc,
      selection: EditorSelection.single(bound(memo.anchor), bound(memo.head)),
      extensions: [
        display.of(editorDisplay()),
        EditorView.updateListener.of((update) => {
          if (props.mountMerge && update.view === view && update.transactions.length)
            recordTransactions(update.transactions, view)
          if (update.viewportChanged || update.geometryChanged || update.docChanged) updateMinimap()
          if (
            update.docChanged ||
            syntaxTree(update.startState) !== syntaxTree(update.state) ||
            update.startState.facet(editorLanguage) !== update.state.facet(editorLanguage)
          )
            queueMicrotask(() => {
              if (update.view !== view) return
              applySemanticMarks()
              updateMinimapSyntax()
            })
        }),
        foldControls,
        semanticMarks,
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
        language.of([]),
        appearance.of(theme()),
        EditorState.readOnly.of(tab.readOnly),
        tab.readOnly ? EditorState.changeFilter.of(() => false) : [],
        EditorView.editable.of(!tab.readOnly),
        EditorState.phrases.of(phrases),
        EditorView.contentAttributes.of({
          'aria-label': props.contentLabel,
          spellcheck: 'false',
        }),
        keymap.of([indentWithTab, ...defaultKeymap, ...documentHistoryKeys, ...searchKeymap]),
      ],
    }
    let state
    if (props.mountMerge) {
      const mounted = props.mountMerge(config, host.value)
      view = mounted.view
      destroyMerge = mounted.destroy
      view.scrollDOM.addEventListener('scroll', rememberScroll, { passive: true })
      state = view.state
    } else state = EditorState.create(config)
    cached = { owner, revision: tab.fileRevision, state, language: null, apply: null }
    tab.editors.set(slotKey, cached)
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
    if (props.mountMerge) view.dispatch(transaction)
    else view.update([transaction])
    report()
  }
  const memo = props.group.views[viewId(tab)] || {}
  restoringScroll = true
  if (!props.mountMerge) view.setState(slot.state)
  updateMinimapSyntax()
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
  const isCurrent = () => view && current === tab && slot === entry && languageKey(tab) === key
  const configure = (extension) => {
    view.dispatch({
      effects: [
        language.reconfigure([extension, commentFallback(tab)]),
        appearance.reconfigure(theme()),
      ],
    })
    updateMinimapSyntax()
  }
  const apply = async (extension) => {
    if (!isCurrent()) return
    configure(extension)
    if (!props.cppHighlighting || !isCpp(name)) {
      entry.language = key
      return
    }
    const fallback = (error) => {
      if (!isCurrent()) return
      minimapCppSyntax.value = null
      configure(extension)
      entry.language = key
      emit('error', '基础语法着色暂不可用。' + error.message)
    }
    try {
      const { cppTreeSitter } = await import('./cppTreeSitter.js')
      if (!isCurrent()) return
      configure([
        extension,
        cppTreeSitter(
          name,
          (doc) =>
            props.showMinimap ? doc.lineAt(Math.min(doc.length, minimapParseLimit)).number : 0,
          (snapshot) => {
            minimapCppSyntax.value = snapshot
          },
          fallback,
        ),
      ])
      entry.language = key
    } catch (error) {
      fallback(error)
    }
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
  if (!props.mountMerge) {
    view = new EditorView({ parent: host.value, dispatchTransactions })
    view.scrollDOM.addEventListener('scroll', rememberScroll, { passive: true })
  }
  show(props.tab)
})
watch(
  () => props.tab,
  (tab) => show(tab),
  { flush: 'post' },
)
function applySemanticMarks() {
  if (!view || !current) return
  const packet = props.semantic
  if (props.cppHighlighting && packet && packet.doc !== view.state.doc) return
  const marks = props.cppHighlighting ? packet?.ranges ?? Decoration.none : Decoration.none
  if (view.state.field(semanticMarks) !== marks)
    view.dispatch({ effects: showSemanticMarks.of(marks) })
}
watch([() => props.semantic, () => props.cppHighlighting], applySemanticMarks, { flush: 'post' })
watch([() => props.tab?.language, () => props.tab?.path, () => props.cppHighlighting], loadLanguage)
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
    if (!view) return
    view.dispatch({
      effects: [appearance.reconfigure(theme()), display.reconfigure(editorDisplay())],
    })
    updateMinimapSyntax()
  },
)
watch(() => props.vimMode, syncVim)
watch(
  () => props.showMinimap,
  (visible) => {
    if (visible) {
      updateMinimapSyntax()
      updateMinimap()
      if (props.cppHighlighting && isCpp(current?.language)) view?.dispatch({})
    } else {
      cancelMinimapParse()
      minimapSyntax.value = null
    }
  },
  { flush: 'post' },
)
watch(
  () => props.fontFamily,
  () => view?.requestMeasure(),
  { flush: 'post' },
)
onBeforeUnmount(() => {
  cancelMinimapParse()
  rememberScroll()
  if (slot) slot.apply = null
  if (props.mountMerge) current?.editors.delete(slotKey)
  current = null
  view?.scrollDOM.removeEventListener('scroll', rememberScroll)
  if (destroyMerge) destroyMerge()
  else view?.destroy()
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
  <div class="code-editor" :class="{ 'dark-code': dark }">
    <div
      :id="'code-host-' + group.id"
      ref="host"
      class="code-host"
      :data-vim-mode="vimState || undefined"
    />
    <EditorMinimap
      v-if="showMinimap"
      :controls="'code-host-' + group.id"
      :syntax="minimapSyntax"
      :cpp-syntax="cppHighlighting ? minimapCppSyntax : undefined"
      :semantic="cppHighlighting ? semantic : undefined"
      :highlighter="ink"
      :range="minimapRange"
      :dark="dark"
      @reveal="revealFromMinimap"
    />
  </div>
</template>

<style scoped>
.code-editor {
  --code-canvas: #ffffff;
  --code-ink: #171e2a;
  --code-gutter: #57647a;
  --code-gutter-surface: #f5f8fc;
  --code-symbol-weight: 600;
  --code-line: #eef4fc;
  --code-edge: #dce4ee;
  --code-selection: #dceaff;
  --code-selection-edge: #9fbce0;
  --syntax-key: #a40043;
  --syntax-directive: #773296;
  --syntax-type: #0046a6;
  --syntax-macro: #92400c;
  --syntax-fn: #005b36;
  --syntax-str: #52620b;
  --syntax-num: #6123b5;
  --syntax-comment: #556171;
  --syntax-doc-tag: #146353;
  --syntax-member: #37475f;
  --syntax-parameter: #7b336c;
  --syntax-operator: #81364d;
  --syntax-punctuation: #4b5667;
  --indent-guide: #cad5e4;
  --syntax-bracket-1: #a32b6a;
  --syntax-bracket-2: #0f687c;
  --syntax-bracket-3: #7b5812;
  --syntax-bracket-4: #38662b;
  --syntax-bracket-5: #355e96;
  --syntax-bracket-6: #674692;
  background: var(--code-canvas);
}
.dark-code {
  --code-canvas: #1c2127;
  --code-ink: #dce4ec;
  --code-gutter: #8492a0;
  --code-gutter-surface: var(--code-canvas);
  --code-symbol-weight: 400;
  --code-line: #272f38;
  --code-edge: #303a46;
  --code-selection: #354856;
  --code-selection-edge: #526777;
  --syntax-key: #ff6e97;
  --syntax-directive: #ff759b;
  --syntax-type: #63e2eb;
  --syntax-macro: #58dbf7;
  --syntax-fn: #93e690;
  --syntax-str: #d6c99e;
  --syntax-num: #c39bff;
  --syntax-comment: #8d99a5;
  --syntax-doc-tag: #a1ad98;
  --syntax-member: #a9c2ce;
  --syntax-parameter: #d9a990;
  --syntax-operator: #ff87a5;
  --syntax-punctuation: #bac4cf;
  --indent-guide: #39434e;
  --syntax-bracket-1: #dc9aaf;
  --syntax-bracket-2: #86c5d8;
  --syntax-bracket-3: #c9b884;
  --syntax-bracket-4: #8fc6a0;
  --syntax-bracket-5: #99b8e5;
  --syntax-bracket-6: #b9a6e0;
}
.code-editor :deep(.cm-editor) {
  color: var(--code-ink);
}
.code-editor :deep(.cm-gutters) {
  background: var(--code-gutter-surface);
}
.code-editor :deep(.cm-editor .cm-lineNumbers .cm-gutterElement) {
  color: var(--code-gutter);
}
.code-editor :deep(.cm-editor .cm-lineNumbers .cm-activeLineGutter) {
  color: var(--code-ink);
}
.code-editor :deep(.cm-editor .cm-activeLine) {
  background: var(--code-line);
}
/* CodeMirror draws the selection below line backgrounds. */
.code-editor :deep(.cm-scroller:has(> .cm-selectionLayer .cm-selectionBackground) .cm-activeLine) {
  background-color: transparent;
}
.code-editor :deep(.cm-editor .cm-selectionBackground) {
  background: var(--code-selection) !important;
  box-shadow: inset 0 -1px var(--code-selection-edge);
}
.code-editor :deep(.cpp-ink-key),
.code-editor :deep(.cpp-ink-modifier) {
  color: var(--syntax-key);
}
.code-editor :deep(.cpp-ink-parameter) {
  color: var(--syntax-parameter);
}
.code-editor :deep(.cpp-ink-member) {
  color: var(--syntax-member);
}
.code-editor :deep(.cpp-ink-macro) {
  color: var(--syntax-macro);
}
.code-editor :deep(.cpp-ink-type) {
  color: var(--syntax-type);
}
.code-editor :deep(.cpp-ink-call) {
  color: var(--syntax-fn);
}
.code-editor :deep(.cpp-ink-directive) {
  color: var(--syntax-directive);
}
.code-editor :deep(.cpp-ink-operator) {
  color: var(--syntax-operator);
}
.code-editor :deep(.cpp-ink-number) {
  color: var(--syntax-num);
}
.code-editor :deep(.cpp-ink-punctuation) {
  color: var(--syntax-punctuation, var(--text));
}
.code-editor :deep(.cpp-ink-bracket-1) {
  color: var(--syntax-bracket-1);
}
.code-editor :deep(.cpp-ink-bracket-2) {
  color: var(--syntax-bracket-2);
}
.code-editor :deep(.cpp-ink-bracket-3) {
  color: var(--syntax-bracket-3);
}
.code-editor :deep(.cpp-ink-bracket-4) {
  color: var(--syntax-bracket-4);
}
.code-editor :deep(.cpp-ink-bracket-5) {
  color: var(--syntax-bracket-5);
}
.code-editor :deep(.cpp-ink-bracket-6) {
  color: var(--syntax-bracket-6);
}
.code-editor :deep(.cpp-ink-string) {
  color: var(--syntax-str);
}
.code-editor :deep(.cpp-ink-comment),
.code-editor :deep(.cpp-ink-doc-tag) {
  color: var(--syntax-comment);
}
.code-editor :deep(.cpp-ink-doc-tag) {
  color: var(--syntax-doc-tag);
}
.code-editor :deep(.cpp-ink-text) {
  color: var(--code-ink, var(--text));
}
.code-editor :deep(.cpp-semantic-token .cpp-syntax-token) {
  color: inherit;
}
.code-editor :deep(.editor-minimap) {
  background: var(--code-canvas);
  border-inline-start-color: var(--code-edge);
}
.code-host :deep(.cm-chert-indent) {
  position: relative;
}
.code-host :deep(.cm-chert-indent::before) {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 8px;
  inline-size: var(--chert-indent-end);
  background: repeating-linear-gradient(
    to right,
    var(--indent-guide) 0 1px,
    transparent 1px var(--chert-indent-width)
  );
  pointer-events: none;
}
.code-host :deep(.cm-lineWrapping .cm-chert-indent::before) {
  inset-block-end: auto;
  block-size: var(--code-line-height);
}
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
