<script setup>
import { computed, nextTick, ref, useId, watch } from 'vue'
import { ArrowDown, ArrowUp, Check, ChevronRight, FileX2, GitMerge, Link2, Link2Off, TriangleAlert } from '@lucide/vue'
import { EditorState, StateField, Text, Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import PaneDivider from './PaneDivider.vue'
import ConflictCode from './ConflictCode.vue'

const props = defineProps({
  comparison: { type: Object, required: true },
  text: String,
  editable: Boolean,
  unresolved: Boolean,
  busy: Boolean,
  language: String,
  cppHighlighting: Boolean,
})
const emit = defineEmits(['edit', 'jump', 'resolve', 'error'])
const selectedIndex = ref(0)
const choice = ref(null)
const confirmDialog = ref(null)
const rawMarkers = ref(false)
const baseVisible = ref(false)
const scrollSynced = ref(true)
const previewPair = ref(null)
const resultPane = ref(null)
const layout = ref(null)
const reviewPane = ref(null)
const resultHeading = ref(null)
const reviewId = useId()
const reviewRatio = ref(null)
const layoutHeight = ref(0)
const measuredReview = ref(0)
const resultHeadingHeight = ref(0)
const previewPositions = new WeakMap()
let lastScrolledPreview
const versions = computed(() => props.comparison.versions)

function parseConflicts(text) {
  const blocks = []
  let active
  let remaining = false
  for (const marker of text.matchAll(/^(([<=>|])\2*)(?: [^\n]*)?$/gm)) {
    const [, prefix, markerKind] = marker
    if (prefix.length !== versions.value?.markerSize) continue
    if (markerKind !== '=') remaining = true
    const from = marker.index
    const end = from + marker[0].length
    const following = end + Number(text[end] === '\n')
    if (markerKind === '<') active = { from, currentStart: following }
    else if (active && markerKind === '|' && active.incomingStart === undefined) {
      active.currentEnd = from
      active.baseStart = following
    } else if (active && markerKind === '=' && active.incomingStart === undefined) {
      active.currentEnd ??= from
      active.baseEnd = from
      active.incomingStart = following
    } else if (active && markerKind === '>' && active.incomingStart !== undefined) {
      blocks.push({
        from: active.from,
        to: following,
        end,
        current: text.slice(active.currentStart, active.currentEnd),
        base: active.baseStart === undefined ? null : text.slice(active.baseStart, active.baseEnd),
        incoming: text.slice(active.incomingStart, from),
      })
      active = undefined
    }
  }
  return { blocks, remaining }
}
const parsed = computed(() => parseConflicts(props.text ?? ''))
const blocks = computed(() => parsed.value.blocks)
const index = computed(() => Math.min(selectedIndex.value, Math.max(0, blocks.value.length - 1)))
const block = computed(() => blocks.value[index.value])
const sides = computed(() => [
  { key: 'current', title: '当前版本', revision: versions.value?.left, source: versions.value?.leftSource },
  { key: 'incoming', title: '合入版本', revision: versions.value?.right, source: versions.value?.rightSource },
])
const wholeFile = computed(() => !props.editable || sides.value.some((side) => !side.revision?.exists))
const showReview = computed(() => props.unresolved && (block.value || wholeFile.value))
const canSplit = computed(() => !!showReview.value && props.editable)
const maximumReview = computed(() => layoutHeight.value -
  Math.min(resultHeadingHeight.value + 90, layoutHeight.value * 0.48))
const minimumReview = computed(() => Math.min(124, maximumReview.value * 0.6))
const limitReview = (height) => Math.min(maximumReview.value, Math.max(minimumReview.value, height))
const reviewHeight = computed(() => reviewRatio.value === null ?
  measuredReview.value : limitReview(layoutHeight.value * reviewRatio.value))
const reviewStyle = computed(() => canSplit.value && layoutHeight.value ? {
  maxHeight: maximumReview.value + 'px',
  height: reviewRatio.value === null ? undefined : reviewHeight.value + 'px',
} : undefined)

watch([layout, reviewPane, resultHeading], (elements, _, onCleanup) => {
  function measure() {
    layoutHeight.value = layout.value?.clientHeight ?? 0
    measuredReview.value = reviewPane.value?.offsetHeight ?? 0
    resultHeadingHeight.value = resultHeading.value?.offsetHeight ?? 0
  }
  const observer = new ResizeObserver(measure)
  for (const element of elements) if (element) observer.observe(element)
  measure()
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

function resizeReview(height) {
  if (layoutHeight.value) reviewRatio.value = limitReview(height) / layoutHeight.value
}

const canChooseVersion = computed(() => props.unresolved && versions.value?.canChooseVersion && wholeFile.value)
const canSave = computed(() =>
  props.unresolved && props.editable && !props.busy && !parsed.value.remaining)
const context = computed(() => {
  const item = block.value
  if (!item) return { before: [], after: [] }
  const text = props.text
  const min = blocks.value[index.value - 1]?.to ?? 0
  const max = blocks.value[index.value + 1]?.from ?? text.length
  let start = item.from
  let end = item.to
  for (let row = 0; row < 2 && start > min; row++)
    start = Math.max(min, start > 1 ? text.lastIndexOf('\n', start - 2) + 1 : 0)
  for (let row = 0; row < 2 && end < max; row++) {
    const newline = text.indexOf('\n', end)
    end = Math.min(max, newline < 0 ? max : newline + 1)
  }
  return { before: previewLineCount(text.slice(start, item.from)), after: previewLineCount(text.slice(item.to, end)) }
})

function previewLineCount(text) {
  return text ? text.replace(/\n$/, '').split('\n').length : 0
}

function variantDocument(key) {
  // Keep the surrounding file so fragments inside a function or switch use their real syntax.
  const source = props.text ?? ''
  const offsets = []
  const segments = []
  let sourcePosition = 0
  let projectedPosition = 0
  for (const item of blocks.value) {
    const unchanged = source.slice(sourcePosition, item.from)
    const chosen = item[key] ?? item.current
    segments.push(unchanged, chosen)
    projectedPosition += unchanged.length
    offsets.push(projectedPosition)
    projectedPosition += chosen.length
    sourcePosition = item.to
  }
  segments.push(source.slice(sourcePosition))
  const document = Text.of(segments.join('').split('\n'))
  return { document, offsets }
}

const currentVariant = computed(() => variantDocument('current'))
const incomingVariant = computed(() => variantDocument('incoming'))
const baseVariant = computed(() => variantDocument('base'))
const blockPreviews = computed(() => {
  if (!block.value) return null
  const { before, after } = context.value
  return Object.fromEntries([
    ['current', currentVariant.value], ['incoming', incomingVariant.value],
  ].map(([key, variant]) => {
    const changed = previewLineCount(block.value[key])
    const first = variant.document.lineAt(variant.offsets[index.value]).number - before
    return [key, { document: variant.document, first, count: before + changed + after, before, changed }]
  }))
})
const fullPreviews = computed(() => Object.fromEntries(sides.value.map((side) => {
  const document = Text.of((side.revision?.text || '（空内容）').replace(/\r\n/g, '\n').split('\n'))
  return [side.key, { document, count: document.lines }]
})))
const basePreview = computed(() => {
  const count = previewLineCount(block.value?.base)
  if (!count) return null
  const { document, offsets } = baseVariant.value
  return { document, first: document.lineAt(offsets[index.value]).number, count }
})

function selectBlock(next) {
  selectedIndex.value = Math.max(0, Math.min(blocks.value.length - 1, next))
}

function jumpToBlock() {
  if (block.value) emit('jump', props.text.slice(0, block.value.from).split('\n').length - 1)
}

function moveBlock(offset) {
  selectBlock(index.value + offset)
  jumpToBlock()
}

async function toggleManual() {
  rawMarkers.value = !rawMarkers.value
  if (rawMarkers.value) {
    await nextTick()
    if (rawMarkers.value) jumpToBlock()
  }
}

function syncPreview(source, force = false) {
  const position = { x: source.scrollLeft, y: source.scrollTop }
  const previous = previewPositions.get(source)
  const horizontal = force || position.x !== (previous?.x ?? 0)
  const vertical = force || position.y !== (previous?.y ?? 0)
  previewPositions.set(source, position)
  if (!horizontal && !vertical) return
  lastScrolledPreview = source
  if (!scrollSynced.value) return
  const target = [...(previewPair.value?.querySelectorAll('.version-scroll') ?? [])]
    .find((preview) => preview !== source)
  if (!target) return
  if (horizontal) target.scrollLeft = position.x
  if (vertical) target.scrollTop = position.y
  // Cache the actual position so a shorter preview cannot send its clamped scroll back.
  previewPositions.set(target, { x: target.scrollLeft, y: target.scrollTop })
}

function toggleScrollSync() {
  scrollSynced.value = !scrollSynced.value
  if (!scrollSynced.value) return
  const source = lastScrolledPreview?.isConnected ? lastScrolledPreview :
    previewPair.value?.querySelector('.version-scroll')
  if (source) syncPreview(source, true)
}

function updatePlaceholder(button, number) {
  const active = number === index.value
  button.setAttribute('aria-current', active ? 'true' : 'false')
  button.textContent = '冲突 ' + (number + 1) + (active ? ' · 正在处理' : ' · 待选择')
}

watch(index, () => {
  for (const button of resultPane.value?.querySelectorAll('.conflict-placeholder') ?? [])
    updatePlaceholder(button, Number(button.dataset.conflictIndex))
}, { flush: 'post' })

function applyBlock(side) {
  const item = block.value
  if (!item || !props.editable || props.busy) return
  const insert = side === 'both' ? item.current + item.incoming : item[side]
  selectBlock(index.value)
  emit('edit', { from: item.from, to: item.to, insert, expected: props.text.slice(item.from, item.to) })
}

class ConflictPlaceholder extends WidgetType {
  constructor(number) {
    super()
    this.number = number
  }
  eq(other) {
    return this.number === other.number
  }
  toDOM(view) {
    const document = view.dom.ownerDocument
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'conflict-placeholder'
    button.dataset.conflictIndex = String(this.number)
    updatePlaceholder(button, this.number)
    button.setAttribute('aria-label', '查看第 ' + (this.number + 1) + ' 处冲突')
    button.addEventListener('click', () => {
      if (!props.busy) {
        selectBlock(this.number)
        review.value?.focus()
      }
    })
    return button
  }
}

function decorateConflicts(document) {
  return Decoration.set(parseConflicts(document.toString()).blocks.map((item, number) =>
    Decoration.replace({ widget: new ConflictPlaceholder(number), block: true }).range(item.from, item.end)))
}
const review = ref(null)
const resultDisplay = StateField.define({
  create: (state) => decorateConflicts(state.doc),
  update: (decorations, transaction) => transaction.docChanged
    ? decorateConflicts(transaction.newDoc)
    : decorations,
  provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))],
})
const protectUnresolved = EditorState.changeFilter.of((transaction) => {
  if (!transaction.docChanged || transaction.annotation(Transaction.remote) ||
      ['input.resolveConflict', 'undo', 'redo'].some((event) => transaction.isUserEvent(event))) return true
  const unresolved = transaction.startState.field(resultDisplay)
  let intersects = false
  transaction.changes.iterChangedRanges((from, to) => {
    unresolved.between(from, to, (start, end) => {
      if (from === to ? from >= start && from < end : from < end && to > start) intersects = true
    })
  })
  return !intersects
})
const structured = [resultDisplay, protectUnresolved]
const raw = []
const decorations = computed(() => rawMarkers.value ? raw : structured)

