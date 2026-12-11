import { markRaw } from 'vue'
import { EditorState, Text, Transaction } from '@codemirror/state'
import { history, isolateHistory } from '@codemirror/commands'
import { pathKey, within } from './workspacePaths.js'

const cleanMessage = (error) =>
  String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
const docOf = (tab) => tab?.state?.doc ?? tab?.text
const tabFor = (tabs, path) => tabs.find((tab) => tab.path && pathKey(tab.path) === pathKey(path))
const statusFor = (message) => (message.startsWith('冲突') ? 'conflict' : 'failed')

function checkFile(tab, path, roots) {
  if (!roots.some((root) => within(path, root))) throw Error('冲突：文件已移出工作区。')
  if (tab?.conflict || tab?.missing || tab?.saving)
    throw Error('冲突：文件已变化、移除或正在保存，请重新预览。')
  if (tab?.readOnly) throw Error('失败：文件为只读或使用混合换行。')
}
function checkPreview(tab, file) {
  if (
    file.buffer !== Boolean(tab?.dirty) ||
    (file.buffer && (tab.id !== file.guard.id || docOf(tab) !== file.guard.doc)) ||
    (tab && file.guard.version && tab.version !== file.guard.version)
  )
    throw Error('冲突：预览后文档已变化，请重新预览。')
}
function siteFrom(hit) {
  return {
    line: hit.line,
    column: hit.column,
    matched: hit.matched,
    matchLength: hit.matchLength,
    matchHash: hit.matchHash,
    before: hit.before,
    after: hit.after,
  }
}
function inputFor(tab) {
  return {
    version: tab?.version,
    buffer: tab?.dirty ? docOf(tab).toString() : undefined,
  }
}

export async function prepareReplacement(request, tabs, roots) {
  const { query: text, replacement, caseSensitive, wholeWord, regex } = request
  const options = { text, replacement, caseSensitive, wholeWord, regex }
  const files = []
  for (const { path, matches } of request.files) {
    if (request.signal?.aborted) throw Error('预览已取消。')
    const tab = tabFor(tabs, path)
    try {
      checkFile(tab, path, roots)
      const buffer = Boolean(tab?.dirty)
      const guard = markRaw({
        id: tab?.id,
        doc: buffer ? docOf(tab) : undefined,
        version: tab?.version,
      })
      const sites = matches.map(siteFrom)
      const preview = await window.chert.previewReplace({
        ...options,
        ...inputFor(tab),
        path,
        sites,
      })
      const file = {
        path,
        buffer,
        guard,
        snapshot: preview.snapshot,
        matches: preview.edits.map((edit, index) => ({
          ...sites[index],
          source: sites[index],
          matched: edit.before,
          replacement: edit.after,
        })),
      }
      checkPreview(tabFor(tabs, path), file)
      files.push(file)
    } catch (error) {
      const message = cleanMessage(error)
      files.push({ path, matches: [], message, status: statusFor(message) })
    }
  }
  return { files, options }
}

export function editDocument(tab, changes, diskVersion, userEvent = 'input.replace') {
  const oldDoc = tab.state?.doc ?? Text.of(tab.text.split('\n'))
  const undoState =
    (tab.state ? tab.documentHistory : tab.pendingHistory) ??
    EditorState.create({
      doc: oldDoc,
      extensions: [history(), EditorState.allowMultipleSelections.of(true)],
    })
  const transaction = undoState.update({
    changes,
    annotations: [Transaction.userEvent.of(userEvent), isolateHistory.of('full')],
  })
  const newDoc = transaction.newDoc
  if (tab.state) {
    tab.documentHistory = markRaw(transaction.state)
    tab.historyGroup = null
    tab.state = markRaw(tab.state.update({ changes: transaction.changes }).state)
    for (const slot of tab.editors.values()) {
      if (slot.revision !== tab.fileRevision) continue
      const mapped = slot.state.update({
        changes: transaction.changes,
        annotations: Transaction.addToHistory.of(false),
      })
      slot.state = mapped.state
      slot.apply?.(mapped)
    }
  } else {
    tab.pendingHistory = markRaw(transaction.state)
    if (tab.baselineText == null) tab.baselineText = tab.text
    tab.text = newDoc.toString()
  }
  if (diskVersion) {
    tab.version = diskVersion
    if (tab.state) tab.baseline = markRaw(newDoc)
    else tab.baselineText = tab.text
    tab.failedAutoSave = null
    tab.dirty = false
  } else {
    tab.dirty = tab.state ? !newDoc.eq(tab.baseline) : tab.text !== tab.baselineText
  }
}

function updateDocument(tab, edits, diskVersion) {
  const changes = edits
    .map(({ from, to, after }) => ({ from, to, insert: after }))
    .sort((left, right) => left.from - right.from)
  editDocument(tab, changes, diskVersion)
}

export async function applyReplacement(preview, selections, tabs, roots, keep) {
  const files = preview.files
    .filter((file) => file.message)
    .map(({ path, status, message }) => ({
      path,
      status,
      message,
      count: 0,
    }))
  const byPath = new Map(preview.files.map((file) => [file.path, file]))
  for (const selected of selections) {
    const file = byPath.get(selected.path)
    const path = selected.path
    const tab = tabFor(tabs, path)
    let locked = false
    try {
      if (!file || file.message) throw Error(file?.message || '冲突：找不到此文件的预览。')
      checkFile(tab, path, roots)
      checkPreview(tab, file)
      const sites = selected.matches.map(({ index, replacement }) => {
        const match = file.matches[index]
        if (!match || typeof replacement !== 'string')
          throw Error('冲突：勾选项已失效，请重新预览。')
        return replacement === match.replacement
          ? { ...match.source }
          : { ...match.source, override: replacement }
      })
      if (!sites.length) continue
      const request = { ...preview.options, ...inputFor(tab), path, snapshot: file.snapshot, sites }
      if (tab) {
        tab.saving = true
        locked = true
      }
      const result = await window.chert.applyReplace(request)
      const current = tabFor(tabs, path)
      if (file.buffer) {
        checkPreview(current, file)
        updateDocument(current, result.edits)
        keep(current.id)
      } else if (current) {
        if (current.dirty) {
          current.conflict = true
          files.push({
            path,
            status: 'applied',
            count: result.edits.length,
            message: '磁盘已替换。应用期间新增的编辑已保留在标签中，请核对。',
          })
          continue
        }
        if (current.version !== result.version)
          updateDocument(current, result.edits, result.version)
      }
      files.push({ path, status: 'applied', count: result.edits.length, buffer: file.buffer })
    } catch (error) {
      const message = cleanMessage(error)
      files.push({ path, status: statusFor(message), count: 0, message })
    } finally {
      if (locked) tab.saving = false
    }
  }
  return { files }
}
