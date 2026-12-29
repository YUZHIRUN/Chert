<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, ChevronUp, CircleAlert, FileText, GalleryHorizontal,
  ListTree, LoaderCircle, Minus, Plus, Scan, Search, X,
} from '@lucide/vue'
import { acquirePdf, releasePdf, pageMatches, searchText } from './pdfDocument.js'
import PdfPage from './PdfPage.vue'

const props = defineProps({ tab: Object, group: Object })
const emit = defineEmits(['position'])
const session = shallowRef()
const pdf = computed(() => session.value?.document)
const password = ref('')
const failure = computed(() => props.tab.missing ? '文件已移除或移动。' : session.value?.error)
const viewport = ref(), pageField = ref(), queryField = ref(), container = ref()
const pageNumber = ref(1), pageInput = ref('1'), zoom = ref('width')
const width = ref(0), height = ref(0), physicalTop = ref(0)
const notice = ref('')
const dimensions = shallowRef(new Map())
const outlineOpen = ref(false), bookmarks = shallowRef(), expanded = shallowRef(new Set())
const titleFilter = ref(''), outlineError = ref(''), selectedTitle = shallowRef(null)
const searchOpen = ref(false), query = ref(''), searchStatus = ref(''), searching = ref(false)
const hit = shallowRef(), searchResults = shallowRef()
let observer, searchId = 0, reveal, destinationId = 0

const gap = 16
const scale100 = 96 / 72
const total = computed(() => pdf.value?.numPages ?? 0)
const clamp = (value, low, high) => Math.max(low, Math.min(value, high))
const sizeAt = number => dimensions.value.get(number) ?? session.value.initialSize
function scaleFor(size) {
  if (typeof zoom.value === 'number') return zoom.value * scale100
  const fit = Math.max(1, width.value - gap * 2) / size.width
  return Math.min(scale100 * 4, zoom.value === 'page' ? Math.min(fit, Math.max(1, height.value - gap * 2) / size.height) : fit)
}
const percent = computed(() => total.value ? Math.round(100 * scaleFor(sizeAt(pageNumber.value)) / scale100) : 100)
const layout = computed(() => {
  const starts = new Float64Array(total.value + 1)
  let y = gap
  for (let index = 0; index < total.value; index++) {
    const size = sizeAt(index + 1)
    starts[index] = y
    y += Math.ceil(size.height * scaleFor(size)) + gap
  }
  starts[total.value] = y
  // Leave room to align the last page when a narrow split makes it shorter than the viewport.
  if (total.value) y = Math.max(y, starts[total.value - 1] - gap + height.value)
  // Chromium caps layout dimensions. Compress the scrollbar only, never the visible pages.
  const extent = Math.min(14_000_000, y)
  const ratio = Math.max(1, (y - height.value) / Math.max(1, extent - height.value))
  return { starts, extent, ratio }
})
const top = computed(() => physicalTop.value * layout.value.ratio)
function at(y) {
  let left = 0, right = total.value
  const { starts } = layout.value
  while (left + 1 < right) {
    const middle = (left + right) >>> 1
    if (starts[middle] - gap / 2 <= y) left = middle
    else right = middle
  }
  return left + 1
}
const visible = computed(() => {
  if (!width.value || !height.value || !total.value) return []
  const pages = []
  const first = at(top.value), last = at(top.value + height.value)
  for (let number = first; number <= last; number++) {
    const size = sizeAt(number)
    const scale = scaleFor(size)
    const y = layout.value.starts[number - 1] + physicalTop.value - top.value
    pages.push({ number, scale, width: Math.ceil(size.width * scale),
      style: { top: y + 'px', width: size.width * scale + 'px', height: size.height * scale + 'px',
        '--total-scale-factor': scale * (size.userUnit || 1) } })
  }
  return pages
})
const sheetStyle = computed(() => ({
  height: layout.value.extent + 'px',
  minWidth: Math.max(0, ...visible.value.map(item => item.width)) + 2 * gap + 'px',
}))

