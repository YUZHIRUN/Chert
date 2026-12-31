<script setup>
import MicaSelect from './MicaSelect.vue'
import { computed, nextTick, ref, shallowRef, watch, onBeforeUnmount } from 'vue'
import {
  ArrowUp, Check, ChevronDown, FileCode, FileText, ListPlus,
  Folder, Gauge, Hand, LoaderCircle, Paperclip, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Unplug,
  SlidersHorizontal, Square, TextSelect, Ticket, X, Zap,
} from '@lucide/vue'
import { errorText } from './noticeMessage.js'
import { logos, names } from './assistantAgents.js'
import { readAttachments, checkAttachments, projectSelection } from './assistantAttachments.js'
import AssistantInput from './AssistantInput.vue'
import { within } from './workspacePaths.js'
const props = defineProps({
  agent: String, access: String, project: String, document: Object, editorState: Function, openDocument: Function, connecting: Boolean, connected: String, ready: Boolean, busy: Boolean,
  preparing:Boolean, confirming: Boolean, reviewingQueue:Boolean, conversation: Boolean, locked: Boolean, stopping: Boolean, visible: Boolean, context: Object, browsing: Boolean, connect: Function, folders: Map,
})
const emit = defineEmits(['picture','cancelDecision','send','stop','error','setup','project','disconnect','access'])
const projectChoices = computed(() => Array.from(props.folders, ([value, label]) => ({ value, label, title: value })))
const draft = defineModel()
const panel = ref(null), input = ref(null), search = ref(null)
const menu = ref('')
const mention = shallowRef(null)
const candidates = shallowRef([])
const selectedFile = ref(0)
const searching = ref(false)
let lookupTimer
function resetLookup() {
  clearTimeout(lookupTimer)
  mention.value = null
  searching.value = false
  candidates.value = []
  selectedFile.value = 0
}
const filter = ref('')
const profile = shallowRef(null)
const loading = ref('')
const notices = ref('')
const files = shallowRef([])
const snippets = shallowRef([])
const attachments = computed(() => [...snippets.value,...files.value])
const upload = ref(null)
const inspected = shallowRef(null)
const canSend = computed(() => !props.preparing && props.ready && !props.connecting && !props.stopping && !loading.value && !!(draft.value.trim() || attachments.value.length))
const policies = computed(() => ({
  ask: { name:props.agent === 'trae' ? '工作区编辑' : '请求批准', icon:Hand, description:props.agent === 'trae' ? '允许工程内编辑、命令和联网，工程外写入需确认' : '需要授权时由你确认' },
  auto: { name:'替我批准', icon:ShieldCheck, description:'由助手审批，必要时询问你' },
  full: { name:'完全访问', icon:ShieldAlert, description:props.agent === 'kimi' ? '自动批准敏感操作，仍遵守明确的拒绝规则' : '关闭沙箱和审批' },
}))
const policy = computed(() => policies.value[props.access] || policies.value.auto)
const modeLabels = { default:'Agent', agent:'Agent', plan:'Plan', ask:'Ask' }
const modes = computed(() => Array.isArray(profile.value?.modes)
  ? profile.value.modes.filter(value => Object.hasOwn(modeLabels, value)) : [])
const query = computed(() => filter.value.trim().toLowerCase())
const matchesAgent = id => names[id].toLowerCase().includes(query.value)
const browsingAgent = ref('')
const viewed = computed(() => browsingAgent.value || props.agent)
const otherAgents = computed(() => Object.keys(names).filter(id => id !== viewed.value && query.value && matchesAgent(id)))
const levels = { on:'开启', off:'关闭', none:'关闭', minimal:'极低', low:'低', medium:'中', high:'高', xhigh:'超高', max:'最大', ultra:'Ultra', persistent:'持续' }
const choices = computed(() => profile.value?.models || [])
const hasModels = computed(() => !!choices.value.length)
const available = computed(() => browsingAgent.value ? storedModels(browsingAgent.value)?.models || [] : choices.value)
const models = computed(() => matchesAgent(viewed.value) ? available.value :
  available.value.filter(model => (model.label + ' ' + model.id).toLowerCase().includes(query.value)))
