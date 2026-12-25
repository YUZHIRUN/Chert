<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, Link2, Link2Off, Plus } from '@lucide/vue'
import { EditorState, RangeSet } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, ViewPlugin, drawSelection, gutter, keymap, lineNumbers } from '@codemirror/view'
import { isolateHistory, standardKeymap } from '@codemirror/commands'
import { getChunks, goToNextChunk, goToPreviousChunk, MergeView, mergeViewSiblings } from '@codemirror/merge'
import { editorContextEvents } from './editorEditing.js'
import { fileSearch } from './FileFind'

const props = defineProps({
  comparison: { type: Object, required: true },
  document: Object,
  toolbar: { type: String, required: true },
  canStage: Boolean,
  readonlySyntax: Function,
})
const emit = defineEmits(['stage', 'context'])
const sync = ref(true)
const differenceCount = ref(0)
const host = ref(null)
let view
let editableView
let singleView
let lastScroller
const scrollBindings = new Map()
const pair = computed(() => props.comparison.versions)
const labels = computed(() => {
  if (props.comparison.labels) return props.comparison.labels
  const { revision, shortId, base, staged } = props.comparison
  if (revision) return [base ? '父提交 ' + base.slice(0, 9) : '初始版本', '提交 ' + shortId]
  return staged ? ['上次提交', '暂存区'] : ['暂存区', '工作区']
})
const unsupported = computed(() => pair.value && [pair.value.left, pair.value.right].some(
  (revision) => revision.exists && revision.text === null,
))
const added = computed(() => !!pair.value && !pair.value.left.exists && pair.value.right.exists)
const identical = computed(() => pair.value && pair.value.left.text === pair.value.right.text)
const contracts = EditorState.phrases.of({ '$ unchanged lines': '展开 $ 行未变更内容', 'Control character': '控制字符' })

function revisionEditor(revision, label, extensions = []) {
  return {
    doc: revision.text ?? '',
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      props.readonlySyntax?.() ?? [],
      editorContextEvents((event, editor) => emit('context', event, editor)),
      fileSearch,
      EditorView.contentAttributes.of({ 'aria-label': label + '版本', tabindex: '0' }),
      drawSelection(),
      keymap.of(standardKeymap),
      lineNumbers(),
      contracts,
      extensions,
    ],
  }
}

const partialDiffLine = Decoration.line({ class: 'git-diff-partial-line' })

function partialDiffLinesIn(editor) {
  const diff = getChunks(editor.state)
  if (!diff?.side) return Decoration.none
  const before = diff.side === 'a'
  const doc = editor.state.doc
  const viewport = editor.viewport
  const decorations = []
  for (const chunk of diff.chunks) {
    const start = before ? chunk.fromA : chunk.fromB
    const end = before ? chunk.endA : chunk.endB
    if (start >= viewport.to) break
    if (end <= viewport.from || !chunk.precise || chunk.fromA === chunk.toA || chunk.fromB === chunk.toB) continue
    const first = doc.lineAt(Math.max(start, viewport.from)).number
    const last = doc.lineAt(Math.min(end, viewport.to)).number
    let changeIndex = 0
    for (let number = first; number <= last; number++) {
      const line = doc.line(number)
      let coveredUntil = line.from
      let unchangedText = false
      while (changeIndex < chunk.changes.length) {
        const change = chunk.changes[changeIndex]
        const from = start + (before ? change.fromA : change.fromB)
        const to = start + (before ? change.toA : change.toB)
        if (from >= line.to) break
        if (to > coveredUntil && to > from) {
          // Indentation alone does not turn a full-line replacement into a partial edit.
          if (from > coveredUntil && /\S/.test(line.text.slice(coveredUntil - line.from, from - line.from)))
            unchangedText = true
          coveredUntil = Math.min(to, line.to)
        }
        if (to > line.to) break
        changeIndex++
      }
      if (coveredUntil > line.from && (unchangedText || /\S/.test(line.text.slice(coveredUntil - line.from))))
        decorations.push(partialDiffLine.range(line.from))
    }
  }
  return Decoration.set(decorations)
}

