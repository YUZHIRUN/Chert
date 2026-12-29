<script>
const tableSessions = new WeakMap()
</script>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, CircleAlert, Copy, FileText,
  Filter, LocateFixed, RotateCcw, Table2, X,
} from '@lucide/vue'
import MicaSelect from './MicaSelect.vue'

const props = defineProps({ tab: Object, group: Object })
if (!tableSessions.has(props.group)) tableSessions.set(props.group, new WeakMap())
const sessions = tableSessions.get(props.group)
const saved = sessions.get(props.tab)
let restore = saved
const resized = shallowRef(saved?.resized ?? new Map())
const emit = defineEmits(['source'])
const meta = shallowRef()
const count = ref(0)
const loading = ref(false)
const failure = ref('')
const warning = ref('')
const filter = ref(saved?.filter ?? '')
const scope = ref(saved?.scope ?? '-1')
const column = ref(saved?.column ?? -1)
const direction = ref(saved?.direction ?? 1)
const separator = ref(saved?.separator ?? (/\.tsv$/i.test(props.tab.path) ? '\t' : ''))
const filterField = ref()
const jumpField = ref()
const jumpText = ref('')
const jumping = ref(false)
const selection = shallowRef()
const expanded = ref(false)
const copied = ref(false)
const viewport = ref()
const height = ref(0), width = ref(0)
const scrollTop = ref(0), scrollLeft = ref(0)
const sizes = computed(() => {
  const data = meta.value
  if (!data) return []
  const preferred = data.widths.map(value => Math.min(300, Math.max(76, Math.ceil(value * 7.4) + 29)))
  const total = preferred.reduce((sum, size) => sum + size, 0)
  const available = width.value - gutter.value
  if (available < total && available >= total * 0.76) {
    const minimum = preferred.map(size => Math.min(138, Math.max(68, size - 10)))
    const lower = minimum.reduce((sum, size) => sum + size, 0)
    const ratio = (available - lower) / Math.max(1, total - lower)
    if (ratio >= 0)
      for (let i = 0; i < preferred.length; i++)
        preferred[i] = minimum[i] + Math.floor((preferred[i] - minimum[i]) * ratio)
  }
  for (const [index, size] of resized.value) if (index < preferred.length) preferred[index] = size
  return preferred
})
const cache = shallowRef()
const headerHeight = 34, rowHeight = 30
const gutter = computed(() => Math.max(54, (String(meta.value?.total ?? 0).length + 2) * 8))
const format = value => value.toLocaleString('en-US')
const separators = [
  { value: ',', label: '逗号' }, { value: '\t', label: '制表符' },
  { value: ';', label: '分号' }, { value: '|', label: '竖线' },
]
const headers = computed(() => [
  ...(meta.value?.headers || []),
  { value: '0', label: '首行表头' }, { value: '-1', label: '无表头' },
])
function letter(index) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + (n - 1) % 26) + name
  return name
}
const label = index => meta.value?.labels[index]?.trim() || letter(index)
const scopes = computed(() => {
  const all = [{ value: '-1', label: '全部列' }]
  if (!meta.value) return all
  const wide = meta.value.columns > 128
  const start = wide ? left.value : 0, end = wide ? right.value : meta.value.columns
  const add = index => all.push({ value: String(index), label: label(index), detail: letter(index) })
  if (+scope.value >= 0 && (+scope.value < start || +scope.value >= end)) add(+scope.value)
  for (let index = start; index < end; index++) add(index)
  return all
})
const offsets = computed(() => {
  const result = [gutter.value]
  for (const size of sizes.value) result.push(result.at(-1) + size)
  return result
})
const fullWidth = computed(() => offsets.value.at(-1))
const fullHeight = computed(() => count.value * rowHeight)
const physical = computed(() => Math.min(8_000_000, fullHeight.value))
const scale = computed(() => Math.max(1, (fullHeight.value - height.value) / Math.max(1, physical.value - height.value)))
const top = computed(() => Math.max(0, Math.floor(scrollTop.value * scale.value / rowHeight) - 3))
const bottom = computed(() => Math.min(count.value, top.value + Math.ceil(height.value / rowHeight) + 7))
function columnAt(x) {
  const starts = offsets.value
  let low = 0, high = sizes.value.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (starts[middle + 1] <= x) low = middle + 1
    else high = middle
  }
  return low
}
const left = computed(() => Math.max(0, columnAt(scrollLeft.value + gutter.value) - 1))
const right = computed(() => Math.min(sizes.value.length, columnAt(scrollLeft.value + width.value) + 2))
const columns = computed(() => Array.from({ length: Math.max(0, right.value - left.value) }, (_, i) => {
  const index = left.value + i
  return { index, name: label(index), number: meta.value?.numeric[index],
    style: { left: offsets.value[index] + 'px', width: sizes.value[index] + 'px' } }
}))
const visible = computed(() => {
  const page = cache.value
  if (!page || page.top > top.value || page.left > left.value) return []
  return page.rows.slice(top.value - page.top, bottom.value - page.top)
})
let worker, fetching, serial = 0, revision = 0
const indexing = ref(false)
let observer, queryTimer, editTimer, copyTimer
const pending = new Map()
function release() {
  worker?.terminate()
  worker = null
  for (const task of pending.values()) task.reject(Error('预览已关闭。'))
  pending.clear()
}
function createWorker() {
  const current = new Worker(new URL('./delimitedTable.mjs', import.meta.url), { type: 'module' })
  current.onmessage = ({ data }) => {
    const task = pending.get(data.id)
    pending.delete(data.id)
    if (data.error) task?.reject(Error(data.error))
    else task?.resolve(data.result)
  }
  current.onerror = event => {
    if (worker !== current) return
    failure.value = event.message || '无法启动表格预览。'
    revision++
    indexing.value = loading.value = false
    release()
  }
  worker = current
}
function request(action, data = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial
    worker.postMessage({ action, id, ...data })
    pending.set(id, { resolve, reject })
  })
}

