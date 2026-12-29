const separators = [',', '\t', ';', '|']
const blockSize = 4096
const maxColumns = 16384
const maxRows = 2 ** 21
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

function detectSeparator(text) {
  const totals = new Map(separators.map(separator => [separator, 0]))
  const line = new Set()
  let quoted = false
  for (let i = 0; i < Math.min(65536, text.length); i++) {
    const character = text[i]
    if (character === '"') quoted = !quoted
    if (quoted) continue
    if (character === '\n' || character === '\r') line.clear()
    if (totals.has(character) && !line.has(character)) {
      totals.set(character, totals.get(character) + 1)
      line.add(character)
    }
  }
  return separators.reduce((best, next) => totals.get(next) > totals.get(best) ? next : best)
}

function record(text, start, separator, visit) {
  let position = start, columns = 0, lines = 1
  while (true) {
    if (columns >= maxColumns) throw Error('单行超过 16,384 列，请查看原文。')
    const quoted = text[position] === '"'
    const begin = quoted ? ++position : position
    let end
    if (quoted) {
      while (true) {
        if (position >= text.length) throw Error('引号没有闭合。')
        const character = text[position++]
        if (character === '\n' || (character === '\r' && text[position] !== '\n')) lines++
        if (character !== '"') continue
        if (text[position] !== '"') break
        position++
      }
      end = position - 1
      while (text[position] === ' ' || (separator !== '\t' && text[position] === '\t')) position++
      if (position < text.length && ![separator, '\r', '\n'].includes(text[position]))
        throw Error('结束引号后缺少分隔符。')
    } else {
      while (position < text.length && text[position] !== separator &&
        text[position] !== '\n' && text[position] !== '\r') position++
      end = position
    }
    if (visit && visit(columns, begin, end, quoted) === false) return
    columns++
    if (text[position] !== separator) break
    position++
  }
  if (text[position] === '\r') position++
  if (text[position] === '\n') position++
  return { next: position, columns, lines }
}

function widthOf(text) {
  let width = 0
  for (const character of text) {
    width += character.codePointAt(0) > 255 ? 1.8 : 1
    if (width > 38) break
  }
  return width
}

export class DelimitedTable {
  constructor(text, separator) {
    this.text = text
    this.separator = separator || detectSeparator(text)
    this.blocks = []
    this.count = 0
    this.columns = 0
    this.header = -1
    this.headers = []
    let line = 1
    // Store only the start offset and original line of each logical record. Quoted fields may span lines.
    for (let offset = 0; offset < text.length;) {
      if (this.count === maxRows) throw Error('表格行数超过预览上限，请查看原文。')
      const index = this.count % blockSize * 2
      if (index === 0) this.blocks.push(new Uint32Array(blockSize * 2))
      const block = this.blocks.at(-1)
      block[index] = offset
      block[index + 1] = line
      try {
        const parsed = record(text, offset, this.separator)
        this.columns = Math.max(this.columns, parsed.columns)
        this.count++
        line += parsed.lines
        offset = parsed.next
      } catch (error) {
        throw Error('第 ' + line + ' 行，' + error.message)
      }
    }
    this.lines = line - 1
    this.detectHeaders()
  }

  line(index) {
    return this.blocks[Math.floor(index / blockSize)][index % blockSize * 2 + 1]
  }

  fields(index, visit) {
    const start = this.blocks[Math.floor(index / blockSize)][index % blockSize * 2]
    record(this.text, start, this.separator, visit)
  }

  value(begin, end, quoted) {
    const value = this.text.slice(begin, end)
    return quoted ? value.replaceAll('""', '"') : value
  }

  cell(index, column) {
    let result = ''
    this.fields(index, (current, begin, end, quoted) => {
      if (current !== column) return
      result = this.value(begin, end, quoted)
      return false
    })
    return result
  }

  cells(index, from, to, limit) {
    const values = []
    this.fields(index, (column, begin, end, quoted) => {
      if (column >= from) {
        const value = this.value(begin, Math.min(end, begin + limit * 2 + 2), quoted)
        values.push(value.length > limit ? value.slice(0, limit) + '…' : value)
      }
      return column + 1 < to
    })
    return values
  }

  detectHeaders() {
    if (!this.count) return
    const first = this.cells(0, 0, 64, 80)
    this.header = this.count > 1 && first.some(value => value.trim()) &&
      !first.some(value => numberPattern.test(value.trim())) ? 0 : -1

    // Some log exporters put metadata and several alternative layouts before a single data set.
    if (first.length >= this.columns || this.columns < 4) return
    for (let index = 1; index < Math.min(512, this.count - 2); index++) {
      const previous = this.cells(index - 1, 0, 2, 8)
      if (previous.length !== 1 || previous[0] !== '') continue
      const base = this.cells(index, 0, 64, 80)
      if (base.length < 4 || base.length <= first.length || !base[0] || numberPattern.test(base[0])) continue
      const choices = [base]
      let position = index + 1
      while (position < this.count && choices.length <= 8) {
        const next = this.cells(position, 0, 64, 80)
        if (next.length !== base.length || !base.slice(0, 3).every((name, i) => next[i] === name)) break
        choices.push(next)
        position++
      }
      const distinct = base.findIndex((name, i) => choices.some(row => row[i] !== name))
      if (distinct < 0 || choices.length > 8 || position >= this.count ||
          !numberPattern.test(this.cell(position, 0).trim())) continue
      this.headers = choices.map((row, i) => ({
        value: String(index + i), label: '第 ' + this.line(index + i) + ' 行', detail: row[distinct],
      }))
      this.header = index
      this.dataStart = position
      return
    }
  }

