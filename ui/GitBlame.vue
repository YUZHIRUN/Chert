<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { GitCommitHorizontal, X } from '@lucide/vue'

const props = defineProps({
  line: { type: Number, required: true },
  column: Number,
  pointer: Object,
  caret: Function,
  revision: Object,
  repository: Object,
  opened: Boolean,
  request: { type: Function, required: true },
})
const emit = defineEmits(['toggle', 'commit', 'error'])
const anchor = ref(null)
const popup = ref(null)
const attribution = ref(null)
const visible = computed(() => props.opened && Boolean(attribution.value?.id))
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
let generation = 0
let timer
let pending
let running = false
let resizeObserver
let pinnedPosition
let dragging

const clamp = (value, start, end) => Math.max(start, Math.min(end, value))

function place() {
  const group = anchor.value?.closest('.editor-group')
  const card = popup.value
  if (!group || !card || !visible.value) return
  const bounds = group.getBoundingClientRect()
  const editorTop = anchor.value.getBoundingClientRect().bottom + 5
  const left = Math.max(8, bounds.left + 8)
  const right = Math.min(innerWidth - 8, bounds.right - 8)
  const bottom = Math.min(innerHeight - 8, bounds.bottom - 8)
  const width = Math.min(352, right - left)
  if (width <= 0 || bottom <= editorTop) return
  card.style.width = width + 'px'
  card.style.maxHeight = (bottom - editorTop) + 'px'
  const height = card.offsetHeight
  const caret = props.caret?.()
  const x = props.pointer?.x ?? caret?.left ?? left
  const y = props.pointer?.y ?? caret?.bottom ?? editorTop
  const topOfCaret = props.pointer?.y ?? caret?.top ?? y
  const targetLeft = x + 12 + width <= right ? x + 12 : x - width - 12
  const targetTop = y + 11 + height <= bottom ? y + 11 : topOfCaret - height - 9
  card.style.left = clamp(pinnedPosition?.x ?? targetLeft, left, right - width) + 'px'
  card.style.top = clamp(pinnedPosition?.y ?? targetTop, editorTop, bottom - height) + 'px'
}

function startDrag(event) {
  if (event.button !== 0 || event.target.closest('button')) return
  const bounds = popup.value.getBoundingClientRect()
  dragging = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  event.currentTarget.setPointerCapture(event.pointerId)
  event.preventDefault()
}

function moveDrag(event) {
  if (dragging?.id !== event.pointerId) return
  pinnedPosition = { x: event.clientX - dragging.x, y: event.clientY - dragging.y }
  place()
}

function endDrag(event) {
  if (dragging?.id === event.pointerId) dragging = null
}

async function readPending() {
  if (running || !pending) return
  const { line, ticket } = pending
  pending = null
  running = true
  try {
    const result = await props.request(line)
    if (ticket === generation) attribution.value = result
  } catch (error) {
    if (ticket === generation) emit('error', error)
  } finally {
    running = false
    if (pending) void readPending()
  }
}

watch([() => props.opened, () => props.line, () => props.revision, () => props.repository], () => {
  const ticket = ++generation
  clearTimeout(timer)
  pending = null
  attribution.value = null
  if (!props.opened) return
  timer = setTimeout(() => {
    if (ticket !== generation) return
    pending = { line: props.line, ticket }
    void readPending()
  }, 80)
}, { immediate: true })

watch([visible, () => props.opened], ([show, opened]) => {
  if (!popup.value) return
  if (show) {
    if (!popup.value.matches(':popover-open')) popup.value.showPopover()
    place()
  } else {
    if (!opened) pinnedPosition = null
    dragging = null
    if (popup.value.matches(':popover-open')) popup.value.hidePopover()
  }
}, { flush: 'post' })

watch([() => props.line, () => props.column, () => props.pointer], place, { flush: 'post' })

onMounted(() => {
  resizeObserver = new ResizeObserver(place)
  const group = anchor.value?.closest('.editor-group')
  if (group) resizeObserver.observe(group)
  if (popup.value) resizeObserver.observe(popup.value)
  window.addEventListener('resize', place)
})
onBeforeUnmount(() => {
  generation++
  clearTimeout(timer)
  pending = null
  resizeObserver?.disconnect()
  window.removeEventListener('resize', place)
})

