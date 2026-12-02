<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'

const ratio = defineModel({ type: Number, default: null })
const sidebar = ref(null)
const available = ref(0)
const defaultWidth = ref(248)
const dragging = ref(false)
let observer
let drag

const maximum = computed(() => Math.max(0, available.value - 360))
const minimum = computed(() => Math.min(180, maximum.value))
const clamp = (value) => Math.round(Math.max(minimum.value, Math.min(value, maximum.value)))
const width = computed(() =>
  clamp(ratio.value == null ? defaultWidth.value : ratio.value * available.value),
)

function measure() {
  const panel = sidebar.value
  const frame = panel.parentElement.getBoundingClientRect()
  available.value = frame.right - panel.getBoundingClientRect().left
  defaultWidth.value = Math.max(208, Math.min(248, frame.width * 0.21))
}

function resize(value) {
  if (available.value > 0) ratio.value = clamp(value) / available.value
}

function start(event) {
  if (event.button !== 0 || !event.isPrimary) return
  event.preventDefault()
  event.currentTarget.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, width: width.value }
  dragging.value = true
}

function move(event) {
  if (event.pointerId !== drag?.id || (event.clientX === drag.x && width.value === drag.width))
    return
  resize(drag.width + event.clientX - drag.x)
}

function finish(event) {
  if (event.pointerId !== drag?.id) return
  drag = null
  dragging.value = false
  if (event.currentTarget.hasPointerCapture(event.pointerId))
    event.currentTarget.releasePointerCapture(event.pointerId)
}

function keydown(event) {
  const targets = {
    ArrowLeft: width.value - 16,
    ArrowRight: width.value + 16,
    Home: minimum.value,
    End: maximum.value,
  }
  if (!Object.hasOwn(targets, event.key)) return
  event.preventDefault()
  resize(targets[event.key])
}

onMounted(() => {
  measure()
  observer = new ResizeObserver(measure)
  observer.observe(sidebar.value.parentElement)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <aside
    ref="sidebar"
    id="workspace-sidebar"
    class="side"
    :style="available ? { width: width + 'px' } : undefined"
  >
    <slot />
  </aside>
  <div
    class="side-splitter"
    :class="{ dragging }"
    role="separator"
    tabindex="0"
    aria-label="调整侧栏宽度"
    aria-orientation="vertical"
    aria-controls="workspace-sidebar"
    :aria-valuemin="minimum"
    :aria-valuemax="maximum"
    :aria-valuenow="width"
    :aria-valuetext="width + ' 像素'"
    title="拖动调整侧栏宽度，双击恢复默认"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="finish"
    @lostpointercapture="finish"
    @dblclick="ratio = null"
    @keydown="keydown"
  ></div>
</template>

<style>
.side-splitter {
  position: relative;
  z-index: 2;
  flex: 0 0 8px;
  margin-inline: -4px;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  outline: none;
}
.side-splitter::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 3px;
  width: 2px;
}
.side-splitter:is(:hover, :focus-visible, .dragging)::before {
  background: var(--primary);
}
.body:has(> .side-splitter.dragging),
.body:has(> .side-splitter.dragging) * {
  cursor: col-resize;
  user-select: none;
}
</style>
