<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  ArrowDown, ArrowUp, Binary, Check, CircleAlert, Copy, FileCode2, GitCompareArrows,
  LocateFixed, RefreshCw, Search, X,
} from '@lucide/vue'

const props = defineProps({ tab: Object })
const meta = shallowRef(null)
const source = ref(false)
const operation = ref('')
const warning = ref('')
const failure = ref('')
const format = computed(() => ({ HEX: 'Intel HEX', SREC: 'S-Record', BIN: 'BIN' })[props.tab.firmware])
const changes = computed(() => meta.value?.changes)
const differences = computed(() => {
  const result = changes.value
  return result ? result.different + result.missing + result.extra : 0
})
const paired = computed(() => !source.value && differences.value > 0)
const mappedBin = computed(() => meta.value?.right && [meta.value.right, meta.value.left].find(f => f.format === 'BIN'))
const total = computed(() => source.value ? meta.value?.left.lines ?? 0 : meta.value?.rows ?? 0)
const rowHeight = computed(() => paired.value ? 52 : 26)
const height = ref(500)
const scrollTop = ref(0)
const viewport = ref()
const pixels = computed(() => total.value * rowHeight.value)
const physical = computed(() => Math.min(pixels.value, 8000000))
const scale = computed(() => Math.max(1, (pixels.value - height.value) / Math.max(1, physical.value - height.value)))
// A physical pixel can cover multiple rows in large images. Keep explicit jumps byte-accurate.
const jumpAnchor = shallowRef(null)
const logicalTop = computed(() => jumpAnchor.value?.at === scrollTop.value
  ? jumpAnchor.value.top : scrollTop.value * scale.value)
const first = computed(() => Math.max(0, Math.floor(logicalTop.value / rowHeight.value) - 3))
const last = computed(() => Math.min(total.value, first.value + Math.ceil(height.value / rowHeight.value) + 7))
const cache = shallowRef({ offset: 0, rows: [] })
const visible = computed(() => {
  const start = first.value - cache.value.offset
  if (start < 0) return []
  return cache.value.rows.slice(start, last.value - cache.value.offset)
})
const position = computed(() => first.value * rowHeight.value - logicalTop.value + scrollTop.value)
const selection = ref(null)
const panel = ref('')
const field = ref()
const query = ref('')
const textSearch = ref(false)
const copied = ref(false)
const base = ref('')
const hit = ref(null)
const hex = (value, digits = 8) => value.toString(16).toUpperCase().padStart(digits, '0')
const hexByte = Array.from({ length: 256 }, (_, i) => hex(i, 2))
const number = value => value.toLocaleString('en-US')
const ascii = value => value < 0 ? ' ' : value >= 32 && value < 127 ? String.fromCharCode(value) : '·'
let current, copyTimer, loadingPage = false, serial = 0
let observer
function revealColumn() {
  const element = viewport.value
  if (source.value || !element || !selection.value || element.scrollWidth <= element.clientWidth) return
  const column = element.querySelector('.heading .cells')?.children[selection.value.start % 16]
  if (!column) return
  const cell = column.getBoundingClientRect()
  const left = cell.left - element.getBoundingClientRect().left
  const overflow = left + cell.width - element.clientWidth
  if (overflow > 0) element.scrollLeft += overflow + 4
  else if (left < 0) element.scrollLeft += left - 4
}
watch(viewport, element => {
  observer?.disconnect()
  if (!element) return
  const measure = () => {
    const atEnd = scrollTop.value > 0 && scrollTop.value + height.value >= physical.value - 1
    height.value = Math.max(0, element.clientHeight - (source.value ? 0 : 30))
    if (atEnd) element.scrollTop = element.scrollHeight
    revealColumn()
  }
  observer = new ResizeObserver(measure)
  observer.observe(element)
  measure()
}, { flush: 'post' })

function release() {
  serial++
  if (!current) return
  current({ action: 'close' }).catch(error => console.warn('关闭固件预览失败', error))
  current = undefined
}

onBeforeUnmount(() => {
  release()
  observer?.disconnect()
  clearTimeout(copyTimer)
})

function message(error) {
  return error.message.replace(/^.*?Error: /g, '').replace(/^Error: /, '')
}

function load() {
  release()
  meta.value = null
  selection.value = null
  panel.value = warning.value = failure.value = operation.value = ''
  if (props.tab.missing) {
    failure.value = '磁盘文件已移除。'
    return
  }
  const id = crypto.randomUUID()
  const path = props.tab.path
  current = request => window.chert.firmware(id, path, request)
  configure({ action: 'open' })
}

