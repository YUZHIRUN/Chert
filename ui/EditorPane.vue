<script setup>
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch, markRaw } from 'vue'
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
import { closeBrackets, closeBracketsKeymap, closeCompletion } from '@codemirror/autocomplete'
import { searchKeymap, openSearchPanel } from '@codemirror/search'
import {
  syntaxHighlighting,
  syntaxTree,
  ensureSyntaxTree,
  language as editorLanguage,
  bracketMatching,
  indentOnInput,
  indentUnit,
  foldGutter,
} from '@codemirror/language'
import { fileSearch, openReplacePanel } from './FileFind'
import { definitionLinks } from './editorDefinitionLinks.js'
import { inlayHints } from './editorInlayHints.js'
import { cppAssist } from './editorCppAssist.js'
import { javascriptDialect } from './javascriptDialect.js'
import { languageState, syntaxVersion } from './languagePackages.js'
import { usesWorker } from '../desktop/languages.ts'
import { ink, isCpp, loadSyntaxLanguage } from './editorSyntax.js'
import { semanticMarks, showSemanticMarks, withInactiveRegions } from './clangdTokens.js'
import { severityNames, severityLabels } from './diagnosticLevels.js'
import { diagnosticDecorations, diagnosticHover, diagnosticMarks, diagnosticsAt, showDiagnosticMarks } from './editorDiagnostics.js'
import EditorMinimap from './EditorMinimap.vue'
import {
  canRun,
  runEditingCommand,
  editingKeys,
  editingGuides,
  fileIndentWidth,
  commentFallback,
  snippetsFor,
  applySnippet,
  editorContextEvents,
} from './editorEditing.js'

const props = defineProps({
  tab: Object,
  group: Object,
  viewId: String,
  mountMerge: Function,
  conflictDecorations: Array,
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
  inactiveRegions: Array,
  dimInactiveCode: { type: Boolean, default: true },
  diagnostic: Object,
  diagnosticFixes: Function,
  indentation: Object,
  diagnosticOverview: Boolean,
  definitionEnabled: Boolean,
  findDefinition: Function,
  hoverSymbol: Function,
  cppAssistEnabled: Boolean,
  tailwindEnabled: Boolean,
  completeCpp: Function,
  signatureCpp: Function,
  hintCpp: Function,
  typeHints: Boolean,
  parameterHints: Boolean,
  fontFamily: String,
  fontSize: Number,
  showRuler: Boolean,
  rulerColumn: { type: Number, default: 80 },
})
const emit = defineEmits(['position', 'changed', 'view-change', 'error', 'vim-status', 'vim-save', 'context', 'definition'])
const host = ref(null)
const minimapSyntax = shallowRef(null)
const minimapCppSyntax = shallowRef(null)
const minimapRange = ref([1, 1])
const diagnosticTicks = computed(() => {
  const byLine = new Map()
  for (const item of props.diagnostic?.items ?? []) {
    const previous = byLine.get(item.line)
    if (!previous || item.severity < previous.severity) byLine.set(item.line, item)
  }
  return [...byLine.values()]
})
const minimapParseLimit = 320_000
let minimapIdle = 0
const language = new Compartment(),
  appearance = new Compartment(),
  display = new Compartment(),
  vimBindings = new Compartment(),
  conflictDisplay = new Compartment(),
  cppAssistance = new Compartment()
