<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowReactive, watch } from 'vue'
import {
  ChevronsDown,
  ChevronsUp,
  Crosshair,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
} from '@lucide/vue'

const props = defineProps({ path: String, active: String, revision: Number })
const emit = defineEmits(['open', 'error'])
const tree = ref(null)
const rootOpen = ref(true)
const expanded = shallowReactive(new Set())
const entriesByPath = shallowReactive(new Map())
const pending = shallowReactive(new Map())
const failed = shallowReactive(new Set())
const busy = ref(false)
let generation = 0
let navigation = 0

const pathKey = (path) => path.replaceAll('\\', '/')
const within = (path, parent) => pathKey(path).startsWith(pathKey(parent).replace(/\/$/, '') + '/')
const rootName = computed(() => props.path.split(/[\\/]/).filter(Boolean).at(-1) || props.path)
const canReveal = computed(() => props.active && within(props.active, props.path))
const visible = computed(() => {
  const rows = []
  function add(path, depth) {
    for (const entry of entriesByPath.get(path) ?? []) {
      rows.push({ ...entry, depth })
      if (entry.directory && expanded.has(entry.path)) add(entry.path, depth + 1)
    }
  }
  if (rootOpen.value) add(props.path, 1)
  return rows
})
const closedFolders = computed(() =>
  visible.value.filter((entry) => entry.directory && !expanded.has(entry.path)),
)

function load(path) {
  if (entriesByPath.has(path)) return Promise.resolve(entriesByPath.get(path))
  if (pending.has(path)) return pending.get(path)
  const current = generation
  failed.delete(path)
  const request = window.chert
    .list(path)
    .then((entries) => {
      if (current === generation) {
        entriesByPath.set(path, entries)
        return entries
      }
      return []
    })
    .catch((error) => {
      if (current === generation) {
        failed.add(path)
        emit('error', error.message)
      }
      return []
    })
    .finally(() => {
      if (pending.get(path) === request) pending.delete(path)
    })
  pending.set(path, request)
  return request
}

function expand(entry) {
  expanded.add(entry.path)
  return load(entry.path)
}

function activate(entry) {
  ++navigation
  if (!entry.directory) emit('open', entry.path)
  else if (!expanded.delete(entry.path)) expand(entry)
}

function toggleRoot() {
  ++navigation
  rootOpen.value = !rootOpen.value
  if (rootOpen.value) load(props.path)
}

function collapseAll() {
  ++navigation
  expanded.clear()
  rootOpen.value = true
  load(props.path)
}

async function expandLevel() {
  if (!rootOpen.value) {
    toggleRoot()
    return
  }
  const current = generation
  ++navigation
  busy.value = true
  await Promise.all(closedFolders.value.map(expand))
  if (current === generation) busy.value = false
}

async function reveal() {
  const target = props.active
  const current = generation
  const turn = ++navigation
  const currentTarget = () =>
    current === generation && turn === navigation && target === props.active
  rootOpen.value = true
  let directory = props.path
  while (currentTarget()) {
    const entries = await load(directory)
    if (!currentTarget()) return
    const next = entries.find((entry) => entry.directory && within(target, entry.path))
    if (!next) {
      await nextTick()
      if (!currentTarget()) return
      const row = tree.value?.querySelector('.tree-row.selected')
      if (row) row.scrollIntoView({ block: 'nearest' })
      else if (!failed.has(directory)) emit('error', '当前文件在项目树中找不到。')
      return
    }
    directory = next.path
    expanded.add(directory)
  }
}

watch(
  [() => props.path, () => props.revision],
  async ([path], previous) => {
    const current = ++generation
    ++navigation
    busy.value = false
    if (path !== previous?.[0]) {
      expanded.clear()
      rootOpen.value = true
    }
    entriesByPath.clear()
    pending.clear()
    failed.clear()
    async function refresh(directory) {
      const entries = await load(directory)
      if (current !== generation) return
      await Promise.all(
        entries
          .filter((entry) => entry.directory && expanded.has(entry.path))
          .map((entry) => refresh(entry.path)),
      )
    }
    await refresh(path)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  ++generation
})
</script>

<template>
  <div class="project-tools side-head">
    <h2>项目</h2>
    <div role="group" aria-label="项目文件树操作">
      <button aria-label="定位当前文件" title="定位当前文件" :disabled="!canReveal" @click="reveal">
        <Crosshair :size="15" />
      </button>
      <button
        aria-label="展开一级"
        title="展开一级"
        :disabled="busy || (rootOpen && !closedFolders.length)"
        @click="expandLevel"
      >
        <ChevronsDown :size="15" />
      </button>
      <button
        aria-label="折叠所有目录"
        title="折叠所有目录"
        :disabled="!expanded.size"
        @click="collapseAll"
      >
        <ChevronsUp :size="15" />
      </button>
    </div>
  </div>
  <div ref="tree" class="tree-scroll" role="group" aria-label="项目文件">
    <button
      class="tree-row tree-root"
      :style="{ '--depth': 0 }"
      :aria-expanded="rootOpen"
      :title="path"
      @click="toggleRoot"
    >
      <component :is="rootOpen ? ChevronDown : ChevronRight" :size="12" />
      <component :is="rootOpen ? FolderOpen : Folder" :size="15" />
      <span>{{ rootName }}</span>
    </button>
    <template v-if="rootOpen">
      <div v-if="pending.has(path)" class="tree-note tree-child-note">正在读取…</div>
      <div v-else-if="!failed.has(path) && !visible.length" class="tree-note tree-child-note">
        空文件夹
      </div>
      <template v-for="entry in visible" :key="entry.path">
        <button
          class="tree-row"
          :class="{ selected: active && pathKey(active) === pathKey(entry.path) }"
          :style="{ '--depth': entry.depth }"
          :title="entry.path"
          :aria-expanded="entry.directory ? expanded.has(entry.path) : undefined"
          @click="activate(entry)"
        >
          <component
            v-if="entry.directory"
            :is="expanded.has(entry.path) ? ChevronDown : ChevronRight"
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
        <div
          v-if="entry.directory && expanded.has(entry.path) && pending.has(entry.path)"
          class="tree-note tree-child-note"
          :style="{ '--depth': entry.depth }"
        >
          正在读取…
        </div>
        <div
          v-else-if="
            entry.directory &&
            expanded.has(entry.path) &&
            entriesByPath.get(entry.path)?.length === 0
          "
          class="tree-note tree-child-note"
          :style="{ '--depth': entry.depth }"
        >
          空文件夹
        </div>
      </template>
    </template>
  </div>
</template>