const partialDiffLines = ViewPlugin.fromClass(class {
  constructor(editor) {
    this.decorations = partialDiffLinesIn(editor)
  }

  update(update) {
    if (update.docChanged || update.viewportChanged ||
      getChunks(update.startState)?.chunks !== getChunks(update.state)?.chunks)
      this.decorations = partialDiffLinesIn(update.view)
  }
}, { decorations: (plugin) => plugin.decorations })

const trackDifferences = EditorView.updateListener.of((update) => {
  differenceCount.value = getChunks(update.state)?.chunks.length ?? 0
})

function attachScroll(merged) {
  const scrollers = [merged.a.scrollDOM, merged.b.scrollDOM]
  const positions = scrollers.map((scroller) => [scroller.scrollLeft, scroller.scrollTop])
  const update = (index, force = false) => {
    const source = scrollers[index]
    const target = scrollers[1 - index]
    const coordinates = [source.scrollLeft, source.scrollTop]
    const previous = positions[index]
    const horizontal = force || coordinates[0] !== previous[0]
    const vertical = force || coordinates[1] !== previous[1]
    positions[index] = coordinates
    if (!horizontal && !vertical) return
    lastScroller = source
    if (!sync.value) return
    if (horizontal) target.scrollLeft = coordinates[0]
    if (vertical) target.scrollTop = coordinates[1]
    positions[1 - index] = [target.scrollLeft, target.scrollTop]
  }
  const listeners = scrollers.map((scroller, index) => {
    const listener = () => update(index)
    scroller.addEventListener('scroll', listener, { passive: true })
    return listener
  })
  scrollBindings.set(merged, {
    align: () => update(lastScroller === scrollers[0] ? 0 : 1, true),
    remove: () => scrollers.forEach((scroller, index) => scroller.removeEventListener('scroll', listeners[index])),
  })
  differenceCount.value = merged.chunks.length
}

function destroyMerge(merged) {
  if (!merged) return
  scrollBindings.get(merged)?.remove()
  scrollBindings.delete(merged)
  if (lastScroller === merged.a.scrollDOM || lastScroller === merged.b.scrollDOM) lastScroller = null
  merged.destroy()
  if (!scrollBindings.size) differenceCount.value = 0
}

function toggleSync() {
  sync.value = !sync.value
  if (sync.value) scrollBindings.get(editableView || view)?.align()
}

function jumpDifference(direction) {
  const merged = editableView || view
  if (!merged?.chunks.length) return
  const side = merged.b
  const command = direction > 0 ? goToNextChunk : goToPreviousChunk
  if (merged.chunks.length > 1) {
    command(side)
    return
  }
  const chunk = merged.chunks[0]
  const anchor = Math.min(side.state.doc.length, chunk.fromB)
  side.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
}

class RestoreMarker extends GutterMarker {
  constructor(index) {
    super()
    this.index = index
  }

  eq(other) {
    return other.index === this.index
  }

  toDOM(editor) {
    const button = editor.dom.ownerDocument.createElement('button')
    button.type = 'button'
    button.className = 'git-diff-restore-chunk'
    button.title = '从左侧恢复此差异'
    button.setAttribute('aria-label', button.title)
    button.textContent = '→'
    button.addEventListener('click', () => {
      if (editor.state.readOnly) return
      const source = mergeViewSiblings(editor)?.a
      const chunk = getChunks(editor.state)?.chunks[this.index]
      if (!source || !chunk) return
      const { fromA, toA, fromB, toB } = chunk
      // A chunk can end one position past EOF. Include a line break only before a surviving line.
      let insert = source.state.sliceDoc(fromA, Math.max(fromA, toA - 1))
      if (fromA !== toA && toB <= editor.state.doc.length) insert += editor.state.lineBreak
      editor.dispatch({
        changes: { from: fromB, to: Math.min(toB, editor.state.doc.length), insert },
        userEvent: 'input.restoreDiff',
        annotations: isolateHistory.of('full'),
      })
      editor.focus()
    })
    return button
  }
}

