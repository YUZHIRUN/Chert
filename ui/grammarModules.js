import { LRLanguage, LanguageSupport, bracketMatchingHandle, continuedIndent, defineLanguageFacet, delimitedIndent, flatIndent, foldInside, foldNodeProp, indentNodeProp, sublanguageProp, syntaxTree } from '@codemirror/language'
import { IterMode, NodeWeakMap, parseMixed } from '@lezer/common'
import { EditorView } from '@codemirror/view'
import { EditorSelection } from '@codemirror/state'
import { completeFromList, ifNotIn, snippetCompletion } from '@codemirror/autocomplete'
import { styleTags, tags } from '@lezer/highlight'
import { ContextTracker, ExternalTokenizer, LRParser, LocalTokenGroup } from '@lezer/lr'
import { bundleFor, languageGroup } from '../desktop/languages.ts'

const runtime = {
  '@codemirror/language': { LRLanguage, LanguageSupport, bracketMatchingHandle, continuedIndent, defineLanguageFacet, delimitedIndent, flatIndent, foldInside, foldNodeProp, indentNodeProp, sublanguageProp, syntaxTree },
  '@lezer/common': { IterMode, NodeWeakMap, parseMixed },
  '@codemirror/view': { EditorView },
  '@codemirror/state': { EditorSelection },
  '@codemirror/autocomplete': { completeFromList, ifNotIn, snippetCompletion },
  '@lezer/highlight': { styleTags, tags },
  '@lezer/lr': { ContextTracker, ExternalTokenizer, LRParser, LocalTokenGroup },
}
const modules = new Map()
const attempts = new Map()

let selected = new Set()
export function grammarAvailable(language) {
  const id = languageGroup(language)
  return typeof window === 'undefined' || !bundleFor(id) || selected.has(id)
}

export function retainModules(ids) {
  selected = new Set(ids)
  const keep = new Set(ids.flatMap(id => bundleFor(id)?.modules ?? []))
  for (const name of modules.keys()) {
    if (!keep.has(name)) modules.delete(name)
  }
}

async function load(name, dependencies) {
  const url = 'chert-mode://grammar/' + name + '?attempt=' + (attempts.get(name) ?? 0)
  try {
    const { default: factory } = await import(/* @vite-ignore */ url)
    const exports = {}
    factory(key => {
      const value = runtime[key] ?? dependencies.get(key)
      if (!value) throw Error('未登记的语法依赖 ' + key)
      return value
    }, exports)
    return exports
  } catch (cause) {
    attempts.set(name, (attempts.get(name) ?? 0) + 1)
    throw Error('无法加载 ' + name + '，请在语言工具中修复语言包。', { cause })
  }
}

export async function grammarModule(id, requested) {
  if (!grammarAvailable(id)) throw Error('请先安装语言包。')
  const names = bundleFor(id).modules
  const target = requested ?? names.at(-1)
  if (typeof window === 'undefined') return import(/* @vite-ignore */ target)
  const dependencies = new Map()
  for (const name of names) {
    if (!modules.has(name)) modules.set(name, load(name, dependencies))
    const task = modules.get(name)
    try {
      const result = await task
      if (name === target) return result
      dependencies.set(name, result)
    } catch (error) {
      if (modules.get(name) === task) modules.delete(name)
      throw error
    }
  }
  throw Error('语言包缺少 ' + target)
}
