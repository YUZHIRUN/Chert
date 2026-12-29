<script setup>
import { isPreviewClick } from './editorGroups.js'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue'
import {
  ChevronsDown,
  ChevronsUp,
  Crosshair,
  ChevronDown,
  ChevronRight,
} from '@lucide/vue'

import { problemDescription } from './diagnosticLevels.js'
import FileGlyph from './FileGlyph.vue'
import { owningRoot, pathKey, within, workspaceRootLabels } from './workspacePaths.js'

const props = defineProps({
  roots: { type: Array, required: true },
  active: String,
  revision: Number,
  gitMarks: Map,
  gitIgnored: Set,
  treeProblems: Map,
  perform: Function,
})
const emit = defineEmits(['open', 'error', 'remove-root'])
const tree = ref(null)
const collapsedRoots = shallowReactive(new Set())
const expanded = shallowReactive(new Set())
const entriesByPath = shallowReactive(new Map())
const pending = shallowReactive(new Map())
const failed = shallowReactive(new Set())
const busy = ref(false)
let generation = 0
let navigation = 0

const rootLabels = computed(() => workspaceRootLabels(props.roots))
const canReveal = computed(() => !!owningRoot(props.active, props.roots))
const visible = computed(() => {
  const rows = []
  function appendChildren(directory, depth, parentIgnored) {
    for (const entry of entriesByPath.get(directory) ?? []) {
      if (rootLabels.value.has(entry.path)) continue
      const ignored = !props.gitMarks?.has(pathKey(entry.path)) &&
        (parentIgnored || props.gitIgnored?.has(pathKey(entry.path)))
      const problems = props.treeProblems?.get(pathKey(entry.path))
      rows.push({ ...entry, depth, ignored, problems })
      if (entry.directory && expanded.has(entry.path)) appendChildren(entry.path, depth + 1, ignored)
    }
  }
  for (const [path, name] of rootLabels.value) {
    rows.push({ path, name, depth: 0, directory: true, root: true })
    if (!collapsedRoots.has(path)) appendChildren(path, 1, props.gitIgnored?.has(pathKey(path)))
  }
  return rows
})
const closedFolders = computed(() =>
  visible.value.filter((entry) => entry.directory && !isOpen(entry)),
)
function isOpen(entry) {
  return entry.root ? !collapsedRoots.has(entry.path) : expanded.has(entry.path)
}

function load(path, refresh = false) {
  if (!refresh && entriesByPath.has(path)) return Promise.resolve(entriesByPath.get(path))
  if (pending.has(path)) return pending.get(path)
  const current = generation
  failed.delete(path)
  const request = window.chert
    .list(path)
    .then((entries) => {
      if (current === generation) {
        entriesByPath.set(path, entries)
        return entries
      }
      return []
    })
    .catch((error) => {
      if (current === generation) {
        failed.add(path)
        entriesByPath.delete(path)
        emit('error', error.message)
      }
      return []
    })
    .finally(() => {
      if (pending.get(path) === request) pending.delete(path)
    })
  pending.set(path, request)
  return request
}

function expand(entry) {
  if (entry.root) collapsedRoots.delete(entry.path)
  else expanded.add(entry.path)
  return load(entry.path)
}

function activate(entry, event) {
  ++navigation
  if (!entry.directory) emit('open', entry.path, isPreviewClick(event))
  else if (!isOpen(entry)) expand(entry)
  else if (entry.root) collapsedRoots.add(entry.path)
  else expanded.delete(entry.path)
}

function collapseAll() {
  ++navigation
  expanded.clear()
  collapsedRoots.clear()
  if (props.roots.length > 1) {
    for (const path of props.roots) collapsedRoots.add(path)
  }
}

async function expandLevel() {
  const current = generation
  ++navigation
  busy.value = true
  await Promise.all(closedFolders.value.map(expand))
  if (current === generation) busy.value = false
}

