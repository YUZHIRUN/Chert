<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { referenceLabel } from './assistantAttachments.js'

const props = defineProps({ readonly:Boolean, placeholder:String })
const emit = defineEmits(['change', 'inspect', 'files', 'error'])
const host = ref(null)
const version = ref(0)
const empty = ref(true)
const snapshots = new Map()
let saved, lastText = '', cursor = 0

function referenceAt(node) {
  return (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('[data-reference]')
}
function remember() {
  const selection = window.getSelection()
  if (!selection.rangeCount || !host.value) return
  const range = selection.getRangeAt(0)
  if (!host.value.contains(range.commonAncestorContainer)) return
  saved = range.cloneRange()
  const start = referenceAt(range.startContainer)
  const end = referenceAt(range.endContainer)
  if (start) {
    if (range.collapsed) saved.setStartAfter(start)
    else saved.setStartBefore(start)
  }
  if (end) saved.setEndAfter(end)
}
function select(range) {
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  saved = range.cloneRange()
}
function focus() {
  const range = saved?.cloneRange()
  host.value.focus()
  if (range && host.value.contains(range.commonAncestorContainer)) select(range)
}

function read(parent) {
  const items = []
  let text = ''
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) text += node.data
    else if (node.dataset?.reference) {
      const item = snapshots.get(node.dataset.reference)
      if (item) items.push({ ...item, offset:text.length })
    } else if (node.nodeName === 'BR') {
      if (node.nextSibling) text += '\n'
    } else {
      if (node.nodeName === 'DIV' && node.previousSibling) text += '\n'
      node.childNodes.forEach(visit)
    }
  }
  parent.childNodes.forEach(visit)
  return { text, items }
}

function sync(event) {
  remember()
  const { text, items } = read(host.value)
  lastText = text
  empty.value = !text && !items.length
  if (saved && host.value.contains(saved.startContainer)) {
    const prefix = document.createRange()
    prefix.selectNodeContents(host.value)
    prefix.setEnd(saved.startContainer, saved.startOffset)
    cursor = read(prefix.cloneContents()).text.length
  } else cursor = text.length
  emit('change', text, items, event)
}

function chip(item) {
  // The DOM holds only a key. Undo can restore a removed chip without putting its source on the clipboard.
  const key = crypto.randomUUID()
  snapshots.set(key, { name:item.name, text:item.text, source:item.source })
  const element = document.createElement('span')
  element.className = 'agent-reference'
  element.dataset.reference = key
  element.contentEditable = 'false'
  element.title = item.name
  for (const [action, label] of [['预览',referenceLabel(item.name)],['移除','×']]) {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('aria-label', action + ' ' + item.name)
    if (action === '预览') {
      const text = document.createElement('span')
      text.className = 'reference-label'
      text.textContent = label
      button.append(text)
    } else button.textContent = label
    button.dataset.action = action
    element.append(button)
  }
  return element
}

function insert(items) {
  if (!items.length) return
  if (props.readonly) return emit('error','输入框暂不可用，请稍后再添加引用。')
  focus()
  const editor = host.value
  const range = saved?.cloneRange() || document.createRange()
  if (!saved || !editor.contains(range.commonAncestorContainer)) {
    range.selectNodeContents(editor)
    range.collapse(false)
  }
  select(range.cloneRange())
  const elements = items.map(chip)
  // Chromium can acknowledge insertHTML without inserting a node next to a noneditable chip.
  // Prefer its native undo transaction, then verify the actual nodes before moving the caret.
  const selection = window.getSelection()
  if (document.activeElement === editor && selection.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer))
    document.execCommand('insertHTML', false, elements.map(element => element.outerHTML).join(''))
  const inserted = elements.map(element => editor.querySelector('[data-reference="' + element.dataset.reference + '"]'))
  let last = inserted.at(-1)
  if (inserted.some(node => !node)) {
    for (const node of inserted) node?.remove()
    if (!editor.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(editor)
      range.collapse(false)
    }
    range.deleteContents()
    const fragment = document.createDocumentFragment()
    fragment.append(...elements)
    range.insertNode(fragment)
    last = elements.at(-1)
  }
  const after = document.createRange()
  after.setStartAfter(last)
  after.collapse(true)
  select(after)
  sync()
}
function click(event) {
  const button = event.target.closest('[data-action]')
  const element = button?.parentElement
  const item = snapshots.get(element?.dataset.reference)
  if (!item || props.readonly) return
  if (button.dataset.action === '预览') emit('inspect', item)
  else {
    focus()
    const range = document.createRange()
    range.selectNode(element)
    select(range)
    document.execCommand('delete')
    if (host.value.contains(element)) element.remove()
    sync()
  }
}
function removeMention(from, to) {
  const range = document.createRange()
  const walker = document.createTreeWalker(host.value, NodeFilter.SHOW_TEXT)
  let start = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('[data-reference]')) continue
    const prefix = document.createRange()
    prefix.selectNodeContents(host.value)
    prefix.setEnd(node,0)
    const offset = read(prefix.cloneContents()).text.length
    if (!start && offset <= from && from < offset + node.length) {
      range.setStart(node, from - offset)
      start = true
    }
    if (start && to <= offset + node.length) {
      range.setEnd(node, to - offset)
      range.deleteContents()
      select(range)
      sync()
      return
    }
  }
}

