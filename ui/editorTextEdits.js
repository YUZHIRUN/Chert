export function offsetAt(doc, position) {
  if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.character) ||
      position.line < 0 || position.line >= doc.lines || position.character < 0) return undefined
  const line = doc.line(position.line + 1)
  return position.character <= line.length ? line.from + position.character : undefined
}

export function checkedTextEdits(doc, edits) {
  if (!Array.isArray(edits)) throw Error('语言服务返回了无效的文本编辑。')
  const changes = edits.map(({ range, newText }) => {
    const from = offsetAt(doc, range?.start)
    const to = offsetAt(doc, range?.end)
    if (from === undefined || to === undefined || to < from || typeof newText !== 'string')
      throw Error('语言服务返回的编辑位置与当前文档不匹配。')
    return { from, to, insert: newText.replaceAll('\r\n', '\n') }
  }).sort((left, right) => left.from - right.from || left.to - right.to)
  let end = 0
  for (const change of changes) {
    if (change.from < end) throw Error('语言服务返回了互相重叠的编辑。')
    end = change.to
  }
  return changes.filter(({ from, to, insert }) => doc.sliceString(from, to) !== insert)
}
