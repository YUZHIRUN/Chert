import { shallowRef } from 'vue'

export const severityNames = ['hidden', 'error', 'warning', 'hint']
export const severityLabels = ['隐藏', '错误', '警告', '提示']
const cssRules = {
  unknownProperties: { label: '未知属性', level: 2, warningsOnly: true },
  emptyRules: { label: '空规则集', level: 3, warningsOnly: true },
}
export const languageRules = {
  powershell: {
    'path-argument': { label: '变量路径参数解析不确定', level: 0 },
    'missing-token': { label: '缺少语法标记', level: 2 },
  },
  yaml: {
    'yaml-syntax': { label: 'YAML 语法与重复键', level: 1 },
    'yaml-schema': { label: 'Schema 不匹配', level: 2 },
  },
  xml: {
    'xml-syntax': { label: 'XML 语法', level: 1 },
    'xml-schema': { label: 'XSD 不匹配', level: 2 },
  },
  json: {
    'json-duplicate': { label: '重复键', level: 2 },
    'json-schema': { label: 'Schema 不匹配', level: 2 },
  },
  html: {
    'tag-pair': { label: '标签不匹配', level: 1 },
    'attr-no-duplication': { label: '重复属性', level: 1 },
    'id-unique': { label: '重复 ID', level: 2 },
    ...cssRules,
  },
  vue: {
    'vue-template': { label: '模板语法', level: 1 },
    'vue-script': { label: '脚本语法', level: 1 },
    'vue-structure': { label: '组件结构', level: 1 },
    ...cssRules,
  },
  css: cssRules,
  rust: {
    unused_variables: { label: '未使用的变量', level: 3, warningsOnly: true },
    unused_mut: { label: '不需要的 mut', level: 3, warningsOnly: true },
  },
  python: {
    reportAssignmentType: { label: '赋值类型不匹配', level: 2 },
    reportArgumentType: { label: '参数类型不匹配', level: 2 },
    reportUnusedImport: { label: '未使用的导入', level: 3 },
    reportUnusedVariable: { label: '未使用的变量', level: 3 },
    reportMissingImports: { label: '找不到导入模块', level: 1 },
    reportUndefinedVariable: { label: '未定义的名称', level: 1 },
  },
}

const storageKey = 'chert.diagnosticLevels.v1'
function readLevels() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey))
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved
  } catch (error) { console.warn('无法读取诊断级别', error) }
  return {}
}
const preferences = shallowRef(readLevels())
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) preferences.value = readLevels()
})

export function overridesFor(language) {
  const rules = preferences.value[language]
  return rules && typeof rules === 'object' && !Array.isArray(rules) ? rules : undefined
}

export function setDiagnosticLevel(language, key, level) {
  const all = { ...preferences.value }
  const rules = key ? { ...overridesFor(language) } : {}
  if (level == null) delete rules[key]
  else rules[key] = level
  if (Object.keys(rules).length) all[language] = rules
  else delete all[language]
  localStorage.setItem(storageKey, JSON.stringify(all))
  preferences.value = all
}

function validLevel(value) {
  return Number.isInteger(value) && value >= 0 && value <= 3 ? value : undefined
}

// Rule codes come from the server. Localized messages and file paths are never used as rule IDs.
export function ruleDefault(language, severity, code) {
  const rule = languageRules[language]?.[code]
  // A crate may promote an unused lint to a hard error with #[deny].
  return rule?.warningsOnly && severity !== 2 ? undefined : rule?.level
}

export function displayLevel(language, severity, code) {
  const rules = overridesFor(language)
  const base = Math.min(3, severity)
  return (code != null ? validLevel(rules?.['code:' + code]) ?? ruleDefault(language, severity, code) : undefined)
    ?? validLevel(rules?.[severityNames[base]]) ?? base
}

const cache = new WeakMap()
export function visiblePacket(packet, visibility) {
  const rules = overridesFor(packet.language)
  const previous = cache.get(packet)
  if (previous?.rules === rules && previous?.visibility === visibility) return previous.result
  const items = []
  for (const item of packet.items) {
    const severity = displayLevel(packet.language, item.severity, item.code)
    if (visibility[severity]) {
      items.push(severity === item.severity ? item : { ...item, severity })
    }
  }
  items.sort((left, right) => left.line - right.line || left.column - right.column || left.severity - right.severity)
  const result = items.length ? { ...packet, items } : undefined
  cache.set(packet, { rules, visibility, result })
  return result
}

export function problemDescription({ errors, warnings, hints }) {
  return errors + ' 个错误，' + warnings + ' 个警告' + (hints ? '，' + hints + ' 个提示' : '')
}
