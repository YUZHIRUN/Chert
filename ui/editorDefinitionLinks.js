import { StateEffect, StateField } from '@codemirror/state'
import {
  Decoration, EditorView, ViewPlugin, closeHoverTooltip, hoverTooltip, showTooltip,
} from '@codemirror/view'

const mac = /Mac|iPhone|iPad/i.test(navigator.platform)
const modifierKey = mac ? 'Meta' : 'Control'
const jumpShortcut = mac ? '⌘+单击' : 'Ctrl+单击'

function definitionModifier(event) {
  return !event.altKey && !event.shiftKey &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
}

function symbolAt(view, event) {
  if (!(event.target instanceof Element) || !event.target.closest('.cm-line')) return null
  const point = { x: event.clientX, y: event.clientY }
  const location = view.posAndSideAtCoords(point)
  if (!location) return null
  const offset = location.pos + (location.assoc === -1 ? -1 : 0)
  if (offset < 0) return null
  const bounds = view.coordsForChar(offset)
  if (!bounds || point.x < bounds.left || point.x > bounds.right ||
      point.y < bounds.top || point.y > bounds.bottom) return null
  return symbolAtOffset(view, offset)
}

function symbolAtOffset(view, offset) {
  if (offset < 0) return null
  const line = view.state.doc.lineAt(offset)
  const directive = /^\s*#\s*(?:include(?:_next)?|import)\s*(?:"([^"]+)"|<([^>]+)>)/d.exec(line.text)
  const header = directive?.indices[1] ?? directive?.indices[2]
  if (header && offset >= line.from + header[0] - 1 && offset <= line.from + header[1]) {
    const from = line.from + header[0]
    const to = line.from + header[1]
    return { from, to, line: line.number, column: Math.min(to - 1, Math.max(from, offset)) - line.from + 1 }
  }
  const range = view.state.wordAt(offset)
  if (!range || offset >= range.to ||
      !/^[_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(view.state.sliceDoc(range.from, range.to))) return null
  return { from: range.from, to: range.to, line: line.number, column: range.from - line.from + 1 }
}

const setLink = StateEffect.define()
const underline = Decoration.mark({ class: 'cm-definition-link' })
const activeLink = StateField.define({
  create: () => null,
  update(link, transaction) {
    if (transaction.docChanged) link = null
    for (const effect of transaction.effects) if (effect.is(setLink)) link = effect.value
    return link
  },
  provide: (field) => [
    EditorView.decorations.from(field, (link) =>
      link ? Decoration.set([underline.range(link.from, link.to)]) : Decoration.none),
    showTooltip.from(field, (link) => link && ({
      pos: link.from,
      end: link.to,
      above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = 'cm-definition-target'
        const destination = document.createElement('div')
        destination.className = 'cm-definition-location'
        destination.textContent = link.result.label + ' · 第 ' + (link.result.line + 1) + ' 行'
        const shortcut = document.createElement('small')
        shortcut.textContent = jumpShortcut + '跳转到定义'
        dom.append(destination, shortcut)
        return { dom }
      },
    })),
  ],
})

const theme = EditorView.baseTheme({
  '.cm-definition-link': {
    cursor: 'pointer',
    textDecoration: 'underline',
    textDecorationColor: 'var(--accent-text)',
    textUnderlineOffset: '0.18em',
  },
  '.cm-tooltip.cm-definition-target': {
    maxWidth: 'min(420px, calc(100vw - 32px))',
    padding: '7px 10px',
    border: '1px solid var(--popup-border)',
    borderRadius: '7px',
    background: 'var(--popup-bg)',
    color: 'var(--title)',
    boxShadow: 'var(--popup-shadow)',
    font: '12px/1.5 var(--interface-font)',
  },
  '.cm-definition-location': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  '.cm-definition-target small': { display: 'block', color: 'var(--muted)', fontSize: '11px' },
  '.cm-tooltip:has(.cm-symbol-hover)': {
    background: 'var(--popup-bg)',
    color: 'var(--title)',
    border: '1px solid var(--popup-border)',
    borderRadius: '8px',
    boxShadow: 'var(--popup-shadow)',
  },
  '.cm-symbol-hover': {
    maxWidth: 'min(550px, calc(100vw - 32px))',
    maxHeight: 'min(320px, 45vh)',
    overflow: 'auto',
    overscrollBehavior: 'contain',
    padding: '9px 12px',
    font: '13px/1.55 var(--interface-font)',
    overflowWrap: 'anywhere',
  },
  '.cm-symbol-hover > :first-child': { marginTop: '0' },
  '.cm-symbol-hover > :last-child': { marginBottom: '0' },
  '.cm-symbol-hover pre': {
    padding: '7px 9px',
    borderRadius: '5px',
    background: 'var(--panel)',
    whiteSpace: 'pre-wrap',
  },
  '.cm-symbol-hover code': { fontFamily: 'var(--editor-font)' },
  '.cm-symbol-hover hr': { border: '0', borderTop: '1px solid var(--fine)' },
  '.cm-symbol-hover-plain': { whiteSpace: 'pre-wrap' },
})

