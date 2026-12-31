<script setup>
import { DEFAULT_CHAT_FONT_SIZE, fontWheel } from './workbenchPreferences.js'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, watch } from 'vue'
import {
  ArrowDown, Check, CircleAlert, History, FileSearch, ArrowLeft, ChevronRight,
  Plus, ShieldCheck, Settings2, Pencil, X,
} from '@lucide/vue'
import { errorText } from './noticeMessage.js'
import { changedReferences, checkAttachments, referenceLabel } from './assistantAttachments.js'
import { within, workspaceRootLabels } from './workspacePaths.js'
import { names, logos } from './assistantAgents.js'
import AssistantActions from './AssistantActions.vue'
import AssistantSetup from './AssistantSetup.vue'
import AssistantQueue from './AssistantQueue.vue'
import AssistantHistory from './AssistantHistory.vue'
import AssistantComposer from './AssistantComposer.vue'
import AssistantReply from './AssistantReply.vue'
import AgentIcon from './AgentIcon.vue'
import PaneDivider from './PaneDivider.vue'

const props = defineProps({ iarProjects:Map, cache:Object, roots: Array, initialProject: String, visible: Boolean, reference: Object, openDocument: Function, document: Object, editorState: Function })
const emit = defineEmits(['select-iar','draft-change','status','notice','finished','hide', 'open-project', 'open-file', 'referenced', 'review', 'forget'])
const api = window.chert
const savedAgent = localStorage.getItem('chert.assistant')
const agent = ref(Object.hasOwn(names, savedAgent) ? savedAgent : 'antigravity')
const configured = ref(localStorage.getItem('chert.assistant.setup') === '1')
const wizard = ref(!configured.value)
const chatFont = ref(Math.min(24, Math.max(11, Number(localStorage.getItem('chert.chatFont')) || DEFAULT_CHAT_FONT_SIZE)))
const foldProcess = ref(localStorage.getItem('chert.foldProcess') !== 'false')
const zoomChat = fontWheel(chatFont, 11, 24)
watch(chatFont, value => localStorage.setItem('chert.chatFont', String(value)))
watch(foldProcess, value => localStorage.setItem('chert.foldProcess', String(value)))
const project = ref(props.initialProject)
const folders = computed(() => workspaceRootLabels(props.roots))
const panel = ref(null)
const feed = ref(null)
const parkedPage = shallowRef(null)
const input = ref(null)
const draft = ref('')
const busy = ref(false)
const connecting = ref(false)
const loading = ref(false)
const stopping = ref(false)
const connected = ref('')
const access = ref('auto')
const alert = ref('')
const needsSetup = computed(() => !connected.value && /^(?:找不到 (?:codex|agy|Cursor|DeepSeek|kimi|traex|traecli|Node\.js)\b|DeepSeek 认证|请在助手设置中修复 DeepSeek|当前账号没有 TRAE CLI|未识别到 (?:DeepSeek|Kimi|TRAE)|请先登录 (?:Cursor|Kimi|TRAE)|Chert 管理的 CLI|请先在本机终端登录)/i.test(alert.value))
const expandedError = ref(false)
watch(alert, () => { expandedError.value = false })
const queue = shallowRef([])
const paused = ref(false)
const following = ref(true)
let nextId = 0, scrollFrame = 0, lastAutoScroll = -1
const approval = shallowRef(null)
const fresh = ref(false)
const session = ref('')
const logAgent = ref(agent.value)
const previousTurn = computed(() => turns.value.findLast(turn => !turn.unsaved))
const previousAgent = computed(() => previousTurn.value?.agent || logAgent.value)
const switching = computed(() => !!session.value && !!previousTurn.value && !browsing.value &&
  (!!previousTurn.value.branch || previousAgent.value !== agent.value))
const drafts = props.cache.drafts
const preview = shallowRef(null)
const opening = ref(false)
const queueHeld = ref(false)
const preparationError = ref('')
const atCapacity = ref(false)
const previousState = ref('')
const restoring = ref(false)
let taskDraft, lastRequestId, starting
const decision = shallowRef(null)
const taskState = computed(() => approval.value ? '待审批' : decision.value?.type === 'references' ? '待确认' : busy.value ? '运行中' :
  queue.value.length ? (paused.value || queueHeld.value ? '队列已暂停' : '运行中') : '')
const canNavigate = computed(() => !opening.value && !loading.value && !savingTitle.value && !connecting.value &&
  !decision.value && !delivering.value && !queueHeld.value && !input.value?.loading)
watch(taskState, state => emit('status',state), {flush:'post'})
function announce(state) {
  previousState.value = state
  if (!props.visible || preview.value || historyOpen.value || !following.value) emit('notice', {
    state, title:displayTitle.value, root:project.value, key:session.value,
    agent:logAgent.value, requestId:lastRequestId,
  })
}
watch(approval, value => { if (value) announce('待审批') })
let unsentKey = crypto.randomUUID()
const draftKey = () => session.value || unsentKey
const handoff = ref('')
const editingExcerpt = ref(false)
const excerptEditor = ref(null)
function toggleExcerpt() {
  editingExcerpt.value = !editingExcerpt.value
  if (editingExcerpt.value) nextTick(() => excerptEditor.value?.focus())
}
const steering = ref(false)
const delivering = ref(false)
const retry = shallowRef(null)
const snapshots = new Map()
const generated = shallowReactive(new Map())
const sendingFiles = shallowRef()
const picture = shallowRef(null)
const pictureDialog = ref(null)
const pictureSize = shallowRef(null)
watch(project, () => { generated.clear(); picture.value = null })

async function viewPicture(file) {
  pictureSize.value = null
  picture.value = file
  await nextTick()
  pictureDialog.value?.showModal()
}
function measurePicture({target}) {
  pictureSize.value = {width:target.naturalWidth, height:target.naturalHeight}
}
let interruptItem
const missing = shallowRef([])
const shortened = ref(false)
const pendingNames = computed(() => {
  const names = [...missing.value]
  for (const file of input.value?.attachments || []) {
    const index = names.indexOf(file.name)
    if (index >= 0) names.splice(index,1)
  }
  return names
})
function currentDraft() {
  return { content:draft.value, attachments:input.value?.attachments || [], missing:pendingNames.value, shortened:shortened.value }
}
function restoreDraft(item) {
  missing.value = item?.missing || []
  shortened.value = !!item?.shortened
  draft.value = item?.content || ''
  input.value?.restore(item?.attachments || [], draft.value, false)
}
function draftSize(item) {
  return item.attachments.reduce((size,file) => size + (file.data?.length || 0) + (file.text?.length || 0) * 2, item.content.length * 2)
}
function parkDraft() {
  if (preview.value?.key === session.value) return true
  const item = currentDraft()
  const entry = preview.value
  const key = entry?.key || draftKey()
  const savedRetry = entry ? entry.retry : retry.value
  const title = entry ? entry.customTitle : sessionTitle.value
  const unsent = entry ? entry.unsent : !session.value
  if (!item.content && !item.attachments.length && !item.missing?.length && !savedRetry && (!unsent || !title)) return true
  const size = draftSize(item) + (savedRetry ? draftSize(savedRetry.saved) : 0)
  if (drafts.size >= 32 || [...drafts.values()].reduce((sum, row) => sum + row.size, size) > 24 * 1024 * 1024) {
    if (entry) {
      atCapacity.value = true
      preparationError.value = '草稿空间不足，请精简当前草稿后再切换。'
    } else alert.value = '草稿空间已满，请先处理历史会话中的草稿。'
    return false
  }
  drafts.set(key, { ...item, key, size, root:project.value, agent:entry?.agent || agent.value, unsent,
    title:title || item.content.trim().slice(0,60) || item.attachments[0]?.name || '新对话',
    logAgent:entry?.agent || logAgent.value, customTitle:title, updated:Date.now(), retry:savedRetry })
  return true
}
function activeDrafts() {
  const entry = preview.value
  const item = currentDraft()
  const current = { ...(entry ? taskDraft : item), root:project.value, key:draftKey(),
    agent:agent.value, logAgent:logAgent.value, unsent:!session.value, customTitle:sessionTitle.value,
    updated:Date.now(), current:true, retry:retry.value }
  const rows = entry && entry.key !== current.key ? [current, { ...item, key:entry.key, root:project.value,
    agent:entry.agent, unsent:entry.unsent, customTitle:entry.customTitle, retry:entry.retry, updated:Date.now() }] : [current]
  return rows
}
function listDrafts() {
  return [...drafts.values()].filter(entry => entry.root === project.value).reverse()
}
function deleted(key, current, owner) {
  props.cache.unread.delete(props.cache.identity(project.value,owner,key))
  drafts.delete(key)
  for (const [id, snapshot] of snapshots) if (snapshot.session === key) snapshots.delete(id)
  for (const [id, entry] of generated) if (entry.session === key) generated.delete(id)
  emit('forget', key)
  if (current) { connected.value = ''; change('deleted') }
}
async function editMessage(turn, mode) {
  if (disabled.value) return
  const root = project.value
  const key = session.value
  if (browsing.value) await change('latest')
  if (project.value !== root || session.value !== key || !ready.value || locked.value) return
  const cached = snapshots.get(turn.key)
  const missing = cached ? [] : turn.attachments || []
  const content = [turn.input,...(turn.steers || [])].join('\n')
  retry.value = { mode, saved:retry.value?.saved || currentDraft(), missing }
  restoreDraft({ content, attachments:cached?.attachments })
  input.value?.focus()
}
function finishRetry() {
  if (!retry.value) return
  const saved = retry.value.saved
  retry.value = null
  restoreDraft(saved)
}
const sessionTitle = ref('')
watch([draft,missing,shortened,() => input.value?.attachments,() => drafts.size,sessionTitle], () => emit('draft-change'))
const titleInput = ref(null)
const titleButton = ref(null)
const editingTitle = ref(false)
const titleDraft = ref('')
const savingTitle = ref(false)
const historyOpen = ref(false)
const currentOnly = ref(false)
const locating = ref(false)
const unread = computed(() => [...props.cache.unread.values()].filter(entry => entry.root === project.value))
const historyButton = ref(null)
const turns = shallowRef([])
const pending = ref(null)
const displayTitle = computed(() => {
  if (sessionTitle.value) return sessionTitle.value
  const first = turns.value[0] || pending.value
  return first?.input?.trim().replace(/\s+/g, ' ').slice(0,80) || first?.attachments?.[0] || '新对话'
})
const before = ref(0)
const browsing = ref(false)
const context = computed(() => pending.value?.context || (!switching.value && turns.value.at(-1)?.context))
const canCompose = computed(() => !!project.value && preview.value?.key !== session.value && !loading.value && !savingTitle.value && !browsing.value && !decision.value && !delivering.value)
const ready = computed(() => canCompose.value && !busy.value && !input.value?.loading)
const locked = computed(() => busy.value || !!queue.value.length || !!decision.value || delivering.value)
const disabled = computed(() => !!(locked.value || loading.value || savingTitle.value || input.value?.loading))
const displayed = computed(() => pending.value ? [...turns.value,pending.value] : turns.value)
const reuseFeed = computed(() => parkedPage.value === turns.value && !locked.value && !preview.value)
watch([() => props.visible, session, preview, browsing, following, loading, historyOpen, wizard, locating], () => {
  if (!props.visible || locating.value || browsing.value || !following.value || loading.value || historyOpen.value || wizard.value) return
  if (preview.value) {
    if (!preview.value.earlier && preview.value.key !== session.value)
      props.cache.unread.delete(props.cache.identity(project.value,preview.value.agent,preview.value.key))
    return
  }
  props.cache.unread.delete(props.cache.identity(project.value,logAgent.value,session.value))
}, {flush:'post'})

