const imageFormats = [
  ['image/png', [137,80,78,71,13,10,26,10]],
  ['image/jpeg', [255,216,255]],
  ['image/gif', [71,73,70,56]],
  ['image/webp', [82,73,70,70]],
]
const megabyte = 1024 * 1024

export async function gitReference({ left, right }, path) {
  if ([left, right].some(side => side.exists && typeof side.text !== 'string'))
    throw Error('只支持引用文本差异。')
  const [{ Chunk }, { Text }] = await Promise.all([import('@codemirror/merge'), import('@codemirror/state')])
  const [before, after] = [left, right].map(side => Text.of((side.text ?? '').replaceAll('\r\n', '\n').split('\n')))
  const chunks = Chunk.build(before, after, { scanLimit: 5000, timeout: 150 })
  if (!chunks.length) throw Error('没有可引用的文本差异。')
  let text = '--- ' + (left.exists ? 'a/' + (left.path || path) : '/dev/null') +
    '\n+++ ' + (right.exists ? 'b/' + (right.path || path) : '/dev/null') + '\n'
  function range(document, from, to, sign) {
    const start = document.lineAt(from).number
    const last = document.lines - (document.line(document.lines).length === 0 ? 1 : 0)
    const end = Math.min(last, document.lineAt(Math.min(document.length, Math.max(0, to - 1))).number)
    const count = from === to ? 0 : Math.max(0, end - start + 1)
    let content = ''
    for (let line = start; line < start + count; line++) {
      content += sign + document.line(line).text + '\n'
      if (line === document.lines) content += '\\ No newline at end of file\n'
      if (content.length > 24000) throw Error('差异过长，请改用代码选区。')
    }
    return { label: sign + (count ? start : start - 1) + ',' + count, content }
  }
  for (const chunk of chunks) {
    const removed = range(before, chunk.fromA, chunk.toA, '-')
    const added = range(after, chunk.fromB, chunk.toB, '+')
    text += '@@ ' + removed.label + ' ' + added.label + ' @@\n' + removed.content + added.content
    if (text.length > 24000) throw Error('差异过长，请改用代码选区。')
  }
  return text
}

export function projectSelection(root, path, doc, from, to) {
  const first = doc.lineAt(from), last = doc.lineAt(to)
  const name = path.slice(root.length).replace(/^[\\/]+/, '').replaceAll('\\', '/')
  return {
    name: name + '#L' + first.number + '-L' + doc.lineAt(to - 1).number,
    inline:true, text:doc.sliceString(from,to),
    source: { path, start:first.number, end:last.number, column:from-first.from, tail:last.to-to,
      left:doc.sliceString(Math.max(first.from,from-24),from), right:doc.sliceString(to,Math.min(last.to,to+24)) },
  }
}

function selectedText(doc, source) {
  if (!source.start) return doc.length <= 24000 ? doc.toString().replace(/\r\n?/g,'\n') : ''
  if (doc.lines < source.end) return ''
  const first = doc.line(source.start), last = doc.line(source.end)
  const from = first.from + source.column, to = last.to - source.tail
  if (from > first.to || to < last.from || to <= from || to-from > 24000) return ''
  // A shifted boundary can include unrelated code, even on the same line.
  if (doc.sliceString(from-source.left.length,from) !== source.left ||
      doc.sliceString(to,to+source.right.length) !== source.right) return ''
  return doc.sliceString(from,to)
}

async function referenceDiff(before, after, name) {
  try {
    const patch = await gitReference({left:{exists:true,text:before}, right:{exists:true,text:after}},name)
    return patch.split('\n').slice(2).filter(line => /^[+-]/.test(line)).join('\n')
  } catch {
    return '原引用\n' + before + '\n当前内容\n' + after
  }
}

export async function changedReferences(items, openDocument, read) {
  const changes = []
  const paths = new Set(items.map(item => item?.source?.path).filter(Boolean))
  for (const path of paths) {
    const selection = items.some(item => item?.source?.path === path && item.source.start)
    let doc
    try {
      let tab = openDocument(path)
      if (!tab?.dirty && !tab?.missing) {
        const bytes = await read(path)
        doc = !selection && bytes.byteLength > 96000 ? '' :
          decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),path)
        tab = openDocument(path)
      }
      if (tab?.dirty) doc = tab.state?.doc ?? tab.text
      else if (tab?.missing) doc = undefined
      if (selection && typeof doc === 'string') {
        const { Text } = await import('@codemirror/state')
        doc = Text.of(doc.split(/\r\n?|\n/))
      }
    } catch {
      // The file can disappear or become unreadable while a message is queued.
      doc = undefined
    }
    for (const [index,item] of items.entries()) {
      if (item?.source?.path !== path) continue
      const latest = doc != null ? selectedText(doc,item.source) : ''
      const original = item.text.replace(/\r\n?/g,'\n')
      if (latest === original) continue
      const reason = doc == null ? '文件无法读取' : item.source.start ? '请重新选择代码' : '文件为空或过长'
      changes.push({ index, name:item.name, latest,
        reason:latest ? '' : reason, diff:latest ? await referenceDiff(original,latest,item.name) : '' })
    }
  }
  return changes
}