const current = computed(() => choices.value.find(m => m.id === profile.value?.model))
const effort = computed(() => profile.value?.effort)
const canSwitchSpeed = computed(() => typeof current.value?.fast === 'boolean')
const fast = computed(() => canSwitchSpeed.value && (profile.value?.fast ?? current.value.fast) === true)
const showParameters = computed(() => (canSwitchSpeed.value || strengths.value.length > 0) && (!query.value || models.value.includes(current.value)))
const strengths = computed(() => current.value?.efforts ?? [])
const preview = ref('')
const shownLevel = computed(() => preview.value || effort.value)
const position = computed(() => Math.max(0, strengths.value.indexOf(shownLevel.value)))
const label = computed(() => current.value?.label || profile.value?.model || names[props.agent])
const hasQuota = computed(() => ['codex','antigravity','cursor','kimi','deepseek'].includes(props.agent))
const queryOnDemand = computed(() => ['cursor','kimi','deepseek'].includes(props.agent))
const quota = ref(null)
const querying = ref(false)
const quotaIssue = ref('')
let usageTimer, usageEpoch = 0
async function refreshUsage() {
  if (!hasQuota.value || !props.visible || !props.connected || querying.value || loading.value === 'resetCredit') return
  const epoch = usageEpoch
  querying.value = true
  clearTimeout(usageTimer)
  quotaIssue.value = ''
  try {
    const result = await api('usage')
    if (epoch === usageEpoch) quota.value = result
  } catch (error) {
    if (epoch === usageEpoch) {
      quota.value = null
      quotaIssue.value = errorText(error)
    }
  } finally {
    if (epoch === usageEpoch) querying.value = false
  }
}
function scheduleUsage() {
  if (!hasQuota.value || !props.visible || !props.connected) return
  clearTimeout(usageTimer)
  const cooldown = queryOnDemand.value ? (quota.value?.at || 0) + 60000 - Date.now() : 0
  usageTimer = setTimeout(refreshUsage, Math.max(350, cooldown))
}
async function openCursorUsage() {
  try { await window.chert.markdownLink('', 'https://cursor.com/dashboard?tab=usage') }
  catch (error) { quotaIssue.value = errorText(error) }
}
watch([() => props.connected, () => props.agent, () => props.project, () => props.visible,
  () => props.agent === 'deepseek' ? profile.value?.model : undefined], ([version,,,visible], _, dispose) => {
  querying.value = false
  quotaIssue.value = ''
  quota.value = null
  if (!visible || !version || !hasQuota.value) return
  refreshUsage()
  const timer = queryOnDemand.value ? undefined : setInterval(refreshUsage,60000)
  dispose(() => {
    usageEpoch++
    clearInterval(timer)
    clearTimeout(usageTimer)
  })
}, {immediate:true, flush:'post'})
const primaryLimit = computed(() => {
  const limits = quota.value?.limits || []
  if (props.agent === 'cursor') return limits.find(item => item.name === '套餐')
  if (limits.length < 2) return limits[0]
  const family = label.value.match(/gemini|claude|gpt/i)?.[0].toLowerCase()
  const relevant = props.agent === 'antigravity' && family
    ? limits.filter(item => item.name.toLowerCase().includes(family))
    : limits.filter(item => !item.name.includes(' · ') || /^codex\b/i.test(item.name))
  return relevant.reduce((smallest, item) => !smallest || item.left < smallest.left ? item : smallest, undefined)
})
const plan = computed(() => (quota.value?.plan || profile.value?.plan || '').replace(/^prolite$/i, 'Pro Lite'))
const context = computed(() => props.context)
const percent = computed(() => context.value?.size ? Math.min(100,Math.round(context.value.used * 100 / context.value.size)) : null)
const doc = computed(() => {
  const tab = props.document
  return tab?.path && within(tab.path, props.project) && !tab.image && (tab.state?.doc || typeof tab.text === 'string') ? tab : null
})
const compact = n => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
const remaining = t => {
  if (!t) return ''
  const minutes = Math.ceil((t - Date.now()) / 60000)
  if (minutes <= 0) return '等待重置'
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60)
  return (days ? days + '天 ' + hours + '小时' : hours ? hours + '小时' + (minutes % 60 ? ' ' + minutes % 60 + '分' : '') : minutes + '分') + '后重置'
}
const stamp = time => new Date(time).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'})
const api = (action, args) => window.chert.assistant({action, root:props.project, agent:props.agent, ...args})
let serial = 0
function inspect(item) {
  if (inspected.value === item) { close(); return }
  close()
  if (item.data) return emit('picture',item)
  inspected.value = item
  menu.value = 'preview'
}
function remove(index) {
  if (inspected.value === files.value[index]) close()
  files.value = files.value.filter((_, position) => position !== index)
}
function close() { browsingAgent.value = ''; inspected.value = null; resetLookup(); menu.value = ''; filter.value = ''; notices.value = ''; preview.value = '' }
function focus() { input.value?.focus() }
const modelKey = agent => 'chert.chat.models.' + JSON.stringify([props.project, agent])
const cacheKey = computed(() => modelKey(props.agent))
function remember(result) {
  if (!result?.models?.length) {
    if (result?.models && ['cursor','deepseek','kimi','trae'].includes(props.agent)) {
      profile.value = result
      localStorage.removeItem(cacheKey.value)
    } else if (!hasModels.value && result?.model) profile.value = result
    return
  }
  const { models, model, effort, modes, mode, fast } = result
  profile.value = { models, model, effort, modes, mode, fast, version:2 }
  try { localStorage.setItem(cacheKey.value, JSON.stringify(profile.value)) }
  catch { emit('error', '本机存储空间不足，模型选择仅在本次会话有效。') }
}
function selection() {
  return { ...(current.value ? { model: current.value.id, effort: effort.value || undefined } : {}),
    ...(modes.value.length ? { mode:profile.value.mode } : {}),
    ...(canSwitchSpeed.value ? { fast:fast.value } : {}) }
}
function clear() {
  close()
  const active = panel.value?.contains(document.activeElement)
  restore([], '', active)
}
function restore(items, content, activate = true) {
  files.value = items.filter(item => item.offset === undefined)
  snippets.value = items.filter(item => item.offset !== undefined)
  input.value?.reset(content, snippets.value, activate)
}
function changed(text, items, event) {
  draft.value = text
  snippets.value = items
  if (event) searchReference(event)
}
watch(cacheKey, () => {
  close()
  serial++
  loading.value = ''
  profile.value = storedModels(props.agent)
}, { immediate:true })
function storedModels(agent) {
  const key = modelKey(agent)
  try {
    const stored = JSON.parse(localStorage.getItem(key) || 'null')
    if (Array.isArray(stored?.models) && stored.models.every(model => typeof model?.id === 'string' &&
        typeof model.label === 'string' && Array.isArray(model.efforts))) return stored
  } catch { localStorage.removeItem(key) }
  return null
}
watch(() => props.connected, value => { if (!value) close() })
watch(() => props.visible, visible => { if (!visible) close() })
watch(() => props.busy, busy => {
  if (busy && !props.connecting && ['access','models'].includes(menu.value)) close()
})
function outside(event) {
  if (props.connecting && event.target.closest?.('[role="alertdialog"]')) return
  if (menu.value && loading.value !== 'resetCredit' && !panel.value?.contains(event.target)) close()
}
watch(() => props.visible, visible => {
  if (visible) window.addEventListener('pointerdown', outside)
  else window.removeEventListener('pointerdown', outside)
}, { immediate:true })
onBeforeUnmount(() => { clearTimeout(lookupTimer); serial++; window.removeEventListener('pointerdown', outside) })

