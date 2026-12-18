<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { FolderOpen, RotateCw } from '@lucide/vue'
import { languageState } from './languagePackages.js'
import { toolchains } from '../desktop/languages.ts'

const props = defineProps({ group: { type: String, required: true } })
const tools = ref([])
const choosing = ref(false)
const failure = ref('')
let revision = 0
function message(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
function builtInNode(tool) {
  return tool.name === 'node' && !tool.manual && !tool.version
}
function managedTool(tool) {
  return tool.name === 'typescript' && !tool.manual && languageState.value.support?.web &&
    languageState.value.support.web.source !== 'local'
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
  tools.value = []
  refresh()
}, { immediate: true })
onBeforeUnmount(() => {
  revision++
  unsubscribe()
})
</script>

<template>
  <div class="prefs-group language-tools" :class="{ 'cpp-tools': group === 'cpp' }">
    <p v-if="failure" role="alert" class="compile-error">{{ failure }}</p>
    <span v-else-if="!tools.length" role="status">正在检测本机工具…</span>
    <section v-for="tool in tools" :key="tool.name" :data-tool="tool.name" class="compile-section">
      <div class="compile-source-actions">
        <h5>{{ tool.label }}<span>{{ tool.name }} {{ managedTool(tool) ? '5.9.3' : tool.version }}<template v-if="!managedTool(tool) && tool.source && tool.version"> · {{ tool.source }}</template></span></h5>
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
      <span v-if="managedTool(tool)" class="tool-unavailable">由语言支持包提供</span>
      <span v-else-if="builtInNode(tool)" class="tool-unavailable">使用 Chert 内置运行时</span>
      <div v-else-if="tool.path" class="cpp-tool-path" :title="tool.path">{{ tool.path }}</div>
      <span v-if="tool.error && !managedTool(tool) && !builtInNode(tool)" :class="group === 'cpp' ? 'compile-error' : 'tool-unavailable'">{{ tool.error }}</span>
    </section>
  </div>
</template>
