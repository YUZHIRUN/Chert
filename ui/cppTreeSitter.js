import { StateEffect } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view'
import { mapUnchangedTokenMarks } from './clangdTokens.js'

const tokensChanged = StateEffect.define()
const marks = new Map()
let nextEditor = 0

const scopeRoles = {
  attribute: 'parameter',
  boolean: 'number',
  comment: 'comment',
  'comment.doc.tag': 'doc-tag',
  concept: 'type',
  constant: 'macro',
  'constant.builtin': 'macro',
  constructor: 'call',
  enum: 'type',
  function: 'call',
  'function.special': 'macro',
  keyword: 'key',
  'keyword.preproc': 'directive',
  label: 'member',
  module: 'type',
  namespace: 'type',
  number: 'number',
  operator: 'operator',
  parameter: 'parameter',
  preproc: 'directive',
  property: 'member',
  punctuation: 'punctuation',
  storageclass: 'modifier',
  string: 'string',
  type: 'type',
  'variable.parameter': 'parameter',
}

function tokenClass(scope, bracket) {
  if (bracket) return 'cpp-syntax-token cpp-ink-bracket-' + bracket
  const role = scopeRoles[scope] ?? scopeRoles[scope.split('.')[0]]
  return role ? 'cpp-syntax-token cpp-ink-' + role : ''
}

function lastLine(packet) {
  return packet.from + packet.offsets.length - 2
}

function forEachSpan(packet, number, visit) {
  const row = number - packet.from
  const { offsets, tokens, roles } = packet
  for (let index = offsets[row]; index < offsets[row + 1]; index += 4)
    visit(tokens[index], tokens[index + 1], roles[tokens[index + 2] - 1], tokens[index + 3])
}

export function nextCppSyntaxEditor() {
  return nextEditor++
}

export function cppTokenSpans(packet, number) {
  const spans = []
  forEachSpan(packet, number, (from, to, role, bracket) => {
    const classes = tokenClass(role, bracket)
    if (classes) spans.push({ from, to, classes })
  })
  return spans
}

export function cppTreeSitter(language, overviewEnd, publish, reportError) {
  const editor = nextCppSyntaxEditor()
  let retained
  let revision = 0
  let revisionDoc
  let sentRevision = 0
  return [
    EditorView.editorAttributes.of({ 'data-cpp-highlight': 'tree-sitter' }),
    ViewPlugin.fromClass(
      class {
        constructor(view) {
          this.view = view
          this.result = retained
          this.decorations = Decoration.none
          this.renderVisible()
          this.schedule()
        }

        update(update) {
          if (update.docChanged)
            this.decorations = mapUnchangedTokenMarks(this.decorations, update.changes)
          if (
            update.viewportChanged ||
            update.transactions.some((transaction) =>
              transaction.effects.some((effect) => effect.is(tokensChanged)),
            )
          )
            this.renderVisible()
          this.schedule(update.docChanged)
        }

        limits() {
          const { doc } = this.view.state
          const { from, to } = this.view.viewport
          return {
            doc,
            from: doc.lineAt(from).number,
            to: doc.lineAt(to).number,
            overview: overviewEnd(doc),
          }
        }

        publishOverview(doc, packet, overview) {
          if (
            !overview ||
            this.overviewDoc === doc ||
            packet.from !== 1 ||
            lastLine(packet) < overview
          )
            return
          this.overviewDoc = doc
          publish({
            doc,
            spansAt: (number) => cppTokenSpans(packet, number).filter(({ from }) => from < 108),
          })
        }

        schedule(immediate = false) {
          if (this.pending || this.destroyed || this.failed) return
          const { doc, from, to, overview } = this.limits()
          if (this.result?.doc === doc) {
            this.publishOverview(doc, this.result, overview)
            if (
              this.result.from <= from &&
              lastLine(this.result) >= to &&
              (!overview || this.overviewDoc === doc)
            )
              return
          }
          if (immediate) {
            cancelAnimationFrame(this.frame)
            clearTimeout(this.editTimer)
            this.frame = 0
            this.editTimer = setTimeout(() => {
              this.editTimer = 0
              this.request()
            }, 90)
          } else if (!this.frame && !this.editTimer) {
            this.frame = requestAnimationFrame(() => {
              this.frame = 0
              this.request()
            })
          }
        }

        async request() {
          const { doc, from, to, overview } = this.limits()
          const first = Math.max(1, from - 48)
          const last = Math.min(doc.lines, to + 80)
          const requestedOverview = this.overviewDoc !== doc ? overview : 0
          if (revisionDoc !== doc) {
            revision += 1
            revisionDoc = doc
          }
          const request = { editor, revision, language, from: first, to: last, overview: requestedOverview }
          this.pending = true
          try {
            let result = await window.chert.syntaxTokens(
              sentRevision === revision ? request : { ...request, source: doc.toString() },
            )
            if (this.destroyed || doc !== this.view.state.doc) return
            if (result.needsSource) {
              result = await window.chert.syntaxTokens({ ...request, source: doc.toString() })
              if (this.destroyed || doc !== this.view.state.doc) return
            }
            if (!result.viewport) throw Error('\u8bed\u6cd5\u7740\u8272\u7ed3\u679c\u7f3a\u5c11\u53ef\u89c1\u533a\u57df\u3002')
            sentRevision = revision
            this.result = retained = { doc, roles: result.roles, ...result.viewport }
            this.publishOverview(
              doc,
              result.overview ? { roles: result.roles, ...result.overview } : this.result,
              requestedOverview,
            )
            this.view.dispatch({ effects: tokensChanged.of(null) })
          } catch (error) {
            if (!this.destroyed && doc === this.view.state.doc) {
              this.failed = true
              reportError(error)
            }
          } finally {
            this.pending = false
            this.schedule(doc !== this.view.state.doc)
          }
        }

        renderVisible() {
          const { doc } = this.view.state
          const result = this.result
          if (result?.doc !== doc) return
          const decorations = []
          for (const { from, to } of this.view.visibleRanges) {
            const first = Math.max(result.from, doc.lineAt(from).number)
            const last = Math.min(lastLine(result), doc.lineAt(to).number)
            for (let index = first; index <= last; index++) {
              const line = doc.line(index)
              forEachSpan(result, index, (spanFrom, spanTo, role, bracket) => {
                const start = Math.max(from, line.from + spanFrom)
                const end = Math.min(to, line.from + spanTo)
                if (start >= end) return
                const classes = tokenClass(role, bracket)
                if (!classes) return
                const key = bracket || role
                if (!marks.has(key))
                  marks.set(key, Decoration.mark({ class: classes, attributes: { 'data-syntax-scope': role } }))
                decorations.push(marks.get(key).range(start, end))
              })
            }
          }
          this.decorations = Decoration.set(decorations, true)
        }

        destroy() {
          this.destroyed = true
          clearTimeout(this.editTimer)
          cancelAnimationFrame(this.frame)
        }
      },
      { decorations: (plugin) => plugin.decorations },
    ),
  ]
}