function restoreGutter() {
  let lastChunks
  let markers = RangeSet.empty
  return gutter({
    class: 'git-diff-restore-gutter',
    markers(editor) {
      const chunks = getChunks(editor.state)?.chunks
      if (editor.state.readOnly || !chunks?.length) return RangeSet.empty
      if (chunks !== lastChunks) {
        lastChunks = chunks
        markers = RangeSet.of(chunks.map((chunk, index) =>
          new RestoreMarker(index).range(Math.min(chunk.fromB, editor.state.doc.length))))
      }
      return markers
    },
  })
}

function exposeRestoreButtons(editor) {
  const restore = editor.dom.querySelector('.git-diff-restore-gutter')
  const container = restore?.parentElement
  if (!container) return
  // CodeMirror hides gutters from assistive technology by default.
  for (const gutter of container.children) {
    if (gutter !== restore) gutter.setAttribute('aria-hidden', 'true')
  }
  container.removeAttribute('aria-hidden')
}

const maintainRestoreButtons = EditorView.updateListener.of((update) => {
  if (update.transactions.some((transaction) => transaction.reconfigured))
    exposeRestoreButtons(update.view)
})

function mountMerge(config, target) {
  const original = pair.value.left
  const merged = new MergeView({
    a: revisionEditor(original, labels.value[0], partialDiffLines),
    b: {
      ...config,
      extensions: [restoreGutter(), config.extensions, contracts, partialDiffLines, trackDifferences, maintainRestoreButtons],
    },
    parent: target,
    gutter: true,
    collapseUnchanged: { margin: 4, minSize: 14 },
    diffConfig: { scanLimit: 500, timeout: 70 },
  })
  editableView = merged
  exposeRestoreButtons(merged.b)
  attachScroll(merged)
  return {
    view: merged.b,
    destroy() {
      if (editableView === merged) editableView = null
      destroyMerge(merged)
    },
  }
}

watch(() => pair.value?.left.text, (text) => {
  if (!editableView) return
  const original = editableView.a
  original.dispatch({ changes: { from: 0, to: original.state.doc.length, insert: text ?? '' } })
})

function destroy() {
  destroyMerge(view)
  view = undefined
  singleView?.destroy()
  singleView = undefined
}

watch([host, pair, () => props.readonlySyntax], ([target, data]) => {
  destroy()
  if (!target || !data || unsupported.value) return
  if (added.value) {
    singleView = new EditorView({ ...revisionEditor(data.right, labels.value[1]), parent: target })
    return
  }
  view = new MergeView({
    a: revisionEditor(data.left, labels.value[0], partialDiffLines),
    b: revisionEditor(data.right, labels.value[1], [partialDiffLines, trackDifferences]),
    parent: target,
    gutter: true,
    collapseUnchanged: identical.value ? undefined : { margin: 4, minSize: 14 },
    diffConfig: { scanLimit: 500, timeout: 70 },
  })
  attachScroll(view)
}, { flush: 'post' })
watch(() => props.comparison.key, () => { sync.value = true })
onBeforeUnmount(destroy)
</script>