function location() {
  const number = pageNumber.value
  const { starts } = layout.value
  const fraction = (top.value + gap - starts[number - 1]) / (starts[number] - starts[number - 1])
  return { pdfPage: number, pdfOffset: clamp(fraction, 0, 1), pdfZoom: zoom.value }
}
function scrolled() {
  if (!viewport.value || !total.value || !width.value) return
  physicalTop.value = viewport.value.scrollTop
  pageNumber.value = at(top.value + Math.min(48, height.value * 0.2))
  if (document.activeElement !== pageField.value) pageInput.value = String(pageNumber.value)
  if (props.group.ids.includes(props.tab.id)) {
    props.group.views[props.tab.id] = location()
    emit('position')
  }
}
async function showPage(number, offset = 0) {
  const current = pdf.value
  number = clamp(number, 1, total.value)
  await nextTick()
  const element = viewport.value
  if (!element || !current || pdf.value !== current) return
  const { starts, ratio } = layout.value
  element.scrollTop = (starts[number - 1] - gap + (starts[number] - starts[number - 1]) * offset) / ratio
  scrolled()
}
function rememberSize(number, size) {
  const known = sizeAt(number)
  if (known.height === size.height && known.width === size.width && known.userUnit === size.userUnit) return
  const here = location()
  dimensions.value = new Map(dimensions.value).set(number, size)
  showPage(here.pdfPage, here.pdfOffset)
}
watch(viewport, element => {
  observer?.disconnect()
  if (!element) return
  function measure() {
    if (!pdf.value || viewport.value !== element || !element.clientWidth) return
    const previous = props.group.views[props.tab.id]
    width.value = element.clientWidth
    height.value = element.clientHeight
    showPage(previous?.pdfPage ?? 1, previous?.pdfOffset ?? 0)
  }
  observer = new ResizeObserver(measure)
  observer.observe(element)
  measure()
}, { flush: 'post' })

function setZoom(value) {
  const here = location()
  zoom.value = typeof value === 'number' ? clamp(Math.round(value * 100) / 100, 0.25, 4) : value
  showPage(here.pdfPage, here.pdfOffset)
}
function wheel(event) {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  setZoom(percent.value / 100 - Math.sign(event.deltaY) * 0.1)
}
function jump() {
  pageField.value?.focus()
  pageField.value?.select()
}
function submitPage() {
  const value = Number(pageInput.value)
  if (!Number.isInteger(value) || value < 1 || value > total.value) {
    notice.value = '请输入 1 至 ' + total.value + ' 之间的页码。'
    jump()
    return
  }
  notice.value = ''
  viewport.value?.focus({ preventScroll: true })
  showPage(value)
}
function pageKeys(event) {
  if (event.altKey || event.metaKey || event.ctrlKey) return
  const destination = { PageUp: pageNumber.value - 1, PageDown: pageNumber.value + 1, Home: 1, End: total.value }[event.key]
  if (typeof destination === 'number') {
    event.preventDefault()
    showPage(destination)
  }
}

