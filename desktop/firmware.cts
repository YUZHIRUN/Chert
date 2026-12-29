import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, relative } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'

const chunkSize = 256 * 1024
const addressLimit = 2 ** 32
const checkpoint = 128
type Span = { start: number; end: number }
type Extent = Span & { offset: number; line: number }
type Issue = { line: number; message: string }
type Request = { action: string; offset?: number; count?: number; address?: number; pattern?: number[]; backwards?: boolean; base?: number; side?: string }

function formatOf(path: string) {
  const extension = extname(path).slice(1).toLowerCase()
  if (extension === 'bin') return 'BIN'
  if (extension === 'hex' || extension === 'ihex') return 'HEX'
  if (/^(s19|s28|s37|srec|s1|s2|s3|mot)$/.test(extension)) return 'SREC'
  throw Error('请选择 BIN、Intel HEX 或 S-Record 文件。')
}

function firstAfter(spans: Span[], address: number) {
  let low = 0, high = spans.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (spans[middle].end <= address) low = middle + 1
    else high = middle
  }
  return low
}

function rawRead(file: number, offset: number, count: number) {
  const bytes = Buffer.allocUnsafe(count)
  for (let used = 0; used < count;) {
    const read = readSync(file, bytes, used, count - used, offset + used)
    if (!read) throw Error('读取不完整，请重新加载固件。')
    used += read
  }
  return bytes
}