const noAssistance = []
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
const definitionNavigation = definitionLinks({
  enabled: () => !!props.findDefinition && props.definitionEnabled && current === props.tab,
  find: (position) => props.findDefinition(current, position),
  hover: (position) => {
    const doc = view?.state.doc
    if (!doc || diagnosticsAt(doc, props.diagnostic, doc.line(position.line).from + position.column - 1).length)
      return null
    return props.hoverSymbol?.(current, position)
  },
  navigate: (position, pending) => emit('definition', position, pending),
})
const assist = cppAssist({
  tailwindPath: () => props.tailwindEnabled && current === props.tab && current?.path,
  cpp: () => isCpp(current?.language),
  rust: () => current?.language === 'rust',
  markup: () => (usesWorker(current?.language) || current?.language === 'toml') && current.language,
  xmlElements: () => props.semantic?.path === current?.path ? props.semantic?.elements : undefined,
  enabled: () => props.cppAssistEnabled && !!props.completeCpp && !!props.signatureCpp && current === props.tab,
  complete: (position, trigger, header) => props.completeCpp(current, position, trigger, header),
  signature: position => props.signatureCpp(current, position),
  report: message => emit('error', message),
})
let lastHintError
const hintPlugin = inlayHints(doc => {
  const tab = current
  if (!props.cppAssistEnabled || !props.hintCpp || tab !== props.tab || props.semantic?.doc !== doc ||
      props.semantic.error || !(props.typeHints || props.parameterHints)) return
  return {
    types: props.typeHints,
    parameters: props.parameterHints,
    request: (start, end) => props.hintCpp(tab, doc, start, end),
  }
}, error => {
  if (lastHintError === error.message) return
  lastHintError = error.message
  emit('error', error.message)
})
watch([() => props.semantic, () => props.cppAssistEnabled, () => props.typeHints, () => props.parameterHints],
  () => view?.plugin(hintPlugin)?.refresh(), { flush: 'post' })
function updateCppAssist() {
  if (!view || current !== props.tab) return
  const extension = props.cppAssistEnabled || props.tailwindEnabled ? assist : noAssistance
  if (cppAssistance.get(view.state) !== extension) {
    if (extension === noAssistance) closeCompletion(view)
    view.dispatch({ effects: cppAssistance.reconfigure(extension) })
  }
}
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
          userEvent: transaction.annotation(Transaction.userEvent),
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
function languageKey(tab) {
  const version = syntaxVersion(tab.language)
  if (version !== 'base') return tab.language + ':' + version
  if (isCpp(tab.language) && props.cppHighlighting) return tab.language + ':tree-sitter'
  if (tab.language === 'text') return 'text:' + (tab.path || tab.name)
  if (tab.language === 'javascript' || tab.language === 'typescript') {
    return tab.language + (javascriptDialect(tab.language, tab.path).jsx ? ':jsx' : '')
  }
  return tab.language
}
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

