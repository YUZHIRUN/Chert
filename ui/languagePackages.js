import { shallowRef, reactive } from 'vue'
import { styleTags, tags } from '@lezer/highlight'
import { languageGroup, modeCatalog, supportCatalog } from '../desktop/languages.ts'

export const languageState = shallowRef({ disabled: [], packages: {} })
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
  if (!Object.hasOwn(supportCatalog, group)) return enabled(group)
  const support = languageState.value.support?.[group]
  return !!support?.enabled
}
export function syntaxVersion(language) {
  const group = languageGroup(language)
  if (group !== 'cpp' && !enabled(group)) return 'off'
  return languageState.value.packages[language] ?? 'base'
}

const retries = new Map()
export async function loadMode(language, version) {
  const path = 'chert-mode://' + language + '/' + version + '.js'
  const attempt = retries.get(path) ?? 0
  const url = attempt ? path + '?retry=' + attempt : path
  try {
    const [{ StreamLanguage, LanguageSupport }, mode] = await Promise.all([
      import('@codemirror/language'), import(/* @vite-ignore */ url),
    ])
    const grammar = mode[modeCatalog[language].parser]
    if (language === 'python') {
      const { pythonLanguage } = await import('@codemirror/lang-python')
      const parser = pythonLanguage.configure({ props: [styleTags({
        'Decorator/At Decorator/VariableName': tags.annotation,
        'ParamList/VariableName ArgList/VariableName': tags.special(tags.variableName),
        'TypeDef/... ClassDefinition/ArgList/VariableName': tags.typeName,
        'ImportStatement/VariableName': tags.namespace,
        'FormatConversion FormatSpec': tags.escape,
        'FormatReplacement/VariableName': tags.special(tags.variableName),
      })] })
      return new LanguageSupport(parser, parser.data.of({ autocomplete: grammar.languageData.autocomplete }))
    }
    return new LanguageSupport(StreamLanguage.define(grammar))
  } catch (error) {
    // Chromium caches failed module imports, even after a damaged archive is repaired.
    retries.set(path, attempt + 1)
    throw Error('语法包不可用，请在语言工具中重新安装。', { cause: error })
  }
}
