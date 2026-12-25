<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { ChevronDown, ClipboardPaste, Copy, Plus, Terminal as TerminalIcon, Trash2 } from '@lucide/vue'
import '@xterm/xterm/css/xterm.css'
import PaneDivider from './PaneDivider.vue'
import AgentIcon from './AgentIcon.vue'

const props = defineProps({ visible: Boolean, directory: String, dark: Boolean, assistantEnabled: Boolean })
const emit = defineEmits(['hide', 'open-project', 'reference'])
const api = window.chert
const dock = ref(null)
const sessions = shallowReactive([])
const selected = ref(null)
const error = ref('')
const hasSelection = ref(false)
const height = ref(Number(localStorage.getItem('chert.terminalHeight')) || 270)
const availableHeight = ref(470)
const minimum = 128
const maximum = computed(() => Math.max(minimum, Math.floor(availableHeight.value - 142)))
const panelHeight = computed(() => Math.max(minimum, Math.min(maximum.value, height.value)))
const active = computed(() => sessions.find(({ id }) => id === selected.value))
let nextId = 0
let opening = false
let disposed = false
let sizeObserver, stopEvents

function colors(dark) {
  return dark ? {
    background: '#101821', foreground: '#d9e5ef', cursor: '#65cafa',
    selectionBackground: '#295171', black: '#19232e', red: '#ff8796',
    green: '#8bd5a2', yellow: '#f3c878', blue: '#82b9ff', magenta: '#ce9df3',
    cyan: '#6fd4e9', white: '#d9e5ef', brightBlack: '#8296a9',
    brightRed: '#ffb0b9', brightGreen: '#a3e8b5', brightYellow: '#fbdca1',
    brightBlue: '#a7cdff', brightMagenta: '#e1bcff', brightCyan: '#9ee6f4',
    brightWhite: '#f2f8fc',
  } : {
    background: '#fbfcfe', foreground: '#1e293b', cursor: '#0062ad',
    selectionBackground: '#d6e9fa', black: '#202d3c', red: '#af2548',
    green: '#13673e', yellow: '#80560b', blue: '#195da2', magenta: '#813f9a',
    cyan: '#126a7a', white: '#546277', brightBlack: '#5b6879',
    brightRed: '#b02342', brightGreen: '#187243', brightYellow: '#81560c',
    brightBlue: '#135cb4', brightMagenta: '#8c38a7', brightCyan: '#17697d',
    brightWhite: '#333f51',
  }
}

function resize(value) {
  height.value = Math.round(Math.max(minimum, Math.min(maximum.value, value)))
  localStorage.setItem('chert.terminalHeight', String(height.value))
}

function report(cause) {
  error.value = String(cause?.message || cause).replace(/^Error invoking remote method '[^']+': Error: /, '')
}

function updateTerminalSize() {
  const session = active.value
  if (props.visible && session?.host?.clientWidth) session.fit.fit()
}

async function select(id, focusTab = false) {
  selected.value = id
  await nextTick()
  const tab = dock.value?.querySelector('[data-terminal-tab="' + id + '"]')
  tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  updateTerminalSize()
  hasSelection.value = Boolean(active.value?.terminal.hasSelection())
  if (focusTab) tab?.focus()
  else if (props.visible) active.value?.terminal.focus()
}

function tabsKey(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = sessions.indexOf(active.value)
  const offset = event.key === 'ArrowLeft' ? -1 : 1
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? sessions.length - 1
    : (index + offset + sessions.length) % sessions.length
  if (sessions[target]) void select(sessions[target].id, true)
}

async function copy(session = active.value) {
  const text = session?.terminal.getSelection()
  if (text) await api.writeClipboardText(text)
}

async function paste(session = active.value) {
  if (!session?.connected) return
  const text = await api.readClipboardText()
  if (text && session.connected) session.terminal.paste(text)
}

function handleTerminalKey(event, session) {
  if (event.type !== 'keydown' || event.isComposing) return true
  const mod = event.ctrlKey || event.metaKey
  if (!mod || event.altKey) return true
  const key = event.key.toLowerCase()
  const copyKey = key === 'c' && (event.shiftKey || event.metaKey || session.terminal.hasSelection())
  const pasteKey = key === 'v'
  if (!copyKey && !pasteKey) return true
  event.preventDefault()
  void (copyKey ? copy(session) : paste(session)).catch(report)
  return false
}

function sendResize(session) {
  if (session.connected && !disposed)
    void api.resizeTerminal(session.id, Math.min(500, session.terminal.cols), Math.min(300, session.terminal.rows)).catch(report)
}

