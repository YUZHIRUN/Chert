<script setup>
import {
  ref,
  computed,
  shallowReactive,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
  markRaw,
  defineAsyncComponent,
} from 'vue'
import {
  Files,
  Search,
  Settings,
  FolderOpen,
  FilePlus2,
  FileCode2,
  FileText,
  Folder,
  ChevronRight,
  X,
  Minus,
  Square,
  CircleAlert,
  Check,
  Sun,
  Moon,
  Monitor,
} from '@lucide/vue'
import SettingsDialog from './SettingsDialog.vue'
import flintMark from './chert-flint.svg'
import FileTree from './FileTree.vue'
import { workspacePathLabel } from './workspacePaths.js'
const CodePane = defineAsyncComponent(() => import('./EditorPane.vue'))
const api = window.chert
const roots = ref([])
const root = computed(() => roots.value[0] || ''),
  recent = ref([]),
  tabs = shallowReactive([]),
  activeId = ref(''),
  pane = ref(null)
const sidebar = ref('files'),
  menu = ref(''),
  message = ref(''),
  pos = ref({ line: 1, column: 1 })
const matches = ref([]),
  searching = ref(false),
  settings = ref(null),
  searchBox = ref(null),
  finding = ref(false)
const searchMode = ref('content')
const textQuery = ref(''),
  fileQuery = ref('')
const activeQuery = computed({
  get: () => (searchMode.value === 'file' ? fileQuery.value : textQuery.value),
  set: (value) => {
    if (searchMode.value === 'file') fileQuery.value = value
    else textQuery.value = value
  },
})
const searchInfo = ref('')
const groups = computed(() => {
  const grouped = new Map()
  if (searchMode.value === 'content')
    for (const hit of matches.value) {
      if (!grouped.has(hit.path)) grouped.set(hit.path, [])
      grouped.get(hit.path).push(hit)
    }
  return grouped
})
const appearance = ref(localStorage.getItem('chert.theme') || 'system'),
  fontSize = ref(Math.max(10, Math.min(26, Number(localStorage.getItem('chert.font')) || 14)))
const themes = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
]
const currentTheme = computed(
  () => themes.find(({ value }) => value === appearance.value) ?? themes[0],
)
const themeTrigger = ref(null)
const showLineNumbers = ref(localStorage.getItem('chert.lines') !== 'false')
const wrapLines = ref(localStorage.getItem('chert.wrap') === 'true')
const lineField = ref(null),
  lineInput = ref(''),
  lineError = ref(''),
  lineBar = ref(false)
let pendingJump
const media = matchMedia('(prefers-color-scheme: dark)'),
  systemDark = ref(media.matches)
const dark = computed(() =>
  appearance.value === 'system' ? systemDark.value : appearance.value === 'dark',
)
const active = computed(() => tabs.find((tab) => tab.id === activeId.value))
const fileName = (path) => (path || '').split(/[\\/]/).pop() || path || ''
const textOf = (tab) => (tab.state ? tab.state.doc.toString() : tab.text)
const codeLanguages = {
  c: 'c',
  h: 'cpp',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  rs: 'rust',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  md: 'markdown',
}
const names = {
  c: 'C',
  cpp: 'C++',
  rust: 'Rust',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON',
  markdown: 'Markdown',
  text: '纯文本',
}
const languageOf = (path) =>
  codeLanguages[(fileName(path).split('.').pop() || '').toLowerCase()] || 'text'
const treeRevision = ref(0)
const autoSave = ref(localStorage.getItem('chert.autoSave') === 'true')
const treeMutation = ref(false)
const fileClipboard = ref(null)
const checking = new Set()
let stopWatching,
  watchOutside,
  saveTimer,
  nextTabId = 0
let untitled = 0,
  searchGeneration = 0,
  timer,
  navGeneration = 0
