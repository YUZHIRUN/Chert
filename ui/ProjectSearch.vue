<script>
let nextSearchToken = 0
</script>

<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  triggerRef,
  watch,
} from 'vue'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  RefreshCw,
  Search,
  Square,
  X,
} from '@lucide/vue'
import { workspacePathLabel } from './workspacePaths.js'

const props = defineProps({
  roots: { type: Array, required: true },
  documents: { type: Array, required: true },
})
const emit = defineEmits(['open-project', 'open-file', 'jump', 'error'])
const mode = defineModel('mode', { required: true })
const query = defineModel('query', { required: true })
const api = window.chert
const field = ref(null)
const scroller = ref(null)
const dialog = ref(null)
const preview = shallowRef(null)
const groups = shallowRef(new Map())
const hitCount = ref(0)
const paths = shallowRef([])
const phase = ref('idle')
const skipped = ref(0)
const limited = ref(false)
const selected = shallowRef(null)
const expanded = ref(new Map())
const expansionDefault = ref(null)
const filePage = ref(0)
const matchPages = ref(new Map())
const filesPerPage = 40
const hitsPerPage = 12
let token = 0
let timer
let requestInFlight = false
let releaseBatches

function collect(hits, replace = false) {
  if (replace) {
    groups.value = new Map()
    hitCount.value = 0
  }
  for (const hit of hits) {
    const entries = groups.value.get(hit.path)
    if (entries) entries.push(hit)
    else groups.value.set(hit.path, [hit])
  }
  hitCount.value += hits.length
  triggerRef(groups)
}
const fileList = computed(() => (mode.value === 'file' ? paths.value : [...groups.value.keys()]))
const pageCount = computed(() => Math.ceil(fileList.value.length / filesPerPage))
const visibleFiles = computed(() =>
  fileList.value.slice(filePage.value * filesPerPage, (filePage.value + 1) * filesPerPage),
)
const countText = computed(() => {
  if (mode.value === 'file') {
    return limited.value
      ? '显示前 ' + paths.value.length + ' 个文件，可缩小搜索范围'
      : '已列出 ' + paths.value.length + ' 个文件'
  }
  return (
    groups.value.size +
    ' 个文件，' +
    (limited.value ? '前 ' : '') +
    hitCount.value.toLocaleString('zh-CN') +
    ' 处匹配'
  )
})
const summary = computed(() => {
  if (phase.value === 'error') return '搜索失败'
  if (!query.value || !props.roots.length) return ''
  if (phase.value === 'stopped') return '已停止 · ' + countText.value
  if (phase.value === 'searching')
    return fileList.value.length ? '正在搜索 · ' + countText.value : '正在搜索…'
  if (!fileList.value.length) return mode.value === 'file' ? '未找到匹配文件' : '未找到匹配内容'
  return countText.value
})
const panelExpanded = computed(
  () =>
    !visibleFiles.value.length ||
    visibleFiles.value.some((path, index) =>
      isExpanded(path, index + filePage.value * filesPerPage),
    ),
)
function isExpanded(path, index) {
  return expanded.value.get(path) ?? expansionDefault.value ?? index < 3
}
function toggleAll() {
  expansionDefault.value = !panelExpanded.value
  expanded.value.clear()
}
function fileParts(path) {
  const label = workspacePathLabel(path, props.roots).replaceAll('\\', '/')
  const index = label.lastIndexOf('/')
  return { name: label.slice(index + 1), directory: label.slice(0, Math.max(0, index)) }
}
function pageHits(path) {
  const start = (matchPages.value.get(path) || 0) * hitsPerPage
  return groups.value.get(path).slice(start, start + hitsPerPage)
}
function changePage(offset) {
  filePage.value += offset
  scroller.value?.scrollTo({ top: 0 })
}
function focus() {
  field.value?.focus()
  field.value?.select()
}
function changeMode(value) {
  mode.value = value
  nextTick(focus)
}
function cancel() {
  token = 0
  clearTimeout(timer)
  if (requestInFlight) api.cancelSearch().catch((error) => emit('error', error))
  requestInFlight = false
}
function stop() {
  cancel()
  phase.value = 'stopped'
}
function start() {
  cancel()
  const current = ++nextSearchToken
  token = current
  collect([], true)
  paths.value = []
  skipped.value = 0
  limited.value = false
  filePage.value = 0
  matchPages.value.clear()
  expanded.value.clear()
  expansionDefault.value = null
  selected.value = null
  scroller.value?.scrollTo({ top: 0 })
  const value = mode.value === 'file' ? query.value.trim() : query.value
  if (!value || !props.roots.length) {
    phase.value = 'idle'
    return
  }
  phase.value = 'searching'
  timer = setTimeout(async () => {
    try {
      requestInFlight = true
      if (mode.value === 'file') {
        const result = await api.findFile(value, true)
        if (token !== current) return
        paths.value = Array.isArray(result) ? result : result.paths
        limited.value = !Array.isArray(result) && result.truncated
      } else {
        const documents = Object.fromEntries(
          props.documents.map(({ path, doc }) => [path, doc.toString()]),
        )
        const result = await api.findContent(value, documents, current)
        if (token !== current) return
        collect(result.matches, true)
        limited.value = result.truncated
        skipped.value = result.skipped
        if (result.cancelled) {
          phase.value = 'stopped'
          return
        }
      }
      if (token === current) phase.value = 'complete'
    } catch (error) {
      if (token === current) {
        phase.value = 'error'
        emit('error', error)
      }
    } finally {
      if (token === current) requestInFlight = false
    }
  }, 150)
}
function clear() {
  query.value = ''
  nextTick(focus)
}
function activate(hit) {
  selected.value = hit
  if (hit.large) {
    preview.value = { hit, needle: query.value }
    nextTick(() => dialog.value?.showModal())
  } else emit('jump', hit, query.value)
}
onMounted(() => {
  releaseBatches = api.onSearchBatch((batch) => {
    if (token === batch.token && requestInFlight && phase.value === 'searching') {
      collect(batch.matches)
    }
  })
})
watch(
  [mode, query, () => props.roots, () => (mode.value === 'content' ? props.documents : null)],
  start,
  { immediate: true },
)
onBeforeUnmount(() => {
  cancel()
  releaseBatches?.()
})
defineExpose({ focus })
</script>

