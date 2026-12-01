<script setup>
import { ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Folder, FolderOpen, FileCode2, FileText } from '@lucide/vue'
const props = defineProps({
  path: String,
  active: String,
  revision: Number,
  depth: { type: Number, default: 0 },
})
const emit = defineEmits(['open', 'error'])
const entries = ref([]),
  expanded = ref(new Set()),
  loading = ref(false)
let generation = 0
watch(
  [() => props.path, () => props.revision],
  async ([path], previous) => {
    const turn = ++generation
    if (path !== previous?.[0]) {
      entries.value = []
      expanded.value = new Set()
    }
    loading.value = true
    try {
      const result = await window.chert.list(path)
      if (turn === generation) entries.value = result
    } catch (e) {
      if (turn === generation) emit('error', e.message)
    } finally {
      if (turn === generation) loading.value = false
    }
  },
  { immediate: true },
)
function activate(entry) {
  if (!entry.directory) {
    emit('open', entry.path)
    return
  }
  const next = new Set(expanded.value)
  if (!next.delete(entry.path)) next.add(entry.path)
  expanded.value = next
}
</script>
<template>
  <div role="group">
    <div v-if="loading" class="tree-note">正在读取…</div>
    <div v-else-if="!entries.length" class="tree-note">空文件夹</div>
    <template v-for="entry in entries" :key="entry.path">
      <button
        class="tree-row"
        :class="{ selected: active === entry.path }"
        :style="{ '--depth': depth }"
        :title="entry.path"
        :aria-expanded="entry.directory ? expanded.has(entry.path) : undefined"
        @click="activate(entry)"
      >
        <component
          :is="expanded.has(entry.path) ? ChevronDown : ChevronRight"
          v-if="entry.directory"
          :size="12"
        />
        <span v-else class="tree-space" />
        <component
          :is="
            entry.directory
              ? expanded.has(entry.path)
                ? FolderOpen
                : Folder
              : entry.name.includes('.')
                ? FileCode2
                : FileText
          "
          :size="15"
        />
        <span>{{ entry.name }}</span>
      </button>
      <FileTree
        v-if="entry.directory && expanded.has(entry.path)"
        :path="entry.path"
        :active="active"
        :depth="depth + 1"
        :revision="revision"
        @open="emit('open', $event)"
        @error="emit('error', $event)"
      />
    </template>
  </div>
</template>