const maximum = ref(480)
const minimum = 260
const preferred = ref(Number(localStorage.getItem('chert.assistantWidth')) || 360)
const width = computed(() => Math.round(Math.min(Math.max(minimum, preferred.value), maximum.value)))
let observer, dispose, generation = 0

function resize(size) {
  preferred.value = Math.round(Math.max(minimum, Math.min(maximum.value, size)))
  localStorage.setItem('chert.assistantWidth', String(preferred.value))
}

function measure() {
  const parent = panel.value.parentElement
  maximum.value = Math.max(minimum, parent.clientWidth - 320 -
    (parent.querySelector('.rail')?.offsetWidth || 0) - (parent.querySelector('.side')?.offsetWidth || 0))
}

function request(action, data) {
  return api.assistant({ action, agent: agent.value, root: project.value, session:session.value, ...data })
}

async function editTitle() {
  if (disabled.value) return
  historyOpen.value = false
  titleDraft.value = sessionTitle.value || (turns.value.length ? displayTitle.value : '')
  editingTitle.value = true
  await nextTick()
  titleInput.value?.select()
}

function closeTitle(focus = true) {
  if (savingTitle.value) return
  editingTitle.value = false
  if (focus) nextTick(() => titleButton.value?.focus())
}

async function saveTitle() {
  const title = titleDraft.value.trim()
  if (disabled.value || !title) return
  if (sessionTitle.value === title) return closeTitle()
  const root = project.value
  const key = session.value
  savingTitle.value = true
  try {
    if (key) await request('renameSession', { title, agent:logAgent.value })
    if (project.value !== root || session.value !== key) return
    sessionTitle.value = title
    if (!key) fresh.value = true
    editingTitle.value = false
  } catch (error) {
    if (project.value === root && session.value === key) alert.value = errorText(error)
  } finally {
    savingTitle.value = false
    await nextTick()
    if (!editingTitle.value && props.visible) titleButton.value?.focus()
  }
}

function bottom(force = false) {
  if (!props.visible || (preview.value && !force)) return
  if (force) following.value = true
  if (!following.value || scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (feed.value && following.value) {
      feed.value.scrollTop = feed.value.scrollHeight
      lastAutoScroll = feed.value.scrollTop
    }
  })
}

function trackScroll() {
  const node = feed.value
  // Image decoding can grow the feed between our scroll and Chromium's scroll event.
  if (following.value && node.scrollTop === lastAutoScroll) return
  following.value = node.scrollHeight - node.scrollTop - node.clientHeight < 42
}

function setup() {
  if (disabled.value) return
  historyOpen.value = false
  alert.value = ''
  wizard.value = true
}

async function finishSetup(selected) {
  const initial = !configured.value
  localStorage.setItem('chert.assistant.setup', '1')
  configured.value = true
  wizard.value = false
  if (initial || selected !== agent.value) await change('agent', selected)
}

async function reveal(path, line = 0, column = 1) {
  const root = project.value
  if (!root || !path || /[\\:\x00-\x1f]/.test(path) ||
      path.split('/').some(part => !part || part === '..' || part === '.' || /^\.git$/i.test(part) || /[ .]$/.test(part))) return
  const separator = root.includes('\\') ? '\\' : '/'
  let target = root.replace(/[\\/]$/, '') + separator + path.replaceAll('/', separator)
  if (!path.includes('/') && !props.openDocument(target)) {
    try {
      const result = await api.findFile(path, true)
      if (root !== project.value) return
      const canonical = name => separator === '\\' ? name.toLowerCase() : name
      const matches = (Array.isArray(result) ? result : result.paths).filter(name =>
        within(name,root) && canonical(name.split(/[\\/]/).at(-1)) === canonical(path))
      const exact = matches.find(name => canonical(name) === canonical(target))
      if (!exact && matches.length > 1) {
        alert.value = '工程中有多个同名文件，请使用相对路径。'
        return
      }
      target = exact || matches[0] || target
    } catch (error) { alert.value = errorText(error); return }
  }
  if (!within(target,root)) return
  try {
    const file = await api.assistantMedia({action:'file',root,path:target})
    if (root === project.value) emit('open-file', file, line, column)
  } catch (error) { if (root === project.value) alert.value = errorText(error) }
}

async function history(offset, reuse = false, preferredAgent) {
  if (!project.value || (!props.visible && !busy.value) || wizard.value) return
  const requestId = ++generation
  loading.value = true
  alert.value = ''
  try {
    const result = await request('history', { agent:logAgent.value, before:offset,
      revision:reuse && !browsing.value && !offset ? turns.value.at(-1)?.key : undefined })
    if (generation !== requestId) return
    if (!offset && (!reuse || !session.value)) {
      const target = preferredAgent || drafts.get(result.session)?.agent || result.turns?.at(-1)?.agent || logAgent.value
      agent.value = Object.hasOwn(names,target) ? target : logAgent.value
    }
    const settings = await request('preferences')
    if (generation !== requestId) return
    access.value = settings.access
    if (result.title !== undefined) sessionTitle.value = result.title
    if (result.unchanged) return
    session.value = result.session || ''
    before.value = result.before
    turns.value = result.turns
    browsing.value = !!offset
    fresh.value = false
    bottom(true)
  } catch (error) {
    if (generation === requestId) alert.value = errorText(error)
  } finally {
    if (generation === requestId) loading.value = false
  }
}

async function disconnect() {
  if (connected.value) await request('disconnect')
  connected.value = ''
}

function restoreParked() {
  const target = drafts.get(draftKey())
  if (target?.root === project.value) {
    drafts.delete(target.key)
    retry.value = target.retry
    restoreDraft(target)
  }
}

function returnToTask() {
  if (!preview.value) return true
  if (!parkDraft()) return false
  atCapacity.value = false
  preview.value = null
  restoreDraft(taskDraft)
  taskDraft = null
  preparationError.value = ''
  bottom(true)
  return true
}

