<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Check, Pencil, Search, Trash2, X } from '@lucide/vue'
import { errorText } from './noticeMessage.js'
import { logos, names } from './assistantAgents.js'

const props = defineProps({ readOnly:Boolean, agent: String, session: String, request: Function, drafts: Array })
const emit = defineEmits(['close', 'choose', 'deleted', 'renamed'])
const entries = shallowRef([])
const loading = ref(false)
const notice = ref('')
const filter = ref('')
const limit = ref(40)
const editor = shallowRef(null)
const mode = ref('')
const title = ref('')
const card = ref(null)
const search = ref(null)
const matches = computed(() => {
  const text = filter.value.trim().toLowerCase()
  const drafts = new Set(props.drafts.map(item => item.key))
  const rows = entries.value.map(entry => ({ ...entry, draft: drafts.has(entry.key) }))
  return [...props.drafts.filter(item => item.unsent).map(item => ({...item,draft:true})), ...rows].filter(entry => (entry.title + ' ' + entry.agent + ' ' + (entry.lastAgent || '')).toLowerCase().includes(text))
})
const same = (left,right) => left?.agent === right.agent && left?.key === right.key
const selected = entry => props.agent === entry.agent && props.session === entry.key
const date = new Intl.DateTimeFormat('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' })

async function load() {
  loading.value = true
  try {
    const groups = await Promise.allSettled([props.agent, ...Object.keys(names).filter(agent => agent !== props.agent)].map(async agent => {
      const sessions = await props.request('sessions', { agent })
      return sessions.map(item => ({ ...item, agent }))
    }))
    const sessions = []
    for (const group of groups) {
      if (group.status === 'fulfilled') sessions.push(...group.value)
      else notice.value = errorText(group.reason)
    }
    entries.value = sessions.sort((left,right) => (right.updated || 0) - (left.updated || 0))
  } finally { loading.value = false }
}
async function edit(entry, action) {
  notice.value = ''
  editor.value = entry
  mode.value = action
  title.value = entry?.title || ''
  await nextTick()
  if (action === 'renameSession') card.value?.querySelector('.rename input')?.select()
  else if (action) card.value?.querySelector('.cancel')?.focus()
  else search.value?.focus()
}
async function save(entry) {
  if (loading.value) return
  loading.value = true
  notice.value = ''
  try {
    const name = title.value.trim()
    if (!entry.unsent) await props.request(mode.value, { agent: entry.agent, session: entry.key, title: name })
    if (mode.value === 'deleteSession') {
      entries.value = entries.value.filter(item => !same(item, entry))
      emit('deleted', entry.key, selected(entry))
    } else {
      entries.value = entries.value.map(item => same(item, entry) ? { ...entry, title: name } : item)
      if (selected(entry)) emit('renamed', name)
    }
    await edit(null)
  } catch (error) { notice.value = errorText(error) }
  finally { loading.value = false }
}
function close() {
  if (loading.value) return
  if (editor.value) edit(null)
  else emit('close')
}
function outside(event) {
  if (!loading.value && !card.value.contains(event.target) && !event.target.closest('[aria-controls="agent-history"]'))
    emit('close')
}
onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  search.value.focus()
  load()
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside, true))
</script>

