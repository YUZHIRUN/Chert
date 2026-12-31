<script setup>
import MicaSelect from './MicaSelect.vue'
import { isPreviewClick } from './editorGroups.js'
import { computed, nextTick, ref, watch } from 'vue'
import { Archive, ArchiveRestore, Check, ChevronDown, ChevronRight, Diff, Ellipsis, File, FolderOpen, GitBranchPlus, GitFork, GitMerge, Pencil, Trash2, Unlink, Minus, PanelsTopLeft, Plus, RefreshCw, TriangleAlert, Undo2 } from '@lucide/vue'
import FileGlyph from './FileGlyph.vue'
import GitHistory from './GitHistory.vue'
import GitWorktrees from './GitWorktrees.vue'
import AgentIcon from './AgentIcon.vue'
import PaneDivider from './PaneDivider.vue'
import NoticeMessage from './NoticeMessage.vue'
import { within, workspaceRootLabels } from './workspacePaths.js'
import MicaCheckbox from './MicaCheckbox.vue'
import { gitMark, gitParentPath, gitProblem } from './gitWorkspace.js'

const props = defineProps({
  assistantEnabled: Boolean,
  roots: { type: Array, required: true },
  directory: String,
  result: Object,
  busy: String,
  error: Object,
  historyTarget: Object,
  refresh: { type: Function, required: true },
  run: { type: Function, required: true },
  request: { type: Function, required: true },
})
const emit = defineEmits(['open-project', 'select-root', 'choose-parent', 'diff', 'reference', 'open-file', 'reveal-file', 'open-worktree', 'notification'])
const historyExpanded = ref(false)
const historyOpened = ref(false)
const workspace = ref(null)
const workspaceHeight = ref(0)
const sections = ref(null)
const sectionHeight = ref(0)
const expanded = ref({
  staged: localStorage.getItem('chert.git.stagedExpanded') !== 'false',
  working: localStorage.getItem('chert.git.workingExpanded') !== 'false',
})
const defaultRatio = 0.32
const storedRatio = Number(localStorage.getItem('chert.git.splitRatio'))
const ratio = ref(storedRatio > 0 && storedRatio < 1 ? storedRatio : null)
const bothExpanded = computed(() => expanded.value.staged && expanded.value.working)
const minimum = computed(() => Math.min(64, sectionHeight.value / 2))
const maximum = computed(() => sectionHeight.value - minimum.value)
const firstHeight = computed(() => {
  const height = ratio.value !== null || groups.value[0].entries.length
    ? sectionHeight.value * (ratio.value ?? defaultRatio)
    : 82
  return Math.min(maximum.value, Math.max(minimum.value, height))
})
const defaultChangesRatio = 0.44
const storedChangesRatio = Number(localStorage.getItem('chert.git.historySplitRatio'))
const changesRatio = ref(storedChangesRatio > 0 && storedChangesRatio < 1 ? storedChangesRatio : defaultChangesRatio)
const changesExpanded = computed(() => expanded.value.staged || expanded.value.working)
const splitHistory = computed(() => historyExpanded.value && changesExpanded.value)
const minimumChanges = computed(() => Math.min(108, workspaceHeight.value * 0.36))
const maximumChanges = computed(() => workspaceHeight.value - Math.min(190, workspaceHeight.value * 0.6))
const clampChanges = (height) => Math.max(minimumChanges.value, Math.min(maximumChanges.value, height))
const changesHeight = computed(() => clampChanges(workspaceHeight.value * changesRatio.value))

function observeHeight(element, height) {
  watch(element, (target, _, cleanup) => {
    if (!target) {
      height.value = 0
      return
    }
    const measure = () => { height.value = target.clientHeight }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(target)
    cleanup(() => observer.disconnect())
  }, { flush: 'post' })
}

observeHeight(workspace, workspaceHeight)
observeHeight(sections, sectionHeight)

function resizeHistory(height) {
  if (!workspaceHeight.value) return
  changesRatio.value = clampChanges(height) / workspaceHeight.value
  localStorage.setItem('chert.git.historySplitRatio', String(changesRatio.value))
}

function toggleHistory() {
  historyExpanded.value = !historyExpanded.value
  if (historyExpanded.value) historyOpened.value = true
}

function resize(height) {
  if (!sectionHeight.value) return
  ratio.value = Math.min(maximum.value, Math.max(minimum.value, height)) / sectionHeight.value
  localStorage.setItem('chert.git.splitRatio', String(ratio.value))
}

function resetSplit() {
  ratio.value = null
  localStorage.removeItem('chert.git.splitRatio')
}

function toggleSection(id) {
  expanded.value[id] = !expanded.value[id]
  localStorage.setItem('chert.git.' + id + 'Expanded', String(expanded.value[id]))
}

const worktreeDialog = ref(null)
const moreMenu = ref(null)
const moreButton = ref(null)
const moreOpen = ref(false)
const actionDialog = ref(null)
const actionInput = ref(null)
const actionText = ref('')
const actionAttempted = ref(false)
const actionDirectory = ref('')
const actionMode = ref('commit')
const actionEntries = ref([])
const checkout = ref(true)
const stashItems = ref([])
const selectedStash = ref('')
const loadingStashes = ref(false)
const stashError = ref(null)
let dialogRequest = 0