let markdownRenderer
async function renderHover(contents) {
  if (contents?.kind !== 'markdown') {
    const entries = Array.isArray(contents) ? contents : [contents]
    return { text: entries.map((entry) => typeof entry === 'string' ? entry : entry?.value || '')
      .filter(Boolean).join('\n\n').slice(0, 16_000) }
  }
  markdownRenderer ??= import('markdown-it').then(({ default: MarkdownIt }) => {
    const markdown = new MarkdownIt({ html: false })
    markdown.renderer.rules.link_open = () => ''
    markdown.renderer.rules.link_close = () => ''
    markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content)
    return markdown
  })
  return { html: (await markdownRenderer).render(contents.value.slice(0, 16_000)) }
}

export function definitionLinks({ enabled, find, hover, navigate }) {
  let modified = false
  const symbolInfo = hoverTooltip(async (view, offset, side) => {
    if (!enabled() || modified) return null
    const position = symbolAtOffset(view, offset + (side === -1 ? -1 : 0))
    if (!position) return null
    const doc = view.state.doc
    try {
      const result = await hover(position)
      if (!result?.contents || modified || !enabled() || view.state.doc !== doc) return null
      const content = await renderHover(result.contents)
      if (modified || !enabled() || view.state.doc !== doc || !(content.html || content.text)) return null
      return {
        pos: position.from,
        end: position.to,
        above: true,
        create() {
          const dom = document.createElement('div')
          dom.className = 'cm-symbol-hover'
          if (content.html) dom.innerHTML = content.html
          else {
            dom.classList.add('cm-symbol-hover-plain')
            dom.textContent = content.text
          }
          return { dom }
        },
      }
    } catch {
      // Ambient hover is optional. Compilation settings show language service errors.
      return null
    }
  }, { hoverTime: 560, hideOnChange: true })

  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view
      this.keyChanged = (event) => {
        modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
        if (modified && this.view.state.field(symbolInfo.active, false)?.length)
          this.view.dispatch({ effects: closeHoverTooltip(symbolInfo) })
        if (event.type === 'keydown' && event.key === modifierKey && !event.repeat &&
            this.point && definitionModifier(event)) this.probe(this.point)
        else if (!definitionModifier(event) || event.key === 'Escape') this.clear()
      }
      this.reset = () => {
        modified = false
        this.point = null
        this.click = null
        this.clear()
      }
      const window = view.dom.ownerDocument.defaultView
      window.addEventListener('keydown', this.keyChanged, true)
      window.addEventListener('keyup', this.keyChanged, true)
      window.addEventListener('blur', this.reset)
    }

    clear() {
      clearTimeout(this.timer)
      this.hover = null
      if (this.view.state.field(activeLink, false))
        this.view.dispatch({ effects: setLink.of(null) })
    }

    probe(point) {
      const position = enabled() && symbolAt(this.view, point)
      if (position && this.hover?.from === position.from && this.hover?.to === position.to) return
      this.clear()
      if (!position) return
      const doc = this.view.state.doc
      this.hover = position
      this.timer = setTimeout(() => {
        position.pending = find(position)
        position.pending.then((result) => {
          if (result && this.hover === position && doc === this.view.state.doc && enabled())
            this.view.dispatch({ effects: setLink.of({ ...position, result }) })
        }).catch(() => {
          // A deliberate jump reports the language service error through the workbench.
        }).finally(() => { position.pending = undefined })
      }, 170)
    }

    update(update) {
      if (update.docChanged || update.viewportChanged || update.transactions.some((transaction) => transaction.reconfigured)) {
        const hover = this.hover
        this.point = null
        if (hover) queueMicrotask(() => { if (hover === this.hover) this.clear() })
      }
    }

    destroy() {
      clearTimeout(this.timer)
      this.hover = null
      const window = this.view.dom.ownerDocument.defaultView
      window.removeEventListener('keydown', this.keyChanged, true)
      window.removeEventListener('keyup', this.keyChanged, true)
      window.removeEventListener('blur', this.reset)
    }
  }, {
    eventHandlers: {
      mousemove(event) {
        modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
        this.point = event.buttons ? null : event
        if (this.point && definitionModifier(event)) this.probe(event)
        else this.clear()
      },
      mouseleave() {
        this.reset()
      },
      mousedown(event, view) {
        const position = event.button === 0 && definitionModifier(event) && enabled()
          ? symbolAt(view, event) : null
        const pending = position && this.hover?.from === position.from ? this.hover.pending : undefined
        this.reset()
        if (!position) return false
        this.click = { position, pending, doc: view.state.doc, x: event.clientX, y: event.clientY }
        return true
      },
      mouseup(event, view) {
        const click = this.click
        this.click = null
        if (!click || event.button !== 0 || !definitionModifier(event) || !enabled() ||
            click.doc !== view.state.doc || Math.hypot(event.clientX - click.x, event.clientY - click.y) > 5)
          return false
        if (symbolAt(view, event)?.from !== click.position.from) return false
        navigate(click.position, click.pending)
        return true
      },
    },
  })
  return [plugin, activeLink, symbolInfo, theme, EditorView.clickAddsSelectionRange.of((event) =>
    enabled() ? event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      : mac ? event.metaKey : event.ctrlKey)]
}