async function navigate(entry, offset) {
  if (!canNavigate.value) return
  historyOpen.value = false
  if (entry?.key === draftKey() && offset === undefined) {
    if (!returnToTask()) return
    if (entry.pageEnd && !locked.value) return history(entry.pageEnd)
    if (browsing.value) await change('latest')
    return
  }
  if (!locked.value && offset === undefined) {
    if (!returnToTask()) return
    return change(entry ? 'session' : 'new',entry)
  }
  const root = project.value
  const destination = entry || {key:crypto.randomUUID(),unsent:true,agent:agent.value}
  opening.value = true
  try {
    const end = offset ?? entry?.pageEnd
    const data = destination.unsent ? {turns:[],before:0} :
      await request('history',{agent:destination.agent,session:destination.key,before:end || undefined})
    if (root !== project.value) return
    if (!destination.unsent && data.session !== destination.key) throw Error('未找到该会话。')
    if (preview.value?.key !== destination.key) {
      if (!drafts.has(destination.key) && drafts.size >= 32) {
        if (preview.value) preparationError.value = '请先清理历史草稿。'
        else alert.value = '请先清理历史草稿。'
        return
      }
      if (preview.value) {
        if (!parkDraft()) return
      } else taskDraft = currentDraft()
      atCapacity.value = false
      const saved = drafts.get(destination.key)
      drafts.delete(destination.key)
      restoreDraft(saved)
      preview.value = { ...destination, pageEnd:undefined, customTitle:saved?.customTitle, retry:saved?.retry,
        title:saved?.customTitle || destination.title || '新对话' }
    }
    preview.value = { ...preview.value, turns:data.turns, before:data.before, earlier:!!end }
    preparationError.value = ''
    bottom(true)
  } catch (error) {
    if (preview.value) preparationError.value = errorText(error)
    else alert.value = errorText(error)
  } finally { opening.value = false }
}

function findInChat(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'f' ||
      !canNavigate.value || !project.value || wizard.value || editingTitle.value) return
  event.preventDefault()
  event.stopPropagation()
  if (!historyOpen.value) currentOnly.value = !!(preview.value ? !preview.value.unsent : session.value)
  historyOpen.value = true
  nextTick(() => panel.value?.querySelector('#agent-history input')?.select())
}

const clearMatch = () => CSS.highlights?.delete('chert-chat-match')
watch([session,preview,browsing,before,historyOpen,() => props.visible],clearMatch)

async function locate(hit) {
  if (locating.value) return
  locating.value = true
  try { await revealHit(hit) }
  finally { locating.value = false }
}

async function revealHit(hit) {
  const root = project.value
  await navigate(hit)
  const active = () => root === project.value && (preview.value?.key || session.value) === hit.key &&
    (preview.value?.agent || logAgent.value) === hit.agent
  if (!active()) return
  if (!(preview.value?.turns || turns.value).some(turn => turn.key === hit.turn)) {
    if (preview.value || locked.value) await navigate(hit,hit.position)
    else await history(hit.position)
  }
  await nextTick()
  if (!feed.value || !active()) return
  cancelAnimationFrame(scrollFrame)
  scrollFrame = 0
  const article = Array.from(feed.value.querySelectorAll('article[data-turn]')).find(row => row.dataset.turn === hit.turn)
  if (!article) return
  const selector = hit.role === '回复' ? '.timeline' : hit.role === '追加' ? '.instruction' : '.prompt-row .question'
  const term = hit.match.toLowerCase()
  if (hit.role === '回复' && !article.querySelector(selector)?.textContent.toLowerCase().includes(term)) {
    article.querySelector('.process-toggle[aria-expanded="false"]')?.click()
    await nextTick()
    if (!feed.value || !active()) return
  }
  const parts = article.querySelectorAll(selector)
  const ranges = []
  for (const part of parts) {
    const nodes = document.createTreeWalker(part,NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node && ranges.length < 100; node = nodes.nextNode()) {
      const text = node.data.toLowerCase()
      for (let offset = text.indexOf(term); offset >= 0 && ranges.length < 100; offset = text.indexOf(term,offset+term.length)) {
        if (offset+term.length > node.length) break
        const range = new Range()
        range.setStart(node,offset)
        range.setEnd(node,offset+term.length)
        ranges.push(range)
      }
    }
  }
  const first = ranges[0]
  if (first && CSS.highlights) CSS.highlights.set('chert-chat-match', new Highlight(...ranges))
  const target = first?.startContainer.parentElement || parts[0] || article
  target.scrollIntoView({block:'center',inline:'nearest'})
  if (first) feed.value.scrollTop += first.getBoundingClientRect().top - feed.value.getBoundingClientRect().top - feed.value.clientHeight / 2
  trackScroll()
}

async function fork(turn, index) {
  if (disabled.value || preview.value || !canNavigate.value) return
  const root = project.value
  const owner = logAgent.value
  const key = session.value
  let branch
  loading.value = true
  try {
    await disconnect()
    if (project.value !== root || key !== session.value) return
    const position = before.value + turns.value.slice(0,index + 1).filter(item => !item.unsaved).length
    branch = await request('forkSession',{agent:owner, session:key, before:position, turn:turn.key})
  } catch (error) {
    if (project.value === root) alert.value = errorText(error)
  } finally { loading.value = false }
  if (branch && project.value === root && key === session.value) await change('session',{...branch,agent:owner})
}

async function visit(target) {
  await starting
  if (!canNavigate.value) return
  if (target.root !== project.value) {
    if (locked.value) { alert.value = '请先完成当前工程的任务。'; return }
    if (!returnToTask()) return
    await change('project',target.root)
    if (project.value !== target.root) return
  }
  if ((target.requestId && target.requestId === lastRequestId) ||
      (target.key === session.value && target.agent === logAgent.value)) {
    if (!returnToTask()) return
    if (browsing.value) await change('latest')
    bottom(true)
  } else if (target.key) await navigate(target)
}

async function change(type, value) {
  if (disabled.value) return
  historyOpen.value = false
  const activeProject = project.value
  loading.value = true
  try {
    if (type === 'agent') {
      const settings = await request('preferences', {agent:value})
      if (activeProject !== project.value) return
      await disconnect()
      if (activeProject !== project.value) return
      agent.value = value
      access.value = settings.access
      if (!session.value) logAgent.value = value
      localStorage.setItem('chert.assistant', logAgent.value)
      alert.value = ''
      return
    }
    if (type === 'latest') { await history(undefined,true); return }
    if (type === 'session' && value.key === draftKey()) {
      if (browsing.value) await history(undefined,true)
      return
    }
    await disconnect()
    if (activeProject !== project.value) return
    if (type !== 'deleted' && !parkDraft()) return
    if (type === 'project') project.value = value
    const entry = type === 'session' ? value : null
    const saved = entry && drafts.get(entry.key)
    logAgent.value = entry?.agent || agent.value
    agent.value = saved?.agent || entry?.lastAgent || logAgent.value
    session.value = entry && !entry.unsent ? entry.key : ''
    unsentKey = entry?.unsent ? entry.key : crypto.randomUUID()
    sessionTitle.value = entry?.unsent ? saved?.customTitle || '' : entry?.title || ''
    pending.value = null
    lastRequestId = undefined
    turns.value = []
    before.value = 0
    browsing.value = false
    alert.value = ''
    fresh.value = type === 'new' || type === 'deleted' || !!entry?.unsent
    retry.value = null
    restoreDraft()
    const destination = project.value
    if (!fresh.value) await history(entry?.pageEnd,false,saved?.agent)
    else {
      const settings = await request('preferences')
      if (project.value !== destination) return
      access.value = settings.access
    }
    if (project.value !== destination || (entry && draftKey() !== entry.key)) return
    restoreParked()
  } catch (error) {
    alert.value = errorText(error)
  } finally {
    loading.value = false
    if (type !== 'agent') input.value?.focus()
  }
}

async function setAccess(value) {
  if (!ready.value || locked.value) return
  loading.value = true
  alert.value = ''
  try {
    const result = await request('setAccess', { access: value })
    if (!result.cancelled) {
      connected.value = ''
      access.value = result.access
    }
  } catch (error) { alert.value = errorText(error) }
  finally { loading.value = false }
}

async function connect(selected, refresh = false) {
  if (selected && selected !== agent.value) await change('agent', selected)
  if ((selected && selected !== agent.value) || !ready.value) return
  await nextTick()
  if (selected && !refresh && input.value?.hasModels) return
  if (!connected.value) await run('connect', undefined, refresh)
}

