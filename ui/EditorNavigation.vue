<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import FileGlyph from './FileGlyph.vue'
import {
  Braces,
  ChevronLeft,
  ChevronRight,
  Code2,
  FileText,
  Folder,
  FolderOpen,
  Hash,
  ListTree,
  Search,
  X,
} from '@lucide/vue'
import { owningRoot, pathKey, workspacePathLabel, workspaceRootLabels } from './workspacePaths.js'

const props = defineProps({
  tab: { type: Object, required: true },
  roots: { type: Array, required: true },
})
const emit = defineEmits(['open', 'jump'])
const dialog = ref(null)
const finder = ref(null)
const fileButton = ref(null)
const trail = ref(null)
const mode = ref('')
const filter = ref('')
const directory = ref('')
const busy = ref(false)
const message = ref('')
const entries = shallowRef([])
const active = ref(0)
const anchor = shallowRef(null)
const geometry = ref({})
const perPage = 80
let generation = 0
let timer

const root = computed(() => owningRoot(props.tab.path, props.roots))
const directoryCrumbs = computed(() => {
  if (!root.value) return []
  const label = workspaceRootLabels(props.roots).get(root.value) || root.value
  const segments = [{ path: root.value, label }]
  const rootLength = root.value.replace(/[\\/]+$/, '').length
  const path = props.tab.path
  const relative = path.slice(rootLength)
  for (const part of relative.matchAll(/[^\\/]+(?=[\\/])/g)) {
    const end = rootLength + part.index + part[0].length
    segments.push({ path: path.slice(0, end), label: part[0] })
  }
  return segments
})
const externalDirectory = computed(() => {
  if (!props.tab.path || root.value) return ''
  return props.tab.path.slice(
    0,
    Math.max(0, props.tab.path.lastIndexOf('/'), props.tab.path.lastIndexOf('\\')) + 1,
  )
})
const canGoUp = computed(
  () => root.value && directory.value && pathKey(directory.value) !== pathKey(root.value),
)
const visible = computed(() => {
  const query = filter.value.trim().toLocaleLowerCase()
  return query
    ? entries.value.filter(
        (item) =>
          item.name.toLocaleLowerCase().includes(query) ||
          item.scope?.toLocaleLowerCase().includes(query),
      )
    : entries.value
})
const page = computed(() => Math.floor(active.value / perPage))
const pageCount = computed(() => Math.ceil(visible.value.length / perPage))
const shown = computed(() => visible.value.slice(page.value * perPage, (page.value + 1) * perPage))
const caption = computed(() => (mode.value === 'outline' ? '当前文件大纲' : '浏览目录'))
const inputCaption = computed(() => (mode.value === 'outline' ? '筛选文件符号' : '筛选目录内容'))
const listId = useId()
watch(
  filter,
  () => {
    active.value = 0
  },
  { flush: 'sync' },
)