  describe(header) {
    if (header === -1 || (this.count && header === 0) || this.headers.some(item => Number(item.value) === header))
      this.header = header
    this.start = this.header > 0 ? this.dataStart : this.header + 1
    const labels = this.header < 0 ? [] : this.cells(this.header, 0, this.columns, 128)
    const widths = Array.from({ length: this.columns }, (_, i) => widthOf(labels[i] || '') + 2)
    const numeric = Array(this.columns).fill(null)
    for (let index = this.start; index < Math.min(this.count, this.start + 64); index++) {
      const values = this.cells(index, 0, this.columns, 48)
      for (const [column, value] of values.entries()) {
        widths[column] = Math.max(widths[column], widthOf(value))
        if (value) numeric[column] = numeric[column] !== false && numberPattern.test(value.trim())
      }
    }
    return { labels, widths, numeric, separator: this.separator, header: this.header,
      headers: this.headers, columns: this.columns, total: this.count - this.start }
  }

  matches(index, filter, column) {
    let found = false
    this.fields(index, (current, begin, end, quoted) => {
      if (column >= 0 && column !== current) return
      found = this.value(begin, end, quoted).toLowerCase().includes(filter)
      if (found || column >= 0) return false
    })
    return found
  }

  view({ filter = '', column = -1, sort = -1, direction = 1 } = {}) {
    this.order = null
    const total = this.count - this.start
    if (!filter && sort < 0) return total
    const needle = filter.toLowerCase()
    const indices = new Uint32Array(total)
    let size = 0
    for (let index = this.start; index < this.count; index++) {
      if (!needle || this.matches(index, needle, column)) indices[size++] = index
    }
    const matches = indices.subarray(0, size)
    if (sort < 0 || size <= 1) {
      this.order = size * 2 < total ? matches.slice() : matches
      return size
    }
    // Keep keys dense even when the filter matches a few rows far apart in the original file.
    const keys = this.sortKeys(matches, sort)
    const order = size === total ? indices : new Uint32Array(size)
    for (let position = 0; position < size; position++) order[position] = position
    if (keys instanceof Float64Array) {
      order.sort((a, b) => {
        const left = keys[a], right = keys[b]
        if (Number.isNaN(left)) return Number(!Number.isNaN(right))
        if (Number.isNaN(right)) return -1
        return direction * (left - right)
      })
    } else {
      const compare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare
      order.sort((a, b) => {
        const left = keys[a], right = keys[b]
        if (!left || !right) return Number(!left) - Number(!right)
        return direction * compare(left, right)
      })
    }
    for (let position = 0; position < size; position++)
      order[position] = size === total ? order[position] + this.start : matches[order[position]]
    this.order = order
    return size
  }

  sortKeys(rows, column) {
    const numbers = new Float64Array(rows.length)
    for (let position = 0; position < rows.length; position++) {
      const key = this.cell(rows[position], column).trim()
      const value = key ? Number(key) : NaN
      if (key && (!numberPattern.test(key) || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER))
        return Array.from(rows, index => this.cell(index, column).trim())
      numbers[position] = value
    }
    return numbers
  }

  page({ top, bottom, left, right }) {
    const rows = []
    const end = Math.min(bottom, this.order?.length ?? this.count - this.start)
    for (let row = top; row < end; row++) {
      const index = this.order ? this.order[row] : this.start + row
      rows.push({ index, line: this.line(index), values: this.cells(index, left, right, 256) })
    }
    return rows
  }

  locate(line) {
    if (!Number.isInteger(line) || line < 1 || line > this.lines) throw Error('请输入有效的原文行号。')
    let low = 0, high = this.count
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.line(middle) <= line) low = middle + 1
      else high = middle
    }
    const row = this.order ? this.order.indexOf(low - 1) : low - 1 - this.start
    if (row < 0) throw Error('该行不在当前表格中。')
    return row
  }
}

if (typeof self !== 'undefined' && !self.document) {
  let table
  self.onmessage = ({ data: request }) => {
    const { id, action } = request
    try {
      let result
      if (action === 'open') table = new DelimitedTable(request.text, request.separator)
      if (action === 'open' || action === 'header') result = table.describe(request.header)
      else if (action === 'view') result = table.view(request)
      else if (action === 'page') result = table.page(request)
      else if (action === 'cell') result = table.cell(request.index, request.column)
      else if (action === 'locate') result = table.locate(request.line)
      self.postMessage({ id, result })
    } catch (error) {
      self.postMessage({ id, error: error.message })
    }
  }
}