async function update(action, args) {
  if (loading.value || !props.connected || (action === 'resetCredit' && (props.locked || querying.value))) return
  const id = ++serial
  loading.value = action
  notices.value = ''
  try {
    const response = await api(action,args)
    if (id !== serial) return
    if (action === 'resetCredit') {
      if (response.cancelled) return
      quota.value = null
      notices.value = response.notice
      const result = await api('usage')
      if (id === serial) quota.value = result
    } else {
      remember(response)
    }
  } catch (e) {
    if (id !== serial) return
    if (action === 'resetCredit') quota.value = null
    if (menu.value) notices.value = [notices.value, errorText(e)].filter(Boolean).join(' · ')
    else emit('error',errorText(e))
  } finally { if (id === serial) loading.value = '' }
}
async function catalog() { await update('catalog') }
async function openModels() {
  if (!props.visible || !props.ready) return
  menu.value = 'models'
  await nextTick()
  search.value?.focus()
  panel.value?.querySelector('.list [aria-pressed="true"]')?.scrollIntoView({block:'nearest'})
}
async function toggle(name) {
  if (menu.value === name) { close(); return }
  close()
  if (name === 'models') {
    await openModels()
    if (!choices.value.length || (props.agent === 'codex' && profile.value?.version !== 2)) {
      if (props.connected) await catalog()
      else await props.connect()
    }
    return
  }
  menu.value = name
  if (name === 'usage' && (!quota.value || Date.now() - quota.value.at > 60000)) {
    if (!props.connected) await props.connect()
    else if (menu.value === name) await refreshUsage()
  }
}
async function refresh(name) {
  if (!props.connected) {
    close()
    await props.connect(undefined, name === 'models')
    if (!props.connected || !props.visible) return
    if (name === 'models') return openModels()
    menu.value = name
    return
  }
  if (name === 'models') await catalog()
  else await refreshUsage()
}
async function chooseAgent(agent, load = false) {
  if (!props.ready || props.locked) return
  if (props.conversation && !load && agent !== props.agent) {
    browsingAgent.value = agent
    filter.value = ''
    return
  }
  browsingAgent.value = ''
  if (agent === props.agent && choices.value.length) return
  close()
  await props.connect(agent)
  await openModels()
}
async function chooseMode(mode) {
  if (props.locked || loading.value || !modes.value.includes(mode)) return
  if (props.connected) await update('selectMode', { mode })
  else remember({ ...profile.value, mode })
}
function chooseAccess(value) {
  close()
  focus()
  if (value !== props.access || value === 'full') emit('access', value)
}
async function setStrength(event) {
  const level = strengths.value[event.target.valueAsNumber]
  if (current.value && level) await pick(current.value.id, level)
  preview.value = ''
}
async function toggleFast() {
  if (props.locked || loading.value || !canSwitchSpeed.value) return
  if (props.connected) await update('select', {model:current.value.id, fast:!fast.value})
  else remember({ ...profile.value, fast:!fast.value })
}
async function pick(model, level) {
  if (loading.value) return
  if (browsingAgent.value) {
    const targetAgent = browsingAgent.value
    close()
    await props.connect(targetAgent)
    if (props.agent !== targetAgent) return
    await openModels()
  }
  if (model === current.value?.id && (!level || level === effort.value)) return
  if (props.connected) await update('select',{model,effort:level})
  else {
    const target = choices.value.find(entry => entry.id === model)
    if (!target) return
    remember({ ...profile.value, model, effort: level || target.standard || '',
      fast:model === current.value?.id ? profile.value.fast : target.fast })
    if (['cursor','deepseek','kimi','trae'].includes(props.agent) && !level) await props.connect()
  }
  if (!notices.value) filter.value = ''
}
function attach(selection) {
  const active = doc.value
  if (!active) return
  // Cursor-only changes belong to the focused pane and don't update the shared document state.
  const viewState = props.editorState(active)
  const state = viewState ?? active.state
  const range = viewState?.selection.main
  if (selection && (!range || range.empty)) { notices.value='请先在编辑器中选择文字。'; return }
  const size = selection ? range.to-range.from : (state?.doc.length ?? active.text.length)
  if (!size || size > 24000) { notices.value = size ? '内容过长，请选择较短的片段。' : '当前文件为空。'; return }
  addReferences([selection ? projectSelection(props.project,active.path,state.doc,range.from,range.to) :
    { name:relativeName(active.path), text:state?.doc.toString() ?? active.text, source:{path:active.path} }])
}
function addReferences(items) {
  const combined = [...attachments.value, ...items]
  try { checkAttachments(combined) }
  catch (error) { close(); emit('error', errorText(error)); return }
  emit('error', '')
  const token = mention.value
  if (token && draft.value === token.draft) input.value.removeMention(token.from, token.to)
  else if (draft.value === '@' || draft.value === '/') input.value.removeMention(0,1)
  const inline = items.filter(item => item.inline)
  if (inline.length) input.value.insert(inline)
  files.value = [...files.value,...items.filter(item => !item.inline)]
  close()
  focus()
}
async function addFiles(files) {
  if (!files.length || loading.value || !props.ready) return
  menu.value = ''
  const id = ++serial
  loading.value = 'files'
  try {
    const result = await readAttachments(Array.from(files), api, 8 - attachments.value.length)
    if (id === serial) addReferences(result)
  } catch (error) {
    if (id === serial) emit('error', errorText(error))
  } finally {
    if (id === serial) { loading.value = ''; await nextTick(); focus() }
  }
}
function searchReference(event) {
  if (event.isComposing) return
  const node = input.value
  const before = node.value.slice(0, node.selectionStart)
  const match = before.match(/(?:^|[\s，。])@([^\s@]*)$/u)
  resetLookup()
  if (!match) {
    if (menu.value === 'files' || menu.value === 'attach') close()
    if (node.value === '/') menu.value = 'attach'
    return
  }
  const name = match[1]
  const request = { from:before.length - name.length - 1, to:before.length, draft:node.value }
  mention.value = request
  notices.value = ''
  menu.value = name ? 'files' : 'attach'
  if (!name) return
  searching.value = true
  lookupTimer = setTimeout(async () => {
    try {
      const result = await window.chert.findFile(name, true)
      if (mention.value !== request) return
      candidates.value = (Array.isArray(result) ? result : result.paths)
        .filter(path => within(path, props.project))
        .slice(0, 20)
    } catch (error) {
      if (mention.value === request) notices.value = errorText(error)
    } finally {
      if (mention.value === request) searching.value = false
    }
  }, 100)
}
function cycle(event, step) {
  if (menu.value !== 'files' || !candidates.value.length || event.isComposing) return
  event.preventDefault()
  const count = candidates.value.length
  selectedFile.value = (selectedFile.value + step + count) % count
  nextTick(() => panel.value?.querySelector('.files .option[aria-selected=true]')?.scrollIntoView({block:'nearest'}))
}
function relativeName(path) {
  return path.slice(props.project.length).replace(/^[\\/]+/,'').replaceAll('\\','/')
}
async function referenceFile(path) {
  if (!path || !props.ready || loading.value || !within(path, props.project)) return
  const name = relativeName(path)
  const active = props.openDocument(path)
  const buffer = active && !active.image ? active.state?.doc ?? active.text : undefined
  if (buffer != null) {
    if (buffer.length > 24000) { notices.value = '内容过长，请选择较短的片段。'; return }
    addReferences([{ name, text:buffer.toString(), source:{path} }])
    return
  }
  const id = ++serial
  loading.value = 'files'
  try {
    const bytes = await api('reference',{path})
    if (serial !== id) return
    const result = await readAttachments([new File([bytes],name)], api, 8-attachments.value.length)
    if (result[0]?.text && !/\.(pdf|docx|xlsx|pptx)$/i.test(name)) result[0].source = {path}
    if (serial === id) addReferences(result)
  } catch (error) { if (serial === id) emit('error',errorText(error)) }
  finally { if (serial === id) { loading.value = ''; await nextTick(); focus() } }
}
function send(immediate = false) {
  if (menu.value === 'files') return referenceFile(candidates.value[selectedFile.value])
  if (!canSend.value) return
  if (draft.value === '/' || draft.value === '@') { menu.value = 'attach'; return }
  const snapshot = attachments.value
  const content = snippets.value.length ? draft.value : draft.value.trim()
  try { checkAttachments(snapshot, content) }
  catch (error) { emit('error', errorText(error)); return }
  close()
  focus()
  emit('send', content, snapshot, immediate)
}
defineExpose({ focus, clear, inspect, restore, attachments, scheduleUsage, loading, addReferences, remember, selection,
  hasModels, hasAttachments:computed(()=>!!attachments.value.length) })
