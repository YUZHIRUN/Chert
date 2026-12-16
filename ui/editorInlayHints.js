import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view'
import { StateEffect } from '@codemirror/state'

class Hint extends WidgetType {
  constructor(text, kind) {
    super()
    this.text = text
    this.kind = kind
  }
  eq(other) { return this.text === other.text && this.kind === other.kind }
  toDOM() {
    const node = document.createElement('span')
    node.className = 'cm-cpp-hint'
    node.dataset.kind = this.kind
    // Clipping an inline block moves its baseline to the bottom edge in Chromium.
    const characters = Array.from(this.text)
    node.dataset.label = characters.length > 34 ? characters.slice(0, 33).join('') + '…' : this.text
    node.title = this.text
    node.setAttribute('aria-hidden', 'true')
    return node
  }
}

function widgets(doc, hints, types, parameters) {
  const decorations = []
  for (const { position, label, kind } of hints ?? []) {
    if (!(kind === 1 && types || kind === 2 && parameters)) continue
    const { line, character } = position
    if (!Number.isInteger(line) || line < 0 || line >= doc.lines) continue
    const row = doc.line(line + 1)
    if (!Number.isInteger(character) || character < 0 || character > row.length) continue
    const text = (typeof label === 'string' ? label : label.map(part => part.value).join('')).trim()
    if (!text) continue
    decorations.push(Decoration.widget({
      widget: new Hint(text, kind === 1 ? 'type' : 'parameter'),
      side: kind === 1 ? 1 : -1,
    }).range(row.from + character))
  }
  return Decoration.set(decorations, true)
}

const show = StateEffect.define()
export function inlayHints(context, report) {
  return ViewPlugin.fromClass(class {
    decorations = Decoration.none
    generation = 0
    pending = false
    constructor(view) {
      this.view = view
      this.schedule()
    }
    update(update) {
      if (update.docChanged) {
        ++this.generation
        // Preserve positions during typing until clangd publishes the new document revision.
        this.decorations = this.decorations.map(update.changes)
        this.rendered = null
        clearTimeout(this.timer)
      }
      for (const transaction of update.transactions)
        for (const effect of transaction.effects)
          if (effect.is(show)) this.decorations = effect.value
      if (update.viewportChanged || update.docChanged) this.schedule()
    }
    refresh() {
      ++this.generation
      this.rendered = null
      if (this.decorations.size && !context(this.view.state.doc))
        this.view.dispatch({ effects: show.of(Decoration.none) })
      this.schedule()
    }
    schedule() {
      clearTimeout(this.timer)
      if (!this.destroyed) this.timer = setTimeout(() => this.load(), 100)
    }
    async load() {
      const { view } = this
      const doc = view.state.doc
      const options = context(doc)
      if (!options) return
      if (this.pending) {
        this.retry = true
        return
      }
      const start = doc.lineAt(view.viewport.from).number - 1
      const end = Math.min(start + 1000, doc.lineAt(view.viewport.to).number)
      if (this.rendered?.start === start && this.rendered.end === end) return
      const generation = this.generation
      this.retry = false
      this.pending = true
      try {
        const hints = await options.request(start, end)
        if (generation !== this.generation || this.destroyed || doc !== view.state.doc) return
        this.rendered = { start, end }
        const marks = widgets(doc, hints, options.types, options.parameters)
        if (marks.size || this.decorations.size) view.dispatch({ effects: show.of(marks) })
      } catch (error) {
        if (generation === this.generation && !this.destroyed) report(error)
      } finally {
        this.pending = false
        if (this.retry) this.schedule()
      }
    }
    destroy() {
      this.destroyed = true
      clearTimeout(this.timer)
    }
  }, { decorations: plugin => plugin.decorations })
}