export function referenceLabel(name) {
  return name.split('/').at(-1).replace(/#L(\d+)-L(\d+)$/, (_,start,end) =>
    ':' + start + (start === end ? '' : '–' + end))
}

export function messageParts(turn) {
  const parts = []
  const files = []
  let position = 0
  const names = turn.attachments || (turn.attachment ? [turn.attachment] : [])
  names.forEach((name,index) => {
    const offset = turn.offsets?.[index]
    if (!Number.isInteger(offset) || offset < position || offset > turn.input.length) {
      files.push({ name, label:name, index })
      return
    }
    if (offset > position) parts.push({ text:turn.input.slice(position,offset) })
    parts.push({ name, label:referenceLabel(name), inline:true })
    position = offset
  })
  if (position < turn.input.length) parts.push({ text:turn.input.slice(position) })
  return parts.concat(files)
}

export function checkAttachments(items, message = '') {
  if (items.length > 8) throw Error('每条消息最多添加 8 个附件。')
  let size = 0
  let length = message.length
  for (const item of items) {
    if (item.data) size += item.data.length * 3 / 4 - (item.data.endsWith('==') ? 2 : item.data.endsWith('=') ? 1 : 0)
    else if (!item.text || item.text.length > 24000 || item.text.includes('\0'))
      throw Error(item.name + ' 为空、过长或非文本，请改用选区。')
    length += item.name.length + (item.text?.length || 0) + 14
  }
  if (size > 8 * megabyte) throw Error('图片合计不能超过 8 MB。')
  if (length > 32768) throw Error('消息和附件文字合计超过 32768 个字符。')
}

function decode(bytes, name) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8'
  let text
  try { text = new TextDecoder(encoding, {fatal:true}).decode(bytes) }
  catch {
    try { text = new TextDecoder('gb18030', {fatal:true}).decode(bytes) }
    catch { throw Error(name + ' 编码不支持，请使用 UTF-8 文本。') }
  }
  if (/[\x00-\x08\x0e-\x1f]/.test(text)) throw Error('无法读取二进制文件 ' + name)
  return text
}

export async function readAttachments(files, api, slots) {
  if (files.length > slots) throw Error('每条消息最多添加 8 个附件。')
  const items = []
  for (const file of files) {
    const name = file.name || '粘贴的图片'
    if (!file.size || file.size > 8 * megabyte) throw Error(name + ' 为空或超过 8 MB。')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const format = imageFormats.find(([,signature]) => signature.every((value,index) => bytes[index] === value))
    if (format && (format[0] !== 'image/webp' || String.fromCharCode(...bytes.subarray(8,12)) === 'WEBP')) {
      const image = await createImageBitmap(file, {resizeWidth:1,resizeHeight:1}).catch(() => null)
      if (!image) throw Error('无法读取图片 ' + name)
      image.close()
      items.push({ name, mimeType:format[0], data:bytes.toBase64() })
    } else if (/\.(pdf|docx|xlsx|pptx)$/i.test(name)) {
      const result = await api('document', { format:name.split('.').at(-1).toLowerCase(), data:bytes.toBase64(), slots:slots - items.length })
      if (result.pages) result.pages.forEach((data, index) => items.push({ name:name + ' · 第 ' + (index+1) + ' 页', mimeType:'image/png', data }))
      else items.push({ name, text:result.text })
    } else {
      if (file.type.startsWith('image/') && !/\.svg$/i.test(name)) throw Error('图片支持 PNG、JPEG、GIF 和 WebP。')
      if (file.size > 96000) throw Error(name + ' 过长，请改用选区。')
      items.push({ name, text:decode(bytes, name) })
    }
    if (items.length > slots) throw Error('附件数量超限，请减少附件或 PDF 页数。')
    checkAttachments(items)
  }
  return items
}
