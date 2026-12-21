<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { FolderOpen, RotateCw, Info } from '@lucide/vue'
import { languageState } from './languagePackages.js'
import { toolchains } from '../desktop/languages.ts'

const props = defineProps({ group: { type: String, required: true } })
const tools = ref([])
const choosing = ref(false)
const showHelp = ref(false)
const help = {
  cpp: '工具路径适用于所有工程。切换 clangd 会重启服务。格式化沿用当前文件缩进和工程 .clang-format。',
  rust: 'Cargo 用于工作区分析，rustfmt 用于格式化。标准库跳转需要 rust-src。手选的 rust-analyzer 优先。',
  web: '支持 TypeScript 5.8.3 或 5.9.3。未检测到 Node.js 18 及以上版本时使用内置运行时。',
  python: '解释器适用于所有工程，也可选择虚拟环境中的 Python。',
}
const failure = ref('')
let revision = 0
function message(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
function builtInNode(tool) {
  return tool.name === 'node' && !tool.manual && !tool.version
}
function managedTool(tool) {
  if (tool.name === 'rust-analyzer') return !tool.manual && languageState.value.support?.rust &&
    languageState.value.support.rust.source !== 'local'
  return tool.name === 'typescript' && !tool.manual && languageState.value.support?.web &&
    languageState.value.support.web.source !== 'local'
}
function toolVersion(tool) {
  if (!managedTool(tool)) return tool.version
  return tool.name === 'rust-analyzer' ? languageState.value.support.rust.version : '5.9.3'
}
async function refresh() {
  const current = ++revision
  failure.value = ''
  try {
    const result = await window.chert.languageTools(props.group)
    if (current === revision) tools.value = result
  } catch (error) {
    if (current === revision) failure.value = message(error)
  }
}
async function choose(name, automatic) {
  const current = revision
  choosing.value = true
  failure.value = ''
  try {
    await window.chert.chooseLanguageTool(props.group, name, automatic)
  } catch (error) {
    if (current === revision) failure.value = message(error)
  } finally {
    choosing.value = false
  }
}
const unsubscribe = window.chert.onLanguageToolChanged(name => {
  if (toolchains[props.group].tools.includes(name)) refresh()
})
watch(() => props.group, () => {
  showHelp.value = false
  tools.value = []
  refresh()
}, { immediate: true })
onBeforeUnmount(() => {
  revision++
  unsubscribe()
})
</script>

<template>
  <template v-if="group !== 'python'">
    <h3 class="cpp-tools-title">工具链
      <button type="button" class="tool-help" aria-label="工具链说明" aria-controls="toolchain-help"
        :aria-expanded="showHelp" @click="showHelp = !showHelp"><Info :size="15" /></button>
    </h3>
    <p v-show="showHelp" id="toolchain-help" class="compile-help">{{ help[group] }}</p>
  </template>
  <div class="prefs-group language-tools" :class="{ 'cpp-tools': group === 'cpp' }">
    <p v-if="failure" role="alert" class="compile-error">{{ failure }}</p>
    <span v-else-if="!tools.length" role="status">正在检测本机工具…</span>
    <section v-for="tool in tools" :key="tool.name" :data-tool="tool.name" class="compile-section">
      <div class="compile-source-actions">
        <h5>
          {{ tool.label }}
          <span :title="managedTool(tool) ? '由语言支持包提供' : tool.source">{{ tool.name }} {{ toolVersion(tool) }}</span>
          <button v-if="group === 'python'" type="button" class="tool-help" aria-label="解释器说明"
            :aria-expanded="showHelp" aria-controls="toolchain-help" @click="showHelp = !showHelp"><Info :size="14" /></button>
        </h5>
        <div class="compile-actions" role="group" :aria-label="tool.name">
          <button type="button" class="compile-action" :disabled="choosing"
            :aria-pressed="!tool.manual" @click="choose(tool.name, true)">
            <RotateCw :size="13" />自动检测
          </button>
          <button type="button" class="compile-action" :disabled="choosing"
            :aria-pressed="tool.manual" @click="choose(tool.name, false)">
            <FolderOpen :size="14" />{{ tool.name === 'typescript' ? '选择文件…' : '选择程序…' }}
          </button>
        </div>
      </div>
      <span v-if="builtInNode(tool)" class="tool-unavailable">Chert 内置运行时</span>
      <template v-else-if="!managedTool(tool)">
        <div v-if="tool.path && (tool.version || tool.manual)" class="cpp-tool-path" :title="tool.path">{{ tool.path }}</div>
        <span v-if="tool.error" :class="group === 'cpp' ? 'compile-error' : 'tool-unavailable tool-warning'">{{ tool.error }}</span>
      </template>
      <p v-if="group === 'python'" v-show="showHelp" id="toolchain-help">{{ help[group] }}</p>
    </section>
  </div>
</template>