<template>
  <Teleport :to="toolbar" defer>
    <div class="git-diff-tools" role="group" aria-label="差异工具栏">
      <button v-if="!comparison.staged && !comparison.revision" type="button" :disabled="!canStage"
        title="暂存此文件" aria-label="暂存此文件" @click="emit('stage', { path: comparison.entry.path, directory: comparison.directory })"><Plus :size="16" /></button>
      <button v-if="!added" type="button" :disabled="!differenceCount" title="上一个差异" aria-label="上一个差异"
        @click="jumpDifference(-1)"><ArrowUp :size="15" /></button>
      <button v-if="!added" type="button" :disabled="!differenceCount" title="下一个差异" aria-label="下一个差异"
        @click="jumpDifference(1)"><ArrowDown :size="15" /></button>
      <button v-if="!added" type="button" :aria-pressed="sync" :disabled="!pair || unsupported" aria-label="同步滚动"
        :title="sync ? '同步滚动已开启' : '同步滚动已关闭'" @click="toggleSync">
        <component :is="sync ? Link2 : Link2Off" :size="16" />
      </button>
    </div>
  </Teleport>
  <section class="git-diff" aria-label="文件对比" tabindex="-1">
    <header class="git-diff-header" :class="{ 'git-diff-header-single': added }">
      <div v-for="side in added ? [1] : [0, 1]" :key="side">
        <strong>{{ labels[side] }}</strong>
        <span :title="(side === 0 ? pair?.left.path : pair?.right.path) ?? comparison.entry.path">
          {{ (side === 0 ? pair?.left.path : pair?.right.path) ?? comparison.entry.path }}
        </span>
        <small v-if="added" class="git-diff-added">新增</small>
        <small v-if="side === 1 && document && !document.readOnly">可编辑</small>
        <small v-else-if="pair && !(side === 0 ? pair.left.exists : pair.right.exists)">不存在</small>
        <small v-else>只读</small>
      </div>
    </header>
    <p v-if="comparison.error" role="alert">{{ comparison.error }}</p>
    <template v-if="document && pair">
      <div class="git-diff-host" :class="{ 'git-diff-single': added }">
        <slot :mount-merge="added ? undefined : mountMerge" :content-label="labels[1] + '版本'" />
      </div>
    </template>
    <p v-else-if="!pair && !comparison.error" role="status">正在加载文件差异…</p>
    <p v-else-if="unsupported">至少一侧是二进制文件、使用其他编码，或超过 2 MiB，无法进行文本对比。</p>
    <template v-else-if="pair">
      <p v-if="comparison.editError" role="alert">{{ comparison.editError }}</p>
      <p v-if="identical && !added" class="git-diff-note">两个版本的文本相同。</p>
      <div ref="host" class="git-diff-host" :class="{ 'git-diff-single': added }"></div>
    </template>
  </section>
</template>