const branchItems = ref([])
const branchChoices = computed(() => branchItems.value.map(({ name, id }) => ({
  value: name, label: name, detail: id.slice(0, 8),
})))
const projectChoices = computed(() => Array.from(workspaceRootLabels(props.roots),
  ([value, label]) => ({ value, label, title: value })))
const branchContext = ref(null)
const branchPending = ref(false)
const branchSelection = computed(() => ['mergeBranch', 'deleteBranch'].includes(actionMode.value))
const branchLocked = computed(() => !!props.busy || !repository.value?.status.branch || repository.value.status.unborn || conflicted.value)
const actionLabels = {
  mergeBranch: { title: '合并分支', confirm: '合并' },
  deleteBranch: { title: '删除本地分支', confirm: '删除' },
  renameBranch: { title: '重命名当前分支', field: '新分支名称', confirm: '重命名' },
  commit: { title: '提交已暂存变更', field: '提交说明', confirm: '提交' },
  commitSelected: { title: '提交所选变更', field: '提交说明', confirm: '提交' },
  discard: { title: '放弃工作区变更？', confirm: '放弃变更' },
  createBranch: { title: '新建分支', field: '分支名称', confirm: '创建' },
  stashTracked: { title: '储藏已跟踪变更', field: '储藏说明（可选）', confirm: '储藏' },
  stashAll: { title: '储藏全部变更', field: '储藏说明（可选）', confirm: '储藏' },
  applyStash: { title: '应用储藏', confirm: '应用' },
}
const actionLabel = computed(() => actionLabels[actionMode.value])
const actionDisabled = computed(() => {
  if (props.busy || props.directory !== actionDirectory.value) return true
  if (branchSelection.value || actionMode.value === 'renameBranch') {
    return branchLocked.value || branchPending.value || !actionText.value.trim() ||
      actionText.value.trim() === branchContext.value?.previous ||
      (branchSelection.value && !branchItems.value.some(item => item.name === actionText.value))
  }
  if (actionMode.value === 'applyStash') return !selectedStash.value || loadingStashes.value
  if (['commit', 'commitSelected', 'createBranch'].includes(actionMode.value)) return !actionText.value.trim()
  return false
})
const nameOf = (path) => path?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
const repository = computed(() => props.result?.repository)
const parentEnabled = computed(() => repository.value && within(props.directory, repository.value.root))
const historyVersion = computed(() => {
  const status = repository.value?.status
  return JSON.stringify([status?.head, status?.branch, status?.upstream, status?.ahead, status?.behind])
})
const groups = computed(() => {
  const index = []
  const working = []
  for (const entry of repository.value?.status.entries ?? []) {
    if (entry.conflict) continue
    if (entry.index !== '.') index.push(entry)
    if (entry.worktree !== '.') working.push(entry)
  }
  return [
    { id: 'staged', label: '已暂存', staged: true, entries: index },
    { id: 'working', label: '工作区变更', staged: false, entries: working },
  ]
})
const conflictEntries = computed(() => repository.value?.status.entries.filter((entry) => entry.conflict) ?? [])
const conflicted = computed(() => conflictEntries.value.length > 0)

watch([() => props.historyTarget, () => props.directory], ([target, directory]) => {
  if (target?.directory === directory && target) {
    historyOpened.value = true
    historyExpanded.value = true
  }
}, { immediate: true })
const hasTrackedChanges = computed(() => groups.value[1].entries.some((entry) => entry.worktree !== '?'))
const labels = { M: '已修改', A: '已新增', D: '已删除', R: '已重命名', C: '已复制', T: '文件类型已变化', U: '有冲突', '?': '未跟踪' }

const selectedPaths = ref([])
const selectedGroup = ref('')
let selectionAnchor = ''
const fileMenu = ref(null)
let contextOpener
const menuEntries = computed(() => {
  const group = groups.value.find((group) => group.id === selectedGroup.value)
  return group?.entries.filter((entry) => selectedPaths.value.includes(entry.path)) ?? []
})
const singleEntry = computed(() => menuEntries.value.length === 1 ? menuEntries.value[0] : null)
const fileAvailable = computed(() => singleEntry.value && singleEntry.value.worktree !== 'D' &&
  !(singleEntry.value.index === 'D' && singleEntry.value.worktree === '.'))
const selectionBlocked = computed(() => !!props.busy || !menuEntries.value.length ||
  menuEntries.value.some((entry) => entry.conflict))
const filePath = (entry) => repository.value.root + '/' + entry.path

