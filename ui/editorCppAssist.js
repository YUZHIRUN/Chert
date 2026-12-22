import { grammarModule } from './grammarModules.js'
import { serviceEnabled } from './languagePackages.js'
import { Prec, StateEffect, StateField } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, showTooltip } from '@codemirror/view'
import { acceptCompletion, autocompletion, insertCompletionText, pickedCompletion, snippet } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { offsetAt } from './editorTextEdits.js'

const completionKinds = {
  2: 'method', 3: 'function', 4: 'function', 5: 'property', 6: 'variable',
  7: 'class', 8: 'interface', 9: 'namespace', 10: 'property', 13: 'enum',
  17: 'file', 19: 'folder', 14: 'keyword', 20: 'constant', 21: 'constant', 22: 'type', 25: 'type',
}
const nonCodeNodes = new Set(['BlockComment', 'LineComment', 'String', 'RawString', 'CharLiteral', 'Number'])

function positionAt(doc, offset) {
  const line = doc.lineAt(offset)
  return { line: line.number, column: offset - line.from + 1 }
}

function editIn(doc, edit) {
  const range = edit.range ?? edit.replace
  const from = offsetAt(doc, range?.start)
  const to = offsetAt(doc, range?.end)
  if (from === undefined || to === undefined || to < from || typeof edit.newText !== 'string') return null
  return { from, to, insert: edit.newText }
}

function completionOption(item, doc, headerDelimiter, markup) {
  if (typeof item.label !== 'string') return null
  const rawLabel = item.label.trim()
  const display = headerDelimiter && rawLabel.endsWith(headerDelimiter) ? rawLabel.slice(0, -1) : rawLabel
  const label = item.filterText || (markup === 'toml' ? display.replace(/^"|"$/g, '') : display)
  const primary = item.textEdit && editIn(doc, item.textEdit)
  const additional = item.additionalTextEdits?.map(edit => editIn(doc, edit)) ?? []
  if (!display || (item.textEdit && !primary) || additional.some(edit => !edit)) return null
  const documentation = typeof item.documentation === 'string' ? item.documentation : item.documentation?.value
  const directory = headerDelimiter && (item.textEdit?.newText ?? item.insertText ?? label).endsWith('/')
  return {
    label,
    displayLabel: display === label ? undefined : display,
    detail: item.detail || (headerDelimiter ? (directory ? '目录' : '头文件') : undefined),
    sortText: item.sortText,
    suggest: markup && item.suggest,
    type: directory ? 'folder' : (markup && item.symbol) || completionKinds[item.kind] || 'text',
    info: documentation?.trim() || undefined,
    apply(view, completion, from, to) {
      const state = view.state
      if (state.doc !== doc) return
      const change = primary ? { ...primary } : { from, to, insert: item.insertText ?? (markup === 'toml' ? display : label) }
      if (headerDelimiter && change.insert.endsWith(headerDelimiter) &&
          state.sliceDoc(change.to, change.to + 1) === headerDelimiter) change.to++
      if (markup && item.insertTextFormat === 2 && !additional.length) {
        const template = change.insert.replace(/\\([$\\])|\$(\d+)/g,
          (_, literal, number) => literal ?? '${' + number + '}')
        return snippet(template)(view, completion, change.from, change.to)
      }
      const annotations = pickedCompletion.of(completion)
      if (!additional.length) {
        view.dispatch({ ...insertCompletionText(state, change.insert, change.from, change.to), annotations })
        return
      }
      // Keep an inserted include and the completed name in the same undo step.
      const changes = state.changes([...additional, change])
      const cursor = state.changes(additional).mapPos(change.from, 1) + state.toText(change.insert).length
      view.dispatch({ changes, selection: { anchor: cursor }, annotations, userEvent: 'input.complete' })
    },
  }
}

function callArguments(state, position) {
  for (let node = syntaxTree(state).resolveInner(position, -1); node; node = node.parent) {
    if (node.name !== 'ArgumentList' || node.from >= position) continue
    if (node.to > position || state.sliceDoc(node.to - 1, node.to) !== ')') return node
  }
  return null
}

function parameterRange(signature, active) {
  if (!Number.isInteger(active) || active < 0) return null
  const { label, parameters = [] } = signature
  let after = label.indexOf('(') + 1
  for (const [index, parameter] of parameters.entries()) {
    const span = parameter.label
    const from = Array.isArray(span) ? span[0] : label.indexOf(span, after)
    const to = Array.isArray(span) ? span[1] : from + span.length
    if (from < 0 || to > label.length || to <= from) return null
    if (index === active) return [from, to]
    after = to
  }
  return null
}