watch(viewport, element => {
  observer?.disconnect()
  if (!element) return
  const measure = () => {
    height.value = Math.max(0, element.clientHeight - headerHeight)
    width.value = element.clientWidth
  }
  observer = new ResizeObserver(measure)
  observer.observe(element)
  measure()
}, { flush: 'post' })
function onScroll() {
  scrollTop.value = viewport.value.scrollTop
  scrollLeft.value = viewport.value.scrollLeft
}
function page() {
  if (fetching) return fetching
  if (!worker || !meta.value || loading.value || failure.value || bottom.value <= top.value) return
  const stored = cache.value
  if (stored && stored.top <= top.value && stored.bottom >= bottom.value &&
      stored.left <= left.value && stored.right >= right.value) return
  const version = revision
  const bounds = {
    top: Math.max(0, top.value - 18), bottom: Math.min(count.value, bottom.value + 36),
    left: Math.max(0, left.value - 3), right: Math.min(sizes.value.length, right.value + 5),
  }
  fetching = request('page', bounds).then(rows => {
    if (version === revision) cache.value = { ...bounds, rows }
  }).catch(error => {
    if (version === revision) failure.value = error.message
  }).finally(() => {
    fetching = null
    return page()
  })
  return fetching
}
watch([top, bottom, left, right], page)

async function refresh(action = 'view', header) {
  clearTimeout(queryTimer)
  if (action === 'view' && indexing.value) return
  const version = ++revision
  failure.value = warning.value = ''
  selection.value = cache.value = null
  expanded.value = false
  loading.value = true
  try {
    if (action !== 'view') {
      indexing.value = true
      if (action === 'open') {
        release()
        createWorker()
      }
      const data = await request(action, action === 'open'
        ? { text: props.tab.state?.doc.toString() ?? props.tab.text, separator: separator.value, header }
        : { header })
      if (version !== revision) return
      indexing.value = false
      meta.value = data
      if (column.value >= data.columns) column.value = -1
      if (+scope.value >= data.columns) scope.value = '-1'
      scrollLeft.value = 0
      if (viewport.value) viewport.value.scrollLeft = 0
    }
    const result = await request('view', {
      filter: filter.value, column: Number(scope.value), sort: column.value, direction: direction.value,
    })
    if (version !== revision) return
    count.value = result
    await nextTick()
    if (version !== revision) return
    if (viewport.value) {
      viewport.value.scrollTop = restore?.top ?? 0
      if (restore) viewport.value.scrollLeft = restore.left
      onScroll()
    }
    restore = null
  } catch (error) {
    if (version !== revision) return
    indexing.value = false
    failure.value = error.message
    release()
  } finally {
    if (version === revision) {
      loading.value = false
      await nextTick()
      page()
    }
  }
}
watch(() => [props.tab.state?.doc ?? props.tab.text, props.tab.path], (_, previous) => {
  clearTimeout(editTimer)
  if (!previous) refresh('open', saved?.header)
  else {
    revision++
    indexing.value = loading.value = true
    clearTimeout(queryTimer)
    restore = { top: scrollTop.value, left: scrollLeft.value }
    editTimer = setTimeout(() => refresh('open', meta.value?.header), 240)
  }
}, { immediate: true })
onBeforeUnmount(() => {
  if (meta.value && !failure.value) sessions.set(props.tab, {
    header: meta.value.header, separator: separator.value, filter: filter.value, scope: scope.value,
    column: column.value, direction: direction.value, top: scrollTop.value, left: scrollLeft.value,
    resized: resized.value,
  })
  revision++
  clearTimeout(queryTimer)
  clearTimeout(editTimer)
  clearTimeout(copyTimer)
  observer?.disconnect()
  release()
})