function receive(event) {
  if (event.root !== project.value) return
  if (event.type === 'reset') {
    connected.value = ''
    return
  }
  if (event.type === 'picture') {
    // A short turn's IPC result can overtake its last image event. Only attach it
    // to the matching request, including a turn that has just finished.
    const active = pending.value && event.requestId === pending.value.requestId && event.agent === agent.value
    const completed = !active && turns.value.findLast(turn => turn.requestId === event.requestId &&
      turn.agent === event.agent && turn.replyImages?.some(image => image.id === event.image.id))
    if (!active && !completed) return
    if (event.file) {
      generated.set(event.image.id,{file:event.file,session:completed?.session || session.value})
      while (generated.size > 12 || [...generated.values()].reduce((size,entry) => size + entry.file.data.length,0) > 16 * 1024 * 1024)
        generated.delete(generated.keys().next().value)
    }
    if (active) {
      pending.value.replyImages ??= []
      pending.value.replyImages.push(event.image)
    }
    bottom()
    return
  }
  if (event.agent !== agent.value || (event.requestId && event.requestId !== pending.value?.requestId)) return
  switch (event.type) {
    case 'steerReady': steering.value = event.enabled; break
    case 'ready': connected.value = event.version; break
    case 'activity':
      if (pending.value) Object.assign(pending.value, event.activity)
      bottom()
      break
    case 'text':
      if (pending.value) pending.value.text += event.text
      bottom()
      break
    case 'approval': approval.value = event.token ? event : null; break
    case 'warning': alert.value = event.text; break
    case 'quotaChanged': input.value?.scheduleUsage(); break
    case 'closed':
      connected.value = ''
      if (!stopping.value) alert.value = event.text
  }
}

function submit(content, attachments, immediate = false, build) {
  if (preview.value || !canCompose.value || connecting.value || stopping.value || input.value?.loading) return
  if (!build && (pendingNames.value.length || shortened.value)) {
    alert.value = shortened.value ? '请确认恢复的草稿内容。' : '草稿中的引用需要重新添加或确认跳过。'
    return
  }
  if (!build && retry.value?.missing.length && !attachments.length) {
    alert.value = '原附件已释放，请重新添加或选择仅用文字。'
    return
  }
  const item = { id: ++nextId, content, attachments, build }
  if (busy.value && immediate) {
    if (!pending.value || approval.value) { alert.value = '请先处理当前授权或等待助手就绪。'; return }
    if (steering.value && !attachments.length) return steer(item)
    decision.value = { type:'interrupt', item, turn:pending.value.localId }
    return
  }
  if (queue.value.length >= 12) { alert.value = '最多排队 12 条消息。'; return }
  if (switching.value && !busy.value) {
    editingExcerpt.value = false
    const clip = (text,limit) => text.length > limit ? text.slice(0,limit/2) + ' … ' + text.slice(-limit/2) : text
    handoff.value = turns.value.filter(turn => !turn.unsaved).slice(-4).map(turn => [
      '我 · ' + clip(turn.input,480),
      ...(turn.steers || []).map(text => '追加 · ' + text.slice(0,120)),
      names[turn.agent || logAgent.value] + ' · ' + clip(turn.text,900),
    ].join('\n')).join('\n\n').slice(-6000)
    decision.value = { type:'handoff', item }
    nextTick(() => {
      const excerpt = panel.value?.querySelector('.excerpt-body')
      if (excerpt) excerpt.scrollTop = excerpt.scrollHeight
      if (following.value) bottom()
    })
    return
  }
  deliver(item)
}

function clearComposer() {
  missing.value = []
  shortened.value = false
  draft.value = ''
  input.value?.clear()
  finishRetry()
}
function deliver(item) {
  if (!busy.value && !queue.value.length) return sendPrepared(item,!item.build)
  if (!item.build) clearComposer()
  queue.value = [...queue.value, item]
}

async function sendPrepared(item, composing = false, approved = []) {
  if (!ready.value) return
  const root = project.value
  if (item.build && props.iarProjects?.get(root)?.selected !== item.build.id) {
    paused.value = !!queue.value.length
    alert.value = '构建配置已切换，请重新发起编译。'
    return
  }
  if (item.attachments.some(file => file.source)) {
    loading.value = true
    try {
      const toCheck = item.attachments.map((file,index) => approved.includes(index) ? null : file)
      const changes = await changedReferences(toCheck, props.openDocument, path => request('reference',{path}))
      if (project.value !== root) return
      if (changes.length) {
        if (preview.value) {
          queue.value = [item,...queue.value]
          paused.value = true
          announce('队列已暂停')
          return
        }
        decision.value = { type:'references', item, composing, changes, approved }
        announce('待确认')
        return
      }
      checkAttachments(item.attachments,item.content)
    } catch (error) {
      if (project.value === root) {
        if (!composing) recover(item)
        paused.value = !!queue.value.length
        alert.value = errorText(error)
      }
      return
    } finally { if (project.value === root) loading.value = false }
  }
  if (composing) clearComposer()
  return run('send',item)
}

function confirmReferences(update) {
  const { item, composing, changes, approved } = decision.value
  const attachments = [...item.attachments]
  for (const {index,latest} of changes) {
    if (update) attachments[index] = { ...attachments[index], text:latest }
    else approved.push(index)
  }
  decision.value = null
  sendPrepared({ ...item, attachments },composing,approved)
}

function confirmHandoff(include) {
  const { item } = decision.value
  decision.value = null
  deliver({ ...item, handoff:include ? handoff.value.trim() : '' })
  handoff.value = ''
}

function cancelDecision() {
  if (decision.value?.type === 'references' && !decision.value.composing) {
    queue.value = [decision.value.item, ...queue.value]
    paused.value = true
  }
  handoff.value = ''
  decision.value = null
  nextTick(() => input.value?.focus())
}

async function steer(item) {
  const turn = pending.value
  delivering.value = true
  try {
    const result = await request('steer', { requestId:turn.requestId, input:item.content })
    if (!result?.delivered) throw Error('助手未确认追加，请检查回复。')
    if (pending.value === turn) turn.steers.push(item.content)
    if (queue.value.includes(item)) withdraw(item)
    else if (draft.value.trim() === item.content) { draft.value = ''; input.value?.clear() }
    alert.value = ''
  } catch (error) {
    if (queue.value.includes(item)) paused.value = true
    alert.value = errorText(error)
  }
  finally { delivering.value = false; nextTick(() => input.value?.focus()) }
}

function sendNow(item) {
  if (!queue.value.includes(item) || !canNavigate.value || approval.value || stopping.value) return
  if (!busy.value) {
    if (!ready.value || switching.value) return
    withdraw(item)
    return sendPrepared(item)
  }
  if (!pending.value) return
  if (steering.value && !item.attachments.length) return steer(item)
  decision.value = { type:'interrupt', item, queued:true, turn:pending.value.localId }
}

function deliverQueued() {
  const {item,queued} = decision.value
  cancelDecision()
  if (!queued) submit(item.content,item.attachments)
}

function interrupt() {
  const { item, turn } = decision.value
  cancelDecision()
  if (turn !== pending.value?.localId || stopping.value || approval.value) return
  interruptItem = item
  stop()
}

function withdraw(item, edit = false) {
  if (edit) {
    if (input.value?.loading || draft.value || input.value?.hasAttachments) {
      alert.value = '请先处理输入框里的草稿。'
      return
    }
    draft.value = item.content
    input.value?.restore(item.attachments, item.content)
  }
  queue.value = queue.value.filter(message => message !== item)
  if (!queue.value.length) paused.value = false
}

watch([ready, paused, queue, queueHeld], () => {
  if (!ready.value || paused.value || queueHeld.value || !queue.value.length) return
  if (switching.value) {
    paused.value = true
    alert.value = '请撤回排队消息，确认交接后再发送。'
    return
  }
  const [item, ...others] = queue.value
  queue.value = others
  sendPrepared(item)
}, {flush:'post'})

function recover(item) {
  if (item.build) return
  if (preview.value && !taskDraft.content && !taskDraft.attachments.length && !queue.value.length) {
    taskDraft = item
    return
  }
  if (!preview.value && !queue.value.length && !draft.value && !input.value?.hasAttachments && !input.value?.loading) {
    draft.value = item.content
    input.value?.restore(item.attachments, item.content, false)
  } else queue.value = [item, ...queue.value]
  paused.value = !!queue.value.length
}

