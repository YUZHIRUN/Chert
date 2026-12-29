<script>
let nextSearchToken = 0
</script>

<script setup>
import { isPreviewClick } from './editorGroups.js'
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
  CaseSensitive,
  WholeWord,
  Regex,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderClosed,
  FolderOpen,
  ListTree,
  List,
  ListFilter,
  RefreshCw,
  Replace,
  FileDiff,
  Search,
  Square,
  X,
} from '@lucide/vue'
import ReplacePreview from './ReplacePreview.vue'
import FileGlyph from './FileGlyph.vue'
import { workspacePathLabel } from './workspacePaths.js'
import { searchResultTree, visibleSearchLeaves, searchPageRows } from './searchResultTree.js'

const props = defineProps({
  roots: { type: Array, required: true },
  documents: { type: Array, required: true },
  recentFiles: { type: Array, required: true },
  prepareReplacement: { type: Function, required: true },
  applyReplacement: { type: Function, required: true },
})
const emit = defineEmits(['open-project', 'open-file', 'jump', 'snippets', 'error'])
const mode = defineModel('mode', { required: true })
const query = defineModel('query', { required: true })
const include = defineModel('include', { type: String, required: true })
const exclude = defineModel('exclude', { type: String, required: true })
const view = defineModel('view', { type: String, required: true })
const filtersOpen = defineModel('filtersOpen', { type: Boolean, required: true })
const caseSensitive = defineModel('caseSensitive', { type: Boolean, required: true })
const wholeWord = defineModel('wholeWord', { type: Boolean, required: true })
const regex = defineModel('regex', { type: Boolean, required: true })
const respectIgnoreFiles = defineModel('respectIgnoreFiles', { type: Boolean, required: true })
const pathPatternsActive = computed(() => Boolean(include.value.trim() || exclude.value.trim()))
const filtersActive = computed(() => pathPatternsActive.value || respectIgnoreFiles.value)
const searchError = ref('')
const errorField = computed(() => {
  if (searchError.value.startsWith('正则表达式')) return 'query'
  if (searchError.value.includes('包含文件规则')) return 'include'
  if (searchError.value.includes('排除文件规则')) return 'exclude'
  return null
})
const api = window.chert
const field = ref(null)
const scroller = ref(null)
const dialog = ref(null)
const replaceDialog = ref(null)
const replaceField = ref(null)
const replacement = ref('')
const replaceOpen = ref(false)
const preparing = ref(false)
const replaceError = ref('')
let replacementRequest