function fail(error) {
  message.value = String(error?.message || error).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  )
}
function safe(action) {
  menu.value = ''
  Promise.resolve().then(action).catch(fail)
}
function activate(tab) {
  ++navGeneration
  pendingJump = null
  lineBar.value = false
  activeId.value = tab.id
}
function place(tab, line, column, needle = '') {
  if (activeId.value !== tab.id) return
  pendingJump = { id: tab.id, line, column, needle }
  nextTick(flushJump)
}
function flushJump() {
  if (!pane.value || pendingJump?.id !== activeId.value) return
  const point = pendingJump
  pendingJump = null
  pane.value.jump(point.line, point.column, point.needle)
}
watch(activeId, async () => {
  await nextTick()
  document
    .querySelector('.documents .tab-current')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
})
watch(pane, flushJump, { flush: 'post' })
function showLineBar() {
  if (!active.value) return
  lineInput.value = String(pos.value.line)
  lineError.value = ''
  lineBar.value = true
  nextTick(() => {
    lineField.value?.focus()
    lineField.value?.select()
  })
}
function dismissLineBar() {
  lineBar.value = false
  pane.value?.focus()
}
function submitLine() {
  const match = /^(\d+)(?:[:：](\d+))?$/.exec(lineInput.value.trim())
  const line = Number(match?.[1]),
    column = Number(match?.[2] ?? 1)
  const doc = active.value?.state?.doc
  if (
    !doc ||
    !match ||
    line < 1 ||
    line > doc.lines ||
    column < 1 ||
    column > doc.line(line).length + 1
  ) {
    lineError.value = '请输入有效的行号和列号。'
    return
  }
  lineBar.value = false
  place(active.value, line - 1, column - 1)
}
function inProject(path, project) {
  if (!path || !project) return false
  const normalizedRoot = project.replaceAll('\\', '/').replace(/\/$/, '')
  return path.replaceAll('\\', '/').startsWith(normalizedRoot + '/')
}
function addFile(data) {
  if (!data) return
  let tab = tabs.find((t) => t.path && t.path === data.path)
  if (!tab) {
    const id = String(++nextTabId)
    if (!data.path) untitled++
    tab = shallowReactive({
      id,
      path: data.path || '',
      name: data.path ? fileName(data.path) : '未命名 ' + untitled,
      text: data.text ?? '',
      eol: data.eol || 'LF',
      version: data.version,
      fileRevision: 0,
      conflict: false,
      failedAutoSave: null,
      missing: false,
      readOnly: !!data.readOnly,
      state: null,
      baseline: null,
      dirty: false,
      saving: false,
      language: languageOf(data.path),
    })
    tabs.push(tab)
  }
  activate(tab)
  return tab
}
async function openPath(path) {
  const turn = ++navGeneration
  const existing = tabs.find((t) => t.path === path)
  if (existing) {
    activate(existing)
    return existing
  }
  const result = await api.open(path)
  if (turn === navGeneration) return addFile(result)
}
async function changeRoot(path) {
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  const result = path ? await api.recent(path) : await api.chooseRoot()
  if (result) {
    if (root.value !== result) fileClipboard.value = null
    roots.value = [result]
    recent.value = [result, ...recent.value.filter((v) => v !== result)].slice(0, 8)
    sidebar.value = 'files'
    textQuery.value = ''
    fileQuery.value = ''
  }
}
async function addRoot() {
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  const path = await api.addRoot()
  if (path && !roots.value.includes(path)) roots.value = [...roots.value, path]
  if (path) sidebar.value = 'files'
}
async function removeRoot(path) {
  if (treeMutation.value) throw Error('请等待当前文件操作完成。')
  roots.value = await api.removeRoot(path)
  fileClipboard.value = null
}
async function closeTab(tab) {
  if (tab.saving) return
  if (tab.dirty && !(await api.discard())) return
  const index = tabs.indexOf(tab)
  if (index < 0) return
  ++navGeneration
  lineBar.value = false
  tabs.splice(index, 1)
  if (activeId.value === tab.id) activeId.value = (tabs[index] || tabs[index - 1])?.id || ''
  if (tab.path) await api.closeFile(tab.path)
}
async function save(asNew = false, tab = active.value) {
  if (!tab || tab.saving || treeMutation.value || (tab.readOnly && !asNew)) return
  if (!asNew && (tab.missing || tab.conflict)) {
    throw Error('文件已被其他程序修改或移除。请保留当前编辑并另存为。')
  }
  tab.saving = true
  const snapshot = tab.state?.doc,
    text = snapshot?.toString() ?? tab.text
  try {
    if (!tab.path || asNew) {
      const created = await api.create(text, tab.name)
      if (!created) return
      const { path, version } = created
      treeRevision.value++
      if (asNew && tab.path) {
        addFile({ path, text, version })
        return
      }
      tab.path = path
      tab.version = version
      tab.name = fileName(path)
      tab.language = languageOf(path)
    } else tab.version = await api.save(tab.path, text, tab.version)
    tab.failedAutoSave = null
    if (snapshot) tab.baseline = markRaw(snapshot)
    tab.dirty = tab.state && snapshot ? !tab.state.doc.eq(snapshot) : false
    message.value = ''
  } finally {
    tab.saving = false
  }
}
function related(path, parent) {
  return (
    !!path &&
    (path.replaceAll('\\', '/') === parent.replaceAll('\\', '/') || inProject(path, parent))
  )
}
function remapTabs(from, target) {
  for (const tab of tabs) {
    if (!related(tab.path, from)) continue
    tab.path = target + tab.path.slice(from.length)
    tab.name = fileName(tab.path)
    const language = languageOf(tab.path)
    if (language !== tab.language) {
      tab.highlighted = false
      tab.language = language
    }
  }
}
async function syncFile(tab) {
  if (!tab.path || tab.saving || treeMutation.value || checking.has(tab)) return
  const path = tab.path
  const version = tab.version
  checking.add(tab)
  try {
    const data = await api.refreshFile(path, version)
    if (
      !tabs.includes(tab) ||
      tab.path !== path ||
      tab.version !== version ||
      tab.saving ||
      treeMutation.value
    )
      return
    if (data?.missing) {
      if (!tab.missing) message.value = tab.name + ' 已从磁盘移除或移动。可将当前内容另存为。'
      tab.missing = true
      return
    }
    tab.missing = false
    if (!data) return
    if (tab.dirty) {
      if (!tab.conflict)
        message.value = tab.name + ' 已被其他程序修改。当前编辑已保留，可另存为新文件。'
      tab.conflict = true
      return
    }
    tab.conflict = false
    tab.version = data.version
    tab.eol = data.eol
    tab.readOnly = !!data.readOnly
    tab.text = data.text
    tab.state = null
    tab.fileRevision++
  } catch (error) {
    if (!tab.conflict && tab.path === path) fail(error)
    if (tab.path === path) tab.conflict = true
  } finally {
    checking.delete(tab)
  }
}
function filesChanged(change) {
  if (change.error) {
    fail(change.error)
    return
  }
  if (change.structure) treeRevision.value++
  for (const tab of tabs) {
    if (tab.path && (!change.paths.length || change.paths.some((path) => related(tab.path, path))))
      syncFile(tab)
  }
}
function syncOpenFiles() {
  for (const tab of tabs) syncFile(tab)
}
async function fileOperation(operation, ...args) {
  if (operation === 'treeReveal' || operation === 'treeCopyPath') return api[operation](...args)
  if (treeMutation.value || tabs.some((tab) => tab.saving))
    throw Error('文件操作正在进行，请稍后重试。')
  treeMutation.value = true
  try {
    if (operation === 'treeTrash') {
      const paths = args[0]
      if (tabs.some((tab) => tab.dirty && paths.some((path) => related(tab.path, path))))
        throw Error('选中项包含未保存的文件，请先保存或关闭相关标签。')
      const result = await api.treeTrash(paths)
      for (const tab of [...tabs]) {
        if (!result.removed.some((path) => related(tab.path, path))) continue
        if (tab.dirty) tab.missing = true
        else await closeTab(tab)
      }
      if (result.failures.length) message.value = result.failures.join('；')
      return result
    }
    if (operation === 'treeTransfer') {
      const [paths, target, copy] = args
      const completed = []
      const failures = []
      for (const path of paths) {
        try {
          const result = await api.treeTransfer(path, target, copy)
          if (!copy) remapTabs(result.from, result.path)
          completed.push(result)
        } catch (error) {
          failures.push(
            fileName(path) +
              '：' +
              String(error.message || error).replace(
                /^Error invoking remote method '[^']+': (Error: )?/,
                '',
              ),
          )
        }
      }
      if (failures.length)
        message.value = '已处理 ' + completed.length + ' 个项目。' + failures.join('；')
      return completed
    }
    const result = await api[operation](...args)
    if (operation === 'treeRename') remapTabs(result.from, result.path)
    if (operation === 'treeCreate' && !args[2]) await openPath(result)
    return result
  } finally {
    treeMutation.value = false
    treeRevision.value++
    syncOpenFiles()
  }
}
async function definition() {
  const tab = active.value
  if (!tab || !root.value || finding.value) return
  if (!['c', 'cpp'].includes(tab.language)) {
    message.value = '本轮支持 C/C++ 的定义跳转。'
    return
  }
  finding.value = true
  const source = tab.id
  const sourceTabs = tabs.filter(
    (tab) => ['c', 'cpp'].includes(tab.language) && roots.value.some((folder) => inProject(tab.path, folder)),
  )
  const documents = Object.fromEntries(
    sourceTabs.filter((t) => t.dirty).map((t) => [t.path, textOf(t)]),
  )
  try {
    const result = await api.definition(
      tab.path,
      pos.value.line - 1,
      pos.value.column - 1,
      documents,
      sourceTabs.map((t) => t.path),
    )
    if (activeId.value !== source) return
    if (!result) {
      message.value = '此位置没有可跳转的定义。'
      return
    }
    const target = await openPath(result.path)
    if (target) {
      place(target, result.line, result.column)
      message.value = ''
    }
  } finally {
    finding.value = false
  }
}
function openSearch(mode) {
  searchMode.value = mode
  sidebar.value = 'search'
  nextTick(() => {
    searchBox.value?.focus()
    searchBox.value?.select()
  })
}
async function jumpMatch(hit) {
  const needle = textQuery.value
  const tab = await openPath(hit.path)
  if (tab) place(tab, hit.line, hit.column, needle)
}
function switchPane(value) {
  sidebar.value = sidebar.value === value ? '' : value
  if (sidebar.value === 'search') openSearch('content')
}
function showSettings(event) {
  settings.value?.showModal(event?.currentTarget || document.activeElement)
}
function newFile() {
  addFile({ text: '' })
}
function openFile() {
  return api.chooseFile().then(addFile)
}
const menuItems = computed(() => ({
  文件: [
    ['新建文件', 'Ctrl+N', newFile],
    ['新建窗口', 'Ctrl+Shift+N', () => api.newWindow()],
    ['打开文件…', 'Ctrl+O', openFile],
    ['打开工程…', 'Ctrl+Shift+O', () => changeRoot()],
    ['将文件夹添加到工作区…', '', addRoot],
    ['保存', 'Ctrl+S', () => save(), !active.value || active.value.readOnly],
    ['另存为新文件…', 'Ctrl+Shift+S', () => save(true), !active.value],
    ['关闭标签', 'Ctrl+W', () => closeTab(active.value), !active.value],
  ],
  编辑: [
    ['撤销', 'Ctrl+Z', () => pane.value?.undo(), !active.value],
    ['重做', 'Ctrl+Shift+Z', () => pane.value?.redo(), !active.value],
    ['在工程中搜索…', 'Ctrl+Shift+F', () => openSearch('content')],
    ['文件内查找', 'Ctrl+F', () => pane.value?.find(), !active.value],
    ['文件内替换', 'Ctrl+H', () => pane.value?.replace(), !active.value || active.value.readOnly],
  ],
  视图: [
    ['工程文件树', '', () => switchPane('files')],
    ['查找工程文件', 'Ctrl+P', () => openSearch('file')],
    [
      '工作台设置',
      'Ctrl+,',
      () => settings.value?.showModal(document.querySelector('[data-menu="视图"]')),
    ],
  ],
  转到: [
    ['跳转到行…', 'Ctrl+G', showLineBar, !active.value],
    ['跳转到定义', 'F12', definition, !active.value || !root.value],
  ],
}))
function hoverMenu(event, label) {
  if (event.pointerType === 'mouse' && menu.value && menu.value !== '主题') menu.value = label
}
function chooseTheme(value) {
  appearance.value = value
  menu.value = ''
  themeTrigger.value?.focus()
}
async function focusMenu(label) {
  menu.value = label
  await nextTick()
  document.querySelector('.menu-list button:not(:disabled)')?.focus()
}
function menuKey(event) {
  if (!menu.value) return
  const items = [...document.querySelectorAll('.menu-list button:not(:disabled)')]
  const index = items.indexOf(document.activeElement)
  if (event.key === 'Escape') {
    const label = menu.value
    menu.value = ''
    document.querySelector('[data-menu="' + label + '"]')?.focus()
    event.preventDefault()
  }
  if (menu.value !== '主题' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    const labels = Object.keys(menuItems.value)
    const offset = event.key === 'ArrowRight' ? 1 : -1
    const target = labels[(labels.indexOf(menu.value) + offset + labels.length) % labels.length]
    event.preventDefault()
    focusMenu(target)
  }
  if (['ArrowDown', 'ArrowUp'].includes(event.key) && items.length) {
    event.preventDefault()
    const down = event.key === 'ArrowDown'
    const target =
      index < 0
        ? down
          ? 0
          : items.length - 1
        : (index + (down ? 1 : -1) + items.length) % items.length
    items[target].focus()
  }
}
function hotkey(event) {
  if (
    event.isComposing ||
    settings.value?.opened ||
    document.querySelector('.tree-name-dialog[open]')
  )
    return
  if (menu.value) {
    menuKey(event)
    return
  }
  const key = event.key.toLowerCase(),
    mod = event.ctrlKey || event.metaKey
  let action
  if (mod && !event.altKey) {
    if (key === 'n') action = event.shiftKey ? () => api.newWindow() : newFile
    if (key === 'o') action = event.shiftKey ? () => changeRoot() : openFile
    if (key === 's') action = () => save(event.shiftKey)
    if (key === 'w' && active.value) action = () => closeTab(active.value)
    if (key === 'g' && !event.shiftKey && active.value) action = showLineBar
    if (key === ',') action = showSettings
    if (key === 'p') action = () => openSearch('file')
    if (key === 'f' && event.shiftKey) action = () => openSearch('content')
    if (key === 'f' && !event.shiftKey && pane.value) action = () => pane.value?.find()
    if (key === 'h' && !event.shiftKey && pane.value && !active.value?.readOnly)
      action = () => pane.value?.replace()
  }
  if (key === 'f12') action = definition
  if (action) {
    event.preventDefault()
    safe(action)
  }
}
watch([activeQuery, roots, searchMode, sidebar], ([value, folders, mode, side]) => {
  const generation = ++searchGeneration
  clearTimeout(timer)
  matches.value = []
  searchInfo.value = ''
  if (searching.value) api.cancelSearch().catch(fail)
  searching.value = false
  if (!value || !folders.length || side !== 'search') return
  searching.value = true
  timer = setTimeout(async () => {
    try {
      if (mode === 'file') {
        const result = await api.findFile(value.trim())
        if (generation === searchGeneration) matches.value = result
      } else {
        const documents = Object.fromEntries(
          tabs
            .filter((tab) => tab.dirty && folders.some((folder) => inProject(tab.path, folder)))
            .map((tab) => [tab.path, textOf(tab)]),
        )
        const result = await api.findContent(value, documents)
        if (generation !== searchGeneration) return
        matches.value = result.matches
        searchInfo.value = result.truncated
          ? '已显示前 100 个匹配行'
          : result.matches.length + ' 个匹配行'
        if (result.skipped) searchInfo.value += ' · ' + result.skipped + ' 项无法读取'
      }
    } catch (e) {
      if (generation === searchGeneration) fail(e)
    } finally {
      if (generation === searchGeneration) searching.value = false
    }
  }, 150)
})
watch(
  () => tabs.some((tab) => tab.dirty),
  (value) => api.setDirty(value).catch(fail),
  { flush: 'sync' },
)
watch(autoSave, (value) => localStorage.setItem('chert.autoSave', String(value)))
watch(
  () => [
    autoSave.value,
    treeMutation.value,
    ...tabs.flatMap((tab) => [
      tab.path,
      tab.dirty,
      tab.conflict,
      tab.missing,
      tab.saving,
      tab.state?.doc,
    ]),
  ],
  () => {
    clearTimeout(saveTimer)
    if (!autoSave.value || treeMutation.value) return
    saveTimer = setTimeout(async () => {
      for (const tab of tabs) {
        if (!autoSave.value) break
        if (!tab.path || !tab.dirty || tab.readOnly || tab.conflict || tab.missing || tab.saving)
          continue
        if (tab.failedAutoSave && tab.failedAutoSave === tab.state?.doc) continue
        try {
          await save(false, tab)
        } catch (error) {
          tab.failedAutoSave = tab.state?.doc
          fail(error)
        }
      }
    }, 900)
  },
)
watch(appearance, (value) => localStorage.setItem('chert.theme', value))
watch(showLineNumbers, (value) => localStorage.setItem('chert.lines', String(value)))
watch(wrapLines, (value) => localStorage.setItem('chert.wrap', String(value)))
watch(fontSize, (value) => localStorage.setItem('chert.font', String(value)))
watch(dark, (value) => (document.documentElement.dataset.theme = value ? 'dark' : 'light'), {
  immediate: true,
})
function systemChange(e) {
  systemDark.value = e.matches
}
function outside(e) {
  if (!e.target.closest('.menus, .theme-control')) menu.value = ''
}
onMounted(async () => {
  stopWatching = api.onFileChanges(filesChanged)
  window.addEventListener('focus', syncOpenFiles)
  window.addEventListener('keydown', hotkey, true)
  window.addEventListener('pointerdown', outside)
  media.addEventListener('change', systemChange)
  try {
    const initial = await api.initial()
    roots.value = initial.roots || (initial.root ? [initial.root] : [])
    if (initial.warnings?.length) message.value = initial.warnings.join('。')
    recent.value = initial.recent
    if (initial.file) addFile(initial.file)
  } catch (e) {
    fail(e)
  }
})
onBeforeUnmount(() => {
  stopWatching?.()
  clearTimeout(saveTimer)
  window.removeEventListener('focus', syncOpenFiles)
  clearTimeout(timer)
  window.removeEventListener('keydown', hotkey, true)
  window.removeEventListener('pointerdown', outside)
  media.removeEventListener('change', systemChange)
})
</script>