function requestChoice(side) {
  choice.value = side
  confirmDialog.value.showModal()
}

function submitChoice() {
  const side = choice.value
  confirmDialog.value.close()
  if (side) emit('resolve', side.key)
}

</script>

<template>
  <section class="git-conflict" :aria-busy="busy" aria-label="合并冲突编辑器">
    <header class="conflict-heading">
      <GitMerge :size="18" aria-hidden="true" />
      <div class="conflict-file"><h2>合并冲突</h2><span :title="comparison.entry.path">{{ comparison.entry.path }}</span></div>
      <template v-if="versions">
        <span v-if="!unresolved" class="conflict-complete" role="status"><Check :size="15" />已标记为已解决</span>
        <button v-else-if="editable" type="button" class="primary" :disabled="!canSave" @click="emit('resolve', 'result')">
          <Check :size="15" />保存并标记已解决
        </button>
      </template>
    </header>

    <p v-if="comparison.error" class="conflict-hint" role="alert">{{ comparison.error }}</p>
    <p v-else-if="!versions" class="conflict-hint" role="status">正在读取冲突版本…</p>
    <div v-else ref="layout" class="conflict-layout" :class="{ 'has-review-split': canSplit }">
      <div v-if="showReview" :id="reviewId" ref="reviewPane" class="conflict-review"
        :class="{ 'review-sized': canSplit && reviewRatio !== null }" :style="reviewStyle">
        <header ref="review" class="review-top" tabindex="-1">
          <div class="review-title">
            <span class="conflict-pending"><TriangleAlert :size="15" />{{ block ? blocks.length + ' 处待处理' : '文件版本冲突' }}</span>
            <template v-if="block">
              <span class="review-index">{{ index + 1 }} / {{ blocks.length }}</span>
              <button type="button" aria-label="上一处冲突" title="上一处冲突" :disabled="index === 0" @click="moveBlock(-1)"><ArrowUp :size="15" /></button>
              <button type="button" aria-label="下一处冲突" title="下一处冲突" :disabled="index + 1 === blocks.length" @click="moveBlock(1)"><ArrowDown :size="15" /></button>
            </template>
          </div>
          <div class="review-options">
            <button v-if="block && block.base !== null" type="button" :aria-pressed="baseVisible" @click="baseVisible = !baseVisible">共同基线</button>
            <button v-if="block" type="button" :aria-pressed="rawMarkers" :disabled="busy" @click="toggleManual">手动合并</button>
            <button v-if="block || sides.every((side) => side.revision?.exists && side.revision.text !== null)"
              type="button" aria-label="同步滚动" title="横向和纵向同步滚动" :aria-pressed="scrollSynced" @click="toggleScrollSync">
              <component :is="scrollSynced ? Link2 : Link2Off" :size="15" />同步滚动
            </button>
          </div>
        </header>

        <div ref="previewPair" class="conflict-sides">
          <section v-for="side in sides" :key="side.key" :class="'conflict-side side-' + side.key" :aria-label="side.title">
            <header>
              <div class="version-heading">
                <strong><i aria-hidden="true" />{{ side.title }}</strong>
                <div v-if="side.source" class="version-source" :title="'提交 ' + side.source.id + ' · 作者 ' + side.source.author">
                  <code>{{ side.source.shortId }}</code>
                  <span>{{ side.source.author }}</span>
                </div>
              </div>
              <button v-if="block" type="button" :aria-label="'采用' + side.title" :disabled="busy" @click="applyBlock(side.key)">
                采用此版本 <ChevronRight :size="14" aria-hidden="true" />
              </button>
              <button v-else-if="canChooseVersion" type="button" :disabled="busy" @click="requestChoice(side)">
                {{ side.revision.exists ? '采用整份版本…' : '保留删除结果…' }}
              </button>
            </header>
            <ConflictCode v-if="block" class="conflict-preview version-scroll" v-bind="blockPreviews[side.key]"
              :language="language" :path="comparison.entry.path" :cpp-highlighting="cppHighlighting"
              @scroll="syncPreview" @error="emit('error', $event)" />
            <p v-else-if="!side.revision?.exists" class="preview-empty"><FileX2 :size="15" />这一侧已删除此文件。</p>
            <p v-else-if="side.revision.text === null" class="preview-empty">此版本无法以文本预览。</p>
            <ConflictCode v-else class="conflict-full version-scroll" v-bind="fullPreviews[side.key]"
              :language="language" :path="comparison.entry.path" :cpp-highlighting="cppHighlighting"
              @scroll="syncPreview" @error="emit('error', $event)" />
          </section>
        </div>
        <div v-if="block" class="review-actions" role="group" aria-label="当前冲突操作">
          <button type="button" class="include-both" :disabled="busy" @click="applyBlock('both')">保留两边内容 <ChevronRight :size="14" aria-hidden="true" /></button>
        </div>
        <div v-if="block && baseVisible && block.base !== null" class="conflict-base">
          <strong>共同基线</strong>
          <ConflictCode v-if="basePreview" v-bind="basePreview" :language="language"
            :path="comparison.entry.path" :cpp-highlighting="cppHighlighting" @error="emit('error', $event)" />
          <pre v-else>（空内容）</pre>
        </div>
      </div>

      <PaneDivider v-if="canSplit && layoutHeight" class="pane-divider-grip" horizontal
        label="调整冲突对照与合并结果比例" :controls="reviewId"
        hint="拖动调整上下区域，双击恢复默认比例"
        :value="reviewHeight" :minimum="minimumReview" :maximum="maximumReview"
        @resize="resizeReview" @reset="reviewRatio = null" />

      <header v-if="editable" ref="resultHeading" class="result-heading">
        <div>
          <strong>合并结果</strong>
          <span v-if="unresolved && !parsed.remaining" class="conflict-complete"><Check :size="14" />可保存并标记解决</span>
          <span v-else-if="unresolved && !block" class="conflict-pending">请处理剩余冲突标记</span>
        </div>
        <div v-if="unresolved" class="result-options">
          <button type="button" :aria-pressed="rawMarkers" :disabled="busy" @click="toggleManual">原始标记</button>
        </div>
      </header>
      <div v-if="editable" ref="resultPane" class="conflict-result">
        <slot :decorations="decorations" />
      </div>
      <p v-else-if="unresolved" class="conflict-hint">
        {{ comparison.editError || (canChooseVersion ? '请选择要保留的文件版本。' : '请在终端处理此冲突。') }}
      </p>
    </div>

    <Teleport to="body">
      <dialog ref="confirmDialog" class="conflict-dialog" aria-label="确认处理整个文件">
        <h2>确认处理整个文件</h2>
        <p>{{ choice?.revision.exists ? '采用' + choice.title + '会替换工作区文件，并将此文件标记为已解决。' :
          '保留删除结果会移除工作区文件，并将此文件标记为已解决。' }}</p>
        <footer>
          <button type="button" autofocus @click="confirmDialog.close()">取消</button>
          <button type="button" class="primary" @click="submitChoice">确认并标记已解决</button>
        </footer>
      </dialog>
    </Teleport>
  </section>
