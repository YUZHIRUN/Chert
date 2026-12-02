import { EditorView, runScopeHandlers } from '@codemirror/view'
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search'

const panels = new WeakMap()
const countLimit = 999
const countDocumentLimit = 1_000_000

class FindPanel {
  constructor(view) {
    this.view = view
    this.top = true
    this.dom = document.createElement('div')
    this.dom.className = 'file-find'
    this.dom.setAttribute('role', 'search')
    this.dom.setAttribute('aria-label', '文件内查找与替换')
    this.dom.innerHTML = `
      <button type="button" class="find-toggle" aria-label="展开替换" title="展开替换" aria-expanded="false"></button>
      <div class="find-fields">
        <div class="find-row">
          <div class="find-input">
            <input type="text" main-field="true" name="search" aria-label="文件内查找" placeholder="查找" autocomplete="off" spellcheck="false">
            <button type="button" class="find-option" data-option="caseSensitive" aria-label="区分大小写" title="区分大小写">Aa</button>
            <button type="button" class="find-option find-whole-word" data-option="wholeWord" aria-label="全词匹配" title="全词匹配">ab</button>
            <button type="button" class="find-option" data-option="regexp" aria-label="正则表达式" title="正则表达式">.*</button>
          </div>
          <div class="find-tools">
            <span class="find-count" role="status"></span>
            <div class="find-actions">
            <button type="button" data-action="previous" aria-label="上一个匹配" title="上一个匹配（Shift+Enter）">↑</button>
            <button type="button" data-action="next" aria-label="下一个匹配" title="下一个匹配（Enter）">↓</button>
            <button type="button" data-action="select" aria-label="选中全部匹配" title="选中全部匹配" class="find-select">全选</button>
            <button type="button" data-action="close" aria-label="关闭查找" title="关闭查找（Esc）">×</button>
            </div>
          </div>
        </div>
        <div class="find-row find-replace" hidden>
          <div class="find-input">
            <input type="text" name="replace" aria-label="替换为" placeholder="替换为" autocomplete="off" spellcheck="false">
          </div>
          <div class="find-actions">
            <button type="button" data-action="replace" title="替换当前匹配（Enter）">替换</button>
            <button type="button" data-action="replaceAll">全部替换</button>
          </div>
        </div>
        <div class="find-error" role="status" hidden>正则表达式无效</div>
      </div>
    `
    this.field = this.dom.querySelector('[main-field]')
    this.replacement = this.dom.querySelector('[name="replace"]')
    this.replaceRow = this.dom.querySelector('.find-replace')
    this.toggle = this.dom.querySelector('.find-toggle')
    this.options = Array.from(this.dom.querySelectorAll('[data-option]'))
    this.actions = {
      previous: findPrevious,
      next: findNext,
      select: selectMatches,
      close: closeSearchPanel,
      replace: replaceNext,
      replaceAll,
    }
    this.count = this.dom.querySelector('.find-count')
    this.error = this.dom.querySelector('.find-error')
    this.toggle.disabled = this.view.state.readOnly
    this.matches = null
    this.setQuery(getSearchQuery(view.state))

    this.dom.addEventListener('mousedown', (event) => {
      const focus = view.root.activeElement
      const button = event.target.closest('button')
      if (
        event.button === 0 &&
        [this.field, this.replacement].includes(focus) &&
        button?.matches(
          '.find-toggle, .find-option, [data-action="previous"], [data-action="next"]',
        )
      ) {
        event.preventDefault()
      }
    })
    this.dom.addEventListener('click', (event) => {
      const button = event.target.closest('button')
      if (!button) return
      if (button === this.toggle) {
        this.setReplaceOpen(this.replaceRow.hidden)
      } else if (button.dataset.option) {
        this.commit({ [button.dataset.option]: !this.query[button.dataset.option] })
      } else {
        const action = button.dataset.action
        this.actions[action](this.view)
        if (action === 'select') this.view.focus()
      }
    })
    for (const field of [this.field, this.replacement]) {
      field.addEventListener('input', (event) => {
        if (!event.isComposing) this.commit()
      })
      field.addEventListener('compositionend', () => this.commit())
    }
    this.dom.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return
      if (runScopeHandlers(view, event, 'search-panel')) {
        event.preventDefault()
      } else if (
        event.key === 'Enter' &&
        (event.target === this.field || event.target === this.replacement)
      ) {
        event.preventDefault()
        if (event.target === this.replacement) replaceNext(view)
        else (event.shiftKey ? findPrevious : findNext)(view)
      }
    })
  }

  mount() {
    panels.set(this.view, this)
    this.field.select()
    this.scheduleCount()
  }

  destroy() {
    clearTimeout(this.countTimer)
    if (panels.get(this.view) === this) panels.delete(this.view)
  }

  setReplaceOpen(open) {
    if (this.toggle.disabled) return
    if (!open && this.replaceRow.contains(this.view.root.activeElement)) this.field.focus()
    this.replaceRow.hidden = !open
    this.toggle.setAttribute('aria-expanded', String(open))
    this.toggle.setAttribute('aria-label', open ? '收起替换' : '展开替换')
    this.toggle.title = open ? '收起替换' : '展开替换'
  }

  commit(options) {
    const query = new SearchQuery({
      ...this.query,
      ...options,
      search: this.field.value,
      replace: this.replacement.value,
    })
    if (!query.eq(this.query)) this.view.dispatch({ effects: setSearchQuery.of(query) })
  }

  setQuery(query) {
    this.query = query
    if (this.field.value !== query.search) this.field.value = query.search
    if (this.replacement.value !== query.replace) this.replacement.value = query.replace
    for (const button of this.options)
      button.setAttribute('aria-pressed', String(query[button.dataset.option]))
    this.error.hidden = !query.search || query.valid
    this.field.setAttribute('aria-invalid', String(!this.error.hidden))
    for (const button of this.dom.querySelectorAll('[data-action]:not([data-action="close"])')) {
      button.disabled = !query.valid
    }
  }

  update(update) {
    const query = getSearchQuery(update.state)
    if (!query.eq(this.query)) {
      const previous = this.query
      this.setQuery(query)
      if (
        query.search !== previous.search ||
        query.caseSensitive !== previous.caseSensitive ||
        query.wholeWord !== previous.wholeWord ||
        query.regexp !== previous.regexp
      )
        this.scheduleCount()
    }
    if (update.docChanged) this.scheduleCount()
    else if (update.selectionSet) this.showCount()
  }

  scheduleCount() {
    clearTimeout(this.countTimer)
    this.matches = null
    this.showCount()
    const state = this.view.state
    if (!this.query.valid || state.doc.length > countDocumentLimit) return
    this.countTimer = setTimeout(() => {
      const cursor = this.query.getCursor(state)
      this.matches = []
      for (let match = cursor.next(); !match.done; match = cursor.next()) {
        if (this.matches.length === countLimit) {
          this.matches.push(null)
          break
        }
        this.matches.push(match.value)
      }
      this.showCount()
    }, 100)
  }

  showCount() {
    let label = ''
    if (this.matches) {
      const { from, to } = this.view.state.selection.main
      const ordinal = this.matches.findIndex((match) => match?.from === from && match.to === to) + 1
      const total = this.matches.length
      label =
        total > countLimit ? '999+ 处' : total && ordinal ? ordinal + '/' + total : total + ' 处'
    }
    if (this.count.textContent !== label) this.count.textContent = label
  }
}

export const fileSearch = search({
  top: true,
  createPanel: (view) => new FindPanel(view),
  scrollToMatch: (range, view) =>
    EditorView.scrollIntoView(range, {
      yMargin: Math.min(94, view.scrollDOM.clientHeight / 4),
    }),
})

export function openReplacePanel(view) {
  openSearchPanel(view)
  const panel = panels.get(view)
  if (panel && !view.state.readOnly) {
    panel.setReplaceOpen(true)
    panel.replacement.focus()
  }
}
