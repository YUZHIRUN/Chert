import { serviceEnabled as groupEnabled, enabled as syntaxEnabled } from './languagePackages.js'
import { isLocalLanguage, usesWorker, isDataDocument, analysisLimit, limitMessage, servicePackage, languageOf, languageGroup, serviceFor } from '../desktop/languages.ts'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { owningRoot, pathKey } from './workspacePaths.js'

function providerFor(tab) {
  if (tab?.path && !tab.missing && groupEnabled(servicePackage(languageGroup(tab.language)))) return serviceFor(tab.language)
}

export function useLanguageAnalysis(enabled, roots, tabs, visibleTabs, compilation, diagnosticRevision, request) {
  const results = shallowRef(new Map())
  const sources = computed((previous) => {
    const typedVue = groupEnabled('vueTypes') && groupEnabled('vue') && tabs.some(tab => tab.language === 'vue')
    const documents = tabs.filter(tab => providerFor(tab) || (
      typedVue && tab.dirty && tab.path && !tab.missing && languageGroup(tab.language) === 'web'
    )).map((tab) => ({
      provider: providerFor(tab),
      project: owningRoot(tab.path, roots.value),
      path: tab.path,
      doc: tab.state?.doc ?? tab.text,
      dirty: tab.dirty,
    }))
    if (
      previous?.length === documents.length &&
      documents.every(({ path, doc, dirty, provider, project }, index) =>
        provider === previous[index].provider && project === previous[index].project &&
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
  const unavailableUntil = new Map()
  let tokenModule

  function schedule(delay) {
    clearTimeout(timer)
    if (closed || pending) return
    // Debounce edits and allow IAR configuration to settle before starting clangd.
    const firstOpen = delay == null && visibleTabs().some(tab =>
      tab?.state?.doc && !tab.dirty && !results.value.has(tab.id) &&
      providerFor(tab) && providerFor(tab) !== 'clangd')
    timer = setTimeout(update, delay ?? (firstOpen ? 40 : 180))
  }

  async function update() {
    if (closed || pending) return
    const generation = epoch
    const targets = new Set(visibleTabs())
    // Switching tabs during the debounce must not leave a previous revision in Problems.
    for (const tab of tabs) {
      if (!tab.state?.doc || targets.has(tab)) continue
      if (!usesWorker(tab.language) && tab.language !== 'toml') continue
      const previous = results.value.get(tab.id)
      if (previous && (previous.doc !== tab.state.doc || (previous.dirty && !tab.dirty))) targets.add(tab)
    }
    const documentsToAnalyze = [...targets].filter(tab => providerFor(tab) && tab.state?.doc)
    if (!documentsToAnalyze.length) return
    let scheduleRetry = Infinity
    pending = true
    try {
      const snapshots = new Map()
      await Promise.all(documentsToAnalyze.map(async tab => {
        const provider = providerFor(tab)
        if (!provider) return
        const project = owningRoot(tab.path, roots.value)
        const local = usesWorker(tab.language)
        const typedVue = tab.language === 'vue' && groupEnabled('vueTypes')
        const key = JSON.stringify([provider, local ? tab.path : project ?? tab.path])
        const wait = (unavailableUntil.get(key) ?? 0) - Date.now()
        if (wait > 0) {
          scheduleRetry = Math.min(scheduleRetry, wait)
          return
        }
        const coloring = provider === 'rust-analyzer' ? syntaxEnabled('rust') : provider === 'clangd' && enabled.value
        const method = coloring ? 'semanticTokens' : provider === 'clangd' ? 'compilationStatus' : 'syncDocument'
        const doc = tab.state.doc
        const path = tab.path
        const previous = results.value.get(tab.id)
        const dirty = tab.language === 'xml' && !!tab.dirty
        if (((local && !typedVue) || previous?.generation === generation) &&
            previous?.doc === doc && previous.dirty === dirty && !previous.error) return
        if (local && doc.length > analysisLimit(tab.language)) {
          results.value = new Map(results.value).set(tab.id, { doc, path, provider, error: limitMessage(tab.language) })
          return
        }
        try {
          if (!snapshots.has(key)) {
            const group = sources.value.filter(source => source.provider === provider &&
              (!local && project ? source.project === project : source.path === path))
            if (typedVue && project) {
              for (const source of sources.value) {
                if (source.path !== path && source.project === project && source.dirty &&
                    ['vue', 'web'].includes(languageGroup(languageOf(source.path)))) group.push(source)
              }
            }
            snapshots.set(key, {
              files: group.map(source => source.path),
              documents: Object.fromEntries(group.filter(source => local || source.dirty)
                .map(({ path, doc }) => [path, doc.toString()])),
              revisions: Object.fromEntries(group.filter(({ doc }) => doc && typeof doc === 'object')
                .map(({ path, doc }) => [path, diagnosticRevision(doc)])),
            })
          }
          const { documents, files, revisions } = snapshots.get(key)
          const packetPromise = request(path, documents, files, method, revisions, dirty)
          const data = isDataDocument(tab.language)
          const paint = coloring || (local && !data)
          if (paint) tokenModule ??= import('./clangdTokens.js')
          const [packet, tokens] = await Promise.all([packetPromise, paint ? tokenModule : null])
          if (closed || generation !== epoch || tab.state?.doc !== doc || tab.path !== path) return
          const highlighting = data ? {
            schema: packet.schema,
            elements: packet.incomplete && previous?.path === path && previous.elements?.length
              ? previous.elements : packet.elements,
          } :
            isLocalLanguage(tab.language) ? { ranges: tokens.localDecorations(doc, packet.tokens), schema: packet.project } :
            local ? { ranges: tokens.colorDecorations(doc, packet.colors) } :
            tokens?.clangdDecorations(tokens.decodeClangdTokens(doc, packet), provider, packet.inactiveRegionsProvider)
          results.value = new Map(results.value).set(tab.id, {
            provider, doc, path, dirty, ...highlighting, compilation: packet?.compilation, generation,
          })
        } catch (error) {
          if (closed || generation !== epoch) return
          const detail = String(error?.message ?? error)
            .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          const retained = previous?.path === path ? previous : { doc, path }
          results.value = new Map(results.value).set(tab.id, { ...retained, provider, error: detail })
          unavailableUntil.set(key, Date.now() + 15_000)
        }
      }))
    } finally {
      pending = false
      if (generation !== epoch) schedule()
      else if (Number.isFinite(scheduleRetry)) schedule(scheduleRetry)
    }
  }

  const unsubscribe = window.chert.onLanguageRefresh(({ provider, root }) => {
    if (provider !== 'rust-analyzer' || !visibleTabs().some(tab => providerFor(tab) === provider &&
      pathKey(owningRoot(tab.path, roots.value) ?? '') === pathKey(root))) return
    ++epoch
    schedule()
  })
  onScopeDispose(unsubscribe)
  watch(compilation, () => unavailableUntil.clear())
  watch([enabled, () => syntaxEnabled('rust'), roots, compilation], () => {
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
    return context && context.provider === packet.provider &&
      (!context.project || pathKey(context.project) === pathKey(packet.root)) &&
      context.generation === packet.compilation.generation &&
      (context.database ?? null) === (packet.compilation.database ?? null)
  }
  function receive(packet) {
    const key = pathKey(packet.path)
    const tab = documents.value.get(key)
    const doc = tab?.state?.doc
    if (!doc || revisions.get(doc) !== packet.revision || !contextMatches(packet)) return
    // clangd publishes regions independently of diagnostics, in either order.
    const previous = records.value.get(key)
    const current = previous?.doc === doc && contextMatches(previous) ? previous : undefined
    let items
    let inactive
    if (packet.event === 'inactiveRegions') {
      items = current?.items ?? []
      inactive = packet.regions.map(({ start, end }) => ({
        line: start.line, column: start.character, endLine: end.line, endColumn: end.character,
      }))
    } else {
      inactive = packet.provider === 'clangd' ? current?.inactive ?? [] : []
      items = packet.items.filter(item => {
        if (packet.provider === 'rust-analyzer' && item.severity === 4 &&
            (item.code === 'inactive_code' || item.code === 'inactive-code')) {
          inactive.push(item)
          return false
        }
        return Number.isInteger(item.severity) && item.severity >= 1 && item.severity <= 4
      })
    }
    if (!items.length && !inactive.length && !previous) return
    const next = new Map(records.value)
    if (items.length || inactive.length) next.set(key, {
      provider: packet.provider, root: packet.root, compilation: packet.compilation, revision: packet.revision,
      path: tab.path, language: tab.language, doc, fileRevision: tab.fileRevision, items, inactive,
    })
    else next.delete(key)
    records.value = next
  }
  onScopeDispose(api.onDiagnostics(receive))
  onScopeDispose(api.onInactiveRegions(receive))
  function releaseDocument(tab, replaced) {
    const key = pathKey(tab.path)
    const packet = records.value.get(key)
    if (!packet) return
    const next = new Map(records.value)
    const project = contextFor(tab.path)?.project
    // Preview replacement closes the language server document. Keep the findings without retaining its text.
    if (replaced && packet.items.length && project && !tab.dirty && !tab.missing && !tab.conflict &&
      (packet.preview ? packet.preview.version === tab.version : packet.doc === tab.state?.doc)) {
      next.set(key, { ...packet, doc: undefined, inactive: undefined, preview: { project, version: tab.version } })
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
    return tab?.fileRevision === packet.fileRevision && tab?.state?.doc === packet.doc &&
      (!usesWorker(packet.language) || tab?.state?.doc?.length <= analysisLimit(packet.language))
  })))
  watch(current, (valid) => {
    if (valid.size < records.value.size) records.value = valid
  })
  return { records: current, revision, releaseDocument, invalidatePreviews }
}