function reset(text = '', items = [], activate = false) {
  saved = null
  snapshots.clear()
  lastText = text
  empty.value = !text && !items.length
  const resetVersion = ++version.value
  nextTick(() => {
    if (resetVersion !== version.value || !host.value) return
    let position = 0
    for (const item of items) {
      host.value.append(text.slice(position, item.offset), chip(item))
      position = item.offset
    }
    host.value.append(text.slice(position))
    const end = document.createRange()
    end.selectNodeContents(host.value)
    end.collapse(false)
    saved = end
    if (activate) focus()
  })
}
function paste(event) {
  if (props.readonly) return
  if (event.clipboardData?.files.length) emit('files',event.clipboardData.files)
  else {
    const text = event.clipboardData?.getData('text/plain')
    if (text) document.execCommand('insertText', false, text)
  }
}
function newline(event) {
  if (!event.shiftKey || event.isComposing || props.readonly) return
  event.preventDefault()
  document.execCommand('insertLineBreak')
}

onMounted(() => document.addEventListener('selectionchange',remember))
onBeforeUnmount(() => document.removeEventListener('selectionchange',remember))
defineExpose({ focus, reset, insert, removeMention, get value(){ return lastText }, get selectionStart(){ return cursor } })
</script>

<template>
  <div :key="version" ref="host" class="agent-input" role="textbox" aria-label="给助手发送消息" aria-multiline="true"
    :aria-readonly="readonly" :contenteditable="!readonly" spellcheck="false" :data-empty="empty" :data-placeholder="placeholder"
    @input="sync" @compositionend="sync" @blur="remember" @keydown.enter="newline"
    @mousedown="$event.target.closest('[data-reference]') && $event.preventDefault()" @click="click" @paste.prevent="paste"/>
</template>

<style scoped>
.agent-input { display:block; width:100%; min-width:0; padding:2px 3px; font-size:var(--chat-size); line-height:1.7; min-height:54px; max-height:min(162px, 18vh); overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; color:var(--title); outline:0; cursor:text; }
.agent-input[data-empty=true]::before { content:attr(data-placeholder); color:var(--muted); float:left; height:0; pointer-events:none; }
.agent-input :deep([data-reference]) { user-select:all; padding:0 1px 0 5px; gap:2px; }
.agent-input :deep(button) { min-width:0; padding:0; color:inherit; font:inherit; }
.agent-input :deep(.reference-label) { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.agent-input :deep([data-reference] button:first-child:hover) { background:none; color:var(--accent-text); }
.agent-input :deep(button:last-child) {
  align-self:center; flex:none; position:relative; width:15px; height:15px; font-size:0;
  color:var(--muted); border-radius:4px;
}
.agent-input :deep(button:last-child::before), .agent-input :deep(button:last-child::after) {
  content:''; position:absolute; top:7px; left:3px; width:9px; height:1px; background:currentColor; transform:rotate(45deg);
}
.agent-input :deep(button:last-child::after) { transform:rotate(-45deg); }
.agent-input :deep(button:last-child:hover) { background:var(--selected); color:var(--title); }
</style>