function pickEntry(event, group, entry) {
  if (selectedGroup.value !== group.id) {
    selectedPaths.value = []
    selectionAnchor = ''
    selectedGroup.value = group.id
  }
  const paths = group.entries.map((item) => item.path)
  const from = paths.indexOf(selectionAnchor)
  const to = paths.indexOf(entry.path)
  if (event.shiftKey && from >= 0 && to >= 0) {
    selectedPaths.value = paths.slice(Math.min(from, to), Math.max(from, to) + 1)
    return
  }
  selectionAnchor = entry.path
  if (event.ctrlKey || event.metaKey) {
    selectedPaths.value = selectedPaths.value.includes(entry.path)
      ? selectedPaths.value.filter((path) => path !== entry.path)
      : [...selectedPaths.value, entry.path]
    return
  }
  selectedPaths.value = [entry.path]
  emit('diff', { directory: props.directory, entry, staged: group.staged, preview: isPreviewClick(event) })
}

async function showFileMenu(event, group, entry) {
  const popup = fileMenu.value
  if (popup.matches(':popover-open')) popup.hidePopover()
  if (!selectedRow(group, entry)) {
    selectedGroup.value = group.id
    selectedPaths.value = [entry.path]
    selectionAnchor = entry.path
  }
  contextOpener = event.currentTarget
  const box = contextOpener.getBoundingClientRect()
  const x = event.clientX || box.left + 16
  const y = event.clientY || box.bottom
  await nextTick()
  if (!popup.isConnected || popup.matches(':popover-open')) return
  popup.showPopover()
  popup.style.left = Math.max(6, Math.min(x, innerWidth - popup.offsetWidth - 6)) + 'px'
  popup.style.top = Math.max(6, Math.min(y, innerHeight - popup.offsetHeight - 6)) + 'px'
  const first = popup.querySelector('button:not(:disabled)') ?? popup
  first.focus()
}

function closeFileMenu() {
  fileMenu.value?.hidePopover()
  if (contextOpener?.isConnected) contextOpener.focus()
}

function fileMenuKey(event) {
  if (!['Escape', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Escape') {
    closeFileMenu()
    return
  }
  const buttons = [...fileMenu.value.querySelectorAll('button:not(:disabled)')]
  const index = buttons.indexOf(document.activeElement)
  const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? 0 : index) - 1
  buttons[(next + buttons.length) % buttons.length]?.focus()
}

function selectedRow(group, entry) {
  return selectedGroup.value === group.id && selectedPaths.value.includes(entry.path)
}

function rowTitle(action, group, entry) {
  const count = selectedRow(group, entry) ? menuEntries.value.length : 1
  return action + (count > 1 ? '所选 ' + count + ' 个文件' : '')
}

function changeFiles(action, entries) {
  if (props.busy || !entries.length || entries.some(entry => entry.conflict)) return
  if (action === 'discard') return openAction(action, entries)
  return props.run(action, { paths: entries.map(entry => entry.path) })
}

function rowAction(action, group, entry) {
  return changeFiles(action, selectedRow(group, entry) ? menuEntries.value : [entry])
}

function fileAction(action) {
  const entries = menuEntries.value
  const entry = singleEntry.value
  closeFileMenu()
  switch (action) {
    case 'diff':
    case 'reference':
      if (entry) emit(action, { directory: props.directory, entry, staged: selectedGroup.value === 'staged' })
      break
    case 'open-file':
    case 'reveal-file':
      if (fileAvailable.value) emit(action, filePath(entry))
      break
    case 'stage':
    case 'unstage':
    case 'discard':
      return changeFiles(action, entries)
    default:
      return openAction(action, entries)
  }
}

function toggleMore() {
  const popup = moreMenu.value
  if (popup.matches(':popover-open')) {
    popup.hidePopover()
    return
  }
  const bounds = moreButton.value.getBoundingClientRect()
  popup.style.top = bounds.bottom + 5 + 'px'
  popup.style.left = Math.max(6, Math.min(bounds.right - 218, innerWidth - 224)) + 'px'
  popup.showPopover()
  popup.focus()
}

function showWorktrees() {
  moreMenu.value.hidePopover()
  worktreeDialog.value.show()
}

function moreAction(action) {
  moreMenu.value.hidePopover()
  moreButton.value.focus()
  return props.run(action)
}

async function openAction(mode, entries = []) {
  if (moreMenu.value.matches(':popover-open')) moreMenu.value.hidePopover()
  const request = ++dialogRequest
  const directory = props.directory
  actionDirectory.value = directory
  actionMode.value = mode
  actionEntries.value = entries
  branchItems.value = []
  branchContext.value = branchSelection.value || mode === 'renameBranch'
    ? { expected: repository.value.status.head, previous: repository.value.status.branch } : null
  actionText.value = mode === 'renameBranch' ? branchContext.value.previous : ''
  branchPending.value = branchSelection.value
  actionAttempted.value = false
  checkout.value = true
  stashItems.value = []
  selectedStash.value = ''
  stashError.value = null
  loadingStashes.value = mode === 'applyStash'
  actionDialog.value.showModal()
  await nextTick()
  actionInput.value?.focus()
  if (mode === 'renameBranch') actionInput.value?.select()
  if (branchSelection.value) {
    try {
      const items = await props.request(directory, 'options', { current: true })
      if (request !== dialogRequest || props.directory !== directory) return
      branchItems.value = items.filter(item => item.name !== branchContext.value.previous)
    } catch (error) {
      if (request === dialogRequest) stashError.value = gitProblem(error, 'options')
    } finally {
      if (request === dialogRequest) branchPending.value = false
    }
    return
  }
  if (mode !== 'applyStash') return
  try {
    const items = await props.request(directory, 'stashes')
    if (request !== dialogRequest || props.directory !== directory) return
    stashItems.value = items
    selectedStash.value = items[0]?.id ?? ''
  } catch (error) {
    if (request === dialogRequest) stashError.value = gitProblem(error, 'stashes')
  } finally {
    if (request === dialogRequest) loadingStashes.value = false
  }
}

