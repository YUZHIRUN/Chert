import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, hoverTooltip } from '@codemirror/view'
import { createApp } from 'vue'
import DiagnosticFixes from './DiagnosticFixes.vue'
import { severityNames, severityLabels } from './diagnosticLevels.js'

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

function diagnosticRange(doc, { line, column, endLine, endColumn }) {
  if (line >= doc.lines) return null
  const first = doc.line(line + 1)
  const last = doc.line(Math.min(endLine + 1, doc.lines))
  const start = Math.min(first.from + column, first.to)
  const end = Math.min(last.from + endColumn, last.to)
  const from = end > start ? start : Math.max(first.from, start - Number(start === first.to))
  const to = end > start ? end : Math.min(first.to, from + 1)
  return to > from ? { from, to } : null
}

export function diagnosticDecorations(doc, items) {
  const marks = []
  for (const item of items) {
    const range = diagnosticRange(doc, item)
    if (range) marks.push(Decoration.mark({
      class: 'cm-chert-diagnostic',
      attributes: { 'data-severity': severityNames[item.severity] },
    }).range(range.from, range.to))
  }
  return Decoration.set(marks, true)
}

export function diagnosticsAt(doc, packet, position) {
  if (packet?.doc !== doc) return []
  return packet.items.flatMap(item => {
    const range = diagnosticRange(doc, item)
    return range && range.from <= position && position < range.to ? [{ item, ...range }] : []
  })
}

export function diagnosticHover(currentPacket, requestFixes) {
  return hoverTooltip((view, position, side) => {
    const packet = currentPacket()
    const matches = diagnosticsAt(view.state.doc, packet, position + (side < 0 ? -1 : 0))
    if (!matches.length) return null
    const request = requestFixes()
    return {
      pos: Math.min(...matches.map(({ from }) => from)),
      end: Math.max(...matches.map(({ to }) => to)),
      above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = 'cm-diagnostic-tooltip'
        dom.setAttribute('aria-label', '编辑器诊断')
        const controls = []
        for (const { item } of matches) {
          const entry = document.createElement('div')
          entry.className = 'diagnostic-tooltip-entry'
          const message = document.createElement('p')
          message.textContent = item.message
          message.dataset.severity = severityNames[item.severity]
          message.title = [severityLabels[item.severity], packet.provider, item.code].filter(Boolean).join(' · ')
          entry.append(message)
          if (request) {
            const host = document.createElement('div')
            host.className = 'diagnostic-tooltip-actions'
            entry.append(host)
            const app = createApp(DiagnosticFixes, { request: () => request(packet.path, item) })
            controls.push({ app, host })
          }
          dom.append(entry)
        }
        return {
          dom,
          mount() { for (const { app, host } of controls) app.mount(host) },
          destroy() { for (const { app } of controls) app.unmount() },
        }
      },
    }
  }, { hoverTime: 280, hideOnChange: true })
}