async function reveal() {
  const target = props.active
  const current = generation
  const turn = ++navigation
  const currentTarget = () =>
    current === generation && turn === navigation && target === props.active
  let directory = owningRoot(target, props.roots)
  if (!directory) return
  collapsedRoots.delete(directory)
  while (currentTarget()) {
    const entries = await load(directory)
    if (!currentTarget()) return
    const next = entries.find((entry) => entry.directory && within(target, entry.path))
    if (!next) {
      await nextTick()
      if (!currentTarget()) return
      const row = tree.value?.querySelector('.tree-row.selected')
      if (row) row.scrollIntoView({ block: 'nearest' })
      else if (!failed.has(directory)) emit('error', '当前文件在项目树中找不到。')
      return
    }
    directory = next.path
    expanded.add(directory)
  }
}

const fileClipboard = defineModel('fileClipboard', { required: true })
const selection = ref([])
const anchor = ref('')
const context = ref(null)
const menuElement = ref(null)
const nameDialog = ref(null)
const nameField = ref(null)
const naming = ref(null)
const name = ref('')
const nameError = ref('')
const submitting = ref(false)
let contextOpener, nameOpener

function select(entry, event) {
  if (event.shiftKey && !entry.root && anchor.value) {
    const rows = visible.value.filter((item) => !item.root).map((item) => item.path)
    const from = rows.indexOf(anchor.value)
    const to = rows.indexOf(entry.path)
    if (from >= 0 && to >= 0) {
      selection.value = rows.slice(Math.min(from, to), Math.max(from, to) + 1)
      return
    }
  }
  anchor.value = entry.path
  if ((event.ctrlKey || event.metaKey) && !entry.root) {
    selection.value = selection.value.includes(entry.path)
      ? selection.value.filter((path) => path !== entry.path)
      : [...selection.value.filter((path) => !props.roots.includes(path)), entry.path]
  } else {
    selection.value = [entry.path]
    activate(entry, event)
  }
}

function selectedEntries(entry) {
  if (!selection.value.includes(entry.path)) return [entry]
  return visible.value.filter((item) => selection.value.includes(item.path))
}

function topEntries(entries) {
  return entries.filter(
    (item) =>
      !entries.some(
        (parent) => parent !== item && parent.directory && within(item.path, parent.path),
      ),
  )
}
function parentOf(path) {
  const last = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const root = owningRoot(path, props.roots)
  const parent = path.slice(0, last)
  return root && pathKey(parent) === pathKey(root) ? root : parent
}

function setClipboard(entries, cut) {
  fileClipboard.value = {
    paths: topEntries(entries)
      .filter((item) => !item.root)
      .map((item) => item.path),
    cut,
  }
}

async function paste(entry) {
  const clipboard = fileClipboard.value
  if (!clipboard?.paths.length) return
  const results = await props.perform(
    'treeTransfer',
    clipboard.paths,
    entry.directory ? entry.path : parentOf(entry.path),
    !clipboard.cut,
  )
  if (clipboard.cut) {
    const done = new Set(results.map((result) => result.from))
    fileClipboard.value = { paths: clipboard.paths.filter((path) => !done.has(path)), cut: true }
    for (const result of results) moveSelection(result)
  }
}

function moveSelection({ from, path }) {
  const remap = (current) =>
    current === from || within(current, from) ? path + current.slice(from.length) : current
  selection.value = selection.value.map(remap)
  const directories = [...expanded].map(remap)
  expanded.clear()
  for (const directory of directories) expanded.add(directory)
}

async function startNaming(mode, entry) {
  naming.value = { mode, entry }
  name.value = mode === 'rename' ? entry.name : ''
  nameError.value = ''
  nameOpener = contextOpener || document.activeElement
  await nextTick()
  nameDialog.value.showModal()
  nameField.value.focus()
  nameField.value.select()
}

