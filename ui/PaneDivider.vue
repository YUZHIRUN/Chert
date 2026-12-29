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
  horizontal: Boolean,
})
const emit = defineEmits(['resize', 'reset'])
const dragging = ref(false)
let drag
const position = (event) => props.horizontal ? event.clientY : event.clientX
function start(event) {
  if (event.button !== 0 || !event.isPrimary) return
  event.preventDefault()
  event.currentTarget.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, position: position(event), size: props.value }
  dragging.value = true
}

function move(event) {
  if (event.pointerId !== drag?.id || (position(event) === drag.position && props.value === drag.size))
    return
  emit('resize', drag.size + (position(event) - drag.position) * (props.reverse ? -1 : 1))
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
    [props.horizontal ? 'ArrowUp' : 'ArrowLeft']: props.value + (props.reverse ? 16 : -16),
    [props.horizontal ? 'ArrowDown' : 'ArrowRight']: props.value + (props.reverse ? -16 : 16),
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
    :class="{ dragging, horizontal, reverse }"
    role="separator"
    tabindex="0"
    :aria-label="label"
    :aria-orientation="horizontal ? 'horizontal' : 'vertical'"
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
  width: 1px;
}
.pane-divider.reverse:not(.horizontal)::before {
  inset-inline-start: 4px;
}
.pane-divider:is(:hover, :focus-visible, .dragging)::before {
  background: var(--primary);
}
.body:has(.pane-divider.dragging),
.body:has(.pane-divider.dragging) * {
  cursor: col-resize;
  user-select: none;
}
.pane-divider.horizontal {
  margin-inline: 0;
  margin-block: -4px;
  cursor: row-resize;
}
.pane-divider.horizontal::before {
  inset-inline: 0;
  inset-block: 3px auto;
  width: auto;
  height: 1px;
}
.pane-divider.horizontal.pane-divider-grip::before {
  inset-block-start: 4px;
  background: var(--fine);
}
.pane-divider-grip::after {
  content: '';
  position: absolute;
  inset-block-start: 3px;
  inset-inline-start: calc(50% - 12px);
  width: 24px;
  height: 2px;
  border-radius: 2px;
  background: var(--line);
}
.pane-divider-grip:is(:hover, :focus-visible, .dragging)::after {
  background: var(--primary);
}
.body:has(.pane-divider.horizontal.dragging),
.body:has(.pane-divider.horizontal.dragging) * {
  cursor: row-resize;
}
</style>
