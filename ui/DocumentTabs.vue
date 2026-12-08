<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Check, ChevronDown, Columns2, Diff, Pin, X } from '@lucide/vue'
import FileGlyph from './FileGlyph.vue'

const props = defineProps({
  group: { type: Object, required: true },
  tabs: { type: Array, required: true },
  label: { type: String, required: true },
  tabLabel: { type: Function, required: true },
  pathLabel: { type: Function, required: true },
})
const emit = defineEmits(['select', 'keep', 'context', 'close', 'split'])
const documents = ref(null)
const track = ref(null)
const more = ref(null)
const menu = ref(null)
const overflowing = ref(false)
const menuOpen = ref(false)
const previewHint = '预览标签，双击保留，编辑后自动保留。'
let observer

function revealActive() {
  const strip = documents.value
  const tab = strip?.querySelector('.tab-current')
  if (!tab) return
  const bounds = tab.getBoundingClientRect(),
    area = strip.getBoundingClientRect()
  if (bounds.left < area.left) strip.scrollLeft += bounds.left - area.left - 4
  else if (bounds.right > area.right) strip.scrollLeft += bounds.right - area.right + 4
}

function measure() {
  const strip = documents.value
  if (!strip || !track.value) return
  // Count the space the list button gives back when it disappears.
  const available = strip.clientWidth + (more.value?.offsetWidth || 0)
  overflowing.value = track.value.offsetWidth > available + 1
  if (!overflowing.value && menuOpen.value) menu.value.hidePopover()
  nextTick(() => {
    revealActive()
    if (menuOpen.value) positionMenu()
  })
}

function pan(event) {
  if (event.ctrlKey || event.deltaX || !overflowing.value) return
  const strip = documents.value
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1
  const previous = strip.scrollLeft
  strip.scrollLeft += event.deltaY * unit
  if (previous !== strip.scrollLeft) event.preventDefault()
}

function positionMenu() {
  const anchor = more.value?.getBoundingClientRect()
  if (!anchor) return
  const popup = menu.value
  popup.style.left =
    Math.max(6, Math.min(anchor.right - popup.offsetWidth, innerWidth - popup.offsetWidth - 6)) +
    'px'
  popup.style.top = anchor.bottom + 4 + 'px'
}

async function toggleMenu() {
  const popup = menu.value
  if (popup.matches(':popover-open')) {
    popup.hidePopover()
    return
  }
  menuOpen.value = true
  await nextTick()
  if (!more.value || !popup.isConnected) {
    menuOpen.value = false
    return
  }
  popup.showPopover()
  positionMenu()
  popup.querySelector('[aria-checked="true"]')?.focus()
}
function pick(tab) {
  menu.value.hidePopover()
  emit('select', tab)
  nextTick(revealActive)
}
function menuKey(event) {
  const buttons = [...menu.value.querySelectorAll('button')]
  const index = buttons.indexOf(document.activeElement)
  let next
  switch (event.key) {
    case 'ArrowDown':
      next = (index + 1) % buttons.length
      break
    case 'ArrowUp':
      next = (index + buttons.length - 1) % buttons.length
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = buttons.length - 1
      break
    case 'Escape':
      menu.value.hidePopover()
      more.value?.focus()
      break
    default:
      return
  }
  event.preventDefault()
  event.stopPropagation()
  buttons[next]?.focus()
}