function moveTo(row) {
  const element = viewport.value
  if (!element) return
  height.value = element.clientHeight - (source.value ? 0 : 30)
  const above = Math.floor(height.value / (2 * rowHeight.value))
  const top = Math.max(0, Math.min((row - above) * rowHeight.value, pixels.value - height.value))
  element.scrollTop = top / scale.value
  scrollTop.value = element.scrollTop
  jumpAnchor.value = scale.value > 1 ? { at: element.scrollTop, top } : null
}

async function reset(row = 0) {
  serial++
  cache.value = { offset: 0, rows: [] }
  selection.value = hit.value = null
  warning.value = ''
  jumpAnchor.value = null
  scrollTop.value = 0
  await nextTick()
  if (viewport.value) viewport.value.scrollLeft = 0
  moveTo(row)
  await fetchPage()
}

async function configure(request) {
  if (!current || operation.value) return
  const send = current
  operation.value = request.action
  warning.value = ''
  try {
    const data = await send(request)
    if (current !== send || !data) return
    meta.value = data
    base.value = hex(mappedBin.value?.base || 0)
    source.value = !!data.left.problem
    panel.value = ''
    await reset(Math.max(0, (data.left.problem?.line ?? 1) - 1))
    if (current === send && data.changes?.first >= 0) {
      const target = await send({ action: 'locate', address: data.changes.first })
      if (current === send) selectTarget(target, 1)
    }
  } catch (error) {
    if (current !== send) return
    if (meta.value) warning.value = message(error)
    else failure.value = message(error)
  } finally {
    if (current === send) operation.value = ''
  }
}
watch(() => [props.tab.path, props.tab.fileRevision, props.tab.missing], load, { immediate: true })

async function fetchPage() {
  if (!current || loadingPage || failure.value || !total.value || first.value >= total.value) return
  const end = cache.value.offset + cache.value.rows.length
  if (cache.value.offset <= first.value && end >= last.value) return
  const turn = serial
  const offset = Math.max(0, first.value - 48)
  loadingPage = true
  try {
    const rows = await current({ action: source.value ? 'source' : 'page', offset, count: 256 })
    if (turn === serial) cache.value = { offset, rows }
  } catch (error) {
    if (turn === serial) failure.value = message(error)
  } finally {
    loadingPage = false
    if (turn !== serial || first.value < offset || (last.value > offset + 256 && first.value > offset + 48)) fetchPage()
  }
}
watch([first, last], fetchPage)

function changeMode(raw) {
  if (!meta.value || !!meta.value.left.problem || raw === source.value || operation.value) return
  panel.value = ''
  source.value = raw
  reset()
}
async function showPanel(mode) {
  if (meta.value?.left.problem || !meta.value || operation.value) return
  if (source.value) changeMode(false)
  if (mode !== panel.value) query.value = ''
  panel.value = mode
  warning.value = ''
  await nextTick()
  field.value?.focus()
  field.value?.select()
}
defineExpose({ jump: () => showPanel('jump'), find: () => showPanel('find') })

function address(text) {
  const value = text.trim().replace(/^0x/i, '')
  if (!/^[0-9a-f]{1,8}$/i.test(value)) throw Error('请输入十六进制地址。')
  return parseInt(value, 16)
}
function updateBase() {
  try { configure({ action: 'base', base: address(base.value) }) }
  catch (error) { warning.value = error.message }
}
function selectTarget(target, length) {
  selection.value = { start: target.address, end: target.address + length - 1, side: target.side }
  moveTo(target.row)
  revealColumn()
}
async function navigate(action, backwards = false) {
  if (!current || operation.value) return
  const send = current
  operation.value = action
  warning.value = ''
  try {
    const request = { action, backwards }
    if (action === 'jump') {
      request.action = 'locate'
      request.address = address(query.value)
    } else if (action === 'find') {
      const value = query.value.replace(/0x/gi, '').replace(/[\s,]/g, '')
      if (!textSearch.value && !/^(?:[a-f\d]{2})+$/i.test(value)) throw Error('请按两个字符一组输入十六进制字节。')
      request.pattern = textSearch.value ? [...new TextEncoder().encode(query.value)] :
        value.match(/../g).map(byte => parseInt(byte, 16))
      if (hit.value === request.pattern.join(',')) request.address = selection.value?.start
    } else request.address = selection.value?.start
    const result = await send(request)
    if (current !== send) return
    hit.value = request.pattern?.join(',')
    selectTarget(result, request.pattern?.length || 1)
  } catch (error) {
    if (current === send) warning.value = message(error)
  } finally {
    if (current === send) operation.value = ''
  }
}

