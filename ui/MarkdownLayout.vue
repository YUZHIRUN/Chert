<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import PaneDivider from './PaneDivider.vue'

const props = defineProps({ mode: { type: String, required: true }, controls: String })
const content = ref(null)
const width = ref(0)
const ratio = ref(0.5)
const minimum = computed(() => Math.min(180, Math.round(width.value * 0.28)))
const sourceWidth = computed(() =>
  Math.min(width.value - minimum.value, Math.max(minimum.value, width.value * ratio.value)),
)
let observer
function resize(value) {
  if (width.value) ratio.value = Math.max(0.18, Math.min(0.82, value / width.value))
}
watch(
  () => [props.mode, content.value],
  ([mode, surface]) => {
    observer?.disconnect()
    if (mode !== 'split' || !surface) return
    const measure = () => (width.value = surface.clientWidth)
    measure()
    observer = new ResizeObserver(measure)
    observer.observe(surface)
  },
  { flush: 'post' },
)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="content" class="document-surface">
    <div
      :id="controls"
      v-show="mode !== 'preview'"
      class="source-surface"
      :style="mode === 'split' && width ? { flex: '0 0 ' + sourceWidth + 'px' } : undefined"
    >
      <slot />
    </div>
    <PaneDivider
      v-if="mode === 'split'"
      class="editor-divider"
      label="调整源码与 Markdown 预览宽度"
      hint="拖动调整，双击等分"
      :controls="controls"
      :value="sourceWidth"
      :minimum="minimum"
      :maximum="width - minimum"
      @resize="resize"
      @reset="ratio = 0.5"
    />
    <slot v-if="mode !== 'source'" name="preview" />
  </div>
</template>

<style scoped>
.document-surface,
.source-surface {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.document-surface {
  overflow: hidden;
}
</style>
