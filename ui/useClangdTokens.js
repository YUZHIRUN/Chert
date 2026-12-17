import { serviceFor } from '../desktop/languages.ts'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { pathKey } from './workspacePaths.js'

export function useClangdTokens(enabled, roots, tabs, visibleTabs, compilation, diagnosticRevision, request) {
  const results = shallowRef(new Map())
  const sources = computed((previous) => {
    const documents = tabs.filter((tab) =>
      tab.path && !tab.missing && serviceFor(tab.language, 'semanticTokens') === 'clangd',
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
      tab?.path && !tab.missing && tab.state?.doc && serviceFor(tab.language, 'semanticTokens') === 'clangd',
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
    const revisions = Object.fromEntries(
      sources.value.filter(({ doc }) => doc && typeof doc === 'object')
        .map(({ path, doc }) => [path, diagnosticRevision(doc)]),
    )
    pending = true
    try {
      for (const tab of visible) {
        const doc = tab.state.doc
        const path = tab.path
        const previous = results.value.get(tab.id)
        if (previous?.generation === generation && previous.doc === doc && !previous.error) continue
        try {
          const packetPromise = request(path, documents, files, coloring, revisions)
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

export function useDocumentDiagnostics(api, tabs, contextFor) {
  const records = shallowRef(new Map())
  const revisions = new WeakMap()
  let nextRevision = 0
  function revision(doc) {
    if (!revisions.has(doc)) revisions.set(doc, ++nextRevision)
    return revisions.get(doc)
  }
  const documents = computed(() => new Map(tabs.filter(tab => tab.path && !tab.missing && !tab.gitDiff)
    .map(tab => [pathKey(tab.path), tab])))
  function contextMatches(packet, context = contextFor(packet.path)) {
    return context && context.generation === packet.compilation.generation &&
      (context.database ?? null) === (packet.compilation.database ?? null)
  }
  const stop = api.onDiagnostics((packet) => {
    const key = pathKey(packet.path)
    const tab = documents.value.get(key)
    const doc = tab?.state?.doc
    if (!doc || revisions.get(doc) !== packet.revision || !contextMatches(packet)) return
    const items = packet.items
      .filter(({ severity }) => severity === 1 || severity === 2)
      .sort((left, right) => left.line - right.line || left.column - right.column || left.severity - right.severity)
    if (!items.length && !records.value.has(key)) return
    const next = new Map(records.value)
    if (items.length) next.set(key, { ...packet, path: tab.path, doc, fileRevision: tab.fileRevision, items })
    else next.delete(key)
    records.value = next
  })
  onScopeDispose(stop)
  function releaseDocument(tab, replaced) {
    const key = pathKey(tab.path)
    const packet = records.value.get(key)
    if (!packet) return
    const next = new Map(records.value)
    const project = contextFor(tab.path)?.project
    // Preview replacement closes the clangd document. Keep the findings without retaining its text.
    if (replaced && project && !tab.dirty && !tab.missing && !tab.conflict &&
      (packet.preview ? packet.preview.version === tab.version : packet.doc === tab.state?.doc)) {
      next.set(key, { ...packet, doc: undefined, preview: { project, version: tab.version } })
    } else next.delete(key)
    records.value = next
  }
  function invalidatePreviews(paths) {
    if (!records.value.size) return
    let changed
    let next
    for (const [key, packet] of records.value) {
      if (!packet.preview) continue
      changed ??= new Set(paths.map(pathKey))
      let path = key
      while (path && !changed.has(path)) path = path.slice(0, Math.max(0, path.lastIndexOf('/')))
      if (changed.size && !path) continue
      next ??= new Map(records.value)
      next.delete(key)
    }
    if (next) records.value = next
  }
  const current = computed(() => new Map([...records.value].filter(([key, packet]) => {
    const tab = documents.value.get(key)
    const context = contextFor(packet.path)
    if (!contextMatches(packet, context)) return false
    if (packet.preview) {
      return context.project === packet.preview.project &&
        (!tab || (!tab.dirty && !tab.missing && tab.version === packet.preview.version))
    }
    return tab?.fileRevision === packet.fileRevision
  })))
  watch(current, (valid) => {
    if (valid.size < records.value.size) records.value = valid
  })
  return { records: current, revision, releaseDocument, invalidatePreviews }
}