function stamp(info: ReturnType<typeof statSync>) {
  return info && [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')
}

export class Firmware {
  readonly format
  private readonly file: number
  private readonly version
  private readonly size
  private readonly pages: Buffer[] = []
  private readonly records: Extent[] = []
  private readonly offsets: number[] = []
  private high = 0
  private finished = false
  private dataCount = 0
  private declaredCount?: number
  readonly spans: Span[] = []
  lines = 0
  length = 0
  problem?: Issue

  constructor(readonly path: string) {
    this.format = formatOf(path)
    if (relative(path, realpathSync.native(path)) !== '') throw Error('固件路径已变化，请重新打开。')
    this.file = openSync(path, 'r')
    try {
      const info = fstatSync(this.file)
      if (!info.isFile()) throw Error('请选择普通固件文件。')
      this.size = info.size
      this.version = stamp(info)
      if (this.format === 'BIN') {
        if (this.size > addressLimit) throw Error('BIN 文件超过 4 GiB。')
        this.length = this.size
        if (this.length) this.spans.push({ start: 0, end: this.length })
      } else {
        if (this.size > 128 * 1024 * 1024) throw Error('记录文件超过 128 MiB。')
        this.index()
      }
      this.check()
    } catch (error) {
      this.close()
      throw error
    }
  }

  check() {
    if (stamp(statSync(this.path, { throwIfNoEntry: false })) !== this.version)
      throw Error(basename(this.path) + ' 已变化，请重新加载。')
  }

  close() { closeSync(this.file) }

  private add(start: number, data: Buffer) {
    if (!data.length) return
    if (start + data.length > addressLimit) throw Error('地址超出 32 位范围')
    const previous = this.records.at(-1)
    if (previous?.end === start) previous.end += data.length
    else {
      if (this.records.length >= 131072) throw Error('不连续记录过多')
      this.records.push({ start, end: start + data.length, offset: this.length, line: this.lines })
    }
    for (let i = 0; i < data.length;) {
      const offset = this.length % chunkSize
      if (!offset) this.pages.push(Buffer.allocUnsafe(chunkSize))
      const copied = data.copy(this.pages[this.pages.length - 1], offset, i)
      i += copied
      this.length += copied
    }
  }

  private parse(text: string) {
    if (this.finished) throw Error('结束记录后仍有数据')
    const intel = this.format === 'HEX'
    if (intel ? !/^:(?:[a-f\d]{2}){5,260}$/i.test(text) : !/^S[0-9](?:[a-f\d]{2}){4,256}$/i.test(text))
      throw Error(intel ? 'Intel HEX 记录格式无效' : 'S-Record 记录格式无效')
    const bytes = Buffer.from(text.slice(intel ? 1 : 2), 'hex')
    if (bytes.length !== bytes[0] + (intel ? 5 : 1)) throw Error('记录长度与字节计数不符')
    let sum = 0
    for (const value of bytes) sum += value
    if ((sum & 255) !== (intel ? 0 : 255)) throw Error('记录校验和错误')
    if (intel) {
      const address = bytes.readUInt16BE(1), kind = bytes[3]
      if (kind === 0) return this.add(this.high + address, bytes.subarray(4, -1))
      if (address !== 0 || [0, 0, 2, 4, 2, 4][kind] !== bytes[0]) throw Error('记录类型、地址或长度无效')
      if (kind === 1) this.finished = true
      if (kind === 2 || kind === 4) this.high = bytes.readUInt16BE(4) * (kind === 2 ? 16 : 65536)
      return
    }
    const type = Number(text[1])
    const width = [2, 2, 3, 4, 0, 2, 3, 4, 3, 2][type]
    if (!width || bytes[0] < width + 1) throw Error('S-Record 类型或地址长度无效')
    const address = bytes.readUIntBE(1, width)
    if (type === 0) return
    if (type <= 3) {
      this.dataCount++
      this.add(address, bytes.subarray(1 + width, -1))
    } else {
      if (bytes[0] !== width + 1) throw Error('计数或结束记录含多余数据')
      if (type <= 6) {
        if (address !== this.dataCount) throw Error('S-Record 数据记录数不符')
        this.declaredCount = address
      } else this.finished = true
    }
  }

  private index() {
    let carry = Buffer.alloc(0)
    const accept = (line: Buffer, position: number) => {
      if (!(this.lines % checkpoint)) this.offsets.push(position)
      this.lines++
      if (this.problem) return
      const text = line.toString('utf8').trim()
      if (!text) return
      try { this.parse(text) }
      catch (error) {
        this.problem = { line: this.lines, message: (error as Error).message }
      }
    }
    for (let offset = 0; offset < this.size; offset += chunkSize) {
      const data = rawRead(this.file, offset, Math.min(chunkSize, this.size - offset))
      const base = offset - carry.length
      const block = carry.length ? Buffer.concat([carry, data]) : data
      let start = 0, newline: number
      while ((newline = block.indexOf(10, start)) !== -1) {
        if (newline - start > 1024) throw Error('固件记录过长，请检查文件格式。')
        accept(block.subarray(start, newline), base + start)
        start = newline + 1
      }
      carry = block.subarray(start)
      if (carry.length > 1024) throw Error('固件记录过长，请检查文件格式。')
    }
    if (carry.length) accept(carry, this.size - carry.length)
    if (!this.finished) this.problem ??= { line: Math.max(1, this.lines), message: '缺少结束记录' }
    if (this.declaredCount !== undefined && this.declaredCount !== this.dataCount)
      this.problem ??= { line: this.lines, message: 'S-Record 数据记录数不符' }
    this.records.sort((a, b) => a.start - b.start)
    for (const { start, end, line } of this.records) {
      const previous = this.spans.at(-1)
      if (previous && start < previous.end) {
        this.problem ??= { line, message: '数据地址重叠' }
        break
      }
      if (previous?.end === start) previous.end = end
      else this.spans.push({ start, end })
    }
    if (this.problem) {
      this.length = this.records.length = this.pages.length = this.spans.length = 0
    }
  }

  source(offset: number, count: number) {
    if (!this.lines || offset >= this.lines) return []
    const block = Math.floor(offset / checkpoint)
    const start = this.offsets[block]
    const end = this.offsets[Math.ceil((offset + count) / checkpoint)] ?? this.size
    const skip = offset % checkpoint
    return rawRead(this.file, start, end - start).toString('utf8').split(/\r?\n/).slice(skip, skip + Math.min(count, this.lines - offset))
  }

  // Callers split reads at real address gaps. A record boundary need not be a search boundary.
  read(start: number, count: number): Buffer {
    if (this.format === 'BIN') return rawRead(this.file, start, count)
    const result = Buffer.allocUnsafe(count)
    let index = firstAfter(this.records, start)
    for (let copied = 0; copied < count;) {
      const record = this.records[index]
      if (!record || record.start > start) throw Error('地址不在数据范围内。')
      const offset = record.offset + start - record.start
      const size = Math.min(count - copied, record.end - start, chunkSize - offset % chunkSize)
      const page = this.pages[Math.floor(offset / chunkSize)]
      page.copy(result, copied, offset % chunkSize, offset % chunkSize + size)
      copied += size
      start += size
      if (start === record.end) index++
    }
    return result
  }

  find(pattern: Buffer, from: number, backwards: boolean) {
    for (let i = 0; i < this.spans.length; i++) {
      const { start, end } = this.spans[backwards ? this.spans.length - i - 1 : i]
      const limit = end - pattern.length + 1
      let lo = backwards ? start : Math.max(start, from)
      let hi = backwards ? Math.min(limit, from + 1) : limit
      while (lo < hi) {
        const first = backwards ? Math.max(lo, hi - chunkSize) : lo
        const last = backwards ? hi : Math.min(hi, lo + chunkSize)
        const bytes = this.read(first, last - first + pattern.length - 1)
        const index = backwards ? bytes.lastIndexOf(pattern) : bytes.indexOf(pattern)
        if (index >= 0) return first + index
        if (backwards) hi = first
        else lo = last
      }
    }
  }
}

type Piece = Span & { sides: number }
type GridRange = Span & { row: number }

function addressOf(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= addressLimit)
    throw Error('请输入有效的 32 位地址。')
  return value
}