function closeNaming() {
  if (submitting.value) return
  nameDialog.value?.close()
  if (nameOpener?.isConnected) nameOpener.focus()
}

async function submitName() {
  const { mode, entry } = naming.value
  submitting.value = true
  try {
    if (mode === 'rename') {
      const result = await props.perform('treeRename', entry.path, name.value)
      moveSelection(result)
    } else {
      const created = await props.perform('treeCreate', entry.path, name.value, mode === 'folder')
      if (!entry.root) expanded.add(entry.path)
      collapsedRoots.delete(owningRoot(entry.path, props.roots))
      selection.value = [created]
    }
    submitting.value = false
    closeNaming()
  } catch (error) {
    nameError.value = String(error?.message || error).replace(
      /^Error invoking remote method '[^']+': (Error: )?/,
      '',
    )
  } finally {
    submitting.value = false
  }
}

const actions = computed(() => {
  if (!context.value) return []
  const { entry, entries } = context.value
  const paths = topEntries(entries).map((item) => item.path)
  const single = entries.length === 1
  const actions = []
  if (single && !entry.directory)
    actions.push({ label: '打开', run: () => emit('open', entry.path, false) })
  if (single && entry.directory)
    actions.push(
      { label: '新建文件…', run: () => startNaming('file', entry) },
      { label: '新建文件夹…', run: () => startNaming('folder', entry) },
    )
  if (single)
    actions.push({
      label: '在系统文件管理器中显示',
      run: () => props.perform('treeReveal', entry.path),
    })
  if (!entries.some((item) => item.root))
    actions.push(
      { label: '剪切', keys: 'Ctrl+X', run: () => setClipboard(entries, true), separator: true },
      { label: '复制', keys: 'Ctrl+C', run: () => setClipboard(entries, false) },
    )
  if (single && entry.directory)
    actions.push({
      label: '粘贴',
      keys: 'Ctrl+V',
      disabled: !fileClipboard.value?.paths.length,
      run: () => paste(entry),
    })
  actions.push(
    { label: '复制路径', separator: true, run: () => props.perform('treeCopyPath', paths, false) },
    { label: '复制相对路径', run: () => props.perform('treeCopyPath', paths, true) },
  )
  if (single && !entry.root)
    actions.push({
      label: '重命名…',
      keys: 'F2',
      separator: true,
      run: () => startNaming('rename', entry),
    })
  if (!entries.some((item) => item.root))
    actions.push({
      label: '移至回收站…',
      keys: 'Delete',
      run: () => props.perform('treeTrash', paths),
    })
  if (single && entry.root)
    actions.push({
      label: '从工作区移除文件夹',
      separator: true,
      run: () => emit('remove-root', entry.path),
    })
  return actions
})

function contextEntry() {
  const root = owningRoot(anchor.value, props.roots) ?? props.roots[0]
  return visible.value.find((item) => item.root && item.path === root)
}
async function openContext(event, entry = contextEntry()) {
  if (!entry) return
  if (!selection.value.includes(entry.path)) selection.value = [entry.path]
  anchor.value = entry.path
  const opener = event.target.closest('.tree-row') || tree.value
  const box = opener.getBoundingClientRect()
  const x = event.clientX || box.left + 16
  const y = event.clientY || box.bottom
  contextOpener = opener
  context.value = { entry, entries: selectedEntries(entry), x, y }
  await nextTick()
  if (!menuElement.value) return
  const size = menuElement.value.getBoundingClientRect()
  context.value.x = Math.max(4, Math.min(x, innerWidth - size.width - 8))
  context.value.y = Math.max(4, Math.min(y, innerHeight - size.height - 8))
  menuElement.value.querySelector('button:not(:disabled)')?.focus()
}

function dismissContext(restoreFocus = false) {
  context.value = null
  if (restoreFocus && contextOpener?.isConnected) contextOpener.focus()
}

