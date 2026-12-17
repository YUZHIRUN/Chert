<script setup>
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { FileX2 } from '@lucide/vue'
import { highlightTree } from '@lezer/highlight'
import { syntaxVersion } from './languagePackages.js'
import { isCpp, loadSyntaxLanguage, previewInk, previewStyle } from './editorSyntax.js'

const props = defineProps({
  document: { type: Object, required: true },
  first: { type: Number, default: 1 },
  count: { type: Number, required: true },
  before: Number,
  changed: Number,
  language: String,
  path: String,
  cppHighlighting: Boolean,
})
const emit = defineEmits(['scroll', 'error'])
const host = ref(null)
const colors = shallowRef(null)
const batch = ref(0)
const visibleRows = ref(24)
const batchRows = 64
let observer
let editor
let nextRevision = 0
let cppDocument
let acceptedRevision
let lezerDocument
let failedDocument

const block = computed(() => props.changed !== undefined)
const displayed = computed(() => block.value ? Array.from({ length: props.count }, (_, index) => {
  const row = props.document.line(props.first + index)
  return { line: row, changed: index >= props.before && index < props.before + props.changed }
}) : [])
const colorWindow = computed(() => {
  const start = batch.value * batchRows
  return [
    props.first + Math.max(0, start - batchRows),
    props.first + Math.min(props.count, start + visibleRows.value + 2 * batchRows) - 1,
  ]
})

function measure() {
  const node = host.value
  if (!node) return
  const lineHeight = parseFloat(getComputedStyle(node).lineHeight) || 20
  batch.value = Math.floor(node.scrollTop / (lineHeight * batchRows))
  visibleRows.value = Math.ceil(node.clientHeight / lineHeight)
}

function scrolled(event) {
  measure()
  emit('scroll', event.currentTarget)
}

onMounted(() => {
  observer = new ResizeObserver(measure)
  observer.observe(host.value)
  measure()
})
onBeforeUnmount(() => observer?.disconnect())

watch([() => props.first, () => props.count], () => {
  if (host.value) {
    host.value.scrollTo(0, 0)
    measure()
  }
}, { flush: 'post' })

async function cppRows(document, language, from, to) {
  const { cppTokenSpans, nextCppSyntaxEditor } = await import('./cppTreeSitter.js')
  editor ??= nextCppSyntaxEditor()
  if (cppDocument?.doc !== document || cppDocument.language !== language)
    cppDocument = { doc: document, language, revision: ++nextRevision }
  const revision = cppDocument.revision
  const request = { editor, revision, language, from, to }
  let result = await window.chert.syntaxTokens(revision === acceptedRevision ? request :
    { ...request, source: document.toString() })
  if (result.needsSource)
    result = await window.chert.syntaxTokens({ ...request, source: document.toString() })
  if (!result.viewport) throw Error('没有返回冲突预览的语法标记。')
  if (cppDocument.revision === revision) acceptedRevision = revision
  const packet = { roles: result.roles, ...result.viewport }
  return Array.from({ length: to - from + 1 }, (_, index) => cppTokenSpans(packet, from + index))
}

async function lezerRows(document, language, path, from, to) {
  const version = syntaxVersion(language)
  if (lezerDocument?.version !== version || lezerDocument?.doc !== document || lezerDocument.language !== language || lezerDocument.path !== path) {
    const support = await loadSyntaxLanguage({ language, path })
    lezerDocument = { version, doc: document, language, path, tree: support?.language.parser.parse(document.toString()) }
  }
  const { tree } = lezerDocument
  if (!tree) return []
  const rows = Array.from({ length: to - from + 1 }, () => [])
  highlightTree(tree, previewInk, (start, end, classes) => {
    for (let number = Math.max(from, document.lineAt(start).number); number <= to; number++) {
      const row = document.line(number)
      if (row.from >= end) break
      const left = Math.max(0, start - row.from)
      const right = Math.min(row.length, end - row.from)
      if (right > left) rows[number - from].push({ from: left, to: right, style: previewStyle(classes) })
    }
  }, document.line(from).from, document.line(to).to)
  return rows
}

watch([() => props.document, () => props.language, () => props.path, () => props.cppHighlighting,
  () => colorWindow.value[0], () => colorWindow.value[1], () => syntaxVersion(props.language)],
async ([document, language, path, cppHighlighting, from, to], _, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  if (!language || to < from || (isCpp(language) && !cppHighlighting)) {
    colors.value = null
    return
  }
  try {
    const rows = await (isCpp(language) ? cppRows(document, language, from, to) :
      lezerRows(document, language, path, from, to))
    if (!stale) colors.value = { document, from, rows }
  } catch (error) {
    if (!stale && failedDocument !== document) {
      failedDocument = document
      emit('error', '冲突对照语法着色失败。' + error.message)
    }
  }
}, { immediate: true })

const visibleColors = computed(() => colors.value?.document === props.document ? colors.value : null)
const plain = (text) => ({ text })
const SyntaxText = ({ pieces }) => pieces.map(({ text, classes, style }) => classes || style ?
  h('span', { class: classes, style }, text) : text)
SyntaxText.props = ['pieces']
function pieces(row) {
  const snapshot = visibleColors.value
  const spans = snapshot?.rows[row.number - snapshot.from] ?? []
  let end = 0
  const output = []
  for (const span of spans) {
    if (span.from > end) output.push(plain(row.text.slice(end, span.from)))
    output.push({ text: row.text.slice(span.from, span.to), classes: span.classes, style: span.style })
    end = span.to
  }
  if (end < row.length || !output.length) output.push(plain(row.text.slice(end)))
  return output
}

const fullPieces = computed(() => {
  if (block.value) return []
  const document = props.document
  const first = document.line(props.first)
  const last = document.line(props.first + Math.max(props.count - 1, 0))
  const snapshot = visibleColors.value
  if (!snapshot?.rows.length) return [plain(document.sliceString(first.from, last.to))]
  const start = Math.max(first.number, snapshot.from)
  const end = Math.min(last.number, snapshot.from + snapshot.rows.length - 1)
  if (end < start) return [plain(document.sliceString(first.from, last.to))]
  const firstHighlighted = document.line(start)
  const lastHighlighted = document.line(end)
  const output = [plain(document.sliceString(first.from, firstHighlighted.from))]
  for (let number = firstHighlighted.number; number <= lastHighlighted.number; number++) {
    if (number > firstHighlighted.number) output.push(plain('\n'))
    output.push(...pieces(document.line(number)))
  }
  output.push(plain(document.sliceString(lastHighlighted.to, last.to)))
  return output
})
</script>

<template>
  <component :is="block ? 'div' : 'pre'" ref="host" @scroll.passive="scrolled">
    <template v-if="block">
      <template v-for="({ line, changed: rowChanged }, index) in displayed" :key="line.number">
        <p v-if="!changed && index === before" class="preview-empty"><FileX2 :size="15" />这一侧没有保留此处内容</p>
        <code :class="rowChanged ? 'preview-change' : 'preview-context'"><SyntaxText v-if="line.length" :pieces="pieces(line)" />{{ line.length ? '' : ' ' }}</code>
      </template>
      <p v-if="!changed && before === displayed.length" class="preview-empty"><FileX2 :size="15" />这一侧没有保留此处内容</p>
    </template>
    <SyntaxText v-else :pieces="fullPieces" />
  </component>
</template>