export class Grid {
  private readonly pieces: Piece[] = []
  readonly ranges: GridRange[] = []
  readonly leftBase: number
  readonly rightBase: number
  readonly rows: number
  readonly changes = { different: 0, missing: 0, extra: 0, first: -1 }

  constructor(readonly left: Firmware, readonly right?: Firmware, base?: number) {
    this.leftBase = left.format === 'BIN' && right && right.format !== 'BIN' ? base ?? right.spans[0]?.start ?? 0 : 0
    this.rightBase = right?.format === 'BIN' ? base ?? left.spans[0]?.start ?? 0 : 0
    const edges: { at: number, side: number }[] = []
    function collect(file: Firmware, shift: number, side: number) {
      for (const span of file.spans) {
        if (span.end + shift > addressLimit) throw Error('映射后的数据超过 32 位地址范围。')
        edges.push({ at: span.start + shift, side }, { at: span.end + shift, side })
      }
    }
    collect(left, this.leftBase, 1)
    if (right) collect(right, this.rightBase, 2)
    edges.sort((a, b) => a.at - b.at)
    let previous = 0, sides = 0, rows = 0
    for (const { at, side } of edges) {
      if (sides && at !== previous) {
        const piece = { start: previous, end: at, sides }
        this.pieces.push(piece)
        if (right) this.countChanges(piece)
        // Only allocate rows for mapped addresses even if regions are gigabytes apart.
        const start = Math.floor(previous / 16) * 16
        const end = Math.ceil(at / 16) * 16
        const last = this.ranges.at(-1)
        if (last && start <= last.end) {
          rows += (end - last.end) / 16
          last.end = end
        } else {
          this.ranges.push({ start, end, row: rows })
          rows += (end - start) / 16
        }
      }
      sides ^= side
      previous = at
    }
    this.rows = rows
  }

  private countChanges({ start, end, sides }: Piece) {
    if (sides !== 3) {
      if (this.changes.first < 0) this.changes.first = start
      this.changes[sides === 1 ? 'missing' : 'extra'] += end - start
      return
    }
    for (let offset = start; offset < end; offset += chunkSize) {
      const size = Math.min(chunkSize, end - offset)
      const a = this.left.read(offset - this.leftBase, size)
      const b = this.right!.read(offset - this.rightBase, size)
      if (a.equals(b)) continue
      for (let i = 0; i < size; i++) {
        if (a[i] === b[i]) continue
        if (this.changes.first < 0) this.changes.first = offset + i
        this.changes.different++
      }
    }
  }

  private nextChange(from: number, backwards: boolean) {
    for (let index = 0; index < this.pieces.length; index++) {
      const { start, end, sides } = this.pieces[backwards ? this.pieces.length - index - 1 : index]
      let lo = backwards ? start : Math.max(start, from)
      let hi = backwards ? Math.min(end, from + 1) : end
      while (lo < hi) {
        if (sides !== 3) return backwards ? hi - 1 : lo
        const first = backwards ? Math.max(lo, hi - chunkSize) : lo
        const last = backwards ? hi : Math.min(hi, lo + chunkSize)
        const a = this.left.read(first - this.leftBase, last - first)
        const b = this.right!.read(first - this.rightBase, last - first)
        if (!a.equals(b)) {
          for (let i = 0; i < a.length; i++) {
            const index = backwards ? a.length - 1 - i : i
            if (a[index] !== b[index]) return first + index
          }
        }
        if (backwards) hi = first
        else lo = last
      }
    }
  }

  locate(address: number) {
    const piece = this.pieces[firstAfter(this.pieces, address)]
    if (!piece || piece.start > address) throw Error('该地址没有数据。')
    const range = this.ranges[firstAfter(this.ranges, address)]
    return { address, row: range.row + Math.floor((address - range.start) / 16), ...(piece.sides === 2 ? { side: 'right' } : {}) }
  }

  copy(request: Request) {
    const right = request.side === 'right'
    const image = right ? this.right : this.left
    if (!image) throw Error('请先选择对比文件。')
    const start = addressOf(request.address) - (right ? this.rightBase : this.leftBase)
    const count = addressOf(request.count)
    if (!count || count > 65536) throw Error('一次可复制 1 字节到 64 KiB。')
    const span = image.spans[firstAfter(image.spans, start)]
    if (!span || span.start > start || start + count > span.end)
      throw Error('选区内有未映射地址，请选择连续字节。')
    return image.read(start, count).toString('hex').toUpperCase().match(/../g)?.join(' ')
  }

