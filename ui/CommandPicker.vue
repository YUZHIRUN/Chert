<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { Search, X } from '@lucide/vue'

const props = defineProps({
  entries: { type: Array, required: true },
  title: { type: String, required: true },
  searchLabel: { type: String, required: true },
  loadEntries: Function,
  searchScope: String,
  searchRevision: String,
})
const emit = defineEmits(['choose', 'return-focus'])
const dialog = ref(null)
const field = ref(null)
const query = ref('')
const current = ref('')
const opened = ref(false)
const remoteEntries = shallowRef([])
const searchStatus = ref('')
watch([opened, query, () => props.loadEntries, () => props.searchRevision], ([isOpen, value, load], _, cleanup) => {
  remoteEntries.value = []
  if (!isOpen || !load) return
  const term = value.trim()
  searchStatus.value = term ? '正在查找…' : ''
  if (!term) return
  let current = true
  let timer = setTimeout(refresh, 150)
  async function refresh() {
    try {
      const { entries, indexing } = await load(term)
      if (!current) return
      remoteEntries.value = entries
      searchStatus.value = indexing ? '工程正在索引…' : '没有匹配的工程符号'
      if (indexing) timer = setTimeout(refresh, 850)
    } catch (error) {
      if (current) searchStatus.value = error.message || String(error)
    }
  }
  cleanup(() => { current = false; clearTimeout(timer) })
}, { flush: 'sync' })
let opener

