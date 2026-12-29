import { shallowReactive } from 'vue'
import { getDocument, PDFDataRangeTransport, PDFWorker, PasswordResponses } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

const sessions = new WeakMap()
const chunkSize = 128 * 1024

function loadError(error) {
  if (error.name === 'InvalidPDFException') return '文件损坏或不是有效的 PDF。'
  return error.message?.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || '无法读取 PDF。'
}

function start(path) {
  const session = shallowReactive({ document: null, error: '', password: null, owners: 0 })
  let port, worker, task, closed = false
  session.close = () => {
    if (closed) return
    closed = true
    session.password = null
    session.document = null
    const finish = () => {
      worker?.destroy()
      port?.terminate()
    }
    if (!task) return finish()
    task.destroy().catch(error => console.warn('PDF 释放失败', error)).finally(finish)
  }
  function fail(error) {
    if (closed) return
    session.error = loadError(error)
    session.close()
  }
  async function open() {
    const first = await window.chert.pdfRange(path, 0, chunkSize)
    if (closed) return
    const header = new Uint8Array(first.bytes)
    if (!new TextDecoder().decode(header.subarray(0, 1024)).includes('%PDF-'))
      throw Error('未识别到 PDF 文件头，请检查文件格式。')
    const range = new PDFDataRangeTransport(first.size, header, first.size === header.length)
    range.requestDataRange = async (begin, end) => {
      try {
        // A single PDF.js request may cover many chunks. Keep individual IPC messages bounded.
        const bytes = new Uint8Array(end - begin)
        for (let offset = begin; offset < end;) {
          if (closed) return
          const block = await window.chert.pdfRange(path, offset, Math.min(1024 * 1024, end - offset), first.version)
          if (closed) return
          bytes.set(new Uint8Array(block.bytes), offset - begin)
          offset += block.bytes.byteLength
        }
        range.onDataRange(begin, bytes)
      } catch (error) {
        fail(error)
      }
    }
    port = new Worker(workerUrl, { type: 'module', name: 'chert-pdf' })
    port.onerror = () => {
      worker.destroy()
      port.terminate()
      fail(Error('无法启动 PDF 解析器。'))
    }
    worker = new PDFWorker({ port })
    const resources = new URL('./pdf/', document.baseURI).href
    task = getDocument({
      worker, range, rangeChunkSize: chunkSize, disableStream: true, disableAutoFetch: true,
      cMapUrl: resources + 'cmaps/', standardFontDataUrl: resources + 'standard_fonts/',
      wasmUrl: resources + 'wasm/', iccUrl: resources + 'iccs/', useWorkerFetch: true,
      enableXfa: false, canvasMaxAreaInBytes: 32 * 1024 * 1024,
    })
    task.onPassword = (submit, reason) => {
      if (!closed) session.password = { submit, incorrect: reason === PasswordResponses.INCORRECT_PASSWORD }
    }
    const pdf = await task.promise
    if (closed) return
    const firstPage = await pdf.getPage(1)
    if (closed) return
    session.initialSize = firstPage.getViewport({ scale: 1 })
    session.document = pdf
  }
  open().catch(fail)
  return session
}

// Split panes share the parsed document, while each keeps its own page, zoom and search.
export function acquirePdf(tab, retry = false) {
  let session = sessions.get(tab)
  if (!session || session.path !== tab.path || session.revision !== tab.fileRevision || (retry && session.error)) {
    session = start(tab.path)
    session.path = tab.path
    session.revision = tab.fileRevision
    sessions.set(tab, session)
  }
  session.owners++
  return session
}

export function releasePdf(tab, session) {
  if (!session || --session.owners > 0) return
  if (sessions.get(tab) === session) sessions.delete(tab)
  session.close()
}

export const searchText = text => text.toLowerCase().replace(/\s+/gu, '')

export function pageMatches(items, needle) {
  if (!needle) return []
  const text = items.map(item => item.str).join('')
  const source = searchText(text)
  const hits = []
  for (let index = source.indexOf(needle); index !== -1; index = source.indexOf(needle, index + needle.length))
    hits.push(index)
  return hits
}
