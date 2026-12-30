import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import executablePath from 'electron'
import { fixtureElectron as electron } from './fixture-electron.mjs'

function makePdf(count, title = 'Chert', outline = true) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R ' + (outline ? '/Outlines 4 0 R' : '') + ' >>',
    '<< /Type /Pages /Count ' + count + ' /Kids [' +
      Array.from({ length: count }, (_, index) => 8 + 2 * index + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 2 >>',
    '<< /Title (Registers) /Parent 4 0 R /First 6 0 R /Last 6 0 R /Count 1 /Dest [8 0 R /Fit] >>',
    '<< /Title (ADC configuration) /Parent 5 0 R /Dest [12 0 R /XYZ null 780 null] >>',
    '<< /Type /Annot /Subtype /Link /Rect [50 610 220 650] /Dest [10 0 R /Fit] >>',
  ]
  for (let number = 1; number <= count; number++) {
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >>' +
      (number === 1 ? ' /Annots [7 0 R]' : '') + ' /Contents ' + (8 + number * 2 - 1) + ' 0 R >>')
    const text = number === 1 ? 'Next chapter' : number === 3 ? 'Channel Input Channel' :
      number === 5 ? 'Channel Output' : 'Configuration'
    const body = 'BT /F1 18 Tf 56 710 Td (' + title + ' page ' + number + ') Tj 0 -80 Td (' +
      text + ') Tj ET\n'
    objects.push('<< /Length ' + body.length + ' >>\nstream\n' + body + 'endstream')
  }
  let source = '%PDF-1.7\n'
  const xref = ['0000000000 65535 f ']
  for (const [index, value] of objects.entries()) {
    xref.push(String(source.length).padStart(10, '0') + ' 00000 n ')
    source += (index + 1) + ' 0 obj\n' + value + '\nendobj\n'
  }
  const start = source.length
  return source + 'xref\n0 ' + xref.length + '\n' + xref.join('\n') +
    '\ntrailer\n<< /Size ' + xref.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n'
}

