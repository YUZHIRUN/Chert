<script setup>
import { ref } from 'vue'

const props = defineProps({
  label: String,
  controls: String,
  hint: String,
  value: Number,
  minimum: Number,
  maximum: Number,
  reverse: Boolean,
})
const emit = defineEmits(['resize', 'reset'])
const dragging = ref(false)
let drag
function start(event) {
  if (event.button !== 0 || !event.isPrimary) return
  event.preventDefault()
  event.currentTarget.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, width: props.value }
  dragging.value = true
}

function move(event) {
  if (event.pointerId !== drag?.id || (event.clientX === drag.x && props.value === drag.width))
    return
  emit('resize', drag.width + (event.clientX - drag.x) * (props.reverse ? -1 : 1))
}

function finish(event) {
  if (event.pointerId !== drag?.id) return
  if (event.type === 'pointerup') move(event)
  drag = null
  dragging.value = false
  if (event.currentTarget.hasPointerCapture(event.pointerId))
    event.currentTarget.releasePointerCapture(event.pointerId)
}

function keydown(event) {
  const targets = {
    ArrowLeft: props.value + (props.reverse ? 16 : -16),
    ArrowRight: props.value + (props.reverse ? -16 : 16),
    Home: props.minimum,
    End: props.maximum,
  }
  if (!Object.hasOwn(targets, event.key)) return
  event.preventDefault()
  emit('resize', targets[event.key])
}
</script>

<template>
  <div
    class="pane-divider"
    :class="{ dragging }"
    role="separator"
    tabindex="0"
    :aria-label="label"
    aria-orientation="vertical"
    :aria-controls="controls"
    :aria-valuemin="Math.round(minimum)"
    :aria-valuemax="Math.round(maximum)"
    :aria-valuenow="Math.round(value)"
    :aria-valuetext="Math.round(value) + ' 像素'"
    :title="hint"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="finish"
    @lostpointercapture="finish"
    @dblclick="emit('reset')"
    @keydown="keydown"
  ></div>
</template>

<style>
.pane-divider {
  position: relative;
  z-index: 2;
  flex: 0 0 8px;
  margin-inline: -4px;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  outline: none;
}
.pane-divider::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 3px;
  width: 2px;
}
.pane-divider:is(:hover, :focus-visible, .dragging)::before {
  background: var(--primary);
}
.body:has(.pane-divider.dragging),
.body:has(.pane-divider.dragging) * {
  cursor: col-resize;
  user-select: none;
}
</style>