function align() {
  if (!dialog.value?.open || !anchor.value) return
  const rect = anchor.value.getBoundingClientRect()
  const width = Math.min(380, Math.max(0, window.innerWidth - 16))
  const height = Math.min(398, Math.max(120, window.innerHeight - 16))
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  const below = window.innerHeight - rect.bottom - 12
  const above = rect.top - 12
  const top =
    below >= height || below >= above ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)
  geometry.value = {
    left: left + 'px',
    top: Math.min(top, Math.max(8, window.innerHeight - 128)) + 'px',
    width: width + 'px',
    maxHeight:
      Math.min(height, top > rect.top ? Math.max(120, below) : Math.max(120, above)) + 'px',
  }
}
function close() {
  generation++
  clearTimeout(timer)
  mode.value = ''
  entries.value = []
  if (dialog.value?.open) dialog.value.close()
  window.removeEventListener('resize', align)
}
async function open(kind, button) {
  mode.value = kind
  anchor.value = button || fileButton.value
  message.value = ''
  filter.value = ''
  entries.value = []
  active.value = 0
  busy.value = true
  await nextTick()
  if (mode.value !== kind || !dialog.value) return false
  if (!dialog.value.open) dialog.value.showModal()
  align()
  window.addEventListener('resize', align)
  finder.value?.focus()
  return true
}
function refreshOutline(delay = 0) {
  const token = ++generation
  clearTimeout(timer)
  const { state, text, language, path } = props.tab
  entries.value = []
  busy.value = true
  message.value = ''
  const current = () => token === generation && mode.value === 'outline'
  timer = setTimeout(async () => {
    try {
      const { documentOutline, supportsOutline } = await import('./documentOutline.js')
      if (!current()) return
      if (!supportsOutline(language)) {
        message.value = '当前文件类型尚未提供大纲。'
        return
      }
      const rows = await documentOutline(state, text, language, current, path)
      if (current()) {
        entries.value = rows
        active.value = 0
        if (!rows.length) message.value = '当前文件没有可导航的符号。'
      }
    } catch (error) {
      if (current()) message.value = '读取文件大纲失败。' + String(error.message || error)
    } finally {
      if (current()) busy.value = false
    }
  }, delay)
}
async function showOutline() {
  if (await open('outline', fileButton.value)) refreshOutline()
}
async function loadDirectory(path) {
  const token = ++generation
  directory.value = path
  busy.value = true
  message.value = ''
  entries.value = []
  active.value = 0
  filter.value = ''
  try {
    const items = await window.chert.list(path)
    if (token !== generation) return
    entries.value = items
    if (!items.length) message.value = '此目录为空。'
  } catch (error) {
    if (token === generation)
      message.value = String(error.message || error).replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        '',
      )
  } finally {
    if (token === generation) busy.value = false
  }
}
async function showDirectory(crumb, event) {
  if (await open('directory', event.currentTarget)) await loadDirectory(crumb.path)
}
function parentDirectory() {
  if (!canGoUp.value) return
  const boundary = Math.max(directory.value.lastIndexOf('/'), directory.value.lastIndexOf('\\'))
  const parent = directory.value.slice(0, boundary)
  loadDirectory(parent.length <= root.value.length ? root.value : parent)
  finder.value?.focus()
}
function select(item) {
  if (busy.value || !item) return
  if (mode.value === 'outline') {
    close()
    emit('jump', { line: item.line, column: item.column })
  } else if (item.directory) {
    loadDirectory(item.path)
    finder.value?.focus()
  } else {
    close()
    emit('open', item.path)
  }
}
function move(index) {
  active.value = Math.max(0, Math.min(visible.value.length - 1, index))
  nextTick(() =>
    dialog.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }),
  )
}
function onKey(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (event.target !== finder.value) return
  const steps = { ArrowDown: 1, ArrowUp: -1, PageDown: perPage, PageUp: -perPage }
  if (Object.hasOwn(steps, event.key)) {
    event.preventDefault()
    move(active.value + steps[event.key])
  } else if (event.key === 'Enter') {
    event.preventDefault()
    select(visible.value[active.value])
  } else if (event.key === 'ArrowLeft' && event.altKey && mode.value === 'directory') {
    event.preventDefault()
    parentDirectory()
  }
}
function outside(event) {
  if (event.target !== dialog.value) return
  const box = dialog.value.getBoundingClientRect()
  if (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  )
    close()
}
watch(
  () => [props.tab.id, props.tab.path, props.roots],
  () => {
    close()
    nextTick(() => {
      if (trail.value) trail.value.scrollLeft = trail.value.scrollWidth
    })
  },
  { immediate: true },
)
watch(
  () => [props.tab.state?.doc ?? props.tab.text, props.tab.language],
  () => {
    if (mode.value === 'outline') refreshOutline(75)
  },
  { flush: 'sync' },
)
onBeforeUnmount(close)
defineExpose({ showOutline })
</script>