  search(request: Request) {
    const backwards = !!request.backwards
    const edge = backwards ? addressLimit - 1 : 0
    const from = request.address === undefined ? edge : addressOf(request.address) + (backwards ? -1 : 1)
    let found: number | undefined
    if (request.action === 'difference') {
      if (!this.right || this.changes.first < 0) throw Error('没有差异。')
      found = this.nextChange(from, backwards) ?? this.nextChange(edge, backwards)
    } else {
      const input = request.pattern
      if (!Array.isArray(input) || !input.length || input.length > 256 ||
          input.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw Error('请输入 1 至 256 个字节。')
      const pattern = Buffer.from(input)
      const result = this.left.find(pattern, from - this.leftBase, backwards) ??
        (from === edge ? undefined : this.left.find(pattern, edge - this.leftBase, backwards))
      if (result !== undefined) found = result + this.leftBase
    }
    if (found === undefined) throw Error('未找到匹配的字节。')
    return this.locate(found)
  }

  page(offset: number, count: number) {
    const rows = []
    let low = 0, high = this.ranges.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.ranges[middle].row <= offset) low = middle + 1
      else high = middle
    }
    for (let i = Math.max(0, low - 1); i < this.ranges.length && rows.length < count; i++) {
      const range = this.ranges[i]
      const start = range.start + Math.max(0, offset - range.row) * 16
      const end = Math.min(range.end, start + (count - rows.length) * 16)
      if (start >= end) continue
      const left = new Array<number>(end - start).fill(-1)
      const right = this.right ? new Array<number>(end - start).fill(-1) : undefined
      for (let j = firstAfter(this.pieces, start); j < this.pieces.length; j++) {
        const piece = this.pieces[j]
        if (piece.start >= end) break
        const address = Math.max(start, piece.start)
        const length = Math.min(piece.end, end) - address
        const write = (target: number[], bytes: Buffer) => {
          for (let k = 0; k < length; k++) target[address - start + k] = bytes[k]
        }
        if (piece.sides & 1) write(left, this.left.read(address - this.leftBase, length))
        if (right && this.right && piece.sides & 2) write(right, this.right.read(address - this.rightBase, length))
      }
      for (let address = start; address < end; address += 16) {
        const index = address - start
        rows.push({ address, gap: i > 0 && address === range.start,
          left: left.slice(index, index + 16), right: right?.slice(index, index + 16) })
      }
    }
    return rows
  }

  describe() {
    const info = (file: Firmware, base: number) => ({
      name: basename(file.path), format: file.format, length: file.length, lines: file.lines, base,
      sections: file.spans.length, start: (file.spans[0]?.start ?? 0) + base,
      end: (file.spans.at(-1)?.end ?? 0) + base, problem: file.problem,
    })
    return { rows: this.rows, left: info(this.left, this.leftBase),
      right: this.right && info(this.right, this.rightBase), changes: this.right && this.changes }
  }
}

function serve(port: NonNullable<typeof parentPort>, path: string) {
  let grid: Grid
  port.on('message', ({ id, request, comparison }: { id: number; request: Request; comparison?: string }) => {
    function run() {
      if (request.action === 'open') {
        grid = new Grid(new Firmware(path))
        return grid.describe()
      }
      grid.left.check()
      if (request.action === 'clear') {
        grid.right?.close()
        grid = new Grid(grid.left)
        return grid.describe()
      }
      if (request.action === 'compare' && comparison && !grid.left.problem) {
        const other = new Firmware(comparison)
        try {
          if (other.problem) throw Error('对比文件第 ' + other.problem.line + ' 行，' + other.problem.message)
          const next = new Grid(grid.left, other)
          other.check()
          grid.left.check()
          grid.right?.close()
          grid = next
          return grid.describe()
        } catch (error) {
          other.close()
          throw error
        }
      }
      grid.right?.check()
      if (request.action === 'base' && grid.right) {
        grid = new Grid(grid.left, grid.right, addressOf(request.base))
        return grid.describe()
      }
      if (request.action === 'page' || request.action === 'source') {
        const offset = addressOf(request.offset), count = addressOf(request.count)
        if (count > 256) throw Error('请求的行数过多。')
        return request.action === 'source' ? grid.left.source(offset, count) : grid.page(offset, count)
      }
      if (request.action === 'copy') return grid.copy(request)
      if (request.action === 'locate') return grid.locate(addressOf(request.address))
      if (request.action === 'find' || request.action === 'difference') return grid.search(request)
      throw Error('未知的固件操作。')
    }
    try {
      const result = run()
      grid.left.check()
      grid.right?.check()
      port.postMessage({ id, result })
    } catch (error) {
      port.postMessage({ id, error: (error as Error).message })
    }
  })
}

if (parentPort && workerData?.firmware) serve(parentPort, workerData.firmware)
