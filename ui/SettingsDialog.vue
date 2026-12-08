<script setup>
import { ref, nextTick } from 'vue'
import {
  Monitor,
  Sun,
  Moon,
  Palette,
  TextCursorInput,
  PanelsTopLeft,
  FileCode2,
  FolderOpen,
  RotateCw,
  Minus,
  Plus,
} from '@lucide/vue'

import { editorFonts, interfaceFonts, iconThemes, panelSides } from './workbenchPreferences.js'
import PreferenceChoices from './PreferenceChoices.vue'
import { pathKey, workspacePathLabel, workspaceRootLabels } from './workspacePaths.js'

defineProps({
  compileProjects: { type: Array, default: () => [] },
  choosingDatabase: String,
})
const emit = defineEmits(['choose-database', 'set-database', 'reload-database'])

function databaseChoices(project) {
  const directories = project.known.map((path) => path.replaceAll('\\', '/').replace(/\/compile_commands\.json$/, ''))
  const labels = workspaceRootLabels(directories)
  return project.known.map((path, index) => {
    const folder = directories[index]
    const local = workspacePathLabel(folder, [project.root])
    return { path, label: local === folder ? labels.get(folder) || folder : local }
  })
}

const appearance = defineModel('appearance', { required: true })
const fontSize = defineModel('fontSize', { required: true })
const lineNumbers = defineModel('lineNumbers', { required: true })
const wrap = defineModel('wrap', { required: true })
const autoSave = defineModel('autoSave', { required: true })
const showWhitespace = defineModel('showWhitespace', { required: true })
const showRuler = defineModel('showRuler', { required: true })
const rulerColumn = defineModel('rulerColumn', { required: true })
const vimMode = defineModel('vimMode', { required: true })
const showMinimap = defineModel('showMinimap', { required: true })
const cppHighlighting = defineModel('cppHighlighting', { required: true })
const editorFont = defineModel('editorFont', { required: true })
const interfaceFont = defineModel('interfaceFont', { required: true })
const iconTheme = defineModel('iconTheme', { required: true })
const panelSide = defineModel('panelSide', { required: true })
const showProjectTitle = defineModel('showProjectTitle', { required: true })
const showStatusBar = defineModel('showStatusBar', { required: true })
const choiceRows = {
  appearance: [
    { label: '界面字体', options: interfaceFonts, model: interfaceFont },
    { label: '文件图标', options: iconThemes, model: iconTheme },
  ],
  editor: [{ label: '代码字体', options: editorFonts, model: editorFont }],
  layout: [{ label: '侧栏位置', options: panelSides, model: panelSide }],
}
const layoutSwitches = [
  { id: 'project-title', label: '在标题栏显示工程名', model: showProjectTitle },
  { id: 'status-bar', label: '显示底部状态栏', model: showStatusBar },
]
const editorSwitches = [
  { id: 'line-numbers', label: '显示行号', model: lineNumbers },
  { id: 'auto-save', label: '自动保存', model: autoSave },
  { id: 'wrap-lines', label: '长行自动折行', model: wrap },
  { id: 'whitespace', label: '显示空白字符', model: showWhitespace },
  { id: 'minimap', label: '显示小地图', model: showMinimap },
  {
    id: 'cpp-highlighting',
    label: 'C/C++ 语法着色',
    model: cppHighlighting,
    hint: '使用 Tree-sitter 识别语法，连接 clangd 后按工程信息补充语义着色。关闭后以单色显示代码。',
  },
  { id: 'ruler', label: '显示列参考线', model: showRuler },
  {
    id: 'vim-mode',
    label: 'Vim 模式',
    model: vimMode,
    hint: '按 i 开始输入，按 Esc 返回普通模式。',
  },
]
function setColumn(event) {
  const number = event.target.valueAsNumber
  if (Number.isFinite(number)) rulerColumn.value = Math.max(1, Math.min(1000, Math.round(number)))
  event.target.value = String(rulerColumn.value)
}
const panel = ref('appearance')
const dialog = ref(null)
const heading = ref(null)
const opened = ref(false)
const sections = [
  ['appearance', '外观', Palette, '主题、字体与图标'],
  ['editor', '编辑器', TextCursorInput, '文字与排版'],
  ['cpp', 'C/C++', FileCode2, '工程与编译数据库'],
  ['layout', '工作台布局', PanelsTopLeft, '标题栏与侧栏'],
]
const modes = [
  ['system', '跟随系统', Monitor, '随系统外观切换'],
  ['light', '浅色', Sun, '始终使用浅色界面'],
  ['dark', '深色', Moon, '始终使用深色界面'],
]
let opener
function showModal(trigger = document.activeElement) {
  if (dialog.value.open) return
  opener = trigger
  panel.value = 'appearance'
  dialog.value.showModal()
  opened.value = true
  heading.value.focus()
}
function close() {
  dialog.value.close()
  restoreFocus()
}
function restoreFocus() {
  if (!opened.value || dialog.value.open) return
  opened.value = false
  if (opener?.isConnected && opener !== document.body) opener.focus()
  else document.querySelector('.rail-bottom')?.focus()
}
function containFocus(event) {
  const controls = [...dialog.value.querySelectorAll('button, input')].filter(
    (element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length,
  )
  const first = controls[0],
    last = controls.at(-1)
  if (event.shiftKey && [first, heading.value].includes(document.activeElement)) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first?.focus()
  }
}
async function navigate(event) {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const current = sections.findIndex(([key]) => key === panel.value)
  const index = {
    Home: 0,
    End: sections.length - 1,
    ArrowUp: (current + sections.length - 1) % sections.length,
    ArrowDown: (current + 1) % sections.length,
  }[event.key]
  panel.value = sections[index][0]
  await nextTick()
  document.getElementById('tab-' + panel.value)?.focus()
}
function setSize(value) {
  const number = Number(value)
  if (value !== '' && Number.isFinite(number))
    fontSize.value = Math.min(26, Math.max(10, Math.round(number)))
}
defineExpose({ showModal, opened })
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="preferences"
      aria-labelledby="prefs-title"
      aria-describedby="prefs-hint"
      @close="restoreFocus"
      @cancel.prevent="close"
      @keydown.tab="containFocus"
    >
      <div class="prefs-frame">
        <header class="prefs-head">
          <h2 id="prefs-title" tabindex="-1" ref="heading">工作台设置</h2>
          <p id="prefs-hint">更改即时生效，并保存在本机。</p>
        </header>
        <div class="prefs-layout">
          <div
            class="prefs-tabs"
            role="tablist"
            aria-orientation="vertical"
            aria-label="设置类别"
            @keydown="navigate"
          >
            <button
              v-for="[key, label, icon, hint] in sections"
              :id="'tab-' + key"
              :key="key"
              role="tab"
              :aria-label="label"
              :aria-selected="panel === key"
              :tabindex="panel === key ? 0 : -1"
              :aria-controls="'prefs-' + key"
              @click="panel = key"
            >
              <component :is="icon" :size="18" /><span
                >{{ label }}<small>{{ hint }}</small></span
              >
            </button>
          </div>
          <section
            v-show="panel === 'appearance'"
            id="prefs-appearance"
            class="prefs-page"
            role="tabpanel"
            aria-labelledby="tab-appearance"
          >
            <h3>外观</h3>
            <div class="prefs-group">
              <h4>界面主题</h4>
              <div class="theme-options" role="group" aria-label="界面主题">
                <button
                  v-for="[mode, label, icon, hint] in modes"
                  :key="mode"
                  :aria-label="label"
                  :aria-pressed="mode === appearance"
                  @click="appearance = mode"
                >
                  <component :is="icon" :size="21" /><strong>{{ label }}</strong
                  ><small>{{ hint }}</small>
                </button>
              </div>
            </div>
            <PreferenceChoices :rows="choiceRows.appearance" />
          </section>
          <section
            v-show="panel === 'editor'"
            id="prefs-editor"
            class="prefs-page"
            role="tabpanel"
            aria-labelledby="tab-editor"
          >
            <h3>编辑器</h3>
            <div class="prefs-group">
              <div class="setting-row">
                <label for="editor-font">代码字号</label>
                <div class="stepper">
                  <button
                    aria-label="减小字号"
                    :disabled="fontSize <= 10"
                    @click="setSize(fontSize - 1)"
                  >
                    <Minus :size="14" />
                  </button>
                  <input
                    id="editor-font"
                    type="number"
                    min="10"
                    max="26"
                    :value="fontSize"
                    @change="
                      (e) => {
                        setSize(e.target.value)
                        e.target.value = String(fontSize)
                      }
                    "
                  />
                  <span>px</span
                  ><button
                    aria-label="增大字号"
                    :disabled="fontSize >= 26"
                    @click="setSize(fontSize + 1)"
                  >
                    <Plus :size="14" />
                  </button>
                </div>
              </div>
              <template v-for="setting in editorSwitches" :key="setting.id">
                <div class="setting-row">
                  <div>
                    <label :for="'switch-' + setting.id">{{ setting.label }}</label>
                    <small v-if="setting.hint" :id="'hint-' + setting.id">{{ setting.hint }}</small>
                  </div>
                  <button
                    :id="'switch-' + setting.id"
                    class="switch"
                    role="switch"
                    :aria-label="setting.label"
                    :aria-checked="setting.model.value"
                    :aria-describedby="setting.hint ? 'hint-' + setting.id : undefined"
                    @click="setting.model.value = !setting.model.value"
                  >
                    <i />
                  </button>
                </div>
                <div v-if="setting.id === 'ruler' && showRuler" class="setting-row">
                  <label for="chert-ruler-column">参考线列号</label>
                  <div class="stepper column-stepper">
                    <button
                      aria-label="减小参考线列号"
                      :disabled="rulerColumn <= 1"
                      @click="rulerColumn--"
                    >
                      <Minus :size="14" />
                    </button>
                    <input
                      id="chert-ruler-column"
                      type="number"
                      min="1"
                      max="1000"
                      :value="rulerColumn"
                      @change="setColumn"
                    />
                    <button
                      aria-label="增大参考线列号"
                      :disabled="rulerColumn >= 1000"
                      @click="rulerColumn++"
                    >
                      <Plus :size="14" />
                    </button>
                  </div>
                </div>
              </template>
            </div>
            <PreferenceChoices :rows="choiceRows.editor" />
          </section>
          <section
            v-show="panel === 'cpp'"
            id="prefs-cpp"
            class="prefs-page"
            role="tabpanel"
            aria-labelledby="tab-cpp"
          >
            <h3>编译数据库</h3>
            <p v-if="!compileProjects.length" class="compile-help">打开工程后，可以在这里选择它的编译数据库。</p>
            <div
              v-for="project in compileProjects"
              :key="project.root"
              class="prefs-group compile-project"
              role="group"
              :aria-label="project.name"
            >
              <div class="compile-project-head">
                <h4>{{ project.name }}</h4>
                <small :title="project.root">{{ project.root }}</small>
              </div>
              <div class="compile-actions">
                <div class="preference-options" role="group" aria-label="编译数据库来源">
                  <button
                    :aria-pressed="project.selected === null"
                    :disabled="Boolean(choosingDatabase)"
                    @click="emit('set-database', project.root, null)"
                  >自动查找</button>
                  <button
                    :disabled="Boolean(choosingDatabase)"
                    @click="emit('choose-database', project.root)"
                  ><FolderOpen :size="14" />选择编译数据库…</button>
                </div>
                <button
                  class="compile-reload"
                  :disabled="Boolean(choosingDatabase)"
                  @click="emit('reload-database', project.root)"
                ><RotateCw :size="14" />重新加载</button>
              </div>
              <ul v-if="project.known.length" class="compile-choices" aria-label="构建目标">
                <li v-for="{ path, label } in databaseChoices(project)" :key="path">
                  <button
                    :title="path"
                    :aria-label="path"
                    :aria-pressed="Boolean(project.selected && pathKey(project.selected) === pathKey(path))"
                    :disabled="Boolean(choosingDatabase)"
                    @click="emit('set-database', project.root, path)"
                  ><FileCode2 :size="14" /><span>{{ label }}</span></button>
                </li>
              </ul>
              <div class="compile-result" aria-live="polite">
                <p v-if="project.error" class="compile-error">{{ project.error }}</p>
                <template v-if="project.compilation?.status === 'loaded'">
                  <strong>clangd 已加载</strong>
                  <code v-for="path in project.compilation.files" :key="path">{{ path }}</code>
                </template>
                <p v-else-if="project.compilation?.status === 'fallback'">
                  未找到可用的编译数据库。clangd 正在使用默认编译参数。
                </p>
                <p v-else-if="project.compilation?.status === 'unknown'">clangd 正在运行，暂未确认数据库路径。</p>
                <p v-else-if="!project.error">打开此工程中的 C/C++ 文件后可查看加载结果。</p>
              </div>
            </div>
          </section>
          <section
            v-show="panel === 'layout'"
            id="prefs-layout"
            class="prefs-page"
            role="tabpanel"
            aria-labelledby="tab-layout"
          >
            <h3>工作台布局</h3>
            <div class="prefs-group">
              <div v-for="setting in layoutSwitches" :key="setting.id" class="setting-row">
                <label :for="'prefs-' + setting.id">{{ setting.label }}</label>
                <button
                  :id="'prefs-' + setting.id"
                  class="switch"
                  role="switch"
                  :aria-label="setting.label"
                  :aria-checked="setting.model.value"
                  @click="setting.model.value = !setting.model.value"
                >
                  <i />
                </button>
              </div>
            </div>
            <PreferenceChoices :rows="choiceRows.layout" />
          </section>
        </div>
        <div class="prefs-foot"><button class="primary" @click="close">完成</button></div>
      </div>
    </dialog>
  </Teleport>
</template>