<template>
  <nav class="crumb editor-navigation" aria-label="文件路径">
    <div v-if="directoryCrumbs.length" ref="trail" class="crumb-trail">
      <span v-for="(crumb, index) in directoryCrumbs" :key="crumb.path" class="crumb-segment">
        <button
          type="button"
          :aria-label="'浏览目录 ' + crumb.label"
          :title="crumb.path"
          aria-haspopup="dialog"
          @click="showDirectory(crumb, $event)"
        >
          <FileGlyph v-if="index === 0" folder open project :size="13" /><span>{{
            crumb.label
          }}</span>
        </button>
        <ChevronRight :size="11" aria-hidden="true" />
      </span>
    </div>
    <span v-else-if="externalDirectory" class="external-directory" :title="externalDirectory">{{
      externalDirectory
    }}</span>
    <span v-if="tab.image && !tab.imageSource" class="crumb-file" :title="tab.path">
      <FileGlyph :name="tab.name" :size="13" /><span>{{ tab.name }}</span>
    </span>
    <button
      v-else
      ref="fileButton"
      class="crumb-file"
      type="button"
      aria-label="当前文件大纲"
      :title="(tab.path || tab.name) + ' · 当前文件大纲'"
      aria-haspopup="dialog"
      @click="showOutline"
    >
      <FileGlyph :name="tab.name" :size="13" /><span>{{ tab.name }}</span
      ><ListTree :size="13" aria-hidden="true" />
    </button>
    <slot name="actions" />
  </nav>
  <Teleport to="body">
    <dialog
      ref="dialog"
      data-editor-navigation
      class="navigation-popup"
      :style="geometry"
      :aria-label="caption"
      @keydown="onKey"
      @pointerdown="outside"
      @cancel.prevent="close"
    >
      <div class="navigation-head">
        <button
          v-if="mode === 'directory' && canGoUp"
          type="button"
          class="icon-button"
          aria-label="上一级目录"
          title="上一级目录"
          @click="parentDirectory"
        >
          <ChevronLeft :size="15" />
        </button>
        <ListTree v-else-if="mode === 'outline'" :size="15" />
        <FolderOpen v-else :size="15" />
        <strong>{{ caption }}</strong>
        <span class="navigation-context" :title="mode === 'outline' ? tab.path : directory">{{
          mode === 'outline' ? tab.name : workspacePathLabel(directory, roots)
        }}</span>
        <button
          type="button"
          class="icon-button"
          :aria-label="'关闭' + caption"
          title="关闭"
          @click="close"
        >
          <X :size="14" />
        </button>
      </div>
      <label class="navigation-search">
        <Search :size="14" />
        <input
          ref="finder"
          v-model="filter"
          type="text"
          :aria-label="inputCaption"
          :placeholder="inputCaption"
          :aria-controls="listId"
          :aria-activedescendant="visible.length ? listId + '-' + active : undefined"
          autocomplete="off"
          spellcheck="false"
        />
      </label>
      <div
        :id="listId"
        class="navigation-results"
        role="listbox"
        :aria-label="mode === 'outline' ? '文件符号' : '目录内容'"
        :aria-busy="busy"
      >
        <button
          v-for="(item, index) in shown"
          :id="listId + '-' + (page * perPage + index)"
          :key="page * perPage + index"
          role="option"
          tabindex="-1"
          :aria-label="item.name"
          :aria-selected="page * perPage + index === active"
          :title="
            mode === 'outline' ? [item.scope, item.name].filter(Boolean).join(' › ') : item.path
          "
          :style="{ '--depth': Math.min(item.depth || 0, 4) }"
          @click="select(item)"
        >
          <FileGlyph
            v-if="mode === 'directory'"
            :name="item.name"
            :folder="item.directory"
            :fallback="item.directory ? Folder : FileText"
            :size="14"
          />
          <component
            v-else
            :is="item.kind === '标题' ? Hash : item.kind === '键' ? Braces : Code2"
            :size="14"
          />
          <span class="navigation-name">{{ item.name }}</span>
          <small v-if="mode === 'outline'">{{ item.kind }} · {{ item.line + 1 }}</small>
          <ChevronRight v-else-if="item.directory" :size="12" />
        </button>
      </div>
      <p v-if="!shown.length" class="navigation-empty" role="status">
        {{ busy ? '正在读取…' : message || '没有匹配结果。' }}
      </p>
      <div v-if="pageCount > 1" class="navigation-pages">
        <button
          type="button"
          class="icon-button"
          aria-label="上一页"
          :disabled="!page"
          @click="move((page - 1) * perPage)"
        >
          <ChevronLeft :size="14" />
        </button>
        <span>{{ page + 1 }} / {{ pageCount }}</span>
        <button
          type="button"
          class="icon-button"
          aria-label="下一页"
          :disabled="page + 1 >= pageCount"
          @click="move((page + 1) * perPage)"
        >
          <ChevronRight :size="14" />
        </button>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.editor-navigation {
  gap: 2px;
  padding: 0 8px;
}
.crumb-trail,
.crumb-segment,
.crumb-file,
.editor-navigation button {
  display: flex;
  align-items: center;
}
.crumb-trail {
  min-width: 0;
  overflow: auto;
  scrollbar-width: none;
}
.crumb-segment {
  gap: 1px;
  flex: none;
}
.crumb-segment > svg:not([data-tone]) {
  opacity: 0.65;
}
.editor-navigation button {
  height: 23px;
  padding: 0 5px;
  gap: 5px;
  max-width: 200px;
  border-radius: 5px;
  font: inherit;
  color: var(--muted);
}
.editor-navigation button span,
.crumb-file > span,
.external-directory,
.navigation-name,
.navigation-context {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.editor-navigation button:hover,
.editor-navigation button:focus-visible {
  color: var(--accent-text);
  background: var(--hover);
}
.editor-navigation .crumb-file {
  gap: 5px;
  min-width: 44px;
  max-width: 60%;
  flex: 0 1 auto;
  color: var(--text);
}
.crumb-file svg {
  flex-shrink: 0;
}
button.crumb-file svg:last-child {
  color: var(--muted);
}
.external-directory {
  min-width: 0;
}
.navigation-popup {
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 0;
  box-sizing: border-box;
  overflow: hidden;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--popup-border);
  border-radius: 10px;
  box-shadow: var(--popup-shadow);
  font: inherit;
}
.navigation-popup[open] {
  display: flex;
  flex-direction: column;
}
.navigation-popup::backdrop {
  background: transparent;
}
.navigation-head,
.navigation-search,
.navigation-results button,
.navigation-pages {
  display: flex;
  align-items: center;
}
.navigation-head {
  gap: 7px;
  padding: 8px 10px 4px;
  color: var(--muted);
}
.navigation-head strong {
  color: var(--title);
  white-space: nowrap;
}
.navigation-context {
  margin-left: auto;
  font-size: 11px;
}
.navigation-search {
  gap: 7px;
  flex: none;
  margin: 4px 9px 6px;
  padding: 0 8px;
  height: 30px;
  background: var(--canvas);
  border: 1px solid var(--input);
  border-radius: 6px;
  color: var(--muted);
}
.navigation-search:focus-within {
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--focus);
}
.navigation-search input {
  min-width: 0;
  flex: 1;
  padding: 0;
  background: transparent;
  border: 0;
  outline: 0;
  box-shadow: none;
  font: inherit;
}
.navigation-results {
  overflow: auto;
  min-height: 0;
  padding: 0 5px;
}
.navigation-results:not(:empty) {
  padding-bottom: 5px;
}
.navigation-results button {
  width: 100%;
  height: 28px;
  gap: 7px;
  padding: 0 7px 0 calc(7px + 10px * var(--depth));
  text-align: left;
  border-radius: 5px;
}
.navigation-results button[aria-selected='true'] {
  background: var(--selected);
  color: var(--accent-text);
}
.navigation-results button svg {
  flex: none;
  color: var(--accent-text);
}
.navigation-name {
  flex: 1;
}
.navigation-results small {
  font-size: 11px;
  color: var(--muted);
}
.navigation-empty {
  margin: 0;
  padding: 10px 12px 15px;
  color: var(--muted);
}
.navigation-pages {
  justify-content: flex-end;
  gap: 6px;
  border-top: 1px solid var(--fine);
  padding: 3px 7px;
  font-size: 11px;
  color: var(--muted);
}
</style>