watch(() => props.group.activeId, revealActive, { flush: 'post' })
onMounted(() => {
  observer = new ResizeObserver(measure)
  observer.observe(documents.value)
  observer.observe(track.value)
  measure()
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="tabs" :aria-label="label">
    <div ref="documents" class="documents" @wheel="pan">
      <div ref="track" class="tab-track">
        <div
          v-for="tab in tabs"
          :key="tab.id"
          class="tab"
          :class="{
            'tab-current': group.activeId === tab.id,
            'tab-preview': group.preview === tab.id,
            'tab-pinned': group.pinned.includes(tab.id),
          }"
          :data-dirty="tab.dirty || undefined"
          @contextmenu.prevent="emit('context', $event, tab)"
          @keydown.shift.f10.prevent="emit('context', $event, tab)"
          @keydown.context-menu.prevent="emit('context', $event, tab)"
          @dblclick="emit('keep', tab)"
        >
          <button
            :title="tab.path || tab.name"
            :aria-description="tab.dirty ? '有未保存的修改' : group.preview === tab.id ? previewHint : undefined"
            :aria-current="group.activeId === tab.id ? 'page' : undefined"
            @click="emit('select', tab)"
          >
            <Pin
              v-if="group.pinned.includes(tab.id)"
              class="tab-pin"
              :size="12"
              aria-label="已固定"
            />
            <Diff v-else-if="tab.gitDiff" :size="13" aria-hidden="true" />
            <span
              class="document-name"
              :title="
                group.preview === tab.id ? (tab.path || tab.name) + '\n' + previewHint : undefined
              "
              >{{ tabLabel(tab) }}</span
            >
          </button>
          <button
            class="tab-close"
            :aria-label="'关闭 ' + tab.name"
            title="关闭文件"
            @click="emit('close', tab)"
          >
            <X :size="13" />
            <i v-if="tab.dirty" class="dirty tab-dirty" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </div>
    <button
      v-if="overflowing"
      ref="more"
      class="group-split tab-overflow"
      title="显示本栏标签"
      aria-label="显示本栏标签"
      aria-haspopup="menu"
      :aria-controls="'tab-list-' + group.id"
      :aria-expanded="menuOpen"
      @click="toggleMenu"
      @keydown.down.prevent="toggleMenu"
    >
      <ChevronDown :size="15" />
    </button>
    <slot name="actions" />
    <button
      class="group-split"
      title="向右拆分编辑器"
      aria-label="向右拆分编辑器"
      @click="emit('split')"
    >
      <Columns2 :size="15" />
    </button>
    <div
      ref="menu"
      popover="auto"
      class="tab-overflow-menu"
      :id="'tab-list-' + group.id"
      role="menu"
      aria-label="本栏标签"
      @toggle="menuOpen = $event.newState === 'open'"
      @keydown="menuKey"
    >
      <button
        v-for="tab in menuOpen ? tabs : []"
        :key="tab.id"
        role="menuitemradio"
        :aria-checked="tab.id === group.activeId"
        :aria-description="group.preview === tab.id ? previewHint : undefined"
        :title="tab.path || tab.name"
        @click="pick(tab)"
      >
        <Pin v-if="group.pinned.includes(tab.id)" class="tab-list-glyph tab-pin" :size="15" />
        <FileGlyph v-else :name="tab.name" class="tab-list-glyph" :size="15" />
        <span
          >{{ tab.name }}<small v-if="tab.path">{{ pathLabel(tab.path) }}</small></span
        >
        <i v-if="tab.dirty" class="dirty" aria-label="已修改"></i>
        <Check v-if="tab.id === group.activeId" :size="15" />
      </button>
    </div>
  </div>
</template>

<style>
.tab-preview > button:first-child {
  position: relative;
}
.tab-preview > button:first-child::after {
  content: '';
  position: absolute;
  inset-inline-start: 10px;
  bottom: 2px;
  width: min(18px, calc(100% - 15px));
  border-bottom: 1px dashed var(--accent-text);
  pointer-events: none;
}
.tab-pin {
  transform: translateY(2px);
}
.tab-list-glyph {
  align-self: start;
  margin-top: calc((1.45em - 15px) / 2);
}
.documents {
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: 0;
}
.documents::-webkit-scrollbar {
  display: none;
}
.tab-track {
  display: flex;
  align-items: center;
  flex: none;
  width: max-content;
  height: 100%;
  gap: 3px;
  padding-inline: 7px;
}
.tabs .tab-overflow {
  margin: 0;
}
.tab-overflow-menu {
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 5px;
  width: min(320px, 90vw);
  max-height: min(360px, 60vh);
  overflow-y: auto;
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--popup-border);
  box-shadow: var(--popup-shadow);
  border-radius: 9px;
}
.tab-overflow-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 9px;
  text-align: left;
  border-radius: 5px;
}
.tab-overflow-menu button:hover,
.tab-overflow-menu button:focus-visible {
  background: var(--hover);
}
.tab-overflow-menu button[aria-checked='true'] {
  color: var(--accent-text);
}
.tab-overflow-menu span {
  flex: 1;
  min-width: 0;
}
.tab-overflow-menu span,
.tab-overflow-menu small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tab-overflow-menu small {
  font-size: 11px;
  color: var(--muted);
}
</style>
