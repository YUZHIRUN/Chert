<script setup>
import { ref, nextTick, watch } from 'vue'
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
  Check,
  Minus,
  Plus,
} from '@lucide/vue'

import { editorFonts, interfaceFonts, iconThemes, panelSides } from './workbenchPreferences.js'
import PreferenceChoices from './PreferenceChoices.vue'
import IarTargetList from './IarTargetList.vue'
import { pathKey, workspacePathLabel, workspaceRootLabels } from './workspacePaths.js'

defineProps({
  compileProjects: { type: Array, default: () => [] },
  choosingDatabase: String,
})
const emit = defineEmits(['choose-database', 'set-database', 'reload-database', 'select-iar'])

function databaseChoices(project) {
  const directories = project.known.map((path) => path.replaceAll('\\', '/').replace(/\/compile_commands\.json$/, ''))
  const labels = workspaceRootLabels(directories)
  return project.known.map((path, index) => {
    const folder = directories[index]
    const local = workspacePathLabel(folder, [project.root])
    return { path, label: local === folder ? labels.get(folder) || folder : local }
  })
}

function indexLabel(index) {
  if (index?.status === 'complete') return '后台索引完成'
  if (index?.status === 'started') return '后台索引已启动'
  if (index?.status === 'indexing')
    return '正在后台索引' + (index.percentage == null ? '' : ' · ' + index.percentage + '%')
  return '正在启动 clangd…'
}

