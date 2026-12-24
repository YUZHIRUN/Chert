<script setup>
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight, RotateCcw, SlidersHorizontal } from '@lucide/vue'
import { languageGroup, languages, serviceFor } from '../desktop/languages.ts'
import { displayLevel, languageRules, inheritedLevel, overridesFor, setDiagnosticLevel, severityLabels, severityNames } from './diagnosticLevels.js'

const props = defineProps({ group: String, activeLanguage: String, diagnostics: Map })
const members = Object.keys(languages).filter(id => languageGroup(id) === props.group)
const language = ref(members.includes(props.activeLanguage) ? props.activeLanguage : members[0])
const expanded = ref(false)
const overrides = computed(() => overridesFor(language.value))
const defaults = [1, 2, 3].map(level => ({ key: severityNames[level], label: '服务报告的' + severityLabels[level], level }))

const descriptions = {
  'rust-analyzer': {
    E0308: '类型不匹配', E0063: '缺少结构体字段', E0425: '找不到名称', E0432: '导入路径无法解析',
  },
  pyright: {
    reportOptionalCall: '调用可能为 None 的对象',
    reportOptionalMemberAccess: '访问可能为 None 的对象成员',
    reportReturnType: '返回类型不匹配',
    reportAttributeAccessIssue: '属性访问错误',
  },
  'typescript-language-server': {
    2304: '找不到名称', 2307: '找不到模块', 2322: '赋值类型不匹配', 2345: '参数类型不匹配',
    6133: '已声明但未使用',
  },
  clangd: {
    pp_file_not_found: '找不到头文件', undeclared_var_use: '未声明的标识符',
  },
}

const rules = computed(() => {
  const known = languageRules[language.value] ?? {}
  const labels = descriptions[serviceFor(language.value)]
  const rows = new Map(Object.entries(known).map(([code, rule]) => [code, { code, label: rule.label }]))
  for (const packet of props.diagnostics.values()) {
    if (packet.language !== language.value) continue
    for (const { code, severity, message } of packet.items) {
      if (!code) continue
      const row = rows.get(code) ?? { code, message }
      if (row.level != null && row.level !== severity &&
          inheritedLevel(language.value, row.level, code) !== inheritedLevel(language.value, severity, code))
        row.mixed = true
      row.level = severity
      rows.set(code, row)
    }
  }
  // Keep the rule editable after the corresponding file is closed or fixed.
  for (const key of Object.keys(overrides.value ?? {})) {
    if (!key.startsWith('code:')) continue
    const code = key.slice(5)
    if (!rows.has(code)) rows.set(code, { code })
  }
  return [...rows.values()].map(row => ({
    ...row, key: 'code:' + row.code, level: row.level ?? known[row.code]?.level,
    label: row.label ?? (Object.hasOwn(labels ?? {}, row.code) ? labels[row.code] : row.code),
  }))
})

const sections = computed(() => [
  { label: '按规则设置', rows: rules.value },
  { label: rules.value.length ? '未单独设置的诊断' : '默认级别', rows: defaults },
].filter(section => section.rows.length))

function select(row, level) {
  const fallback = row.code ? inheritedLevel(language.value, row.level, row.code) : row.level
  setDiagnosticLevel(language.value, row.key, !row.mixed && level === fallback ? undefined : level)
}
</script>