function changeSeparator(value) {
  separator.value = value
  resized.value = new Map()
  filter.value = ''
  scope.value = '-1'
  column.value = -1
  refresh('open')
}
function changeHeader(value) {
  column.value = -1
  scope.value = '-1'
  refresh('header', Number(value))
}
function queueFilter() {
  clearTimeout(queryTimer)
  queryTimer = setTimeout(() => refresh(), 140)
}
function sort(index) {
  if (index !== column.value) { column.value = index; direction.value = 1 }
  else if (direction.value === 1) direction.value = -1
  else column.value = -1
  refresh()
}
function reset() {
  filter.value = ''
  scope.value = '-1'
  column.value = -1
  refresh()
}
function resize(event, index) {
  if (event.button !== 0) return
  const handle = event.currentTarget
  const origin = event.clientX
  const size = sizes.value[index]
  handle.setPointerCapture(event.pointerId)
  handle.onpointermove = pointer => {
    resized.value = new Map(resized.value).set(index, Math.max(68, Math.min(960, size + pointer.clientX - origin)))
  }
  handle.onlostpointercapture = () => { handle.onpointermove = handle.onlostpointercapture = null }
}
function select(row, index, field) {
  selection.value = { index: row.index, line: row.line, column: field, value: row.values[field - cache.value.left] ?? '', position: index }
  copied.value = false
  warning.value = ''
  viewport.value?.focus({ preventScroll: true })
  if (expanded.value) fullValue()
}
async function fullValue(copy = false) {
  const selected = selection.value
  if (!selected) return
  try {
    const value = await request('cell', { index: selected.index, column: selected.column })
    if (selection.value !== selected) return
    if (copy) {
      await window.chert.writeClipboardText(value)
      copied.value = true
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => { copied.value = false }, 1100)
    } else selection.value = { ...selected, value }
  } catch (error) {
    if (selection.value === selected) warning.value = error.message
  }
}
function expand() {
  expanded.value = !expanded.value
  if (expanded.value) fullValue()
}
function find() {
  jumping.value = false
  filterField.value?.focus()
  filterField.value?.select()
}
async function jump() {
  jumping.value = true
  warning.value = ''
  await nextTick()
  jumpField.value?.focus()
  jumpField.value?.select()
}
defineExpose({ find, jump })
async function moveTo(position, field) {
  const element = viewport.value
  if (!element || !count.value || loading.value) return
  const version = revision
  const index = Math.max(0, Math.min(count.value - 1, position))
  field = Math.max(0, Math.min(sizes.value.length - 1, field))
  const y = index * rowHeight
  if (y < element.scrollTop * scale.value || y + rowHeight > element.scrollTop * scale.value + height.value)
    element.scrollTop = Math.max(0, y - height.value / 2) / scale.value
  const x = offsets.value[field]
  if (x < element.scrollLeft + gutter.value || offsets.value[field + 1] > element.scrollLeft + element.clientWidth)
    element.scrollLeft = Math.max(0, x - gutter.value)
  onScroll()
  await page()
  if (version !== revision) return
  const row = cache.value?.rows[index - cache.value.top]
  if (row) select(row, index, field)
}
async function submitLine() {
  const version = revision
  try {
    const position = await request('locate', { line: Number(jumpText.value) })
    if (version !== revision) return
    jumping.value = false
    await nextTick()
    await moveTo(position, selection.value?.column ?? 0)
  } catch (error) {
    if (version === revision) warning.value = error.message
  }
}
function keydown(event) {
  if (event.target !== viewport.value) return
  const selected = selection.value
  if (event.key === 'Escape') {
    selection.value = null
    expanded.value = false
    warning.value = ''
  } else if (selected && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
    event.preventDefault()
    fullValue(true)
  } else if (selected && event.key === 'Enter') {
    event.preventDefault()
    emit('source', selected.line)
  } else if (event.key.startsWith('Arrow')) {
    event.preventDefault()
    const vertical = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
    const horizontal = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
    moveTo(selected ? selected.position + vertical : top.value, selected ? selected.column + horizontal : left.value)
  }
}
</script>