defineExpose({ openMerge: () => { if (!branchLocked.value) return openAction('mergeBranch') } })

function closeAction() {
  dialogRequest++
  actionDialog.value?.close()
}

async function submitAction() {
  if (actionDisabled.value) return
  actionAttempted.value = true
  const action = actionMode.value
  const text = action === 'applyStash' ? selectedStash.value : actionText.value
  const paths = actionEntries.value.map((entry) => entry.path)
  const revision = branchItems.value.find(item => item.name === text)?.id
  const success = await props.run(action, {
    text, paths, checkout: action === 'createBranch' && checkout.value, ...branchContext.value, revision,
  }, true)
  if (success || (action === 'mergeBranch' && conflicted.value)) closeAction()
}

watch([actionText, selectedStash], () => { actionAttempted.value = false })
watch(groups, current => {
  const group = current.find(item => item.id === selectedGroup.value)
  if (!group || !selectedPaths.value.length) return
  const present = new Set(group.entries.map(entry => entry.path))
  selectedPaths.value = selectedPaths.value.filter(path => present.has(path))
  if (!present.has(selectionAnchor)) selectionAnchor = ''
})
watch([() => props.directory, () => repository.value?.root], () => {
  selectedGroup.value = ''
  selectedPaths.value = []
  selectionAnchor = ''
  if (fileMenu.value?.matches(':popover-open')) fileMenu.value.hidePopover()
  if (actionDialog.value?.open && !props.busy) closeAction()
})
</script>