async function run(action, item, refresh = false) {
  if (!ready.value) return
  const { content: message, attachments = [] } = item || {}
  const root = project.value
  let followUp
  let outcome = '已完成'
  steering.value = false
  connecting.value = action === 'connect'
  busy.value = true
  alert.value = ''
  try {
    if (action === 'disconnect') return await disconnect()
    if (action === 'send') {
      previousState.value = ''
      sendingFiles.value = attachments
      pending.value = { localId:item.id, build:!!item.build, startedAt:performance.now(), requestId:crypto.randomUUID(), agent:agent.value, steers:[], input:message, attachments:attachments.map(entry => entry.name),
        offsets:attachments.map(entry => entry.offset ?? null), text:'' }
      lastRequestId = pending.value.requestId
      bottom(true)
    }
    const result = await request(action, {
      build:item?.build,
      requestId:pending.value?.requestId, logAgent:logAgent.value, handoff:item?.handoff,
      fresh: fresh.value, revision: turns.value.at(-1)?.key ?? '',
      title: !session.value && sessionTitle.value ? sessionTitle.value : undefined,
      access: access.value, ...(!refresh && input.value?.selection()),
      input: action === 'send' ? message : undefined,
      attachments:attachments.map(({source, ...file}) => file),
    })
    if (project.value !== root || (item && pending.value?.localId !== item.id)) return
    if (!result.connected) connected.value = ''
    if (result.cancelled) {
      outcome = '已取消'
      if (item) recover(item)
      paused.value = !!queue.value.length
      return
    }
    if (result.catalog) input.value?.remember(result.catalog)
    else if (result.model) input.value?.remember({model:result.model, models:[]})
    if (result.reselect) {
      outcome = '需要重选模型'
      if (item) recover(item)
      alert.value = '上次选择的模型或参数已不可用，请重新选择。消息尚未发送。'
      return
    }
    if (action === 'send') {
      if (result.interrupted) {
        outcome = '任务中断'
        paused.value = !!queue.value.length
        alert.value = ''
      } else if (result.stopped || stopping.value) {
        outcome = '已停止'
        paused.value = !!queue.value.length
      }
      if (interruptItem && result.stopped && !result.interrupted) followUp = interruptItem
      if (result.key && attachments.length) {
        snapshots.set(result.key, { attachments, session:result.session, size:draftSize(item) })
        while (snapshots.size > 8 || [...snapshots.values()].reduce((sum,s) => sum + s.size,0) > 12 * 1024 * 1024)
          snapshots.delete(snapshots.keys().next().value)
      }
      input.value?.scheduleUsage()
      const { catalog, ...summary } = result
      if (result.title) sessionTitle.value = result.title
      session.value = result.session || session.value
      if (session.value) localStorage.setItem('chert.assistant', logAgent.value)
      for (const image of result.replyImages || []) {
        const entry = generated.get(image.id)
        if (entry) entry.session = result.session
      }
      const turn = { ...pending.value, ...summary, steps:pending.value.steps ?? result.steps,
        duration:result.duration ?? performance.now() - pending.value.startedAt,
        changes:result.changes?.map(file => file.added == null && file.removed == null ? file :
          { ...pending.value.changes?.find(item => item.path === file.path), ...file }) ?? pending.value.changes }
      pending.value = null
      turns.value = [...turns.value, turn]
      if (!props.visible && outcome === '已完成' && (turn.text?.trim() || turn.changes?.length || turn.replyImages?.length)) emit('finished',root)
      if (turns.value.length > 50 || turns.value.reduce((sum, item) => sum + item.text.length, 0) > 1024 * 1024)
        await history()
      fresh.value = false
    }
  } catch (error) {
    if (root !== project.value) return
    connected.value = ''
    if (pending.value?.text || pending.value?.replyImages?.length || pending.value?.steps?.length || pending.value?.changes?.length) {
      if (turns.value.length >= 50 && !turns.value[0].unsaved) before.value++
      turns.value = [...turns.value.slice(-49), { ...pending.value, duration:performance.now() - pending.value.startedAt,
        stopped:true, unsaved:true, key:previousTurn.value?.key || '' }]
    } else if (item && !stopping.value) recover(item)
    paused.value = !!queue.value.length
    outcome = stopping.value ? '已停止' : '任务失败'
    alert.value = stopping.value ? '已停止' : errorText(error)
  } finally {
    pending.value = null
    sendingFiles.value = undefined
    steering.value = false
    interruptItem = undefined
    if (decision.value?.type === 'interrupt') {
      cancelDecision()
      paused.value = !!queue.value.length
    }
    approval.value = null
    stopping.value = false
    busy.value = false
    connecting.value = false
    if (followUp && project.value === root && ready.value) {
      if (queue.value.includes(followUp)) withdraw(followUp)
      else if (draft.value.trim() === followUp.content.trim()) {
        draft.value = ''
        input.value?.clear()
      }
      sendPrepared(followUp)
    } else if (root === project.value && (!queue.value.length || paused.value || queueHeld.value)) {
      if (item) announce(queue.value.length ? '队列已暂停' : outcome)
      if (!props.visible) await releaseConnection()
    }
    bottom()
  }
}

async function answer(allow) {
  const token = approval.value?.token
  if (!token) return
  try { await request('decide', { token, allow }) }
  catch (error) { alert.value = errorText(error) }
}

async function stop() {
  if (!busy.value || stopping.value) return
  stopping.value = true
  paused.value = !!queue.value.length
  try { await request('stop') }
  catch (error) {
    interruptItem = undefined
    stopping.value = false
    alert.value = errorText(error)
  }
}

async function releaseConnection() {
  if (!connected.value) return
  loading.value = true
  try { await disconnect() }
  catch (error) { alert.value = errorText(error); announce('任务失败') }
  finally { loading.value = false }
}

function prepareRelease() {
  if (props.visible || !canNavigate.value || locked.value || preview.value || connected.value) return false
  return parkForTrust()
}

async function hide() {
  if (!canNavigate.value) return
  if (!returnToTask()) return
  if (!busy.value) await releaseConnection()
  if (connected.value && !taskState.value) return
  // Reuse only a small, idle page during the panel's existing release delay.
  // Media observers and active turns must still unmount as soon as the panel is hidden.
  if (!locked.value && !browsing.value && !pending.value && turns.value.length && feed.value &&
      !feed.value.querySelector('.reply-image, img:not([data-provider])') &&
      feed.value.textContent.length <= 64 * 1024) parkedPage.value = turns.value
  emit('hide')
}
function markReviewed(key, file) {
  turns.value = turns.value.map(turn => turn.key !== key ? turn : { ...turn,
    changes: turn.changes?.map(change => change.path === file.path ? { ...change, review:file.state } : change) })
}
function review(turn, file) {
  const changes = file.observed ? turn.otherChanges : turn.changes
  emit('review', { root:project.value, agent:preview.value?.agent || logAgent.value, session:turn.session || preview.value?.key || session.value, turn:turn.key, path:file.path,
    files:changes.filter(change => change.review).map(({ path, added, removed }) => ({ path, added, removed })) })
}
function parkForTrust() {
  if (!returnToTask() || !parkDraft()) return false
  props.cache.resume = { root:project.value, key:draftKey(), session:session.value, agent:agent.value,
    logAgent:logAgent.value, fresh:fresh.value, title:sessionTitle.value, alert:alert.value }
  return true
}
defineExpose({ hide, markReviewed, prepareRelease, visit, activeDrafts, currentProject: () => project.value, parkForTrust })

watch([() => props.reference, () => props.visible, restoring, wizard, input, loading, savingTitle, () => input.value?.loading], async () => {
  const reference = props.reference
  if (restoring.value || props.cache.resume || !reference || !props.visible || wizard.value || !input.value || loading.value || savingTitle.value || input.value.loading) return
  emit('referenced')
  if (!props.roots.includes(reference.project)) { alert.value = '引用的工程已关闭。'; return }
  if (project.value !== reference.project) {
    if (locked.value || preview.value) { alert.value = '当前草稿属于其他工程，请先处理草稿。'; return }
    await change('project', reference.project)
    await nextTick()
  }
  if (project.value === reference.project && canCompose.value && !opening.value) input.value?.addReferences(reference.items)
  else alert.value = '请先返回当前工程的最近对话。'
}, { flush: 'post', immediate: true })

function suspend() {
  picture.value = null
  historyOpen.value = false
  editingTitle.value = false
  cancelAnimationFrame(scrollFrame)
  scrollFrame = 0
  observer?.disconnect()
  if (!taskState.value) {
    dispose?.()
    dispose = undefined
  }
}

async function show() {
  dispose ??= api.onAssistantEvent(receive)
  const body = panel.value.parentElement
  observer ??= new ResizeObserver(measure)
  observer.observe(body)
  const sidebar = body.querySelector('.side')
  if (sidebar) observer.observe(sidebar)
  observer.observe(body.querySelector('main'))
  measure()
  if (localStorage.getItem('chert.assistant.setup') === '1' && !configured.value) {
    configured.value = true
    wizard.value = false
    agent.value = localStorage.getItem('chert.assistant') || agent.value
    logAgent.value = agent.value
  }
  const previous = props.cache.resume
  props.cache.resume = null
  if (previous && props.roots.includes(previous.root)) {
    restoring.value = true
    project.value = previous.root
    agent.value = previous.agent
    logAgent.value = previous.logAgent
    session.value = previous.session
    sessionTitle.value = previous.title
    unsentKey = previous.key
    fresh.value = previous.fresh
    await nextTick()
    restoreParked()
    await nextTick()
    restoring.value = false
  }
  if (!taskState.value && !wizard.value && !loading.value) {
    if (!fresh.value && !alert.value) await history(undefined,true)
    else if (previous) {
      try { access.value = (await request('preferences')).access }
      catch (error) { alert.value = errorText(error) }
    }
  }
  parkedPage.value = null
  if (previous?.alert && !alert.value) alert.value = previous.alert
  bottom(true)
  if (props.visible) input.value?.focus()
}

