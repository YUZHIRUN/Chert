<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import PaneDivider from './PaneDivider.vue'

const props = defineProps({ groups: { type: Array, required: true } })
const emit = defineEmits(['resize'])
const grid = ref(null)
const available = ref(0)
const minimum = computed(() => Math.min(160, (available.value * 0.75) / props.groups.length))
let observer

const widths = computed(() => {
  let remaining = available.value
  let weight = props.groups.reduce((total, group) => total + group.weight, 0)
  const ordered = props.groups.map((group, index) => ({ weight: group.weight, index }))
  ordered.sort((left, right) => left.weight - right.weight)
  const sizes = []
  // Reserve the minimum for undersized panes before sharing the rest proportionally.
  for (const [position, group] of ordered.entries()) {
    const width =
      position === ordered.length - 1
        ? remaining
        : Math.max(minimum.value, (remaining * group.weight) / weight)
    sizes[group.index] = width
    remaining -= width
    weight -= group.weight
  }
  return sizes
})
function resize(index, width) {
  const next = [...widths.value]
  const pair = next[index] + next[index + 1]
  next[index] = Math.max(minimum.value, Math.min(width, pair - minimum.value))
  next[index + 1] = pair - next[index]
  emit('resize', next)
}
onMounted(() => {
  const measure = () => {
    available.value = grid.value.clientWidth
  }
  measure()
  observer = new ResizeObserver(measure)
  observer.observe(grid.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="grid" class="editor-grid">
    <template v-for="(group, index) in groups" :key="group.id">
      <PaneDivider
        v-if="index"
        class="editor-divider"
        :label="'调整第 ' + index + ' 和第 ' + (index + 1) + ' 栏宽度'"
        :controls="'editor-group-' + groups[index - 1].id"
        hint="拖动调整相邻编辑区，双击等分两栏"
        :value="widths[index - 1]"
        :minimum="minimum"
        :maximum="widths[index - 1] + widths[index] - minimum"
        @resize="(width) => resize(index - 1, width)"
        @reset="resize(index - 1, (widths[index - 1] + widths[index]) / 2)"
      />
      <slot :group="group" :index="index" :width="available ? widths[index] : null" />
    </template>
  </div>
</template>

<style>
.editor-divider::before {
  background: var(--line);
  width: 1px;
}
.editor-divider:is(:hover, :focus-visible, .dragging)::before {
  width: 2px;
}
</style>
