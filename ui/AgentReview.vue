<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronLeft, ChevronRight, FileSymlink, Undo2, LockKeyhole, ArrowLeftRight } from '@lucide/vue'
import AgentIcon from './AgentIcon.vue'
import GitDiffView from './GitDiffView.vue'
import { errorText } from './noticeMessage.js'
import { languageOf } from '../desktop/languages.ts'
import { ink, isCpp, loadSyntaxLanguage } from './editorSyntax.js'
import { syntaxHighlighting } from '@codemirror/language'
import { syntaxVersion } from './languagePackages.js'

const props = defineProps({
  review: Object, refresh: Number, toolbar: String, source: Function, textOf: Function, confirm: Function, cppHighlighting: Boolean,
})
const emit = defineEmits(['open', 'select', 'context', 'reviewed'])
const file = shallowRef()
const showingCurrent = ref(false)
const error = ref('')
const busy = ref(false)
const syntax = shallowRef()
const language = computed(() => languageOf(props.review.path))
watch([language, () => props.review.path, () => syntaxVersion(language.value), () => props.cppHighlighting],
  async ([name, path], previous, onCleanup) => {
    let active = true
    onCleanup(() => { active = false })
    syntax.value = undefined
    const warn = cause => console.warn('审阅语法着色不可用', cause)
    try {
      if (isCpp(name)) {
        if (!props.cppHighlighting) return
        const { cppTreeSitter } = await import('./cppTreeSitter.js')
        if (active) syntax.value = () => cppTreeSitter(name, () => 0, () => {}, warn)
      } else {
        const support = await loadSyntaxLanguage({ language:name, path })
        if (active && support?.language) syntax.value = () => [support.language, syntaxHighlighting(ink)]
      }
    } catch (cause) { warn(cause) }
  }, { immediate:true })
const index = computed(() => props.review.files.findIndex(item => item.path === props.review.path))
const entry = computed(() => props.review.files[index.value])
const source = computed(() => file.value && props.source(file.value.absolute))
const draft = computed(() => source.value?.dirty || source.value?.conflict || source.value?.saving)
const decided = computed(() => file.value?.state === 'undone' ? '已撤销' : file.value?.state === 'kept' ? '已保留' : '')
const reason = computed(() => draft.value ? '文件有未保存的编辑' : file.value?.reason)
const current = computed(() => draft.value ? props.textOf(source.value) : file.value?.current)
const comparison = computed(() => {
  const { path, before, after } = file.value
  const side = text => ({ text: text?.replace(/^\uFEFF/, '').replaceAll('\r\n','\n') ?? '', exists: text !== null, path })
  const latest = showingCurrent.value && current.value !== undefined
  return { entry: { path }, revision: 'agent',
    labels: latest ? ['任务结束时', draft.value ? '当前编辑' : '当前文件'] : ['修改前', '修改后'],
    versions: latest ? { left: side(after), right: side(current.value) } : { left: side(before), right: side(after) } }
})
let generation = 0
let attached = true
onBeforeUnmount(() => { attached = false; generation++ })
function request(action, review) {
  const { root, agent, session, turn, path } = review
  return window.chert.assistant({ root, agent, session, turn, path, action })
}
async function load() {
  const ticket = ++generation
  try {
    const result = await request('reviewFile', props.review)
    if (ticket === generation) {
      file.value = result
      error.value = ''
      if (current.value === undefined) showingCurrent.value = false
    }
  } catch (cause) {
    if (ticket === generation) { file.value = null; error.value = errorText(cause) }
  }
}
watch(() => props.review, () => {
  showingCurrent.value = false
  file.value = null
  error.value = ''
  load()
}, { immediate: true })
watch(() => [props.refresh, draft.value], () => { if (!busy.value) load() })
async function decide(action) {
  const review = props.review
  if (busy.value || decided.value || !file.value) return
  busy.value = true
  try {
    if (action === 'undoFile') {
      if (reason.value || !await props.confirm({ title: '撤销此文件的修改？', detail: review.path + '\n恢复到本轮编辑前的内容。其他文件和 Git 暂存区保持不变。',
        confirmLabel: '撤销修改', cancelLabel: '取消' })) return
      if (draft.value || !attached || props.review !== review) return
    }
    generation++
    const result = await request(action, review)
    if (attached && props.review === review) {
      file.value = result
      showingCurrent.value = false
      error.value = ''
    }
    emit('reviewed', review.turn, result)
  } catch (cause) {
    await load()
    if (!reason.value) error.value = errorText(cause)
  } finally {
    busy.value = false
  }
}
function select(offset) {
  const target = props.review.files[index.value + offset]
  if (target && !busy.value) emit('select', { ...props.review, path: target.path })
}
</script>

