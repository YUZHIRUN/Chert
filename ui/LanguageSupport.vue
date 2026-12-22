<script setup>
import { computed, ref, watch } from 'vue'
import { ArrowUpCircle, ChevronDown, Download, FolderOpen, Trash2 } from '@lucide/vue'
import { supportCatalog } from '../desktop/languages.ts'
import { languageState, rustChecks, rustHints, useTomlSchema, toggleTomlSchema } from './languagePackages.js'

const props = defineProps({ group: String, bundled: Boolean, locked: Boolean, projects: Array })
const emit = defineEmits(['pending'])
const pack = computed(() => supportCatalog[props.group])
const installed = computed(() => languageState.value.support?.[props.group])
const shared = computed(() => Object.entries(languageState.value.support ?? {}).some(
  ([group, item]) => group !== props.group && installed.value?.folder === item.folder,
))
const expanded = ref(false)
const details = ref()
const error = ref('')
const confirming = ref(false)
const progress = ref('')
const failure = reason => String(reason.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const source = { online: '在线安装', offline: '离线安装', local: '本机已有' }
const descriptions = {
  yaml: '按文档中的 yaml-language-server 声明加载工程内的 JSON Schema。',
  xml: '按文档声明匹配本地 XSD。支持 XML、ARXML 和 XSD。',
  jsonService: '使用文档的本地 $schema，不联网读取工程引用。',
  tailwind: '在已安装的 HTML、Vue、JavaScript / TypeScript 和 CSS 中补全。读取 v4 主题与常见 v3 静态配置，不执行工程脚本。',
  vue: '与 HTML、CSS 共用基础工具包。启用后可选装 Vue Language Tools。',
  vueTypes: '按工程配置解析类型和别名。需启用 Vue，空闲后自动释放。',
  html: '与 CSS、Vue 共用安装包，独立启用。检查标签、属性和内嵌样式。',
  css: '与 HTML、Vue 共用安装包，独立启用。只分析当前文档。',
  rust: '按工程共享服务。默认离线分析，不预热索引，不运行构建脚本和过程宏。',
  web: 'JavaScript 和 TypeScript 共用服务，不自动下载类型声明。',
  python: '使用所选解释器分析导入和类型。',
  pythonFormat: '使用当前文件的缩进，独立于 Pyright 和工程配置。',
  toml: '打开 TOML 文件时启动服务。停用后仍可单独使用语法着色。',
}
const archive = computed(() => {
  if (props.group === 'yaml') return '选择包含 20 个 npm 原包的目录。'
  if (props.group === 'xml') return '选择包含 5 个 npm 原包和 W3C xml.xsd 的目录。'
  if (props.group === 'jsonService') return '选择包含 6 个 npm 原包的目录。'
  if (pack.value.tool === 'web-markup') return '选择包含 7 个 npm 原包的目录。'
  if (props.group === 'vueTypes') return '选择包含 23 个 npm 原包的目录。'
  if (props.group === 'web') return '同时选择 npm 官方的 typescript-language-server 4.4.1 和 typescript 5.9.3 两个 .tgz 包。'
  if (props.group === 'rust') return '选择 Windows x64 官方 .zip 原包（2026-12-14 或 2026-12-07）。'
  const kind = { taplo: 'Windows x64 官方 .gz', ruff: 'PyPI 官方 win_amd64.whl' }[pack.value.tool] ?? 'npm 官方 .tgz'
  return kind + ' · ' + (details.value?.versions ?? [pack.value.version]).join('、')
})
function toggleHints(key) {
  rustHints[key] = !rustHints[key]
  localStorage.setItem('chert.rustHints.' + key, String(rustHints[key]))
}
const formatKey = ['web', 'rust', 'html', 'css', 'vue', 'xml', 'yaml', 'toml'].includes(props.group) ? props.group : props.group === 'pythonFormat' ? 'python' : null
const formatOnSave = ref(formatKey && localStorage.getItem('chert.formatOnSave.' + formatKey) === 'true')
function toggleFormatting() {
  formatOnSave.value = !formatOnSave.value
  localStorage.setItem('chert.formatOnSave.' + formatKey, String(formatOnSave.value))
}
const updating = computed(() => installed.value && !(props.group === 'rust' && installed.value.source === 'local') && installed.value.version !== pack.value.version)
const button = computed(() => {
  if (details.value?.error) return '重新安装'
  if (updating.value) return '更新至 ' + pack.value.version
  if (details.value?.reuse) return details.value.reuse.source === 'local' ? '使用本机版本' : '复用并启用'
  return '安装并启用'
})
watch(languageState, async (_value, _before, cleanup) => {
  let current = true
  cleanup(() => { current = false })
  confirming.value = false
  details.value = undefined
  try {
    error.value = ''
    const info = await window.chert.inspectSupport(props.group)
    if (current) details.value = info
  } catch (reason) {
    if (current) error.value = failure(reason)
  }
}, { immediate: true })

async function change(action) {
  if (props.locked || progress.value) return
  emit('pending', true)
  error.value = ''
  confirming.value = false
  progress.value = action === 'install' ? '正在准备并校验工具…' : action === 'offline' ? '等待选择并校验原包…' : '正在更新设置…'
  try {
    await window.chert.changeSupport(props.group, action)
  } catch (reason) {
    error.value = failure(reason)
  } finally {
    progress.value = ''
    emit('pending', false)
  }
}
</script>

<template>
  <section class="prefs-group support-box" :aria-label="pack.name + ' 语言工具'" :aria-busy="!!progress">
    <div class="support-header">
      <h4>{{ pack.name }}</h4>
      <span v-if="installed" class="support-version">v{{ details?.localVersion ?? installed.version }}</span>
      <span v-else class="support-version">{{ ['vueTypes', 'tailwind'].includes(group) ? '可选增强' : ['prettier', 'ruff'].includes(pack.tool) ? '格式化' : '语言服务' }}</span>
      <label v-if="installed && !details?.error">
        {{ installed.enabled ? '已启用' : '已停用' }}
        <button class="switch" type="button" role="switch" :aria-label="pack.name + ' 服务'"
          :aria-checked="installed.enabled" :disabled="locked" @click="change(installed.enabled ? 'disable' : 'enable')"><i /></button>
      </label>
      <span v-if="details?.error" class="support-state">需修复</span>
      <span v-else-if="!installed && details?.available" class="support-state">
        {{ details.reuse ? '无需下载' : pack.size }}
      </span>
    </div>
    <label v-if="formatKey && installed?.enabled && !details?.error" class="format-preference">
      保存时格式化
      <button class="switch" type="button" role="switch" :aria-label="pack.name + ' 保存时格式化'"
        :aria-checked="formatOnSave" :disabled="locked" @click="toggleFormatting"><i /></button>
    </label>
    <template v-if="group === 'toml' && installed?.enabled && !details?.error && projects?.length">
      <label v-for="project in projects" :key="project.root" class="format-preference">
        <span :title="project.root">Schema 补全与校验 · {{ project.name }}</span>
        <button class="switch" type="button" role="switch" :aria-label="'TOML Schema · ' + project.name"
          aria-describedby="toml-schema-notice" :aria-checked="useTomlSchema(project.root)"
          @click="toggleTomlSchema(project.root)"><i /></button>
      </label>
      <p id="toml-schema-notice">Taplo 可能访问工程指定的远程 Schema。仅对可信工程开启。</p>
    </template>
    <template v-if="group === 'rust' && installed?.enabled && !details?.error">
      <label v-for="(title, key) in { types: '行内类型提示', parameters: '行内参数名' }" :key="key" class="format-preference">
        {{ title }}
        <button class="switch" type="button" role="switch" :aria-label="'Rust ' + title" :aria-checked="rustHints[key]"
          @click="toggleHints(key)"><i /></button>
      </label>
      <template v-if="projects?.length">
        <label v-for="project in projects" :key="project.root" class="format-preference">
          <span :title="project.root">保存时运行 cargo check · {{ project.name }}</span>
          <button class="switch" type="button" role="switch" :aria-label="'cargo check · ' + project.name"
            aria-describedby="rust-check-notice" :aria-checked="rustChecks.has(project.root)"
            @click="rustChecks.has(project.root) ? rustChecks.delete(project.root) : rustChecks.add(project.root)"><i /></button>
        </label>
        <p id="rust-check-notice">仅本次会话。可能执行构建脚本，请只对可信工程开启。</p>
      </template>
    </template>
    <p v-if="group === 'tailwind' && !installed" class="support-version">配合 HTML、Vue、JS / TS 或 CSS 语言包使用。</p>
    <p v-if="details && !details.available" role="status">当前平台暂无适用版本。</p>
    <div v-else-if="confirming" class="compile-actions">
      <span>{{ installed.source === 'local' ? '仅解除关联，保留本机工具。' : shared ? '其他语言仍可使用此工具。' : '卸载后将移除这份工具文件。' }}</span>
      <button class="compile-action" type="button" @click="confirming = false">取消</button>
      <button class="compile-action remove" type="button" :disabled="locked" @click="change('uninstall')">确认卸载</button>
    </div>
    <div v-else class="compile-actions">
      <button v-if="!installed || updating || details?.error" type="button" class="compile-action" aria-pressed="true"
        :disabled="locked || !details" @click="change('install')">
        <ArrowUpCircle v-if="updating" :size="14" /><Download v-else :size="14" />{{ button }}
      </button>
      <button v-if="!bundled" class="compile-action" type="button" :disabled="locked" :title="archive"
        :aria-label="group.startsWith('python') || group === 'jsonService' || group === 'tailwind' ? '离线安装 ' + pack.name + '…' : undefined" @click="change('offline')">
        <FolderOpen :size="14" />离线安装…
      </button>
      <button v-if="installed && !bundled" class="compile-action" type="button" :disabled="locked" @click="confirming = true">
        <Trash2 :size="14" />{{ installed.source === 'local' ? '解除关联' : '卸载' }}
      </button>
      <button type="button" class="tool-details-toggle" :aria-label="pack.name + ' 详情'" :aria-expanded="expanded"
        :aria-controls="'support-details-' + group" @click="expanded = !expanded">详情<ChevronDown :size="14" /></button>
    </div>
    <p v-if="progress" role="status">{{ progress }}</p>
    <p v-else-if="error || details?.error" role="alert" class="compile-error">{{ error || details.error }}</p>
    <div v-show="expanded && !confirming" :id="'support-details-' + group" class="tool-details">
      <p class="support-features">
        <strong>功能</strong><span v-for="(feature, index) in pack.capabilities" :key="feature">{{ feature }}{{ index + 1 < pack.capabilities.length ? '、' : '' }}</span>
      </p>
      <p v-if="pack.tool === 'prettier'">JSON 和 Markdown 共用，按 Ctrl+Alt+L 运行后释放。</p>
      <p v-else>{{ descriptions[group] }}</p>
      <p v-if="installed"><strong>安装方式</strong><span :title="details?.path">{{ details?.localVersion ? '本机已有' : source[installed.source] }}</span>{{ shared ? ' · 共享中' : '' }}</p>
      <p><strong>可用版本</strong>{{ pack.version }} · {{ pack.source }} · {{ group === 'yaml' ? 'MIT / ISC 等' : group === 'xml' ? 'MIT / ISC / W3C' : group === 'vueTypes' ? 'MIT / Apache-2.0 等' : group === 'web' ? 'Apache-2.0' : 'MIT' }}</p>
      <p v-if="!bundled && details?.available"><strong>离线安装</strong>{{ archive }}</p>
    </div>
  </section>
</template>

<style scoped>
.support-box { margin: 12px 0 0; min-width: 0; }
.support-header, .support-header label {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
}
.support-header h4 { margin: 0; color: var(--title); font-size: 14px; overflow-wrap: anywhere; }
.support-header label, .support-state { margin-left: auto; color: var(--muted); font-size: 12px; }
.support-version { color: var(--muted); font-size: 12px; }
.support-features { text-wrap: balance; }
.support-features span { display: inline-block; white-space: nowrap; }
.format-preference {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px;
}
.format-preference span { overflow-wrap: anywhere; }
.format-preference .switch { flex: none; }
.support-box > p { font-size: 12px; color: var(--muted); line-height: 1.6; margin: 8px 0 0; overflow-wrap: anywhere; }
.support-box .compile-actions { margin-top: 12px; font-size: 12px; }
.format-preference ~ .compile-actions { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--fine); }
.support-box .remove, .support-box p.compile-error { color: var(--diagnostic-error); }
</style>