function outsideContext(event) {
  if (context.value && !menuElement.value?.contains(event.target)) dismissContext()
}
function contextKeys(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    dismissContext(true)
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const items = [...menuElement.value.querySelectorAll('button:not(:disabled)')]
    const index = items.indexOf(document.activeElement)
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
}

async function runAction(action) {
  dismissContext(true)
  try {
    await action()
  } catch (error) {
    emit('error', error.message)
  }
}

function treeKeys(event) {
  const path = event.target.closest('.tree-row')?.dataset.path
  const entry = visible.value.find((item) => item.path === path) ?? contextEntry()
  if (!entry) return
  const entries = selectedEntries(entry)
  const key = event.key.toLowerCase()
  const mod = event.ctrlKey || event.metaKey
  const regular = entries.every((item) => !item.root)
  let action
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
    action = () => openContext(event, entry)
  else if (mod && key === 'x' && regular) action = () => setClipboard(entries, true)
  else if (mod && key === 'c' && regular) action = () => setClipboard(entries, false)
  else if (mod && key === 'v') action = () => paste(entry)
  else if (event.key === 'Delete' && regular)
    action = () =>
      props.perform(
        'treeTrash',
        topEntries(entries).map((item) => item.path),
      )
  else if (event.key === 'F2' && !entry.root && entries.length === 1)
    action = () => startNaming('rename', entry)
  else if (event.key === 'Escape' && fileClipboard.value?.cut)
    action = () => {
      fileClipboard.value = null
    }
  if (action) {
    event.preventDefault()
    contextOpener = event.target
    runAction(action)
  }
}
onMounted(() => window.addEventListener('pointerdown', outsideContext))

watch(
  [() => props.roots, () => props.revision],
  async ([roots], previous) => {
    const current = ++generation
    ++navigation
    busy.value = false
    if (roots !== previous?.[0]) {
      dismissContext()
      for (const path of [...collapsedRoots]) if (!roots.includes(path)) collapsedRoots.delete(path)
      for (const path of [...expanded]) if (!owningRoot(path, roots)) expanded.delete(path)
      for (const path of entriesByPath.keys())
        if (!owningRoot(path, roots)) entriesByPath.delete(path)
      selection.value = selection.value.filter((path) => owningRoot(path, roots))
    }
    pending.clear()
    failed.clear()
    async function refresh(directory) {
      const entries = await load(directory, true)
      if (current !== generation) return
      await Promise.all(
        entries
          .filter((entry) => entry.directory && expanded.has(entry.path))
          .map((entry) => refresh(entry.path)),
      )
    }
    await Promise.all(roots.map(refresh))
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outsideContext)
  ++generation
})
</script>

