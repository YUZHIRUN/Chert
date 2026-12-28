<script setup>
import { computed, nextTick, ref, shallowRef } from 'vue'
import { Check, GripVertical, ListOrdered, Pause, Pencil, Play, Undo2, X, Zap } from '@lucide/vue'
import AssistantInput from './AssistantInput.vue'
import { checkAttachments } from './assistantAttachments.js'
import { errorText } from './noticeMessage.js'

const items = defineModel({required:true})
const paused = defineModel('paused')
const props = defineProps({ blocked:Boolean, running:Boolean })
const emit = defineEmits(['hold','withdraw','now','error','inspect'])
const editing = shallowRef(null)
const dragging = shallowRef(null)
const over = ref(null)
const input = ref(null)
const content = ref('')
const snippets = shallowRef([])
const files = computed(() => editing.value?.attachments.filter(file => file.offset === undefined) || [])
const held = computed(() => !!(editing.value || dragging.value))

function end() {
  dragging.value = over.value = editing.value = null
  snippets.value = []
  content.value = ''
  emit('hold',false)
}

async function edit(item) {
  emit('hold',true)
  editing.value = item
  content.value = item.content
  snippets.value = item.attachments.filter(file => file.offset !== undefined)
  await nextTick()
  input.value?.[0]?.reset(content.value,snippets.value,true)
}

function save() {
  const attachments = [...snippets.value,...files.value]
  if (!content.value.trim() && !attachments.length) return
  try { checkAttachments(attachments,content.value) }
  catch (error) { emit('error',errorText(error)); return }
  items.value = items.value.map(item => item === editing.value ? {...item,content:content.value,attachments} : item)
  end()
}

function reorder(item, index) {
  const next = [...items.value]
  const start = next.indexOf(item)
  if (start < 0 || start === index || index < 0 || index >= next.length || props.blocked) return
  next.splice(start,1)
  next.splice(index,0,item)
  items.value = next
}

function drag(event,item) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-chert-queue',String(item.id))
  dragging.value = item
  emit('hold',true)
}

function drop(index) {
  if (!dragging.value) return
  reorder(dragging.value,index)
  end()
}
</script>

<template>
  <section class="queued" aria-label="待发送消息" @keydown.esc.stop="end">
    <header><ListOrdered/>{{ paused ? '已暂停' : '排队中' }} · {{ items.length }}
      <button :aria-label="paused ? '继续发送' : '暂停队列'" :title="paused ? '继续发送' : '暂停队列'"
        :disabled="blocked || held" @click="paused=!paused"><Play v-if="paused"/><Pause v-else/></button>
    </header>
    <div v-for="(item,index) in items" :key="item.id" :class="{target:dragging && over===index, editing:item===editing}"
      @dragover.prevent.stop="over=index" @drop.prevent.stop="drop(index)">
      <template v-if="editing===item">
        <AssistantInput ref="input" aria-label="编辑待发送消息" placeholder="输入消息"
          @change="(text, references) => {content=text; snippets=references}"
          @keydown.enter="!$event.shiftKey && !$event.isComposing && ($event.preventDefault(),save())"
          @files="emit('error','添加文件请先撤回到输入框。')" @error="emit('error',$event)"
          @inspect="file=>emit('inspect',file)" />
        <div class="edit-actions">
          <span>{{ files.map(file=>file.name).join('、') }}</span>
          <button aria-label="取消编辑" @click="end">取消</button>
          <button aria-label="保存排队消息" :disabled="!content.trim() && !files.length && !snippets.length" @click="save"><Check/>保存</button>
        </div>
      </template>
      <template v-else>
        <button v-if="items.length>1" class="handle" :disabled="blocked || !!editing" :draggable="!blocked && !editing"
          aria-label="调整消息顺序" title="拖动排序，或按 ↑ ↓ 移动" @dragstart="drag($event,item)" @dragend="end"
          @keydown.up.prevent="reorder(item,index-1)" @keydown.down.prevent="reorder(item,index+1)"><GripVertical/></button>
        <span :title="item.content">{{ item.content || item.attachments[0]?.name }}</span>
        <small v-if="item.attachments.length">{{ item.attachments.length }} 个附件</small>
        <button v-if="!item.build" title="编辑" aria-label="编辑排队消息" :disabled="blocked || held" @click="edit(item)"><Pencil/></button>
        <button v-if="!item.build" :title="running ? '立即追加' : '立即发送'" aria-label="立即发送" :disabled="blocked || held" @click="emit('now',item)"><Zap/></button>
        <button v-if="!item.build" title="撤回到输入框" aria-label="撤回到输入框" :disabled="blocked || held" @click="emit('withdraw',item,true)"><Undo2/></button>
        <button title="取消排队" aria-label="取消排队" :disabled="blocked || held" @click="emit('withdraw',item)"><X/></button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.queued { margin:6px 11px 0; padding:5px 7px; background:var(--canvas); border:1px solid var(--fine); border-radius:11px; max-height:28%; overflow:auto; font-size:12px; }
.queued:has(.editing) { max-height:40%; }
header,.edit-actions,.queued > div { display:flex; align-items:center; gap:2px; min-width:0; }
header,small { color:var(--muted); flex:none; }
header { gap:6px; padding-left:5px; }
header button { margin-left:auto; }
button { display:flex; align-items:center; gap:3px; border-radius:5px; padding:5px; color:var(--muted); }
button:disabled { opacity:.45; }
button:enabled:hover,.target { background:var(--hover); color:var(--title); }
.handle { cursor:grab; }
.handle:active { cursor:grabbing; }
svg { width:13px; height:13px; }
span { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; flex:1; padding:4px; }
.editing { flex-direction:column; padding:4px; background:var(--panel); border-radius:7px; }
.edit-actions { width:100%; }
.edit-actions span { color:var(--muted); }
@container (width < 310px) { small { display:none; } button { padding:4px; } }
</style>
