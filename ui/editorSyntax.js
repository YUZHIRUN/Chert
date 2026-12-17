import { HighlightStyle } from '@codemirror/language'
import { tagHighlighter, tags } from '@lezer/highlight'
import { loadMode, syntaxVersion } from './languagePackages.js'
import { languages } from '../desktop/languages.ts'
export { isCpp } from '../desktop/languages.ts'
import { javascriptDialect } from './javascriptDialect.js'

function javascriptLanguage(tab) {
  return import('@codemirror/lang-javascript').then((module) =>
    module.javascript(javascriptDialect(tab.language, tab.path)),
  )
}
const loadCpp = () => import('@codemirror/lang-cpp').then(({ cpp }) => cpp())
const langs = {
  cpp: loadCpp,
  rust: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  html: () => import('@codemirror/lang-html').then(module => module.html()),
  css: () => import('@codemirror/lang-css').then(module => module.css()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  javascript: javascriptLanguage,
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
}
const syntaxRules = [
  {
    tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword],
    color: 'var(--syntax-key)',
    fontWeight: '600',
  },
  { tag: tags.modifier, color: 'var(--syntax-key)', fontWeight: '600', fontStyle: 'italic' },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
    color: 'var(--syntax-type)',
    fontWeight: 'var(--code-symbol-weight)',
  },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], color: 'var(--syntax-member)' },
  { tag: tags.processingInstruction, color: 'var(--syntax-directive)' },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.function(tags.definition(tags.variableName)),
      tags.macroName,
    ],
    color: 'var(--syntax-fn)',
    fontWeight: 'var(--code-symbol-weight)',
  },
  {
    tag: [tags.string, tags.character, tags.regexp, tags.attributeValue, tags.escape],
    color: 'var(--syntax-str)',
  },
  {
    tag: [tags.number, tags.bool, tags.atom, tags.null, tags.constant(tags.variableName)],
    color: 'var(--syntax-num)',
  },
  { tag: tags.meta, color: 'var(--syntax-comment)' },
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: tags.operator, color: 'var(--syntax-operator)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket], color: 'var(--syntax-punctuation)' },
  { tag: tags.heading, color: 'var(--syntax-type)', fontWeight: '650' },
  { tag: [tags.link, tags.url], color: 'var(--syntax-type)' },
  { tag: tags.monospace, color: 'var(--syntax-str)' },
]

export const ink = HighlightStyle.define(syntaxRules)
export const previewInk = tagHighlighter(syntaxRules.map(({ tag }, index) => ({ tag, class: String(index) })))

const previewStyles = new Map()
export function previewStyle(classes) {
  if (!previewStyles.has(classes))
    previewStyles.set(classes, Object.assign({}, ...classes.split(' ').map((index) => {
      const { tag, ...style } = syntaxRules[Number(index)]
      return style
    })))
  return previewStyles.get(classes)
}

export function loadSyntaxLanguage(tab) {
  const version = syntaxVersion(tab.language)
  if (version === 'off') return
  if (version !== 'base') return loadMode(tab.language, version)
  return langs[languages[tab.language]?.syntax]?.(tab)
}