async function openReplace() {
  mode.value = 'content'
  replaceOpen.value = true
  await nextTick()
  if (query.value) replaceField.value?.focus()
  else focus()
}
function toggleReplace() {
  if (!replaceOpen.value) return openReplace()
  replaceOpen.value = false
  invalidateReplacement()
  nextTick(focus)
}
function cancelPreparation() {
  replacementRequest?.abort()
  preparing.value = false
  replaceError.value = ''
}
function invalidateReplacement() {
  cancelPreparation()
  replaceDialog.value?.invalidate()
}
async function prepare() {
  if (!canPreview.value) return
  const trigger = document.activeElement
  const controller = new AbortController()
  replacementRequest = controller
  preparing.value = true
  replaceError.value = ''
  try {
    const plan = await props.prepareReplacement({
      signal: controller.signal,
      query: query.value,
      replacement: replacement.value,
      caseSensitive: caseSensitive.value,
      wholeWord: wholeWord.value,
      regex: regex.value,
      include: include.value.trim(),
      exclude: exclude.value.trim(),
      respectIgnoreFiles: respectIgnoreFiles.value,
      files: [...groups.value].map(([path, matches]) => ({ path, matches })),
    })
    if (!controller.signal.aborted) await replaceDialog.value?.show(plan, limited.value, trigger)
  } catch (error) {
    if (!controller.signal.aborted)
      replaceError.value = String(error?.message || error).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        '',
      )
  } finally {
    if (replacementRequest === controller) {
      preparing.value = false
      replacementRequest = undefined
    }
  }
}
function openSnippets() {
  if (!canPreview.value) return
  emit('snippets', {
    query: query.value,
    caseSensitive: caseSensitive.value,
    wholeWord: wholeWord.value,
    regex: regex.value,
    limited: limited.value,
    files: [...groups.value].map(([path, matches]) => ({ path, matches: [...matches] })),
  })
}
const preview = shallowRef(null)
const groups = shallowRef(new Map())
const hitCount = ref(0)
const paths = shallowRef([])
const contentPaths = shallowRef([])
const phase = ref('idle')
const canPreview = computed(
  () =>
    mode.value === 'content' &&
    phase.value === 'complete' &&
    hitCount.value > 0 &&
    !preparing.value,
)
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
  const newPaths = []
  for (const entry of hits) {
    const hit = entry.matched === undefined ? { ...entry, matched: query.value } : entry
    const entries = groups.value.get(hit.path)
    if (entries) entries.push(hit)
    else {
      groups.value.set(hit.path, [hit])
      newPaths.push(hit.path)
    }
  }
  if (replace) contentPaths.value = newPaths
  else if (newPaths.length) contentPaths.value = contentPaths.value.concat(newPaths)
  hitCount.value += hits.length
  triggerRef(groups)
}
const fileList = computed(() => (mode.value === 'file' ? paths.value : contentPaths.value))
const treeMode = computed(() => view.value === 'tree')
const tree = computed(() => searchResultTree(fileList.value, props.roots))
const directories = ref(new Map())
const directoryDefault = ref(true)
const directoryOpen = (node) => directories.value.get(node.key) ?? directoryDefault.value
const treeLeaves = computed(() => visibleSearchLeaves(tree.value, directoryOpen, mode.value === 'content'))
const pageCount = computed(() =>
  Math.ceil((treeMode.value ? treeLeaves.value.length : fileList.value.length) / filesPerPage),
)
const visibleRows = computed(() => {
  const offset = filePage.value * filesPerPage
  if (treeMode.value) return searchPageRows(treeLeaves.value.slice(offset, offset + filesPerPage))
  return fileList.value.slice(offset, offset + filesPerPage).map((path) => ({
    key: path,
    path,
    depth: 0,
    ...fileParts(path),
  }))
})
watch(pageCount, (count) => {
  if (filePage.value >= count) filePage.value = Math.max(0, count - 1)
})
function toggleDirectory(row) {
  directories.value.set(row.key, !directoryOpen(row))
  const index = treeLeaves.value.findIndex((leaf) => {
    for (let item = leaf; item; item = item.parent) if (item === row) return true
    return false
  })
  if (index >= 0) filePage.value = Math.floor(index / filesPerPage)
}
function toggleView() {
  view.value = treeMode.value ? 'list' : 'tree'
  filePage.value = 0
  scroller.value?.scrollTo({ top: 0 })
}
function clearFilters() {
  include.value = ''
  exclude.value = ''
}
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
const pendingChanges = ref(false)
const summary = computed(() => {
  if (phase.value === 'error') return searchError.value ? '' : '搜索失败'
  if (!query.value || !props.roots.length) return ''
  if (phase.value === 'stopped') return '已停止 · ' + countText.value
  if (phase.value === 'searching')
    return fileList.value.length ? '正在搜索 · ' + countText.value : '正在搜索…'
  if (pendingChanges.value) return '文件频繁变动，结果可能不全，稍后自动刷新'
  if (!fileList.value.length) return mode.value === 'file' ? '未找到匹配文件' : '未找到匹配内容'
  return countText.value
})
const canExpand = computed(() =>
  visibleRows.value.some((row) => row.directory || mode.value === 'content'),
)
const panelExpanded = computed(() =>
  visibleRows.value.some((row) =>
    row.directory ? directoryOpen(row) : mode.value === 'content' && isExpanded(row.path),
  ),
)
const automaticallyExpanded = computed(() => {
  const byFile = groups.value
  if (byFile.size === 1) return new Set(byFile.keys())
  const files = new Set()
  let remainingRows = 8
  for (const [path, hits] of byFile) {
    if (hits.length > hitsPerPage || hits.length > remainingRows) continue
    files.add(path)
    remainingRows -= hits.length
    if (files.size === 3 || !remainingRows) break
  }
  return files
})
function isExpanded(path) {
  return expanded.value.get(path) ?? expansionDefault.value ?? automaticallyExpanded.value.has(path)
}
function toggleAll() {
  const open = !panelExpanded.value
  expansionDefault.value = open
  expanded.value.clear()
  if (treeMode.value) {
    directoryDefault.value = open
    directories.value.clear()
    filePage.value = 0
  }
}
function fileParts(path) {
  const label = workspacePathLabel(path, props.roots).replaceAll('\\', '/')
  const index = label.lastIndexOf('/')
  return { name: label.slice(index + 1), parentLabel: label.slice(0, Math.max(0, index)) }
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
let pendingRefresh = false
let updatingFiles = false
function filesChanged(deferred = false) {
  if (mode.value !== 'file' || filtersActive.value) return
  if (deferred) {
    pendingChanges.value = true
    pendingRefresh = false
    return
  }
  if (phase.value === 'complete') start(false, true)
  else if (phase.value === 'searching' && requestInFlight) pendingRefresh = true
}
function start(refresh = false, preserveFiles = false) {
  pendingRefresh = false
  updatingFiles = preserveFiles
  pendingChanges.value = false
  cancelPreparation()
  cancel()
  const current = ++nextSearchToken
  token = current
  if (!preserveFiles) {
    collect([], true)
    paths.value = []
    skipped.value = 0
    limited.value = false
    filePage.value = 0
    matchPages.value.clear()
    expanded.value.clear()
    expansionDefault.value = null
    directories.value.clear()
    directoryDefault.value = true
    searchError.value = ''
    selected.value = null
    scroller.value?.scrollTo({ top: 0 })
  }
  const value = mode.value === 'file' ? query.value.trim() : query.value
  if (!value || !props.roots.length) {
    phase.value = 'idle'
    return
  }
  const filters = {
    include: include.value.trim(),
    exclude: exclude.value.trim(),
    respectIgnoreFiles: respectIgnoreFiles.value,
  }
  phase.value = 'searching'
  timer = setTimeout(async () => {
    try {
      requestInFlight = true
      if (mode.value === 'file') {
        const result = await api.findFile(value, true, filters, current, refresh, [...props.recentFiles])
        if (token !== current) return
        paths.value = Array.isArray(result) ? result : result.paths
        limited.value = !Array.isArray(result) && result.truncated
        pendingChanges.value = Boolean(result.pendingChanges)
        if (pendingChanges.value) pendingRefresh = false
      } else {
        const documents = Object.fromEntries(
          props.documents.map(({ path, doc }) => [path, doc.toString()]),
        )
        const result = await api.findContent(value, documents, current, {
          ...filters,
          caseSensitive: caseSensitive.value,
          wholeWord: wholeWord.value,
          regex: regex.value,
        })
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
        searchError.value = String(error?.message || error).replace(
          /^Error invoking remote method '[^']+': (Error: )?/,
          '',
        )
        if (errorField.value === 'include' || errorField.value === 'exclude')
          filtersOpen.value = true
      }
    } finally {
      if (token === current) {
        requestInFlight = false
        if (pendingRefresh) filesChanged()
      }
    }
  }, mode.value === 'file' ? 55 : 150)
}
function clear() {
  query.value = ''
  nextTick(focus)
}
function activate(hit, previewTab = false) {
  selected.value = hit
  if (hit.large) {
    preview.value = hit
    nextTick(() => dialog.value?.showModal())
  } else emit('jump', hit, previewTab)
}
onMounted(() => {
  releaseBatches = api.onSearchBatch((batch) => {
    if (token !== batch.token || !requestInFlight || phase.value !== 'searching') return
    if (mode.value === 'file' && batch.paths) {
      if (updatingFiles) return
      paths.value = batch.paths
      limited.value = batch.truncated
    } else if (mode.value === 'content' && batch.matches) {
      collect(batch.matches)
    }
  })
})
watch(
  [
    mode,
    query,
    caseSensitive,
    wholeWord,
    regex,
    respectIgnoreFiles,
    include,
    exclude,
    () => props.roots,
  ],
  () => {
    invalidateReplacement()
    start()
  },
  { immediate: true },
)
watch(() => (mode.value === 'content' ? props.documents : null), () => start())
watch(replacement, invalidateReplacement)
onBeforeUnmount(() => {
  invalidateReplacement()
  cancel()
  releaseBatches?.()
})
defineExpose({ focus, openReplace, activate, start, filesChanged })
</script>