const appearance = defineModel('appearance', { required: true })
const fontSize = defineModel('fontSize', { required: true })
const lineNumbers = defineModel('lineNumbers', { required: true })
const wrap = defineModel('wrap', { required: true })
const autoSave = defineModel('autoSave', { required: true })
const typeHints = defineModel('typeHints', { type: Boolean, required: true })
const parameterHints = defineModel('parameterHints', { type: Boolean, required: true })
const cppFormatOnSave = defineModel('cppFormatOnSave', { type: Boolean, required: true })
const showWhitespace = defineModel('showWhitespace', { required: true })
const showRuler = defineModel('showRuler', { required: true })
const rulerColumn = defineModel('rulerColumn', { required: true })
const vimMode = defineModel('vimMode', { required: true })
const showMinimap = defineModel('showMinimap', { required: true })
const cppHighlighting = defineModel('cppHighlighting', { required: true })
const showDiagnosticErrors = defineModel('showDiagnosticErrors', { type: Boolean, required: true })
const showDiagnosticWarnings = defineModel('showDiagnosticWarnings', { type: Boolean, required: true })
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
  { id: 'cpp-format-on-save', label: '保存时格式化 C/C++', model: cppFormatOnSave,
    hint: '使用当前文件的缩进和工程 .clang-format 中的其他样式。' },
  { id: 'wrap-lines', label: '长行自动折行', model: wrap },
  { id: 'whitespace', label: '显示空白字符', model: showWhitespace },
  { id: 'minimap', label: '显示小地图', model: showMinimap },
  {
    id: 'cpp-highlighting',
    label: 'C/C++ 语法着色',
    model: cppHighlighting,
    hint: '使用 Tree-sitter 识别语法，连接 clangd 后按工程信息补充语义着色。关闭后以单色显示代码。',
  },
  { id: 'type-hints', label: 'C/C++ 行内类型提示', model: typeHints,
    hint: '显示自动推导出的类型，例如 C++ 的 auto 变量。' },
  { id: 'parameter-hints', label: 'C/C++ 行内参数名', model: parameterHints,
    hint: '在函数调用处显示参数名。提示不写入源文件。' },
  { id: 'diagnostic-errors', label: '显示错误提示', model: showDiagnosticErrors },
  { id: 'diagnostic-warnings', label: '显示警告提示', model: showDiagnosticWarnings },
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
  ['cpp', 'C/C++', FileCode2, '编译数据库与工具链'],
  ['layout', '工作台布局', PanelsTopLeft, '标题栏与侧栏'],
]
const modes = [
  ['system', '跟随系统', Monitor, '随系统外观切换'],
  ['light', '浅色', Sun, '始终使用浅色界面'],
  ['dark', '深色', Moon, '始终使用深色界面'],
]
let opener
function showModal(trigger = document.activeElement, initialPanel = 'appearance') {
  if (dialog.value.open) return
  opener = trigger
  panel.value = initialPanel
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
const tools = ref([])
const choosingTool = ref(false)
const toolError = ref('')
let toolRequest = 0
function toolMessage(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
async function refreshTools() {
  const request = ++toolRequest
  if (!opened.value || panel.value !== 'cpp') return
  toolError.value = ''
  try {
    const result = await window.chert.cppTools()
    if (request === toolRequest) tools.value = result
  } catch (error) {
    if (request === toolRequest) toolError.value = toolMessage(error)
  }
}
async function chooseTool(name, automatic) {
  choosingTool.value = true
  toolError.value = ''
  try {
    await window.chert.chooseCppTool(name, automatic)
  } catch (error) {
    toolError.value = toolMessage(error)
  } finally {
    choosingTool.value = false
  }
}
watch([panel, opened], refreshTools)
defineExpose({ showModal, opened, refreshTools })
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
            <p class="compile-help">用工程的编译参数查找头文件、跳转定义和识别代码类型。</p>
            <p v-if="!compileProjects.length" class="compile-help">打开工程后可查看它的编译配置。</p>
            <div
              v-for="project in compileProjects"
              :key="project.root"
              class="prefs-group compile-project"
              role="group"
              :aria-label="project.name"
            >
              <header class="compile-project-head">
                <span class="compile-project-icon"><FolderOpen :size="18" aria-hidden="true" /></span>
                <div>
                  <h4>{{ project.name }}</h4>
                  <p :title="project.root">{{ project.root }}</p>
                </div>
              </header>

              <section v-if="project.iar?.targets.length" class="compile-section">
                <h5>IAR 构建配置</h5>
                <IarTargetList
                  :targets="project.iar.targets"
                  :selected="project.selected === null ? project.iar.selected ?? null : null"
                  @choose="emit('select-iar', project.root, $event)"
                />
              </section>

              <section class="compile-section">
                <div class="compile-source-actions">
                  <h5>数据库来源</h5>
                  <div class="compile-actions" role="group" aria-label="编译数据库来源">
                    <button type="button" class="compile-action"
                      :aria-pressed="project.selected === null"
                      :disabled="Boolean(choosingDatabase)"
                      @click="emit('set-database', project.root, null)"
                    >自动查找</button>
                    <button type="button" class="compile-action"
                      :disabled="Boolean(choosingDatabase)"
                      @click="emit('choose-database', project.root)"
                    ><FolderOpen :size="14" aria-hidden="true" />选择编译数据库…</button>
                    <button type="button" class="compile-action compile-reload"
                      :disabled="Boolean(choosingDatabase)"
                      @click="emit('reload-database', project.root)"
                    ><RotateCw :size="14" aria-hidden="true" />重新加载</button>
                  </div>
                </div>
                <ul v-if="project.known.length" class="compile-choices" aria-label="构建目标">
                  <li v-for="{ path, label } in databaseChoices(project)" :key="path">
                    <button type="button" class="compile-action"
                      :title="path" :aria-label="path"
                      :aria-pressed="Boolean(project.selected && pathKey(project.selected) === pathKey(path))"
                      :disabled="Boolean(choosingDatabase)"
                      @click="emit('set-database', project.root, path)"
                    ><FileCode2 :size="14" aria-hidden="true" /><span>{{ label }}</span></button>
                  </li>
                </ul>
              </section>

              <section class="compile-section compile-result">
                <h5>分析状态</h5>
                <div class="compile-status-box">
                  <p v-if="project.iar?.error" class="compile-error" role="status">{{ project.iar.error }}</p>
                  <p v-if="project.error && project.error !== project.iar?.error" class="compile-error" role="status">
                    {{ project.error }}
                  </p>
                  <p v-if="project.iar?.generating" role="status">正在生成 IAR 编译数据库…</p>
                  <p v-else-if="project.iar?.targets.length && !project.iar.selected && !project.selected">
                    选择一个构建配置后，Chert 会按工程记住并自动索引。
                  </p>
                  <template v-else-if="project.iar?.database && !project.selected">
                    <div class="compile-index-summary" role="status">
                      <strong>
                        <Check v-if="project.iar.index?.status === 'complete'" :size="15" aria-hidden="true" />
                        {{ indexLabel(project.iar.index) }}
                      </strong>
                      <span>{{ project.iar.count }} 个源文件</span>
                    </div>
                    <code :title="project.iar.database">{{ project.iar.database }}</code>
                    <p v-if="project.compilation?.status === 'fallback'">
                      当前文件使用 clangd 默认编译参数。
                    </p>
                  </template>
                  <template v-else-if="project.compilation?.status === 'loaded'">
                    <strong class="compile-index-title" role="status">clangd 已加载</strong>
                    <code v-for="path in project.compilation.files" :key="path" :title="path">{{ path }}</code>
                  </template>
                  <p v-else-if="project.compilation?.status === 'fallback'" role="status">
                    未找到可用的编译数据库。clangd 正在使用默认编译参数。
                  </p>
                  <p v-else-if="project.compilation?.status === 'unknown'" role="status">
                    clangd 正在运行，暂未确认数据库路径。
                  </p>
                  <p v-else-if="!project.error && !project.iar?.error">打开工程中的 C/C++ 文件后可查看分析状态。</p>

                  <p v-if="project.compilation?.inferredFrom">
                    当前文件的编译参数由 clangd 根据其他文件推断。
                  </p>
                  <details v-if="project.analyzedFile || (project.iar?.database && !project.selected)" class="compile-details">
                    <summary>分析详情</summary>
                    <dl>
                      <template v-if="project.iar?.database && !project.selected">
                        <dt>生成方式</dt>
                        <dd>{{ project.iar.origin === 'iarbuild' ? 'IAR 导出' : 'IAR 构建记录' }}</dd>
                        <template v-if="project.iar.skipped">
                          <dt>跳过记录</dt>
                          <dd>{{ project.iar.skipped }} 条无效或重复记录</dd>
                        </template>
                      </template>
                      <template v-if="project.analyzedFile">
                        <dt>当前文件</dt>
                        <dd :title="project.analyzedFile">{{ workspacePathLabel(project.analyzedFile, [project.root]) }}</dd>
                      </template>
                      <template v-if="project.compilation?.inferredFrom">
                        <dt>参数来源</dt>
                        <dd :title="project.compilation.inferredFrom">{{ workspacePathLabel(project.compilation.inferredFrom, [project.root]) }}</dd>
                      </template>
                    </dl>
                  </details>
                  <details v-if="showDiagnosticErrors && project.compilation?.missingHeaders?.length" class="compile-details compile-headers">
                    <summary>找不到 {{ project.compilation.missingHeaders.length }} 个头文件</summary>
                    <ul>
                      <li v-for="({ line, message }, index) in project.compilation.missingHeaders" :key="index">
                        第 {{ line + 1 }} 行 · {{ message }}
                      </li>
                    </ul>
                  </details>
                </div>
              </section>
            </div>
            <h3 class="cpp-tools-title">工具链</h3>
            <p class="compile-help">应用于本机所有工程。更换 clangd 后会重新加载语言服务。</p>
            <div class="prefs-group cpp-tools">
              <p v-if="toolError" role="alert" class="compile-error">{{ toolError }}</p>
              <span v-else-if="!tools.length" role="status">正在检测本机工具…</span>
              <section v-for="tool in tools" :key="tool.name" :data-tool="tool.name" class="compile-section">
                <div class="compile-source-actions">
                  <h5>{{ tool.name === 'clangd' ? '语言服务' : '代码格式化' }}
                    <span>{{ tool.name }} {{ tool.version }}</span>
                  </h5>
                  <div class="compile-actions">
                    <button class="compile-action" :disabled="choosingTool"
                      :aria-pressed="!tool.manual" @click="chooseTool(tool.name, true)">
                      <RotateCw :size="13" />自动检测
                    </button>
                    <button class="compile-action" :disabled="choosingTool"
                      :aria-pressed="tool.manual" @click="chooseTool(tool.name, false)">
                      <FolderOpen :size="14" />选择程序…
                    </button>
                  </div>
                </div>
                <div class="cpp-tool-path" :title="tool.path">{{ tool.path }}</div>
                <span v-if="tool.error" class="compile-error">{{ tool.error }}</span>
              </section>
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
