<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { ChevronDown, ClipboardPaste, Copy, Plus, Terminal as TerminalIcon, X } from '@lucide/vue'
import '@xterm/xterm/css/xterm.css'
import PaneDivider from './PaneDivider.vue'
import AgentIcon from './AgentIcon.vue'

const props = defineProps({ visible: Boolean, directory: String, allowTools: Function, dark: Boolean, assistantEnabled: Boolean })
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
  const background = getComputedStyle(document.documentElement).getPropertyValue('--editor-background').trim()
  return dark ? {
    background, foreground: '#d9e5ef', cursor: '#65cafa',
    selectionBackground: '#295171', black: '#19232e', red: '#ff8796',
    green: '#8bd5a2', yellow: '#f3c878', blue: '#82b9ff', magenta: '#ce9df3',
    cyan: '#6fd4e9', white: '#d9e5ef', brightBlack: '#8296a9',
    brightRed: '#ffb0b9', brightGreen: '#a3e8b5', brightYellow: '#fbdca1',
    brightBlue: '#a7cdff', brightMagenta: '#e1bcff', brightCyan: '#9ee6f4',
    brightWhite: '#f2f8fc',
  } : {
    background, foreground: '#1e293b', cursor: '#0062ad',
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
  tab?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  updateTerminalSize()
  hasSelection.value = Boolean(active.value?.terminal.hasSelection())
  if (focusTab) tab?.focus()
  else if (props.visible) active.value?.terminal.focus()
}

function scrollTabs(event) {
  const list = event.currentTarget
  if (event.ctrlKey || event.shiftKey || event.deltaX || list.scrollWidth <= list.clientWidth) return
  event.preventDefault()
  list.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1)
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
  const directory = props.directory
  try {
    if (!await props.allowTools(directory) || disposed || props.directory !== directory) {
      opening = false
      return
    }
  } catch (cause) {
    opening = false
    report(cause)
    return
  }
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
  if (event.type === 'revoked' && session) void closeSession(session, true)
  if (event.type === 'exit' && session) {
    session.connected = false
    session.exit = event.code == null ? '已断开' : '已退出 · ' + event.code
    if (event.error) error.value = event.error
    session.terminal.writeln('\r\n[' + session.exit + ']')
  }
}