async function createSession() {
  if (!props.directory || opening || sessions.length >= 12 || disposed) return
  error.value = ''
  opening = true
  const terminal = new Terminal({
    fontFamily: '"JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace',
    fontSize: 13,
    lineHeight: 1.18,
    cursorStyle: 'bar',
    cursorBlink: false,
    scrollback: 6000,
    theme: colors(props.dark),
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  const session = shallowReactive({
    id: ++nextId, directory: props.directory, name: '终端', terminal, fit, host: null,
    connected: false, exit: null,
  })
  sessions.push(session)
  selected.value = session.id
  try {
    await nextTick()
    if (disposed || !session.host) return
    terminal.open(session.host)
    terminal.textarea?.setAttribute('aria-label', '终端输入')
    terminal.attachCustomKeyEventHandler((event) => handleTerminalKey(event, session))
    terminal.onData((text) => {
      if (session.connected) void api.writeTerminal(session.id, text).catch(report)
    })
    terminal.onResize(() => sendResize(session))
    terminal.onSelectionChange(() => {
      if (selected.value === session.id) hasSelection.value = terminal.hasSelection()
    })
    await select(session.id)
    if (disposed) return
    const { name } = await api.openTerminal(
      session.id, session.directory, Math.min(500, terminal.cols), Math.min(300, terminal.rows),
    )
    session.name = name
    if (session.exit == null) session.connected = true
    if (disposed || !sessions.includes(session)) {
      await api.closeTerminal(session.id)
      return
    }
    sendResize(session)
    await document.fonts.load('13px "JetBrains Mono"')
    updateTerminalSize()
  } catch (cause) {
    if (!disposed) {
      session.connected = false
      session.exit = '启动失败'
      report(cause)
    }
  } finally {
    opening = false
  }
}

function receive(event) {
  const session = sessions.find(({ id }) => id === event.id)
  if (event.type === 'output') {
    const acknowledge = () => api.acknowledgeTerminal(event.id, event.sequence).catch(report)
    if (session) session.terminal.write(event.text, acknowledge)
    else void acknowledge()
  }
  if (event.type === 'exit' && session) {
    session.connected = false
    session.exit = event.code == null ? '已断开' : '已退出 · ' + event.code
    if (event.error) error.value = event.error
    session.terminal.writeln('\r\n[' + session.exit + ']')
  }
}

async function closeActive() {
  const session = active.value
  if (!session) return
  try {
    const index = sessions.indexOf(session)
    session.connected = false
    await api.closeTerminal(session.id)
    if (!sessions.includes(session)) return
    const wasActive = selected.value === session.id
    const removedIndex = sessions.indexOf(session)
    sessions.splice(removedIndex, 1)
    session.terminal.dispose()
    if (wasActive) await select(sessions[Math.min(index, sessions.length - 1)]?.id ?? null)
  } catch (cause) {
    report(cause)
  }
}

async function reveal() {
  if (!props.visible) return
  await nextTick()
  if (!sessions.length) await createSession()
  else await select(selected.value)
}

onMounted(() => {
  stopEvents = api.onTerminalEvent(receive)
  sizeObserver = new ResizeObserver(() => {
    availableHeight.value = dock.value.parentElement.clientHeight
    updateTerminalSize()
  })
  sizeObserver.observe(dock.value.parentElement)
  sizeObserver.observe(dock.value)
  void reveal()
})
watch(() => props.visible, reveal)
watch(() => props.dark, (value) => {
  for (const session of sessions) session.terminal.options.theme = colors(value)
})
onBeforeUnmount(() => {
  disposed = true
  stopEvents?.()
  sizeObserver?.disconnect()
  for (const session of sessions) {
    void api.closeTerminal(session.id).catch(console.error)
    session.terminal.dispose()
  }
})
</script>

<template>
  <section
    v-show="visible"
    ref="dock"
    class="terminal-dock"
    aria-label="集成终端"
    :style="{ height: panelHeight + 'px' }"
  >
    <PaneDivider
      horizontal reverse
      label="调整终端面板高度"
      controls="chert-terminals"
      hint="拖动调整终端高度，双击还原"
      :value="panelHeight"
      :minimum="minimum"
      :maximum="maximum"
      @resize="resize"
      @reset="resize(270)"
    />
    <div id="chert-terminals" class="terminal-panel">
      <header class="terminal-toolbar">
        <h2><TerminalIcon :size="16" />终端</h2>
        <div class="terminal-tabs" role="tablist" aria-label="终端会话" @keydown="tabsKey">
          <button
            v-for="session in sessions"
            :id="'terminal-tab-' + session.id"
            :key="session.id"
            role="tab"
            type="button"
            :data-terminal-tab="session.id"
            :aria-selected="selected === session.id"
            :tabindex="selected === session.id ? 0 : -1"
            :aria-controls="'terminal-session-' + session.id"
            :title="session.directory + (session.exit ? ' · ' + session.exit : '')"
            @click="select(session.id)"
          >
            <i :class="{ offline: !session.connected }"></i>
            <span>{{ session.name }} {{ session.id }}</span>
          </button>
        </div>
        <div class="terminal-actions" aria-label="终端操作">
          <button v-if="assistantEnabled && hasSelection && active" type="button" aria-label="将终端选区添加到 Chert Agent"
            title="将终端选区添加到 Chert Agent" @mousedown.prevent
            @click="emit('reference', active.directory, '终端 · ' + active.name + ' ' + active.id, active.terminal.getSelection())"><AgentIcon /></button>
          <button type="button" aria-label="新建终端" title="在当前工程中新建终端" :disabled="!directory || sessions.length >= 12" @click="createSession"><Plus /></button>
          <button type="button" aria-label="复制终端选区" title="复制终端选区" :disabled="!hasSelection" @click="copy().catch(report)"><Copy /></button>
          <button type="button" aria-label="粘贴到终端" title="粘贴到终端" :disabled="!active?.connected" @click="paste().catch(report)"><ClipboardPaste /></button>
          <button type="button" aria-label="关闭当前终端" title="关闭当前终端" :disabled="!active" @click="closeActive"><Trash2 /></button>
          <button type="button" aria-label="隐藏终端面板" title="隐藏终端面板" @click="emit('hide')"><ChevronDown /></button>
        </div>
      </header>
      <p v-if="error" class="terminal-error" role="alert">{{ error }}</p>
      <div v-if="!sessions.length" class="terminal-empty">
        <button v-if="directory" type="button" class="outline" @click="createSession"><Plus :size="14" />启动终端</button>
        <button v-else type="button" class="outline" @click="emit('open-project')">打开工程…</button>
      </div>
      <section
        v-for="session in sessions"
        v-show="session.id === selected"
        :id="'terminal-session-' + session.id"
        :key="session.id"
        role="tabpanel"
        :aria-labelledby="'terminal-tab-' + session.id"
        class="terminal-surface"
      >
        <div class="terminal-host" :ref="(element) => { if (element) session.host = element }"></div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.terminal-dock {
  flex: none;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
}
.terminal-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #fbfcfe;
}
:root[data-theme='dark'] .terminal-panel {
  background: #101821;
}
.terminal-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 42px;
  min-width: 0;
  padding-inline: 13px 9px;
  background: var(--panel);
  border-bottom: 1px solid var(--fine);
}
.terminal-toolbar h2 {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  flex: none;
  color: var(--title);
  font-size: 13px;
  font-weight: 650;
}
.terminal-toolbar h2 svg {
  color: var(--accent-text);
}
.terminal-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 3px 0 10px;
  min-width: 0;
  flex: 1;
  overflow-x: auto;
  scrollbar-width: none;
  border-left: 1px solid var(--fine);
}
.terminal-tabs button {
  flex: none;
  height: 33px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding-inline: 9px;
  border-bottom: 2px solid transparent;
  border-radius: 6px;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}
.terminal-tabs button[aria-selected='true'] {
  border-bottom-color: var(--primary);
  color: var(--accent-text);
  font-weight: 600;
}
.terminal-tabs i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--primary);
}
.terminal-tabs i.offline {
  background: var(--muted);
}
.terminal-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 3px;
}
.terminal-actions button {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  color: var(--muted);
}
.terminal-actions button:last-child {
  margin-inline-start: 4px;
}
.terminal-actions svg {
  width: 20px;
  height: 20px;
}
.terminal-actions button:enabled:hover, .terminal-tabs button:hover {
  background: var(--hover);
  color: var(--accent-text);
}
.terminal-empty {
  flex: 1;
  display: grid;
  place-items: center;
}
.terminal-empty button {
  display: flex;
  align-items: center;
}
.terminal-error {
  margin: 0;
  padding: 9px 13px;
  color: var(--muted);
  background: var(--selected);
  max-height: 75px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.terminal-surface {
  padding: 8px 7px 5px 12px;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.terminal-host {
  height: 100%;
  min-width: 0;
}
.terminal-host :deep(.xterm-viewport) {
  scrollbar-color: var(--line) transparent;
  scrollbar-width: thin;
}
</style>