watch(() => props.roots, roots => {
  if (project.value && roots.includes(project.value)) return
  parkedPage.value = null
  snapshots.clear()
  generated.clear()
  picture.value = null
  preview.value = null
  taskDraft = null
  atCapacity.value = false
  queueHeld.value = false
  lastRequestId = undefined
  decision.value = retry.value = null
  missing.value = []
  shortened.value = false
  handoff.value = ''
  interruptItem = undefined
  input.value?.clear()
  logAgent.value = agent.value
  unsentKey = crypto.randomUUID()
  generation++
  pending.value = approval.value = null
  queue.value = []
  paused.value = false
  loading.value = false
  connected.value = ''
  project.value = props.initialProject
  session.value = ''
  sessionTitle.value = ''
  editingTitle.value = false
  historyOpen.value = false
  draft.value = ''
  turns.value = []
  fresh.value = browsing.value = false
  before.value = 0
  alert.value = ''
  history()
})
watch(() => props.visible, visible => {
  if (visible) starting = show()
  else suspend()
}, { flush:'post' })
onMounted(() => { if (props.visible) starting = show() })
onBeforeUnmount(() => {
  clearMatch()
  suspend()
  dispose?.()
})
</script>

<template>
  <PaneDivider v-show="visible" class="agent-divider" controls="assistant-panel" label="调整助手宽度" reverse
    :minimum="minimum" :maximum="maximum" :value="width" @resize="resize" @reset="resize(360)" />
  <dialog v-if="visible && picture" ref="pictureDialog" class="picture-viewer" aria-label="图片预览"
    @click.self="pictureDialog.close()" @close="picture=null" @keydown.stop>
    <button autofocus aria-label="关闭附件预览" title="关闭 (Esc)" @click="pictureDialog.close()"><X/></button>
    <img :src="'data:' + picture.mimeType + ';base64,' + picture.data" :alt="picture.name"
      :style="pictureSize && {'--ratio':pictureSize.width / pictureSize.height}" @load="measurePicture">
    <div><span>{{ picture.name }}</span><small v-if="pictureSize">{{ pictureSize.width }} × {{ pictureSize.height }}</small></div>
  </dialog>
  <aside @wheel.capture="zoomChat" @keydown="findInChat" :class="{ parked: !visible }" :inert="!visible" ref="panel" id="assistant-panel" :data-busy="busy" :data-steering="steering" aria-label="助手面板" :style="{ width: width + 'px', '--chat-size': chatFont + 'px' }">
    <div class="heading">
      <AgentIcon :size="17" />
      <form v-if="editingTitle" class="title-editor" @submit.prevent="saveTitle"
        @keydown.esc.prevent.stop="closeTitle()"
        @focusout="!$event.currentTarget.contains($event.relatedTarget) && closeTitle(false)">
        <input ref="titleInput" v-model="titleDraft" aria-label="当前会话名称" placeholder="会话名称"
          :readonly="savingTitle" maxlength="80" autocomplete="off"/>
        <button type="submit" title="保存名称" aria-label="保存当前会话名称" :disabled="!titleDraft.trim() || savingTitle" @mousedown.prevent><Check/></button>
        <button type="button" title="取消" aria-label="取消修改会话名称" :disabled="savingTitle" @mousedown.prevent @click="closeTitle()"><X/></button>
      </form>
      <template v-else>
        <strong v-if="wizard || !project">{{ wizard && configured ? '助手设置' : 'Chert Agent' }}</strong>
        <button v-else ref="titleButton" class="conversation-title" aria-label="重命名当前会话" :title="preview?.title || displayTitle + ' · 重命名'"
          :disabled="disabled || !!preview" @click="editTitle"><strong>{{ preview?.title || displayTitle }}</strong><Pencil/></button>
        <button v-if="!wizard" :disabled="disabled || !!preview" title="助手设置" aria-label="助手设置" @click="setup"><Settings2/></button>
        <button v-if="!wizard" ref="historyButton" title="历史会话" aria-label="历史会话" :disabled="!canNavigate || !project"
          aria-controls="agent-history" :aria-expanded="historyOpen" @click="currentOnly=false; historyOpen=!historyOpen"><History /></button>
        <button v-if="!wizard" title="新建对话" aria-label="新建对话" :disabled="!canNavigate || !project"
          @click="navigate()"><Plus /></button>
        <button aria-label="关闭助手" :disabled="!canNavigate" :title="taskState ? '收起助手，任务保留' : '关闭助手'" @click="hide"><X /></button>
      </template>
    </div>
    <AssistantSetup v-if="wizard" :agent="agent" :configured="configured" v-model:font-size="chatFont"
      v-model:fold-process="foldProcess" :access="access" :can-set-access="ready && !locked" :access-error="alert" @access="setAccess"
      @finish="finishSetup" @cancel="wizard=false" @cli-changed="connected=''"/>
    <template v-else>
    <AssistantHistory v-if="historyOpen && canNavigate" :read-only="locked || !!preview" :key="project" :agent="preview?.agent || logAgent" :session="preview ? (preview.unsent ? '' : preview.key) : session"
      :unread="unread" :task="{state:taskState,agent:logAgent,key:session}" :current-only="currentOnly" :drafts="listDrafts()" :request="request"
      @renamed="sessionTitle=$event"
      @choose="$event.turn ? locate($event) : navigate($event)" @close="historyOpen=false; historyButton?.focus()"
      @deleted="deleted" />
    <div v-if="preview" class="task-return">
      <button title="返回原会话" aria-label="返回原会话" :disabled="!canNavigate" @click="returnToTask">
        <ArrowLeft/><b>{{ taskState || previousState || '返回' }}</b><span>{{ displayTitle }}</span>
      </button>
      <button v-if="!taskState && preview.key !== session" :disabled="!canNavigate" @click="navigate(preview)">继续此对话<ChevronRight/></button>
    </div>
    <button v-if="preview ? preview.earlier : browsing" class="return-latest" :disabled="preview ? opening : disabled"
      @click="preview ? navigate(preview,0) : change('latest')"><ArrowDown/>返回最近对话</button>
    <div v-if="visible || reuseFeed" ref="feed" class="thread" role="log" aria-label="助手对话"
      :inert="reuseFeed && loading"
      @scroll="trackScroll">
      <template v-if="preview">
        <button v-if="preview.before" class="earlier" :disabled="opening" @click="navigate(preview,preview.before)">查看更早的消息</button>
        <div v-if="!preview.turns.length" class="empty"><AgentIcon :size="26"/></div>
        <AssistantReply :fold-process="foldProcess" v-for="turn in preview.turns" :key="turn.key" :turn="turn" :agent="turn.agent || preview.agent"
          :pictures="snapshots.get(turn.key)?.attachments" :generated="generated" @picture="viewPicture"
          :project="project" :editable="false" @open-file="reveal" @review="file => review(turn,file)" @error="preparationError=$event"/>
      </template>
      <template v-else>
      <button v-if="before" class="earlier" :disabled="disabled" @click="history(before)">查看更早的消息</button>
      <div v-if="!turns.length && !pending && !loading" class="empty">
        <AgentIcon :size="26" />
        <span>今天，我们一起构建什么？</span>
        <button v-if="!project" @click="emit('open-project')">打开工程</button>
      </div>
      <AssistantReply :fold-process="foldProcess" v-for="(turn,index) in displayed" :key="turn.localId || turn.key || index" :turn="turn" :agent="turn.agent || logAgent"
        :pictures="turn === pending ? sendingFiles : snapshots.get(turn.key)?.attachments" :generated="generated" @picture="viewPicture" @resize="bottom()"
        :editable="reuseFeed || !disabled" @fork="fork(turn,index)" @retry="mode => editMessage(turn,mode)"
        :project="project" :live="turn === pending" @open-file="reveal" @review="file => review(turn, file)" @error="alert=$event"/>
      </template>
    </div>
    <div v-if="!following && !(preview ? preview.earlier : browsing)" class="latest">
      <button aria-label="跳到最新消息" title="跳到最新消息" @click="bottom(true)"><ArrowDown/></button>
    </div>
    <div v-if="stopping" class="status" role="status">正在停止…</div>
    <div v-if="approval && (!preview || atCapacity)" class="permission">
      <strong><ShieldCheck :size="16" /><template v-if="preview">{{ displayTitle }} · </template>允许这次操作？</strong>
      <pre>{{ approval.details }}</pre>
      <div><button @click="answer(false)">拒绝</button><button class="once" @click="answer(true)"><Check />仅本次允许</button></div>
    </div>
    <AssistantQueue v-if="queue.length && !preview" v-model="queue" v-model:paused="paused" :running="busy"
      :blocked="!!decision || delivering || stopping || loading || !!input?.loading || !!approval"
      @hold="queueHeld=$event" @now="sendNow" @withdraw="withdraw" @inspect="input?.inspect($event)" @error="alert=$event" />
    </template>
    <div v-if="!preview && !decision && !wizard && (shortened || pendingNames.length)" class="resend restored" role="status">
      <History/>
      <template v-if="shortened">
        <span>草稿过长，仅恢复前 32768 字</span>
        <button @click="shortened=false">已核对</button>
      </template>
      <template v-else>
        <span :title="pendingNames.join('、')">待重新添加 · {{ pendingNames.join('、') }}</span>
        <button @click="missing=[];alert=''">{{ input?.hasAttachments || !draft.trim() ? '忽略' : '仅用文字' }}</button>
      </template>
    </div>
    <div v-if="!preview && !decision && !wizard && !busy && (retry || (switching && previousAgent !== agent))" class="resend">
      <template v-if="retry">
        <Pencil/><span :title="retry.missing.join('、')">{{ retry.missing.length ? '需重新添加 · ' + retry.missing.join('、') : retry.mode === 'edit' ? '编辑并重发 · 保留原消息' : '重新生成 · 可切换模型' }}</span>
        <button v-if="retry.missing.length" @click="retry={...retry,missing:[]}">仅用文字</button>
        <button aria-label="取消重发" title="取消重发" @click="finishRetry"><X/></button>
      </template>
      <template v-else>
        <img :data-provider="agent" :src="logos[agent]" alt=""><span>下一条交给 {{ names[agent] }}</span>
        <button :disabled="disabled" @click="change('agent',previousAgent)">撤销切换</button>
      </template>
    </div>
    <AssistantComposer @picture="viewPicture" :confirming="!!decision" :reviewing-queue="decision?.type === 'references' && !decision.composing" @cancel-decision="cancelDecision" :conversation="!!session" v-if="project && configured" v-show="!wizard" ref="input" v-model="draft" :document="document" :editor-state="editorState" :open-document="openDocument" :connecting="connecting" :project="project" :agent="agent"
      :preparing="!!preview" :visible="visible && !wizard" :context="context" :browsing="browsing" :busy="busy" :ready="canCompose && !opening && !restoring" :locked="locked || !!preview" :stopping="stopping"
      :access="access" @access="setAccess" :connected="preview ? '' : connected" :connect="connect" :folders="folders" @send="submit"
      @disconnect="run('disconnect')" @project="change('project', $event)"
      @stop="stop" @setup="setup" @error="preview ? preparationError=$event : alert=$event">
      <template v-if="decision" #confirmation>
        <div class="handover">
          <div class="handover-heading">
            <template v-if="decision.type === 'references'"><FileSearch :size="15"/><strong>引用已变化</strong></template>
            <template v-else>
              <img :data-provider="agent" :src="logos[agent]" alt="">
              <strong>{{ decision.type === 'handoff' ? '发送给 ' + names[agent] : '停止后发送？' }}</strong>
            </template>
            <button aria-label="取消发送" title="取消" @click="cancelDecision"><X/></button>
          </div>
          <div v-if="decision.type === 'references'" class="reference-changes">
            <p v-if="!decision.composing" class="queued-message">排队消息 · {{ decision.item.content || '仅附件' }}</p>
            <details v-for="change in decision.changes" :key="change.index" open>
              <summary :title="change.name"><ChevronRight/>{{ referenceLabel(change.name) }}<small v-if="change.name.includes('/')">{{ change.name.slice(0,change.name.lastIndexOf('/')) }}</small></summary>
              <small v-if="change.reason">{{ change.reason }}</small>
              <pre v-else aria-label="引用差异"><span v-for="(line,index) in change.diff.split('\n')" :key="index"
                :class="line.startsWith('-') ? 'old' : line.startsWith('+') ? 'new' : ''">{{ line }}</span></pre>
            </details>
          </div>
          <div v-else-if="decision.type === 'handoff'" class="excerpt">
            <div class="excerpt-heading">
              <History/>{{ previousTurn?.branch ? '分支摘录' : '最近对话摘录' }}
              <button :aria-pressed="editingExcerpt" @click="toggleExcerpt">
                <Check v-if="editingExcerpt"/><Pencil v-else/>{{ editingExcerpt ? '完成' : '编辑' }}
              </button>
            </div>
            <textarea v-if="editingExcerpt" ref="excerptEditor" v-model="handoff" aria-label="交接内容" maxlength="6000" spellcheck="false"/>
            <div v-else class="excerpt-body" tabindex="0">{{ handoff.replace(/\*\*([^*\n]+)\*\*/g,'$1') || '未添加摘录' }}</div>
          </div>
          <p v-else>{{ decision.item.attachments.length ? '带附件的消息需要新一轮回复。' : '当前回合暂不支持直接追加。' }}</p>
        </div>
      </template>
      <template v-if="decision" #actions>
        <div class="send-options">
          <template v-if="decision.type === 'references'">
            <button @click="confirmReferences(false)">保留原文发送</button>
            <button v-if="decision.changes.every(change => change.latest)" class="primary" @click="confirmReferences(true)">更新并发送</button>
            <button v-else class="primary" @click="cancelDecision">{{ decision.composing ? '返回修改' : '暂停队列' }}</button>
          </template>
          <template v-else-if="decision.type === 'handoff'">
            <button @click="confirmHandoff(false)">仅发本条</button>
            <button class="primary" :disabled="!handoff.trim()" @click="confirmHandoff(true)">附带摘录发送</button>
          </template>
          <template v-else>
            <button @click="deliverQueued">{{ decision.queued ? '保留排队' : '排队发送' }}</button>
            <button class="primary" :disabled="!!approval" @click="interrupt">停止并发送</button>
          </template>
        </div>
      </template>
      <template #notice>
        <AssistantActions v-if="iarProjects?.get(project)?.targets.length && !preview && !decision && visible && !wizard"
          :key="project" :root="project" :iar="iarProjects.get(project)" :request="request"
          :disabled="!canCompose || opening || restoring || connecting || stopping || !!input?.loading || historyOpen"
          :building="!!pending?.build" :queued="queue.some(item => item.build)"
          @select-iar="emit('select-iar',project,$event)"
          @build="(content,build) => submit(content,[],false,build)" @error="alert=$event"/>
        <div v-if="preview && preparationError" role="alert" class="error">
          {{ preparationError }}<button aria-label="关闭提示" @click="preparationError=''"><X/></button>
        </div>
        <div v-else-if="!preview && alert" role="alert" class="error">
          <CircleAlert :size="15" aria-hidden="true" />
          <div class="error-content">
            <div class="error-message" :class="{ expanded:expandedError }">{{ alert }}</div>
            <button v-if="alert.length > 96 || alert.includes('\n')" class="error-action" :aria-expanded="expandedError"
              @click="expandedError=!expandedError">{{ expandedError ? '收起' : '展开详情' }}</button>
            <button v-if="needsSetup" class="error-action" :disabled="disabled" @click="setup">打开助手设置</button>
          </div>
          <button class="dismiss" aria-label="关闭提示" title="关闭提示" @click="alert=''"><X/></button>
        </div>
      </template>
    </AssistantComposer>
  </aside>
