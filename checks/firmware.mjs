import assert from 'node:assert/strict'
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { Firmware, Grid } from '../dist-shell/firmware.cjs'

const folder = await mkdtemp(join(tmpdir(), 'chert-firmware-'))
const root = join(folder, '固件验证')
const path = name => join(root, name)
const source = path('控制器.S19')
const hex = path('控制器.hex')
const binary = path('控制器.bin')
const variant = path('更新.bin')
const damaged = path('损坏.s19')
const sourceText = 'S0030000FC\r\nS10812340102030405A2\r\nS5030001FB\r\nS9030000FC\r\n'
const hexText = ':051234000102030405A6\n:00000001FF\n'
const handles = []
function load(file) {
  const image = new Firmware(file)
  handles.push(image)
  return image
}
function record(type, address, data = []) {
  const width = { 1: 2, 2: 3, 3: 4, 6: 3, 7: 4, 8: 3, 9: 2 }[type]
  const addressBytes = Buffer.alloc(width)
  addressBytes.writeUIntBE(address, 0, width)
  const bytes = [data.length + width + 1, ...addressBytes, ...data]
  bytes.push(~bytes.reduce((sum, byte) => sum + byte, 0) & 255)
  return 'S' + type + Buffer.from(bytes).toString('hex').toUpperCase()
}

async function exerciseFormats() {
  const s19 = load(source)
  const intel = load(hex)
  const bin = load(binary)
  for (const file of [s19, intel]) {
    assert.equal(file.problem, undefined)
    assert.equal(file.length, 5)
    assert.deepEqual(file.spans, [{ start: 0x1234, end: 0x1239 }])
    for (const other of [intel, bin, s19]) {
      const grid = new Grid(file, other)
      assert.deepEqual(grid.changes, { different: 0, missing: 0, extra: 0, first: -1 })
      assert.deepEqual(grid.page(0, 1)[0].left.slice(3, 10), [-1, 1, 2, 3, 4, 5, -1])
    }
  }
  assert.equal(new Grid(bin, s19).leftBase, 0x1234)
  assert.deepEqual(new Grid(bin, s19, 0x1235).changes, { different: 4, missing: 1, extra: 1, first: 0x1234 })
  const paired = new Grid(s19, load(variant))
  const selection = { action: 'copy', address: 0x1235, count: 2 }
  assert.equal(paired.copy(selection), '02 03')
  assert.equal(paired.copy({ ...selection, side: 'right' }), '09 03')
  assert.throws(() => paired.copy({ ...selection, address: 0x1233 }), /未映射/)
  assert.equal(load(damaged).problem.line, 2)
  assert.equal(s19.source(1, 1)[0], 'S10812340102030405A2')
  const invalid = [
    ['.hex', hexText.replace('A6', 'A7'), /校验/],
    ['.hex', hexText.slice(0, -12), /结束/],
    ['.hex', hexText.replace(':05', ':06'), /长度/],
    ['.s19', sourceText.replace('0001FB', '0002FA'), /记录数/],
    ['.s19', sourceText + 'S9030000FC', /结束/],
    ['.s19', [record(1, 8, [1,2]), record(1, 9, [3]), record(9, 0)].join('\n'), /重叠/],
    ['.s37', [record(3, 0xffffffff, [1,2]), record(7, 0)].join('\n'), /32 位/],
  ]
  for (const [i, [ext, text, pattern]] of invalid.entries()) {
    const file = path('bad' + i + ext)
    await writeFile(file, text)
    const image = load(file)
    assert.match(image.problem.message, pattern)
    assert.equal(image.length, 0)
  }
  for (const [extension, type, start] of [['s28', 2, 0xabcdef], ['s37', 3, 0xffed1234]]) {
    const file = path('记录.' + extension)
    await writeFile(file, [record(type, start, [3,4]), record(type, start + 2, [5,6]),
      record(6, 2), record(10 - type, start)].join('\n'))
    const image = load(file)
    assert.equal(image.problem, undefined)
    assert.equal(image.find(Buffer.from([4,5]), 0, false), start + 1)
    assert.equal(image.find(Buffer.from([4,5]), 0xffffffff, true), start + 1)
  }
  const sparse = path('稀疏.srec')
  await writeFile(sparse, [record(3, 0xfffffffe, [3,4]), record(3, 0x20, [1,2]), record(7, 0)].join('\n'))
  const grid = new Grid(load(sparse))
  assert.equal(grid.rows, 2)
  assert.deepEqual(grid.locate(0xffffffff), { address: 0xffffffff, row: 1 })
  assert.equal(grid.page(1, 1)[0].left.at(-1), 4)
  assert.throws(() => grid.locate(0x22), /没有数据/)
  assert.throws(() => grid.search({action:'find', pattern:[2,3]}), /未找到/)
  const large = path('分段.bin')
  const handle = await open(large, 'w')
  try {
    await handle.truncate(40 * 1024 * 1024)
    await handle.write(Buffer.from([0x3a,0x31,0x32]), 0, 3, 262143)
  } finally { await handle.close() }
  const image = load(large)
  for (const backwards of [true, false])
    assert.equal(image.find(Buffer.from(':12'), backwards ? 0xffffffff : 0, backwards), 262143)
  assert.equal(new Grid(image).page(2621439, 1)[0].left.length, 16)
  console.log('Intel HEX、S1/S2/S3、计数、损坏记录、稀疏地址、基址和跨分块搜索通过。')
}