<template>
  <div class="side-head project-tools">
    <h2>工程搜索</h2>
    <div>
      <button v-if="phase === 'searching'" title="停止搜索" aria-label="停止搜索" @click="stop">
        <Square :size="14" />
      </button>
      <button
        v-else
        title="重新搜索"
        aria-label="重新搜索"
        :disabled="!query || !roots.length"
        @click="start"
      >
        <RefreshCw :size="14" />
      </button>
      <button title="清除搜索" aria-label="清除搜索" :disabled="!query" @click="clear">
        <X :size="15" />
      </button>
      <button
        v-if="mode === 'content'"
        :title="panelExpanded ? '折叠全部结果' : '展开全部结果'"
        :aria-label="panelExpanded ? '折叠全部结果' : '展开全部结果'"
        :disabled="!groups.size"
        @click="toggleAll"
      >
        <component :is="panelExpanded ? ChevronsDownUp : ChevronsUpDown" :size="15" />
      </button>
    </div>
  </div>
  <div class="search-modes" role="group" aria-label="搜索方式">
    <button :aria-pressed="mode === 'content'" @click="changeMode('content')">文件内容</button>
    <button :aria-pressed="mode === 'file'" @click="changeMode('file')">文件名</button>
  </div>
  <div class="filter">
    <Search :size="15" /><input
      ref="field"
      v-model="query"
      :aria-label="mode === 'file' ? '搜索文件名' : '搜索文件内容'"
      :placeholder="mode === 'file' ? '输入文件名' : '输入要查找的文本'"
      :disabled="!roots.length"
    />
  </div>
  <button v-if="!roots.length" class="outline within" @click="emit('open-project')">
    打开工程…
  </button>
  <template v-else>
    <p class="search-summary" role="status">
      {{
        summary ||
        (mode === 'content' ? '在工程中按原文查找，区分大小写。' : '按文件名查找工程中的文件。')
      }}
      <span v-if="skipped"> · {{ skipped }} 项已跳过</span>
    </p>
    <div ref="scroller" class="tree-scroll search-results" :aria-busy="phase === 'searching'">
      <div v-if="mode === 'content'" class="match-list" aria-label="搜索结果">
        <section v-for="(path, index) in visibleFiles" :key="path">
          <h3 :title="path">
            <button
              class="group-toggle"
              :aria-expanded="isExpanded(path, index + filePage * filesPerPage)"
              @click="expanded.set(path, !isExpanded(path, index + filePage * filesPerPage))"
            >
              <component
                :is="isExpanded(path, index + filePage * filesPerPage) ? ChevronDown : ChevronRight"
                :size="13"
              />
              <FileText :size="14" /><span class="file-name">{{ fileParts(path).name }}</span>
              <span class="directory">{{ fileParts(path).directory }}</span
              ><small>{{ groups.get(path).length }}</small>
            </button>
          </h3>
          <template v-if="isExpanded(path, index + filePage * filesPerPage)">
            <button
              v-for="hit in pageHits(path)"
              :key="hit.line + ':' + hit.column"
              class="match-hit"
              :data-line="hit.line"
              :data-column="hit.column"
              :aria-current="
                selected?.path === hit.path &&
                selected?.line === hit.line &&
                selected?.column === hit.column
                  ? 'location'
                  : undefined
              "
              :title="
                '第 ' +
                (hit.line + 1) +
                ' 行，第 ' +
                (hit.column + 1) +
                ' 列 · ' +
                hit.before +
                query +
                hit.after
              "
              @click="activate(hit)"
            >
              <span class="match-line">{{ hit.line + 1 }}</span
              ><code class="hit-snippet"
                ><span class="snippet-before"
                  ><span>{{ hit.before }}</span></span
                ><mark>{{ query }}</mark
                ><span class="snippet-after">{{ hit.after }}</span></code
              >
            </button>
            <div v-if="groups.get(path).length > hitsPerPage" class="result-pages">
              <button
                aria-label="上一页匹配"
                title="上一页匹配"
                :disabled="!matchPages.get(path)"
                @click="matchPages.set(path, matchPages.get(path) - 1)"
              >
                <ChevronLeft :size="13" />
              </button>
              <span
                >{{ (matchPages.get(path) || 0) + 1 }} /
                {{ Math.ceil(groups.get(path).length / hitsPerPage) }}</span
              >
              <button
                aria-label="下一页匹配"
                title="下一页匹配"
                :disabled="
                  ((matchPages.get(path) || 0) + 1) * hitsPerPage >= groups.get(path).length
                "
                @click="matchPages.set(path, (matchPages.get(path) || 0) + 1)"
              >
                <ChevronRight :size="13" />
              </button>
            </div>
          </template>
        </section>
      </div>
      <template v-else>
        <button
          v-for="path in visibleFiles"
          :key="path"
          class="result"
          :title="path"
          @click="emit('open-file', path)"
        >
          <FileText :size="15" /><span
            >{{ fileParts(path).name }}<small>{{ workspacePathLabel(path, roots) }}</small></span
          >
        </button>
      </template>
    </div>
    <div v-if="pageCount > 1" class="result-pages file-pages">
      <button
        aria-label="上一页文件"
        title="上一页文件"
        :disabled="!filePage"
        @click="changePage(-1)"
      >
        <ChevronLeft :size="14" />
      </button>
      <span>文件 {{ filePage + 1 }} / {{ pageCount }}</span>
      <button
        aria-label="下一页文件"
        title="下一页文件"
        :disabled="filePage + 1 >= pageCount"
        @click="changePage(1)"
      >
        <ChevronRight :size="14" />
      </button>
    </div>
  </template>
  <dialog ref="dialog" class="match-preview" aria-label="大文件匹配片段" @close="preview = null">
    <template v-if="preview">
      <header>
        <strong>大文件匹配片段</strong
        ><button aria-label="关闭片段" title="关闭片段" @click="dialog.close()">
          <X :size="15" />
        </button>
      </header>
      <p>{{ workspacePathLabel(preview.hit.path, roots) }}</p>
      <p>第 {{ preview.hit.line + 1 }} 行，第 {{ preview.hit.column + 1 }} 列 · 只读</p>
      <pre><code>{{ preview.hit.before }}<mark>{{ preview.needle }}</mark>{{ preview.hit.after }}</code></pre>
    </template>
  </dialog>
