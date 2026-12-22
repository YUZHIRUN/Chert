import { shallowRef, reactive, watch } from 'vue'
import { StreamLanguage, LanguageSupport } from '@codemirror/language'
import { retainModules } from './grammarModules.js'
import { isLocalLanguage, bundleFor, coreLanguages, languageGroup, modeCatalog, supportCatalog } from '../desktop/languages.ts'

export const languageState = shallowRef({ disabled: [], packages: {} })
watch(languageState, state => retainModules(state.grammars ?? []), { flush: 'sync' })

export function hasGrammar(id) {
  const state = languageState.value
  return !!state.grammars?.includes(id) || !!state.packages[id]
}
export function languageInstalled(id) {
  const bundle = bundleFor(id)
  if (!bundle) return coreLanguages.includes(id) || hasGrammar(id)
  const state = languageState.value
  return !!state.grammars?.includes(id) && bundle.tools.every(key => state.support?.[key])
}

export const rustHints = reactive({
  types: localStorage.getItem('chert.rustHints.types') !== 'false',
  parameters: localStorage.getItem('chert.rustHints.parameters') !== 'false',
})
export const rustChecks = reactive(new Set())
const schemaChoices = reactive(new Map())
export function useTomlSchema(root) {
  return !!root && (schemaChoices.get(root) ?? localStorage.getItem('chert.tomlSchema.' + root) === 'true')
}
export function toggleTomlSchema(root) {
  const enabled = !useTomlSchema(root)
  localStorage.setItem('chert.tomlSchema.' + root, String(enabled))
  schemaChoices.set(root, enabled)
}
export function enabled(group) {
  return !languageState.value.disabled.includes(group)
}
export function serviceEnabled(group) {
  if (isLocalLanguage(group)) return enabled(group) && languageInstalled(group)
  if (!Object.hasOwn(supportCatalog, group)) return enabled(group)
  const support = languageState.value.support?.[group]
  return !!support?.enabled
}
export function syntaxVersion(language) {
  const group = languageGroup(language)
  if (group !== 'cpp' && !enabled(group)) return 'off'
  if (bundleFor(group) && !languageState.value.grammars?.includes(group))
    return languageState.value.packages[group] ?? 'off'
  return languageState.value.packages[group] ?? 'base'
}

const retries = new Map()
export async function loadMode(language, version) {
  const path = 'chert-mode://' + language + '/' + version + '.js'
  const attempt = retries.get(path) ?? 0
  const url = attempt ? path + '?retry=' + attempt : path
  try {
    const mode = await import(/* @vite-ignore */ url)
    const grammar = mode[modeCatalog[language].parser]
    return new LanguageSupport(StreamLanguage.define(grammar))
  } catch (error) {
    // Chromium caches failed module imports, even after a damaged archive is repaired.
    retries.set(path, attempt + 1)
    throw Error('语法包不可用，请在语言工具中重新安装。', { cause: error })
  }
}