async function toggleOutline() {
  const current = pdf.value
  if (!current) return
  outlineOpen.value = !outlineOpen.value
  if (!outlineOpen.value || bookmarks.value) return
  outlineError.value = ''
  try {
    const tree = await current.getOutline()
    if (pdf.value === current) bookmarks.value = tree ?? []
  } catch {
    if (pdf.value === current) outlineError.value = '目录不可用。'
  }
}
const titles = computed(() => {
  const needle = titleFilter.value.trim().toLowerCase()
  const list = []
  const stack = (bookmarks.value ?? []).map(item => ({ item, depth: 0 })).reverse()
  while (stack.length) {
    const row = stack.pop()
    const { item, depth } = row
    if (!needle || item.title.toLowerCase().includes(needle)) list.push(row)
    if (needle || expanded.value.has(item)) {
      for (let index = item.items.length - 1; index >= 0; index--)
        stack.push({ item: item.items[index], depth: depth + 1 })
    }
  }
  return list
})
const titleTop = ref(0), titlePane = ref()
watch([titleFilter, outlineOpen], () => {
  titleTop.value = 0
  if (titlePane.value) titlePane.value.scrollTop = 0
})
const titleStart = computed(() => Math.max(0, Math.floor(titleTop.value / 30) - 4))
function toggleItem(item) {
  const next = new Set(expanded.value)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  expanded.value = next
}
async function goTo(destination, title) {
  if (!destination && title?.items?.length) return toggleItem(title)
  const current = pdf.value, id = ++destinationId
  notice.value = ''
  try {
    const target = typeof destination === 'string' ? await current.getDestination(destination) : destination
    if (!Array.isArray(target)) throw Error()
    const [entry, kind] = target
    const number = 1 + (Number.isInteger(entry) ? entry : await current.getPageIndex(entry))
    if (number < 1 || number > current.numPages) throw Error()
    const page = await current.getPage(number)
    if (id !== destinationId || pdf.value !== current) return
    const size = page.getViewport({ scale: 1 })
    rememberSize(number, size)
    selectedTitle.value = title ? { item: title, number } : null
    if (container.value.clientWidth <= 660) outlineOpen.value = false
    const y = kind?.name === 'XYZ' ? target[3] : ['FitH', 'FitBH'].includes(kind?.name) ? target[2] : null
    const offset = Number.isFinite(y) ? clamp((size.convertToViewportPoint(0, y)[1] - 12) / size.height, 0, 0.98) : 0
    await showPage(number, offset)
    viewport.value?.focus({ preventScroll: true })
  } catch {
    if (id === destinationId) notice.value = '此链接没有可用的文档内目标。'
  }
}

function clearSearch() {
  searchId++
  searching.value = false
  searchStatus.value = ''
  hit.value = searchResults.value = reveal = null
}
async function find() {
  if (!pdf.value) return
  searchOpen.value = true
  await nextTick()
  queryField.value?.focus()
  queryField.value?.select()
}
function closeSearch() {
  clearSearch()
  searchOpen.value = false
  viewport.value?.focus({ preventScroll: true })
}
function located(match, rect) {
  if (match !== reveal || !viewport.value) return
  reveal = null
  const element = viewport.value
  const bounds = element.getBoundingClientRect()
  if (rect.top < bounds.top || rect.bottom > bounds.bottom - 12)
    element.scrollTop += (rect.top - bounds.top - element.clientHeight * 0.3) / layout.value.ratio
  if (rect.left < bounds.left || rect.right > bounds.right)
    element.scrollLeft += rect.left - bounds.left - element.clientWidth * 0.35
}
async function seek(step = 1) {
  const current = pdf.value, needle = searchText(query.value)
  if (!needle || !current) return
  const token = ++searchId
  const last = searchResults.value
  const resume = last && last.number === pageNumber.value
  const start = pageNumber.value
  searching.value = true
  try {
    for (let count = 0; count <= current.numPages; count++) {
      const number = (start - 1 + step * count + current.numPages) % current.numPages + 1
      let offsets
      if (last?.number === number) offsets = last.offsets
      else {
        if (count === current.numPages) break
        searchStatus.value = '第 ' + number + ' 页'
        const page = await current.getPage(number)
        if (token !== searchId) return
        const content = await page.getTextContent()
        if (!visible.value.some(item => item.number === number)) page.cleanup()
        if (token !== searchId) return
        offsets = pageMatches(content.items, needle)
      }
      const index = !count && resume ? last.index + step : step > 0 ? 0 : offsets.length - 1
      if (index < 0 || index >= offsets.length) continue
      searchResults.value = { number, offsets, index }
      searchStatus.value = '本页 ' + (index + 1) + ' / ' + offsets.length
      if (number !== pageNumber.value) await showPage(number)
      if (token !== searchId) return
      hit.value = reveal = { number, offset: offsets[index], length: needle.length }
      return
    }
    searchStatus.value = '未找到'
    hit.value = null
  } catch {
    if (token === searchId) searchStatus.value = '无法提取文字'
  } finally {
    if (token === searchId) searching.value = false
  }
}
function submitPassword() {
  const prompt = session.value?.password
  if (!prompt) return
  session.value.password = null
  prompt.submit(password.value)
  password.value = ''
}

