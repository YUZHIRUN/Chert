<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import PaneDivider from './PaneDivider.vue'
import { ChevronDown, ChevronRight, CircleAlert, TriangleAlert, Info, X } from '@lucide/vue'
import { severityNames, severityLabels } from './diagnosticLevels.js'
import FileGlyph from './FileGlyph.vue'
import DiagnosticFixes from './DiagnosticFixes.vue'
import AgentIcon from './AgentIcon.vue'

const props = defineProps({ groups: Array, errors: Number, warnings: Number, hints: Number, showErrors: Boolean,
  showWarnings: Boolean, requestFixes: Function, assistantEnabled: Boolean })
defineEmits(['hide', 'reveal', 'reference'])
const panel = ref(null)
const collapsed = ref(new Set())
const storageKey = 'chert.problemsRatio'
const defaultRatio = 0.3
const stored = Number(localStorage.getItem(storageKey))
const ratio = ref(stored > 0 && stored < 1 ? stored : defaultRatio)
const available = ref(0)
const maximum = computed(() => Math.max(0, available.value - Math.min(108, available.value / 2)))
const minimum = computed(() => Math.min(maximum.value, 112))
const clamp = value => Math.max(minimum.value, Math.min(maximum.value, Math.round(value)))
const height = computed(() => clamp(available.value * ratio.value))
let observer

function resize(value) {
  if (!available.value) return
  ratio.value = value === undefined ? defaultRatio : clamp(value) / available.value
  localStorage.setItem(storageKey, String(ratio.value))
}
onMounted(() => {
  const host = panel.value.parentElement
  available.value = host.clientHeight
  observer = new ResizeObserver(() => { available.value = host.clientHeight })
  observer.observe(host)
  watchEffect(() => host.style.setProperty('--problems-height', height.value + 'px'))
})
onBeforeUnmount(() => {
  observer?.disconnect()
  panel.value?.parentElement?.style.removeProperty('--problems-height')
})

function toggle(path) {
  const next = new Set(collapsed.value)
  if (!next.delete(path)) next.add(path)
  collapsed.value = next
}
async function openFix(path, item) {
  const group = props.groups.find(({ path: candidate }) => candidate === path)
  if (!group?.canFix) return
  if (collapsed.value.has(path)) toggle(path)
  await nextTick()
  const row = panel.value?.querySelectorAll('.problem-group')[props.groups.indexOf(group)]
    ?.querySelectorAll('.problem-row')[group.items.indexOf(item)]
  const button = row?.querySelector('.diagnostic-fixes-trigger')
  if (!button) return
  button.scrollIntoView({ block: 'nearest' })
  button.focus()
  if (button.getAttribute('aria-expanded') !== 'true') button.click()
}
defineExpose({ focus: () => nextTick(() => panel.value?.focus()), openFix })
</script>