</template>

<style scoped>
.git-conflict {
  --merge-current: #2485bc;
  --merge-incoming: #3b9674;
  flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column;
  background: var(--canvas); overflow: auto;
}
.conflict-heading, .review-top, .review-title, .review-options, .conflict-complete, .conflict-pending,
.conflict-side header, .conflict-side header strong, .result-heading, .result-heading > div, .preview-empty, .conflict-preview :deep(.preview-empty) {
  display: flex; align-items: center; gap: 8px; min-width: 0;
}
.conflict-heading { flex: none; padding: 8px 13px; min-height: 49px; border-bottom: 1px solid var(--line); background: var(--bar); }
.conflict-heading > svg { flex: none; color: var(--accent-text); }
.conflict-file { flex: 1; display: grid; min-width: 0; }
.conflict-file h2 { margin: 0; font-size: 14px; color: var(--title); }
.conflict-file span { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-conflict button, .conflict-dialog button { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 6px; white-space: nowrap; }
.git-conflict button:not(.primary):enabled:hover, .git-conflict button[aria-pressed='true'],
.conflict-dialog button:not(.primary):hover { color: var(--accent-text); background: var(--hover); }
.conflict-layout { display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0; }
.conflict-review { flex: none; padding: 5px 11px 10px; background: var(--panel); }
.has-review-split .conflict-review { overflow: auto; }
.conflict-review.review-sized { display: flex; flex-direction: column; }
.review-sized > :not(.conflict-sides) { flex: none; }
.review-sized .conflict-sides { flex: 1; min-height: 64px; }
.review-sized .conflict-side { display: flex; flex-direction: column; min-height: 0; }
.review-sized .conflict-side header { flex: none; }
.review-sized .version-scroll { flex: 1; min-height: 0; max-height: none; }
.review-top { justify-content: space-between; min-height: 35px; padding: 0 3px 4px; flex-wrap: wrap; }
.review-top:focus-visible { outline: 1px solid var(--accent-text); border-radius: 5px; }
.review-index { color: var(--muted); padding-inline-start: 3px; font-variant-numeric: tabular-nums; }
.review-title button { padding: 4px; }
.review-options { flex-wrap: wrap; }
.review-options button { color: var(--muted); }
.review-actions { display: flex; justify-content: flex-end; margin-top: 6px; }
.review-actions .include-both { color: var(--accent-text); border: 1px solid var(--fine); background: var(--surface); }
.conflict-pending { color: #905710; }
.conflict-complete { color: #167344; }
:global([data-theme='dark'] .conflict-pending) { color: #efbb71; }
:global([data-theme='dark'] .conflict-complete) { color: #80d4a5; }
.conflict-sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.conflict-side { min-width: 0; border: 1px solid var(--fine); border-radius: 9px; background: var(--surface); overflow: hidden; }
.conflict-side header { padding: 4px 7px 4px 9px; gap: 3px; justify-content: space-between; min-height: 34px; color: var(--title); flex-wrap: wrap; }
.conflict-side header i { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--side-edge); }
.version-heading, .version-source { display: flex; align-items: center; min-width: 0; gap: 7px; }
.version-heading { flex: 1 1 auto; flex-wrap: wrap; }
.version-heading strong { flex: none; white-space: nowrap; }
.version-source { color: var(--muted); font-size: 11px; }
.version-source code { padding: 1px 5px; border-radius: 4px; background: var(--panel); }
.version-source span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.conflict-side button { color: var(--accent-text); background: color-mix(in srgb, var(--side-edge, var(--accent-text)) 11%, var(--surface)); }
.side-current { --side-edge: var(--merge-current); }
.side-incoming { --side-edge: var(--merge-incoming); }
.conflict-preview, .conflict-full {
  margin: 0; max-height: clamp(78px, 21vh, 210px); overflow: auto; overscroll-behavior: contain; border-top: 1px solid var(--fine);
  background: var(--code-canvas, var(--canvas)); color: var(--code-ink, var(--text));
  font: max(11px, var(--code-size))/1.5 var(--editor-font); user-select: text;
}
.conflict-preview { display: grid; grid-template-columns: minmax(max-content, 1fr); align-content: start; padding-block: 4px; }
.conflict-preview :deep(code) { display: block; font: inherit; white-space: pre; padding-inline: 9px; border-inline-start: 2px solid transparent; }
.conflict-preview :deep(.preview-context) { color: var(--muted); }
.conflict-preview :deep(.preview-change) { border-inline-start-color: var(--side-edge) !important; background: color-mix(in srgb, var(--side-edge) 15%, var(--code-canvas, var(--canvas))); }
.conflict-full { padding: 8px 10px; }
.preview-empty, .conflict-preview :deep(.preview-empty) { margin: 0; padding: 9px 11px; color: var(--muted); font: 12px/1.5 var(--interface-font, system-ui); }
.conflict-base { display: flex; align-items: start; gap: 9px; margin-top: 6px; padding: 5px 9px; border-radius: 7px; background: var(--surface); }
.conflict-base strong { flex: none; }
.conflict-base pre { margin: 0; min-width: 0; max-height: 68px; overflow: auto; user-select: text;
  font: max(11px, var(--code-size))/1.5 var(--editor-font); }
.result-heading { flex: none; justify-content: space-between; min-height: 34px; padding: 3px 11px; gap: 4px; border-block: 1px solid var(--line); background: var(--bar); flex-wrap: wrap; }
.result-heading strong { color: var(--title); }
.result-options { margin-inline-start: auto; }
.conflict-result { flex: 1; min-width: 0; min-height: 0; display: flex; }
.git-conflict :deep(.conflict-placeholder) {
  margin-block: 3px; padding: 4px 10px; border: 1px dashed var(--fine); border-radius: 5px;
  color: var(--accent-text); background: var(--panel); font: 12px/1.4 var(--interface-font, system-ui);
}
.git-conflict :deep(.conflict-placeholder:hover) { border-color: var(--accent-text); background: var(--hover); }
.git-conflict :deep(.conflict-placeholder[aria-current='true']) {
  border: 1px solid color-mix(in srgb, var(--accent-text) 48%, var(--fine));
  background: var(--selected); color: var(--accent-text); font-weight: 600;
  box-shadow: inset 2px 0 var(--accent-text);
}
.conflict-hint { padding: 8px 14px; margin: 0; color: var(--muted); }
.conflict-dialog { width: min(410px, calc(100vw - 32px)); padding: 16px 18px; border: 1px solid var(--popup-border);
  border-radius: 12px; color: var(--text); background: var(--popup-bg); box-shadow: var(--popup-shadow); }
.conflict-dialog h2 { margin: 0 0 8px; color: var(--title); font-size: 16px; }
.conflict-dialog::backdrop { background: #0f172a34; }
.conflict-dialog footer { display: flex; justify-content: flex-end; gap: 7px; }
</style>
