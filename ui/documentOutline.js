import { grammarAvailable, grammarModule } from './grammarModules.js'
import {
  DocInput,
  syntaxTree,
  syntaxTreeAvailable,
  language as languageFacet,
} from '@codemirror/language'
import { Text } from '@codemirror/state'
import { javascriptDialect } from './javascriptDialect.js'

const parsers = {
  c: () => import('@codemirror/lang-cpp').then(({ cppLanguage }) => cppLanguage.parser),
  cpp: () => parsers.c(),
  javascript: (path) => javascriptParser('javascript', path),
  typescript: (path) => javascriptParser('typescript', path),
  rust: () => grammarModule('rust').then(({ rustLanguage }) => rustLanguage.parser),
  markdown: () =>
    import('@codemirror/lang-markdown').then(({ markdownLanguage }) => markdownLanguage.parser),
  yaml: () => grammarModule('yaml').then(({ yamlLanguage }) => yamlLanguage.parser),
  toml: () => grammarModule('toml').then(({ parser }) => parser),
  xml: () => grammarModule('xml').then(({ xmlLanguage }) => xmlLanguage.parser),
  json: () => import('@codemirror/lang-json').then(({ jsonLanguage }) => jsonLanguage.parser),
}

async function javascriptParser(language, path) {
  const { javascript } = await grammarModule('web')
  return javascript(javascriptDialect(language, path)).language.parser
}

export function supportsOutline(language) {
  return Object.hasOwn(parsers, language) && grammarAvailable(language)
}

const declarations = {
  javascript: {
    FunctionDeclaration: ['函数', 'VariableDefinition'],
    ClassDeclaration: ['类', 'VariableDefinition'],
    MethodDeclaration: ['方法', 'PropertyDefinition', 'PrivatePropertyDefinition'],
    PropertyDeclaration: ['属性', 'PropertyDefinition', 'PrivatePropertyDefinition'],
    InterfaceDeclaration: ['接口', 'TypeDefinition'],
    TypeAliasDeclaration: ['类型', 'TypeDefinition'],
    EnumDeclaration: ['枚举', 'TypeDefinition'],
    NamespaceDeclaration: ['命名空间', 'VariableDefinition'],
    MethodType: ['方法', 'PropertyDefinition'],
  },
  cpp: {
    NamespaceDefinition: [
      '命名空间',
      'Identifier',
      'NamespaceIdentifier',
      'NestedNamespaceSpecifier',
    ],
    AliasDeclaration: ['类型', 'TypeIdentifier'],
    TypeDefinition: ['类型', 'TypeIdentifier'],
  },
  rust: {
    ModItem: ['模块', 'BoundIdentifier'],
    FunctionItem: ['函数', 'BoundIdentifier'],
    StructItem: ['结构体', 'TypeIdentifier'],
    EnumItem: ['枚举', 'TypeIdentifier'],
    EnumVariant: ['枚举项', 'Identifier'],
    TraitItem: ['特征', 'TypeIdentifier'],
    ConstItem: ['常量', 'BoundIdentifier'],
    StaticItem: ['静态项', 'BoundIdentifier'],
    TypeItem: ['类型', 'TypeIdentifier'],
    MacroDefinition: ['宏', 'Identifier'],
    UnionItem: ['联合体', 'TypeIdentifier'],
  },
}
const cppTypes = {
  ClassSpecifier: '类',
  StructSpecifier: '结构体',
  EnumSpecifier: '枚举',
  UnionSpecifier: '联合体',
}

function xmlSymbol(node, doc, autosar) {
  if (node.name !== 'Element') return null
  const open = node.firstChild
  const tag = open?.getChild('TagName')
  if (!tag) return null
  const value = child => doc.sliceString(child.from, Math.min(child.to, child.from + 240))
  const element = value(tag)
  if (autosar) {
    // ARXML repeats the same container tags thousands of times. SHORT-NAME identifies the object.
    let symbol
    for (let child = open.nextSibling; child; child = child.nextSibling) {
      if (child.name !== 'Element') continue
      const key = child.firstChild?.getChild('TagName')
      if (!key) continue
      const label = value(key).split(':').pop()
      if (label === 'SHORT-NAME') {
        const text = child.getChild('Text')
        if (text) symbol = { kind: element.split(':').pop(), name: value(text).trim(), from: text.from, end: node.to }
      } else if (symbol && label === 'DEFINITION-REF') {
        const reference = child.getChild('Text')
        if (reference) symbol.detail = value(reference).trim().split('/').pop()
        break
      }
    }
    if (symbol) return symbol
    if (node.parent?.name !== 'Document') return null
  }
  const id = open.getChildren('Attribute').find(attr => {
    const key = attr.getChild('AttributeName')
    return key && /^(?:name|id|xml:id)$/.test(value(key))
  })?.getChild('AttributeValue')
  return { kind: id ? element : '元素', name: id ? value(id).slice(1, -1) || element : element, from: tag.from, end: node.to }
}