</script>
<template>
  <div class="dock" :class="{preparingDraft:preparing}" ref="panel" @keydown.esc.stop="close(); focus()">
    <div v-if="menu" :class="['popup', menu]" role="dialog" :aria-label="({preview:'附件预览',files:'引用工程文件',access:'权限模式',models:'模型与强度',usage:'账户用量',context:'上下文用量',attach:'添加上下文'})[menu]">
      <template v-if="menu === 'models'">
        <header class="search"><Search/><input ref="search" v-model="filter" placeholder="搜索模型和助手" aria-label="搜索模型"
          @keydown.enter.prevent="models.length === 1 ? pick(models[0].id) : !models.length && otherAgents.length === 1 && chooseAgent(otherAgents[0])" />
          <button title="刷新模型" aria-label="刷新模型" :disabled="!!loading || !ready" @click="browsingAgent ? chooseAgent(viewed,true) : refresh('models')"><RefreshCw :class="{spin:loading}"/></button>
        </header>
        <div class="catalog">
          <div class="agents" role="group" aria-label="切换助手">
            <button v-for="(name, id) in names" :key="id" :aria-label="'选择 ' + name" :title="name" :aria-pressed="viewed === id"
              :disabled="locked || !!loading || !ready" @click="chooseAgent(id)"><img :data-provider="id" :src="logos[id]" alt=""/></button>
          </div>
          <div class="list" role="group" :aria-label="names[viewed]">
            <button v-if="browsingAgent && !available.length" class="option connect" @click="chooseAgent(viewed,true)"><RefreshCw/>加载 {{ names[viewed] }} 模型</button>
            <button v-else-if="!browsingAgent && !connecting && !connected && !choices.length && matchesAgent(agent)" class="option connect" @click="chooseAgent(agent)">重新检测 {{ names[agent] }}</button>
            <button v-for="model in models" :key="model.id" class="option" :disabled="!!loading" :title="model.label"
              :aria-pressed="!browsingAgent && current?.id === model.id" @click="pick(model.id)">
              <span>{{ model.label }}</span>
              <Check v-if="!browsingAgent && current?.id === model.id"/>
            </button>
            <button v-for="id in otherAgents" :key="id" class="option" :disabled="locked" @click="chooseAgent(id)">
              <img :data-provider="id" :src="logos[id]" alt=""/>切换到 {{ names[id] }}
            </button>
            <p v-if="connecting && !choices.length">正在读取模型…</p>
            <p v-else-if="!models.length && !otherAgents.length && (browsingAgent ? available.length : connected || !matchesAgent(agent))">{{ loading ? '正在读取模型…' : query ? '无匹配模型' : '当前服务未提供模型列表' }}</p>
          </div>
        </div>
        <div v-if="!browsingAgent && (modes.length || showParameters)" class="model-controls">
          <div v-if="modes.length" class="modes" role="group" aria-label="工作模式">
            <button v-for="mode in modes" :key="mode" :aria-pressed="mode === profile.mode"
              :disabled="locked || !!loading" @click="chooseMode(mode)">{{ modeLabels[mode] }}</button>
          </div>
          <div v-if="showParameters && strengths.length" class="strength">
            <b>{{ levels[shownLevel] || shownLevel || '默认' }}</b>
            <div class="scale" v-if="strengths.length > 1" :style="{ '--progress': (100 * position / (strengths.length - 1)) + '%' }">
              <div aria-hidden="true"><i v-for="level in strengths" :key="level"/></div>
              <input type="range" aria-label="思考强度" :aria-valuetext="levels[shownLevel] || shownLevel" min="0"
                :max="strengths.length - 1" :value="position" :disabled="!!loading"
                @input="preview = strengths[$event.target.valueAsNumber]" @change="setStrength"/>
            </div>
          </div>
          <button v-if="showParameters && canSwitchSpeed" class="fast" :aria-pressed="fast" :disabled="!!loading || locked"
            title="快速响应，可能消耗更多额度" @click="toggleFast"><Zap/>Fast</button>
        </div>
      </template>
      <template v-if="menu === 'context'">
        <header><strong>上下文</strong><span v-if="context">{{ compact(context.used) }}{{ context.size ? ' / ' + compact(context.size) : ' tokens' }}{{ percent != null ? ' · ' + percent + '%' : '' }}</span></header>
        <div v-if="percent != null" class="meter"><i :style="{width:percent+'%'}"></i></div>
        <p>{{ context ? '根据上次响应统计' : '等待助手返回上下文用量' }}</p>
      </template>
      <template v-if="menu === 'usage'">
        <header><img :data-provider="agent" :src="logos[agent]" alt=""><strong>{{ names[agent] }}</strong><small>{{ plan }}</small>
          <button :disabled="querying || connecting || loading==='resetCredit' || (!connected && busy)" aria-label="刷新用量" title="刷新用量" @click="refresh('usage')"><RefreshCw :class="{spin:querying || connecting}"/></button>
        </header>
        <div class="list quotas">
          <div v-if="quota?.limits.length" class="quota-subtitle">
            <span>{{ quota.resetLabel ? quota.resetLabel + '重置' : '使用量' }}</span><span>剩余</span>
          </div>
          <div v-for="(item,i) in quota?.limits" :key="i" class="quota">
            <div><span :title="item.name">{{ item.name }}</span>
              <small v-if="item.reset" :title="new Date(item.reset).toLocaleString()">{{ remaining(item.reset) }}</small>
              <b>{{ item.qualifier }}{{ item.left }}%</b>
            </div>
            <div class="meter" :class="{low:item.left<=15}"><i :style="{width:item.left+'%'}"></i></div>
          </div>
          <div v-for="(item,i) in quota?.balances" :key="i" class="quota">
            <div><span>{{ item.name }}</span><b>{{ item.currency }} {{ item.amount }}</b></div>
          </div>
          <p v-if="quotaIssue || quota?.notice" role="status">{{ quotaIssue || quota.notice }}</p>
          <p v-else-if="!quota?.limits.length && !quota?.balances?.length">{{ querying || connecting || (busy && !connected) ? '查询中…' : '暂无额度数据' }}</p>
          <div v-if="quota?.count" class="credits"><Ticket/>重置卡 × {{ quota.count }}
            <button v-if="quota.canUse && connected" :disabled="locked || querying || !!loading" @click="update('resetCredit')">使用 1 张</button>
          </div>
          <div v-if="quota || (agent === 'cursor' && quotaIssue)" class="updated">
            <small v-if="quota">{{ querying ? '正在更新…' : (connected ? '更新于 ' : '上次更新 ') + stamp(quota.at) }}</small>
            <button v-if="agent === 'cursor'" @click="openCursorUsage">在 Cursor 查看</button>
          </div>
        </div>
      </template>
      <template v-if="menu === 'preview' && inspected">
        <header><strong :title="inspected.name">{{ inspected.name }}</strong>
          <button aria-label="关闭附件预览" @click="close"><X/></button>
        </header>
        <pre>{{ inspected.text }}</pre>
      </template>
      <template v-if="menu === 'files'">
        <div class="list" role="listbox" aria-label="工程文件">
          <button v-for="(path,index) in candidates" :key="path" :title="relativeName(path)" :aria-selected="selectedFile === index"
            role="option" class="option" @mousedown.prevent @click="referenceFile(path)">
            <FileText/><span>{{ relativeName(path) }}</span>
          </button>
          <p v-if="!candidates.length && !notices">{{ searching ? '查找中…' : '未找到文件' }}</p>
        </div>
      </template>
      <template v-if="menu === 'access'">
        <button v-for="(item,value) in policies" :key="value" :class="['option', value]" :title="item.description"
          :aria-pressed="value === access" @click="chooseAccess(value)">
          <component :is="item.icon"/>{{ item.name }}<Check v-if="value === access"/>
        </button>
      </template>
      <template v-if="menu === 'attach'">
        <label class="workspace" v-if="folders.size > 1 && !locked">
          <Folder/>
          <MicaSelect aria-label="助手工程" :model-value="project" :options="projectChoices"
            @update:model-value="close(); emit('project', $event)" />
        </label>
        <button class="option" @click="menu=''; upload.click()"><Paperclip/>添加图片或文件…</button>
        <button class="option" :disabled="!doc" @click="attach(true)"><TextSelect/>编辑器选区</button>
        <button class="option" :disabled="!doc" @click="attach(false)"><FileCode/>当前文件<span class="file">{{ doc?.name }}</span></button>
        <button v-if="connected && !locked" class="option" :title="connected" @click="close(); emit('disconnect')"><Unplug/>断开连接</button>
        <button v-if="!locked" class="option" @click="close(); emit('setup')"><SlidersHorizontal/>助手设置</button>
      </template>
      <p v-if="notices" role="status">{{ notices }}</p>
    </div>
    <slot name="notice" />
    <div class="composer" :class="{confirming}" :role="confirming ? 'dialog' : undefined"
      :aria-label="confirming ? '发送确认' : undefined" @keydown.esc="confirming && $emit('cancelDecision')" @dragover.prevent.stop @drop.prevent.stop="addFiles($event.dataTransfer.files)">
      <slot name="confirmation" />
      <input type="file" ref="upload" aria-label="添加图片或文件" multiple hidden @change="addFiles($event.target.files); $event.target.value=''">
      <div v-if="!reviewingQueue && (files.length || loading === 'files')" class="references">
        <div v-for="(item,index) in files" :key="index" class="attachment">
          <button :title="item.name" :aria-label="'预览 ' + item.name" :disabled="!ready || !!loading" @click="inspect(item)">
            <img v-if="item.data" :src="'data:' + item.mimeType + ';base64,' + item.data" alt=""/>
            <FileText v-else/><span dir="auto">{{ item.name }}</span>
          </button>
          <button :aria-label="'移除 ' + item.name" title="移除" :disabled="!ready || !!loading" @click="remove(index)"><X/></button>
        </div>
        <small v-if="loading === 'files'" role="status">正在读取附件…</small>
      </div>
      <AssistantInput ref="input" v-show="!reviewingQueue" :readonly="stopping || (!ready && !connecting) || !!loading"
        :placeholder="preparing ? '起草下一条消息…' : browsing ? '返回最近对话后继续' : locked && !connecting ? '追加问题，按 Enter 排队' : '输入问题，@ 引用代码，/ 查看操作'"
        @change="changed" @inspect="inspect" @files="addFiles" @error="emit('error',$event)"
        @keydown.up="cycle($event,-1)" @keydown.down="cycle($event,1)"
        @focus="menu && close()" @keydown.enter="!$event.shiftKey && !$event.isComposing && ($event.preventDefault(),send($event.ctrlKey || $event.metaKey))" />
      <slot v-if="confirming" name="actions" />
      <div v-else class="tools">
        <button aria-label="添加上下文" title="添加上下文" :disabled="!ready || !!loading" @click="toggle('attach')"><Plus/></button>
        <span v-if="preparing" class="preparing">草稿</span>
        <template v-else>
        <button aria-label="权限模式" class="policy" :class="access" :title="policy.name + ' · ' + policy.description" :disabled="locked || !ready || !!loading"
          :aria-expanded="menu === 'access'" @click="toggle('access')"><component :is="policy.icon"/></button>
        <button class="model" :title="names[agent] + (connected ? ' · ' + connected : '')" aria-label="选择模型和强度"
          :aria-expanded="menu === 'models'" :data-agent="agent" :data-connected="!!connected" :disabled="busy || !ready || !!loading" @click="toggle('models')">
          <LoaderCircle v-if="busy && !connected" class="spin"/><img v-else :data-provider="agent" :src="logos[agent]" class="agent-icon" alt=""/><span>{{ label }}</span><small>{{ levels[effort] || effort }}</small><Zap v-if="fast" class="fast-on" aria-label="Fast"/><ChevronDown/>
        </button>
        <button class="ring" aria-label="查看上下文用量" title="上下文" @click="toggle('context')">
          <i :class="{known:percent != null}" :style="{'--degrees':(percent || 0)*3.6+'deg'}"></i>
        </button>
        <button v-if="busy && canSend" class="direct" aria-label="立即追加" title="立即追加 (Ctrl+Enter)" @click="send(true)"><Zap/></button>
        <button v-if="busy" class="submit stop" title="停止" aria-label="停止回复" :disabled="stopping" @click="$emit('stop')"><Square /></button>
        <button v-if="!busy || canSend" class="submit" :title="locked ? '排队发送 (Enter)' : '发送'" :aria-label="locked ? '追加提问' : '发送消息'" :disabled="!canSend" @click="send()">
          <ListPlus v-if="locked"/><ArrowUp v-else/>
        </button>
        </template>
      </div>
    </div>
    <div v-if="!preparing && (hasQuota || modes.length || access === 'full')" class="foot">
      <button v-if="hasQuota" class="usage" aria-label="查看使用量" :disabled="loading==='resetCredit' || (!ready && !busy)" :aria-expanded="menu==='usage'" @click="toggle('usage')"><template v-if="primaryLimit">
          <img :data-provider="agent" :src="logos[agent]" alt=""/><span :title="primaryLimit.name">{{ primaryLimit.name.split(' · ').at(-1) }}剩余 {{ primaryLimit.qualifier }}{{ primaryLimit.left }}%</span>
        </template>
        <template v-else-if="quota?.balances?.length">
          <img :data-provider="agent" :src="logos[agent]" alt=""><span :title="quota.notice">{{ quota.fallback ? '账号 · ' : '' }}{{ quota.balances[0].name }} {{ quota.balances[0].currency }} {{ quota.balances[0].amount }}</span>
        </template>
        <template v-else><Gauge/>{{ agent === 'deepseek' ? '余额' : '使用量' }}</template>
      </button>
      <button v-if="modes.length" class="mode-label" :disabled="locked || !ready || !!loading"
        aria-label="选择工作模式" @click="toggle('models')">{{ modeLabels[profile.mode] || '工作模式' }} <ChevronDown/></button>
      <span v-if="access === 'full'" class="full"><ShieldAlert/>完全访问</span>
    </div>
  </div>