<template>
  <section id="agent-history" ref="card" role="dialog" aria-label="历史会话" @keydown.esc.stop.prevent="close">
    <header><strong>历史会话</strong><button aria-label="关闭会话列表" :disabled="loading" @click="$emit('close')"><X/></button></header>
    <label><Search/><input ref="search" aria-label="搜索历史会话" placeholder="搜索会话" v-model="filter"
      :disabled="!!editor" @input="limit=40" @keydown.enter="matches.length === 1 && $emit('choose',matches[0])"/></label>
    <p v-if="notice" role="alert">{{ notice }}</p>
    <p v-else-if="!matches.length">{{ loading ? '正在读取…' : filter ? '没有匹配的会话' : '本工程还没有会话' }}</p>
    <div class="results">
      <div v-for="entry in matches.slice(0,limit)" :key="entry.agent + entry.key" class="entry" :class="{ selected:selected(entry) }">
        <form v-if="same(editor,entry)" @submit.prevent="save(entry)">
          <div v-if="mode === 'renameSession'" class="rename">
            <input aria-label="会话名称" maxlength="80" v-model="title" :disabled="loading" />
            <button type="submit" aria-label="保存名称" :disabled="loading || !title.trim()"><Check/></button>
            <button type="button" aria-label="取消重命名" :disabled="loading" @click="edit(null)"><X/></button>
          </div>
          <template v-else>
            <strong>{{ entry.title }}</strong>
            <div class="remove">仅删除 Chert 本机记录<button type="button" class="cancel" :disabled="loading" @click="edit(null)">取消</button>
              <button type="submit" class="danger" :disabled="loading">确认删除</button></div>
          </template>
        </form>
        <template v-else>
          <button class="open" :title="entry.title" :aria-current="selected(entry)" :disabled="loading" @click="$emit('choose',entry)">
            <img alt="" :src="logos[entry.lastAgent || entry.agent]" :class="entry.lastAgent || entry.agent" />
            <span><b>{{ entry.title }}</b><small><em v-if="entry.draft">草稿</em>{{ names[entry.lastAgent || entry.agent] }}<template v-if="entry.count"> · {{ entry.count }} 轮</template>
              <template v-if="entry.updated"> · {{ date.format(entry.updated) }}</template></small></span>
          </button>
          <button v-if="!readOnly && !entry.unsent" class="action" title="重命名" :aria-label="'重命名 ' + entry.title" :disabled="loading" @click="edit(entry,'renameSession')"><Pencil/></button>
          <button v-if="!readOnly" class="action danger" title="删除" :aria-label="'删除 ' + entry.title" :disabled="loading" @click="edit(entry,'deleteSession')"><Trash2/></button>
        </template>
      </div>
      <button class="more" v-if="matches.length > limit" @click="limit+=40">显示更多</button>
    </div>
  </section>
</template>

<style scoped>
em { font-style:normal; margin-right:6px; color:var(--accent-text); }
section { position:absolute; z-index:10; inset:42px 8px auto; max-height:min(70%,492px); display:flex; flex-direction:column; gap:8px; padding:10px; background:var(--panel); border:1px solid var(--line); border-radius:13px; box-shadow:0 10px 30px #0002,0 2px 6px #0001; }
header, label, button, .entry, .rename, .remove { display:flex; align-items:center; }
header { color:var(--title); justify-content:space-between; padding-left:6px; }
button, label { color:var(--muted); border-radius:6px; }
button { padding:6px; justify-content:center; flex:none; }
button:not(.open):hover { color:var(--title); background:var(--hover); }
svg { width:14px; height:14px; flex:none; }
label, .rename { padding:0 9px; background:var(--canvas); border:1px solid var(--line); border-radius:8px; gap:6px; }
label:focus-within, .rename:focus-within { border-color:var(--primary); }
input:focus { box-shadow:none; }
input { outline:0; border:0; background:none; padding:0; height:31px; min-width:0; flex:1; color:var(--title); font:inherit; }
.results { overflow:auto; min-height:0; }
.entry { border-radius:8px; padding:2px 4px; margin-bottom:3px; }
.entry:not(.selected):hover { background:color-mix(in srgb,var(--title) 5%,transparent); }
.selected { background:var(--selected); }
.open, form { min-width:0; flex:1; text-align:left; gap:9px; }
.entry > button.open { justify-content:flex-start; padding:6px 5px; background:none; color:var(--title); }
img { width:16px; height:16px; }
span { min-width:0; }
b, small, form strong { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
b { font-weight:500; }
small { margin-top:3px; font-size:11px; color:var(--muted); }
.entry:not(:hover,:focus-within) .action { opacity:0; }
form { padding:4px 5px; }
.remove { margin-top:6px; color:var(--muted); font-size:12px; flex-wrap:wrap; }
.cancel { margin-left:auto; }
button.danger:not(.open):hover, .remove .danger, [role=alert] { color:var(--diagnostic-error); }
.more { width:100%; }
p { padding:10px 4px; margin:0; color:var(--muted); text-align:center; font-size:12px; }
</style>