function reset(retry = false) {
  clearSearch()
  destinationId++
  releasePdf(props.tab, session.value)
  session.value = null
  password.value = query.value = titleFilter.value = notice.value = outlineError.value = ''
  searchOpen.value = outlineOpen.value = false
  bookmarks.value = selectedTitle.value = null
  titleTop.value = physicalTop.value = width.value = height.value = 0
  expanded.value = new Set()
  dimensions.value = new Map()
  pageNumber.value = 1
  pageInput.value = '1'
  zoom.value = props.group.views[props.tab.id]?.pdfZoom ?? 'width'
  if (!props.tab.missing) session.value = acquirePdf(props.tab, retry)
}
watch(() => [props.tab.fileRevision, props.tab.path, props.tab.missing], () => reset(), { immediate: true })
onBeforeUnmount(() => {
  observer?.disconnect()
  destinationId++
  clearSearch()
  releasePdf(props.tab, session.value)
})
defineExpose({ jump, find, toggleOutline })
</script>

<template>
  <section ref="container" class="pdf-reader" aria-label="PDF 预览">
    <div v-if="failure" role="alert" class="pdf-message">
      <CircleAlert :size="23"/>{{ failure }}
      <button v-if="!tab.missing" type="button" @click="reset(true)">重新加载</button>
    </div>
    <form v-else-if="session?.password" class="pdf-message" @submit.prevent="submitPassword">
      <FileText :size="24"/> {{ session.password.incorrect ? '密码不正确，请重试' : '此文档需要密码' }}
      <input v-model="password" type="password" aria-label="PDF 密码" autocomplete="off"/>
      <button type="submit">打开文档</button>
    </form>
    <div v-else-if="!pdf" class="pdf-message" role="status"><LoaderCircle class="spin" :size="20"/>正在打开 PDF…</div>
    <template v-else>
      <div class="pdf-tools" role="toolbar" aria-label="PDF 阅读工具">
        <button title="目录 · Ctrl + F12" aria-label="目录" :aria-pressed="outlineOpen" @click="toggleOutline">
          <ListTree :size="16"/><span class="pdf-caption">目录</span>
        </button>
        <div class="pdf-center">
          <button aria-label="上一页" title="上一页" :disabled="pageNumber <= 1" @click="showPage(pageNumber - 1)"><ChevronUp :size="15"/></button>
          <input ref="pageField" v-model="pageInput" class="pdf-number" inputmode="numeric" aria-label="页码"
            title="跳转到页 · Ctrl + G" maxlength="7" @focus="$event.target.select()"
            @keydown.enter.prevent="submitPage" @blur="pageInput = String(pageNumber)"
            @keydown.esc="notice = ''; $event.target.blur()" @input="notice = ''" />
          <span class="pdf-count">/ {{ total }}</span>
          <button aria-label="下一页" title="下一页" :disabled="pageNumber >= total" @click="showPage(pageNumber + 1)"><ChevronDown :size="15"/></button>
          <i></i>
          <button aria-label="缩小" title="缩小" :disabled="percent <= 25" @click="setZoom(percent / 100 - 0.1)"><Minus :size="14"/></button>
          <button class="pdf-zoom" title="恢复至 100%" aria-label="实际大小" @click="setZoom(1)">{{ percent }}%</button>
          <button aria-label="放大" title="放大" :disabled="percent >= 400" @click="setZoom(percent / 100 + 0.1)"><Plus :size="14"/></button>
          <i></i>
          <button aria-label="适合宽度" :aria-pressed="zoom === 'width'" title="适合宽度" @click="setZoom('width')"><GalleryHorizontal :size="15"/></button>
          <button aria-label="适合页面" :aria-pressed="zoom === 'page'" title="适合页面" @click="setZoom('page')"><Scan :size="15"/></button>
        </div>
        <button aria-label="查找" title="查找 · Ctrl + F" :aria-pressed="searchOpen" @click="searchOpen ? closeSearch() : find()">
          <Search :size="15"/><span class="pdf-caption">查找</span>
        </button>
      </div>
      <form v-if="searchOpen" class="pdf-find" @submit.prevent="seek()" @keydown.esc.prevent="closeSearch">
        <label><Search :size="14"/>
          <input ref="queryField" v-model="query" aria-label="查找文档" placeholder="输入文字，回车查找" spellcheck="false"
            @input="clearSearch" @keydown.shift.enter.prevent="seek(-1)" />
        </label>
        <span role="status">{{ searchStatus }}</span>
        <button v-if="searching" type="button" @click="clearSearch">停止查找</button>
        <template v-else>
          <button type="button" aria-label="上一处" title="上一处 · Shift + Enter" :disabled="!query.trim()" @click="seek(-1)"><ArrowUp :size="14"/></button>
          <button type="submit" aria-label="下一处" title="下一处 · Enter" :disabled="!query.trim()"><ArrowDown :size="14"/></button>
        </template>
        <button type="button" aria-label="关闭查找" title="关闭" @click="closeSearch"><X :size="14"/></button>
      </form>
      <div v-if="notice" class="pdf-notice" role="status"><CircleAlert :size="14"/>{{ notice }}
        <button aria-label="关闭提示" @click="notice = ''"><X :size="14"/></button>
      </div>
      <div class="pdf-body">
        <aside v-if="outlineOpen" aria-label="文档目录" @keydown.esc="outlineOpen = false">
          <div class="pdf-side-head">
            <strong>文档目录</strong>
            <button aria-label="关闭目录" @click="outlineOpen = false"><X :size="14"/></button>
          </div>
          <div v-if="outlineError || !bookmarks?.length" class="pdf-message" role="status">
            {{ outlineError || (bookmarks ? '此文档没有目录' : '正在读取目录…') }}
          </div>
          <template v-else>
            <label><Search :size="13"/><input v-model="titleFilter" placeholder="筛选目录" aria-label="筛选目录" spellcheck="false"></label>
            <div v-if="!titles.length" class="pdf-message">未找到章节</div>
            <div ref="titlePane" class="pdf-titles" @scroll="titleTop = $event.currentTarget.scrollTop">
              <div :style="{height: titles.length * 30 + 'px'}">
                <div v-for="({item, depth}, i) in titles.slice(titleStart, titleStart + 90)" :key="i + titleStart"
                  class="pdf-title" :class="{ chosen: selectedTitle?.item === item && selectedTitle.number === pageNumber }" :style="{
                    top: (titleStart + i) * 30 + 'px', paddingLeft: titleFilter ? '3px' : Math.min(7, depth) * 12 + 'px' }">
                  <button v-if="!titleFilter && item.items.length" :aria-label="(expanded.has(item) ? '收起 ' : '展开 ') + item.title"
                    :aria-expanded="expanded.has(item)" @click="toggleItem(item)">
                    <component :is="expanded.has(item) ? ChevronDown : ChevronRight" :size="13"/>
                  </button>
                  <span v-else-if="!titleFilter" class="pdf-blank"></span>
                  <button class="pdf-destination" :title="item.title"
                    :aria-current="selectedTitle?.item === item && selectedTitle.number === pageNumber ? 'location' : undefined"
                    @click="goTo(item.dest, item)">{{ item.title }}</button>
                </div>
              </div>
            </div>
          </template>
        </aside>
        <div ref="viewport" tabindex="0" class="pdf-desk" role="region" aria-label="PDF 页面"
          @keydown="pageKeys" @wheel="wheel" @scroll="scrolled">
          <div class="pdf-sheet" :style="sheetStyle">
            <PdfPage v-for="item in visible" :key="item.number" :style="item.style" :pdf="pdf"
              :number="item.number" :scale="item.scale" :hit="hit?.number === item.number ? hit : null"
              @size="rememberSize" @destination="goTo" @located="located" />
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.pdf-reader, aside {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  color: var(--muted);
  background: var(--canvas);
  font-size: 12px;
}
.pdf-reader { flex: 1; container-type: inline-size; }
.pdf-body, .pdf-tools, .pdf-center, .pdf-find, .pdf-notice, .pdf-message, .pdf-title, .pdf-side-head, .pdf-reader label {
  display: flex;
  align-items: center;
  gap: 5px;
}
.pdf-tools, .pdf-find, .pdf-notice { padding: 5px 10px; border-bottom: 1px solid var(--fine); }
.pdf-tools { justify-content: space-between; font-variant-numeric: tabular-nums; }
.pdf-center { gap: 2px; justify-content: center; flex-wrap: wrap; }
.pdf-center i { height: 15px; width: 1px; background: var(--fine); margin: 0 6px; }
.pdf-reader button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 27px;
  min-width: 27px;
  padding: 0 6px;
  gap: 6px;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  white-space: nowrap;
}
.pdf-reader button:disabled { opacity: .38; }
.pdf-reader button:enabled:is(:hover, :focus-visible), .pdf-title:hover { background: var(--hover); color: var(--title); }
.pdf-reader button[aria-pressed=true], .pdf-title.chosen { color: var(--accent-text); background: var(--selected); }
.pdf-reader button.pdf-zoom { color: var(--title); min-width: 50px; }
.pdf-reader input, .pdf-reader label {
  min-width: 0;
  height: 27px;
  border: 1px solid var(--input);
  padding: 0 8px;
  border-radius: 6px;
  background: var(--editor-background);
  color: var(--text);
  outline: none;
}
.pdf-reader .pdf-number { width: 51px; text-align: center; padding: 0 3px; }
.pdf-count { margin: 0 3px; white-space: nowrap; }
.pdf-find { justify-content: flex-end; gap: 3px; }
.pdf-find label { flex: 1; max-width: 300px; }
.pdf-find span { margin-inline: 6px; white-space: nowrap; }
.pdf-reader label input { flex: 1; background: transparent; padding: 0; height: 100%; border: none; box-shadow: none; }
.pdf-reader label:focus-within, .pdf-reader .pdf-number:focus { border-color: var(--primary); box-shadow: 0 0 0 2px var(--focus); }
.pdf-notice button { margin-left: auto; }
.pdf-body { position: relative; flex: 1; min-height: 0; align-items: stretch; gap: 0; overflow: hidden; }
.pdf-desk { flex: 1; min-width: 0; overflow: auto; overscroll-behavior: contain; overflow-anchor: none;
  background: color-mix(in srgb, var(--canvas) 95%, var(--text)); outline: none; scrollbar-gutter: stable; }