<style scoped>
.git-diff {
  --diff-added: #e4f4e9;
  --diff-added-ink: #1c6b42;
  --diff-added-edge: #35965d;
  --diff-removed: #fbe8e9;
  --diff-removed-edge: #c46877;
  --diff-selection: var(--code-selection);
  --diff-selection-edge: #7198cf;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--code-canvas);
}
:global([data-theme='dark'] .git-diff) {
  --diff-added: #20382e;
  --diff-added-ink: #78d9a6;
  --diff-added-edge: #65bb89;
  --diff-removed: #392632;
  --diff-removed-edge: #d68193;
  --diff-selection-edge: #658cb8;
}
.git-diff:focus { outline: none; }
.git-diff-header { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-bottom: 1px solid var(--line); background: var(--bar); }
.git-diff-header-single { grid-template-columns: minmax(0, 1fr); }
.git-diff-header > div { min-width: 0; display: flex; align-items: center; gap: 9px; padding: 7px 11px; }
.git-diff-header > div + div { border-left: 1px solid var(--line); }
.git-diff-header strong { color: var(--title); font-size: 12px; flex: none; }
.git-diff-header span { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.git-diff-header small { color: var(--muted); border: 1px solid var(--line); padding: 1px 4px; border-radius: 4px; flex: none; }
.git-diff-header .git-diff-added {
  color: var(--diff-added-ink);
  border-color: color-mix(in srgb, var(--diff-added-edge) 36%, var(--diff-added));
  background: var(--diff-added);
}
.git-diff p { color: var(--muted); padding: 9px 12px; margin: 0; overflow-wrap: anywhere; }
.git-diff p[role='alert'] { color: var(--accent-text); }
.git-diff-note { border-bottom: 1px solid var(--line); }
.git-diff-host { display: flex; flex: 1; min-height: 0; min-width: 0; }
.git-diff-tools { display: flex; align-items: center; gap: 3px; padding-inline: 6px; border-inline-end: 1px solid var(--fine); }
.git-diff-tools button { display: grid; place-items: center; width: 27px; height: 26px; border-radius: 6px; color: var(--muted); }
.git-diff-tools button:enabled:hover, .git-diff-tools button[aria-pressed='true']:enabled { color: var(--accent-text); background: var(--hover); }
.git-diff-host :deep(.cm-mergeView) { flex: 1; width: 100%; height: 100%; overflow: hidden; color: var(--code-ink); font-size: var(--code-size);
  background: linear-gradient(to right, transparent calc(50% - 0.5px), var(--line) calc(50% - 0.5px), var(--line) calc(50% + 0.5px), transparent calc(50% + 0.5px));
}
.git-diff-single > :deep(.cm-editor) { flex: 1; min-width: 0; height: 100%; color: var(--code-ink); font-size: var(--code-size); }
.git-diff-single > :deep(.cm-editor .cm-scroller) { overflow: auto; font-family: var(--editor-font); line-height: 1.55; }
.git-diff-host :deep(.cm-mergeViewEditors) { height: 100%; }

.git-diff-host :deep(.git-diff-restore-gutter) { width: 25px; }
.git-diff-host :deep(.git-diff-restore-gutter .cm-gutterElement) { display: grid; place-items: center; }
.git-diff-host :deep(.git-diff-restore-chunk) {
  display: grid; place-items: center; width: 21px; height: 17px; padding: 0;
  border-radius: 4px; color: var(--accent-text); background: var(--hover);
  font: 600 15px/1 var(--editor-font);
}
.git-diff-host :deep(.git-diff-restore-chunk):hover { background: var(--selected); }
.git-diff-host :deep(.git-diff-restore-chunk):focus-visible { outline: 1px solid var(--primary); outline-offset: 1px; }
.git-diff-host :deep(.cm-mergeViewEditor .cm-editor) { height: 100% !important; }
.git-diff-host :deep(.cm-mergeViewEditor .cm-scroller) {
  height: 100% !important;
  overflow: auto !important;
  overflow-anchor: none;
  font-family: var(--editor-font);
  line-height: 1.55;
}
.git-diff-host :deep(.cm-merge-b) { border-left: 1px solid var(--line); }
.git-diff-host :deep(.cm-mergeSpacer) {
  background: repeating-linear-gradient(135deg, transparent 0 5px,
    color-mix(in srgb, var(--muted) 16%, transparent) 5px 6px),
    color-mix(in srgb, var(--panel) 72%, var(--canvas));
  border-inline-start: 2px solid var(--fine);
  cursor: default;
}
.git-diff-host :deep(.cm-editor) { color: var(--code-ink); }
.git-diff-host :deep(.cm-editor .cm-lineNumbers .cm-gutterElement:not(.cm-activeLineGutter)) { color: var(--code-gutter); }
.git-diff-host :deep(.cm-gutters) {
  position: sticky;
  left: 0;
  z-index: 4;
  background: var(--code-gutter-surface);
  border: 0;
  color: var(--muted);
}
.git-diff-host :deep(.cm-mergeView .cm-line.cm-changedLine),
.git-diff-single :deep(.cm-editor .cm-content .cm-line) {
  position: relative;
  background: transparent;
}
/* CodeMirror paints its selection below the text. Place Git fills underneath it. */
.git-diff-host :deep(.cm-mergeView .cm-line.cm-changedLine::after),
.git-diff-single :deep(.cm-editor .cm-content .cm-line::after) {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -10;
  background: var(--diff-added);
  pointer-events: none;
}
.git-diff-host :deep(.cm-merge-a .cm-line.cm-changedLine::after) { background: var(--diff-removed); }
.git-diff-single :deep(.cm-editor .cm-content .cm-line::after) {
  border-inline-start: 2px solid var(--diff-added-edge);
}
.git-diff-host :deep(.cm-mergeView .cm-changedText) { background: transparent; }
.git-diff-host :deep(.git-diff-partial-line .cm-changedText) {
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
}
.git-diff-host :deep(.cm-merge-a .git-diff-partial-line .cm-changedText) { text-decoration-color: var(--diff-removed-edge); }
.git-diff-host :deep(.cm-merge-b .git-diff-partial-line .cm-changedText) { text-decoration-color: var(--diff-added-edge); }
.git-diff-host :deep(.cm-scroller .cm-selectionLayer .cm-selectionBackground) {
  background: var(--diff-selection) !important;
  box-shadow: inset 0 -1px var(--diff-selection-edge);
}
.git-diff-host :deep(.cm-collapsedLines) { background: var(--bar); color: var(--muted); border-block: 1px solid var(--fine); font-size: 11px; }
</style>
