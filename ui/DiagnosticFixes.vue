<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowRight, ChevronDown, Lightbulb } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({ request: { type: Function, required: true }, placement: String })
const floating = computed(() => props.placement === 'row')
const trigger = ref(null)
const list = ref(null)
const actions = shallowRef([])
const loading = ref(false)
const applying = ref(false)
const message = ref('')
const expanded = ref(false)
let generation = 0

function positionPopover() {
  const popover = list.value
  if (!popover?.matches(':popover-open') || !trigger.value) return
  const anchor = trigger.value.getBoundingClientRect()
  const margin = 8, gap = 6
  const below = innerHeight - anchor.bottom - gap - margin
  const above = anchor.top - gap - margin
  const idealHeight = Math.min(popover.scrollHeight + 2, 280)
  const useAbove = below < idealHeight && above > below
  popover.style.maxHeight = Math.max(0, Math.min(280, useAbove ? above : below)) + 'px'
  popover.style.left = Math.max(margin, Math.min(anchor.right - popover.offsetWidth,
    innerWidth - popover.offsetWidth - margin)) + 'px'
  popover.style.top = (useAbove ? anchor.top - gap - popover.offsetHeight : anchor.bottom + gap) + 'px'
}

function options() {
  return [...(list.value?.querySelectorAll('.diagnostic-fix-option:enabled') ?? [])]
}

function reset() {
  ++generation
  expanded.value = false
  loading.value = false
}

function close(restoreFocus = false) {
  if (list.value?.matches(':popover-open')) list.value.hidePopover()
  else reset()
  if (restoreFocus) trigger.value?.focus()
}

async function open() {
  const turn = ++generation
  actions.value = []
  message.value = ''
  loading.value = true
  expanded.value = true
  if (floating.value) {
    list.value.showPopover()
    positionPopover()
    list.value.focus({ preventScroll: true })
  }
  try {
    const result = await props.request()
    if (turn === generation) actions.value = result
  } catch (error) {
    if (turn === generation) message.value = errorText(error)
  } finally {
    if (turn === generation) {
      loading.value = false
      await nextTick()
      positionPopover()
      if (document.activeElement === list.value) options()[0]?.focus()
    }
  }
}

function toggle() {
  if (!applying.value) return expanded.value ? close(true) : open()
}

async function apply(action) {
  if (applying.value) return
  applying.value = true
  const turn = generation
  try {
    await action.run()
    if (turn === generation) close(true)
  } catch (error) {
    if (turn === generation) message.value = errorText(error)
  } finally {
    applying.value = false
    await nextTick()
    positionPopover()
  }
}

function keydown(event) {
  if (event.key === 'Escape' && expanded.value) {
    event.preventDefault()
    event.stopPropagation()
    close(true)
    return
  }
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  if (!expanded.value) {
    if (event.key === 'ArrowDown' && !applying.value) {
      event.preventDefault()
      event.stopPropagation()
      open().then(() => { if (expanded.value && !floating.value) options()[0]?.focus() })
    }
    return
  }
  const buttons = options()
  if (!buttons.length) return
  event.preventDefault()
  event.stopPropagation()
  const current = buttons.indexOf(document.activeElement)
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
    current < 0 ? (event.key === 'ArrowUp' ? buttons.length - 1 : 0) :
      (current + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
  buttons[index]?.focus()
}

function popoverToggled(event) {
  if (floating.value && event.newState === 'closed') reset()
}

watch(expanded, (open, _, onCleanup) => {
  if (!open || !floating.value) return
  const onScroll = (event) => {
    if (!list.value?.contains(event.target)) close()
  }
  window.addEventListener('resize', positionPopover)
  document.addEventListener('scroll', onScroll, true)
  onCleanup(() => {
    window.removeEventListener('resize', positionPopover)
    document.removeEventListener('scroll', onScroll, true)
  })
})
</script>

<template>
  <div class="diagnostic-fixes" :class="{ 'diagnostic-fixes-row': floating }" @keydown="keydown">
    <button ref="trigger" type="button" class="diagnostic-fixes-trigger" :title="floating ? '快速修复' : undefined"
      aria-label="快速修复" :aria-expanded="expanded" :aria-haspopup="floating ? 'dialog' : undefined"
      :disabled="applying" @click="toggle">
      <Lightbulb :size="14" aria-hidden="true" />
      <span v-if="!floating">快速修复</span>
      <ChevronDown v-if="!floating" class="diagnostic-fix-chevron" :size="13" aria-hidden="true" />
    </button>
    <div v-if="floating || expanded" ref="list" class="diagnostic-fix-options"
      :class="{ 'diagnostic-fixes-popover': floating }" :popover="floating ? 'auto' : undefined"
      :role="floating ? 'dialog' : 'group'" aria-label="可用修复" tabindex="-1" @beforetoggle="popoverToggled">
      <div v-if="floating" class="diagnostic-fixes-heading"><Lightbulb :size="14" aria-hidden="true" />快速修复</div>
      <p v-if="loading" role="status">正在查找修复…</p>
      <p v-else-if="message" role="status">{{ message }}</p>
      <p v-else-if="!actions.length" role="status">这条诊断没有可用的快速修复。</p>
      <button v-for="(action, index) in actions" :key="index" type="button" class="diagnostic-fix-option"
        :disabled="applying" @click="apply(action)">
        <span>{{ action.title }}</span><ArrowRight :size="14" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.diagnostic-fixes { min-width: 0; }
.diagnostic-fixes-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 28px;
  padding: 0 7px;
  border-radius: 5px;
  color: var(--accent-text);
  font-weight: 550;
}
.diagnostic-fixes-trigger:hover, .diagnostic-fixes-trigger:focus-visible { background: var(--hover); }
.diagnostic-fix-chevron { margin-inline-start: 3px; color: var(--muted); }
.diagnostic-fixes-trigger[aria-expanded='true'] .diagnostic-fix-chevron { transform: rotate(180deg); }
.diagnostic-fixes-row .diagnostic-fixes-trigger { width: 29px; padding: 0; }
.diagnostic-fixes-row .diagnostic-fixes-trigger[aria-expanded='true'] { background: var(--selected); }
.diagnostic-fix-options {
  margin-top: 5px;
  min-width: 0;
  color: var(--text);
  text-align: left;
  overflow-wrap: anywhere;
}
.diagnostic-fixes-popover {
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 7px;
  width: min(280px, calc(100vw - 16px));
  box-sizing: border-box;
  overflow: auto;
  overscroll-behavior: contain;
  outline: none;
  border: 1px solid var(--popup-border);
  border-radius: 9px;
  background: var(--popup-bg);
  box-shadow: var(--popup-shadow);
}
.diagnostic-fixes-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
  padding: 3px 8px 8px;
  border-bottom: 1px solid var(--fine);
  color: var(--title);
  font-size: 12px;
  font-weight: 650;
}
.diagnostic-fixes-heading svg { color: var(--accent-text); }
.diagnostic-fix-options p { margin: 0; padding: 6px 8px; color: var(--muted); }
.diagnostic-fix-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 32px;
  padding: 6px 8px;
  text-align: left;
  border-radius: 5px;
  color: var(--text);
}
.diagnostic-fix-option + .diagnostic-fix-option { margin-top: 2px; }
.diagnostic-fix-option span { min-width: 0; }
.diagnostic-fix-option svg { flex: none; color: var(--muted); }
.diagnostic-fix-option:hover:enabled, .diagnostic-fix-option:focus-visible { background: var(--selected); color: var(--accent-text); }
</style>
