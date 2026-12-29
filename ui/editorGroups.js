import { computed, reactive, ref, shallowReactive } from 'vue'

export function isPreviewClick(event) {
  // Keyboard activation has detail 0. The second click keeps the tab without a separate dblclick handler.
  return event.detail === 1
}

export function useEditorGroups(tabs) {
  let sequence = 0
  function makeGroup() {
    return reactive({
      id: String(++sequence),
      weight: 1,
      ids: [],
      activeId: '',
      pinned: [],
      preview: '',
      views: {},
      position: { line: 1, column: 1 },
    })
  }
  const groups = shallowReactive([makeGroup()])
  const focusedId = ref(groups[0].id)
  const focused = computed(() => groups.find((group) => group.id === focusedId.value) || groups[0])
  const recentIds = ref([])
  const byId = (id) => tabs.find((tab) => tab.id === id)
  const visible = (group) => group.ids.map(byId).filter(Boolean)
  function select(group, id) {
    focusedId.value = group.id
    group.activeId = id
    recentIds.value = [id, ...recentIds.value.filter((previous) => previous !== id)]
  }
  function detach(group, id) {
    const index = group.ids.indexOf(id)
    if (index < 0) return
    group.ids.splice(index, 1)
    group.pinned = group.pinned.filter((other) => other !== id)
    if (group.preview === id) group.preview = ''
    if (group.activeId === id) group.activeId = group.ids[index] || group.ids[index - 1] || ''
    delete group.views[id]
    byId(id)?.editors.delete(group.id)
  }
  function dropEmptyGroups() {
    for (const group of [...groups]) {
      if (group.ids.length || groups.length === 1) continue
      const index = groups.indexOf(group)
      const neighbor = groups[index - 1] || groups[index + 1]
      neighbor.weight += group.weight
      groups.splice(index, 1)
    }
    if (!groups.some((group) => group.id === focusedId.value)) focusedId.value = groups[0].id
  }
  function open(group, tab, preview) {
    let replaced = ''
    if (!group.ids.includes(tab.id)) {
      if (preview && group.preview) {
        const old = byId(group.preview)
        if (old && !old.dirty && !old.saving && !old.sourceDocument?.saving && !group.pinned.includes(old.id)) {
          const index = group.ids.indexOf(old.id)
          replaced = old.id
          detach(group, old.id)
          group.ids.splice(index, 0, tab.id)
        }
      }
      if (!group.ids.includes(tab.id)) group.ids.push(tab.id)
      if (preview && !tab.dirty) group.preview = tab.id
    }
    if (!preview && group.preview === tab.id) group.preview = ''
    select(group, tab.id)
    return replaced
  }
  function keep(id) {
    for (const group of groups) {
      if (group.preview && (group.preview === id || byId(group.preview)?.sourceDocument?.id === id)) {
        group.preview = ''
      }
    }
  }
  function pin(group, id) {
    if (group.pinned.includes(id)) group.pinned = group.pinned.filter((other) => other !== id)
    else {
      group.pinned.push(id)
      if (group.preview === id) group.preview = ''
    }
    group.ids = [...group.pinned, ...group.ids.filter((other) => !group.pinned.includes(other))]
  }
  function split() {
    const previous = focused.value
    if (!previous.activeId) return
    keep(previous.activeId)
    const group = makeGroup()
    previous.weight /= 2
    group.weight = previous.weight
    groups.splice(groups.indexOf(previous) + 1, 0, group)
    group.views[previous.activeId] = { ...previous.views[previous.activeId] }
    group.ids.push(previous.activeId)
    select(group, previous.activeId)
  }
  function setWidths(widths) {
    const total = widths.reduce((sum, width) => sum + width, 0)
    if (!total) return
    groups.forEach((group, index) => {
      group.weight = widths[index] / total
    })
  }
  function exportGroups() {
    return groups.map(({ id, weight, ids, activeId, pinned, preview, views }) => ({
      id,
      weight,
      ids: [...ids],
      activeId,
      pinned: [...pinned],
      preview,
      views: Object.fromEntries(Object.entries(views).map(([key, value]) => [key, { ...value }])),
    }))
  }
  function restore(session, ids) {
    const restored = []
    let selected = ''
    for (const entry of Array.isArray(session.groups) ? session.groups : []) {
      if (!entry || !Array.isArray(entry.ids)) continue
      const group = makeGroup()
      if (Number.isFinite(entry.weight) && entry.weight > 0 && entry.weight <= 1)
        group.weight = entry.weight
      group.ids = [...new Set(entry.ids.map((id) => ids.get(id)).filter(Boolean))]
      if (!group.ids.length) continue
      group.activeId = ids.get(entry.activeId)
      if (!group.ids.includes(group.activeId)) group.activeId = group.ids[0]
      group.pinned = (Array.isArray(entry.pinned) ? entry.pinned : [])
        .map((id) => ids.get(id))
        .filter((id) => group.ids.includes(id))
      const preview = ids.get(entry.preview)
      if (group.ids.includes(preview) && !group.pinned.includes(preview) && !byId(preview)?.dirty)
        group.preview = preview
      for (const [key, position] of Object.entries(entry.views || {})) {
        const id = ids.get(key)
        if (!group.ids.includes(id) || !position) continue
        const memo = {}
        for (const field of [
          'anchor',
          'head',
          'scrollTop',
          'scrollLeft',
          'scrollAnchor',
          'scrollOffset',
        ]) {
          if (Number.isFinite(position[field])) memo[field] = Math.max(0, position[field])
        }
        if (['source', 'split', 'preview'].includes(position.markdownMode))
          memo.markdownMode = position.markdownMode
        if (position.tableSource === true) memo.tableSource = true
        if (Number.isSafeInteger(position.pdfPage) && position.pdfPage > 0) {
          memo.pdfPage = position.pdfPage
          if (Number.isFinite(position.pdfOffset)) memo.pdfOffset = Math.max(0, Math.min(1, position.pdfOffset))
          if (['width', 'page'].includes(position.pdfZoom) || (Number.isFinite(position.pdfZoom) &&
              position.pdfZoom >= 0.25 && position.pdfZoom <= 4)) memo.pdfZoom = position.pdfZoom
        }
        group.views[id] = memo
      }
      if (entry.id === session.focusedGroup) selected = group.id
      restored.push(group)
    }
    if (restored.length) {
      groups.splice(0, groups.length, ...restored)
      setWidths(restored.map((group) => group.weight))
    }
    for (const id of ids.values()) {
      if (!groups.some((group) => group.ids.includes(id))) groups[0].ids.push(id)
    }
    groups[0].activeId ||= groups[0].ids[0] || ''
    focusedId.value = selected || groups[0].id
    recentIds.value = (Array.isArray(session.recentIds) ? session.recentIds : [])
      .map((id) => ids.get(id))
      .filter(Boolean)
  }
  return {
    groups,
    focusedId,
    focused,
    recentIds,
    byId,
    visible,
    select,
    detach,
    dropEmptyGroups,
    open,
    keep,
    pin,
    split,
    setWidths,
    exportGroups,
    restore,
  }
}