</template>
<style scoped>
.dock:not(:has(.foot)) { margin-bottom:11px; }
.dock { margin:8px 11px 0; position:relative; flex:none; min-width:0; font-size:12px; }
.composer { background:var(--canvas); border:1px solid var(--line); padding:10px; border-radius:15px; box-shadow:0 2px 6px #00000008,0 1px 2px #00000006; }
.foot .usage { gap:5px; font-size:11.5px; font-variant-numeric:tabular-nums; min-width:0; }
.foot .mode-label { margin-left:auto; flex:none; font-size:11.5px; }
.foot .usage img { width:14px; height:14px; }
.foot .usage span { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.foot .usage[aria-expanded=true] { color:var(--accent-text); background:var(--hover); }
.composer.confirming { max-height: max(180px,64cqh); overflow:auto; }
.composer.confirming :deep(.agent-input) { min-height:30px; cursor:default; }
.composer:not(.confirming):focus-within { border-color:var(--muted); box-shadow:0 0 0 2px var(--hover); }
button,.foot,.foot span,.tools,header,.credits,.strength,.quota > div,.workspace { display:flex; align-items:center; gap:6px; min-width:0; }
header,.quota > div,.foot { justify-content:space-between; }
button { justify-content:center; border-radius:6px; padding:6px; color:var(--muted); }
button:disabled { opacity:.55; cursor:default; }
button:hover:not(:disabled),button[aria-pressed=true] { background:var(--hover); color:var(--accent-text); }
svg { width:15px; height:15px; flex:none; }
input { display:block; width:100%; min-width:0; resize:none; border:0; outline:0; background:transparent; font:inherit; color:var(--title); }
input::placeholder { color:var(--muted); }
.attachment,.option span,.model span,.attachment span,.file { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
input[hidden] { display:none; }
.references { display:flex; gap:5px; flex-wrap:wrap; max-height:min(100px,16cqh); overflow:auto; margin-bottom:7px; }
.attachment { background:var(--agent-chip); color:var(--text); box-shadow:inset 0 0 0 1px var(--fine); display:flex; align-items:center; max-width:100%; min-height:26px; border-radius:6px; }
.attachment button { padding:4px; font-size:11.5px; gap:4px; color:inherit; }
.attachment button:first-child { padding-left:6px; padding-right:1px; }
.attachment button:last-child { flex:none; margin-right:2px; }
.attachment button:hover:not(:disabled) { background:var(--selected); }
.attachment img { width:25px; height:25px; object-fit:cover; border-radius:4px; }
.attachment button:last-child svg { width:12px; }
.popup.preview { width:100%; }
.preview header { padding:3px 6px; }
.preview header strong { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.preview header button { flex:none; }
.preview pre { margin:0; overflow:auto; border-radius:6px; background:var(--canvas); color:var(--text); padding:9px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; }
.references small { padding:5px; color:var(--muted); }
.tools { gap:3px; margin-top:6px; }
.dock.preparingDraft { margin-bottom:11px; }
.preparing { color:var(--muted); margin:0 4px 0 auto; }
.tools button:not(.model) { flex:none; }
button.model { margin-left:auto; padding:5px 7px; color:var(--text); gap:4px; }
.model svg { width:12px; }
.model .agent-icon { width:14px; height:14px; }
.model[data-connected=true] .agent-icon { color:var(--accent-text); }
.workspace { padding:4px 9px; }
.workspace .mica-select { flex: 1; }
.model small,.quota small,.list small { font-size:11px; color:var(--muted); white-space:nowrap; }
.popup img { width:16px; height:16px; flex:none; }
.policy[aria-expanded=true] { background:var(--hover); }
.policy.full,.option.full,.foot .full { color:var(--warning, #b8750b); }
.ring i { display:block; width:16px; height:16px; border-radius:50%; background:conic-gradient(var(--primary) var(--degrees),var(--line) 0); mask:radial-gradient(closest-side,transparent 65%,#000 70%); }
.ring i:not(.known) { background:var(--muted); opacity:.45; }
.submit { border-radius:100%; padding:7px; background:var(--action-background); color:var(--action-color); }
.submit:hover:not(:disabled) { background:var(--action-background-hover); color:var(--action-color); }
.submit:disabled { background:var(--agent-chip); color:var(--text); }
.foot { color:var(--muted); padding:4px 3px 5px; font-size:11px; flex-wrap:wrap; }
.foot svg { width:13px;height:13px; }
.popup { position:absolute; bottom:calc(100% + 5px); right:0; display:flex; flex-direction:column; gap:3px; overflow:auto; background:var(--popup-bg); border:1px solid var(--popup-border); padding:5px; border-radius:10px; box-shadow:var(--popup-shadow); z-index:6; width:min(100%,292px); }
.popup.attach,.popup.access,.popup.usage { left:0; right:auto; }
.popup.files { left:0; right:auto; }
.files .option[aria-selected=true] { background:var(--selected); }
.files .option svg { margin:0; }
.dock > .popup { max-block-size:min(var(--menu-limit,244px), max(92px, calc(100cqh - 100% - 55px))); }
.submit.stop { background:var(--agent-chip); color:var(--title); }
.submit.stop svg { fill:currentColor; width:12px; height:12px; }
@container (max-width:322px) {
  .tools { gap:1px; }
  .tools button { padding:5px; }
  .tools .model small { display:none; }
}
.popup.usage { --menu-limit:261px; padding:7px; border-radius:13px; background:var(--canvas); }
.popup.attach { --menu-limit:300px; }
.popup.access { width:156px; left:20px; gap:1px; }
.popup.attach { width:min(100%,215px); }
.popup.usage { width:min(100%,274px); }
.popup.context { width:min(100%,228px); }
.popup.access .option { padding:6px 9px; }
.popup.access .option svg:first-child { margin-left:0; }
.popup.access .option[aria-pressed=true] { background:var(--hover); }
header { padding:6px 8px; color:var(--title); flex:none; }
header span { color:var(--muted);margin-left:auto; }
.search { border-bottom:1px solid var(--fine); padding:0 2px 3px 6px; color:var(--muted); }
.search input,.search input:focus-visible { font-size:12px; padding:3px 0; outline:none; box-shadow:none; }
.search:focus-within { border-color:var(--primary); }
.list { min-height:40px; overflow:auto; overscroll-behavior:contain; }
.option { padding:7px 9px; width:100%; gap:9px; color:var(--text); text-align:left; justify-content:flex-start; }
.option svg:last-child:not(:first-child),.file { margin-left:auto; }
.option[aria-pressed=true] { background:var(--selected); }
.popup.models:has(.modes) { --menu-limit:281px; }
.popup.models:has(.modes):has(.strength) { --menu-limit:303px; }
.model-controls { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center;
  flex:none; border-top:1px solid var(--fine); padding-top:4px; }
.modes,.strength { grid-column:1/-1; }
.modes:has(+ .fast),.strength:has(+ .fast) { grid-column:1; }
.modes { display:flex; gap:3px; }
.modes:has(+ .strength) { padding-bottom:4px; margin-bottom:3px; border-bottom:1px solid var(--fine); }
.modes button { flex:1; justify-content:center; padding:5px 3px; font-size:12px; color:var(--muted); }
.modes button[aria-pressed=true] { color:var(--accent-text); background:var(--selected); font-weight:600; }
.catalog { min-height:65px; display:flex; gap:6px; }
.agents { display:flex; flex-direction:column; flex:none; gap:2px; overflow-y:auto; scrollbar-width:none; padding-right:5px; border-right:1px solid var(--fine); }
.agents button { flex:none; padding:4px; }
.popup header button { padding:4px; }
.popup header svg { width:13px; height:13px; }
.agents button[aria-pressed=true] { background:var(--selected); color:var(--accent-text); }
.catalog .list { flex:1; min-width:0; max-height:162px; }
.catalog .option { min-height:27px; padding:4px 7px; font-size:12px; }
.catalog .option span,.quota span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.connect,.credits button { color:var(--accent-text); }
.strength { padding:0 5px; gap:9px; min-height:24px; }
.strength b { min-width:2em; color:var(--title); font-weight:500; text-align:center; }
.fast { grid-column:2; position:relative; gap:3px; width:43px; height:24px; padding:0;
  margin:0 1px 0 13px; font-size:11px; line-height:1; font-weight:400; }
.fast:not(:only-child)::before { content:""; position:absolute; left:-7px; height:13px; width:1px; background:var(--line); }
.fast svg { width:11px; height:11px; stroke-width:1.65; }
.fast[aria-pressed=true] { background:transparent; color:var(--accent-text); }
.fast-on,.fast[aria-pressed=true] svg { fill:currentColor; color:var(--accent-text); }
.scale { flex:1; max-width:175px; position:relative; height:22px; }
.scale div { position:absolute; display:flex; align-items:center; justify-content:space-between; inset:6px 0;
  background:linear-gradient(to right,var(--primary) var(--progress),var(--line) var(--progress)); border-radius:5px; padding:0 8px; }
.scale i { width:3px; height:3px; border-radius:50%; background:var(--text); opacity:.65; }
.scale input { position:absolute; inset:0; height:22px; appearance:none; cursor:pointer; margin:0; padding:0; }
.scale input::-webkit-slider-thumb { appearance:none; width:18px; height:18px; border:1px solid color-mix(in srgb,var(--muted) 60%,transparent);
  background:var(--canvas); border-radius:50%; box-shadow:0 1px 3px #0002; }
.scale input:focus-visible { outline:1px solid var(--primary); border-radius:7px; }
.meter { height:5px; border-radius:5px; background:var(--line); overflow:hidden; margin:6px 0; }
.meter i { display:block; height:100%; border-radius:5px; background:var(--primary); }
.popup.usage header { padding:3px 4px 7px 7px; border-bottom:1px solid var(--fine); justify-content:flex-start; }
.usage header button { margin-left:auto; }
.usage header small { color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.quotas { padding:0 7px 3px; }
.quota-subtitle { display:flex; justify-content:space-between; color:var(--muted); font-size:11px; padding:6px 0 0; }
.quotas .updated { display:flex; justify-content:space-between; align-items:center; margin:4px 0 1px; }
.quotas .updated button { margin-left:auto; padding:3px 5px; font-size:11px; }
.quota .meter i { background:light-dark(#03825b,#51c999); }
.quota .meter.low i { background:var(--diagnostic-error); }
.quota > div:first-child { line-height:17px; }
.quota b { flex:none; font-variant-numeric:tabular-nums; }
.quota small { margin-left:auto; }
.quota { padding:7px 0; }
.credits { padding:6px 0; border-top:1px solid var(--fine); }
.quota .meter { height:4px; margin:5px 0 1px; }
.credits button { margin-left:auto; background:var(--agent-chip); }
p { color:var(--muted); margin:5px 8px; overflow-wrap:anywhere; }
@media(prefers-reduced-motion:no-preference){.spin {animation:rotate 1.5s linear infinite} @keyframes rotate{to{transform:rotate(360deg)}}}
</style>