function showCommit() {
  emit('commit', attribution.value)
}
</script>

<template>
  <button ref="anchor" type="button" class="blame-button" aria-label="逐行追溯" title="逐行追溯"
    aria-haspopup="dialog" :aria-pressed="opened" :aria-expanded="visible" @click="emit('toggle', !opened)">
    <GitCommitHorizontal :size="16" />
  </button>
  <aside ref="popup" popover="manual" class="blame-popup" role="dialog" aria-label="Git 逐行追溯">
    <header title="拖动提交信息卡片" @pointerdown="startDrag" @pointermove="moveDrag"
      @pointerup="endDrag" @pointercancel="endDrag" @lostpointercapture="endDrag">
      <span><GitCommitHorizontal :size="17" /><strong>提交信息</strong><small>第 {{ line }} 行</small></span>
      <button type="button" aria-label="关闭逐行追溯" @click="emit('toggle', false)"><X :size="16" /></button>
    </header>
    <div class="blame-body" aria-live="polite" tabindex="0" role="region" aria-label="提交内容">
      <template v-if="attribution?.id">
        <h3>{{ attribution.subject || '无提交标题' }}</h3>
        <p>{{ attribution.author }}<template v-if="attribution.authorTime"> · {{ dateFormat.format(attribution.authorTime * 1000) }}</template></p>
      </template>
    </div>
    <footer v-if="attribution?.id">
      <code :title="attribution.id">{{ attribution.id.slice(0, 9) }}</code>
      <button type="button" @click="showCommit">查看提交详情</button>
    </footer>
  </aside>
</template>

<style scoped>
.blame-button { display: grid; place-items: center; width: 26px; height: 24px; color: var(--muted); border-radius: 5px; }
.blame-button:hover, .blame-button[aria-pressed='true'] { color: var(--accent-text); background: var(--hover); }
.blame-popup {
  position: fixed; inset: auto; box-sizing: border-box; margin: 0; padding: 0;
  overflow: hidden; white-space: normal; border: 1px solid var(--popup-border); border-radius: 13px;
  font: 13px/1.55 var(--interface-font, "Segoe UI", "Microsoft YaHei UI", sans-serif);
  color: var(--text); background: color-mix(in srgb, var(--popup-bg) 86%, transparent);
  backdrop-filter: blur(18px) saturate(1.35); box-shadow: var(--popup-shadow), inset 0 1px 0 #ffffff30;
}
.blame-popup:popover-open { display: flex; flex-direction: column; }
.blame-popup header, .blame-popup header > span, .blame-popup footer {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0;
}
.blame-popup header { flex: none; padding: 8px 11px 8px 14px; border-bottom: 1px solid var(--fine);
  cursor: grab; touch-action: none; user-select: none; }
.blame-popup header:active { cursor: grabbing; }
.blame-popup header svg, .blame-popup header small { color: var(--accent-text); }
.blame-popup strong, .blame-popup h3 { color: var(--title); }
.blame-popup small { padding: 1px 7px; border-radius: 5px; background: var(--hover); font-size: 11px; }
.blame-body { min-height: 0; max-height: 166px; padding: 10px 14px; overflow-y: auto;
  overscroll-behavior: contain; scrollbar-gutter: stable; user-select: text; }
.blame-body:focus-visible { outline: 1px solid var(--accent-text); outline-offset: -2px; }
.blame-popup h3 { margin: 0 0 4px; font-size: 14px; font-weight: 620; overflow-wrap: anywhere; }
.blame-popup p { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.blame-popup footer { flex: none; padding: 7px 10px 7px 14px; border-top: 1px solid var(--fine); }
.blame-popup code { color: var(--muted); font-size: 11px; }
.blame-popup button { display: inline-flex; align-items: center; padding: 4px 6px; border-radius: 5px; color: var(--accent-text); }
.blame-popup button:hover, .blame-popup button:focus-visible { background: var(--hover); }
</style>
