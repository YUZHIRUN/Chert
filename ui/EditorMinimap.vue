<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({ doc: Object, range: Array, controls: String, dark: Boolean })
const emit = defineEmits(['reveal'])
const canvas = ref(null)
const height = ref(0)
const lineHeight = computed(() => Math.min(3, height.value / (props.doc?.lines || 1)))
const viewportStyle = computed(() => {
  const top = (props.range[0] - 1) * lineHeight.value
  const visible = (props.range[1] - props.range[0] + 1) * lineHeight.value
  return {
    top: top + 'px',
    height: Math.max(0, Math.min(height.value - top, Math.max(7, visible))) + 'px',
  }
})
let observer
let frame = 0
let dragging = false

function draw() {
  const surface = canvas.value
  if (!surface || !props.doc) return
  const rectangle = surface.getBoundingClientRect()
  height.value = rectangle.height
  const width = rectangle.width
  if (!width || !height.value) return
  const scale = Math.min(devicePixelRatio || 1, 2)
  surface.width = Math.round(width * scale)
  surface.height = Math.round(height.value * scale)
  const context = surface.getContext('2d')
  if (!context) return
  context.scale(scale, scale)
  const colors = getComputedStyle(surface)
  const { doc } = props
  const step = Math.max(1, Math.ceil(2 / lineHeight.value))
  const tokens = /\S+/g
  const unit = (width - 12) / 108
  const normal = colors.color
  const accent = colors.getPropertyValue('--syntax-key')
  const muted = colors.getPropertyValue('--muted')
  for (let index = 1; index <= doc.lines; index += step) {
    const line = doc.line(index)
    if (line.from === line.to) continue
    const prefix = doc.sliceString(line.from, Math.min(line.to, line.from + 112))
    for (const segment of prefix.matchAll(tokens)) {
      if (segment.index >= 108) break
      context.fillStyle = /^\s*(\/\/|# |<!--)/.test(prefix)
        ? muted
        : /^(fn|function|let|const|return|if|class|import)$/.test(segment[0])
          ? accent
          : normal
      context.globalAlpha = 0.62
      context.fillRect(
        6 + segment.index * unit,
        (index - 1) * lineHeight.value,
        Math.min(segment[0].length, 108 - segment.index) * unit,
        1.25,
      )
    }
  }
}
function schedule() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(draw)
}
function reveal(event) {
  if (!props.doc) return
  const rectangle = event.currentTarget.getBoundingClientRect()
  const size = Math.min(rectangle.height, 3 * props.doc.lines)
  const ratio = Math.max(0, Math.min(1, (event.clientY - rectangle.top) / size))
  emit('reveal', Math.round(ratio * (props.doc.lines - 1)) + 1)
}
function start(event) {
  if (event.button !== 0 || !event.isPrimary) return
  event.currentTarget.setPointerCapture(event.pointerId)
  dragging = true
  reveal(event)
}
function navigate(event) {
  const targets = {
    ArrowUp: props.range[0] - 1,
    ArrowDown: props.range[0] + 1,
    PageUp: props.range[0] - Math.max(1, props.range[1] - props.range[0]),
    PageDown: props.range[0] + Math.max(1, props.range[1] - props.range[0]),
    Home: 1,
    End: props.doc?.lines || 1,
  }
  if (!Object.hasOwn(targets, event.key)) return
  event.preventDefault()
  emit('reveal', Math.max(1, Math.min(props.doc?.lines || 1, targets[event.key])))
}
watch(() => [props.doc, props.dark], schedule)
onMounted(() => {
  observer = new ResizeObserver(schedule)
  observer.observe(canvas.value)
  schedule()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
})
</script>

<template>
  <div
    class="editor-minimap"
    role="scrollbar"
    aria-label="编辑器小地图"
    :aria-controls="controls"
    aria-orientation="vertical"
    :aria-valuemin="1"
    :aria-valuemax="doc?.lines || 1"
    :aria-valuenow="range[0]"
    tabindex="0"
    @pointerdown="start"
    @pointermove="dragging && reveal($event)"
    @lostpointercapture="dragging = false"
    @keydown="navigate"
  >
    <canvas ref="canvas" aria-hidden="true"></canvas>
    <div class="minimap-viewport" :style="viewportStyle" aria-hidden="true"></div>
  </div>
</template>

<style scoped>
.editor-minimap {
  position: relative;
  overflow: hidden;
  flex: 0 0 auto;
  width: clamp(32px, 12%, 84px);
  height: 100%;
  border-inline-start: 1px solid var(--fine);
  color: var(--syntax-fn);
  background: var(--surface);
  cursor: ns-resize;
  touch-action: none;
}
.editor-minimap canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.minimap-viewport {
  position: absolute;
  inset-inline: 0;
  background: var(--selected);
  border-inline-start: 1px solid var(--primary);
  pointer-events: none;
}
.editor-minimap:focus-visible {
  outline: 1px solid var(--primary);
  outline-offset: -1px;
}
</style>
