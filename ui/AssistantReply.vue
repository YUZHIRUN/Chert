<script setup>
import { logos, names } from './assistantAgents.js'
import { computed, defineComponent, h, onBeforeUnmount, ref, watch } from 'vue'
import { Check, ChevronRight, Copy, FileCode, LoaderCircle, CircleAlert, FileText, SquareTerminal, ListChecks, Wrench, RotateCw, Pencil, Search, BookOpen, GitBranch } from '@lucide/vue'
import AssistantPicture from './AssistantPicture.vue'
import { renderMessage } from './assistantMarkdown.js'
import { messageParts } from './assistantAttachments.js'

const props = defineProps({ foldProcess: { type: Boolean, default: true }, turn: Object, pictures: Array, generated: Map, live: Boolean, editable: Boolean, agent: String, project: String })
const emit = defineEmits(['picture','resize','open-file','error','review','retry','fork'])
const copied = ref(false)
const expanded = ref(new Set())
const showFailure = ref(false)
function toggle(key, event) {
  if (event.target.open) expanded.value.add(key)
  else expanded.value.delete(key)
}
const files = computed(() => props.turn.changes || [])
const question = computed(() => messageParts(props.turn).map(part => {
  const file = props.pictures?.[part.index]
  return file?.data ? { ...part, file, src:'data:' + file.mimeType + ';base64,' + file.data } : part
}))
const fileLimit = 8
const showAll = ref(false)
const visibleFiles = computed(() => showAll.value ? files.value : files.value.slice(0, fileLimit))
const rawSteps = ref(new Set())
const total = key => files.value.reduce((count, file) => count + (file[key] ?? 0), 0)
const active = step => props.live && !['completed','failed','pending'].includes(step.status)
const running = steps => steps.findLast(active)
function label(step) {
  if (!step.detail || step.kind !== 'execute') return step.detail || step.label
  const text = step.detail.replace(/^(?:"(?:[^"]*[/\\])?(?:pwsh|powershell)(?:\.exe)?"|(?:\S*[/\\])?(?:pwsh|powershell)(?:\.exe)?)\s+(?:-NoProfile\s+)?-Command\s+/i, '')
  const body = text !== step.detail ? text.replace(/^(['"])([\s\S]*)\1$/, '$2') : text
  return body.replace(/\s+/g, ' ').trim() || step.label
}
function actionIcon(steps) {
  if (!steps.length) return ListChecks
  if (steps.some(step => step.kind === 'edit')) return Wrench
  if (steps.every(step => step.kind === 'read')) return BookOpen
  if (steps.every(step => step.kind === 'search')) return Search
  return SquareTerminal
}
function toggleRaw(key) {
  if (rawSteps.value.has(key)) rawSteps.value.delete(key)
  else rawSteps.value.add(key)
}
const directory = path => path.slice(0, Math.max(0, path.lastIndexOf('/')))
async function copy() {
  try { await window.chert.writeClipboardText(collapsed.value ? answer.value : props.turn.text); copied.value = true }
  catch { emit('error', '无法复制回复。') }
}
watch(() => props.turn, () => { copied.value = false })

function follow(event) {
  const target = event.target.closest('.source-link')?.dataset
  if (target) emit('open-file', target.path, Number(target.line), Number(target.column))
}

const Prose = ({ text, project }) => {
  try {
    const images = []
    const html = renderMessage(text, project, images)
    if (!images.length) return h('div', {class:'reply formatted', innerHTML:html})
    // Keep mounted thumbnails stable while more tokens stream into the same paragraph.
    const template = document.createElement('template')
    template.innerHTML = html
    const render = node => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent
      const index = node.dataset.picture
      if (index !== undefined) {
        const image = images[index]
        return h(AssistantPicture, {
          key:[project,index,image.path || image.url].join('|'), image, project,
          onPicture:file => emit('picture',file), onOpenFile:path => emit('open-file',path), onResize:() => emit('resize'),
        })
      }
      return h(node.localName, Object.fromEntries(Array.from(node.attributes,attr => [attr.name,attr.value])), Array.from(node.childNodes,render))
    }
    return h('div', {class:'reply formatted'}, Array.from(template.content.childNodes,render))
  } catch { return h('div', {class:'reply plain'}, text) }
}

function describe(steps) {
  const commands = steps.filter(step => step.kind === 'execute').length
  const started = commands - steps.filter(step => step.launchFailed).length
  const edits = steps.filter(step => step.kind === 'edit')
  const reads = steps.filter(step => step.kind === 'read').length
  const searches = steps.filter(step => step.kind === 'search').length
  const others = steps.length - commands - edits.length - reads - searches
  const parts = []
  const complete = steps.every(step => step.status === 'completed')
  const prefix = running(steps) ? '正在' : complete ? '已' :
    props.live && steps.every(step => step.status === 'pending') ? '待执行 · ' :
    props.turn.interrupted ? '中断前 · ' : props.turn.stopped ? '已停止 · ' : ''
  if (started) parts.push('运行 ' + started + ' 条命令')
  if (reads) parts.push('读取文件 ' + reads + ' 次')
  if (searches) parts.push('搜索 ' + searches + ' 次')
  if (edits.length === 1 && edits[0].fileCount) parts.push('编辑 ' + edits[0].fileCount + ' 个文件')
  else if (edits.length) parts.push('编辑 ' + edits.length + ' 次')
  if (others) parts.push('调用工具 ' + others + ' 次')
  return parts.length ? prefix + parts.join(' · ') : '执行命令'
}

const timeline = computed(() => {
  const text = props.turn.text
  const blocks = []
  let offset = 0
  function prose(end) {
    const content = text.slice(offset, end)
    if (content.trim()) blocks.push({ key:'message-' + offset, text:content, offset })
    offset = end
  }
  for (const step of props.turn.steps || []) {
    const at = Number.isInteger(step.at) ? Math.max(offset, Math.min(step.at, text.length)) : offset
    if (at > offset) prose(at)
    if (!blocks.at(-1)?.steps) blocks.push({ key:'tools-' + offset, offset, steps:[], plan:[], failed:0, retried:0, blocked:0 })
    const group = blocks.at(-1)
    if (step.kind === 'plan') group.plan.push(step)
    else group.steps.push(step)
    if (step.status === 'failed') {
      if (step.recovered) group.retried++
      else if (step.launchFailed) group.blocked++
      else group.failed++
    }
  }
  prose(text.length)
  return blocks
})

const processOpen = ref(!props.foldProcess)
watch(() => props.foldProcess, fold => { processOpen.value = !fold })
const answer = computed(() => {
  const {text, finalOffset} = props.turn
  if (Number.isInteger(finalOffset) && finalOffset >= 0 && finalOffset < text.length) {
    const final = text.slice(finalOffset)
    if (final.trim()) return final.replace(/^\n+/, '')
  }
  // Older records and ACP streams have tool boundaries, but no explicit final message.
  return timeline.value.findLast(block => block.text)?.text ?? ''
})
const foldable = computed(() => !props.live && !props.turn.stopped && !props.turn.interrupted &&
  !!(props.turn.summary || props.turn.steps?.length || (props.turn.finalOffset > 0 && answer.value !== props.turn.text)))
const collapsed = computed(() => foldable.value && !processOpen.value)
const visibleBlocks = computed(() => {
  const blocks = collapsed.value
    ? (answer.value ? [{key:'answer', text:answer.value, offset:props.turn.text.length - answer.value.length}] : [])
    : timeline.value
  const images = props.turn.replyImages
  if (!images?.length) return blocks
  // Generated pictures are deliverables even when earlier tool activity is folded.
  const result = []
  let index = 0
  function insert() {
    const image = images[index++]
    result.push({key:image.id, image})
  }
  for (const block of blocks) {
    while (images[index]?.at <= block.offset) insert()
    if (!block.text) { result.push(block); continue }
    let start = 0
    while (images[index]?.at < block.offset + block.text.length) {
      const end = images[index].at - block.offset
      if (end > start) result.push({key:block.key + '-' + start, text:block.text.slice(start,end)})
      insert()
      start = end
    }
    if (start < block.text.length) result.push({key:block.key + '-' + start, text:block.text.slice(start)})
  }
  while (index < images.length) insert()
  return result
})

function durationLabel(duration, live = false) {
  if (!Number.isFinite(duration) || duration < 0) return ''
  if (!live && duration < 1000) return '共耗时不到 1 秒'
  const seconds = Math.floor(duration / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const parts = [hours && hours + ' 小时', minutes && minutes + ' 分', seconds % 60 + ' 秒']
  return (live ? '已工作 ' : '共耗时 ') + parts.filter(Boolean).join(' ')
}

const timeLabel = computed(() => durationLabel(props.turn.duration))
// Keep the once-per-second update out of the Markdown and attachment render path.
const WorkTimer = defineComponent({
  props:{ start:Number },
  setup(timer) {
    const elapsed = ref(performance.now() - timer.start)
    const interval = setInterval(() => { elapsed.value = performance.now() - timer.start }, 1000)
    onBeforeUnmount(() => clearInterval(interval))
    return () => h('span', {class:'elapsed'}, durationLabel(elapsed.value,true))
  },
})
</script>

<template>
  <article :data-turn="turn.key">
    <div v-if="turn.first && turn.branch" class="origin"><GitBranch/>源自 {{ turn.branch.title }} · 第 {{ turn.branch.position }} 轮</div>
    <div v-else-if="turn.first && !live" class="separator">新对话</div>
    <div class="prompt-row">
      <button v-if="editable" title="编辑并重发" aria-label="编辑并重发" @click="$emit('retry','edit')"><Pencil/></button>
      <div class="question">
      <template v-for="(part,index) in question" :key="index">
        <span v-if="part.inline" class="inline agent-reference" :title="part.name"><span class="reference-label">{{ part.label }}</span></span>
        <button v-else-if="part.src" class="message-image" :aria-label="'预览 ' + part.name"
          @click="emit('picture',part.file)">
          <img :src="part.src" alt=""><span>{{ part.name }}</span>
        </button>
        <span v-else-if="part.name" :title="part.name"><FileText/>{{ part.label }}</span>
        <template v-else>{{ part.text }}</template>
      </template>
    </div>
    </div>
    <div v-for="(instruction,index) in turn.steers" :key="index" class="question instruction" aria-label="追加指令" title="追加指令">{{ instruction }}</div>
    <div class="author"><img :data-provider="agent" :src="logos[agent]" alt="">{{ names[agent] }}
      <span v-if="turn.model || (!live && !foldable && timeLabel) || (turn.stopped && !turn.interrupted)" class="author-meta">
        <small v-if="turn.model" :title="turn.model">{{ turn.model }}</small>
        <small v-if="!live && !foldable && timeLabel" class="elapsed" :title="timeLabel">{{ timeLabel }}</small>
        <small v-if="turn.stopped && !turn.interrupted">已停止</small>
      </span>
      <button v-if="editable && !live && turn.key && turn.text && !turn.stopped" title="从此处创建分支" aria-label="从此处创建分支" @click="$emit('fork')"><GitBranch/></button>
      <button v-if="editable" title="重新生成" aria-label="重新生成" @click="$emit('retry','retry')"><RotateCw/></button>
      <button v-if="!live && turn.text" title="复制回复" aria-label="复制回复" @click="copy"><Check v-if="copied"/><Copy v-else /></button>
    </div>
    <div v-if="foldable" class="process">
      <button class="process-toggle elapsed" :aria-expanded="processOpen" :title="processOpen ? '收起过程' : '展开过程'"
        @click="processOpen=!processOpen">{{ timeLabel || '处理过程' }}<ChevronRight class="disclose"/></button>
    </div>
    <details class="outline" v-if="turn.summary && !collapsed">
      <summary><ChevronRight/>分析摘要</summary>
      <div>{{ turn.summary }}</div>
    </details>
    <div class="timeline" @click="follow">
      <template v-for="block in visibleBlocks" :key="block.key">
        <Prose v-if="block.text" v-memo="[block.text, project]" :text="block.text" :project="project"/>
        <AssistantPicture v-else-if="block.image" :image="block.image" :file="generated?.get(block.image.id)?.file"
          :project="project" @picture="emit('picture',$event)" @open-file="emit('open-file',$event)" @resize="emit('resize')"/>
        <details v-else class="trace" @toggle="toggle(block.key,$event)">
          <summary>
            <LoaderCircle v-if="running(block.steps) || running(block.plan)" class="spin"/>
            <component v-else :is="actionIcon(block.steps)"/>
            <span class="summary">{{ block.steps.length ? describe(block.steps) : running(block.plan)?.label || '任务计划' }}</span>
            <span v-if="block.failed" class="outcome">{{ block.failed }} 次失败</span>
            <span v-if="block.blocked" class="outcome">{{ block.blocked }} 次未启动</span>
            <span v-if="block.retried" class="outcome">重试成功</span>
            <span v-if="running(block.steps)" class="detail">{{ label(running(block.steps)) }}</span>
            <ChevronRight class="disclose"/>
          </summary>
          <div v-if="expanded.has(block.key)" class="trace-body">
            <div v-for="(step,i) in [...block.plan,...block.steps]" :key="i" class="step">
              <RotateCw v-if="step.recovered" aria-label="重试成功"/>
              <CircleAlert v-else-if="step.status === 'failed'" :aria-label="step.launchFailed ? '未启动' : '失败'"/>
              <Check v-else-if="step.status === 'completed'" aria-label="已完成"/>
              <LoaderCircle v-else-if="active(step)" class="spin"/><span v-else>·</span>
              <div class="step-body">
                <button v-if="step.kind === 'execute' && step.detail" class="command"
                  :aria-expanded="rawSteps.has(block.key + ':' + i)" title="查看命令原文" @click="toggleRaw(block.key + ':' + i)">
                  <span>{{ label(step) }}</span><ChevronRight class="disclose"/>
                </button>
                <span v-else>{{ label(step) }}</span>
                <pre v-if="rawSteps.has(block.key + ':' + i)">{{ step.detail }}</pre>
              </div>
              <small v-if="step.status === 'failed'">{{ step.launchFailed ? '未启动' : '失败' }}{{ step.recovered ? '，重试成功' : '' }}</small>
            </div>
          </div>
        </details>
      </template>
    </div>
    <div v-if="live" class="waiting" role="timer" aria-label="正在回复">
      <span class="typing" aria-hidden="true"><i/><i/><i/></span><WorkTimer :start="turn.startedAt"/>
    </div>
    <small v-if="!live && !turn.stopped && !turn.text && !turn.replyImages?.length && !files.length && !turn.otherChanges?.length">任务结束，未返回文字。</small>
    <div v-if="turn.interrupted" class="interrupted" role="status">
      <div><CircleAlert/><strong>任务中断</strong>
        <span>{{ files.length || turn.otherChanges?.length ? '重试前请核对改动' : '本轮未完成' }}</span>
        <button v-if="turn.failure" :aria-expanded="showFailure" @click="showFailure=!showFailure">详情<ChevronRight class="disclose"/></button>
      </div>
      <p v-if="showFailure">{{ turn.failure }}</p>
    </div>
    <details class="files" v-if="files.length" open>
      <summary>{{ files.length }} 个已更改的文件
        <span class="stats" v-if="files.some(file => file.added != null || file.removed != null)">
          <span class="plus" v-if="total('added')">+{{ total('added') }}</span><span class="minus" v-if="total('removed')">−{{ total('removed') }}</span>
        </span>
        <ChevronRight class="disclose"/>
      </summary>
      <div v-for="file in visibleFiles" :key="file.path" class="file">
        <div class="file-row">
          <button :title="(file.review ? '审阅 ' : '打开 ') + file.path" @click="file.review ? emit('review', file) : emit('open-file',file.path)">
            <FileCode/><span>{{ file.path.split('/').at(-1) }}</span><small v-if="directory(file.path)">{{ directory(file.path) }}</small>
          </button>
          <small class="decision" v-if="file.review === 'kept' || file.review === 'undone'">{{ file.review === 'kept' ? '已保留' : '已撤销' }}</small>
          <span v-else-if="file.added != null || file.removed != null" class="stats"><span class="plus" v-if="file.added">+{{ file.added }}</span><span class="minus" v-if="file.removed">−{{ file.removed }}</span></span>
          <small v-else>行数未知</small>
        </div>
        <button v-if="file.review" class="review" :title="'审阅变更 ' + file.path" :aria-label="'审阅变更 ' + file.path" @click="emit('review', file)"><ChevronRight /></button>
        <details v-else-if="file.preview" class="patch" @toggle="toggle('patch-'+file.path,$event)">
          <summary :aria-label="'查看差异 ' + file.path" title="查看差异"><ChevronRight class="disclose"/></summary>
          <pre v-if="expanded.has('patch-'+file.path)"><span v-for="(line,i) in file.preview.split('\n')" :key="i" :class="line.startsWith('+') ? 'added' : line.startsWith('-') ? 'deleted' : 'hunk'"><b v-if="/^[+-]/.test(line)">{{ line[0] }}</b>{{ /^[+-]/.test(line) ? line.slice(1) : line }}</span></pre>
        </details>
      </div>
      <button v-if="files.length > fileLimit" class="show-files" :aria-expanded="showAll" @click="showAll=!showAll">
        {{ showAll ? '收起列表' : '显示其余 ' + (files.length - fileLimit) + ' 个文件' }}<ChevronRight class="disclose"/>
      </button>
    </details>
    <details v-if="turn.otherChanges?.length" class="other-changes">
      <summary title="任务期间内容发生变化，无法确认修改者"><ChevronRight class="disclose"/>同期文件变化 · {{ turn.otherChanges.length }}<small>仅查看</small></summary>
      <div v-for="file in turn.otherChanges" :key="file.path" class="file-row">
        <button :title="'查看同期变化 ' + file.path" :aria-label="'查看同期变化 ' + file.path" @click="emit('review', file)">
          <FileCode/><span>{{ file.path.split('/').at(-1) }}</span><small v-if="directory(file.path)">{{ directory(file.path) }}</small>
        </button>
      </div>
    </details>
    <small v-if="turn.incomplete"><FileText/> 仅展示可确认的部分差异</small>
  </article>
</template>

<style scoped>
article { flex:none; min-width:0; overflow-wrap:anywhere; margin-bottom:16px; line-height:1.62; color:var(--text); }
.origin { font-size:11px; text-align:center; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin:4px 0 14px; }
.origin svg { width:13px; height:13px; vertical-align:-2px; margin-right:5px; }
article:first-of-type .separator { display:none; }
.separator { font-size:11px; text-align:center; color:var(--muted); margin:0 0 14px; }
.question { margin:0 0 10px auto; padding:9px 12px; background:var(--agent-bubble); border-radius:12px 12px 4px 12px; width:fit-content; max-width:94%; white-space:pre-wrap; max-height:205px; overflow:auto; }
.question > span:not(.inline) { display:flex; gap:5px; align-items:center; font-size:11px; color:var(--muted); margin-top:5px; }
.question:has(.inline) { text-wrap:balance; }
.question span.inline { padding:0 5px; overflow-wrap:anywhere; }
.author,button,.step,.waiting,summary,.file-row { display:flex; align-items:center; gap:7px; min-width:0; }
.author { white-space:nowrap; column-gap:5px; font-size:12px; color:var(--title); font-weight:600; min-height:24px; margin-bottom:5px; }
.elapsed { font-variant-numeric:tabular-nums; white-space:nowrap; }
.waiting { gap:9px; min-height:24px; margin-top:5px; }
.process { display:flex; gap:10px; align-items:center; margin:0 0 7px; }
.process::after { content:''; height:1px; flex:1; background:var(--fine); }
.process-toggle { margin-left:-4px; gap:3px; padding:2px 4px; }
.process-toggle:hover { color:var(--text); }
.process-toggle svg { width:13px; height:13px; }
.typing { display:flex; gap:3px; margin-left:2px; }
.typing i { height:4px; width:4px; background:currentColor; border-radius:50%; }
@media(prefers-reduced-motion:no-preference) {
  .typing i { animation:pulse 1.2s ease-in-out infinite; }
  .typing i:nth-child(2) { animation-delay:.15s; }
  .typing i:last-child { animation-delay:.3s; }
  @keyframes pulse { 0%,80%,100% {opacity:.25} 40% {opacity:1} }
}
.author img,.author button,.author .elapsed { flex:none; }
.author-meta { display:flex; gap:5px; min-width:0; }
.author-meta .elapsed:not(:only-child) { max-width:72%; }
@container (max-width:358px) {
  .author { flex-wrap:wrap; row-gap:0; }
  .author-meta { order:1; flex-basis:100%; padding-left:21px; }
}
.author img { height:16px; width:16px; }
.author button:first-of-type { margin-left:auto; }
.prompt-row { display:flex; justify-content:flex-end; align-items:flex-start; gap:4px; }
.prompt-row .question { margin-left:0; min-width:0; }
.message-image { padding:2px; margin-top:4px; max-width:100%; }
.message-image img { width:30px; height:24px; object-fit:contain; border-radius:3px; }
.message-image span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.prompt-row > button { flex:none; margin-top:4px; opacity:0; }
.prompt-row:hover > button,.prompt-row > button:focus-visible { opacity:1; }
.author small,.trace .detail,.file-row button span,.file-row button small,.summary,.command span { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
svg { width:14px; height:14px; flex:none; }
small,button,.waiting,.patch { font-size:12px; color:var(--muted); font-weight:400; }
button { padding:4px; border-radius:5px; }
button:hover { background:var(--hover); color:var(--accent-text); }
summary { cursor:pointer; list-style:none; padding:4px 0; }
summary::-webkit-details-marker { display:none; }
details[open] > summary .disclose,.outline[open] > summary svg,button[aria-expanded=true] .disclose { transform:rotate(90deg); }
summary:hover { color:var(--accent-text); }
.timeline { display:grid; gap:6px; grid-template-columns:minmax(0,1fr); }
.outline { margin-bottom:6px; font-size:12px; color:var(--muted); }
.outline div { padding:4px 9px; border-left:2px solid var(--fine); white-space:pre-wrap; }
.trace { min-width:0; font-size:12px; color:color-mix(in srgb,var(--muted) 90%,var(--surface)); }
.trace summary { padding:3px 5px 3px 0; gap:6px; min-height:26px; border-radius:6px; }
.trace summary:hover { background:var(--hover); color:var(--muted); }
.files > summary:hover { background:var(--hover); color:var(--text); }
.trace summary > svg:first-child { width:16px; }
.trace .disclose { opacity:.52; margin-left:auto; }
.trace summary:hover .disclose,.trace[open] > summary .disclose,summary:focus-visible .disclose { opacity:1; }
.trace .detail { flex:1; opacity:.8; }
.trace .outcome { white-space:nowrap; }
@container (max-width:350px) {
  .trace summary { gap:4px; }
  .trace .detail { display:none; }
  .trace .outcome { white-space:normal; font-size:11px; }
}
.outcome::before { content:'·'; margin-right:6px; }
.trace-body { margin:4px 0 4px 7px; border-left:1px solid var(--line); padding:0 4px 0 10px; max-height:222px; overflow:auto; }
.step { min-height:24px; gap:6px; align-items:flex-start; }
.step svg { margin-top:4px; }
.step small { margin-top:2px; flex:none; font-size:11px; color:inherit; }
.step-body { flex:1; min-width:0; white-space:pre-wrap; }
.command { width:100%; font:11px/1.6 'JetBrains Mono',Consolas,monospace; padding:3px 4px; text-align:left; }
.command svg { margin-top:0; }
.step-body pre { white-space:pre-wrap; overflow-wrap:anywhere; padding:7px; font-size:11px; max-height:145px; }
.reply { min-width:0; }
.plain { white-space:pre-wrap; }
.timeline :deep(.source-link), .timeline :deep(code:not(pre code, .source-link code)) {
  padding: .08em min(.38em, 5px);
  border-radius: .55em;
  background: color-mix(in srgb, var(--text) 6%, transparent);
  box-decoration-break: clone;
  overflow-wrap: anywhere;
}
.timeline :deep(.source-link) {
  display: inline;
  max-width: calc(100% - .16em);
  margin-inline: .08em;
  color: var(--title);
  background: color-mix(in srgb, var(--text) 9%, transparent);
  font: inherit;
  font-size: .95em;
  line-height: 1.38;
  vertical-align: baseline;
  text-align: left;
}
.timeline :deep(.source-link code) { font: inherit; }
.timeline :deep(.source-link:is(:hover, :focus-visible)) {
  background: var(--selected);
  color: var(--accent-text);
  text-decoration: underline;
  text-underline-offset: .15em;
}
.timeline :deep(.formatted > :last-child) { margin-bottom:0; }
.timeline :deep(blockquote) { margin:5px 0; border-left:2px solid var(--line); padding-left:10px; color:var(--muted); }
.timeline :deep(p),.timeline :deep(ul),.timeline :deep(ol) { margin:0 0 .55em; }
.timeline :deep(ul),.timeline :deep(ol) { padding-left:1.6em; }
.timeline :deep(:is(h1,h2,h3,h4,h5,h6)) { font-size:1.08em; margin:12px 0 4px; color:var(--title); }
.timeline :deep(code),pre { font:calc(var(--chat-size) - 1px)/1.6 'JetBrains Mono',Consolas,monospace; }
.timeline :deep(pre),pre { background:var(--canvas); border:1px solid var(--fine); padding:10px; border-radius:7px; overflow:auto; max-height:300px; }
.timeline :deep(table) { display:block; overflow:auto; border-collapse:collapse; }
.timeline :deep(:is(th,td)) { padding:4px 7px; border:1px solid var(--line); }
.files { margin-top:12px; padding:5px; border:1px solid var(--fine); border-radius:9px; background:color-mix(in srgb,var(--canvas) 22%,transparent); }
.files > summary { font-size:12px; color:var(--muted); padding:3px 6px; border-radius:5px; }
.files[open] > summary { margin-bottom:3px; }
.files > summary .disclose { margin-left:auto; }
.other-changes { margin-top:8px; font-size:12px; color:var(--muted); max-height:230px; overflow:auto; }
.other-changes summary { padding:3px 0; }
.other-changes .file-row { padding:0 6px; }
.file { position:relative; }
.file-row { padding:0 26px 0 6px; gap:6px; height:25px; border-radius:5px; }
.file-row:hover,.file-row:has(+ .patch summary:hover) { background:var(--hover); }
.file-row button { color:var(--text); padding:0; height:100%; flex:1; justify-content:flex-start; }
.file-row button:hover { color:var(--accent-text); background:transparent; }
.file-row button svg { color:var(--muted); }
.file-row button span { flex-shrink:0; max-width:calc(100% - 26px); }
.file-row button small { font-size:11px; }
.decision { color:var(--muted); font-size:11px; white-space:nowrap; }
.interrupted { margin:9px 0; color:var(--muted); font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
.interrupted > div { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.interrupted strong,.interrupted > div > svg { color:var(--diagnostic-warning); }
.interrupted button { color:var(--muted); margin-left:auto; padding:2px 0 2px 4px; gap:2px; }
.interrupted p { margin:5px 0 0; padding:6px 9px; background:var(--agent-chip); border-radius:6px; white-space:pre-wrap; max-height:120px; overflow:auto; }
.review { position:absolute; right:0; top:0; color:var(--muted); width:24px; height:25px; padding:0; justify-content:center; }
.stats { display:inline-flex; gap:5px; align-items:baseline; flex:none; font:11px/1.3 'JetBrains Mono',Consolas,monospace; }
.show-files { padding:4px 7px; margin:3px 0 0; }
.show-files svg { transform:rotate(90deg); }
.show-files[aria-expanded=true] svg { transform:rotate(-90deg); }
.plus { color:light-dark(#0c7743,#59d395); }
.minus { color:var(--diagnostic-error); }
.patch summary { position:absolute; top:0; right:0; width:24px; height:25px; justify-content:center; border-radius:5px; color:var(--muted); }
.patch summary:hover { background:var(--selected); }
pre { padding:0; margin:4px 0 6px; }
pre span { display:block; min-width:100%; width:max-content; padding:0 8px; color:var(--text); }
.hunk { font-size:11px; color:var(--muted); padding-block:2px; }
.added { background:rgba(30,180,99,.13); }
.deleted { background:rgba(225,62,80,.13); }
.patch b { display:inline-block; width:1.8em; font-weight:500; }
.added b { color:light-dark(#0c7743,#59d395); }
.deleted b { color:var(--diagnostic-error); }
@media(prefers-reduced-motion:no-preference){.spin {animation:rotate 1.5s linear infinite} @keyframes rotate{to{transform:rotate(360deg)}}}
</style>
