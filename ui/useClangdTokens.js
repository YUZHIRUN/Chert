import { computed, onScopeDispose, shallowRef, watch } from 'vue'

export function useClangdTokens(enabled, roots, tabs, visibleTabs, request) {
  const results = shallowRef(new Map())
  const sources = computed((previous) => {
    const documents = tabs.filter((tab) =>
      tab.path && !tab.missing && (tab.language === 'c' || tab.language === 'cpp'),
    ).map((tab) => ({
      path: tab.path,
      doc: tab.state?.doc ?? tab.text,
      dirty: tab.dirty,
    }))
    if (
      previous?.length === documents.length &&
      documents.every(({ path, doc, dirty }, index) =>
        path === previous[index].path && doc === previous[index].doc && dirty === previous[index].dirty,
      )
    )
      return previous
    return documents
  })
  let epoch = 0
  let pending = false
  let timer
  let closed = false
  let unavailableUntil = 0
  let tokenModule

  function schedule(delay = 180) {
    clearTimeout(timer)
    if (!closed && enabled.value && !pending) timer = setTimeout(update, delay)
  }

  async function update() {
    if (closed || !enabled.value || pending) return
    const generation = epoch
    const visible = [...new Set(visibleTabs())].filter((tab) =>
      tab?.path && !tab.missing && tab.state?.doc && (tab.language === 'c' || tab.language === 'cpp'),
    )
    const wait = unavailableUntil - Date.now()
    if (!visible.length) return
    if (wait > 0) {
      schedule(wait)
      return
    }
    const files = sources.value.map(({ path }) => path)
    const documents = Object.fromEntries(
      sources.value.filter(({ dirty }) => dirty).map(({ path, doc }) => [path, doc.toString()]),
    )
    pending = true
    try {
      for (const tab of visible) {
        const doc = tab.state.doc
        const path = tab.path
        if (results.value.get(tab.id)?.doc === doc && !results.value.get(tab.id).error) continue
        try {
          tokenModule ??= import('./clangdTokens.js')
          const [packet, { clangdDecorations, decodeClangdTokens }] = await Promise.all([
            request(path, documents, files),
            tokenModule,
          ])
          if (closed || generation !== epoch || tab.state?.doc !== doc || tab.path !== path) break
          const ranges = clangdDecorations(decodeClangdTokens(doc, packet))
          results.value = new Map(results.value).set(tab.id, { doc, ranges })
        } catch (error) {
          if (closed || generation !== epoch) break
          const detail = String(error?.message ?? error)
            .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          const fallback = new Map(results.value)
          for (const entry of visible) {
            if (!fallback.has(entry.id) || fallback.get(entry.id).error)
              fallback.set(entry.id, { doc: entry.state.doc, error: detail })
          }
          results.value = fallback
          unavailableUntil = Date.now() + 15_000
          break
        }
      }
    } finally {
      pending = false
      if (generation !== epoch) schedule()
    }
  }

  watch([enabled, roots, sources], () => {
    ++epoch
    results.value = new Map()
    schedule()
  }, { immediate: true })
  watch(visibleTabs, () => {
    ++epoch
    schedule()
  }, { flush: 'post' })
  onScopeDispose(() => {
    closed = true
    clearTimeout(timer)
  })
  return results
}
