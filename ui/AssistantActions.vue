<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, FolderOpen, Hammer, RefreshCw, X } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({
  root:String, iar:Object, request:Function, disabled:Boolean, building:Boolean, queued:Boolean,
})
const emit = defineEmits(['select-iar','build','error'])
const storageKey = 'chert.iar.tool.' + props.root.toLowerCase()
const identity = item => JSON.stringify([item.path.toLowerCase(),item.version,item.stamp])
const saved = ref(localStorage.getItem(storageKey))
const options = shallowRef(null)
const choosing = ref(false)
const checking = ref(false)
const host = ref(null)
const toggle = ref(null)
const singleProject = computed(() => new Set(options.value?.targets.map(item => item.project)).size === 1)
const selected = computed(() => props.iar?.targets.find(target => target.id === props.iar.selected))
const tool = computed(() => {
  const tools = options.value?.tools || []
  // The registry can be temporarily unavailable, leaving only a different PATH installation.
  return tools.find(item => identity(item) === saved.value)
})
let revision = 0

function outside(event) {
  if (!host.value?.contains(event.target)) choosing.value = false
}
watch(choosing, open => {
  if (open) document.addEventListener('pointerdown',outside)
  else document.removeEventListener('pointerdown',outside)
})
onBeforeUnmount(() => {
  revision++
  document.removeEventListener('pointerdown',outside)
})
watch(() => props.disabled, blocked => {
  if (blocked) { revision++; checking.value = false; choosing.value = false }
})

function choose(item) {
  saved.value = identity(item)
  localStorage.setItem(storageKey,saved.value)
}

async function inspect(send, browse = false) {
  if (checking.value || props.disabled || props.building || props.queued) return
  const id = ++revision
  checking.value = true
  emit('error','')
  try {
    const data = await props.request('iarBuildOptions',{browse,refresh:!send})
    if (revision !== id || data.cancelled) return
    options.value = data
    if (data.chosen) {
      const chosen = data.tools.find(item => item.path.toLowerCase() === data.chosen.toLowerCase())
      if (chosen) choose(chosen)
    }
    const target = data.targets.find(item => item.id === selected.value?.id)
    if (!target || !tool.value || !send) {
      choosing.value = true
      return
    }
    choosing.value = false
    const version = tool.value.version ? ' ' + tool.value.version : ''
    emit('build','请用 Chert 工作台技能编译当前工程（IAR' + version + ' · ' + target.name + '）。', {
      id:target.id, digest:target.digest, tool:tool.value.path, stamp:tool.value.stamp,
    })
  } catch (error) {
    if (revision === id) emit('error',errorText(error))
  } finally {
    if (revision === id) checking.value = false
  }
}
</script>