// CodeMirror paints selections separately, so native ::selection misses secondary ranges.
const selectedText = Decoration.mark({ class: 'cm-chert-selection' })
const selectionInk = EditorView.outerDecorations.compute(['selection'], ({ selection }) => {
  if (selection.ranges.length === 1 && selection.main.empty) return Decoration.none
  return Decoration.set(selection.ranges.filter(range => !range.empty)
    .map(range => selectedText.range(range.from, range.to)))
})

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
    props.indentation ? [
      fileIndentWidth.of(props.indentation.width),
      EditorState.tabSize.of(props.indentation.width),
      indentUnit.of(props.indentation.tabs ? '\t' : ' '.repeat(props.indentation.width)),
    ] : [],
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
function navigationPosition(tab) {
  if (!view || current !== tab) return null
  const { doc, selection } = view.state
  const cursor = doc.lineAt(selection.main.head)
  return {
    line: cursor.number - 1,
    column: selection.main.head - cursor.from,
    viewport: { top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft },
  }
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
  // A pending completion timer must never run against the next tab's state.
  if (view && current) closeCompletion(view)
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
        EditorView.scrollMargins.of(view => ({
          bottom: parseFloat(getComputedStyle(view.dom).getPropertyValue('--problems-height')) || 0,
        })),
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
        hintPlugin,
        diagnosticMarks,
        diagnosticHover(() => props.diagnostic, () => props.diagnosticFixes),
        definitionNavigation,
        cppAssistance.of(props.cppAssistEnabled || props.tailwindEnabled ? assist : noAssistance),
        fileSearch,
        historyEvents,
        editorContextEvents((event, editor) => emit('context', event, editor)),
        conflictDisplay.of(props.conflictDecorations ?? []),
        vimBindings.of(props.vimMode && vimExtension ? vimExtension : noVim),
        editingKeys,
        restoreViewport,
        EditorState.allowMultipleSelections.of(true),
        drawSelection(),
        selectionInk,
        highlightSpecialChars(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        ...(!tab.readOnly && tab.language && !['markdown', 'text'].includes(tab.language)
          ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : []),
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
  if (!view) {
    view = new EditorView({ parent: host.value, state: slot.state, dispatchTransactions })
    view.scrollDOM.addEventListener('scroll', rememberScroll, { passive: true })
  } else if (!props.mountMerge) view.setState(slot.state)
  updateCppAssist()
  applySemanticMarks()
  applyDiagnosticMarks()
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
  const loading = loadSyntaxLanguage(tab)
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
  if (loading)
    loading.then(apply)
      .catch((error) => {
        if (!isCurrent()) return
        configure([])
        entry.language = null
        emit('error', '加载语法着色失败。' + error.message)
      })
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
function jump(line, column, match, viewport) {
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
    effects: viewport ? [] : EditorView.scrollIntoView(pos, { y: 'center' }),
  })
  view.focus()
  if (viewport) {
    const editor = view
    const tab = current
    // A newly activated file may still have a pending CodeMirror viewport measurement.
    requestAnimationFrame(() => {
      if (view !== editor || current !== tab || editor.state.doc !== doc ||
          editor.state.selection.main.head !== pos) return
      editor.scrollDOM.scrollTop = viewport.top
      editor.scrollDOM.scrollLeft = viewport.left
      rememberScroll()
    })
  }
  report()
}
watch(
  () => props.tab?.fileRevision,
  () => {
    if (view && current === props.tab && slot?.revision !== current.fileRevision) show(props.tab)
  },
)
onMounted(() => show(props.tab))
watch(
  () => props.tab,
  (tab) => show(tab),
  { flush: 'post' },
)
function matchesView(doc) {
  // Formatting applies a change set separately to the tab and each split editor.
  return doc === view.state.doc || (doc && doc === current?.state?.doc && doc.eq(view.state.doc))
}
const editorSemantic = computed(() =>
  props.dimInactiveCode ? withInactiveRegions(props.semantic, props.inactiveRegions) : props.semantic,
)
function applySemanticMarks() {
  if (!view || !current) return
  const packet = editorSemantic.value
  const enabled = usesWorker(current.language) || props.cppHighlighting
  const marks = enabled ? packet?.ranges ?? Decoration.none : Decoration.none
  if (view.state.field(semanticMarks) === marks) return
  if (enabled && packet && !matchesView(packet.doc)) return
  view.dispatch({ effects: showSemanticMarks.of(marks) })
}
watch([editorSemantic, () => props.cppHighlighting], applySemanticMarks, { flush: 'post' })
function applyDiagnosticMarks() {
  if (!view || !current) return
  const packet = props.diagnostic
  const marks = matchesView(packet?.doc)
    ? diagnosticDecorations(view.state.doc, packet.items)
    : Decoration.none
  if (view.state.field(diagnosticMarks) !== marks)
    view.dispatch({ effects: showDiagnosticMarks.of(marks) })
}
watch(() => props.diagnostic, applyDiagnosticMarks, { flush: 'post' })
watch([() => props.cppAssistEnabled, () => props.tailwindEnabled], updateCppAssist, { flush: 'post' })
watch([() => props.tab?.language, () => props.tab?.path, () => props.cppHighlighting, languageState], loadLanguage)
watch(
  () => [
    props.dark,
    props.lineNumbers,
    props.wrap,
    props.showWhitespace,
    props.showRuler,
    props.rulerColumn,
    props.indentation,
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
  [() => props.fontFamily, () => props.fontSize],
  () => view?.requestMeasure(),
  { flush: 'post' },
)
watch(() => props.conflictDecorations, (decorations) => {
  if (view) view.dispatch({ effects: conflictDisplay.reconfigure(decorations ?? []) })
})
onBeforeUnmount(() => {
  if (view) closeCompletion(view)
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
  stateFor: (tab) => current === tab ? view?.state : undefined,
  cursorBounds() {
    return view?.coordsAtPos(view.state.selection.main.head)
  },
  jump,
  navigationPosition,
  applyConflictEdit({ from, to, insert, expected }) {
    if (!view || view.state.readOnly || from < 0 || to > view.state.doc.length ||
      view.state.sliceDoc(from, to) !== expected)
      throw Error('冲突内容已变化，请重新选择要处理的片段。')
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from },
      effects: EditorView.scrollIntoView(from, { y: 'nearest' }),
      annotations: isolateHistory.of('full'),
      userEvent: 'input.resolveConflict',
    })
    view.focus()
  },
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
  <div class="code-editor" :class="{ 'dark-code': dark, 'cpp-editor': isCpp(tab.language) }">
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
      :semantic="cppHighlighting ? editorSemantic : undefined"
      :highlighter="ink"
      :range="minimapRange"
      :dark="dark"
      @reveal="revealFromMinimap"
    />
    <div v-if="diagnosticOverview" class="diagnostic-overview" role="group" aria-label="诊断位置">
      <button v-for="item in diagnosticTicks" :key="item.line" type="button" class="diagnostic-tick"
        :data-severity="severityNames[item.severity]"
        :style="{ '--diagnostic-position': (item.line / Math.max(1, (tab.state?.doc.lines ?? 1) - 1) * 100) + '%' }"
        :title="item.message"
        :aria-label="'跳到第 ' + (item.line + 1) + ' 行的' + severityLabels[item.severity]"
        @click="jump(item.line, item.column)"
      />
    </div>
  </div>