</template>

<style>
#assistant-panel img[data-provider="trae"] { border-radius:22%; }
html[data-theme="dark"] #assistant-panel img[data-provider="kimi"] { content:url('./kimi-dark.svg'); }
::highlight(chert-chat-match) { background-color:light-dark(#ffe5a2,#765622); color:var(--title); }
</style>

<style scoped>
.picture-viewer {
  position:fixed; inset:0; width:100vw; height:100vh; max-width:none; max-height:none;
  border:0; margin:0; padding:54px 36px 62px; background:transparent; color:#fff;
  overflow:hidden; -webkit-app-region:no-drag;
}
.picture-viewer[open] { display:grid; place-items:center; grid-template:minmax(0,1fr) / minmax(0,1fr); }
.picture-viewer::backdrop { background:rgb(8 12 18 / 62%); backdrop-filter:blur(14px) saturate(.75); }
.picture-viewer img {
  width:min(100%, calc((100vh - 116px) * var(--ratio, 1))); max-height:100%; object-fit:contain;
  box-shadow:0 12px 44px #0003; border-radius:4px;
}
.picture-viewer > button {
  position:absolute; right:18px; top:14px; width:32px; height:32px; padding:0;
  border-radius:50%; color:inherit; background:#ffffff15; justify-content:center;
}
.picture-viewer > button:hover { background:#ffffff29; color:inherit; }
.picture-viewer > button svg { width:18px; height:18px; }
.picture-viewer > div {
  position:absolute; bottom:22px; max-width:90%; display:flex; align-items:baseline;
  gap:12px; font-size:13px; white-space:nowrap; text-shadow:0 1px 4px #0005;
}
.picture-viewer span { overflow:hidden; text-overflow:ellipsis; }
.picture-viewer small { font-size:12px; color:#fffc; }
#assistant-panel {
  --agent-bubble: light-dark(color-mix(in srgb, var(--panel), black 4%), color-mix(in srgb, var(--panel), var(--text) 10%));
  --agent-chip: light-dark(var(--panel), color-mix(in srgb, var(--panel), var(--text) 6%));
  --hover: color-mix(in srgb, var(--text) 7%, transparent);
  --selected: color-mix(in srgb, var(--text) 12%, transparent);
  position: relative;
  container-type: size;
  display: flex;
  flex-direction: column;
  flex: none;
  min-height: 0;
  overflow: hidden;
  background: light-dark(var(--surface), var(--panel));
  border-left: 1px solid var(--line);
  color: var(--text);
  font-size: 13px;
}
#assistant-panel.parked {
  position: fixed;
  content-visibility: hidden;
  visibility: hidden;
  pointer-events: none;
  height: calc(100% - 64px);
}
:global(.body.sidebar-right #assistant-panel) { order: -2; }
:global(.body.sidebar-right .agent-divider) { order: -1; }
.heading, button, .permission > div, .permission strong, .status, .error {
  display: flex;
  align-items: center;
  gap: 6px;
}
button {
  flex: none;
  justify-content: center;
  padding: 6px;
  border-radius: 6px;
  color: var(--muted);
}
button:disabled { opacity: .5; cursor: default; }
button:hover:not(:disabled) { color: var(--accent-text); background: var(--hover); }
button :deep(svg) { width: 15px; height: 15px; }
.heading {
  flex: 0 0 39px;
  padding: 0 8px 0 14px;
  color: var(--title);
  border-bottom: 1px solid var(--fine);
}
.task-return { display:flex; margin:6px 10px 0; background:var(--agent-chip); border-radius:8px; }
.task-return button { font-size:12px; }
.task-return button:first-child { flex:1; min-width:0; justify-content:start; }
.task-return b { color:var(--title); font-weight:500; flex:none; }
.task-return span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.latest { height:0; flex:none; position:relative; display:flex; justify-content:center; z-index:1; }
.latest button { position:absolute; bottom:8px; background:var(--canvas); color:var(--title); border-radius:50%; border:1px solid var(--fine); box-shadow:0 2px 8px #0002; }
.handover { margin:0 0 7px; }
.reference-changes { font-size:12px; max-height:min(200px,28cqh); overflow:auto; overscroll-behavior:contain; }
.reference-changes details { margin-bottom:4px; border-radius:8px; background:var(--agent-chip); overflow:hidden; }
.reference-changes summary { display:flex; align-items:center; padding:6px 9px; gap:5px; cursor:pointer; overflow-wrap:anywhere; }
.reference-changes summary svg { width:13px; height:13px; flex:none; }
.reference-changes summary small { min-width:0; padding:0; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.reference-changes details[open] summary svg { transform:rotate(90deg); }
.reference-changes > details > small { display:block; padding:0 10px 8px; color:var(--muted); font:inherit; }
.reference-changes pre { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.65 'JetBrains Mono',Consolas,monospace; user-select:text; }
.reference-changes pre span { display:block; padding:1px 10px; }
.reference-changes .new { background:rgba(30,180,99,.13); }
.reference-changes .old { background:rgba(225,62,80,.13); }
.queued-message { margin:2px 0 7px; white-space:pre-wrap; overflow-wrap:anywhere; }
.handover-heading,.excerpt-heading,.send-options,.resend { display:flex; align-items:center; gap:7px; }
.handover-heading { color:var(--title); padding:0 0 6px 3px; font-size:13px; }
.handover img,.resend img { width:16px; height:16px; }
.handover button { margin-left:auto; padding:4px; gap:4px; }
.handover p,.resend { color:var(--muted); font-size:12px; }
.excerpt { padding:5px 10px 9px; border-radius:9px; background:var(--panel); }
.excerpt-heading { font-size:11.5px; color:var(--muted); margin-bottom:3px; }
.excerpt-heading :deep(svg) { width:13px; height:13px; }
.excerpt-heading button { font-size:11.5px; }
.excerpt textarea,.excerpt-body { display:block; width:100%; border:0; resize:none; padding:0; background:transparent; color:var(--text); font:inherit; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; overflow:auto; overscroll-behavior:contain; max-height:min(112px,15cqh); }
.excerpt textarea { field-sizing:content; min-height:64px; max-height:min(184px,25cqh); outline:none; }
.excerpt:focus-within { box-shadow:0 0 0 1px var(--line); }
.send-options { justify-content:flex-end; flex-wrap:wrap; margin-top:6px; }
.send-options button { font-size:12px; border-radius:8px; padding:6px 10px; }
.send-options .primary { color:var(--action-color); background:var(--action-background); }
.send-options .primary:hover:not(:disabled) { color:var(--action-color); background:var(--action-background-hover); }
.resend { padding:0 15px; }
.resend span { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.resend button { color:var(--accent-text); }
.resend.restored { padding-block:4px; }
.resend.restored span { white-space:normal; max-height:58px; overflow:auto; overflow-wrap:anywhere; }
.resend :deep(svg) { width:14px; height:14px; }
.heading > strong { margin-right: auto; }
.heading > svg { color:var(--muted); }
#assistant-panel :deep(.agent-reference) {
  display:inline-flex; vertical-align:baseline; align-items:baseline;
  margin:0 2px; max-width:calc(100% - 4px); font-size:calc(var(--chat-size) - 1px); line-height:1.42; font-weight:500;
  color:var(--text);
  background:var(--agent-chip);
  border:1px solid var(--fine);
  border-radius:.55em;
}
/* The Latin x-height sits below the CJK visual centre. Keep the hit area and close icon on the original line. */
#assistant-panel :deep(.agent-reference .reference-label) {
  display:block; min-width:0; position:relative; bottom:.12em;
}
.heading .conversation-title { min-width:0; flex:1; justify-content:start; padding:4px 5px; margin-left:-3px; color:var(--title); }
.heading .conversation-title:disabled { opacity:1; }
.conversation-title strong { text-align:left; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.heading .conversation-title svg { width:12px; height:12px; color:var(--muted); visibility:hidden; }
.heading .conversation-title:is(:hover,:focus-visible):enabled svg { visibility:visible; }
.title-editor { display:flex; align-items:center; flex:1; min-width:0; gap:3px; }
.title-editor input { font:inherit; color:var(--title); min-width:0; flex:1; padding:4px 7px; height:28px; border-radius:6px; }
.title-editor input:focus { box-shadow:none; }
.title-editor button[type=submit] { color:var(--accent-text); }
.permission strong svg { color: var(--accent-text); }
.thread {
  font-size: var(--chat-size);
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 30px;
  overflow: auto;
  padding: 14px 15px 4px;
  user-select: text;
  overflow-anchor: none;
  scrollbar-gutter: stable;
}
.thread > * { flex: none; }
/* Keep the tail measurable for follow mode. Let the browser anchor older messages as they enter view. */
.thread:has(> article:nth-of-type(9)) { overflow-anchor: auto; }
.thread > article:nth-last-of-type(n + 9) {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 12em;
}
.return-latest { align-self:center; margin:6px 0 0; padding:5px 11px; font-size:12px; background:var(--agent-chip); border-radius:14px; }
.earlier { align-self: center; margin-bottom: 14px; color: var(--muted); font-size: 12px; }
.empty { margin: auto 0; padding-bottom: 20px; display: grid; justify-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
.empty button { border: 1px solid var(--fine); background: var(--panel); color: var(--text); padding: 7px 12px; }
.empty > svg { margin-bottom: 7px; }
.empty > span { font-size: 15px; font-weight: 500; line-height: 1.5; text-align: center; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; }
.status { display: block; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; color: var(--muted); margin: 6px 16px 0; font-size: 12px; }
.error {
  margin:0 0 8px; padding:7px 7px 7px 10px; gap:8px; align-items:flex-start;
  border-radius:10px; border:1px solid color-mix(in srgb,var(--diagnostic-error) 18%,var(--fine));
  background:color-mix(in srgb,var(--diagnostic-error) 5%,var(--canvas));
  color:var(--text); font-size:12px; line-height:20px;
}
.error > svg { color:var(--diagnostic-error); margin-top:3px; }
.error-content { flex:1; min-width:0; user-select:text; }
.error-message { white-space:pre-wrap; overflow-wrap:anywhere; max-height:min(20cqh,140px); overflow:auto; }
.error-message:not(.expanded):has(+ button[aria-expanded]) { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; overflow:hidden; }
.error .dismiss { padding:3px; }
.error .error-action { display:inline-flex; padding:0 2px; margin:3px 8px 0 -2px; color:var(--accent-text); font-size:12px; }
.permission { background: var(--canvas); border: 1px solid var(--line); border-radius: 11px; margin: 10px 11px 12px; padding: 10px; }
.permission .once { background: var(--action-background); color: var(--action-color); border-radius: 7px; }
.permission .once:hover { color: var(--action-color); background: var(--action-background-hover); }
.permission { margin-bottom: 0; max-height: 44%; overflow: auto; }
.permission pre { background: var(--panel); padding: 8px; border-radius: 6px; font: 12px/1.6 'JetBrains Mono', monospace; user-select: text; }
.permission > div { justify-content: flex-end; }
</style>
