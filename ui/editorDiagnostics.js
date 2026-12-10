import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'

export const showDiagnosticMarks = StateEffect.define()
export const diagnosticMarks = StateField.define({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(showDiagnosticMarks)) return effect.value
    return marks.map(transaction.changes)
  },
  provide: (field) => EditorView.decorations.from(field),
})

export function diagnosticDecorations(doc, items) {
  const marks = []
  for (const { line, column, endLine, endColumn, severity, message } of items) {
    if (line >= doc.lines) continue
    const first = doc.line(line + 1)
    const last = doc.line(Math.min(endLine + 1, doc.lines))
    const start = Math.min(first.from + column, first.to)
    const end = Math.min(last.from + endColumn, last.to)
    const from = end > start ? start : Math.max(first.from, start - Number(start === first.to))
    const to = end > start ? end : Math.min(first.to, from + 1)
    if (to > from) marks.push(Decoration.mark({
      class: 'cm-chert-diagnostic',
      attributes: { 'data-severity': severity === 1 ? 'error' : 'warning', title: message },
    }).range(from, to))
  }
  return Decoration.set(marks, true)
}
