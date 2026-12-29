<script setup>
import { nextTick, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, ChevronUp, CloudUpload, GitBranch, GitMerge, RefreshCw } from '@lucide/vue'
import { gitProblem } from './gitWorkspace.js'

const props = defineProps({
  directory: String,
  status: { type: Object, required: true },
  busy: String,
  feedback: String,
  request: { type: Function, required: true },
  run: { type: Function, required: true },
})

const emit = defineEmits(['notification', 'merge'])
const anchor = ref(null)
const popup = ref(null)
const open = ref(false)
const options = ref(null)
const remote = ref('')
let generation = 0

function close() {
  if (popup.value?.matches(':popover-open')) popup.value.hidePopover()
}

async function toggle() {
  if (popup.value.matches(':popover-open')) {
    close()
    return
  }
  const position = anchor.value.getBoundingClientRect()
  const directory = props.directory
  const turn = ++generation
  options.value = null
  popup.value.style.left = Math.max(6, Math.min(position.left, innerWidth - 312)) + 'px'
  popup.value.style.bottom = innerHeight - position.top + 6 + 'px'
  popup.value.showPopover()
  popup.value.focus()
  try {
    const result = await props.request(directory, 'options')
    if (turn !== generation) return
    options.value = result
    remote.value = result.remotes.includes('origin') ? 'origin' : result.remotes[0] ?? ''
  } catch (error) {
    if (turn === generation) {
      close()
      anchor.value?.focus()
      emit('notification', gitProblem(error, 'options'))
    }
  }
}

function changed(event) {
  open.value = event.newState === 'open'
  if (!open.value) generation++
}

async function run(action, options) {
  close()
  await nextTick()
  anchor.value?.focus()
  await props.run(action, options)
}

watch(() => props.directory, close)
</script>

<template>
  <div class="git-status">
    <button ref="anchor" class="git-status-anchor" type="button" aria-label="Git 分支与同步"
      title="Git 分支与同步" aria-haspopup="dialog" :aria-expanded="open"
      @click="toggle" @keydown.up.prevent="toggle">
      <GitBranch :size="13" aria-hidden="true" />
      <span>{{ status.branch || '游离 HEAD' }}</span>
      <RefreshCw v-if="busy" :size="12" aria-hidden="true" class="busy-icon" />
      <ChevronUp v-else :size="11" aria-hidden="true" />
    </button>
    <span v-if="busy || feedback" class="git-status-feedback" role="status" :title="feedback">
      {{ busy ? '正在处理 Git 操作…' : feedback }}
    </span>
    <div ref="popup" popover="auto" tabindex="-1" role="dialog" aria-label="Git 分支与同步"
      class="git-status-popup" @toggle="changed" @keydown.esc.prevent="close(); anchor.focus()">
      <p v-if="status.upstream" class="git-upstream">
        <strong>{{ status.upstream }}</strong><span>领先 {{ status.ahead }} · 落后 {{ status.behind }}</span>
      </p>
      <div class="git-status-actions">
        <button type="button" :disabled="!!busy || !options?.remotes.length" @click="run('fetch', { text: remote })"><RefreshCw :size="14" />获取</button>
        <button type="button" :disabled="!!busy || !status.upstream" @click="run('pull')"><ArrowDown :size="14" />拉取</button>
        <button v-if="status.upstream" type="button" :disabled="!!busy" @click="run('push')"><ArrowUp :size="14" />推送</button>
        <button v-else type="button" :disabled="!!busy || !remote || !status.branch || status.unborn" @click="run('push', { text: remote })"><CloudUpload :size="14" />发布分支</button>
      </div>
      <label v-if="options?.remotes.length > 1" class="git-remotes">
        远端
        <select v-model="remote" aria-label="选择 Git 远端">
          <option v-for="name in options.remotes" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <button type="button" class="merge-branch" :disabled="!!busy || !status.branch || status.unborn || status.entries.some(entry => entry.conflict)"
        @click="close(); emit('merge')"><GitMerge :size="14"/>合并分支…</button>
      <div class="git-branches">
        <div class="git-branches-heading">切换分支</div>
        <p v-if="!options" role="status">正在读取分支…</p>
        <p v-else-if="!options.branches.length">暂无本地分支</p>
        <button v-for="branch in options?.branches ?? []" :key="branch" type="button" class="list-row"
          :aria-current="branch === status.branch ? 'true' : undefined" :title="branch"
          :disabled="!!busy || branch === status.branch" @click="run('switch', { text: branch })">
          <GitBranch :size="13" aria-hidden="true" /><span>{{ branch }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.git-status { display: flex; align-items: center; min-width: 0; gap: 6px; }
.git-status-anchor { display: flex; align-items: center; gap: 5px; padding: 2px 6px; border-radius: 4px; min-width: 0; color: var(--muted); }
.git-status-anchor:hover, .git-status-anchor[aria-expanded='true'] { background: var(--hover); color: var(--accent-text); }
.git-status-anchor span, .git-status-feedback, .git-branches button span, .git-upstream strong {
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.git-status-anchor span { max-width: min(220px, 30vw); }
.git-status-feedback { max-width: min(280px, 25vw); }
.git-status-popup {
  position: fixed; inset: auto; margin: 0; width: min(300px, calc(100vw - 12px)); max-height: calc(100vh - 42px); overflow: auto;
  box-sizing: border-box; padding: 6px; border: 1px solid var(--popup-border); border-radius: 9px;
  background: var(--popup-bg); color: var(--text); box-shadow: var(--popup-shadow); font-size: 12px;
}
.merge-branch { width: 100%; }
.git-upstream strong { overflow: hidden; text-overflow: ellipsis; }
.git-upstream { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin: 0; padding: 7px 9px; color: var(--muted); }
.git-upstream span { white-space: nowrap; }
.git-status-actions, .git-branches { display: grid; }
.git-status-popup button { display: flex; align-items: center; gap: 8px; text-align: left; min-width: 0; padding: 6px 8px; border-radius: 5px; }
.git-status-popup button:not(:disabled):hover { background-color: var(--hover); color: var(--accent-text); }
.git-branches button { padding-block: 5px; }
.git-branches button[aria-current] { opacity: 1; }
.git-branches { max-height: 36vh; overflow: auto; border-top: 1px solid var(--fine); margin-top: 4px; padding-top: 4px; }
.git-branches-heading, .git-branches p { margin: 0; padding: 5px 8px; color: var(--muted); overflow-wrap: anywhere; }
.git-remotes { display: flex; align-items: center; gap: 8px; padding: 4px 8px; color: var(--muted); }
.git-remotes select { flex: 1; min-width: 0; padding: 4px; border: 1px solid var(--input); border-radius: 5px; color: var(--text); background: var(--surface); }
.busy-icon { animation: git-status-spin 1s linear infinite; }
@keyframes git-status-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .busy-icon { animation: none; } }
</style>
