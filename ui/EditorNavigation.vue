<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import FileGlyph from './FileGlyph.vue'
import { grammarAvailable } from './grammarModules.js'
import { errorText } from './noticeMessage.js'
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
  indexStatus: String,
})
const emit = defineEmits(['open', 'jump', 'location'])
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
let referenceQuery
let locationOrigin
let refreshAfterIndex = false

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
          item.scope?.toLocaleLowerCase().includes(query) ||
          (mode.value === 'outline' && (item.kind?.toLocaleLowerCase().includes(query) || item.detail?.toLocaleLowerCase().includes(query))) ||
          (item.preview && (item.preview.before + item.preview.match + item.preview.after)
            .toLocaleLowerCase().includes(query)),
      )
    : entries.value
})
const page = computed(() => Math.floor(active.value / perPage))
const pageCount = computed(() => Math.ceil(visible.value.length / perPage))
const shown = computed(() => visible.value.slice(page.value * perPage, (page.value + 1) * perPage))
const captions = {
  outline: ['当前文件大纲', '筛选文件符号', '文件符号'],
  directory: ['浏览目录', '筛选目录内容', '目录内容'],
  references: ['查找引用', '筛选文件或代码', '引用位置'],
  implementations: ['跳转到实现', '筛选实现位置', '实现位置'],
  definitions: ['跳转到定义', '筛选定义位置', '定义位置'],
}
const caption = computed(() => captions[mode.value]?.[0] ?? '')
const inputCaption = computed(() => captions[mode.value]?.[1] ?? '')
const listCaption = computed(() => captions[mode.value]?.[2] ?? '')
const referenceLimit = ref(false)
const referenceIndexing = ref(false)
const referenceFileCount = computed(() => new Set(visible.value.map((item) => item.path)).size)
const symbolLocations = computed(() => ['references', 'definitions', 'implementations'].includes(mode.value))
const listId = useId()
watch(
  filter,
  () => {
    active.value = 0
  },
  { flush: 'sync' },
)

