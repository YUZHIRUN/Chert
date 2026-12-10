import { computed, onScopeDispose, shallowRef, watch } from 'vue'

export function useClangdTokens(enabled, roots, tabs, visibleTabs, compilation, request) {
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
    if (!closed && !pending) timer = setTimeout(update, delay)
  }

  async function update() {
    if (closed || pending) return
    const generation = epoch
    const coloring = enabled.value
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
        const previous = results.value.get(tab.id)
        if (previous?.generation === generation && previous.doc === doc && !previous.error) continue
        try {
          const packetPromise = request(path, documents, files, coloring)
          if (coloring) tokenModule ??= import('./clangdTokens.js')
          const [packet, tokens] = await Promise.all([packetPromise, coloring ? tokenModule : null])
          if (closed || generation !== epoch || tab.state?.doc !== doc || tab.path !== path) break
          const ranges = tokens?.clangdDecorations(tokens.decodeClangdTokens(doc, packet))
          results.value = new Map(results.value).set(tab.id, {
            doc, path, ranges, compilation: packet.compilation, generation,
          })
        } catch (error) {
          if (closed || generation !== epoch) break
          const detail = String(error?.message ?? error)
            .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          const retained = previous?.path === path ? previous : { doc, path }
          results.value = new Map(results.value).set(tab.id, { ...retained, error: detail })
          unavailableUntil = Date.now() + 15_000
        }
      }
    } finally {
      pending = false
      if (generation !== epoch) schedule()
    }
  }

  watch(compilation, () => { unavailableUntil = 0 })
  watch([enabled, roots, compilation], () => {
    ++epoch
    results.value = new Map()
    schedule()
  }, { immediate: true })
  watch(sources, (documents) => {
    ++epoch
    const paths = new Set(documents.map(({ path }) => path))
    if ([...results.value.values()].some((item) => !paths.has(item.path))) {
      results.value = new Map([...results.value].filter(([, item]) => paths.has(item.path)))
    }
    schedule()
  })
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