</template>

<style scoped>
.code-editor :deep(.cm-tooltip.cm-chert-completion),
.code-editor :deep(.cm-tooltip.cm-chert-signature),
.code-editor :deep(.cm-chert-completion .cm-completionInfo) {
  border: 1px solid var(--popup-border);
  border-radius: 8px;
  background: var(--popup-bg);
  color: var(--title);
  box-shadow: var(--popup-shadow);
}
.code-editor :deep(.cm-chert-completion > ul) {
  min-width: min(245px, 55vw);
  max-width: min(510px, 85vw);
  max-height: min(255px, 38vh);
  padding: 4px;
  font: 12px/1.5 var(--editor-font);
}
.code-editor :deep(.cm-chert-completion > ul > li) {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 26px;
  padding: 3px 7px;
  border-radius: 5px;
  box-sizing: border-box;
}
.code-editor :deep(.cm-chert-completion > ul > li[aria-selected='true']) {
  background: var(--selected);
  color: var(--title);
}
.code-editor :deep(.cm-chert-completion .cm-completionIcon) {
  flex: 0 0 1em;
  color: var(--accent-text);
}
.code-editor :deep(.cm-chert-completion .chert-class-swatch) {
  flex: 0 0 1em;
  height: 1em;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1px var(--line);
}
.code-editor :deep(.cm-chert-completion li:has(.chert-class-swatch) .cm-completionIcon) { display: none; }
.code-editor :deep(.cm-chert-completion .cm-completionIcon-htmlTag::after) { content: '<>'; }
.code-editor :deep(.cm-chert-completion .cm-completionIcon-htmlAttribute::after) { content: '='; }
.code-editor :deep(.cm-chert-completion .cm-completionIcon-cssProperty::after) { content: '{}'; }
.code-editor :deep(.cm-chert-completion .cm-completionLabel),
.code-editor :deep(.cm-chert-completion .cm-completionDetail) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.code-editor :deep(.cm-chert-completion .cm-completionMatchedText) {
  color: var(--accent-text);
  text-decoration: none;
  font-weight: 650;
}
.code-editor :deep(.cm-chert-completion .cm-completionDetail) {
  flex: 0 0 auto;
  max-width: 12em;
  margin-inline-start: auto;
  padding-inline: 4px 0;
  color: var(--muted);
}
.code-editor :deep(.cm-chert-completion .cm-completionInfo) {
  max-height: min(245px, 40vh);
  overflow: auto;
  padding: 8px 10px;
  white-space: pre-wrap;
  font: 12px/1.55 var(--interface-font);
}
.code-editor :deep(.cm-chert-signature) {
  max-width: min(640px, calc(100vw - 28px));
  padding: 8px 11px;
  overflow-wrap: anywhere;
  font: 12px/1.55 var(--editor-font);
}
.code-editor :deep(.cm-chert-active-parameter) {
  padding: 1px 3px;
  border-radius: 3px;
  background: var(--selected);
  color: var(--accent-text);
  font-weight: 650;
}
.code-host :deep(.cm-chert-color) {
  display: inline-block;
  width: .79em;
  height: .79em;
  margin-inline: 2px 4px;
  vertical-align: -.03em;
  border: 1px solid color-mix(in srgb, var(--text) 32%, transparent);
  border-radius: 3px;
  background: linear-gradient(var(--swatch), var(--swatch)),
    repeating-conic-gradient(#fff 0 25%, #b8c0ca 0 50%) 0 / 6px 6px;
}
.code-host :deep(.cm-cpp-hint) {
  display: inline;
  vertical-align: baseline;
  margin-inline: 0.3em;
  color: color-mix(in srgb, var(--muted) 90%, var(--code-canvas, var(--canvas)));
  font-size: 0.84em;
  line-height: 1;
  font-weight: 400;
  font-style: normal;
  white-space: nowrap;
  user-select: none;
}
.code-host :deep(.cm-cpp-hint::before) { content: attr(data-label); }
.code-host :deep(.cm-chert-diagnostic) {
  text-decoration-line: underline;
  text-decoration-style: wavy;
  text-decoration-color: var(--diagnostic-warning);
  text-underline-offset: 2px;
  text-decoration-thickness: 1px;
}
.code-host :deep(.cm-chert-diagnostic[data-severity='hint']) {
  text-decoration-color: var(--diagnostic-hint);
  text-decoration-style: dotted;
}
.code-host :deep(.cm-chert-diagnostic[data-severity='error']) {
  text-decoration-color: var(--diagnostic-error);
}
.code-host :deep(.cm-tooltip:has(.cm-diagnostic-tooltip)) {
  border: 1px solid var(--popup-border);
  border-radius: 10px;
  background: var(--popup-bg);
  box-shadow: var(--popup-shadow);
}
.code-host :deep(.cm-diagnostic-tooltip) {
  width: max-content;
  min-width: min(248px, calc(100vw - 32px));
  max-width: min(440px, calc(100vw - 32px));
  max-height: min(300px, 45vh);
  overflow: auto;
  color: var(--text);
  font: 12px/1.5 var(--interface-font);
  overflow-wrap: anywhere;
}
.code-host :deep(.diagnostic-tooltip-entry + .diagnostic-tooltip-entry) { border-top: 1px solid var(--fine); }
.code-host :deep(.diagnostic-tooltip-entry p[data-severity]) {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  color: var(--title);
}
.code-host :deep(.diagnostic-tooltip-entry p[data-severity]::before) {
  content: '';
  flex: 0 0 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--diagnostic-error);
  align-self: start;
  margin-top: 6px;
}
.code-host :deep(.diagnostic-tooltip-entry p[data-severity="hint"]::before) { background: var(--diagnostic-hint); }
.code-host :deep(.diagnostic-tooltip-entry p[data-severity="warning"]::before) { background: var(--diagnostic-warning); }
.code-host :deep(.diagnostic-tooltip-actions) {
  border-top: 1px solid var(--fine);
  padding: 5px 7px 7px;
}
.diagnostic-overview {
  margin-bottom: var(--problems-height, 0px);
  flex: 0 0 9px;
  position: relative;
  border-inline-start: 1px solid var(--fine);
  background: var(--code-canvas);
}
.diagnostic-tick {
  position: absolute;
  inset-inline: 1px;
  top: clamp(0px, calc(var(--diagnostic-position) - 4px), calc(100% - 8px));
  min-height: 8px;
  display: grid;
  place-items: center;
}
.diagnostic-tick::before {
  content: '';
  width: 100%;
  height: 3px;
  border-radius: 1px;
  background: var(--diagnostic-warning);
}
.diagnostic-tick[data-severity='hint']::before { background: var(--diagnostic-hint); }
.diagnostic-tick[data-severity='error']::before { background: var(--diagnostic-error); }
.code-editor {
  background: var(--code-canvas);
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
.code-editor :deep(.cm-chert-selection) {
  --syntax-comment: var(--code-ink);
}
.code-editor :deep(.cpp-semantic-token .cpp-syntax-token) {
  color: inherit;
  font-weight: inherit;
}
.code-editor :deep(.editor-minimap) {
  margin-bottom: var(--problems-height, 0px);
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
  /* Stop between guides so fractional ch rounding can't paint another repeat over the first character. */
  inline-size: calc(var(--chert-indent-end) - var(--chert-indent-width) / 2);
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