<template>
  <section class="git-panel" aria-label="源代码管理">
    <div class="side-head git-heading">
      <strong>源代码管理</strong>
      <div class="git-toolbar">
        <button class="git-icon" aria-label="提交已暂存变更" title="提交已暂存变更" :disabled="!!busy || !groups[0].entries.length || conflicted" @click="openAction('commit')"><Check :size="16" /></button>
        <button class="git-icon" aria-label="刷新 Git 状态" title="刷新 Git 状态" :disabled="!!busy || !directory" @click="refresh([directory])"><RefreshCw :size="15" /></button>
        <button ref="moreButton" class="git-icon" aria-label="更多 Git 操作" title="更多 Git 操作"
          aria-haspopup="dialog" :aria-expanded="moreOpen" :disabled="!repository" @click="toggleMore">
          <Ellipsis :size="17" />
        </button>
        <div ref="moreMenu" class="git-more-menu" popover="auto" tabindex="-1"
          role="dialog" aria-label="更多 Git 操作"
          @toggle="moreOpen = $event.newState === 'open'"
          @keydown.esc.prevent="moreMenu.hidePopover(); moreButton.focus()">
          <button :disabled="!!busy || !groups[1].entries.length || conflicted"
            @click="moreAction('stageAll')"><Plus :size="14" />全部暂存</button>
          <button :disabled="!!busy || !hasTrackedChanges || conflicted"
            @click="moreAction('stageTracked')"><Check :size="14" />暂存已跟踪变更</button>
          <button :disabled="!!busy || !groups[0].entries.length || conflicted"
            @click="moreAction('unstageAll')"><Minus :size="14" />取消全部暂存</button>
          <hr />
          <button :disabled="!!busy || repository?.status.unborn"
            @click="openAction('createBranch')"><GitBranchPlus :size="14" />新建分支…</button>
          <button :disabled="branchLocked" @click="openAction('mergeBranch')"><GitMerge :size="14"/>合并分支…</button>
          <button :disabled="branchLocked" @click="openAction('renameBranch')"><Pencil :size="14"/>重命名当前分支…</button>
          <button :disabled="branchLocked" @click="openAction('deleteBranch')"><Trash2 :size="14"/>删除本地分支…</button>
          <button @click="showWorktrees"><PanelsTopLeft :size="14" aria-hidden="true" />Git 工作树…</button>
          <hr />
          <button :disabled="!!busy || repository?.status.unborn || conflicted || !(hasTrackedChanges || groups[0].entries.length)"
            @click="openAction('stashTracked')"><Archive :size="14" />储藏已跟踪变更…</button>
          <button :disabled="!!busy || repository?.status.unborn || conflicted || !(groups[1].entries.length || groups[0].entries.length)"
            @click="openAction('stashAll')"><Archive :size="14" />储藏全部变更…</button>
          <button :disabled="!!busy || conflicted" @click="openAction('applyStash')">
            <ArchiveRestore :size="14" />应用储藏…
          </button>
        </div>
      </div>
    </div>
    <button v-if="!roots.length" type="button" class="outline within" @click="emit('open-project')">打开 Git 工程…</button>
    <MicaSelect v-if="roots.length > 1" class="git-repository-choice" aria-label="选择 Git 工程"
      :model-value="directory" :options="projectChoices" @update:model-value="emit('select-root', $event)" />
    <div v-if="result?.parentRoot" class="git-parent-offer">
      <strong><GitFork :size="15" />在父目录发现 Git 仓库</strong>
      <span :title="result.parentRoot">{{ result.parentRoot }}</span>
      <button type="button" class="primary" :disabled="!!busy"
        :title="'显示 ' + nameOf(result.parentRoot) + ' 的全部变更'"
        @click="emit('choose-parent', directory, result.parentRoot, true)">使用此仓库</button>
    </div>
    <p v-else-if="result?.error && !repository" class="git-note">无法读取 Git 状态，请查看通知。</p>
    <p v-else-if="directory && !result" class="git-note" role="status">正在读取仓库…</p>
    <p v-else-if="result && !repository" class="git-note">当前工程不在 Git 仓库内。</p>
    <template v-if="repository">
      <div v-if="roots.length === 1 || parentEnabled" class="git-repository-name" :title="repository.root">
        <GitFork :size="15" aria-hidden="true" />
        <strong>{{ nameOf(repository.root) || repository.root }}</strong>
        <template v-if="parentEnabled">
          <small>父仓库</small>
          <button class="git-icon" type="button" title="停用父仓库" aria-label="停用父仓库" :disabled="!!busy"
            @click="emit('choose-parent', directory, repository.root, false)"><Unlink :size="14" /></button>
        </template>
      </div>
      <section v-if="conflicted" class="git-conflicts" aria-label="冲突文件">
        <h3><TriangleAlert :size="15" />冲突文件 <small>{{ conflictEntries.length }}</small></h3>
        <div class="git-conflict-files">
          <button v-for="entry in conflictEntries" :key="entry.path" type="button" class="git-file list-row"
            :aria-label="'处理冲突 ' + entry.path" :title="entry.path"
            @click="emit('diff', { directory, entry, staged: false, preview: isPreviewClick($event) })">
            <FileGlyph :name="nameOf(entry.path)" :size="15" />
            <span><strong>{{ nameOf(entry.path) }}</strong><small v-if="entry.path.includes('/')">{{ gitParentPath(entry.path) }}</small></span>
            <i class="git-mark" data-kind="U" title="合并冲突">U</i>
          </button>
        </div>
      </section>
      <div ref="workspace" class="git-workspace">
        <div id="git-change-sections" ref="sections" class="git-content"
          :class="{ 'git-content-compact': historyExpanded && !changesExpanded }"
          :style="splitHistory && workspaceHeight ? { flex: '0 0 ' + changesHeight + 'px' } : undefined">
          <template v-for="group in groups" :key="group.id">
            <PaneDivider v-if="!group.staged && bothExpanded"
              class="pane-divider-grip" horizontal label="调整暂存区和工作区比例" controls="git-staged-files"
              hint="拖动调整上下区域，双击恢复默认比例"
              :value="firstHeight" :minimum="minimum" :maximum="maximum"
              @resize="resize" @reset="resetSplit" />
            <section class="git-group" :class="{ 'git-group-open': expanded[group.id] }"
              :style="group.staged && bothExpanded && sectionHeight ? { flex: '0 0 ' + firstHeight + 'px' } : undefined"
              role="group" :aria-label="group.label">
              <h3>
                <button type="button" :aria-expanded="expanded[group.id]"
                  :aria-label="(expanded[group.id] ? '折叠' : '展开') + group.label"
                  :aria-controls="'git-' + group.id + '-files'" @click="toggleSection(group.id)">
                  <component :is="expanded[group.id] ? ChevronDown : ChevronRight" :size="14" aria-hidden="true" />
                  <span>{{ group.label }}</span>
                  <small>{{ group.entries.length }}</small>
                </button>
              </h3>
              <div v-show="expanded[group.id]" :id="'git-' + group.id + '-files'" class="git-files">
                <p v-if="!group.entries.length" class="git-note">暂无变更</p>
                <div v-for="entry in group.entries" :key="entry.path" class="git-row">
                  <button type="button" class="git-file list-row" :title="entry.path"
                    :aria-label="'查看' + group.label + '差异 ' + entry.path"
                    :aria-pressed="selectedRow(group, entry)"
                    @click="pickEntry($event, group, entry)"
                    @contextmenu.prevent="showFileMenu($event, group, entry)"
                    @keydown.shift.f10.prevent="showFileMenu($event, group, entry)"
                    @keydown.context-menu.prevent="showFileMenu($event, group, entry)">
                    <FileGlyph :name="nameOf(entry.path)" :size="15" />
                    <span><strong>{{ nameOf(entry.path) }}</strong><small v-if="entry.path.includes('/')">{{ gitParentPath(entry.path) }}</small></span>
                    <i class="git-mark" :title="labels[group.staged ? entry.index : gitMark(entry)]"
                      :data-kind="group.staged ? entry.index : gitMark(entry)">{{ group.staged ? entry.index : gitMark(entry) }}</i>
                  </button>
                  <button v-if="!group.staged" type="button" class="git-icon" :title="rowTitle('放弃变更', group, entry) + '…'"
                    :aria-label="'放弃变更 ' + entry.path" :aria-description="rowTitle('放弃变更', group, entry)" :disabled="!!busy || entry.conflict"
                    @click="rowAction('discard', group, entry)">
                    <Undo2 :size="15" />
                  </button>
                  <button type="button" class="git-icon" :title="rowTitle(group.staged ? '取消暂存' : '暂存', group, entry)"
                    :aria-description="rowTitle(group.staged ? '取消暂存' : '暂存', group, entry)"
                    :aria-label="(group.staged ? '取消暂存 ' : '暂存 ') + entry.path" :disabled="!!busy || entry.conflict"
                    @click="rowAction(group.staged ? 'unstage' : 'stage', group, entry)">
                    <component :is="group.staged ? Minus : Plus" :size="15" />
                  </button>
                </div>
              </div>
            </section>
          </template>
        </div>
        <PaneDivider v-if="splitHistory" class="pane-divider-grip" horizontal
          label="调整变更区和提交历史比例" controls="git-change-sections"
          hint="拖动调整变更区和提交历史，双击恢复默认比例"
          :value="changesHeight" :minimum="minimumChanges" :maximum="maximumChanges"
          @resize="resizeHistory" @reset="resizeHistory(workspaceHeight * defaultChangesRatio)" />
        <section class="git-group git-history-group" :class="{ 'git-group-open': historyExpanded }"
          role="group" aria-label="提交历史">
          <h3>
            <button type="button" :aria-expanded="historyExpanded"
              :aria-label="historyExpanded ? '折叠提交历史' : '展开提交历史'"
              aria-controls="git-history-content" @click="toggleHistory">
              <component :is="historyExpanded ? ChevronDown : ChevronRight" :size="14" aria-hidden="true" />
              <span>提交历史</span>
            </button>
          </h3>
          <div id="git-history-content" v-show="historyExpanded" class="git-history-content">
            <GitHistory v-if="historyOpened" :directory="directory" :request="request"
              :version="historyVersion" :visible="historyExpanded" :target="historyTarget"
              @diff="emit('diff', $event)" @notification="emit('notification', $event)" />
          </div>
        </section>
      </div>
    </template>
    <GitWorktrees ref="worktreeDialog" :directory="directory" :request="request" @open="emit('open-worktree', $event)" />
    <div ref="fileMenu" class="git-more-menu git-file-menu" popover="auto" tabindex="-1" role="menu"
      aria-label="文件变更操作" @keydown="fileMenuKey">
      <p v-if="menuEntries.length > 1" class="git-menu-selection">已选中 {{ menuEntries.length }} 个文件</p>
      <template v-if="singleEntry">
        <button role="menuitem" @click="fileAction('diff')"><Diff :size="14" />打开变更</button>
        <button v-if="assistantEnabled && !singleEntry.conflict" role="menuitem" @click="fileAction('reference')"><AgentIcon :size="14"/>将差异添加到 Chert Agent</button>
        <button role="menuitem" :disabled="!fileAvailable" @click="fileAction('open-file')"><File :size="14" />打开文件</button>
        <button role="menuitem" :disabled="!fileAvailable" @click="fileAction('reveal-file')"><FolderOpen :size="14" />在文件管理器中显示</button>
        <hr />
      </template>
      <button v-if="selectedGroup === 'staged'" role="menuitem" :disabled="selectionBlocked" @click="fileAction('unstage')">
        <Minus :size="14" />{{ singleEntry ? '取消暂存' : '取消暂存所选变更' }}
      </button>
      <template v-else>
        <button role="menuitem" :disabled="selectionBlocked" @click="fileAction('stage')">
          <Plus :size="14" />{{ singleEntry ? '暂存变更' : '暂存所选变更' }}
        </button>
        <button role="menuitem" :disabled="selectionBlocked" @click="fileAction('commitSelected')">
          <Check :size="14" />提交所选变更…
        </button>
        <button role="menuitem" :disabled="selectionBlocked" @click="fileAction('discard')">
          <Undo2 :size="14" />{{ singleEntry ? '放弃变更…' : '放弃所选变更…' }}
        </button>
      </template>
    </div>
    <Teleport to="body">
      <dialog ref="actionDialog" class="git-action-dialog" aria-labelledby="git-action-title" @cancel.prevent="!busy && closeAction()">
        <form @submit.prevent="submitAction">
          <h2 id="git-action-title">{{ actionLabel.title }}</h2>
          <p class="branch-target" v-if="branchContext">
            {{ actionMode === 'mergeBranch' ? '合并到' : '当前分支' }}
            <strong>{{ branchContext.previous }}</strong>
          </p>
          <template v-if="branchSelection">
            <p v-if="branchPending" class="git-note" role="status">正在读取分支…</p>
            <p v-else-if="!branchItems.length && !stashError" class="git-note">暂无其他本地分支。</p>
            <template v-else-if="branchItems.length">
              <label for="git-source-branch">{{ actionMode === 'mergeBranch' ? '来源分支' : '待删除分支' }}</label>
              <MicaSelect id="git-source-branch" v-model="actionText" :options="branchChoices"
                placeholder="选择本地分支" :disabled="!!busy" />
              <p class="git-note" v-if="actionMode === 'deleteBranch'">仅删除已合入当前分支的本地分支，保留远端分支。</p>
              <p class="git-note" v-else-if="actionText">将 {{ actionText }} 合并至 {{ branchContext.previous }}，可能产生合并提交。</p>
            </template>
          </template>
          <template v-else-if="actionMode === 'applyStash'">
            <p v-if="loadingStashes" class="git-note" role="status">正在读取储藏…</p>
            <p v-else-if="!stashItems.length && !stashError" class="git-note">暂无储藏。</p>
            <div v-else class="git-stash-list" role="group" aria-label="储藏记录">
              <button v-for="item in stashItems" :key="item.reference" type="button"
                :aria-pressed="selectedStash === item.id" :disabled="!!busy" @click="selectedStash = item.id">
                <span>{{ item.message }}</span><small>{{ item.reference }} · {{ item.id.slice(0, 9) }}</small>
              </button>
            </div>
          </template>
          <template v-else>
            <template v-if="actionEntries.length">
              <p class="git-note" v-if="actionMode === 'discard'">
                <strong v-if="actionEntries.length > 1">将放弃 {{ actionEntries.length }} 个文件的变更。</strong>
                <span v-if="actionEntries.some((entry) => entry.worktree !== '?')">已修改的文件将恢复到暂存区版本。</span>
                <span v-if="actionEntries.some((entry) => entry.worktree === '?')">选中的未跟踪文件将被永久删除。</span>
              </p>
              <p class="git-note" v-else>提交所选文件的当前内容，其他文件的暂存内容会保留。</p>
              <ul class="git-action-paths" aria-label="所选文件">
                <li v-for="entry in actionEntries" :key="entry.path">{{ entry.path }}</li>
              </ul>
            </template>
            <label v-if="actionLabel.field" for="git-action-input">{{ actionLabel.field }}</label>
            <textarea v-if="actionMode === 'commit' || actionMode === 'commitSelected'" id="git-action-input" ref="actionInput"
              v-model="actionText" rows="4" :disabled="!!busy" @keydown.ctrl.enter.prevent="submitAction"></textarea>
            <input v-else-if="actionLabel.field" id="git-action-input" ref="actionInput" v-model="actionText" :disabled="!!busy" />
            <label v-if="actionMode === 'createBranch'" class="git-check">
              <MicaCheckbox :checked="checkout" :disabled="!!busy" @change="checkout = $event" />创建后切换
            </label>
            <p v-else-if="actionMode === 'stashAll'" class="git-note">将包含未跟踪文件。</p>
          </template>
          <NoticeMessage v-if="stashError || (actionAttempted && error)"
            class="git-dialog-notice" :notice="stashError || error" />
          <footer>
            <button type="button" :disabled="!!busy" @click="closeAction">取消</button>
            <button type="submit" class="primary" :disabled="actionDisabled">
              {{ busy ? '正在处理…' : actionLabel.confirm }}
            </button>
          </footer>
        </form>
      </dialog>
    </Teleport>
  </section>
