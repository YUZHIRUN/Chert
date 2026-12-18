<script setup>
import { computed, ref, watch } from 'vue'
import { ArrowUpCircle, Check, Download, FolderOpen, Trash2 } from '@lucide/vue'
import { supportCatalog } from '../desktop/languages.ts'
import { languageState } from './languagePackages.js'

const props = defineProps({ group: String, locked: Boolean })
const emit = defineEmits(['pending'])
const pack = computed(() => supportCatalog[props.group])
const installed = computed(() => languageState.value.support?.[props.group])
const shared = computed(() => Object.entries(languageState.value.support ?? {}).some(
  ([group, item]) => group !== props.group && installed.value?.folder === item.folder,
))
const details = ref()
const error = ref('')
const confirming = ref(false)
const progress = ref('')
const failure = reason => String(reason.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const source = { online: '在线安装', offline: '离线安装', local: '本机已有' }
const descriptions = {
  web: 'JavaScript 和 TypeScript 共用一套服务。打开对应文件时启动，不自动下载类型声明。',
  python: '按所选解释器分析导入和类型。格式化可单独安装下方的 Ruff。',
  pythonFormat: '按 Ctrl+Alt+L 时运行，不需要启动 Pyright。使用当前缩进，不读取工程配置。',
  toml: '打开 TOML 文件时启动服务。停用后仍可单独使用语法着色。',
}
const archive = computed(() => {
  if (props.group === 'web') return '同时选择 npm 官方的 typescript-language-server 4.4.1 和 typescript 5.9.3 两个 .tgz 包。'
  const kind = { taplo: 'Windows x64 官方 .gz', ruff: 'PyPI 官方 win_amd64.whl' }[pack.value.tool] ?? 'npm 官方 .tgz'
  return '支持 ' + kind + ' 包，版本 ' + details.value?.versions.join('、') + '。'
})
const formatKey = props.group === 'web' ? 'web' : props.group === 'pythonFormat' ? 'python' : null
const formatOnSave = ref(formatKey && localStorage.getItem('chert.formatOnSave.' + formatKey) === 'true')
function toggleFormatting() {
  formatOnSave.value = !formatOnSave.value
  localStorage.setItem('chert.formatOnSave.' + formatKey, String(formatOnSave.value))
}
const updating = computed(() => installed.value && installed.value.version !== pack.value.version)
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
      <span class="support-version">v{{ installed?.version ?? details?.reuse?.version ?? pack.version }}</span>
      <label v-if="installed && !details?.error">
        {{ installed.enabled ? '已启用' : '已停用' }}
        <button class="switch" type="button" role="switch" :aria-label="pack.name + ' 服务'"
          :aria-checked="installed.enabled" :disabled="locked" @click="change(installed.enabled ? 'disable' : 'enable')"><i /></button>
      </label>
      <span v-else class="support-state">{{ details?.error ? '需修复' : '可选工具' }}</span>
    </div>
    <div class="support-features">
      <span v-for="feature in pack.capabilities" :key="feature"><Check :size="13" />{{ feature }}</span>
    </div>
    <p v-if="pack.tool === 'prettier'">JSON 和 Markdown 可共用一份工具。按 Ctrl+Alt+L 时运行，完成后释放。</p>
    <p v-else>{{ descriptions[group] }}</p>
    <label v-if="formatKey && installed?.enabled && !details?.error" class="format-preference">
      保存时格式化
      <button class="switch" type="button" role="switch" :aria-label="pack.name + ' 保存时格式化'"
        :aria-checked="formatOnSave" :disabled="locked" @click="toggleFormatting"><i /></button>
    </label>
    <div class="support-origin">
      <span>{{ pack.source }} · {{ group === 'web' ? 'Apache-2.0' : 'MIT' }}</span>
      <span v-if="installed" :title="details?.path">{{ source[installed.source] }}{{ shared ? ' · 共享中' : '' }}</span>
      <span v-else-if="details?.reuse">{{ details.reuse.source === 'local' ? '已检测到本机工具' : '已缓存' }} · 无需下载</span>
      <span v-else>下载约 {{ pack.size }}</span>
    </div>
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
      <button class="compile-action" type="button" :disabled="locked" @click="change('offline')">
        <FolderOpen :size="14" />{{ group.startsWith('python') ? '离线安装 ' + pack.name + '…' : '离线安装…' }}
      </button>
      <button v-if="installed" class="compile-action" type="button" :disabled="locked" @click="confirming = true">
        <Trash2 :size="14" />{{ installed.source === 'local' ? '解除关联' : '卸载' }}
      </button>
    </div>
    <p v-if="progress" role="status">{{ progress }}</p>
    <p v-else-if="error || details?.error" role="alert" class="compile-error">{{ error || details.error }}</p>
    <p v-else-if="details?.available && !confirming" class="support-hint">
      离线安装{{ archive }}
    </p>
  </section>
</template>

<style scoped>
.support-box { margin: 12px 0 0; min-width: 0; }
.support-header, .support-origin, .support-features, .support-header label, .support-features span {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
}
.format-preference { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; font-size: 12px; }
.support-header h4 { margin: 0; color: var(--title); font-size: 14px; }
.support-header label, .support-state { margin-left: auto; color: var(--muted); font-size: 12px; }
.support-version, .support-hint { font-size: 11px; }
.support-version { color: var(--muted); }
.support-features { gap: 16px; color: var(--accent-text); margin-top: 12px; font-size: 12px; }
.support-features span { gap: 5px; }
.support-box p, .support-origin { font-size: 12px; color: var(--muted); line-height: 1.6; margin: 8px 0 0; }
.support-origin span { overflow-wrap: anywhere; }
.support-origin { justify-content: space-between; gap: 4px 12px; margin: 14px 0 12px; padding-top: 12px; border-top: 1px solid var(--fine); }
.support-box .compile-actions { flex-wrap: wrap; gap: 6px; justify-content: flex-start; font-size: 12px; }
.support-box .support-hint { margin-top: 12px; font-size: 11px; }
.support-box .remove, .support-box p.compile-error { color: var(--diagnostic-error); }
</style>
