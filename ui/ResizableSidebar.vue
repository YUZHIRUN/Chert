<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import PaneDivider from './PaneDivider.vue'

defineProps({ reverse: Boolean })
const ratio = defineModel({ type: Number, default: null })
const sidebar = ref(null)
const available = ref(0)
const defaultWidth = ref(248)
let observer

const maximum = computed(() => Math.max(0, available.value - 360))
const minimum = computed(() => Math.min(180, maximum.value))
const clamp = (value) => Math.round(Math.max(minimum.value, Math.min(value, maximum.value)))
const width = computed(() =>
  clamp(ratio.value == null ? defaultWidth.value : ratio.value * available.value),
)

function measure() {
  const panel = sidebar.value
  const frame = panel.parentElement.getBoundingClientRect()
  available.value = frame.width - (panel.parentElement.querySelector('.rail')?.offsetWidth || 0)
  defaultWidth.value = Math.max(208, Math.min(248, frame.width * 0.21))
}

function resize(value) {
  if (available.value > 0) ratio.value = clamp(value) / available.value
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
  <PaneDivider
    label="调整侧栏宽度"
    controls="workspace-sidebar"
    hint="拖动调整侧栏宽度，双击恢复默认"
    :reverse="reverse"
    :minimum="minimum"
    :maximum="maximum"
    :value="width"
    @resize="resize"
    @reset="ratio = null"
  />
</template>