<template>
  <div ref="host" class="quick" role="group" aria-label="Chert 工作台技能"
    @keydown.esc.stop="choosing=false;toggle?.focus()">
    <div class="build">
      <button aria-label="编译当前工程" :disabled="disabled || checking || building || queued"
        :title="building || queued ? '已提交编译任务' : '由当前助手调用 IAR 增量编译，保留输入框内容'" @click="inspect(true)">
        <Hammer/>{{ queued ? '已排队' : building ? '编译中' : checking ? '检测中…' : '编译当前工程' }}
      </button>
      <button ref="toggle" class="target" aria-label="IAR 构建设置" :aria-expanded="choosing"
        :disabled="disabled || checking || building || queued" :title="selected ? selected.project + ' · ' + selected.name : '选择构建配置'"
        @click="choosing ? choosing=false : inspect(false)">
        <span>{{ selected?.name || '配置' }}</span><ChevronDown/>
      </button>
    </div>
    <section v-if="choosing && options" role="dialog" aria-label="IAR 构建设置">
      <header><strong>IAR 构建</strong>
        <button aria-label="重新检测 IAR" :disabled="checking" @click="inspect(false)"><RefreshCw/></button>
        <button aria-label="关闭构建设置" @click="choosing=false"><X/></button>
      </header>
      <main>
        <h4>构建配置</h4>
        <p class="project" v-if="singleProject">{{ options.targets[0].project }}</p>
        <button v-for="target in options.targets" :key="target.id" :aria-pressed="selected?.id===target.id"
          :title="target.project" :disabled="checking" @click="emit('select-iar',target.id)">
          <b>{{ target.name }}</b><small v-if="!singleProject" dir="auto">{{ target.project }}</small><Check v-if="selected?.id===target.id"/>
        </button>
        <p v-if="!options.targets.length">未找到有效的工程配置</p>
        <h4>构建工具</h4>
        <button v-for="item in options.tools" :key="item.path" :aria-pressed="tool?.path===item.path"
          :title="item.path" :disabled="checking" @click="choose(item)">
          <b>{{ item.version || 'IarBuild' }}</b><small dir="auto">{{ item.path }}</small><Check v-if="tool?.path===item.path"/>
        </button>
        <p v-if="saved && !tool">之前选择的版本不可用，请重新选择。</p>
        <p v-else-if="!options.tools.length">未检测到 IAR 构建工具</p>
        <button class="browse" :disabled="checking" @click="inspect(false,true)"><FolderOpen/>选择 IarBuild.exe…</button>
      </main>
      <footer><button :disabled="checking || !tool || !options.targets.some(target => target.id===selected?.id)"
        @click="inspect(true)"><Hammer/>{{ checking ? '检测中…' : '编译' }}</button></footer>
    </section>
  </div>
</template>

<style scoped>
.quick,.build,button,header,footer { display:flex; align-items:center; }
.quick { position:relative; gap:6px; padding:0 1px 7px; font-size:12px; color:var(--muted); }
button { flex:none; height:27px; padding:0 7px; gap:5px; border-radius:7px; color:inherit; white-space:nowrap; }
button:disabled { opacity:.5; }
button:enabled:hover,button[aria-expanded=true] { background:var(--hover); color:var(--title); }
button :deep(svg) { flex:none; width:14px; height:14px; }
.build { background:var(--agent-chip); border-radius:8px; color:var(--text); }
.target { color:var(--muted); gap:4px; padding:0 8px 0 0; }
.target::before { content:''; height:12px; width:1px; background:var(--line); margin-right:4px; }
.target :deep(svg) { width:12px; }
.target span,small,b { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.target span { max-width:60px; }
section { position:absolute; bottom:calc(100% + 2px); left:0; z-index:6; width:min(345px,100%);
  background:var(--popup-bg); border:1px solid var(--popup-border); border-radius:13px; box-shadow:var(--popup-shadow);
  display:flex; flex-direction:column; max-height:min(400px,58cqh); color:var(--text); overflow:hidden; }
header,footer { padding:6px 9px; gap:3px; }
header { border-bottom:1px solid var(--fine); }
header strong { margin:0 auto 0 6px; font-size:13px; }
header button { color:var(--muted); }
main { min-height:0; padding:0 8px 6px; overflow:auto; }
h4,p { font-size:11.5px; color:var(--muted); font-weight:500; margin:11px 8px 6px; }
main button { width:100%; height:32px; gap:8px; margin-bottom:2px; }
.project { overflow-wrap:anywhere; margin-top:0; line-height:1.5; }
b { flex:none; max-width:60%; font-weight:550; }
small { min-width:0; font-size:11.5px; color:var(--muted); }
button[aria-pressed=true] { color:var(--title); background:var(--agent-chip); }
main button[aria-pressed=true] :deep(svg) { margin-left:auto; color:var(--accent-text); }
.browse { color:var(--muted); }
footer { border-top:1px solid var(--fine); justify-content:flex-end; padding:8px 12px; }
footer button { background:var(--agent-bubble); padding:0 14px; font-weight:550; }
</style>
