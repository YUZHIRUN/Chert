import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const fixture = await mkdtemp(join(tmpdir(), 'chert-images-'))
const root = join(fixture, '图片验收')
const png = join(root, '预览.png')
const svgPath = join(root, '布局示意.svg')
const invalid = join(root, '损坏.png')
const text = join(root, '普通文件.txt')
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="900"><rect width="100%" height="100%" fill="#0062ad"/></svg>'
const pngBytes = await readFile('public/chert-window.png')
await mkdir(root)
await Promise.all([
  writeFile(png, pngBytes),
  writeFile(svgPath, svg),
  writeFile(invalid, Buffer.from([0, 1, 2, 3])),
  writeFile(text, '准备打开图片'),
])
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let app
try {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(fixture, 'profile'), root, text],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(14000)
  await page.setViewportSize({ width: 1240, height: 800 })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.getByText('准备打开图片').waitFor()
  const files = page.getByRole('button', { name: '工程文件树', exact: true })
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  const row = (name) => tree.getByRole('button', { name, exact: true })
  const preview = page.getByRole('region', { name: '图片预览', exact: true })
  if ((await files.getAttribute('aria-pressed')) !== 'true') await files.click()

  await row('预览.png').dblclick()
  await preview.getByRole('img', { name: '预览.png', exact: true }).waitFor()
  await preview.getByText('PNG', { exact: true }).waitFor()
  await preview.getByText(/\d+ × \d+ 像素/).waitFor()
  await editor.waitFor({ state: 'hidden' })
  await page.evaluate(async (path) => {
    try { await window.chert.save(path, '不能覆盖图片', '') } catch (error) {
      if (String(error).includes('图片文件以只读方式打开')) return
      throw error
    }
    throw Error('图片不可写入')
  }, png)
  assert.deepEqual(await readFile(png), pngBytes)

  await page.keyboard.press('Control+p')
  await page.getByLabel('搜索文件名', { exact: true }).fill('布局示意.svg')
  await page.locator('.result').filter({ hasText: '布局示意.svg' }).click()
  await preview.getByText('1500 × 900 像素', { exact: true }).waitFor()
  const scrollArea = preview.locator('.image-scroll')
  assert.equal(await scrollArea.evaluate((area) => area.scrollWidth - area.clientWidth), 0)
  await preview.getByRole('button', { name: '实际大小', exact: true }).click()
  assert.ok(await scrollArea.evaluate((area) => area.scrollWidth > area.clientWidth))
  await preview.getByRole('button', { name: '适应窗口', exact: true }).click()
  const svgMode = page.getByRole('button', { name: 'SVG 图片预览', exact: true })
  await svgMode.click()
  await editor.waitFor()
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(svg.replace('1500', '1400'))
  await svgMode.click()
  await preview.getByText('1400 × 900 像素', { exact: true }).waitFor()
  assert.equal(await readFile(svgPath, 'utf8'), svg)
  await page.keyboard.press('Control+Shift+f')
  await page.getByLabel('搜索文件内容', { exact: true }).fill('1400')
  await page.locator('.match-list button').filter({ hasText: '1400' }).click()
  await editor.getByText(/1400/).waitFor()

  if ((await files.getAttribute('aria-pressed')) !== 'true') await files.click()
  await row('损坏.png').dblclick()
  await preview.getByRole('status').filter({ hasText: '无法解码这张图片' }).waitFor()
  await page.keyboard.press('Control+w')
  await preview.getByText('无法解码这张图片', { exact: false }).waitFor({ state: 'hidden' })

  assert.deepEqual(errors, [])
  console.log('独立图片预览、文件树与文件搜索、比例切换、PNG 写入保护、SVG 源码和损坏图片提示通过。')
} finally {
  await app?.close()
  await rm(fixture, { recursive: true, force: true })
}
