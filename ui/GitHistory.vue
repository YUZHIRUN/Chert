<script setup>
import { isPreviewClick } from './editorGroups.js'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronDown, ChevronRight, Copy, GitFork, List, RefreshCw } from '@lucide/vue'
import FileGlyph from './FileGlyph.vue'
import PaneDivider from './PaneDivider.vue'
import { gitParentPath, gitProblem } from './gitWorkspace.js'
import { operationFailure } from './noticeMessage.js'

const props = defineProps({
  directory: { type: String, required: true },
  request: { type: Function, required: true },
  version: String,
  visible: Boolean,
  target: Object,
})
const emit = defineEmits(['diff', 'notification'])
const commits = shallowRef([])
const next = ref(null)
const selection = shallowRef(null)
const details = shallowRef(null)
const loading = ref(false)
const detailLoading = ref(false)
const error = ref('')
const detailError = ref('')
const copied = ref(false)
const current = ref(true)
const display = ref('graph')
const scroll = ref(null)
const historyBody = ref(null)
const detailScroll = ref(null)
const bodyHeight = ref(0)
const defaultListRatio = 0.52
const storedListRatio = Number(localStorage.getItem('chert.git.historyDetailsSplit'))
const listRatio = ref(storedListRatio > 0 && storedListRatio < 1 ? storedListRatio : defaultListRatio)
const minimumList = computed(() => Math.min(84, bodyHeight.value * 0.36))
const maximumList = computed(() => bodyHeight.value - Math.min(152, bodyHeight.value * 0.6))
const clampList = (height) => Math.max(minimumList.value, Math.min(maximumList.value, height))
const listHeight = computed(() => clampList(bodyHeight.value * listRatio.value))
const graphUnit = 10
const rowHeight = 51
const connectorHeight = 14
let loadedScope
let historyRequest = 0
let detailRequest = 0

const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
const fullDateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' })
const dateLabel = (value, formatter = dateFormat) =>
  value && !Number.isNaN(Date.parse(value)) ? formatter.format(new Date(value)) : ''
const messageBody = computed(() => {
  const message = details.value?.message?.trim() ?? ''
  const subject = selection.value?.subject
  if (message === subject) return ''
  return subject && message.startsWith(subject + '\n') ? message.slice(subject.length).trimStart() : message
})
const nameOf = (path) => path.split('/').at(-1)
const graphWidth = computed(() => Math.max(25, ...commits.value.map((commit) => commit.graphWidth)))