function symbolFor(node, family, doc) {
  function named(kind, name = node) {
    if (!name) return null
    return {
      kind,
      name: doc.sliceString(name.from, Math.min(name.to, name.from + 240)),
      from: name.from,
      end: node.to,
    }
  }
  if (family === 'toml') {
    if (node.name === 'Table' || node.name === 'ArrayTable') {
      return named(node.name === 'Table' ? '表' : '表数组', node.firstChild?.firstChild ?? null)
    }
    if (node.name === 'Pair') return named('键', node.firstChild)
  }
  if (family === 'yaml' && node.name === 'Pair') {
    const value = node.lastChild?.name
    const kind = value === 'BlockMapping' ? '分组' : value === 'BlockSequence' ? '列表' : '键'
    return named(kind, node.getChild('Key'))
  }
  const declaration = declarations[family]?.[node.name]
  if (declaration) {
    for (const key of declaration.slice(1)) {
      const name = node.getChild(key)
      if (name) return named(declaration[0], name)
    }
    return null
  }
  if (family === 'javascript') {
    if (node.name === 'VariableDefinition' && node.parent?.name === 'VariableDeclaration') {
      const value = node.nextSibling?.name === 'Equals' ? node.nextSibling.nextSibling : null
      if (value && ['ArrowFunction', 'FunctionExpression'].includes(value.name))
        return { ...named('函数'), end: value.to }
      if (['Script', 'ExportDeclaration'].includes(node.parent.parent?.name))
        return { ...named('变量'), end: value?.to ?? node.to }
    }
    if (node.name === 'Property' && node.getChild('ParamList'))
      return named('方法', node.getChild('PropertyDefinition'))
  } else if (family === 'cpp') {
    if (node.name === 'FunctionDeclarator') {
      const name = node.firstChild
      if (
        name &&
        [
          'Identifier',
          'FieldIdentifier',
          'ScopedIdentifier',
          'DestructorName',
          'OperatorName',
        ].includes(name.name)
      ) {
        let owner = node.parent
        while (owner?.name.endsWith('Declarator')) owner = owner.parent
        return {
          ...named('函数', name),
          end: owner?.name === 'FunctionDefinition' ? owner.to : node.to,
        }
      }
    }
    if (
      cppTypes[node.name] &&
      (node.getChild('FieldDeclarationList') || node.getChild('EnumeratorList'))
    )
      return named(cppTypes[node.name], node.getChild('TypeIdentifier'))
    if (node.name === 'PreprocDirective' && node.firstChild?.name === '#define')
      return named('宏', node.getChild('Identifier'))
  } else if (family === 'rust' && node.name === 'ImplItem') {
    const body = node.getChild('DeclarationList')
    if (body)
      return {
        kind: '实现',
        name: doc.sliceString(node.from, Math.min(body.from, node.from + 240)).trim(),
        from: node.from,
        end: node.to,
      }
  } else if (family === 'json' && node.name === 'Property') {
    const key = node.getChild('PropertyName')
    if (key) {
      const quoted = doc.sliceString(key.from, Math.min(key.from + 241, key.to))
      let label = quoted.slice(1).replace(/"$/, '')
      if (key.to - key.from <= 241) {
        try {
          label = JSON.parse(quoted)
        } catch {
          /* An unfinished key can still be navigated. */
        }
      }
      return { kind: '键', name: label || '""', from: key.from + 1, end: node.to }
    }
  } else if (family === 'markdown' && /^(ATX|Setext)Heading[1-6]$/.test(node.name)) {
    const atx = node.name.startsWith('ATX')
    const start = atx ? node.firstChild.to : node.from
    const last = node.lastChild
    const end = last?.name === 'HeaderMark' && last.from >= start ? last.from : node.to
    const raw = doc.sliceString(start, Math.min(end, start + 384))
    const name = raw.trim().replace(/\s+/g, ' ')
    if (name)
      return {
        kind: '标题',
        name,
        from: start + raw.length - raw.trimStart().length,
        end: node.to,
        headingLevel: Number(node.name.at(-1)),
      }
  }
  return null
}

const yieldThread = () => new Promise((resolve) => setTimeout(resolve, 0))

export async function documentOutline(state, text, language, current = () => true, path = '') {
  if (!supportsOutline(language)) return []
  const doc = state?.doc ?? Text.of(text.split('\n'))
  let tree
  const installed = state?.facet(languageFacet)
  // JS and JSX share a language name, as do TS and TSX. A rename can precede editor reconfiguration.
  const script = language === 'javascript' || language === 'typescript'
  const parser =
    !script && installed?.name === (language === 'c' ? 'cpp' : language)
      ? installed.parser
      : await parsers[language](path)
  if (!current()) return []
  if (installed?.parser === parser && syntaxTreeAvailable(state, doc.length)) {
    tree = syntaxTree(state)
  } else {
    const parsing = parser.startParse(new DocInput(doc))
    while (!tree) {
      const until = performance.now() + 10
      do {
        tree = parsing.advance()
      } while (!tree && performance.now() < until)
      if (!tree) {
        await yieldThread()
        if (!current()) return []
      }
    }
  }
  const family = language === 'typescript' ? 'javascript' : language === 'c' ? 'cpp' : language
  const autosar = language === 'xml' && /\.arxml$/i.test(path)
  const rows = []
  const parents = []
  const cursor = tree.cursor()
  let visited = 0
  let until = performance.now() + 10
  do {
    const symbol = family === 'xml' ? xmlSymbol(cursor.node, doc, autosar) : symbolFor(cursor.node, family, doc)
    if (symbol) {
      while (
        parents.length &&
        (symbol.headingLevel
          ? parents.at(-1).headingLevel >= symbol.headingLevel
          : parents.at(-1).end <= symbol.from)
      )
        parents.pop()
      const line = doc.lineAt(symbol.from)
      rows.push({
        ...symbol,
        scope: parents.at(-1)?.name || '',
        depth: parents.length,
        line: line.number - 1,
        column: symbol.from - line.from,
      })
      parents.push(symbol)
    }
    if (++visited % 256 === 0 && performance.now() >= until) {
      await yieldThread()
      if (!current()) return []
      until = performance.now() + 10
    }
  } while (cursor.next())
  return rows
}
