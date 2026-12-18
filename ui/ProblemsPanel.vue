<script setup>
import { nextTick, ref } from 'vue'
import { ChevronDown, ChevronRight, CircleAlert, TriangleAlert, Info, X } from '@lucide/vue'
import { severityNames, severityLabels } from './diagnosticLevels.js'
import FileGlyph from './FileGlyph.vue'
import DiagnosticFixes from './DiagnosticFixes.vue'

const props = defineProps({ groups: Array, errors: Number, warnings: Number, hints: Number, showErrors: Boolean,
  showWarnings: Boolean, requestFixes: Function })
defineEmits(['hide', 'reveal'])
const panel = ref(null)
const collapsed = ref(new Set())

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
        <button class="problem-file" :aria-expanded="!collapsed.has(group.path)" :title="group.path" @click="toggle(group.path)">
          <component :is="collapsed.has(group.path) ? ChevronRight : ChevronDown" :size="13" />
          <FileGlyph :name="group.name" :size="14" />
          <strong>{{ group.name }}</strong>
          <span class="problem-path">{{ group.directory }}</span>
          <span class="problem-file-count">{{ group.items.length }}</span>
        </button>
        <ul v-if="!collapsed.has(group.path)">
          <li v-for="(item, index) in group.items" :key="index + ':' + JSON.stringify(item)" class="problem-row">
            <button class="problem-item" :data-severity="severityNames[item.severity]"
              :title="[severityLabels[item.severity], group.provider, item.code].filter(Boolean).join(' · ')"
              @click="$emit('reveal', group.path, item)">
              <component :is="item.severity === 1 ? CircleAlert : item.severity === 2 ? TriangleAlert : Info" :size="14" aria-hidden="true" />
              <span class="problem-message">{{ item.message }}</span>
              <span class="problem-position">第 {{ item.line + 1 }} 行，{{ item.column + 1 }} 列</span>
            </button>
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
  flex: 0 0 auto;
  height: clamp(148px, 27vh, 260px);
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
.problems-counts { display: flex; flex: 1; gap: 12px; font-size: 12px; }
.problems-counts span { display: flex; align-items: center; gap: 5px; white-space: nowrap; }
.problems-header button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  color: var(--muted);
}
.problems-header button:hover, .problem-file:hover, .problem-item:hover { background: var(--hover); }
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
.problem-file { padding: 3px 9px; }
.problem-file strong { color: var(--title); max-width: 65%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.problem-file svg, .problem-item svg { flex-shrink: 0; }
.problem-path, .problem-file-count, .problem-position { color: var(--muted); font-size: 11px; }
.problem-path { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.problem-file-count { padding: 1px 7px; background: var(--selected); border-radius: 10px; }
.problem-group ul { list-style: none; margin: 0 0 4px; padding: 0; }
.problem-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; }
.problem-row:has(.diagnostic-fixes-trigger[aria-expanded='true']) { background: var(--hover); border-radius: 5px; }
.problem-item { align-items: start; padding: 5px 9px 5px 29px; }
.problem-item svg { margin-top: 2px; }
.problem-message { flex: 1; min-width: 0; color: var(--text); overflow-wrap: anywhere; }
.problem-position { flex: none; white-space: nowrap; }
[data-severity='error'] { color: var(--diagnostic-error); }
[data-severity='warning'] { color: var(--diagnostic-warning); }
[data-severity='hint'] { color: var(--diagnostic-hint); }
</style>