const folder = await mkdtemp(join(tmpdir(), 'chert-pdf-'))
const root = join(folder, '数据手册')
const source = join(root, '芯片手册.PDF')
const broken = join(root, '损坏.pdf')
const original = makePdf(2000)
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app, page
try {
  await mkdir(root)
  await writeFile(source, original)
  await writeFile(broken, 'not a document')
  await writeFile(join(root, 'hello.txt'), 'Ready')
  const stamp = (await stat(source)).mtimeMs
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + join(folder, 'profile'), root] })
  page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/PDF 文本或链接不可用|PDF 释放失败|Refused to load|Security Policy/.test(message.text()))
      errors.push(message.text())
  })
  page.setDefaultTimeout(12000)
  const press = key => page.keyboard.press(key)
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  const button = (name, parent = view) => parent.getByRole('button', { name, exact: true })
  const view = page.getByRole('region', { name: 'PDF 预览', exact: true })
  const field = (name, parent = view) => parent.getByLabel(name, { exact: true })
  const number = () => field('页码').inputValue()
  const loaded = (index, parent = view) => parent.locator('.pdf-paper[aria-label="第 ' + index +
    ' 页"][aria-busy="false"] canvas').waitFor()
  const jump = async (index, parent = view) => {
    await press('Control+g')
    const box = field('页码', parent)
    assert.ok(await box.evaluate(element => document.activeElement === element))
    await box.fill(String(index))
    await press('Enter')
    await loaded(index, parent)
    assert.equal(await box.inputValue(), String(index))
  }
  const workers = () => page.workers().filter(worker => worker.url().includes('pdf.worker'))
  const released = async () => {
    await view.waitFor({ state: 'detached' })
    for (let i = 0; i < 40 && workers().length; i++) await page.waitForTimeout(50)
    assert.equal(workers().length, 0)
  }
  await button('hello.txt', tree).click()
  await page.locator('.cm-content').waitFor()
  assert.equal(workers().length, 0)
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(item =>
    item.name.includes('/PdfPreview-'))), false)
  await button('芯片手册.PDF', tree).click()
  await loaded(1)
  assert.equal(workers().length, 1)
  assert.equal(await page.locator('.cm-content').count(), 0)
  assert.equal(await view.locator('.pdf-count').innerText(), '/ 2000')
  assert.ok(await view.locator('canvas').count() <= 2)
  assert.ok(await view.locator('canvas').first().evaluate(canvas =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(value => value < 128)))
  await page.evaluate(async ([path, unopened]) => {
    async function blocked(run) {
      try { await run() } catch { return }
      throw Error('PDF 只读或范围保护失效')
    }
    const { bytes, version } = await window.chert.pdfRange(path, 0, 16)
    if (bytes.byteLength !== 16) throw Error('PDF 分段读取长度错误')
    await blocked(() => window.chert.pdfRange(unopened, 0, 16))
    await blocked(() => window.chert.pdfRange(path, -1, 16))
    await blocked(() => window.chert.pdfRange(path, 0, 1024 * 1024 + 1))
    await blocked(() => window.chert.pdfRange(path, 1, 8, version + 'old'))
    await blocked(() => window.chert.save(path, 'no', ''))
    await blocked(() => window.chert.redecode(path, '', 'UTF-8'))
  }, [source, broken])
  await press('Control+s')
  await button('跳转到文档中的链接').click()
  await loaded(2)
  assert.equal(await number(), '2')
  await press('Control+F12')
  await button('展开 Registers').click()
  await button('ADC configuration').click()
  await loaded(3)
  assert.equal(await number(), '3')
  assert.equal(await button('ADC configuration').getAttribute('aria-current'), 'location')
  await field('筛选目录').fill('adc')
  assert.equal(await view.locator('.pdf-destination').count(), 1)
  await button('关闭目录').click()
  await press('Control+f')
  await field('查找文档').fill('channel')
  await press('Enter')
  await view.locator('.pdf-mark').first().waitFor()
  await view.getByText('本页 1 / 2', { exact: true }).waitFor()
  await press('Enter')
  await view.getByText('本页 2 / 2', { exact: true }).waitFor()
  await press('Enter')
  await loaded(5)
  assert.equal(await number(), '5')
  await press('Shift+Enter')
  await loaded(3)
  assert.equal(await number(), '3')
  await press('Escape')
  await field('查找文档').waitFor({ state: 'detached' })
  assert.equal(await view.locator('.pdf-mark').count(), 0)
  console.log('PDF 按需加载、只读保护、正文链接、目录筛选、跨页查找和高亮通过。')
  await button('实际大小').click()
  await view.getByText('100%', { exact: true }).waitFor()
  await button('放大').click()
  assert.equal(await button('实际大小').innerText(), '110%')
  await button('适合页面').click()
  await jump(2000)
  await press('Control+g')
  await field('页码').fill('2001')
  await press('Enter')
  await view.getByText('请输入 1 至 2000 之间的页码。').waitFor()
  await press('Escape')
  await press('Control+\\')
  await loaded(2000, view.nth(1))
  await jump(42, view.nth(1))
  assert.equal(await field('页码', view.first()).inputValue(), '2000')
  assert.equal(workers().length, 1)
  await press('Control+w')
  await view.nth(1).waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 760, height: 510 })
  await button('适合宽度').click()
  await loaded(2000)
  assert.equal(await number(), '2000')
  assert.ok(await view.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  await button('上一页').click()
  await loaded(1999)
  assert.equal(await number(), '1999')
  await button('hello.txt', tree).click()
  await released()
  await button('芯片手册.PDF', tree).click()
  await loaded(1999)
  assert.equal(await number(), '1999')
  assert.equal((await stat(source)).mtimeMs, stamp)
  assert.equal(await readFile(source, 'ascii'), original)
  await writeFile(source, makePdf(6, 'Refreshed'))
  await view.locator('.pdf-count').filter({ hasText: '/ 6' }).waitFor()
  await loaded(6)
  await view.locator('.pdf-text').filter({ hasText: 'Refreshed page 6' }).waitFor({ state: 'attached' })
  await button('损坏.pdf', tree).click()
  await view.getByRole('alert').filter({ hasText: 'PDF 文件头' }).waitFor()
  await writeFile(broken, makePdf(5, 'Recovered', false))
  await loaded(1)
  await button('目录').click()
  await view.getByText('此文档没有目录').waitFor()
  await button('关闭目录').click()
  await press('Control+f')
  await field('查找文档').fill('missing')
  await press('Enter')
  await view.getByText('未找到', { exact: true }).waitFor()
  await press('Control+w')
  await view.locator('.pdf-count').filter({ hasText: '/ 6' }).waitFor()
  await loaded(6)
  assert.equal(workers().length, 1)
  await press('Control+w')
  await released()
  assert.deepEqual(errors, [])
  console.log('PDF 缩放、窄窗末页、分栏独立定位、刷新与损坏恢复、无目录和关闭回收通过。')
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(0, 480))
  throw error
} finally {
  await app?.close()
  await rm(folder, { recursive: true, force: true, maxRetries: 10 })
}