<template>
  <div class="project-tools side-head">
    <h2>项目</h2>
    <div role="group" aria-label="项目文件树操作">
      <button aria-label="定位当前文件" title="定位当前文件" :disabled="!canReveal" @click="reveal">
        <Crosshair :size="15" />
      </button>
      <button
        aria-label="展开一级"
        title="展开一级"
        :disabled="busy || !closedFolders.length"
        @click="expandLevel"
      >
        <ChevronsDown :size="15" />
      </button>
      <button
        aria-label="折叠所有目录"
        title="折叠所有目录"
        :disabled="!expanded.size && (roots.length < 2 || collapsedRoots.size === roots.length)"
        @click="collapseAll"
      >
        <ChevronsUp :size="15" />
      </button>
    </div>
  </div>
  <div
    ref="tree"
    class="tree-scroll"
    role="group"
    aria-label="项目文件"
    tabindex="0"
    @contextmenu.self.prevent="openContext($event)"
    @keydown="treeKeys"
  >
    <template v-for="entry in visible" :key="entry.path">
      <button
        class="tree-row list-row"
        :class="{
          'tree-root': entry.root,
          selected: active && pathKey(active) === pathKey(entry.path),
          'tree-picked': selection.includes(entry.path),
          'tree-cut': fileClipboard?.cut && fileClipboard.paths.includes(entry.path),
          'tree-ignored': entry.ignored,
        }"
        :style="{ '--depth': entry.depth }"
        :title="entry.ignored ? entry.path + '\n已被 Git 忽略' : entry.path"
        :aria-description="entry.problems
          ? problemDescription(entry.problems)
          : entry.ignored ? '已被 Git 忽略' : undefined"
        :data-diagnostic="entry.problems?.kind"
        :aria-expanded="entry.directory ? isOpen(entry) : undefined"
        :data-path="entry.path"
        @click="select(entry, $event)"
        @contextmenu.prevent.stop="openContext($event, entry)"
      >
        <component
          v-if="entry.directory"
          :is="isOpen(entry) ? ChevronDown : ChevronRight"
          :size="12"
        />
        <span v-else class="tree-space" />
        <FileGlyph
          :name="entry.name"
          :folder="entry.directory"
          :open="entry.directory && isOpen(entry)"
          :project="entry.root"
          :size="15"
        />
        <span class="tree-name">{{ entry.name }}</span>
        <span v-if="entry.problems" class="tree-problem-count" :class="{ 'tree-folder-problems': entry.directory }"
          :title="problemDescription(entry.problems)" aria-hidden="true">
          {{ entry.problems.errors + entry.problems.warnings + entry.problems.hints }}
        </span>
        <span v-if="gitMarks?.get(pathKey(entry.path))" class="git-mark" :data-kind="gitMarks.get(pathKey(entry.path))" aria-hidden="true">{{ gitMarks.get(pathKey(entry.path)) }}</span>
      </button>
      <div
        v-if="
          entry.directory &&
          isOpen(entry) &&
          pending.has(entry.path) &&
          !entriesByPath.has(entry.path)
        "
        class="tree-note tree-child-note"
        :style="{ '--depth': entry.depth }"
      >
        正在读取…
      </div>
      <div
        v-else-if="entry.directory && isOpen(entry) && entriesByPath.get(entry.path)?.length === 0"
        class="tree-note tree-child-note"
        :style="{ '--depth': entry.depth }"
      >
        空文件夹
      </div>
    </template>
  </div>
  <Teleport to="body">
    <div
      v-if="context"
      ref="menuElement"
      class="menu-list tree-context"
      role="menu"
      aria-label="项目文件操作"
      :style="{ left: context.x + 'px', top: context.y + 'px' }"
      @keydown="contextKeys"
    >
      <div
        v-for="action in actions"
        :key="action.label"
        :class="{ 'tree-menu-divider': action.separator }"
      >
        <button
          role="menuitem"
          :aria-label="action.label"
          :disabled="action.disabled"
          @click="runAction(action.run)"
        >
          <span>{{ action.label }}</span
          ><kbd v-if="action.keys">{{ action.keys }}</kbd>
        </button>
      </div>
    </div>
    <dialog
      ref="nameDialog"
      class="tree-name-dialog"
      aria-labelledby="tree-name-title"
      @cancel.prevent="closeNaming"
    >
      <form v-if="naming" @submit.prevent="submitName">
        <h2 id="tree-name-title">
          {{
            naming.mode === 'rename'
              ? '重命名'
              : naming.mode === 'folder'
                ? '新建文件夹'
                : '新建文件'
          }}
        </h2>
        <label for="tree-entry-name">名称</label>
        <input
          id="tree-entry-name"
          ref="nameField"
          v-model="name"
          autocomplete="off"
          :disabled="submitting"
          @input="nameError = ''"
        />
        <p v-if="nameError" role="alert">{{ nameError }}</p>
        <div class="tree-name-actions">
          <button type="button" class="outline" :disabled="submitting" @click="closeNaming">
            取消
          </button>
          <button type="submit" class="primary" :disabled="!name || submitting">
            {{ naming.mode === 'rename' ? '重命名' : '创建' }}
          </button>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>