<template>
  <div class="side-head project-tools">
    <h2>工程搜索</h2>
    <div>
      <button
        v-if="mode === 'content'"
        class="replace-toggle"
        :aria-label="replaceOpen ? '收起工程替换' : '展开工程替换'"
        :title="replaceOpen ? '收起工程替换' : '展开工程替换（Ctrl+Shift+H）'"
        :aria-expanded="replaceOpen"
        aria-controls="project-replace-input"
        @click="toggleReplace"
      >
        <Replace :size="15" />
      </button>
      <button v-if="phase === 'searching'" title="停止搜索" aria-label="停止搜索" @click="stop">
        <Square :size="14" />
      </button>
      <button
        v-else
        title="重新搜索"
        aria-label="重新搜索"
        :disabled="!query || !roots.length"
        @click="start(true)"
      >
        <RefreshCw :size="14" />
      </button>
      <button title="清除搜索" aria-label="清除搜索" :disabled="!query" @click="clear">
        <X :size="15" />
      </button>
      <button
        v-if="mode === 'content' || treeMode"
        :title="panelExpanded ? '折叠全部结果' : '展开全部结果'"
        :aria-label="panelExpanded ? '折叠全部结果' : '展开全部结果'"
        :disabled="!canExpand"
        @click="toggleAll"
      >
        <component :is="panelExpanded ? ChevronsDownUp : ChevronsUpDown" :size="15" />
      </button>
      <button
        :aria-label="treeMode ? '切换到文件列表视图' : '切换到目录树视图'"
        :title="treeMode ? '切换到文件列表视图' : '切换到目录树视图'"
        @click="toggleView"
      >
        <component :is="treeMode ? List : ListTree" :size="15" />
      </button>
    </div>
  </div>
  <div class="search-modes" role="group" aria-label="搜索方式">
    <button :aria-pressed="mode === 'content'" @click="changeMode('content')">文件内容</button>
    <button :aria-pressed="mode === 'file'" @click="changeMode('file')">文件名</button>
  </div>
  <div class="query-controls">
    <div class="query-row" :class="{ 'content-query': mode === 'content' }">
      <div class="filter">
        <Search :size="15" /><input
          ref="field"
          v-model="query"
          :aria-label="mode === 'file' ? '搜索文件名' : '搜索文件内容'"
          :placeholder="
            mode === 'file' ? '文件名、首字母或路径' : regex ? '正则表达式' : '查找文本'
          "
          :aria-invalid="errorField === 'query'"
          :aria-describedby="errorField === 'query' ? 'search-error' : undefined"
          :disabled="!roots.length"
        />
      </div>
      <div v-if="mode === 'content'" class="match-options" role="group" aria-label="匹配选项">
        <button
          aria-label="区分大小写"
          title="区分大小写"
          :aria-pressed="caseSensitive"
          @click="caseSensitive = !caseSensitive"
        >
          <CaseSensitive :size="16" />
        </button>
        <button
          aria-label="全词匹配"
          title="全词匹配"
          :aria-pressed="wholeWord"
          @click="wholeWord = !wholeWord"
        >
          <WholeWord :size="16" />
        </button>
        <button
          aria-label="正则表达式"
          title="正则表达式"
          :aria-pressed="regex"
          @click="regex = !regex"
        >
          <Regex :size="15" />
        </button>
      </div>
      <button
        class="filter-toggle"
        aria-label="路径筛选"
        :title="filtersActive ? '已自定义路径筛选' : '路径筛选'"
        :aria-expanded="filtersOpen"
        aria-controls="search-path-filters"
        :data-active="filtersActive"
        @click="filtersOpen = !filtersOpen"
      >
        <ListFilter :size="15" />
      </button>
    </div>
    <div v-if="mode === 'content' && replaceOpen" id="project-replace-input" class="replace-row">
      <div class="filter">
        <Replace :size="15" />
        <input
          ref="replaceField"
          v-model="replacement"
          aria-label="替换为"
          placeholder="替换为"
          :title="
            regex ? '可用 $1 或 ${name} 引用捕获组；留空将删除命中内容' : '留空将删除命中内容'
          "
          @keydown.enter.prevent="prepare"
        />
      </div>
      <button
        class="preview-action"
        aria-label="预览替换"
        title="预览替换"
        :disabled="!canPreview"
        @click="prepare"
      >
        <FileDiff :size="14" />{{ preparing ? '生成中…' : '预览' }}
      </button>
    </div>
  </div>
  <p v-if="replaceError" class="search-error" role="alert">{{ replaceError }}</p>
  <p v-if="errorField === 'query'" id="search-error" class="search-error" role="alert">
    {{ searchError }}
  </p>
  <div v-if="filtersOpen" id="search-path-filters" class="path-filters">
    <label for="search-include">包含的文件</label>
    <button
      v-if="pathPatternsActive"
      class="clear-filters"
      aria-label="清除路径筛选"
      title="清除路径筛选"
      @click="clearFilters"
    >
      清除
    </button>
    <input
      id="search-include"
      v-model="include"
      placeholder="例如 *.py, *.rs"
      title="匹配工程内的相对路径，可用逗号分隔多个模式"
      :aria-invalid="errorField === 'include'"
      :aria-describedby="errorField === 'include' ? 'search-error' : undefined"
    />
    <label for="search-exclude">排除的文件</label>
    <input
      id="search-exclude"
      v-model="exclude"
      placeholder="例如 **/tests/**"
      title="匹配工程内的相对路径，可用逗号分隔多个模式"
      :aria-invalid="errorField === 'exclude'"
      :aria-describedby="errorField === 'exclude' ? 'search-error' : undefined"
    />
    <label for="search-respect-ignore" class="ignore-rules">
      <span id="search-ignore-label" title="开启后排除 .gitignore 匹配项及常见依赖和构建产物目录">遵循 .gitignore</span>
      <button
        id="search-respect-ignore"
        type="button"
        class="switch"
        role="switch"
        aria-labelledby="search-ignore-label"
        :aria-checked="respectIgnoreFiles"
        @click="respectIgnoreFiles = !respectIgnoreFiles"
      >
        <i></i>
      </button>
    </label>
  </div>
  <p
    v-if="searchError && errorField !== 'query'"
    id="search-error"
    class="search-error"
    role="alert"
  >
    {{ searchError }}
  </p>
  <button v-if="!roots.length" class="outline within" @click="emit('open-project')">
    打开工程…
  </button>
  <template v-else>
    <div v-if="summary" class="search-summary">
      <span role="status">{{ summary }}<span v-if="skipped"> · {{ skipped }} 项已跳过</span></span>
      <button v-if="canPreview" class="snippet-entry" type="button" @click="openSnippets">在编辑区查看片段</button>
    </div>
    <div ref="scroller" class="tree-scroll search-results" :aria-busy="phase === 'searching'">
      <div :class="mode === 'content' ? 'match-list' : 'filename-list'" aria-label="搜索结果">
        <template v-for="row in visibleRows" :key="row.key">
          <button
            v-if="row.directory"
            class="result-directory"
            :class="{ 'nested-result': row.depth > 0 }"
            :style="{ '--tree-indent': Math.min(row.depth, 5) * 11 + 'px' }"
            :data-path="row.path"
            :title="row.path"
            :aria-expanded="directoryOpen(row)"
            @click="toggleDirectory(row)"
          >
            <component :is="directoryOpen(row) ? ChevronDown : ChevronRight" :size="12" />
            <FileGlyph
              folder
              :open="directoryOpen(row)"
              :fallback="directoryOpen(row) ? FolderOpen : FolderClosed"
              class="folder-glyph"
              :size="15"
            />
            <span>{{ row.name }}</span
            ><small :title="row.count + ' 个文件'">{{ row.count }}</small>
          </button>
          <button
            v-else-if="mode === 'file'"
            class="result"
            :class="{ 'tree-file': treeMode, 'nested-result': row.depth > 0 }"
            :style="{ '--tree-indent': Math.min(row.depth, 5) * 11 + 'px' }"
            :title="row.path"
            @click="emit('open-file', row.path, isPreviewClick($event))"
          >
            <FileGlyph :name="row.name" class="file-glyph" :size="15" /><span
              >{{ row.name
              }}<small v-if="!treeMode">{{ workspacePathLabel(row.path, roots) }}</small></span
            >
          </button>
          <section
            v-else
            :class="{ 'nested-result': row.depth > 0 }"
            :data-path="row.path"
            :style="{ '--tree-indent': Math.min(row.depth, 5) * 11 + 'px' }"
          >
            <h3 :title="row.path">
              <button
                class="group-toggle"
                :aria-expanded="isExpanded(row.path)"
                @click="expanded.set(row.path, !isExpanded(row.path))"
              >
                <component :is="isExpanded(row.path) ? ChevronDown : ChevronRight" :size="12" />
                <FileGlyph :name="row.name" class="file-glyph" :size="15" />
                <span class="file-name">{{ row.name }}</span>
                <span v-if="!treeMode" class="directory">{{ row.parentLabel }}</span>
                <small>{{ groups.get(row.path).length }}</small>
              </button>
            </h3>
            <div v-if="isExpanded(row.path)" class="file-hits">
              <button
                v-for="hit in pageHits(row.path)"
                :key="hit.line + ':' + hit.column"
                class="match-hit list-row"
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
                  (hit.matched || '〔零长度匹配〕') +
                  (hit.matchLength > hit.matched.length ? '…' : '') +
                  hit.after
                "
                @click="activate(hit, isPreviewClick($event))"
              >
                <span class="match-line">{{ hit.line + 1 }}</span
                ><code class="hit-snippet"
                  ><span class="snippet-before"
                    ><bdi dir="ltr"
                      >{{ hit.column > hit.before.length ? '…' : '' }}{{ hit.before }}</bdi
                    ></span
                  ><mark
                    :class="{ 'empty-match': !hit.matched }"
                    :aria-label="!hit.matched ? '零长度匹配' : undefined"
                    >{{ hit.matched }}{{ hit.matchLength > hit.matched.length ? '…' : '' }}</mark
                  ><span class="snippet-after">{{ hit.after }}</span></code
                >
              </button>
              <div v-if="groups.get(row.path).length > hitsPerPage" class="result-pages">
                <button
                  aria-label="上一页匹配"
                  title="上一页匹配"
                  :disabled="!matchPages.get(row.path)"
                  @click="matchPages.set(row.path, matchPages.get(row.path) - 1)"
                >
                  <ChevronLeft :size="13" />
                </button>
                <span
                  >{{ (matchPages.get(row.path) || 0) + 1 }} /
                  {{ Math.ceil(groups.get(row.path).length / hitsPerPage) }}</span
                >
                <button
                  aria-label="下一页匹配"
                  title="下一页匹配"
                  :disabled="
                    ((matchPages.get(row.path) || 0) + 1) * hitsPerPage >=
                    groups.get(row.path).length
                  "
                  @click="matchPages.set(row.path, (matchPages.get(row.path) || 0) + 1)"
                >
                  <ChevronRight :size="13" />
                </button>
              </div>
            </div>
          </section>
        </template>
      </div>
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
      <span>{{ treeMode ? '结果' : '文件' }} {{ filePage + 1 }} / {{ pageCount }}</span>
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
  <ReplacePreview
    ref="replaceDialog"
    :roots="roots"
    :apply-replacement="applyReplacement"
    @applied="start"
    @restore-focus="replaceField?.focus()"
  />
  <dialog ref="dialog" class="match-preview" aria-label="大文件匹配片段" @close="preview = null">
    <template v-if="preview">
      <header>
        <strong>大文件匹配片段</strong
        ><button aria-label="关闭片段" title="关闭片段" @click="dialog.close()">
          <X :size="15" />
        </button>
      </header>
      <p>{{ workspacePathLabel(preview.path, roots) }}</p>
      <p>第 {{ preview.line + 1 }} 行，第 {{ preview.column + 1 }} 列 · 只读</p>
      <pre><code>{{ preview.before }}<mark :class="{ 'empty-match': !preview.matched }" :aria-label="!preview.matched ? '零长度匹配' : undefined">{{ preview.matched }}{{ preview.matchLength > preview.matched.length ? '…' : '' }}</mark>{{ preview.after }}</code></pre>
    </template>
  </dialog>