<template>
  <section class="dt" aria-label="表格预览" :aria-busy="loading">
    <div v-if="meta || failure" class="dt-tools">
      <template v-if="meta && !failure">
        <label class="dt-filter">
          <Filter :size="13"/>
          <input ref="filterField" v-model="filter" aria-label="筛选表格" placeholder="筛选表格…" spellcheck="false"
            @input="queueFilter" @keydown.enter.prevent="refresh()" @keydown.esc.prevent="filter = ''; refresh()">
          <button v-if="filter" type="button" aria-label="清除筛选" @click="filter = ''; refresh(); find()"><X :size="13"/></button>
        </label>
        <MicaSelect v-if="meta.columns" v-model="scope" aria-label="筛选列"
          class="dt-scope" :options="scopes" @update:model-value="queueFilter" />
        <button v-if="filter || column >= 0 || scope !== '-1'" type="button" title="重置排序与筛选" aria-label="重置排序与筛选" @click="reset"><RotateCcw :size="14"/></button>
        <span class="dt-space"></span>
        <MicaSelect :disabled="indexing" :model-value="String(meta.header ?? -1)" aria-label="表头设置" :options="headers"
          class="dt-header-choice" @update:model-value="changeHeader" />
      </template>
      <MicaSelect :disabled="indexing" :model-value="separator || meta?.separator || ','" aria-label="分隔符"
        :options="separators" @update:model-value="changeSeparator" />
      <button v-if="!failure" type="button" title="跳转到原文行 · Ctrl + G" aria-label="跳转到原文行" :aria-pressed="jumping" @click="jumping ? jumping = false : jump()">
        <LocateFixed :size="15"/>
      </button>
    </div>
    <form v-if="jumping && !failure" class="dt-jump" @submit.prevent="submitLine" @keydown.esc.stop.prevent="jumping = false; warning = ''">
      <label>原文行号 <input ref="jumpField" v-model="jumpText" inputmode="numeric" maxlength="9" @input="warning = ''"></label>
      <button type="submit">跳转</button>
      <span class="dt-space"></span>
      <button type="button" aria-label="关闭定位" @click="jumping = false; warning = ''"><X :size="14"/></button>
    </form>
    <div v-if="failure" class="dt-empty" role="alert">
      <CircleAlert :size="22"/>{{ failure }}
      <button type="button" @click="emit('source')"><FileText :size="14"/>查看原文</button>
    </div>
    <template v-else>
      <div v-if="warning" class="dt-jump" role="status">
        <CircleAlert :size="15"/>{{ warning }}<span class="dt-space"></span>
        <button type="button" aria-label="关闭提示" @click="warning = ''"><X :size="14"/></button>
      </div>
      <div v-if="!meta" class="dt-empty" role="status">正在读取表格…</div>
      <div v-else-if="!meta.columns" class="dt-empty"><Table2 :size="24"/>空表格
        <button type="button" @click="emit('source')">编辑原文</button>
      </div>
      <template v-else>
        <div class="dt-grid" ref="viewport" role="grid" aria-label="表格数据" aria-readonly="true"
          :aria-rowcount="count + 1" :aria-colcount="meta.columns + 1" tabindex="0"
          :style="{ '--gutter': gutter + 'px', '--dt-row': rowHeight + 'px', '--dt-header': headerHeight + 'px' }"
          :inert="indexing" @scroll="onScroll" @keydown="keydown">
          <div class="dt-sheet" :style="{width: fullWidth + 'px'}">
            <div class="dt-head" role="row" aria-rowindex="1">
              <div class="dt-index" role="columnheader" aria-colindex="1" title="原文行号">行号</div>
              <div v-for="item in columns" :key="item.index" role="columnheader" class="dt-heading"
                :class="{ 'dt-active': column === item.index }" :style="item.style"
                :aria-colindex="item.index + 2" :aria-sort="column !== item.index ? 'none' : direction === 1 ? 'ascending' : 'descending'">
                <button type="button" :title="item.name + ' · 点击排序'" @click="sort(item.index)">
                  <span>{{ item.name }}</span>
                  <component v-if="column === item.index" :is="direction === 1 ? ArrowUp : ArrowDown" :size="13"/>
                  <ArrowUp v-else class="dt-hint" :size="13"/>
                </button>
                <i class="dt-resize" title="拖动调整列宽 · 双击还原" @pointerdown="resize($event, item.index)"
                  @dblclick="resized.delete(item.index); resized = new Map(resized)"></i>
              </div>
            </div>
            <div class="dt-body" :style="{height: physical + 'px'}">
              <div v-for="(row, offset) in visible" :key="row.index" class="dt-record" role="row"
                :class="{ 'dt-current': row.index === selection?.index }" :aria-rowindex="top + offset + 2"
                :style="{top: ((top + offset) * rowHeight - scrollTop * (scale - 1)) + 'px'}">
                <button type="button" role="rowheader" class="dt-index" :title="'转到原文第 ' + row.line + ' 行'"
                  aria-colindex="1" tabindex="-1" @click="emit('source', row.line)">{{ row.line }}</button>
                <div v-for="item in columns" :key="item.index" role="gridcell" class="dt-value" :style="item.style"
                  :class="{ 'dt-numeric': item.number }" :aria-colindex="item.index + 2"
                  :aria-selected="row.index === selection?.index && selection.column === item.index"
                  :title="row.values[item.index - cache.left]"
                  @click="select(row, top + offset, item.index)" @dblclick="emit('source', row.line)">{{ row.values[item.index - cache.left]?.replace(/\r\n?|\n/g,' ↵ ') }}</div>
              </div>
            </div>
          </div>
          <div v-if="!count && !loading" class="dt-no-matches">没有符合筛选条件的行
            <button type="button" @click="reset">清除筛选</button>
          </div>
        </div>
        <div v-if="selection" class="dt-detail" :class="{ 'dt-expanded': expanded }">
          <button type="button" title="转到原文" @click="emit('source', selection.line)">{{ letter(selection.column) }}{{ selection.line }}</button>
          <span class="dt-content">{{ expanded ? selection.value : selection.value.replace(/\r\n?|\n/g, ' ↵ ') }}</span>
          <button type="button" :aria-label="expanded ? '收起单元格' : '展开单元格'" :title="expanded ? '收起' : '查看完整内容'" @click="expand">
            <ChevronDown v-if="expanded" :size="15"/><ChevronUp v-else :size="15"/>
          </button>
          <button type="button" aria-label="复制单元格" title="复制单元格 · Ctrl + C" @click="fullValue(true)">
            <Check v-if="copied" :size="14"/><Copy v-else :size="14"/>
          </button>
        </div>
        <div class="dt-info" role="status">
          <span v-if="loading">正在处理…</span>
          <span v-else>{{ format(count) }}<template v-if="count !== meta.total"> / {{ format(meta.total) }}</template> 行</span>
          <span>{{ format(meta.columns) }} 列</span>
          <span class="dt-space"></span>
          <span v-if="column >= 0" class="dt-sorted">{{ label(column) }} · {{ direction === 1 ? '升序' : '降序' }}</span>
          <span v-if="meta.header > 0" class="dt-header-info">表头 {{ meta.headers.find(option => +option.value === meta.header)?.detail }}</span>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.dt {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
  color: var(--text);
  background: var(--editor-background);
  container-type: inline-size;
  font-size: 12px;
}
.dt-tools, .dt-jump, .dt-info, .dt-detail, .dt-filter, .dt-empty, .dt-no-matches {
  display: flex;
  align-items: center;
  gap: 7px;
}
.dt-tools, .dt-jump {
  padding: 8px 12px;
  background: var(--canvas);
  border-bottom: 1px solid var(--fine);
  flex-wrap: wrap;
}
.dt-space { flex: 1; }
.dt button {
  color: var(--muted);
  background: transparent;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px;
  white-space: nowrap;
}
.dt button:is(:hover, :focus-visible, [aria-pressed="true"]) {
  background: var(--hover);
  color: var(--accent-text);
}
.dt-filter, .dt-jump input {
  color: var(--muted);
  min-width: 0;
  border-radius: 7px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--input);
  background: var(--editor-background);
  height: 30px;
}
.dt-filter { flex: 1 1 160px; max-width: 320px; }
.dt-filter input {
  width: 0;
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  padding: 0;
  outline: none;
  color: var(--title);
  box-shadow: none;
}
.dt-filter:focus-within, .dt-jump input:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--focus);
}
.dt-jump input { width: 110px; margin-left: 5px; color: var(--title); }
.dt-tools .mica-select { background: var(--editor-background); }
.dt-tools .dt-scope { max-width: 148px; }
.dt-grid {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  outline: none;
  overflow-anchor: none;
  overscroll-behavior: contain;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.dt-sheet { min-width: 100%; }
.dt-head, .dt-record {
  width: 100%;
  background: var(--editor-background);
  border-bottom: 1px solid var(--fine);
}
.dt-head {
  position: sticky;
  top: 0;
  z-index: 3;
  height: var(--dt-header);
  background: var(--surface);
  color: var(--title);
  font-weight: 600;
  font-size: 12px;
}
.dt-heading, .dt-value {
  position: absolute;
  top: 0;
  height: 100%;
  border-right: 1px solid var(--fine);
}
.dt-heading button {
  justify-content: space-between;
  width: 100%;
  height: 100%;
  border-radius: 0;
  padding: 0 7px 0 9px;
  color: inherit;
  font-weight: 600;
}
.dt-heading button > span, .dt-value, .dt-content, .dt-sorted, .dt-header-info {
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.dt-heading.dt-active { color: var(--accent-text); background: var(--hover); }
.dt-hint { position: absolute; right: 5px; opacity: 0; }
.dt-heading:hover .dt-hint { opacity: 1; background: var(--surface); border-radius: 3px; }
.dt-resize {
  position: absolute;
  width: 7px;
  inset: 0 -4px 0 auto;
  z-index: 2;
  cursor: col-resize;
  touch-action: none;
}
.dt-resize:is(:hover,:active)::after {
  content: '';
  position: absolute;
  inset: 2px 3px;
  background: var(--primary);
}
.dt-body { position: relative; }
.dt-record {
  position: absolute;
  height: var(--dt-row);
}
.dt-record:hover { background: color-mix(in srgb, var(--text) 4%, var(--editor-background)); }
.dt-record.dt-current { background: color-mix(in srgb, var(--primary) 6%, var(--editor-background)); }
.dt .dt-index {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 0 12px 0 4px;
  position: sticky;
  z-index: 1;
  left: 0;
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
  width: var(--gutter);
  height: 100%;
  background: var(--canvas);
  border-radius: 0;
  border-right: 1px solid var(--fine);
}
.dt-head .dt-index { background: var(--surface); }
.dt .dt-current .dt-index, .dt .dt-index:hover {
  background: color-mix(in srgb, var(--primary) 8%, var(--canvas));
  color: var(--accent-text);
}
.dt-value {
  line-height: calc(var(--dt-row) - 1px);
  padding: 0 9px;
  white-space: pre;
  cursor: cell;
}
.dt-numeric { text-align: right; font-family: var(--editor-font); font-size: 12px; }
.dt-value[aria-selected="true"] {
  box-shadow: inset 0 0 0 1px var(--primary);
  background: var(--selected);
  color: var(--title);
}
.dt-empty, .dt-no-matches { flex: 1; justify-content: center; flex-direction: column; color: var(--muted); padding: 18px; }
.dt-empty button, .dt-no-matches button, .dt-detail button:first-child { color: var(--accent-text); }
.dt-no-matches { position: sticky; left: 0; padding-top: 40px; }
.dt-info, .dt-detail {
  color: var(--muted);
  min-height: 29px;
  padding: 3px 12px;
  background: var(--canvas);
  border-top: 1px solid var(--fine);
  gap: 12px;
  font-size: 11px;
  white-space: nowrap;
}
.dt-detail { padding: 5px 9px; font-size: 12px; gap: 5px; }
.dt-detail button:first-child { font-family: var(--editor-font); }
.dt-content {
  flex: 1;
  padding: 0 10px;
  border-left: 1px solid var(--fine);
  white-space: pre;
  color: var(--title);
  user-select: text;
}
.dt-expanded .dt-content {
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 120px;
  line-height: 1.7;
}
@container (max-width: 580px) {
  .dt-tools { gap: 5px; padding: 6px 8px; }
  .dt-filter { flex-basis: 112px; }
  .dt-tools .dt-scope { max-width: 112px; }
  .dt-tools .mica-select { padding-inline: 6px; }
  .dt-tools .dt-space { display: none; }
}
@container (max-width: 430px) {
  .dt-filter { flex-basis: 54%; max-width: none; }
  .dt-header-info { display: none; }
  .dt-info { gap: 7px; }
}
</style>