const configLanguage = computed(() => ['yaml', 'toml'].includes(props.tab.language))
function align() {
  if (!dialog.value?.open || !anchor.value) return
  const rect = anchor.value.getBoundingClientRect()
  const referenceMode = symbolLocations.value
  const dataOutline = mode.value === 'outline' && (configLanguage.value || ['xml', 'json'].includes(props.tab.language))
  const width = Math.min(referenceMode ? 620 : dataOutline ? 520 : 380, Math.max(0, window.innerWidth - 16))
  const height = Math.min(referenceMode ? 480 : 398, Math.max(120, window.innerHeight - 16))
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
  referenceQuery = undefined
  locationOrigin = undefined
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
        message.value = grammarAvailable(language) ? '当前文件类型尚未提供大纲。' : '请先在语言工具中安装对应语言包。'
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
async function showReferences(find, origin) {
  if (!(await open('references', fileButton.value))) return
  referenceQuery = find
  locationOrigin = origin
  refreshAfterIndex = indexInProgress(props.indexStatus)
  referenceLimit.value = false
  referenceIndexing.value = false
  await refreshReferences()
}
async function showDefinitions(locations, origin, kind = 'definitions') {
  if (!(await open(kind, fileButton.value))) return
  locationOrigin = origin
  entries.value = locations.map(symbolEntry)
  busy.value = false
}
function symbolEntry(location) {
  return { ...location, name: workspacePathLabel(location.path, props.roots) }
}
async function refreshReferences() {
  if (!referenceQuery || mode.value !== 'references') return
  const token = ++generation
  busy.value = true
  message.value = ''
  try {
    const result = await referenceQuery()
    if (token !== generation) return
    if (!result) {
      message.value = '文档或编译配置已变化，请重新查找。'
      return
    }
    entries.value = result.locations.map(symbolEntry)
    active.value = Math.min(active.value, Math.max(0, visible.value.length - 1))
    referenceLimit.value = result.truncated
    referenceIndexing.value = result.indexing || indexInProgress(props.indexStatus)
    if (!entries.value.length) message.value = referenceIndexing.value
      ? '索引完成后可重新查找此符号。' : '当前工作区没有找到此符号的引用。'
  } catch (error) {
    if (token === generation) message.value = errorText(error)
  } finally {
    if (token === generation) busy.value = false
  }
}
function indexInProgress(status) {
  return ['waiting', 'started', 'indexing'].includes(status)
}
watch([() => props.indexStatus, referenceIndexing], ([status, indexing]) => {
  if (mode.value !== 'references') return
  if (indexInProgress(status)) refreshAfterIndex = true
  else if (status === 'complete' && indexing && refreshAfterIndex) {
    refreshAfterIndex = false
    refreshReferences()
  }
})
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
  if (!item || (busy.value && mode.value !== 'references')) return
  if (mode.value === 'outline') {
    close()
    emit('jump', { line: item.line, column: item.column })
  } else if (symbolLocations.value) {
    const origin = locationOrigin
    close()
    emit('location', item, origin)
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
    else if (symbolLocations.value) close()
  },
  { flush: 'sync' },
)
onBeforeUnmount(close)
function dismissLocations() {
  if (!symbolLocations.value || !dialog.value?.open) return false
  close()
  return true
}
defineExpose({ showOutline, showReferences, showDefinitions, dismissLocations })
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
    <span v-if="tab.pdf || (tab.image && !tab.imageSource)" class="crumb-file" :title="tab.path">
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
        <Search v-else-if="symbolLocations" :size="15" />
        <FolderOpen v-else :size="15" />
        <strong>{{ caption }}</strong>
        <span v-if="symbolLocations" class="navigation-context" role="status">
          {{ busy ? '正在查找…' : (mode === 'references' && referenceLimit ? '前 ' : '') +
            visible.length + ' 处 · ' + referenceFileCount + ' 个文件' }}
        </span>
        <span v-else class="navigation-context" :title="mode === 'outline' ? tab.path : directory">{{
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
      <div v-if="mode === 'references' && referenceIndexing" class="reference-status">
        <span>工程仍在索引，当前结果可能不完整。</span>
        <button type="button" :disabled="busy" @click="refreshReferences">重新查找</button>
      </div>
      <div
        :id="listId"
        class="navigation-results"
        role="listbox"
        :aria-label="listCaption"
        :aria-busy="busy"
      >
        <template v-for="(item, index) in shown" :key="page * perPage + index">
          <div v-if="mode === 'references' && item.path !== shown[index - 1]?.path"
            class="reference-file" role="presentation" :title="item.path">
            <FileGlyph :name="item.name" :size="14" />
            <span>{{ item.name }}</span>
          </div>
          <button
            :id="listId + '-' + (page * perPage + index)"
            class="list-row"
            role="option"
            tabindex="-1"
            :class="{ 'reference-row': mode === 'references' }"
            :aria-label="symbolLocations
              ? item.name + ' · 第 ' + (item.line + 1) + ' 行 · 第 ' + (item.column + 1) + ' 列' +
                (item.preview ? ' · ' + (item.preview.before + item.preview.match + item.preview.after).trim() : '')
              : item.name"
            :aria-selected="page * perPage + index === active"
            :title="mode === 'outline' ? [item.scope, item.name].filter(Boolean).join(' › ') : item.path"
            :style="{ '--depth': filter.trim() ? 0 : Math.min(item.depth || 0, 4) }"
            @click="select(item)"
          >
            <template v-if="mode === 'references'">
              <small class="reference-line">{{ item.line + 1 }}:{{ item.column + 1 }}</small>
              <span v-if="item.preview" class="reference-code">{{ item.preview.before
                }}<mark>{{ item.preview.match }}</mark>{{ item.preview.after }}</span>
              <span v-else class="reference-code">第 {{ item.line + 1 }} 行 · 第 {{ item.column + 1 }} 列</span>
            </template>
            <template v-else>
              <FileGlyph
                v-if="mode !== 'outline'"
                :name="item.name"
                :folder="item.directory"
                :fallback="item.directory ? Folder : FileText"
                :size="14"
              />
              <component
                v-else
                :is="item.kind === '标题' ? Hash : item.kind === '键' ? Braces : configLanguage ? ListTree : Code2"
                :size="14"
              />
              <span class="navigation-name">{{ item.name }}</span>
              <small v-if="mode === 'outline'">
                <span class="symbol-kind" :title="item.kind">{{ item.detail || (configLanguage && filter.trim() && item.scope) || item.kind }}</span>
                <span class="symbol-line">{{ item.line + 1 }}</span>
              </small>
              <small v-else-if="symbolLocations">第 {{ item.line + 1 }} 行 · 第 {{ item.column + 1 }} 列</small>
              <ChevronRight v-else-if="item.directory" :size="12" />
            </template>
          </button>
        </template>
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
.navigation-results button svg {
  flex: none;
  color: var(--accent-text);
}
.navigation-name {
  flex: 1;
}
.symbol-line {
  display: inline-block;
  min-width: 5ch;
  margin-left: 10px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.symbol-kind {
  display: inline-block;
  max-width: 18ch;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  vertical-align: bottom;
}
.navigation-results small {
  font-size: 11px;
  color: var(--muted);
}
.reference-file,
.reference-status {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.reference-file {
  margin: 4px 0 2px;
  padding: 6px 8px;
  border-radius: 5px;
  color: var(--title);
  background: var(--surface);
  font-weight: 600;
}
.reference-file svg {
  flex: none;
}
.reference-file span,
.reference-code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.navigation-results .reference-row {
  gap: 9px;
  padding-inline: 14px 8px;
}
.reference-line {
  flex: 0 0 50px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.reference-code {
  min-width: 0;
  white-space: pre;
  font: 12px var(--editor-font);
}
.reference-code mark {
  padding: 0 1px;
  border-radius: 2px;
  background: var(--selected);
  color: var(--accent-text);
}
.reference-row[aria-selected='true'] .reference-code mark {
  background: var(--focus);
  color: var(--title);
}
.reference-status {
  justify-content: space-between;
  padding: 2px 12px 6px;
  color: var(--muted);
  font-size: 12px;
}
.reference-status button {
  flex: none;
  padding: 3px 6px;
  border-radius: 5px;
  color: var(--accent-text);
}
.reference-status button:hover {
  background: var(--hover);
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