<template>
  <section class="agent-review" aria-label="Chert Agent 变更审阅">
    <div class="review-bar">
      <div v-if="file?.observed" class="review-title"><LockKeyhole :size="14" />同期文件变化</div>
      <div v-else class="review-title"><AgentIcon :size="16" />变更审阅</div>
      <div class="review-nav" v-if="review.files.length > 1">
        <button title="上一个文件" aria-label="上一个文件" :disabled="busy || index < 1" @click="select(-1)"><ChevronLeft /></button>
        <span>{{ index + 1 }} / {{ review.files.length }}</span>
        <button title="下一个文件" aria-label="下一个文件" :disabled="busy || index + 1 === review.files.length" @click="select(1)"><ChevronRight /></button>
      </div>
      <div v-if="entry && !showingCurrent" class="totals"><span v-if="entry.added" class="plus">+{{ entry.added }}</span><span v-if="entry.removed" class="minus">−{{ entry.removed }}</span></div>
      <div v-if="file" class="actions">
        <button v-if="file.after !== null" aria-label="打开当前文件" title="打开当前文件" @click="emit('open',file.absolute)"><FileSymlink /></button>
        <span v-if="decided" class="result"><Check />{{ decided }}</span>
        <template v-else-if="!file.observed">
          <button v-if="file.state === 'ready'" :disabled="busy || !!reason" :title="reason || '仅撤销本轮对该文件的修改'" @click="decide('undoFile')"><Undo2 />撤销修改</button>
          <button class="accept" :disabled="busy" title="标记已审阅，文件内容不变" @click="decide('keepFile')"><Check />保留</button>
        </template>
      </div>
    </div>
    <div v-if="error || (!decided && reason)" class="guard" role="status">
      <LockKeyhole :size="14"/><span>{{ error || reason + '，仅可审阅' }}</span>
      <button v-if="current !== undefined" @click="showingCurrent = !showingCurrent"><ArrowLeftRight />{{ showingCurrent ? '查看本轮修改' : '对照当前' }}</button>
    </div>
    <GitDiffView v-if="file" :key="file.path + showingCurrent" :comparison="comparison" :toolbar="toolbar" :readonly-syntax="syntax"
      @context="(event, view) => emit('context',event,view)" />
  </section>
</template>

<style scoped>
.agent-review { min-width:0; min-height:0; display:flex; flex-direction:column; flex:1; background:var(--canvas); }
.review-bar,.review-title,.review-nav,.actions,.totals,button,.result,.guard { display:flex; align-items:center; gap:6px; }
.review-bar,.guard { flex-wrap:wrap; padding:7px 12px; border-bottom:1px solid var(--fine); font-size:12px; }
.review-title { font-size:13px; font-weight:600; color:var(--title); margin-right:4px; }
.review-nav { color:var(--muted); gap:2px; font-variant-numeric:tabular-nums; }
.actions { margin-left:auto; }
button { border-radius:6px; height:27px; padding:0 8px; color:var(--text); font:inherit; white-space:nowrap; }
button[aria-label] { width:26px; padding:0; justify-content:center; color:var(--muted); }
button:enabled:hover { background:var(--hover); }
button:disabled { opacity:.46; }
button svg,.result svg { width:15px; height:15px; }
.accept,.result { color:var(--accent-text); }
.accept { background:var(--surface); padding:0 11px; font-weight:600; }
.accept:enabled:hover { background:var(--hover); }
.totals { font:12px/1.4 Consolas,monospace; }
.plus { color:light-dark(#0c7743,#59d395); }
.minus { color:var(--diagnostic-error); }
.guard { padding-block:5px; min-height:33px; color:var(--muted); background:var(--panel); }
.guard button { margin-left:auto; color:var(--accent-text); }
</style>
