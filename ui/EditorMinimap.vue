<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { highlightTree } from '@lezer/highlight'

const props = defineProps({
  syntax: Object,
  cppSyntax: Object,
  semantic: Object,
  highlighter: Object,
  range: Array,
  controls: String,
  dark: Boolean,
})
const emit = defineEmits(['reveal'])
const canvas = ref(null)
const colorProbe = ref(null)
const doc = computed(() => props.syntax?.doc)
const height = ref(0)
const lineHeight = computed(() => Math.min(3, height.value / (doc.value?.lines || 1)))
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
let paintedCpp
let paintedDark
let paintedScale
const scaleFactor = () => Math.min(devicePixelRatio || 1, 2)

function draw() {
  const surface = canvas.value
  if (!surface) return
  const rectangle = surface.getBoundingClientRect()
  height.value = rectangle.height
  if (!rectangle.width || !height.value) return
  // The 108 code columns never reflow. Let CSS scale the same bitmap when a sidebar moves.
  const inkWidth = 72
  const scale = scaleFactor()
  const pixelWidth = Math.round(inkWidth * scale)
  const pixelHeight = Math.round(height.value * scale)
  if (paintedCpp && props.cppSyntax === paintedCpp && props.syntax?.doc !== paintedCpp.doc &&
    paintedDark === props.dark && surface.width === pixelWidth && surface.height === pixelHeight) return
  if (surface.width !== pixelWidth) surface.width = pixelWidth
  if (surface.height !== pixelHeight) surface.height = pixelHeight
  const context = surface.getContext('2d')
  if (!context) return
  paintedScale = scale
  context.setTransform(scale, 0, 0, scale, 0, 0)
  context.clearRect(0, 0, pixelWidth / scale, pixelHeight / scale)
  if (!props.syntax) return

  const { doc, tree, tabSize, target, cpp } = props.syntax
  const cppSpans = props.cppSyntax?.doc === doc ? props.cppSyntax.spansAt : null
  paintedCpp = cppSpans ? props.cppSyntax : null
  paintedDark = props.dark
  const semantic = props.semantic?.doc === doc ? props.semantic.ranges : null
  const step = Math.max(1, Math.ceil(2 / lineHeight.value))
  const columns = 108
  const unit = inkWidth / columns
  const normal = getComputedStyle(surface).color
  const colors = new Map()
  const sampled = []
  for (let number = 1; number <= doc.lines; number += step) {
    const { from, to } = doc.line(number)
    const end = Math.min(to, from + columns)
    if (from < end) sampled.push({ from, to: end, number, inks: Array(end - from).fill('') })
  }

  const highlightEnd = Math.min(tree.length, target)
  let firstSample = 0
  // Walk the tree once. Starting over at every sample would repeatedly scan
  // earlier parts of the file, especially when most lines are off screen.
  if (!cpp)
    highlightTree(
      tree,
      props.highlighter,
      (start, end, classes) => {
        while (firstSample < sampled.length && sampled[firstSample].to <= start) firstSample += 1
        for (
          let index = firstSample;
          index < sampled.length && sampled[index].from < end;
          index++
        ) {
          const { from, inks } = sampled[index]
          inks.fill(classes, Math.max(0, start - from), Math.min(inks.length, end - from))
        }
      },
      0,
      highlightEnd,
    )
  for (const { from, to, number, inks } of sampled) {
    const prefix = doc.sliceString(from, to)
    if (cppSpans && from < target) {
      for (const span of cppSpans(number))
        inks.fill(span.classes, span.from, Math.min(span.to, target - from))
    }
    // A cfg span can overlap semantic colors. Apply the tint after both sets of inks.
    let inactive
    semantic?.between(from, to, (start, end, mark) => {
      const left = Math.max(0, start - from)
      const right = Math.min(inks.length, end - from)
      if (mark.spec.inactive) {
        inactive ??= new Uint8Array(inks.length)
        inactive.fill(1, left, right)
      } else inks.fill(mark.spec.class, left, right)
    })
    if (inactive) {
      for (let i = 0; i < inks.length; i++)
        if (inactive[i]) inks[i] += ' cm-inactive-code'
    }

    let column = 0
    let index = 0
    const top = (number - 1) * lineHeight.value
    while (index < prefix.length && column < columns) {
      if (/\s/.test(prefix[index])) {
        column += prefix[index] === '\t' ? tabSize - (column % tabSize) : 1
        index += 1
        continue
      }
      const start = index
      const classes = inks[index]
      while (index < prefix.length && inks[index] === classes && !/\s/.test(prefix[index]))
        index += 1
      const length = Math.min(index - start, columns - column)
      if (classes && !colors.has(classes)) {
        colorProbe.value.className = classes
        colors.set(classes, getComputedStyle(colorProbe.value).webkitTextFillColor)
      }
      context.fillStyle = colors.get(classes) ?? normal
      context.fillRect(
        column * unit,
        top,
        length * unit,
        Math.min(lineHeight.value * step, 1.5),
      )
      column += length
    }
  }
}
function schedule() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(draw)
}
function reveal(event) {
  if (!doc.value || !lineHeight.value) return
  const top = event.currentTarget.getBoundingClientRect().top
  const line = Math.floor((event.clientY - top) / lineHeight.value) + 1
  emit('reveal', Math.max(1, Math.min(doc.value.lines, line)))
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
    End: doc.value?.lines || 1,
  }
  if (!Object.hasOwn(targets, event.key)) return
  event.preventDefault()
  emit('reveal', Math.max(1, Math.min(doc.value?.lines || 1, targets[event.key])))
}
watch(() => [props.syntax, props.cppSyntax, props.semantic, props.highlighter, props.dark], schedule)
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry.contentRect.height !== height.value || paintedScale !== scaleFactor()) schedule()
  })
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
    <span ref="colorProbe" hidden aria-hidden="true"></span>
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
  color: var(--code-ink, var(--text));
  background: var(--surface);
  cursor: ns-resize;
  touch-action: none;
}
.editor-minimap canvas {
  display: block;
  width: calc(100% - 12px);
  margin-inline: 6px;
  height: 100%;
  opacity: 0.87;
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
