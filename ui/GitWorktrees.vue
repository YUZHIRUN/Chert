<script setup>
import { ref } from 'vue'
import { GitBranch, PanelsTopLeft, X } from '@lucide/vue'
import { gitProblem } from './gitWorkspace.js'
import NoticeMessage from './NoticeMessage.vue'

const props = defineProps({
  directory: String,
  request: { type: Function, required: true },
})
const emit = defineEmits(['open'])
const dialog = ref(null)
const worktrees = ref([])
const failure = ref(null)
const loading = ref(false)
const opening = ref('')
let generation = 0

async function show() {
  const request = ++generation
  const directory = props.directory
  worktrees.value = []
  failure.value = null
  loading.value = true
  dialog.value.showModal()
  try {
    const result = await props.request(directory, 'worktrees')
    if (request === generation) worktrees.value = result
  } catch (error) {
    if (request === generation) failure.value = gitProblem(error, 'worktrees')
  } finally {
    if (request === generation) loading.value = false
  }
}

async function openWorktree(worktree) {
  if (opening.value) return
  opening.value = worktree.path
  failure.value = null
  try {
    const root = await window.chert.openGitWorktree(props.directory, worktree.path)
    emit('open', root)
    dialog.value.close()
  } catch (error) {
    failure.value = gitProblem(error, 'worktrees')
  } finally {
    opening.value = ''
  }
}

defineExpose({ show })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="git-worktrees" aria-label="Git 工作树" @close="generation++"
      @cancel.prevent="!opening && dialog.close()">
      <header>
        <h2>Git 工作树</h2>
        <button type="button" aria-label="关闭工作树" :disabled="!!opening" @click="dialog.close()"><X :size="17" /></button>
      </header>
      <div class="worktree-list">
        <p v-if="loading" role="status">正在读取工作树…</p>
        <NoticeMessage v-if="failure" :notice="failure" />
        <p v-else-if="!loading && !worktrees.length">暂无工作树。</p>
        <article v-for="worktree in worktrees" :key="worktree.path">
          <div class="worktree-info">
            <strong><GitBranch :size="15" />{{ worktree.branch || (worktree.bare ? '裸仓库' : '游离 HEAD') }}</strong>
            <span :title="worktree.path">{{ worktree.path }}</span>
          </div>
          <small v-if="worktree.current" class="worktree-current">当前工作树</small>
          <small v-if="worktree.locked">已锁定</small>
          <small v-if="worktree.prunable">路径不可用</small>
          <button v-if="!worktree.current && !worktree.bare && !worktree.prunable"
            type="button" :disabled="!!opening" :title="'打开工作树 ' + worktree.path"
            :aria-label="'打开工作树 ' + (worktree.branch || worktree.path)" @click="openWorktree(worktree)">
            <PanelsTopLeft :size="15" aria-hidden="true" />{{ opening === worktree.path ? '正在打开…' : '打开' }}
          </button>
        </article>
      </div>
      <footer><button type="button" :disabled="!!opening" @click="dialog.close()">完成</button></footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.git-worktrees { width: min(570px, calc(100vw - 32px)); max-height: min(70vh, 520px); padding: 0; border-radius: 12px;
  border: 1px solid var(--popup-border); background: var(--popup-bg); color: var(--text); box-shadow: var(--popup-shadow); }
.git-worktrees[open] { display: flex; flex-direction: column; }
.git-worktrees::backdrop { background: #0f172a34; }
.git-worktrees header, .git-worktrees footer { display: flex; align-items: center; padding: 11px 14px; gap: 8px; }
.git-worktrees header { justify-content: space-between; border-bottom: 1px solid var(--fine); }
.git-worktrees footer { justify-content: flex-end; border-top: 1px solid var(--fine); }
.git-worktrees h2 { margin: 0; color: var(--title); font-size: 16px; }
.worktree-list { min-height: 0; overflow: auto; padding: 7px 14px; }
.worktree-list > p { margin: 6px 0; color: var(--muted); }
.worktree-list article { display: flex; align-items: center; gap: 8px; padding: 8px 3px; min-width: 0; }
.worktree-list article + article { border-top: 1px solid var(--fine); }
.worktree-info { display: grid; flex: 1; min-width: 0; gap: 2px; }
.worktree-info strong { display: flex; align-items: center; gap: 5px; color: var(--title); overflow-wrap: anywhere; }
.worktree-info span { color: var(--muted); text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.worktree-list small { white-space: nowrap; color: var(--muted); }
.worktree-list .worktree-current { color: var(--accent-text); }
.git-worktrees button { display: inline-flex; align-items: center; gap: 5px; padding: 4px 7px; border-radius: 5px; white-space: nowrap; }
.git-worktrees button:enabled:hover { color: var(--accent-text); background: var(--hover); }
</style>