.pdf-sheet { position: relative; overflow: clip; }
aside { width: clamp(214px, 29%, 360px); border-right: 1px solid var(--fine); }
.pdf-side-head { justify-content: space-between; color: var(--title); padding: 8px 9px 5px 14px; }
aside label { margin: 1px 10px 8px; flex: none; }
.pdf-titles { flex: 1; min-height: 0; overflow: auto; padding: 0 5px; }
.pdf-titles > div { position: relative; }
.pdf-title { position: absolute; inset-inline: 0; height: 29px; border-radius: 6px; gap: 0; color: var(--text); }
.pdf-title button, .pdf-blank { width: 21px; min-width: 21px; padding: 0; }
.pdf-title .pdf-destination { flex: 1; text-align: left; display: block; overflow: hidden; text-overflow: ellipsis; padding: 0 6px 0 2px; }
.pdf-reader .pdf-title .pdf-destination:enabled:hover { background: transparent; color: inherit; }
.pdf-message { justify-content: center; flex-direction: column; flex: 1; gap: 10px; text-align: center; overflow-wrap: anywhere; padding: 14px; }
.pdf-message button { color: var(--accent-text); background: var(--hover); }
.spin { animation: pdf-spin 1s linear infinite; }
@keyframes pdf-spin { to { transform: rotate(1turn); } }
@container (max-width: 660px) {
  .pdf-caption { display: none; }
  aside { position: absolute; inset: 0 auto 0 0; z-index: 3; width: min(300px, 87%); box-shadow: 5px 0 18px #0001; }
  .pdf-tools { gap: 1px; padding-inline: 5px; }
  .pdf-center i { margin-inline: 3px; }
}
@container (max-width: 430px) {
  .pdf-center i { display: none; }
  .pdf-center { gap: 0; }
  .pdf-tools button { padding: 0 3px; min-width: 22px; }
  .pdf-center button.pdf-zoom { min-width: 38px; }
  .pdf-find { flex-wrap: wrap; gap: 0; }
  .pdf-find label { min-width: 104px; }
}
</style>