function prefixSize(line) {
  if (line.startsWith(':')) return 9
  return /^[sS][37]/.test(line) ? 12 : /^[sS][268]/.test(line) ? 10 : 8
}
function selected(at, side) {
  const range = selection.value
  return range && (!range.side || range.side === side) && range.start <= at && at <= range.end
}
function selectByte(row, column, side, extend) {
  if (row[side][column] < 0) return
  const at = row.address + column
  const range = selection.value
  const anchor = extend && range && (!range.side || side === range.side) ? range.anchor ?? range.start : at
  selection.value = { start: Math.min(at, anchor), end: Math.max(at, anchor), anchor, side }
  hit.value = null
  warning.value = ''
  viewport.value?.focus({ preventScroll: true })
}
async function copy() {
  if (!selection.value || source.value) return
  const { start, end, side } = selection.value
  try {
    const output = await current({ action: 'copy', side, address: start, count: end - start + 1 })
    await window.chert.writeClipboardText(output)
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copied.value = false }, 1200)
  } catch (error) { warning.value = message(error) }
}
function keydown(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !source.value && selection.value) {
    event.preventDefault()
    copy()
  }
}
function closePanel() {
  warning.value = panel.value = ''
  viewport.value?.focus()
}
</script>

<template>
  <section class="firmware" aria-label="固件预览">
    <div v-if="failure" class="empty-state">
      <CircleAlert :size="18" /> {{ failure }}
      <button type="button" @click="load"><RefreshCw :size="14" />重新加载</button>
    </div>
    <div v-else-if="!meta" class="empty-state">正在读取固件…</div>
    <template v-else>
      <div class="tools">
        <div class="fw-modes" role="group" aria-label="固件视图">
          <button :aria-pressed="!source" :disabled="!!meta.left.problem" @click="changeMode(false)"><Binary :size="15"/>十六进制</button>
          <button v-if="meta.left.format !== 'BIN'" :aria-pressed="source" @click="changeMode(true)"><FileCode2 :size="14"/>原始记录</button>
        </div>
        <span class="spacer"></span>
        <template v-if="!meta.left.problem">
          <button title="跳转到地址 · Ctrl + G" aria-label="跳转到地址" :aria-pressed="panel === 'jump'" @click="showPanel('jump')">
            <LocateFixed :size="15"/><span>定位</span>
          </button>
          <button title="查找当前固件的字节 · Ctrl + F" aria-label="查找字节" :aria-pressed="panel === 'find'" @click="showPanel('find')">
            <Search :size="15"/><span>查找</span>
          </button>
          <i></i>
          <button class="compare" aria-label="对比固件" :disabled="!!operation" @click="configure({action:'compare'})">
            <GitCompareArrows :size="15"/>{{ operation === 'compare' ? '正在对比…' : meta.right ? '更换文件' : '对比固件' }}
          </button>
        </template>
      </div>
      <div v-if="meta.left.problem" class="banner danger">
        <CircleAlert :size="15"/>
        <button @click="moveTo(meta.left.problem.line - 1)">第 {{ meta.left.problem.line }} 行</button>
        {{ meta.left.problem.message }}
      </div>
      <div v-if="meta.right && !source" class="comparison">
        <div class="summary">
          <strong v-if="!differences" class="success"><Check :size="15"/>内容一致</strong>
          <strong v-else class="changed">{{ number(differences) }} 字节差异</strong>
          <small v-if="changes?.extra || changes?.missing" class="detail">
            <span v-if="changes.different">不同 {{ number(changes.different) }}</span>
            <span v-if="changes.missing">仅 A {{ number(changes.missing) }}</span>
            <span v-if="changes.extra">仅 B {{ number(changes.extra) }}</span>
          </small>
          <span class="spacer"></span>
          <form v-if="mappedBin" class="mapping" @submit.prevent="updateBase">
            <label>BIN 基址 <input v-model="base" aria-label="BIN 基址" maxlength="10" spellcheck="false" title="十六进制地址 · 回车应用" @keydown.esc="base = hex(mappedBin.base)" /></label>
            <button v-if="base !== hex(mappedBin.base)" title="应用基址" aria-label="应用基址"><Check :size="14"/></button>
          </form>
          <template v-if="differences">
            <button aria-label="上一个差异" title="上一个差异" @click="navigate('difference', true)"><ArrowUp :size="15"/></button>
            <button aria-label="下一个差异" title="下一个差异" @click="navigate('difference')"><ArrowDown :size="15"/></button>
          </template>
          <button aria-label="关闭对比" title="关闭对比" @click="configure({action:'clear'})"><X :size="15"/></button>
        </div>
        <div class="files">
          <span v-for="(item, i) in [meta.left, meta.right]" :key="i" :title="item.name">
            <b>{{ i ? 'B' : 'A' }}</b><bdi>{{ item.name }}</bdi>
          </span>
        </div>
      </div>
      <form v-if="panel" class="search" @submit.prevent="navigate(panel)" @keydown.esc.stop.prevent="closePanel">
        <div v-if="panel === 'find'" class="fw-modes">
          <button type="button" :aria-pressed="!textSearch" @click="textSearch = false; field.focus()">HEX</button>
          <button type="button" :aria-pressed="textSearch" @click="textSearch = true; field.focus()">文本</button>
        </div>
        <span v-else>地址</span>
        <input ref="field" v-model="query" :aria-label="panel === 'jump' ? '十六进制地址' : '搜索内容'"
          :placeholder="panel === 'jump' ? '0x' + hex(meta.left.start) : textSearch ? 'UTF-8 文本' : 'AA BB CC'"
          maxlength="800" spellcheck="false" @input="warning = ''" @keydown.shift.enter.prevent="navigate(panel, true)" />
        <button v-if="panel === 'find'" type="button" aria-label="上一个匹配" title="上一个匹配" @click="navigate(panel, true)"><ArrowUp :size="15"/></button>
        <button :aria-label="panel === 'find' ? '下一个匹配' : '跳转'"><ArrowDown v-if="panel === 'find'" :size="15"/><template v-else>跳转</template></button>
        <button type="button" aria-label="关闭查找" @click="closePanel"><X :size="15"/></button>
      </form>
      <div v-if="warning" class="banner" role="status"><CircleAlert :size="14"/>{{ warning }}
        <span class="spacer"></span>
        <button aria-label="重新加载" title="重新加载" @click="load"><RefreshCw :size="14"/></button>
        <button aria-label="关闭提示" @click="warning = ''"><X :size="14"/></button>
      </div>
      <div v-if="!total" class="empty-state">没有数据记录</div>
      <div v-else ref="viewport" class="viewport" tabindex="0" aria-label="固件数据"
        @scroll="scrollTop = $event.target.scrollTop" @keydown="keydown">
        <div class="sheet" :class="{ raw: source, paired }">
          <div v-if="!source" class="heading row">
            <span class="address">地址</span>
            <span v-if="paired"></span>
            <span class="cells"><span v-for="index in 16" :key="index">{{ hexByte[index - 1] }}</span></span>
            <span class="ascii">ASCII</span>
          </div>
          <div class="scroll-space" :style="{height: physical + 'px'}">
            <div class="visible" :style="{transform:'translateY(' + position + 'px)'}">
              <template v-if="source">
                <div v-for="(line, i) in visible" :key="first+i" class="raw-row" :class="{ invalid: first+i+1 === meta.left.problem?.line }">
                  <span>{{ first+i+1 }}</span><code v-if="first+i+1 !== meta.left.problem?.line && line.length >= prefixSize(line) + 2"><b>{{ line.slice(0, prefixSize(line)) }}</b>{{ line.slice(prefixSize(line), -2) }}<em>{{ line.slice(-2) }}</em></code>
                  <code v-else>{{ line }}</code>
                </div>
              </template>
              <template v-else>
                <div v-for="row in visible" :key="row.address" class="block" :class="{ gap: row.gap }">
                  <div v-for="side in (paired ? ['left','right'] : ['left'])" :key="side" class="row" :class="side">
                    <span class="address">{{ hex(row.address) }}</span>
                    <span v-if="paired" class="fw-side">{{ side === 'left' ? 'A' : 'B' }}</span>
                    <span class="cells">
                      <span v-for="(value,i) in row[side]" :key="i" :data-address="row.address + i"
                        :class="{ unmapped: value < 0, zero: value === 0 || value === 255, chosen: selected(row.address+i, side),
                          difference: paired && value !== row[side === 'left' ? 'right' : 'left'][i] }"
                        @click="selectByte(row, i, side, $event.shiftKey)">{{ value < 0 ? '··' : hexByte[value] }}</span>
                    </span>
                    <span class="ascii"><span v-for="(value,i) in row[side]" :key="i" :class="{ chosen: selected(row.address+i, side) }" @click="selectByte(row, i, side, $event.shiftKey)">{{ ascii(value) }}</span></span>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </div>
      <div class="info">
        <strong>{{ format }}</strong>
        <span v-if="source">{{ number(meta.left.lines) }} 行</span>
        <span v-else>{{ number(meta.left.length) }} 字节</span>
        <span v-if="!source && meta.left.sections > 1">{{ meta.left.sections }} 个地址段</span>
        <span v-if="!meta.left.problem && meta.left.format !== 'BIN'" class="verified" title="记录格式与校验和正确"><Check :size="13"/>校验通过</span>
        <span class="spacer"></span>
        <template v-if="!source && selection">
          <span class="location">0x{{ hex(selection.start) }}</span>
          <span v-if="selection.end > selection.start">{{ number(selection.end - selection.start + 1) }} 字节</span>
          <button aria-label="复制所选字节" :title="(paired ? (selection.side === 'right' ? '复制 B' : '复制 A') : '复制') + ' 所选字节 · Ctrl + C'" @click="copy">
            <Check v-if="copied" :size="14"/><Copy v-else :size="14"/>
          </button>
        </template>
        <span v-else-if="!source && meta.left.length" class="location">{{ hex(meta.left.start) }} – {{ hex(meta.left.end - 1) }}</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.firmware {
  --ok: #147452;
  --plus: #147452;
  --minus: var(--diagnostic-error);
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--editor-background);
  color: var(--text);
  container-type: inline-size;
}
:root[data-theme='dark'] .firmware { --ok: #6ed2ac; --plus: #6ed2ac; }
.tools, .summary, .search, .banner, .info, .files, .mapping, .empty-state {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  flex-wrap: wrap;
  min-width: 0;
  font-size: 12px;
}
.tools, .comparison, .search, .banner { padding: 7px 12px; border-bottom: 1px solid var(--fine); }
.tools, .search, .info { background: var(--canvas); }
.tools i { height: 14px; width: 1px; background: var(--fine); margin: 0 2px; }
button, .summary strong, .verified {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
}
button {
  color: var(--muted);
  background: transparent;
  min-height: 26px;
  min-width: 26px;
  font-weight: 400;
  border-radius: 6px;
  padding: 4px 7px;
  font-size: 12px;
}
button:not(:disabled):hover, button[aria-pressed=true] { color: var(--accent-text); background: var(--hover); }
button.compare { color: var(--title); border: 1px solid var(--input); background: var(--editor-background); padding: 4px 10px; }
.fw-modes { display: inline-flex; flex: none; padding: 2px; gap: 2px; border-radius: 8px; background: var(--panel); }
.fw-modes button { min-height: 24px; padding: 2px 9px; }
.fw-modes button[aria-pressed=true] {
  color: var(--title);
  font-weight: 500;
  box-shadow: 0 1px 3px #00000012, inset 0 0 0 1px var(--fine);
  background: var(--editor-background);
}
.comparison { padding: 6px 14px 10px; }
.summary { gap: 4px; }
.success, .verified { color: var(--ok); }
.changed, .banner { color: var(--diagnostic-warning); }
.detail { display: inline-flex; gap: 9px; margin-inline-start: 8px; color: var(--muted); font-size: inherit; }
.summary button, .info button, .search button:not([aria-pressed]) { padding-inline: 5px; }
.mapping { gap: 1px; color: var(--muted); margin-right: 4px; }
.mapping input, .search input {
  font: 12px/1.4 var(--editor-font);
  color: var(--title);
  padding: 4px 8px;
  border: 1px solid var(--input);
  border-radius: 6px;
  background: var(--editor-background);
}
.mapping input { width: 12ch; margin-left: 4px; }
.search input { flex: 1; min-width: 92px; max-width: 400px; }
.files { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 20px; margin-top: 6px; }
.files span { display: flex; align-items: center; gap: 7px; color: var(--muted); min-width: 0; }
.files bdi { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; direction: rtl; text-align: left; }
.files b, .fw-side { font: 600 11px var(--editor-font); color: var(--muted); }
.files b { min-width: 18px; text-align: center; line-height: 18px; background: var(--surface); border-radius: 5px; }
.danger, .danger button { color: var(--diagnostic-error); }
.danger button { text-decoration: underline; }
.empty-state { flex: 1; justify-content: center; color: var(--muted); padding: 20px; }
.viewport {
  flex: 1;
  overflow: auto;
  min-height: 0;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  outline: none;
  overflow-anchor: none;
}
.sheet {
  --address: 12ch;
  min-width: 83ch;
  max-width: 104ch;
  font: clamp(12px, var(--code-size), 18px)/1 var(--editor-font);
  font-variant-ligatures: none;
  font-weight: 400;
  color: var(--title);
}
.sheet.paired { min-width: 86ch; }
.row {
  display: grid;
  align-items: center;
  grid-template-columns: var(--address) minmax(0, 1fr) 20ch;
  height: 26px;
}
.paired .row { grid-template-columns: var(--address) 3ch minmax(0, 1fr) 20ch; }
.block:hover { background: var(--hover); }
.block.gap { box-shadow: inset 0 1px var(--line); }
.heading {
  z-index: 2;
  position: sticky;
  top: 0;
  background: var(--editor-background);
  height: 30px;
  color: var(--muted);
  border-bottom: 1px solid var(--fine);
}
.heading > span { opacity: .9; }
.heading .address { font: 12px var(--interface-font); }
.address { text-align: right; padding-right: 2ch; color: var(--muted); }
.cells { display: grid; align-items: center; grid-template-columns: repeat(8,1fr) 1ch repeat(8,1fr); text-align: center; }
.cells::before { content: ''; grid-area: 1 / 9; }
.cells span { line-height: 22px; margin-inline: 1px; border-radius: 4px; }
.cells span:nth-child(9) { grid-column: 10; }
.ascii { white-space: pre; padding-left: 2ch; margin-left: 1ch; border-left: 1px solid var(--fine); color: var(--muted); }
.ascii span { display: inline-block; width: 1ch; line-height: 21px; }
.row:not(.heading) :is(.cells,.ascii) span { cursor: pointer; }
.row:not(.heading) :is(.cells,.ascii) span:hover { background: var(--selected); color: var(--accent-text); }
.zero { color: var(--muted); }
.unmapped { color: color-mix(in srgb, var(--muted) 50%, transparent); }
.paired .block { border-bottom: 1px solid var(--fine); height: 52px; }
.right .address { color: transparent; }
.right { color: var(--muted); }
.left .difference { color: var(--minus); background: color-mix(in srgb, var(--minus) 12%, transparent); }
.right .difference { color: var(--plus); background: color-mix(in srgb, var(--plus) 14%, transparent); }
.chosen { background: var(--selected); color: var(--accent-text); }
.cells .chosen { box-shadow: inset 0 0 0 1px var(--primary); }
.visible { position: absolute; inset: 0 0 auto; }
.scroll-space { position: relative; }
.raw { max-width: none; min-width: 100%; }
.raw-row { display: flex; height: 26px; align-items: center; width: max-content; min-width: 100%; }
.raw-row > span { position: sticky; left: 0; line-height: 26px; background: var(--editor-background); text-align: right; padding-right: 2ch; width: 10ch; color: var(--muted); }
.raw-row code { font: inherit; white-space: pre; user-select: text; padding-right: 20px; }
.raw-row code b { color: var(--primary); font-weight: 500; }
.raw-row code em { color: var(--ok); font-style: normal; }
.invalid { color: var(--minus); background: color-mix(in srgb, var(--minus) 8%, transparent); }
.info { min-height: 32px; padding: 3px 14px; gap: 12px; border-top: 1px solid var(--fine); color: var(--muted); font-size: 11px; }
.info strong { font-weight: 500; color: var(--title); }
.location { font: 12px var(--editor-font); }
@container (max-width: 720px) {
  .sheet:not(.raw) {
    --address: 11ch;
    font-size: clamp(12px, 2.55cqi, min(18px, var(--code-size)));
    min-width: 80ch;
  }
  .sheet.paired { min-width: 83ch; }
}
@container (max-width: 640px) {
  .tools button > span, .detail { display: none; }
  .tools, .summary { gap: 3px; }
  .files { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .info { gap: 6px; }
}
@container (max-width: 420px) {
  .tools { padding-inline: 6px; }
  .tools button { padding-inline: 5px; }
  .tools i, .tools .fw-modes svg { display: none; }
}
</style>