</template>

<style scoped>
.git-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0; }
.git-conflicts { flex: none; max-height: 26%; min-height: 62px; display: flex; flex-direction: column; border-bottom: 1px solid var(--fine); }
.git-conflicts h3 { margin: 0; padding: 6px 10px; background: var(--panel); color: #905710; display: flex; align-items: center; gap: 6px; font-size: 12px; }
:global([data-theme='dark'] .git-conflicts h3) { color: #efbb71; }
.git-conflicts h3 small { margin-inline-start: auto; color: var(--muted); }
.git-conflict-files { overflow: auto; padding: 4px 8px; }
.git-conflict-files button { width: 100%; }
.git-heading { justify-content: space-between; min-height: 41px; flex: none; }
.git-toolbar { display: flex; gap: 4px; }
.git-more-menu {
  max-height: calc(100vh - 120px);
  overflow: auto;
  position: fixed; inset: auto; margin: 0; width: min(218px, calc(100vw - 12px)); padding: 5px;
  border: 1px solid var(--popup-border); border-radius: 9px; color: var(--text);
  background: var(--popup-bg); box-shadow: var(--popup-shadow);
}
.git-menu-selection { margin: 3px 7px; padding: 3px 0; color: var(--muted); font-size: 11px; }
.git-action-paths { margin: 0; max-height: 8rem; overflow: auto; padding: 7px 10px; list-style: none;
  border: 1px solid var(--fine); border-radius: 6px; background: var(--panel); color: var(--text); overflow-wrap: anywhere; }
.git-more-menu hr { margin: 4px 3px; border: 0; border-top: 1px solid var(--fine); }
.git-more-menu:focus { outline: none; }
.git-more-menu button {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 7px 9px; border-radius: 5px; text-align: left;
}
.git-more-menu button:enabled:hover { background: var(--hover); color: var(--accent-text); }
.git-workspace, .git-content, .git-history-content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.git-content-compact { flex: none; }
.git-group + .git-group, .git-content + .git-history-group { border-top: 1px solid var(--fine); }
.git-parent-offer {
  display: grid; justify-items: start; gap: 8px; margin: 12px; padding: 12px;
  border: 1px solid var(--fine); border-radius: 9px; background: var(--surface);
}
.git-parent-offer strong, .git-repository-name {
  display: flex; align-items: center; gap: 7px; min-width: 0; color: var(--title); font-size: 13px;
}
.git-parent-offer svg, .git-repository-name > svg { flex: none; color: var(--accent-text); }
.git-parent-offer span { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.git-parent-offer button { border-radius: 6px; padding: 5px 10px; font-size: 12px; }
.git-repository-name {
  flex: none; min-height: 36px; padding: 3px 10px 3px 13px; border-bottom: 1px solid var(--fine);
}
.git-repository-name strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.git-repository-name small { flex: none; font-size: 11px; color: var(--muted); }
.git-repository-name button { flex: none; margin-left: auto; }
.git-repository-choice { margin: 8px 10px 0; flex: none; }
.git-note { margin: 5px 0; padding: 4px 7px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.git-dialog-notice {
  padding: 8px;
  border: 1px solid var(--fine);
  border-radius: 7px;
  background: var(--panel);
}
.git-group { display: flex; flex-direction: column; flex: none; min-height: 0; }
.git-group-open { flex: 1; }
.git-group > h3 { margin: 0; background: var(--surface); }
.git-group-open > h3 { border-bottom: 1px solid var(--fine); }
.git-group h3 button { display: flex; min-height: 32px; width: 100%; align-items: center; gap: 6px; padding: 4px 10px; text-align: left; font-size: 12px; color: var(--title); }
.git-group h3 button:hover { background: var(--hover); }
.git-group h3 svg, .git-group h3 small { color: var(--muted); }
.git-group h3 small { margin-left: auto; font-weight: 400; font-variant-numeric: tabular-nums; font-size: 11px; }
.git-files { flex: 1; min-height: 0; overflow: auto; padding: 4px 8px 7px; }
.git-row { display: flex; align-items: center; gap: 3px; min-width: 0; content-visibility: auto; contain-intrinsic-block-size: 29px; }
.git-file { flex: 1; min-width: 0; min-height: 29px; padding: 2px 4px; text-align: left; display: flex; align-items: center; gap: 6px; border-radius: 5px; }
.git-file > span { flex: 1; min-width: 0; }
.git-file strong, .git-file small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.git-file strong { font-weight: 550; font-size: 12px; }
.git-file small { color: var(--muted); font-size: 10px; }
.git-icon { width: 26px; height: 26px; display: grid; place-items: center; flex: none; border-radius: 6px; color: var(--muted); }
.git-icon:enabled:hover { color: var(--accent-text); background: var(--hover); }
.git-action-dialog { width: min(500px, calc(100vw - 48px)); padding: 0; border: 1px solid var(--popup-border); border-radius: 14px; background: var(--popup-bg); color: var(--text); box-shadow: var(--popup-shadow); }
.git-action-dialog::backdrop { background: #0f172a34; }
.git-action-dialog form { display: grid; grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; gap: 9px; padding: 22px; }
.git-action-dialog h2 { margin: 0 0 7px; color: var(--title); font-size: 17px; }
.branch-target { margin: 0 0 6px; color: var(--muted); }
.branch-target strong { color: var(--title); margin-left: 5px; }
#git-source-branch { width: 100%; min-height: 36px; }
.git-action-dialog :is(textarea, input) { min-width: 0; width: 100%; padding: 9px 11px; border: 1px solid var(--input); border-radius: 8px; background: var(--canvas); color: var(--text); font: inherit; }
.git-action-dialog textarea { resize: vertical; }
.git-action-dialog :is(textarea, input):focus { outline: 2px solid var(--focus); border-color: var(--primary); }
.git-stash-list { display: grid; max-height: min(260px, 40vh); overflow: auto; gap: 4px; }
.git-stash-list button { display: grid; gap: 3px; padding: 6px 8px; border-radius: 6px; text-align: left; overflow-wrap: anywhere; }
.git-stash-list button[aria-pressed='true'] { background: var(--selected); color: var(--accent-text); }
.git-stash-list small { color: var(--muted); }
.git-check { display: flex; align-items: center; gap: 5px; justify-self: start; cursor: pointer; }
.git-action-dialog footer { display: flex; justify-content: flex-end; gap: 8px; padding: 6px 0 0; border: 0; background: transparent; }
.git-action-dialog footer button { min-width: 65px; min-height: 34px; padding: 0 13px; border: 1px solid var(--input); border-radius: 7px; }
</style>