function normalize(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('control', 'ctrl')
    .replaceAll('command', 'ctrl')
    .replaceAll('cmd', 'ctrl')
    .replaceAll('⌘', 'ctrl')
    .replaceAll('⇧', 'shift')
    .replaceAll('⌥', 'alt')
    .replaceAll('arrowup', '↑')
    .replaceAll('arrowdown', '↓')
    .replace(/[\s+…]/g, '')
}
const results = computed(() => {
  if (props.loadEntries) return remoteEntries.value
  const term = normalize(query.value.trim())
  if (!term) return props.entries
  return props.entries
    .map((entry) => {
      const label = normalize(entry.label)
      const shortcut = normalize(entry.shortcut || '')
      const category = normalize(entry.category || '')
      const detail = normalize(entry.detail || '')
      const rank =
        label === term || shortcut === term
          ? 0
          : label.startsWith(term)
            ? 1
            : label.includes(term)
              ? 2
              : shortcut.includes(term)
                ? 3
                : (category + label).includes(term) || detail.includes(term)
                  ? 4
                  : -1
      return { entry, rank }
    })
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ entry }) => entry)
})
const enabled = computed(() => results.value.filter((entry) => !entry.disabled))
const optionId = (index) => 'chert-command-option-' + index
const activeIndex = computed(() => results.value.findIndex((entry) => entry.id === current.value))
watch([results, query], () => {
  if (!props.loadEntries || !enabled.value.some(entry => entry.id === current.value))
    current.value = enabled.value[0]?.id || ''
  if (dialog.value?.open) scrollToChoice()
})
async function scrollToChoice() {
  await nextTick()
  dialog.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
}
async function open() {
  if (!dialog.value.open) opener = document.activeElement
  opened.value = true
  query.value = ''
  current.value = enabled.value[0]?.id || ''
  if (!dialog.value.open) dialog.value.showModal()
  await nextTick()
  field.value.focus()
  field.value.select()
  scrollToChoice()
}
function close() {
  opened.value = false
  dialog.value.close()
  if (opener?.isConnected && opener !== document.body) opener.focus()
  else emit('return-focus')
}
function choose(entry) {
  if (!entry || entry.disabled) return
  close()
  emit('choose', entry)
}
function keydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && event.target === field.value) {
    event.preventDefault()
    choose(results.value[activeIndex.value])
    return
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !enabled.value.length) return
  event.preventDefault()
  const items = enabled.value
  const index = items.findIndex((entry) => entry.id === current.value)
  const offset = event.key === 'ArrowDown' ? 1 : -1
  current.value = items[(index + offset + items.length) % items.length].id
  scrollToChoice()
}
defineExpose({ open })
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="command-picker"
      :aria-label="title"
      @keydown="keydown"
      @cancel.prevent="close"
      @click="
        (event) => {
          if (event.target === dialog) close()
        }
      "
    >
      <div class="command-panel">
        <header>
          <h2>{{ title }}</h2>
          <button class="icon-button" type="button" :aria-label="'关闭' + title" @click="close">
            <X :size="16" />
          </button>
        </header>
        <label class="command-query">
          <Search :size="16" aria-hidden="true" />
          <input
            ref="field"
            v-model="query"
            role="combobox"
            autocomplete="off"
            spellcheck="false"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="chert-command-results"
            :aria-activedescendant="activeIndex >= 0 ? optionId(activeIndex) : undefined"
            :aria-label="searchLabel"
            :placeholder="loadEntries ? '函数、类型或变量名' : searchLabel === '搜索命令' ? '命令名称或快捷键' : searchLabel"
          />
          <small v-if="searchScope">{{ searchScope }}</small>
        </label>
        <div id="chert-command-results" class="command-results" role="listbox" :aria-label="title">
          <button
            v-for="(entry, index) in results"
            :key="entry.id"
            :id="optionId(index)"
            class="list-row"
            role="option"
            type="button"
            tabindex="-1"
            :aria-selected="current === entry.id"
            :disabled="entry.disabled"
            @pointermove="!entry.disabled && (current = entry.id)"
            @mousedown.prevent
            @click="choose(entry)"
          >
            <span class="command-name"
              >{{ entry.label }}<small v-if="entry.detail">{{ entry.detail }}</small></span
            >
            <span v-if="entry.category" class="command-category">{{ entry.category }}</span>
            <kbd v-if="entry.shortcut">{{ entry.shortcut }}</kbd>
          </button>
        </div>
        <p v-if="!results.length && (!loadEntries || searchStatus)" class="command-empty" role="status">{{ loadEntries ? searchStatus : '没有匹配项' }}</p>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.command-picker {
  position: fixed;
  inset: min(10vh, 72px) 0 auto;
  margin: 0 auto;
  width: min(560px, calc(100vw - 32px));
  max-width: none;
  max-height: calc(90vh - 16px);
  padding: 0;
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--popup-border);
  border-radius: 12px;
  box-shadow: var(--popup-shadow);
  overflow: hidden;
}
.command-picker::backdrop {
  background: rgb(6 18 31 / 18%);
}
.command-panel {
  display: flex;
  flex-direction: column;
  max-height: min(480px, 78vh);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 4px 16px;
}
h2 {
  margin: 0;
  font: inherit;
  font-weight: 650;
  color: var(--title);
}
.command-query {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  margin: 5px 12px 10px;
  padding: 0 10px;
  min-height: 35px;
  background: var(--canvas);
  border: 1px solid var(--input);
  border-radius: 7px;
  color: var(--muted);
}
.command-query:focus-within {
  border-color: var(--primary);
  box-shadow: 0 0 0 3px var(--focus);
}
.command-query input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  box-shadow: none;
  padding: 4px 0;
  background: transparent;
  color: var(--title);
}
.command-results:empty {
  display: none;
}
.command-results {
  overflow: auto;
  min-height: 0;
  padding: 4px 6px 6px;
  border-top: 1px solid var(--fine);
}
.command-results button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 34px;
  padding: 4px 10px;
  border-radius: 5px;
  text-align: left;
}
.command-results button[aria-selected='true'] {
  box-shadow: inset 2px 0 var(--primary);
}
.command-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.command-name small {
  display: block;
  font-size: 11px;
  color: var(--muted);
}
.command-category,
kbd {
  font-size: 11px;
  color: var(--muted);
}
.command-empty {
  padding: 10px 16px 20px;
  margin: 0;
  color: var(--muted);
}
</style>