function graphRow(line, height, hasParents) {
  const paths = []
  const nodes = []
  let offset = 0
  let color = 0
  for (const token of line.split(/(\x1b\[[\d;]*m)/)) {
    if (token.startsWith('\x1b[')) {
      const codes = token.slice(2, -1).split(';').map(Number)
      const foreground = codes.find((code) => code >= 31 && code <= 36 || code >= 91 && code <= 96)
      color = foreground === undefined ? 0 : foreground > 90 ? foreground - 90 : foreground - 30
      continue
    }
    for (const character of token) {
      const x = offset * graphUnit + 9
      offset++
      const center = height / 2
      let path
      if (character === '|') path = 'M ' + x + ' 0 V ' + height
      if (character === '/' || character === '\\') {
        const direction = character === '/' ? -1 : 1
        const start = x - graphUnit * direction
        const end = x + graphUnit * direction
        path = 'M ' + start + ' 0 C ' + start + ' ' + center + ' ' + end + ' ' + center + ' ' + end + ' ' + height
      }
      if (character === '-') path = 'M ' + (x - graphUnit / 2) + ' ' + center + ' h ' + graphUnit
      if (character === '_') path = 'M ' + (x - graphUnit / 2) + ' ' + height + ' h ' + graphUnit
      if (character === '.') {
        path = 'M ' + (x - graphUnit / 2) + ' ' + center + ' H ' + x + ' Q ' + (x + graphUnit) + ' ' + center + ' ' + (x + graphUnit) + ' ' + height
      }
      if (character === '*') {
        nodes.push({ x, color })
        path = 'M ' + x + ' 0 V ' + (hasParents ? height : center)
      }
      if (path) paths.push({ path, color })
    }
  }
  return { paths, nodes, height, width: Math.max(25, offset * graphUnit + 12) }
}

function withGraph(commit) {
  const references = commit.refs ? commit.refs.split(', ') : []
  const height = references.length ? rowHeight + 18 : rowHeight
  const graphRows = commit.graph.map((row, index) =>
    graphRow(row, index === 0 ? height : connectorHeight, commit.hasParents),
  )
  return {
    ...commit,
    references,
    graphRows,
    graphWidth: Math.max(25, ...graphRows.map((row) => row.width)),
  }
}

async function load(append = false) {
  const directory = props.directory
  const offset = append ? next.value : 0
  if (!directory || offset === null) return
  const request = ++historyRequest
  loading.value = true
  error.value = ''
  if (!append) {
    commits.value = []
    next.value = null
    selection.value = null
    details.value = null
    detailError.value = ''
    detailRequest++
    detailLoading.value = false
    if (scroll.value) scroll.value.scrollTop = 0
  }
  try {
    const result = await props.request(directory, 'history', {
      current: current.value, offset, previous: append ? commits.value.at(-1)?.id : undefined,
    })
    if (request !== historyRequest) return
    const page = result.commits.map(withGraph)
    if (append) {
      const known = new Set(commits.value.map((commit) => commit.id))
      commits.value = [...commits.value, ...page.filter((commit) => !known.has(commit.id))]
    } else commits.value = page
    next.value = result.next
  } catch (cause) {
    if (request === historyRequest) {
      error.value = '无法读取提交历史，请查看通知。'
      emit('notification', gitProblem(cause, 'history'))
    }
  } finally {
    if (request === historyRequest) loading.value = false
  }
}

async function select(commit, toggle = true) {
  const request = ++detailRequest
  if (detailScroll.value) detailScroll.value.scrollTop = 0
  details.value = null
  detailError.value = ''
  copied.value = false
  detailLoading.value = false
  if (toggle && selection.value?.id === commit.id) {
    selection.value = null
    return
  }
  selection.value = commit
  detailLoading.value = true
  try {
    const result = await props.request(props.directory, 'commitDetails', { revision: commit.id })
    if (request === detailRequest) details.value = result
  } catch (cause) {
    if (request === detailRequest) {
      detailError.value = '无法读取提交详情，请查看通知。'
      emit('notification', gitProblem(cause, 'commitDetails'))
    }
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}

function openFile(entry, event) {
  emit('diff', {
    directory: props.directory, entry, staged: false, preview: isPreviewClick(event),
    revision: selection.value.id, shortId: selection.value.shortId, base: details.value.base ?? undefined,
  })
}

async function copyCommit() {
  const commit = selection.value
  try {
    await navigator.clipboard.writeText(commit.id)
    if (commit === selection.value) copied.value = true
  } catch (cause) {
    if (commit === selection.value)
      emit('notification', operationFailure(cause, '复制提交哈希失败'))
  }
}

function resizeDetails(height) {
  if (!bodyHeight.value) return
  listRatio.value = clampList(height) / bodyHeight.value
  localStorage.setItem('chert.git.historyDetailsSplit', String(listRatio.value))
}

watch(historyBody, (element, _, cleanup) => {
  if (!element) return
  const measure = () => { bodyHeight.value = element.clientHeight }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(element)
  cleanup(() => observer.disconnect())
}, { flush: 'post' })

watch([() => props.directory, () => props.version, current, () => props.visible], ([directory, version, branch, visible]) => {
  if (!visible) return
  const scope = JSON.stringify([directory, version, branch])
  if (scope === loadedScope) return
  loadedScope = scope
  load()
}, { immediate: true })
watch([() => props.target, () => props.directory, () => props.visible], ([target, directory, visible]) => {
  if (!visible || target?.directory !== directory || !target.id) return
  void select(commits.value.find((commit) => commit.id === target.id) ?? {
    ...target, shortId: target.id.slice(0, 9), references: [],
  }, false)
}, { immediate: true })
onBeforeUnmount(() => { historyRequest++; detailRequest++ })
</script>

<template>
  <section class="git-history" aria-label="Git 提交历史">
    <div class="history-tools">
      <div class="history-scope" role="group" aria-label="提交历史范围">
        <button :aria-pressed="!current" @click="current = false">所有分支</button>
        <button :aria-pressed="current" @click="current = true">当前分支</button>
      </div>
      <button type="button" class="history-icon" :aria-pressed="display === 'graph'"
        title="分支图" aria-label="分支图" @click="display = 'graph'"><GitFork :size="14" /></button>
      <button type="button" class="history-icon" :aria-pressed="display === 'list'"
        title="提交列表" aria-label="提交列表" @click="display = 'list'"><List :size="15" /></button>
      <button type="button" class="history-icon" :disabled="loading"
        title="刷新提交历史" aria-label="刷新提交历史" @click="load()"><RefreshCw :size="14" /></button>
    </div>
    <div ref="historyBody" class="history-body">
      <div id="git-history-list" ref="scroll" class="history-scroll"
        :style="selection && bodyHeight ? { flex: '0 0 ' + listHeight + 'px' } : undefined">
        <p v-if="error" class="history-note">{{ error }}</p>
        <p v-else-if="loading && !commits.length" class="history-note" role="status">正在读取提交历史…</p>
        <p v-else-if="!commits.length" class="history-note">暂无提交。</p>
        <div class="history-rows" :style="display === 'graph' ? { minWidth: graphWidth + 130 + 'px' } : undefined">
          <div v-for="commit in commits" :key="commit.id" class="history-item"
            :data-commit="commit.id" :data-graph-rows="display === 'graph' ? commit.graphRows.length : undefined">
            <button type="button" class="history-row"
              :aria-expanded="selection?.id === commit.id"
              :aria-controls="selection?.id === commit.id ? 'git-commit-details' : undefined"
              :title="commit.subject + '\n' + commit.author + ' · ' + commit.date"
              @click="select(commit)">
              <svg v-if="display === 'graph'" class="history-graph" :width="graphWidth"
                :height="commit.graphRows[0].height" aria-hidden="true">
                <path v-for="(shape, index) in commit.graphRows[0].paths" :key="index"
                  :d="shape.path" :class="'graph-color-' + shape.color" />
                <circle v-for="(node, index) in commit.graphRows[0].nodes" :key="'node-' + index"
                  :cx="node.x" :cy="commit.graphRows[0].height / 2" r="4"
                  :class="'graph-color-' + node.color" />
              </svg>
              <span class="history-entry">
                <span class="history-row-content">
                  <strong>{{ commit.subject || '无提交标题' }}</strong>
                  <small><code>{{ commit.shortId }}</code> {{ commit.author }} · {{ dateLabel(commit.date) }}</small>
                  <span v-if="commit.references.length" class="history-refs">
                    <span v-for="reference in commit.references" :key="reference" :title="reference">{{ reference }}</span>
                  </span>
                </span>
                <component :is="selection?.id === commit.id ? ChevronDown : ChevronRight"
                  class="history-disclosure" :size="13" aria-hidden="true" />
              </span>
            </button>
            <template v-if="display === 'graph'">
              <svg v-for="(row, index) in commit.graphRows.slice(1)" :key="index" class="history-graph history-connector"
                :width="graphWidth" :height="row.height" aria-hidden="true">
                <path v-for="(shape, index) in row.paths" :key="index"
                  :d="shape.path" :class="'graph-color-' + shape.color" />
              </svg>
            </template>
          </div>
        </div>
        <button v-if="next !== null" type="button" class="history-more" :disabled="loading" @click="load(true)">
          {{ loading ? '正在加载…' : '加载更早的提交' }}
        </button>
      </div>
      <template v-if="selection">
        <PaneDivider class="pane-divider-grip" horizontal label="调整提交列表和详情比例"
          controls="git-history-list" hint="拖动调整列表与提交详情，双击恢复默认比例"
          :value="listHeight" :minimum="minimumList" :maximum="maximumList"
          @resize="resizeDetails" @reset="resizeDetails(bodyHeight * defaultListRatio)" />
        <section id="git-commit-details" class="history-details" aria-label="提交详情">
          <div ref="detailScroll" class="history-details-scroll">
            <header class="history-summary">
              <h4>{{ selection.subject || '无提交标题' }}</h4>
              <div class="history-author">
                <span>{{ selection.author }}</span>
                <time v-if="selection.date" :datetime="selection.date" :title="selection.date">
                  {{ dateLabel(selection.date, fullDateFormat) }}
                </time>
              </div>
              <div class="history-hash">
                <code>{{ selection.id }}</code>
                <button type="button" class="history-icon" aria-label="复制提交哈希"
                  :title="copied ? '已复制' : '复制提交哈希'" @click="copyCommit">
                  <Copy :size="14" />
                </button>
              </div>
              <span v-if="copied" class="history-copied" role="status">已复制</span>
              <div v-if="selection.references.length" class="history-refs detail-refs">
                <span v-for="reference in selection.references" :key="reference">{{ reference }}</span>
              </div>
              <p v-if="detailError" class="history-note">{{ detailError }}</p>
              <p v-if="detailLoading" class="history-note" role="status">正在读取提交详情…</p>
              <p v-if="messageBody" class="history-message">{{ messageBody }}</p>
              <p v-if="details?.parentCount > 1" class="history-note">合并提交 · 与第一父提交对比</p>
            </header>
            <div v-if="details" class="history-changed">
              <h5>变更文件 <small>{{ details.files.length }}</small></h5>
              <p v-if="!details.files.length" class="history-note">此提交没有文件变更。</p>
              <button v-for="entry in details.files" :key="entry.path" class="history-file"
                :aria-label="'查看提交差异 ' + entry.path" :title="entry.path" @click="openFile(entry, $event)">
                <FileGlyph :name="nameOf(entry.path)" :size="15" />
                <span class="history-file-label">
                  <strong>{{ nameOf(entry.path) }}</strong>
                  <small v-if="entry.path.includes('/')">{{ gitParentPath(entry.path) }}</small>
                </span>
                <i class="git-mark" :data-kind="entry.kind">{{ entry.kind }}</i>
              </button>
            </div>
          </div>
        </section>
      </template>
    </div>
  </section>
</template>

<style scoped>
.git-history, .history-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.history-body { overflow: hidden; }
.history-tools, .history-scope { display: flex; align-items: center; gap: 4px; min-width: 0; }
.history-tools { flex: none; padding: 6px 9px; border-bottom: 1px solid var(--fine); }
.history-scope { flex: 1; flex-wrap: wrap; }
.history-scope button, .history-icon { min-height: 25px; border-radius: 6px; color: var(--muted); }
.history-scope button { padding: 4px 6px; font-size: 11px; white-space: nowrap; }
.history-icon { display: grid; place-items: center; width: 25px; flex: none; }
.history-scope button:hover, .history-icon:hover,
.history-tools button[aria-pressed='true'] { background: var(--hover); color: var(--accent-text); }
.history-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; }
.history-rows { min-width: 0; padding: 5px 8px 8px 10px; }
.history-item { position: relative; }
.history-row { display: flex; align-items: center; width: 100%; min-height: 51px; padding: 0; text-align: left; }
.history-entry {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 9px;
  min-width: 0;
  margin-block: 3px;
  padding: 5px 8px 5px 9px;
  border: 1px solid transparent;
  border-radius: 7px;
}
.history-row:enabled:hover { background: transparent; }
.history-row:hover .history-entry, .history-file:hover { background: var(--hover); }
.history-row[aria-expanded='true'] .history-entry {
  border-color: var(--fine);
  background: var(--selected);
  box-shadow: inset 2px 0 0 var(--primary);
}
.history-row-content { display: grid; gap: 3px; flex: 1; min-width: 0; }
.history-row strong, .history-row small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.history-row strong { color: var(--title); font-size: 12px; font-weight: 600; line-height: 1.3; }
.history-row small { color: var(--muted); font-size: 10px; line-height: 1.25; }
.history-row code, .history-hash code { font-family: var(--editor-font); font-size: 10px; }
.history-disclosure { color: var(--muted); flex: none; }
.history-refs { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; }
.history-refs span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--hover);
  color: var(--accent-text);
  font-size: 10px;
}
.history-graph { display: block; flex: none; overflow: visible; }
.history-graph path { stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; fill: none; }
.history-graph circle { fill: var(--panel); stroke: currentColor; stroke-width: 1.75; }
.history-row[aria-expanded='true'] .history-graph circle { fill: currentColor; }
.graph-color-0 { color: var(--accent-text); }
.graph-color-1 { color: #c37489; }
.graph-color-2 { color: #55a881; }
.graph-color-3 { color: #b29146; }
.graph-color-4 { color: #6495ca; }
.graph-color-5 { color: #a281ca; }
.graph-color-6 { color: #4e9c9c; }
.history-more { min-height: 32px; width: calc(100% - 18px); margin: 4px 9px; color: var(--accent-text); border-radius: 6px; }
.history-more:hover { background: var(--hover); }
.history-note, .history-message { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.history-note { padding: 6px 10px; font-size: 11px; }
.history-note[role='alert'] { color: var(--accent-text); }
.history-details { display: flex; flex: 1; flex-direction: column; min-height: 0; background: var(--surface); }
.history-details-scroll { min-height: 0; overflow: auto; scrollbar-gutter: stable; }
.history-summary { display: grid; gap: 8px; padding: 12px; }
.history-summary h4 {
  margin: 0;
  color: var(--title);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.history-author { display: flex; flex-wrap: wrap; gap: 3px 10px; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
.history-hash { display: flex; min-width: 0; align-items: center; gap: 5px; }
.history-hash code { flex: 1; min-width: 0; color: var(--muted); overflow-wrap: anywhere; }
.history-summary .history-note { padding: 0; }
.history-message { white-space: pre-wrap; color: var(--text); font-size: 12px; line-height: 1.55; }
.detail-refs { flex-wrap: wrap; }
.detail-refs span { white-space: normal; overflow-wrap: anywhere; }
.history-copied { font-size: 10px; color: var(--accent-text); }
.history-changed { border-top: 1px solid var(--fine); padding: 9px 8px; }
.history-changed h5 { display: flex; align-items: center; gap: 7px; margin: 0 4px 7px; color: var(--title); font-size: 11px; }
.history-changed h5 small { min-width: 16px; color: var(--muted); font-weight: 400; font-variant-numeric: tabular-nums; }
.history-file { display: flex; gap: 8px; width: 100%; min-height: 34px; align-items: center; padding: 5px 6px; border-radius: 6px; text-align: left; }
.history-file-label { display: grid; gap: 2px; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.history-file-label strong { font-size: 12px; font-weight: 500; }
.history-file-label small { color: var(--muted); font-size: 10px; }
</style>
