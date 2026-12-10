import { Prec, StateEffect, StateField } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, showTooltip } from '@codemirror/view'
import { acceptCompletion, autocompletion, insertCompletionText, pickedCompletion } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'

const completionKinds = {
  2: 'method', 3: 'function', 4: 'function', 5: 'property', 6: 'variable',
  7: 'class', 8: 'interface', 9: 'namespace', 10: 'property', 13: 'enum',
  14: 'keyword', 20: 'constant', 21: 'constant', 22: 'type', 25: 'type',
}
const nonCodeNodes = new Set(['BlockComment', 'LineComment', 'String', 'RawString', 'CharLiteral', 'Number'])

function positionAt(doc, offset) {
  const line = doc.lineAt(offset)
  return { line: line.number, column: offset - line.from + 1 }
}

function offsetAt(doc, position) {
  if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.character) ||
      position.line < 0 || position.line >= doc.lines || position.character < 0) return undefined
  const line = doc.line(position.line + 1)
  return position.character <= line.length ? line.from + position.character : undefined
}

function editIn(doc, edit) {
  const range = edit.range ?? edit.replace
  const from = offsetAt(doc, range?.start)
  const to = offsetAt(doc, range?.end)
  if (from === undefined || to === undefined || to < from || typeof edit.newText !== 'string') return null
  return { from, to, insert: edit.newText }
}

function completionOption(item, doc) {
  if (typeof item.label !== 'string') return null
  const display = item.label.trim()
  const label = item.filterText || display
  const primary = item.textEdit && editIn(doc, item.textEdit)
  const additional = item.additionalTextEdits?.map(edit => editIn(doc, edit)) ?? []
  if (!display || (item.textEdit && !primary) || additional.some(edit => !edit)) return null
  const documentation = typeof item.documentation === 'string' ? item.documentation : item.documentation?.value
  return {
    label,
    displayLabel: display === label ? undefined : display,
    detail: item.detail,
    sortText: item.sortText,
    type: completionKinds[item.kind] ?? 'text',
    info: documentation?.trim() || undefined,
    apply(view, completion, from, to) {
      const state = view.state
      if (state.doc !== doc) return
      const change = primary ?? { from, to, insert: item.insertText ?? label }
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

export function cppAssist({ enabled, complete, signature, report }) {
  async function source(context) {
    if (!enabled() || context.state.readOnly) return null
    const { state, pos } = context
    const word = context.matchBefore(/[\p{ID_Continue}]+/u)
    const from = word?.from ?? pos
    const line = state.doc.lineAt(from)
    const before = state.sliceDoc(Math.max(line.from, from - 2), from)
    const member = before.endsWith('.') || before.endsWith('->')
    if (!context.explicit && !member && (!word || word.text.length < 2 || !/^[_\p{ID_Start}]/u.test(word.text)))
      return null
    for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent)
      if (nonCodeNodes.has(node.name)) return null
    const trigger = !context.explicit && from === pos && member ? before.at(-1) : undefined
    let cancelled = false
    context.addEventListener('abort', () => { cancelled = true }, { onDocChange: true })
    try {
      const packet = await complete(positionAt(state.doc, pos), trigger)
      if (cancelled || !packet) return null
      const entries = Array.isArray(packet) ? packet : packet.items
      const options = entries.map(item => completionOption(item, state.doc)).filter(Boolean)
      return options.length ? { from, options } : null
    } catch (error) {
      if (!cancelled) {
        if (context.explicit) report('无法获取 C/C++ 补全。' + error.message)
        else console.warn('无法获取 C/C++ 补全。', error)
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
      const shouldQuery = hasFocus && !composing && enabled() && state.selection.main.empty &&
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
            console.warn('无法获取 C/C++ 参数提示。', error)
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
      maxRenderedOptions: 10,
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