function signatureTooltip(result, pos) {
  const signature = result?.signatures?.[result.activeSignature ?? 0] ?? result?.signatures?.[0]
  if (!signature?.label) return null
  const range = parameterRange(signature, signature.activeParameter ?? result.activeParameter)
  return {
    pos,
    above: true,
    create() {
      const dom = document.createElement('div')
      dom.className = 'cm-chert-signature'
      dom.setAttribute('role', 'status')
      dom.setAttribute('aria-label', '函数参数提示')
      if (!range) dom.textContent = signature.label
      else {
        const parameter = document.createElement('mark')
        parameter.className = 'cm-chert-active-parameter'
        parameter.textContent = signature.label.slice(...range)
        dom.append(signature.label.slice(0, range[0]), parameter, signature.label.slice(range[1]))
      }
      return { dom }
    },
  }
}

const setSignature = StateEffect.define()
const signatureState = StateField.define({
  create: () => null,
  update(tooltip, transaction) {
    for (const effect of transaction.effects) if (effect.is(setSignature)) return effect.value
    return tooltip && transaction.docChanged
      ? { ...tooltip, pos: transaction.changes.mapPos(tooltip.pos, -1) }
      : tooltip
  },
  provide: field => showTooltip.from(field),
})

function tailwindToken(state, pos) {
  let literal
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (node.name.endsWith('Comment')) return
    if (['String', 'AttributeValue', 'JSXAttributeValue', 'TemplateString'].includes(node.name)) {
      const quote = state.sliceDoc(node.from, node.from + 1)
      if (!['"', "'", '`'].includes(quote) || pos <= node.from ||
          (pos === node.to && pos > node.from + 1 && state.sliceDoc(pos - 1, pos) === quote)) return
      literal = node.from + 1
    }
    const apply = node.name === 'AtRule'
    if (!apply && node.name !== 'Attribute' && node.name !== 'JSXAttribute') continue
    const start = state.sliceDoc(node.from, Math.min(node.from + 48, pos))
    if (apply ? !/^@apply\s/.test(start) : literal == null || !/^(?:(?::|v-bind:)?class|className)\s*=/.test(start)) return
    const token = state.sliceDoc(Math.max(literal ?? node.from, pos - 161), pos).match(/[^\s"'`{};]*$/)?.[0]
    if (token == null || token.length > 160 || !/^[\w!@*.:-]*$/.test(token)) return
    const from = pos - token.length + token.lastIndexOf(':') + 1
    const suffix = state.sliceDoc(pos, pos + 160).match(/^[\w.-]*/)[0]
    return { token, from, to: pos + suffix.length }
  }
}

export function cppAssist({ enabled, complete, signature, report, cpp, rust, markup, xmlElements, tailwindPath }) {
  let vocabulary
  let xmlSource
  async function source(context) {
    const { state, pos } = context
    if (state.readOnly) return null
    const web = markup()
    const path = tailwindPath?.()
    const classes = path && tailwindToken(state, pos)
    if (classes && (classes.token || context.explicit)) {
      try {
        const css = web === 'css' && state.doc.length <= 262144 ? state.doc.toString() : undefined
        const items = await window.chert.tailwindCompletion(path, classes.token, css)
        if (context.aborted) return null
        if (items?.length) {
          const options = items.map(({ label, detail }) => ({
            label, detail, suggest: label.endsWith(':'),
            type: label.endsWith(':') ? 'keyword' : 'class',
            swatch: detail && CSS.supports('color', detail) ? detail : undefined,
          }))
          return { from: classes.from, to: classes.to, options, filter: false }
        }
      } catch (error) {
        if (context.aborted) return null
        if (context.explicit) report('无法获取 Tailwind CSS 补全。' + error.message)
        else console.warn('无法获取 Tailwind CSS 补全。', error)
      }
    }
    if (!enabled()) return null
    if (web === 'xml') {
      const elements = xmlElements()
      if (!elements) return null
      if (vocabulary !== elements) {
        const { completeFromSchema } = await grammarModule('xml')
        if (context.aborted) return null
        vocabulary = elements
        xmlSource = completeFromSchema(elements, [])
      }
      return xmlSource(context)
    }
    if (web === 'vue' && !serviceEnabled('vueTypes')) {
      for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
        if (node.name === 'Script') {
          const { localCompletionSource } = await grammarModule('vue', '@codemirror/lang-javascript')
          return localCompletionSource(context)
        }
      }
    }
    const word = context.matchBefore(web === 'json' ? /[-$\w]+/ :
      ['java', 'csharp', 'swift', 'ruby', 'php', 'sql'].includes(web) ? /[\p{ID_Continue}]+/u :
      web ? /[-\w]+/ : /[\p{ID_Continue}]+/u)
    const line = state.doc.lineAt(pos)
    const prefix = state.sliceDoc(line.from, pos)
    const header = cpp() && /^\s*#\s*(?:include|include_next)\s*(?:"([^"]*)|<([^>]*))$/.exec(prefix)
    const headerPath = header?.[1] ?? header?.[2]
    const from = header ? pos - headerPath.split('/').at(-1).length : word?.from ?? pos
    const before = state.sliceDoc(Math.max(line.from, from - 2), from)
    const member = before.endsWith('.') || (cpp() && before.endsWith('->')) || ((cpp() || rust()) && before.endsWith('::'))
    const tomlTrigger = web === 'toml' && /[=,{\["']\s*$/.test(prefix)
    if (web && !context.explicit && !word && !tomlTrigger && !(web === 'json' && /["{,]\s*$/.test(prefix)) && !(web === 'vue' && (prefix.endsWith('@') || member)) && !/(?:<\/?|[:=]["']?|:\s+|<[\w-]+\s+)$/.test(prefix)) return null
    if (!web && !header && !context.explicit && !member && (!word || word.text.length < 2 || !/^[_\p{ID_Start}]/u.test(word.text)))
      return null
    const syntaxPosition = header ? line.from + prefix.indexOf('#') + 1 : pos
    for (let node = syntaxTree(state).resolveInner(syntaxPosition, -1); node; node = node.parent)
      if (web ? node.name.endsWith('Comment') || (!context.explicit && node.name === 'Text') : nonCodeNodes.has(node.name)) return null
    const trigger = !context.explicit && from === pos && (member || header) ? prefix.at(-1) : undefined
    let cancelled = false
    context.addEventListener('abort', () => { cancelled = true }, { onDocChange: true })
    try {
      const packet = await complete(positionAt(state.doc, pos), trigger, !!header)
      if (cancelled || !packet) return null
      const entries = Array.isArray(packet) ? packet : packet.items
      const candidates = header ? entries.filter(item => item.kind === 17 || item.kind === 19) : entries
      const options = candidates.map(item => completionOption(item, state.doc, header ? (header[1] == null ? '>' : '"') : null, web)).filter(Boolean)
      return options.length ? { from, options } : null
    } catch (error) {
      if (!cancelled) {
        if (context.explicit) report('无法获取补全。' + error.message)
        else console.warn('无法获取补全。', error)
      }
      return null
    }
  }

  const signatures = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view
      this.generation = 0
      this.timer = 0
    }

    cancel() {
      this.generation++
      clearTimeout(this.timer)
    }

    update(update) {
      if (!update.docChanged && !update.selectionSet && !update.focusChanged) return
      this.cancel()
      const { state, hasFocus, composing } = update.view
      const head = state.selection.main.head
      const call = callArguments(state, head)
      const previous = state.sliceDoc(Math.max(0, head - 1), head)
      const hasSignature = !!state.field(signatureState)
      const shouldQuery = !markup() && hasFocus && !composing && enabled() && state.selection.main.empty &&
        (call || previous === '(' || (update.docChanged && previous === ',') || hasSignature)
      if (shouldQuery) {
        const generation = this.generation
        this.timer = setTimeout(async () => {
          try {
            const result = await signature(positionAt(state.doc, head))
            if (generation !== this.generation) return
            const anchor = call?.parent?.name === 'CallExpression'
              ? call.parent.from
              : call?.from ?? Math.max(0, head - 1)
            const tooltip = signatureTooltip(result, anchor)
            this.view.dispatch({ effects: setSignature.of(tooltip) })
          } catch (error) {
            if (generation !== this.generation) return
            console.warn('无法获取参数提示。', error)
            this.view.dispatch({ effects: setSignature.of(null) })
          }
        }, 135)
      } else if (hasSignature) {
        const generation = this.generation
        this.timer = setTimeout(() => {
          if (generation === this.generation) this.view.dispatch({ effects: setSignature.of(null) })
        }, 0)
      }
    }

    destroy() {
      this.cancel()
    }
  })

  return [
    autocompletion({
      override: [source],
      activateOnTypingDelay: 110,
      activateOnCompletion: option => option.type === 'folder' || !!option.suggest,
      maxRenderedOptions: 10,
      addToOptions: [{ position: 25, render(option) {
        if (!option.swatch) return null
        const preview = document.createElement('span')
        preview.className = 'chert-class-swatch'
        preview.style.backgroundColor = option.swatch
        return preview
      } }],
      tooltipClass: () => 'cm-chert-completion',
    }),
    signatureState,
    signatures,
    Prec.high(keymap.of([
      { key: 'Tab', run: acceptCompletion },
      {
        key: 'Escape',
        run(view) {
          view.plugin(signatures)?.cancel()
          if (!view.state.field(signatureState)) return false
          view.dispatch({ effects: setSignature.of(null) })
          return true
        },
      },
    ])),
  ]
}