<template>
  <section id="chert-problems" ref="panel" class="problems-panel" aria-labelledby="problems-heading" tabindex="-1">
    <PaneDivider horizontal reverse controls="chert-problems" label="调整问题面板高度" hint="拖动调整高度，双击复位"
      :minimum="minimum" :maximum="maximum" :value="height" @resize="resize" @reset="resize()" />
    <header class="problems-header">
      <h2 id="problems-heading">问题</h2>
      <div class="problems-counts" role="status">
        <span v-if="showErrors" :data-severity="errors ? 'error' : undefined">
          <CircleAlert :size="13" aria-hidden="true" />{{ errors }} 个错误
        </span>
        <span v-if="showWarnings" :data-severity="warnings ? 'warning' : undefined">
          <TriangleAlert :size="13" aria-hidden="true" />{{ warnings }} 个警告
        </span>
        <span v-if="hints" data-severity="hint">
          <Info :size="13" aria-hidden="true" />{{ hints }} 个提示
        </span>
      </div>
      <button type="button" aria-label="关闭问题面板" title="关闭问题面板" @click="$emit('hide')"><X :size="16" /></button>
    </header>
    <div class="problems-content">
      <p v-if="!groups.length" class="problems-empty">
        {{ showErrors || showWarnings ? '暂无问题' : '错误和警告提示已关闭' }}
      </p>
      <section v-for="group in groups" :key="group.path" class="problem-group">
        <button class="problem-file list-row" :aria-expanded="!collapsed.has(group.path)" :title="group.path" @click="toggle(group.path)">
          <component :is="collapsed.has(group.path) ? ChevronRight : ChevronDown" :size="13" />
          <FileGlyph :name="group.name" :size="14" />
          <strong>{{ group.name }}</strong>
          <span class="problem-path">{{ group.directory }}</span>
          <span class="problem-file-count">{{ group.items.length }}</span>
        </button>
        <ul v-if="!collapsed.has(group.path)">
          <li v-for="(item, index) in group.items" :key="index + ':' + JSON.stringify(item)" class="problem-row">
            <button class="problem-item list-row" :data-severity="severityNames[item.severity]"
              :title="[severityLabels[item.severity], group.provider, item.code].filter(Boolean).join(' · ')"
              @click="$emit('reveal', group.path, item)">
              <component :is="item.severity === 1 ? CircleAlert : item.severity === 2 ? TriangleAlert : Info" :size="14" aria-hidden="true" />
              <span class="problem-message">{{ item.message }}</span>
              <span class="problem-position">第 {{ item.line + 1 }} 行，{{ item.column + 1 }} 列</span>
            </button>
            <button v-if="assistantEnabled" class="reference" title="将诊断添加到 Chert Agent" aria-label="将诊断添加到 Chert Agent"
              @click="$emit('reference', group, item)"><AgentIcon :size="15" /></button>
            <DiagnosticFixes v-if="group.canFix" :key="group.revision" placement="row"
              :request="() => requestFixes(group.path, item)" />
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>

<style scoped>
.problems-panel {
  position: absolute;
  inset: auto 0 0;
  z-index: 7;
  height: var(--problems-height);
  box-shadow: 0 -6px 18px rgb(0 0 0 / 8%);
  display: flex;
  flex-direction: column;
  min-width: 0;
  border-top: 1px solid var(--line);
  background: var(--panel);
  outline: none;
}
.problems-header {
  min-height: 38px;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 0 9px 0 16px;
  border-bottom: 1px solid var(--fine);
}
.problems-header h2 { margin: 0; color: var(--title); font-size: 13px; }
.problems-counts { display: flex; flex: 1; min-width:0; overflow-x:auto; gap: 12px; font-size: 12px; }
.problems-counts span { display: flex; align-items: center; gap: 5px; white-space: nowrap; }
.problems-header button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  color: var(--muted);
}
.problems-header button:hover { background: var(--hover); }
.problems-content { overflow: auto; padding: 6px 8px; }
.problems-empty { margin: 14px 8px; color: var(--muted); }
.problem-file, .problem-item {
  display: flex;
  width: 100%;
  min-height: 27px;
  align-items: center;
  gap: 7px;
  text-align: left;
  border-radius: 5px;
}
.problem-file { padding: 2px 9px; }
.problem-file strong { color: var(--title); max-width: 65%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.problem-file svg, .problem-item svg { flex-shrink: 0; }
.problem-path, .problem-file-count, .problem-position { color: var(--muted); font-size: 11px; }
.problem-path { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.problem-file-count { padding: 1px 7px; background: var(--selected); border-radius: 10px; }
.problem-group ul { list-style: none; margin: 0 0 4px; padding: 0; }
.problem-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: start; }
.reference { display:grid; place-items:center; width:27px; height:27px; border-radius:6px; opacity:0; color:var(--muted); }
.problem-row:is(:hover,:focus-within) .reference { opacity:1; }
.reference:hover { background:var(--hover); color:var(--accent-text); }
.problem-row:has(.diagnostic-fixes-trigger[aria-expanded='true']) .problem-item { background-color: var(--selected); }
.problem-item { align-items: start; padding: 4px 9px 4px 29px; }
.problem-item svg { margin-top: 2px; }
.problem-message { flex: 1; min-width: 0; color: var(--text); overflow-wrap: anywhere; }
.problem-position { flex: none; white-space: nowrap; }
[data-severity='error'] { color: var(--diagnostic-error); }
[data-severity='warning'] { color: var(--diagnostic-warning); }
[data-severity='hint'] { color: var(--diagnostic-hint); }
</style>