</template>

<style scoped>
.project-tools {
  container-type: inline-size;
  gap: 2px;
  padding-inline: 9px 5px;
}
.project-tools > div {
  gap: 1px;
}
.project-tools button {
  width: 25px;
}
.project-tools h2 {
  white-space: nowrap;
}
@container (max-width: 185px) {
  .project-tools button {
    width: 21px;
  }
}
.query-controls {
  container-type: inline-size;
  flex: none;
}
.query-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 10px;
}
.query-row .filter {
  margin: 0;
  flex: 1;
  min-width: 0;
}
.replace-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0 10px 10px;
}
.replace-row .filter {
  flex: 1;
  min-width: 0;
  margin: 0;
}
.preview-action {
  height: 29px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--fine);
  border-radius: 6px;
  color: var(--accent-text);
  background: var(--hover);
  font-size: 12px;
}
.project-tools .replace-toggle[aria-expanded='true'] {
  background: var(--selected);
  color: var(--accent-text);
}
.match-options {
  display: flex;
  align-items: center;
  gap: 1px;
  flex: none;
}
.match-options button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  color: var(--muted);
  border: 1px solid transparent;
  border-radius: 5px;
}
.match-options button[aria-pressed='true'] {
  color: var(--accent-text);
  background: var(--selected);
  border-color: color-mix(in srgb, var(--primary) 35%, transparent);
}
@container (max-width: 279px) {
  .content-query {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 4px;
  }
  .content-query .filter {
    grid-column: 1 / -1;
  }
  .content-query .filter-toggle {
    height: 24px;
  }
}
.filter-toggle {
  position: relative;
  display: grid;
  place-items: center;
  width: 28px;
  height: 30px;
  flex: none;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--muted);
}
.filter-toggle[aria-expanded='true'],
.filter-toggle[data-active='true'] {
  background: var(--selected);
  color: var(--accent-text);
}
.filter-toggle[data-active='true']::after {
  content: '';
  position: absolute;
  right: 3px;
  top: 3px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--primary);
}
.path-filters {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 4px 6px;
  padding: 0 10px 10px;
  font-size: 11px;
  color: var(--muted);
}
.path-filters label {
  grid-column: 1;
}
.path-filters input {
  grid-column: 1/-1;
  width: 100%;
  height: 29px;
  min-width: 0;
  padding: 0 8px;
  font-size: 12px;
}
.path-filters input + label {
  margin-top: 3px;
}
.query-row input[aria-invalid='true'],
.path-filters input[aria-invalid='true'] {
  border-color: var(--search-error);
}
.path-filters .ignore-rules {
  grid-column: 1/-1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 3px;
  min-height: 28px;
  color: var(--text);
  cursor: pointer;
}
.ignore-rules .switch {
  flex: none;
  width: 32px;
  height: 18px;
}
.ignore-rules .switch i {
  width: 12px;
  height: 12px;
}
.ignore-rules .switch:focus-visible {
  outline-offset: 2px;
}
.clear-filters {
  grid-column: 2;
  color: var(--accent-text);
  font-size: 11px;
  border-radius: 4px;
  padding: 1px 4px;
}
.query-controls,
.path-filters,
.search-error {
  --search-error: light-dark(#a33636, #f7a2a2);
}
.search-error {
  margin: 0 10px 7px;
  color: var(--search-error);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.search-summary {
  flex: none;
  margin: 0 0 3px;
  padding: 0 12px 7px;
  border-bottom: 1px solid var(--fine);
  color: var(--muted);
  font-size: 11px;
}
.snippet-entry {
  padding: 2px 5px;
  border-radius: 4px;
  color: var(--accent-text);
}
.snippet-entry:hover { background: var(--hover); }
.search-results {
  min-height: 0;
  padding: 1px 4px 6px;
  container-type: inline-size;
}
.match-list section {
  margin-left: var(--tree-indent, 0px);
}
.match-list h3 {
  margin: 1px 0;
  padding: 0;
}
.match-list .group-toggle,
.result-directory {
  display: flex;
  align-items: center;
  height: 27px;
  padding: 0 5px;
  border-radius: 5px;
  text-align: left;
  color: var(--title);
  gap: 5px;
  font-size: 12px;
  font-weight: 620;
}
.search-results .result-directory {
  margin-left: var(--tree-indent, 0px);
  width: calc(100% - var(--tree-indent, 0px));
}
.nested-result {
  position: relative;
}
.nested-result::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: -6px;
  border-left: 1px solid var(--fine);
  pointer-events: none;
}
.nested-result::after {
  content: '';
  position: absolute;
  top: 13px;
  left: -5px;
  width: 4px;
  border-top: 1px solid var(--fine);
  pointer-events: none;
}
.result-directory > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.result-directory svg,
.group-toggle svg,
.file-glyph {
  flex: none;
}
.result-directory svg:first-child,
.group-toggle svg:first-child {
  color: var(--muted);
}
.search-results .folder-glyph {
  color: var(--accent-text);
}
.group-toggle .file-name {
  flex: 0 1 auto;
  min-width: 0;
}
.group-toggle .directory {
  min-width: 0;
  flex: 1 4 0;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 400;
}
.group-toggle small,
.result-directory small {
  flex: none;
  margin-left: auto;
  min-width: 16px;
  padding: 0 5px;
  text-align: center;
  background: var(--selected);
  border-radius: 7px;
  color: var(--accent-text);
  font:
    500 10px/16px 'Inter Brand',
    sans-serif;
  font-variant-numeric: tabular-nums;
}
.result-directory small {
  background: transparent;
  color: var(--muted);
}
.file-hits {
  margin: 0 0 3px 11px;
  padding-left: 7px;
  border-left: 1px solid color-mix(in srgb, var(--muted) 26%, transparent);
}
.match-list .match-hit {
  position: relative;
  border-radius: 4px;
  padding: 0 5px 0 3px;
  gap: 6px;
  height: 24px;
}
.match-list .match-hit::before {
  content: '';
  position: absolute;
  left: -7px;
  top: 50%;
  width: 5px;
  border-top: 1px solid color-mix(in srgb, var(--muted) 26%, transparent);
}
.match-hit[aria-current] {
  background-color: var(--selected);
}
.match-hit .hit-snippet {
  display: flex;
  align-items: baseline;
  min-width: 0;
  white-space: pre;
}
.snippet-before {
  direction: rtl;
  text-align: left;
  text-overflow: ellipsis;
  overflow: hidden;
  min-width: 0;
  max-width: 42%;
  flex: 0 1 auto;
}
.snippet-before bdi::after {
  /* Keep trailing source spaces next to the match inside the RTL ellipsis container. */
  content: '\200e';
}
.snippet-after {
  min-width: 0;
  flex: 1 1 0;
}
.hit-snippet mark,
.snippet-after {
  overflow: hidden;
  text-overflow: ellipsis;
}
.hit-snippet mark {
  flex: none;
  max-width: 100%;
  color: var(--accent-text);
  border-radius: 2px;
  box-shadow: inset 0 -1px color-mix(in srgb, var(--primary) 40%, transparent);
}
.hit-snippet mark.empty-match,
.match-preview mark.empty-match {
  display: inline-block;
  width: 3px;
  height: 1em;
  box-shadow: none;
  background: var(--accent-text);
  border-radius: 1px;
  align-self: center;
  vertical-align: -0.12em;
  margin-inline: 1px;
}
.match-line {
  width: auto;
  min-width: 2.5ch;
  font-size: 10px;
  color: var(--muted);
}
.filename-list .result {
  margin-left: var(--tree-indent, 0px);
  width: calc(100% - var(--tree-indent, 0px));
}
.filename-list .result.tree-file {
  min-height: 27px;
  padding-block: 3px;
}
@container (max-width: 205px) {
  .group-toggle .directory {
    display: none;
  }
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