<template>
  <section class="prefs-group language-diagnostics">
    <button type="button" class="level-header" aria-label="诊断级别" :aria-expanded="expanded"
      aria-controls="language-level-options" @click="expanded = !expanded">
      <SlidersHorizontal :size="15" />
      <strong>{{ expanded ? languages[language].label + ' · ' : '' }}诊断级别</strong>
      <span>{{ overrides ? '已自定义' : '默认' }}</span>
      <component :is="expanded ? ChevronDown : ChevronRight" :size="15" />
    </button>
    <div v-if="expanded" id="language-level-options">
      <div class="level-tools">
        <div v-if="members.length > 1" class="level-choices" role="group" aria-label="选择诊断语言">
          <button v-for="id in members" :key="id" type="button" :aria-pressed="language === id"
            @click="language = id">{{ languages[id].label }}</button>
        </div>
        <p>只调整本机显示。工程已关闭的检查不会额外启用。</p>
        <button class="reset" type="button" :disabled="!overrides" @click="setDiagnosticLevel(language)">
          <RotateCcw :size="13" />恢复默认
        </button>
      </div>
      <div v-for="section in sections" :key="section.label" class="level-section">
        <h4>{{ section.label }}</h4>
        <div v-for="row in section.rows" :key="row.key" class="level-row" :data-rule="row.key">
          <div class="level-label">
            <span :title="[row.code, row.message].filter(Boolean).join('\n')">{{ row.label }}</span>
            <small v-if="row.mixed && overrides?.[row.key] == null">按文件显示</small>
            <button v-if="overrides?.[row.key] != null" type="button" :aria-label="'重置' + row.label"
              title="重置这条规则" @click="setDiagnosticLevel(language, row.key)"><RotateCcw :size="12" /></button>
          </div>
          <div role="group" :aria-label="row.label" class="level-choices">
            <button v-for="value in [1, 2, 3, 0]" :key="value" type="button"
              :aria-pressed="(!row.mixed || overrides?.[row.key] != null) && displayLevel(language, row.level, row.code) === value"
              :data-level="severityNames[value]" @click="select(row, value)">{{ severityLabels[value] }}</button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.language-diagnostics { padding: 0; margin-bottom: 16px; }
.level-header, .level-tools, .level-row, .level-label, .reset, .level-choices {
  display: flex;
  align-items: center;
  gap: 8px;
}
.level-header { padding: 12px 14px; color: var(--muted); width: 100%; border-radius: 11px; text-align: left; }
.level-header strong { color: var(--title); font-size: 13px; flex: 1; }
.level-header span { font-size: 12px; }
.level-header:hover, .level-label button:hover, .reset:enabled:hover { background: var(--hover); color: var(--accent-text); }
#language-level-options { padding: 0 14px 10px; }
.level-tools { flex-wrap: wrap; border-top: 1px solid var(--fine); padding: 10px 0 12px; }
.level-tools .level-choices + p { order: 1; flex-basis: 100%; }
.reset { margin-left: auto; color: var(--accent-text); padding: 4px 6px; border-radius: 5px; font-size: 12px; }
.reset:disabled { color: var(--muted); opacity: .65; }
p { color: var(--muted); font-size: 12px; line-height: 1.65; margin: 0; }
.level-section + .level-section { margin-top: 14px; }
.level-section h4 { font-size: 12px; color: var(--muted); margin: 0; padding-bottom: 4px; }
.level-row { justify-content: space-between; flex-wrap: wrap; padding: 5px 0; border-top: 1px solid var(--fine); }
.level-label { min-width: 0; font-size: 13px; overflow-wrap: anywhere; gap: 4px; }
.level-label small { color: var(--muted); white-space: nowrap; }
.level-label button { display: grid; padding: 4px; color: var(--muted); border-radius: 4px; }
.level-choices { padding: 2px; gap: 1px; border: 1px solid var(--fine); border-radius: 7px; }
.level-row .level-choices { margin-left: auto; min-width: 0; }
.level-row .level-choices button { padding-inline: clamp(5px, .9vw, 11px); white-space: nowrap; }
.level-choices button { --ink: var(--accent-text); font-size: 12px; padding: 4px 11px; border-radius: 4px; color: var(--muted); }
.level-choices button:hover { background: var(--hover); }
.level-choices [data-level="error"] { --ink: var(--diagnostic-error); }
.level-choices [data-level="warning"] { --ink: var(--diagnostic-warning); }
.level-choices [data-level="hint"] { --ink: var(--text); }
.level-choices button[aria-pressed="true"] {
  font-weight: 600;
  color: var(--ink);
  background: color-mix(in srgb, var(--ink) 12%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 14%, transparent);
}
</style>