async function closeSession(session, revoked = false) {
  if (!session || session.closing) return
  const connected = session.connected
  session.closing = true
  try {
    session.connected = false
    if (!revoked) await api.closeTerminal(session.id)
    if (!sessions.includes(session)) return
    const wasActive = selected.value === session.id
    const removedIndex = sessions.indexOf(session)
    sessions.splice(removedIndex, 1)
    session.terminal.dispose()
    if (wasActive) await select(sessions[Math.min(removedIndex, sessions.length - 1)]?.id ?? null)
  } catch (cause) {
    session.closing = false
    session.connected = connected && !session.exit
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
  if (!sessions.length) return
  const theme = colors(value)
  for (const session of sessions) session.terminal.options.theme = theme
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
        <h2><TerminalIcon :size="15" /><span>终端</span></h2>
        <div class="terminal-tabs" role="tablist" aria-label="终端会话" @keydown="tabsKey" @wheel="scrollTabs">
          <div v-for="session in sessions" :key="session.id" class="terminal-tab" role="presentation">
            <button
              :id="'terminal-tab-' + session.id"
              role="tab"
              type="button"
              :data-terminal-tab="session.id"
              :aria-selected="selected === session.id"
              :tabindex="selected === session.id ? 0 : -1"
              :aria-controls="'terminal-session-' + session.id"
              :aria-label="session.name + ' ' + session.id"
              :title="session.name + ' ' + session.id + ' · ' + session.directory + (session.exit ? ' · ' + session.exit : '')"
              :aria-description="session.exit || (session.connected ? undefined : '正在启动')"
              @click="select(session.id)"
            >
              <i v-if="session.exit" class="offline" aria-hidden="true"></i>
              <span class="session-label">
                <span class="session-name">{{ session.name }} {{ session.id }}</span>
                <span class="short-name">{{ session.name === 'PowerShell' ? 'PS' : session.name }} {{ session.id }}</span>
              </span>
            </button>
            <button type="button" class="terminal-close" :disabled="session.closing"
              :aria-label="selected === session.id ? '关闭当前终端' : '关闭 ' + session.name + ' ' + session.id"
              :title="'关闭 ' + session.name + ' ' + session.id" @click="closeSession(session)"><X :size="12"/></button>
          </div>
        </div>
        <div class="terminal-actions" aria-label="终端操作">
          <button v-if="assistantEnabled && hasSelection && active" type="button" aria-label="将终端选区添加到 Chert Agent"
            title="将终端选区添加到 Chert Agent" @mousedown.prevent
            @click="emit('reference', active.directory, '终端 · ' + active.name + ' ' + active.id, active.terminal.getSelection())"><AgentIcon /></button>
          <button type="button" aria-label="新建终端" title="在当前工程中新建终端" :disabled="!directory || sessions.length >= 12" @click="createSession"><Plus /></button>
          <button type="button" aria-label="复制终端选区" title="复制终端选区" :disabled="!hasSelection" @click="copy().catch(report)"><Copy /></button>
          <button type="button" aria-label="粘贴到终端" title="粘贴到终端" :disabled="!active?.connected" @click="paste().catch(report)"><ClipboardPaste /></button>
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
  background: var(--editor-background);
  container-type: inline-size;
}
.terminal-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 36px;
  min-width: 0;
  padding-inline: 12px 7px;
  background: color-mix(in srgb, var(--editor-background) 62%, var(--surface));
  border-bottom: 1px solid var(--fine);
  user-select: none;
}
.terminal-toolbar h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  flex: none;
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
}
.terminal-toolbar h2 svg { color: var(--muted); }
.terminal-toolbar h2::after {
  content: '';
  height: 14px;
  margin-left: 6px;
  border-right: 1px solid var(--fine);
}
.terminal-tabs {
  display: flex;
  align-self: stretch;
  gap: 5px;
  min-width: 0;
  flex: 1;
  overflow-x: auto;
  scrollbar-width: none;
}
.terminal-tab {
  display: flex;
  align-items: center;
  position: relative;
  flex: 0 1 auto;
  min-width: 56px;
  justify-content: center;
  color: var(--muted);
}
.terminal-tab:has(.offline) { min-width: 61px; }
.terminal-tab:has([aria-selected='true'])::after {
  content: '';
  position: absolute;
  bottom: 0;
  inset-inline: 6px;
  height: 1.5px;
  background: color-mix(in srgb, var(--primary) 70%, var(--muted));
  pointer-events: none;
}
.terminal-tab button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: inherit;
  font-size: 12px;
  white-space: nowrap;
  border-radius: 4px;
}
.terminal-tab [role=tab] { min-width: 0; height: 28px; padding-inline: 4px; }
.session-label {
  container: session / inline-size;
  width: 7.25em;
  min-width: 2.7em;
  text-align: center;
}
.session-label .short-name { display: none; }
@container session (max-width: 85px) {
  .session-label .session-name { display: none; }
  .session-label .short-name { display: inline; }
}
.terminal-tab [aria-selected=true] { color: var(--title); font-weight: 500; }
.terminal-tab .terminal-close {
  flex: none;
  width: 20px;
  height: 20px;
  color: color-mix(in srgb, var(--muted) 82%, transparent);
}
.terminal-tabs .offline {
  flex: none;
  width: 6px;
  height: 6px;
  border: 1px solid var(--muted);
  border-radius: 50%;
}
.terminal-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
}
.terminal-actions button {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  color: var(--muted);
}
.terminal-actions button:last-child { margin-inline-start: 3px; }
.terminal-actions svg { width: 16px; height: 16px; }
.terminal-actions button:enabled:hover, .terminal-tabs button:enabled:hover {
  background: var(--hover);
  color: var(--title);
}
@container (max-width: 440px) {
  .terminal-toolbar { gap: 5px; padding-inline: 6px 4px; }
  .terminal-toolbar h2 span { display: none; }
  .terminal-toolbar h2::after { margin-left: 1px; }
  .terminal-actions { gap: 0; }
  .terminal-actions button { width: 26px; }
}
@container (max-width: 380px) {
  .terminal-tab [role=tab] { padding-inline: 1px; gap: 2px; }
  .terminal-tabs .offline { width: 5px; height: 5px; }
}
@container (max-width: 310px) {
  .terminal-toolbar h2 { display: none; }
  .terminal-tabs { gap: 1px; }
  .terminal-actions button { width: 24px; }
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