let app
async function desktop() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({executablePath, env, args: ['.', '--user-data-dir=' + join(folder, 'profile'), root, source]})
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(10000)
  const view = page.getByRole('region', { name: '固件预览' })
  const button = name => view.getByRole('button', { name, exact: true })
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  const row = name => tree.getByRole('button', { name, exact: true })
  const text = name => view.getByText(name, {exact:true})
  const compare = async file => {
    await app.evaluate(({dialog}, path) => {
      dialog.showOpenDialog = async () => ({ canceled: !path, filePaths: path ? [path] : [] })
    }, file)
    await button('对比固件').click()
  }
  await text('校验通过').waitFor()
  assert.equal(await page.locator('.cm-editor').count(), 0)
  const assertLayout = async () => {
    const a = await button('十六进制').boundingBox()
    const b = await button('原始记录').boundingBox()
    assert.ok(a.width > 50 && b.width > 50 && b.x >= a.x + a.width)
    assert.ok(await view.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
  await assertLayout()
  await button('原始记录').click()
  await text('S10812340102030405A2').waitFor()
  await button('十六进制').click()
  await page.keyboard.press('Control+g')
  await view.getByLabel('十六进制地址').fill('0x1235')
  await page.keyboard.press('Enter')
  await text('0x00001235').waitFor()
  await page.keyboard.press('Control+f')
  await view.getByLabel('搜索内容').fill('03 04 05')
  await page.keyboard.press('Enter')
  await text('0x00001236').waitFor()
  assert.equal(await view.locator('.cells .chosen').count(), 3)
  await page.keyboard.press('Escape')
  await compare(binary)
  await text('内容一致').waitFor()
  const base = view.getByLabel('BIN 基址')
  assert.equal(await base.inputValue(), '00001234')
  await base.fill('1235')
  await base.press('Enter')
  await text('6 字节差异').waitFor()
  await compare(variant)
  await text('2 字节差异').waitFor()
  await text('0x00001235').waitFor()
  await button('下一个差异').click()
  await text('0x00001238').waitFor()
  await button('上一个差异').click()
  await text('0x00001235').waitFor()
  assert.equal(await view.locator('.cells .difference').count(), 4)
  assert.ok(await view.locator('.fw-side').first().evaluate(el => el.offsetWidth < 45))
  await view.locator('.right .cells [data-address="4661"]').click()
  await view.locator('.right .cells [data-address="4662"]').click({ modifiers: ['Shift'] })
  assert.equal(await view.locator('.right .cells .chosen').count(), 2)
  assert.equal(await view.locator('.left .cells .chosen').count(), 0)
  await page.setViewportSize({width:760,height:540})
  await assertLayout()
  await compare(null)
  await button('关闭对比').click()
  await text('2 字节差异').waitFor({ state: 'hidden' })
  await page.evaluate(async ([path, target]) => {
    const blocked = async operation => {
      try { await operation() } catch { return }
      throw Error('固件文件保护失效')
    }
    await blocked(() => window.chert.save(path, '不能写入', ''))
    await blocked(() => window.chert.firmware('invalid',target,{action:'open'}))
  }, [source, variant])
  assert.equal(await readFile(source, 'utf8'), sourceText)
  await row('损坏.s19').click()
  await text('第 2 行').waitFor()
  await view.locator('.raw-row.invalid').waitFor()
  assert.equal(await button('对比固件').count(), 0)
  await row('分段.bin').click()
  await text('41,943,040 字节').waitFor()
  assert.ok(await view.locator('.block').count() < 100)
  await page.keyboard.press('Control+g')
  await view.getByLabel('十六进制地址').fill('027FFFFF')
  await page.keyboard.press('Enter')
  const last = view.locator('.cells .chosen')
  await last.waitFor()
  assert.ok(await last.evaluate(cell => {
    const viewport = cell.closest('.viewport')
    const bounds = viewport.getBoundingClientRect()
    const position = cell.getBoundingClientRect()
    return position.left >= bounds.left - 1 && position.right <= bounds.left + viewport.clientWidth + 1 &&
      position.top >= bounds.top && position.bottom <= bounds.top + viewport.clientHeight + 1
  }))
  await row('控制器.hex').click()
  await text('Intel HEX').waitFor()
  await writeFile(hex, hexText.replace('A6','A7'))
  await view.locator('.raw-row.invalid').waitFor()
  await writeFile(hex, hexText)
  await text('校验通过').waitFor()
  assert.deepEqual(errors, [])
  console.log('固件桌面查看、原文、定位、搜索、对比、窄窗、只读保护及外部刷新通过。')
}

try {
  await mkdir(root)
  await Promise.all([writeFile(source, sourceText), writeFile(hex, hexText),
    writeFile(binary, Buffer.from([1,2,3,4,5])), writeFile(variant, Buffer.from([1,9,3,4,9])),
    writeFile(damaged, sourceText.replace('05A2','05A3'))])
  try { await exerciseFormats() } finally { for (const image of handles) image.close() }
  await desktop()
} finally {
  await app?.close()
  await rm(folder, {recursive:true,force:true,maxRetries:8})
}
