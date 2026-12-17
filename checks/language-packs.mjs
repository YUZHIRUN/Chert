import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'

const work = await mkdtemp(join(tmpdir(), 'chert-packs-'))
const root = join(work, 'files')
const profile = join(work, 'profile')
const source = join(root, 'signal.py')
const original = 'def sample(value):\n    return value + 42\n'
const artifacts = process.argv[3] && resolve(process.argv[3])
const packageFile = version => resolve(process.argv[2], 'codemirror-legacy-modes-' + version + '.tgz')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page
async function launch(checkOffer = false) {
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, root, source] })
  page = await app.firstWindow()
  page.setDefaultTimeout(14000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', message => { if (message.type() === 'error') console.log(message.text().slice(0, 350)) })
  await page.getByLabel('代码编辑区', { exact: true }).waitFor()
  if (checkOffer) {
    const offer = page.locator('.notification-preview')
    await offer.getByText('为 Python 开启语法着色？').waitFor()
    await offer.getByRole('button', { name: '稍后' }).click()
    await offer.waitFor({ state: 'detached' })
  }
  await page.keyboard.press('Control+,')
  await page.locator('#tab-languages').click()
  await page.locator('[data-tool="python"]').waitFor()
}
const panel = () => page.locator('#prefs-languages')
const button = name => panel().getByRole('button', { name, exact: true })
const shot = async name => {
  if (artifacts) await page.locator('dialog.preferences').screenshot({ path: join(artifacts, name + '.png') })
}
const install = async path => {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
  await button('离线安装…').click()
}
const highlighted = async (on = true) => {
  await page.waitForFunction(on => {
    const line = document.querySelector('.cm-content .cm-line')
    return line && [...line.querySelectorAll('span')].some(s => s.textContent === 'def' &&
      getComputedStyle(s).color !== getComputedStyle(line).color) === on
  }, on, { timeout: 6000 })
}
try {
  await mkdir(root)
  if (artifacts) await mkdir(artifacts, { recursive: true })
  await writeFile(source, original)
  await launch(true)
  const search = panel().getByLabel('搜索语言或扩展名')
  const divider = panel().getByRole('separator', { name: '调整语言列表和详情宽度' })
  assert.equal(await divider.getAttribute('aria-orientation'), 'vertical')
  const directory = panel().locator('.language-directory')
  const details = panel().locator('.language-detail')
  const list = panel().locator('.language-list')
  const width = element => element.evaluate(item => item.clientWidth)
  const first = await width(directory)
  const second = await width(details)
  const grip = await divider.boundingBox()
  const x = grip.x + grip.width / 2
  const y = grip.y + grip.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 52, y, { steps: 5 })
  await page.mouse.up()
  assert.ok(Math.abs(await width(directory) - first - 52) <= 1)
  assert.ok(Math.abs(await width(details) - second + 52) <= 1)
  const moved = await list.evaluate(element => {
    const sections = [...element.querySelectorAll('section')]
    const positions = sections.map(section => section.getBoundingClientRect().top)
    element.scrollTop = 90
    return sections.map((section, index) => positions[index] - section.getBoundingClientRect().top)
  })
  assert.equal(moved.length, 2)
  assert.ok(moved[0] > 0 && Math.abs(moved[0] - moved[1]) < 1)
  await list.evaluate(element => { element.scrollTop = 0 })
  await page.locator('#tab-editor').click()
  assert.equal(await page.locator('#prefs-editor').getByText(/C\/C\+\+/).count(), 0)
  await page.locator('#tab-languages').click()
  await divider.waitFor()
  assert.ok(Math.abs(await width(directory) - first - 52) <= 1)
  await search.click()
  assert.equal(await search.evaluate(input => getComputedStyle(input).boxShadow), 'none')
  assert.notEqual(await search.evaluate(input => getComputedStyle(input.parentElement).boxShadow), 'none')
  await shot('search-focus')
  await divider.press('Home')
  assert.equal(await divider.getAttribute('aria-valuenow'), await divider.getAttribute('aria-valuemin'))
  await divider.press('ArrowRight')
  assert.ok(Number(await divider.getAttribute('aria-valuenow')) > Number(await divider.getAttribute('aria-valuemin')))
  await divider.dblclick()
  assert.ok(Math.abs(await width(directory) - first) <= 1)
  await search.fill('no-such-language')
  await panel().getByText('没有匹配的语言').waitFor()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await search.fill('.cpp')
  assert.equal(await divider.count(), 1)
  assert.equal(await panel().locator('.language-list button').count(), 1)
  await search.press('Enter')
  await panel().getByText('编译数据库', { exact: true }).waitFor()
  await search.fill('.py')
  await search.press('Enter')
  await button('清除语言搜索').click()
  assert.ok(await search.evaluate(element => element === document.activeElement))
  await shot('python-available')
  await highlighted(false)
  await install(source)
  await panel().getByRole('alert').filter({ hasText: '校验失败' }).waitFor()
  await install(packageFile('6.5.4'))
  await button('更新').waitFor()
  await highlighted()
  const toggle = panel().getByRole('switch', { name: 'Python 语法着色' })
  await toggle.click()
  await highlighted(false)
  await toggle.click()
  await highlighted()
  if (process.argv.includes('--online')) {
    await button('更新').click()
    await panel().getByText('已是最新版本').or(panel().getByRole('alert')).waitFor({ timeout: 30000 })
    assert.equal(await panel().getByRole('alert').count(), 0, await panel().innerText())
  } else await install(packageFile('6.5.5'))
  await panel().getByText('已是最新版本').waitFor()
  await highlighted()
  await shot('python-installed')
  await app.close()
  app = undefined
  await launch()
  await highlighted()
  await button('SQL').click()
  await button('安装').click()
  await panel().getByText('已是最新版本').waitFor()
  for (const id of ['shell', 'powershell', 'ruby', 'java', 'csharp', 'yaml', 'xml', 'toml']) {
    await page.evaluate(id => window.chert.changeLanguage(id, 'install'), id)
  }
  for (const id of ['shell', 'powershell', 'ruby', 'java', 'csharp', 'yaml', 'xml', 'toml', 'sql']) {
    const exports = await page.evaluate(async id => Object.keys(await import('chert-mode://' + id + '/6.5.5.js')), id)
    const parser = { powershell: 'powerShell', sql: 'standardSQL' }[id] ?? id
    assert(exports.includes(parser), 'Missing parser ' + parser)
    await page.evaluate(id => window.chert.changeLanguage(id, 'uninstall'), id)
  }
  await button('Python').click()
  await highlighted()
  await button('卸载').click()
  await button('确认卸载').click()
  await button('安装').waitFor()
  await highlighted(false)
  assert.deepEqual(await readdir(join(profile, 'language-packs')), ['installed.json'])
  assert.equal(await readFile(source, 'utf8'), original)
  assert.deepEqual(errors, [])
  console.log('语言搜索、拒绝错误包、离线安装、实时切换着色、升级、重启、共享与卸载通过。')
} catch (error) {
  if (page && !page.isClosed()) {
    console.log((await panel().innerText()).slice(-650))
    await shot('pack-failure')
  }
  throw error
} finally {
  if (app) await app.close()
  await rm(work, { recursive: true, force: true })
}
