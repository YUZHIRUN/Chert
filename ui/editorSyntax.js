import { grammarModule } from './grammarModules.js'
import { HighlightStyle, LanguageSupport, LRLanguage, foldInside, foldNodeProp } from '@codemirror/language'
import { styleTags, tagHighlighter, tags } from '@lezer/highlight'
import { loadMode, syntaxVersion } from './languagePackages.js'
import { languages } from '../desktop/languages.ts'
export { isCpp } from '../desktop/languages.ts'
import { javascriptDialect } from './javascriptDialect.js'

function withRoles(support, roles) {
  const language = support.language.configure({ props: [styleTags(roles)] })
  return new LanguageSupport(language, support.support)
}

async function javascriptLanguage(tab) {
  const { javascript } = await grammarModule('web')
  return withRoles(javascript(javascriptDialect(tab.language, tab.path)), {
    'ParamList/VariableDefinition ArrowFunction/VariableDefinition': tags.special(tags.variableName),
    'MethodDeclaration/PropertyDefinition': tags.function(tags.propertyName),
  })
}
function foldTomlTable(node, state) {
  const header = node.firstChild
  if (!header) return null
  const from = state.doc.lineAt(header.to).to
  const to = node.lastChild?.to
  return to > from ? { from, to } : null
}

async function tomlLanguage() {
  const { parser } = await grammarModule('toml')
  return new LanguageSupport(LRLanguage.define({
    name: 'toml',
    parser: parser.configure({ props: [
      styleTags({ 'TableHeader! ArrayTableHeader!': tags.namespace }),
      foldNodeProp.add({ Table: foldTomlTable, ArrayTable: foldTomlTable, InlineTable: foldInside, Array: foldInside }),
    ] }),
    languageData: { commentTokens: { line: '#' }, closeBrackets: { brackets: ['[', '{', "'", '"'] } },
  }))
}

const loadCpp = () => import('@codemirror/lang-cpp').then(({ cpp }) => cpp())
const langs = {
  cpp: loadCpp,
  python: () => grammarModule('python').then(({ python }) => withRoles(python(), {
    'Decorator/At Decorator/VariableName': tags.annotation,
    'ParamList/VariableName ArgList/VariableName': tags.special(tags.variableName),
    'TypeDef/... ClassDefinition/ArgList/VariableName': tags.typeName,
    'ImportStatement/VariableName': tags.namespace,
    'FormatConversion FormatSpec': tags.escape,
    'FormatReplacement/VariableName': tags.special(tags.variableName),
  })),
  rust: () => grammarModule('rust').then(({ rust }) => withRoles(rust(), {
    'Parameter/BoundIdentifier': tags.special(tags.variableName),
  })),
  vue: () => grammarModule('vue').then(module => module.vue()),
  html: () => grammarModule('html').then(module => module.html()),
  css: () => grammarModule('css').then(module => module.css()),
  xml: () => grammarModule('xml').then(module => module.xml()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  toml: tomlLanguage,
  yaml: () => grammarModule('yaml').then(({ yaml }) => withRoles(yaml(), {
    BoolLiteral: tags.keyword, Literal: tags.string, 'Key!': tags.propertyName,
  })),
  javascript: javascriptLanguage,
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown({ completeHTMLTags: false })),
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
  { tag: [tags.processingInstruction, tags.meta, tags.annotation, tags.moduleKeyword], color: 'var(--syntax-directive)' },
  { tag: [tags.special(tags.variableName), tags.self], color: 'var(--syntax-parameter)' },
  { tag: tags.definition(tags.variableName), color: 'var(--syntax-definition)' },
  { tag: tags.standard(tags.variableName), color: 'var(--syntax-fn)' },
  { tag: [tags.escape, tags.unit, tags.color], color: 'var(--syntax-macro)' },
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
    tag: [tags.string, tags.character, tags.regexp, tags.attributeValue],
    color: 'var(--syntax-str)',
  },
  {
    tag: [tags.number, tags.bool, tags.atom, tags.null, tags.constant(tags.variableName)],
    color: 'var(--syntax-num)',
  },
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: tags.operator, color: 'var(--syntax-operator)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket], color: 'var(--syntax-punctuation)' },
  { tag: tags.squareBracket, color: 'var(--syntax-bracket-2)' },
  { tag: tags.brace, color: 'var(--syntax-bracket-3)' },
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
