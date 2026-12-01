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
  PanelsTopLeft,
  Files,
  Search,
  Settings,
  FolderOpen,
  FilePlus2,
  FileCode2,
  FileText,
  Folder,
  ChevronRight,
  Check,
  X,
  Minus,
  Square,
  CircleAlert,
  Monitor,
  Sun,
  Moon,
  SlidersHorizontal,
} from '@lucide/vue'
import FileTree from './FileTree.vue'
const CodePane = defineAsyncComponent(() => import('./EditorPane.vue'))
const api = window.chert
const root = ref(''),
  recent = ref([]),
  tabs = shallowReactive([]),
  activeId = ref(''),
  pane = ref(null)
const sidebar = ref('files'),
  menu = ref(''),
  message = ref(''),
  pos = ref({ line: 1, column: 1 })
const query = ref(''),
  matches = ref([]),
  searching = ref(false),
  settings = ref(null),
  searchBox = ref(null),
  finding = ref(false)
const appearance = ref(localStorage.getItem('chert.theme') || 'system'),
  fontSize = ref(Math.max(10, Math.min(26, Number(localStorage.getItem('chert.font')) || 14)))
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
function addFile(data) {
  if (!data) return
  let tab = tabs.find((t) => t.path && t.path === data.path)
  if (!tab) {
    const id = data.path || 'draft-' + ++untitled
    tab = shallowReactive({
      id,
      path: data.path || '',
      name: data.path ? fileName(data.path) : '未命名 ' + untitled,
      text: data.text ?? '',
      eol: data.eol || 'LF',
      readOnly: !!data.readOnly,
      state: null,
      baseline: null,
      dirty: false,
      saving: false,
      language: languageOf(data.path),
    })
    tabs.push(tab)
  }
  activeId.value = tab.id
  return tab
}
async function openPath(path) {
  const turn = ++navGeneration
  const existing = tabs.find((t) => t.path === path)
  if (existing) {
    activeId.value = existing.id
    return existing
  }
  const result = await api.open(path)
  if (turn === navGeneration) return addFile(result)
}
async function changeRoot(path) {
  const result = path ? await api.recent(path) : await api.chooseRoot()
  if (result) {
    root.value = result
    recent.value = [result, ...recent.value.filter((v) => v !== result)].slice(0, 8)
    sidebar.value = 'files'
    query.value = ''
  }
}
async function closeTab(tab) {
  if (tab.saving) return
  if (tab.dirty && !(await api.discard())) return
  const index = tabs.indexOf(tab)
  if (index < 0) return
  tabs.splice(index, 1)
  if (activeId.value === tab.id) activeId.value = (tabs[index] || tabs[index - 1])?.id || ''
  if (tab.path) await api.closeFile(tab.path)
}
async function save(asNew = false) {
  const tab = active.value
  if (!tab || tab.saving || (tab.readOnly && !asNew)) return
  tab.saving = true
  const snapshot = tab.state?.doc,
    text = snapshot?.toString() ?? tab.text
  try {
    if (!tab.path || asNew) {
      const path = await api.create(text, tab.name)
      if (!path) return
      treeRevision.value++
      if (asNew && tab.path) {
        addFile({ path, text })
        return
      }
      tab.path = path
      tab.name = fileName(path)
      tab.language = languageOf(path)
    } else await api.save(tab.path, text)
    if (snapshot) tab.baseline = markRaw(snapshot)
    tab.dirty = tab.state && snapshot ? !tab.state.doc.eq(snapshot) : false
    message.value = ''
  } finally {
    tab.saving = false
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
    (t) =>
      t.path &&
      ['c', 'cpp'].includes(t.language) &&
      t.path
        .replaceAll('\\', '/')
        .startsWith(root.value.replaceAll('\\', '/').replace(/\/$/, '') + '/'),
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
      await nextTick()
      pane.value?.jump(result.line, result.column)
      message.value = ''
    }
  } finally {
    finding.value = false
  }
}
function switchPane(value) {
  sidebar.value = sidebar.value === value ? '' : value
  if (sidebar.value === 'search') nextTick(() => searchBox.value?.focus())
}
function showSettings() {
  settings.value?.showModal()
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
    ['打开文件…', 'Ctrl+O', openFile],
    ['打开工程…', 'Ctrl+Shift+O', () => changeRoot()],
    ['保存', 'Ctrl+S', () => save(), !active.value || active.value.readOnly],
    ['另存为新文件…', 'Ctrl+Shift+S', () => save(true), !active.value],
    ['关闭标签', 'Ctrl+W', () => closeTab(active.value), !active.value],
  ],
  编辑: [
    ['撤销', 'Ctrl+Z', () => pane.value?.undo(), !active.value],
    ['重做', 'Ctrl+Shift+Z', () => pane.value?.redo(), !active.value],
    ['文件内查找', 'Ctrl+F', () => pane.value?.find(), !active.value],
  ],
  视图: [
    ['工程文件树', '', () => switchPane('files')],
    [
      '查找工程文件',
      'Ctrl+P',
      () => {
        sidebar.value = 'search'
        nextTick(() => searchBox.value?.focus())
      },
    ],
    ['外观设置', 'Ctrl+,', showSettings],
  ],
  转到: [['跳转到定义', 'F12', definition, !active.value || !root.value]],
}))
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
  if (['ArrowDown', 'ArrowUp'].includes(event.key) && items.length) {
    event.preventDefault()
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  }
}
function hotkey(event) {
  if (event.isComposing || settings.value?.open) return
  if (menu.value) {
    menuKey(event)
    return
  }
  const key = event.key.toLowerCase(),
    mod = event.ctrlKey || event.metaKey
  let action
  if (mod && !event.altKey) {
    if (key === 'n') action = newFile
    if (key === 'o') action = event.shiftKey ? () => changeRoot() : openFile
    if (key === 's') action = () => save(event.shiftKey)
    if (key === 'w' && active.value) action = () => closeTab(active.value)
    if (key === ',') action = showSettings
    if (key === 'p')
      action = () => {
        sidebar.value = 'search'
        nextTick(() => searchBox.value?.focus())
      }
  }
  if (key === 'f12') action = definition
  if (action) {
    event.preventDefault()
    safe(action)
  }
}
watch([query, root], ([value, folder]) => {
  const generation = ++searchGeneration
  clearTimeout(timer)
  matches.value = []
  searching.value = false
  if (!value.trim() || !folder) return
  searching.value = true
  timer = setTimeout(async () => {
    try {
      const result = await api.findFile(value.trim())
      if (generation === searchGeneration) matches.value = result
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
watch(appearance, (value) => localStorage.setItem('chert.theme', value))
watch(fontSize, (value) => localStorage.setItem('chert.font', String(value)))
watch(dark, (value) => (document.documentElement.dataset.theme = value ? 'dark' : 'light'), {
  immediate: true,
})
function systemChange(e) {
  systemDark.value = e.matches
}
function outside(e) {
  if (!e.target.closest('.menus')) menu.value = ''
}
onMounted(async () => {
  window.addEventListener('keydown', hotkey, true)
  window.addEventListener('pointerdown', outside)
  media.addEventListener('change', systemChange)
  try {
    const initial = await api.initial()
    root.value = initial.root || ''
    recent.value = initial.recent
    if (initial.file) addFile(initial.file)
  } catch (e) {
    fail(e)
  }
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  window.removeEventListener('keydown', hotkey, true)
  window.removeEventListener('pointerdown', outside)
  media.removeEventListener('change', systemChange)
})
</script>

<template>
  <div class="shell" :style="{ '--code-size': fontSize + 'px' }">
    <header class="appbar">
      <div class="brand"><PanelsTopLeft :size="19" stroke-width="2" /><strong>CHERT</strong></div>
      <nav class="menus" aria-label="应用菜单">
        <div v-for="(items, label) in menuItems" :key="label">
          <button
            class="menu-trigger"
            :data-menu="label"
            :class="{ opened: menu === label }"
            :aria-expanded="menu === label"
            aria-haspopup="menu"
            @click="menu = menu === label ? '' : label"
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
              <span>{{ item[0] }}</span
              ><kbd>{{ item[1] }}</kbd>
            </button>
          </div>
        </div>
      </nav>
      <div class="drag" @dblclick="api.maximize()"></div>
      <span v-if="root" class="project-chip" :title="root"
        ><Folder :size="12" />{{ fileName(root) }}</span
      >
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
          title="查找工程文件"
          aria-label="查找工程文件"
          :aria-pressed="sidebar === 'search'"
          @click="switchPane('search')"
        >
          <Search />
        </button>
        <button class="rail-bottom" title="外观设置" aria-label="外观设置" @click="showSettings">
          <Settings />
        </button>
      </nav>
      <aside v-if="(root && sidebar === 'files') || sidebar === 'search'" class="side">
        <div class="side-head">
          <component :is="sidebar === 'search' ? Search : FolderOpen" :size="18" />
          <div>
            <h2>{{ sidebar === 'search' ? '查找工程文件' : fileName(root) }}</h2>
            <small :title="root">{{ root || '尚未打开工程' }}</small>
          </div>
        </div>
        <div v-if="sidebar === 'files'" class="tree-scroll">
          <FileTree
            :path="root"
            :revision="treeRevision"
            :active="active?.path"
            @open="(path) => safe(() => openPath(path))"
            @error="fail"
          />
        </div>
        <template v-else
          ><div class="filter">
            <Search :size="15" /><input
              ref="searchBox"
              v-model="query"
              aria-label="搜索文件名"
              placeholder="搜索工程中的文件名"
              :disabled="!root"
            />
          </div>
          <button v-if="!root" class="outline within" @click="safe(() => changeRoot())">
            打开工程…
          </button>
          <div v-else class="tree-scroll">
            <div v-if="query && !matches.length" class="tree-note">
              {{ searching ? '正在查找…' : '未找到匹配文件' }}
            </div>
            <button
              v-for="file in matches"
              :key="file"
              class="result"
              :title="file"
              @click="safe(() => openPath(file))"
            >
              <FileText :size="15" /><span
                >{{ fileName(file) }}<small>{{ file.slice(root.length + 1) }}</small></span
              >
            </button>
          </div>
        </template>
      </aside>
      <main>
        <div class="tabs" aria-label="打开的文件">
          <div v-if="!tabs.length" class="tab-current welcome-tab">
            <PanelsTopLeft :size="15" />欢迎
          </div>
          <div
            v-for="tab in tabs"
            :key="tab.id"
            class="tab"
            :class="{ 'tab-current': activeId === tab.id }"
          >
            <button :title="tab.path || tab.name" @click="activeId = tab.id">
              <FileCode2 :size="14" />{{ tab.name
              }}<i v-if="tab.dirty" class="dirty" aria-label="已修改"></i>
            </button>
            <button
              class="tab-close"
              :aria-label="'关闭 ' + tab.name"
              @click="safe(() => closeTab(tab))"
            >
              <X :size="13" />
            </button>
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
              root && active.path.startsWith(root)
                ? active.path.slice(root.length + 1)
                : active.path || active.name
            }}</span>
          </div>
          <CodePane ref="pane" :tab="active" :dark="dark" @position="pos = $event" @error="fail" />
        </template>
        <div v-else class="welcome">
          <section class="welcome-content">
            <div class="welcome-title">
              <div class="mark"><PanelsTopLeft :size="30" stroke-width="1.6" /></div>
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
        >{{ finding ? '正在查找定义…' : active?.readOnly ? '只读' : '就绪' }}</span
      >
      <div class="spacer"></div>
      <template v-if="active"
        ><span>行 {{ pos.line }}，列 {{ pos.column }}</span
        ><span>{{ active.eol }}</span
        ><span>UTF-8</span><span>{{ names[active.language] }}</span></template
      >
    </footer>
    <dialog
      ref="settings"
      aria-labelledby="settings-heading"
      @click="
        (e) => {
          if (e.target === settings) settings.close()
        }
      "
    >
      <section class="dialog-card">
        <header>
          <SlidersHorizontal :size="19" />
          <h2 id="settings-heading">外观设置</h2>
          <button title="关闭设置" aria-label="关闭设置" @click="settings.close()">
            <X :size="17" />
          </button>
        </header>
        <div class="settings-body">
          <label>界面主题</label>
          <div class="segments">
            <button
              v-for="opt in [
                ['system', '跟随系统', Monitor],
                ['light', '浅色', Sun],
                ['dark', '深色', Moon],
              ]"
              :key="opt[0]"
              :aria-pressed="appearance === opt[0]"
              @click="appearance = opt[0]"
            >
              <component :is="opt[2]" :size="15" />{{ opt[1] }}
            </button>
          </div>
          <label for="font">编辑器字号</label
          ><input
            id="font"
            type="number"
            min="10"
            max="26"
            :value="fontSize"
            @change="
              (e) => {
                fontSize = Math.max(10, Math.min(26, Number(e.target.value) || 14))
                e.target.value = String(fontSize)
              }
            "
          />
        </div>
        <div class="dialog-footer">
          <button class="primary" @click="settings.close()"><Check :size="15" />完成</button>
        </div>
      </section>
    </dialog>
  </div>
</template>
