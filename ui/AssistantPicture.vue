<script>
// Bound simultaneous reads when a long transcript or gallery enters the viewport.
let readers = 0
const queued = []
async function readLocalImage(read) {
  if (readers === 2) await new Promise(resolve => queued.push(resolve))
  else readers++
  try { return await read() }
  finally {
    const next = queued.shift()
    if (next) next()
    else readers--
  }
}
</script>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Image as ImageIcon, ImageOff, LoaderCircle, Maximize2, X } from '@lucide/vue'
import { errorText } from './noticeMessage.js'

const props = defineProps({ image:Object, project:String, file:Object })
const emit = defineEmits(['picture','open-file','resize'])
const frame = ref(null)
const loaded = shallowRef(null)
const failure = ref('')
const ratio = ref('')
const near = ref(false)
const waiting = ref('')
const source = computed(() => props.file || loaded.value)
const name = computed(() => props.image.name || props.image.path?.split('/').at(-1) || '生成图片')
const issue = computed(() => props.image.error || failure.value ||
  (!source.value && !props.image.url && !props.image.path ? '临时图片已失效' : ''))
let observer
watch([source,near,waiting,failure], () => emit('resize'), {flush:'post'})
watch(() => props.file, () => {
  if (near.value && props.image.path && !source.value && !issue.value) load()
})

async function cancel() {
  const id = waiting.value
  waiting.value = ''
  if (!id || !props.image.url) return
  try { await window.chert.assistantMedia({action:'cancel',id}) }
  catch (error) { console.warn('取消图片加载失败',error) }
}

async function load() {
  if (waiting.value || source.value || props.image.error) return
  const id = waiting.value = crypto.randomUUID()
  failure.value = ''
  try {
    const {url,path} = props.image
    const request = () => waiting.value === id && window.chert.assistantMedia({
      root:props.project, action:url ? 'external' : 'image', path, url, id,
    })
    const result = url ? await request() : await readLocalImage(request)
    if (waiting.value === id) loaded.value = result
  } catch (error) {
    if (waiting.value === id) failure.value = errorText(error)
  } finally {
    if (waiting.value === id) waiting.value = ''
  }
}
function measure({target}) {
  ratio.value = String(target.naturalWidth / target.naturalHeight)
  emit('resize')
}
function invalid() {
  loaded.value = null
  failure.value = '图片损坏或格式不支持'
  emit('resize')
}
onMounted(() => {
  observer = new IntersectionObserver(([entry]) => {
    near.value = entry.isIntersecting
    if (!near.value) {
      loaded.value = null
      if (waiting.value) cancel()
    } else if (props.image.path && !issue.value) load()
  },{root:frame.value.closest('[role="log"]'),rootMargin:'240px 0px'})
  observer.observe(frame.value)
})
onBeforeUnmount(() => { observer?.disconnect(); cancel() })
</script>

<template>
  <span ref="frame" class="reply-image">
    <button v-if="source && near && !issue" type="button" class="thumbnail"
      :aria-label="'预览 ' + name" @click="emit('picture',{...source,name})">
      <img :src="'data:' + source.mimeType + ';base64,' + source.data" :alt="name"
        :style="{aspectRatio:ratio}" decoding="async" @load="measure" @error="invalid">
      <Maximize2/>
    </button>
    <span v-else-if="!issue && ((!near && (ratio || !image.url)) || (waiting && image.path))" class="spacer"
      :style="{aspectRatio:ratio || '2'}"></span>
    <span v-else-if="!source || issue" class="load-state" role="status">
      <component :is="waiting ? LoaderCircle : issue ? ImageOff : ImageIcon" :class="{spin:waiting}"/>
      <span :title="image.host || image.path || name">{{ issue || (waiting ? '正在加载' : image.host) }}</span>
      <button v-if="waiting && image.url" type="button" aria-label="取消加载图片" @click="cancel"><X/></button>
      <button v-else-if="!waiting && !image.error && !source && (image.path || image.url)" type="button"
        :title="image.host" @click="load">{{ issue ? '重试' : '加载图片' }}</button>
    </span>
    <span v-if="source && !issue" class="caption">
      <span>{{ name }}</span>
      <button v-if="image.path" type="button" :title="image.path" :aria-label="'打开 ' + image.path"
        @click="emit('open-file',image.path)"><ArrowUpRight/></button>
      <span v-else-if="image.host">{{ image.host }}</span>
    </span>
  </span>
</template>

<style scoped>
.reply-image {
  display:block; margin:8px 0; max-width:min(100%,520px); width:100%;
  font-size:12px; font-weight:400; line-height:1.5; color:var(--muted); text-align:left;
}
.reply-image button { display:inline-flex; justify-content:center; align-items:center; min-width:0; padding:0; color:inherit; }
.reply-image svg { width:14px; height:14px; flex:none; }
.reply-image .thumbnail, .spacer { position:relative; display:block; width:100%; max-height:270px; border-radius:10px; overflow:hidden; background:var(--panel); }
.thumbnail::after { position:absolute; content:''; inset:0; border-radius:inherit; border:1px solid var(--line); pointer-events:none; }
.thumbnail img { display:block; border-radius:inherit; width:100%; max-height:270px; object-fit:contain; }
.thumbnail svg { position:absolute; right:8px; top:8px; padding:5px; width:24px; height:24px; border-radius:6px; color:white; background:#10141aa8; opacity:0; }
.thumbnail:is(:hover,:focus-visible) svg { opacity:1; }
.caption,.load-state { display:flex; align-items:center; gap:7px; min-width:0; }
.caption { padding:4px 2px 0; justify-content:space-between; }
.caption span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.load-state span { min-width:0; overflow-wrap:anywhere; }
@media (prefers-reduced-motion:no-preference) {
  .spin { animation:rotate 1.5s linear infinite; }
  @keyframes rotate { to { transform:rotate(360deg); } }
}
.caption button,.load-state button { padding:2px 4px; border-radius:5px; flex:none; }
.caption button:hover,.load-state button:hover { color:var(--text); background:var(--hover); }
.load-state { padding:7px 9px; min-height:36px; border-radius:9px; background:var(--agent-bubble); }
.load-state button { margin-left:auto; color:var(--accent-text); }
</style>