<template>
  <div class="shell" :style="{ '--code-size': fontSize + 'px' }">
    <header class="appbar">
      <div class="brand"><strong>CHERT</strong></div>
      <nav class="menus" aria-label="应用菜单">
        <div v-for="(items, label) in menuItems" :key="label">
          <button
            class="menu-trigger"
            :data-menu="label"
            :class="{ opened: menu === label }"
            :aria-expanded="menu === label"
            aria-haspopup="menu"
            @click="menu = menu === label ? '' : label"
            @pointerenter="hoverMenu($event, label)"
            @keydown.down.prevent="focusMenu(label)"
          >
            {{ label }}
          </button>
          <div v-if="menu === label" class="menu-list" role="menu">
            <button
              v-for="item in items"
              :key="item[0]"
              role="menuitem"
              :disabled="!!item[3]"
              @click="safe(item[2])"
            >
              <span>{{ item[0] }}</span>
              <kbd v-if="item[1]">{{ item[1] }}</kbd>
            </button>
          </div>
        </div>
      </nav>
      <div class="drag" @dblclick="api.maximize()"></div>
      <span v-if="root" class="project-chip" :title="roots.join('\n')"
        ><Folder :size="12" />{{ roots.length > 1 ? roots.length + ' 个文件夹' : fileName(root) }}</span
      >
      <div class="theme-control">
        <button
          ref="themeTrigger"
          class="theme-trigger"
          data-menu="主题"
          aria-label="切换主题"
          :title="'切换主题 · ' + currentTheme.label"
          aria-haspopup="menu"
          :aria-expanded="menu === '主题'"
          :class="{ opened: menu === '主题' }"
          @click="menu = menu === '主题' ? '' : '主题'"
          @keydown.down.prevent="focusMenu('主题')"
        >
          <component :is="currentTheme.icon" :size="17" />
        </button>
        <div v-if="menu === '主题'" class="menu-list theme-menu" role="menu" aria-label="外观主题">
          <button
            v-for="theme in themes"
            :key="theme.value"
            role="menuitemradio"
            :aria-checked="appearance === theme.value"
            @click="chooseTheme(theme.value)"
          >
            <span class="menu-caption"
              ><component :is="theme.icon" :size="15" />{{ theme.label }}</span
            >
            <Check v-if="appearance === theme.value" :size="15" class="menu-check" />
          </button>
        </div>
      </div>
      <div class="window-buttons">
        <button aria-label="最小化" title="最小化" @click="api.minimize()"><Minus /></button
        ><button aria-label="最大化或还原" title="最大化或还原" @click="api.maximize()">
          <Square /></button
        ><button aria-label="关闭窗口" title="关闭窗口" @click="api.closeWindow()"><X /></button>
      </div>
    </header>
    <div class="body">
      <nav class="rail" aria-label="工作区导航">
        <button
          title="工程文件树"
          aria-label="工程文件树"
          :aria-pressed="!!root && sidebar === 'files'"
          @click="switchPane('files')"
        >
          <Files />
        </button>
        <button
          title="在工程中搜索（Ctrl+Shift+F）"
          aria-label="在工程中搜索"
          :aria-pressed="sidebar === 'search'"
          @click="switchPane('search')"
        >
          <Search />
        </button>
        <button
          class="rail-bottom"
          title="工作台设置"
          aria-label="工作台设置"
          @click="showSettings"
        >
          <Settings />
        </button>
      </nav>
      <aside v-if="(root && sidebar === 'files') || sidebar === 'search'" class="side">
        <FileTree
          v-if="sidebar === 'files'"
          :roots="roots"
          @remove-root="(path) => safe(() => removeRoot(path))"
          :revision="treeRevision"
          :perform="fileOperation"
          v-model:file-clipboard="fileClipboard"
          :active="active?.path"
          @open="(path) => safe(() => openPath(path))"
          @error="fail"
        />
        <template v-else>
          <div class="side-head">
            <Search :size="17" />
            <h2>工程搜索</h2>
          </div>
          <div class="search-modes" role="group" aria-label="搜索方式">
            <button :aria-pressed="searchMode === 'content'" @click="openSearch('content')">
              文件内容
            </button>
            <button :aria-pressed="searchMode === 'file'" @click="openSearch('file')">
              文件名
            </button>
          </div>
          <div class="filter">
            <Search :size="15" /><input
              ref="searchBox"
              v-model="activeQuery"
              :aria-label="searchMode === 'file' ? '搜索文件名' : '搜索文件内容'"
              :placeholder="searchMode === 'file' ? '输入文件名' : '输入要查找的文本'"
              :disabled="!root"
            />
          </div>
          <button v-if="!root" class="outline within" @click="safe(() => changeRoot())">
            打开工程…
          </button>
          <div v-else class="tree-scroll">
            <div v-if="activeQuery" class="tree-note" aria-live="polite">
              {{
                searching
                  ? '正在查找…'
                  : searchMode === 'content'
                    ? searchInfo
                    : !matches.length
                      ? '未找到匹配文件'
                      : ''
              }}
            </div>
            <div v-if="searchMode === 'content'" class="match-list" aria-label="匹配行">
              <section v-for="[path, hits] in groups" :key="path">
                <h3 :title="path">
                  <FileText :size="14" /><span>{{ workspacePathLabel(path, roots) }}</span
                  ><small>{{ hits.length }}</small>
                </h3>
                <button
                  v-for="hit in hits"
                  :key="hit.line"
                  :title="hit.before + textQuery + hit.after"
                  @click="safe(() => jumpMatch(hit))"
                >
                  <span class="match-line">{{ hit.line + 1 }}</span
                  ><code
                    >{{ hit.before }}<mark>{{ textQuery }}</mark
                    >{{ hit.after }}</code
                  >
                </button>
              </section>
              <p v-if="!activeQuery" class="tree-note">
                在工程文本中查找，区分大小写。单个磁盘文件上限为 4 MiB。
              </p>
            </div>
            <template v-else
              ><button
                v-for="file in matches"
                :key="file"
                class="result"
                :title="file"
                @click="safe(() => openPath(file))"
              >
                <FileText :size="15" /><span
                  >{{ fileName(file) }}<small>{{ workspacePathLabel(file, roots) }}</small></span
                >
              </button>
            </template>
          </div>
        </template>
      </aside>
      <main>
        <div v-if="tabs.length" class="tabs" aria-label="打开的文件">
          <div class="documents">
            <div
              v-for="tab in tabs"
              :key="tab.id"
              class="tab"
              :class="{ 'tab-current': activeId === tab.id }"
            >
              <button
                :title="tab.path || tab.name"
                :aria-current="activeId === tab.id ? 'page' : undefined"
                @click="activate(tab)"
              >
                <span class="document-name">{{ tab.name }}</span
                ><i v-if="tab.dirty" class="dirty" aria-label="已修改"></i>
              </button>
              <button
                class="tab-close"
                :aria-label="'关闭 ' + tab.name"
                title="关闭文件"
                @click="safe(() => closeTab(tab))"
              >
                <X :size="13" />
              </button>
            </div>
          </div>
        </div>
        <div v-if="message" class="notice" role="alert">
          <CircleAlert :size="16" /><span>{{ message }}</span
          ><button title="关闭提示" aria-label="关闭提示" @click="message = ''">
            <X :size="14" />
          </button>
        </div>
        <template v-if="active"
          ><div class="crumb">
            <FileCode2 :size="13" /><span>{{
              active.path ? workspacePathLabel(active.path, roots) : active.name
            }}</span>
          </div>
          <form
            v-if="lineBar"
            class="goto-bar"
            @submit.prevent="submitLine"
            @keydown.esc.prevent="dismissLineBar"
          >
            <label for="jump-line">跳转到行</label
            ><input
              ref="lineField"
              id="jump-line"
              v-model="lineInput"
              autocomplete="off"
              @input="lineError = ''"
            />
            <button type="submit" class="primary">跳转</button
            ><span :role="lineError ? 'alert' : undefined">{{
              lineError || '行号或行号:列号'
            }}</span>
            <button type="button" title="关闭" aria-label="关闭行号输入" @click="dismissLineBar">
              <X :size="15" />
            </button>
          </form>
          <CodePane
            ref="pane"
            :line-numbers="showLineNumbers"
            :wrap="wrapLines"
            :tab="active"
            :dark="dark"
            @position="pos = $event"
            @error="fail"
          />
        </template>
        <div v-else class="welcome">
          <section class="welcome-content">
            <div class="welcome-title">
              <img class="mark" :src="flintMark" alt="" />
              <div>
                <h1>欢迎使用 Chert</h1>
                <p>代码编辑器</p>
              </div>
            </div>
            <div class="welcome-grid">
              <section>
                <h3>开始</h3>
                <button class="start-action primary" @click="safe(() => changeRoot())">
                  <FolderOpen />打开工程<ChevronRight />
                </button>
                <button class="start-action" @click="safe(openFile)">
                  <FileText />打开文件<kbd>Ctrl O</kbd>
                </button>
                <button class="start-action" @click="newFile">
                  <FilePlus2 />新建文件<kbd>Ctrl N</kbd>
                </button>
              </section>
              <section>
                <h3>最近工程</h3>
                <p v-if="!recent.length" class="empty">暂无最近工程</p>
                <button
                  v-for="path in recent"
                  :key="path"
                  class="recent"
                  :title="path"
                  @click="safe(() => changeRoot(path))"
                >
                  <Folder :size="16" /><span
                    >{{ fileName(path) }}<small>{{ path }}</small></span
                  >
                </button>
              </section>
            </div>
          </section>
        </div>
      </main>
    </div>
    <footer>
      <span
        ><i class="status-dot"></i
        >{{
          finding
            ? '正在查找定义…'
            : active?.missing
              ? '磁盘文件已移除'
              : active?.conflict
                ? '外部修改冲突'
                : active?.readOnly
                  ? '只读'
                  : '就绪'
        }}</span
      >
      <div class="spacer"></div>
      <template v-if="active"
        ><span>行 {{ pos.line }}，列 {{ pos.column }}</span
        ><span>{{ active.eol }}</span
        ><span>UTF-8</span><span>{{ names[active.language] }}</span></template
      >
    </footer>
    <SettingsDialog
      ref="settings"
      v-model:appearance="appearance"
      v-model:font-size="fontSize"
      v-model:line-numbers="showLineNumbers"
      v-model:wrap="wrapLines"
      v-model:auto-save="autoSave"
    />
  </div>
</template>