</template>

<style scoped>
.search-summary {
  margin: 0;
  padding: 0 12px 9px;
  color: var(--muted);
  font-size: 11px;
}
.search-results {
  min-height: 0;
  padding-top: 1px;
}
.match-list h3 {
  margin: 1px 0;
  padding: 0;
}
.match-list .group-toggle {
  padding: 0 6px;
  border-radius: 5px;
  color: var(--title);
  font: inherit;
  gap: 5px;
}
.group-toggle svg {
  flex: none;
}
.group-toggle svg:first-child {
  color: var(--muted);
}
.group-toggle .file-name {
  flex-shrink: 1;
}
.group-toggle .directory {
  flex: 1 2 1.5rem;
  min-width: 0;
  font-size: 11px;
  font-weight: 400;
  color: var(--muted);
}
.group-toggle small {
  flex: none;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--selected);
  color: var(--accent-text);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.match-list .match-hit {
  border-radius: 4px;
  padding-inline: 9px 6px;
  gap: 8px;
  height: 25px;
}
.match-hit[aria-current] {
  background: var(--selected);
}
.match-hit .hit-snippet {
  display: flex;
  align-items: baseline;
  min-width: 0;
  white-space: pre;
}
.snippet-before {
  display: flex;
  justify-content: flex-end;
  overflow: hidden;
  max-width: 42%;
  flex-shrink: 0;
}
.snippet-before > span {
  flex: none;
}
.hit-snippet mark,
.snippet-after {
  overflow: hidden;
  text-overflow: ellipsis;
}
.hit-snippet mark {
  flex: none;
  max-width: 100%;
}
.match-line {
  width: auto;
  min-width: 2.5ch;
}
.result-pages {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin: 2px 3px;
  line-height: 1.4;
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.result-pages button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  padding: 0;
}
.file-pages {
  flex: none;
  padding: 3px 6px;
  border-top: 1px solid var(--fine);
}
.match-preview {
  width: min(620px, 86vw);
  border: 1px solid var(--popup-border);
  background: var(--popup-bg);
  color: var(--text);
  box-shadow: var(--popup-shadow);
  padding: 16px;
  border-radius: 12px;
}
.match-preview::backdrop {
  background: #0005;
}
.match-preview header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--title);
}
.match-preview header button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 5px;
}
.match-preview p {
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.match-preview pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 50vh;
  overflow: auto;
  background: var(--canvas);
  padding: 12px;
  border: 1px solid var(--fine);
  border-radius: 6px;
  user-select: text;
}
.match-preview mark {
  background: var(--selected);
  color: var(--accent-text);
}
</style>
