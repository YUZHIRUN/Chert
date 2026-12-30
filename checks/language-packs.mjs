import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const syntaxSamples = {
  vue: ['<template><p>{{ message }}</p></template>', { template: 'type', p: 'type' }],
  py: [`@cached
class Sensor:
    def read(self, channel: list[float]) -> str:
        gain = max(channel[0], self.limit)
        self.update(speed=gain)
        return f"level={gain:.2f}"  # return 42
`, {
    cached: 'directive', Sensor: 'type', read: 'fn', channel: 'parameter', float: 'type',
    max: 'fn', limit: 'member', update: 'fn', speed: 'parameter', return: 'key', level: 'str', '# return': 'comment', '0': 'num',
  }],
  js: ['class Device { read(volts) { return this.convert(volts) } }', { Device: 'type', read: 'fn', volts: 'parameter', convert: 'fn' }],
  ts: ['function scale(signal: number) { return signal * 2 }', { scale: 'fn', signal: 'parameter', number: 'type', '2': 'num' }],
  html: ['<button id="task">read</button>', { button: 'type', id: 'member', task: 'str' }],
  css: ['.sensor { width: 12px; color: #ccc; }', { sensor: 'type', width: 'member', '12': 'num', px: 'macro', '#ccc': 'macro' }],
  json: ['{"value":42,"name":"test"}', { value: 'member', '42': 'num', test: 'str' }],
  md: ['# Sensor\n\nSee `code` and [view](local.md)', { Sensor: 'type', code: 'str', view: 'type' }],
  rs: ['fn sample(level: f64) -> f64 { return level.round(); }', { sample: 'fn', level: 'parameter', f64: 'type', round: 'fn' }],
  java: ['@Deprecated class Sensor { int sample = 42; }', { Deprecated: 'directive', Sensor: 'type', int: 'type', '42': 'num' }],
  cs: ['class Sensor { int sample = 42; }', { Sensor: 'type', int: 'type', '42': 'num' }],
  sh: ['count=42\necho "$count"', { count: 'definition', echo: 'fn', '42': 'num' }],
  ps1: ['function Read-Data { Write-Host "test" }', { function: 'key', 'Write-Host': 'fn', test: 'str' }],
  rb: ['class Sensor\n  def read(value)\n    return value\n  end\nend', { Sensor: 'type', read: 'fn', return: 'key' }],
  sql: ['SELECT x.name FROM users x WHERE x.id = 42;', { SELECT: 'key', WHERE: 'key', '42': 'num' }],
  xml: ['<sensor id="temp"/>', { sensor: 'type', id: 'member', temp: 'str' }],
  yaml: ['enabled: true\ncount: 42', { enabled: 'member', true: 'key', '42': 'num' }],
  toml: ['[section]\nname = "sensor"\ncount = 42', { section: 'type', name: 'member', sensor: 'str', '42': 'num' }],
}

async function checkRoles() {
  await page.getByRole('button', { name: '完成', exact: true }).click()
  for (const theme of ['浅色', '深色']) {
    await page.getByRole('button', { name: '切换主题' }).click()
    await page.getByRole('menuitemradio', { name: theme, exact: true }).click()
    for (const [extension, [sourceText, expected]] of Object.entries(syntaxSamples)) {
      const name = 'roles.' + extension
      await page.locator('.tree-row').getByText(name, { exact: true }).click()
      await page.locator('.tab-current').filter({ hasText: name }).waitFor()
      if (extension === 'md') {
        const preview = page.locator('.markdown-tools button[aria-pressed="true"]')
        if (await preview.count()) await preview.click()
      }
      const readColors = ({ sourceText, expected }) => {
        const lines = [...document.querySelectorAll('.cm-content .cm-line')]
        if (!lines.length || lines[0].textContent !== sourceText.split('\n')[0]) return ['文件尚未打开']
        const mismatches = []
        for (const [token, role] of Object.entries(expected)) {
          const line = lines.find(line => line.textContent.includes(token))
          if (!line) { mismatches.push(token); continue }
          let offset = line.textContent.indexOf(token)
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
          let node
          while ((node = walker.nextNode()) && offset >= node.length) offset -= node.length
          const probe = document.createElement('span')
          probe.style.color = 'var(--syntax-' + role + ')'
          line.appendChild(probe)
          const target = getComputedStyle(probe).color
          probe.remove()
          const actual = node && getComputedStyle(node.parentElement).color
          if (actual !== target) mismatches.push({ token, role, actual, target })
        }
        return mismatches
      }
      const args = { sourceText, expected }
      // Bracket decorations can mount before the syntax module finishes loading.
      const deadline = Date.now() + 6000
      let actual = await page.evaluate(readColors, args)
      while (actual.length && Date.now() < deadline) {
        await page.waitForTimeout(60)
        actual = await page.evaluate(readColors, args)
      }
      assert.deepEqual(actual, [], theme + ' ' + name + ' ' + JSON.stringify(actual))
    }
    console.log(theme + ' 语法颜色实际渲染通过', Object.keys(syntaxSamples).join(' '))
  }
  await page.locator('.tree-row').getByText('signal.py', { exact: true }).click()
  await page.keyboard.press('Control+,')
  await page.locator('#tab-languages').click()
  await panel().waitFor()
}

const work = await mkdtemp(join(tmpdir(), 'chert-packs-'))
const root = join(work, 'files')
const profile = join(work, 'profile')
const source = join(root, 'signal.py')
const original = 'def sample(value):\n    return value + 42\n'
const bundles = resolve(process.env.CHERT_TEST_PACKS ?? 'artifacts/r125packs/offline')
const registry = join(profile, 'language-support', 'services.json')
const installed = async () => JSON.parse(await readFile(registry, 'utf8'))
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
    await offer.getByText('安装 Python 语言包？').waitFor()
    await offer.getByRole('button', { name: '稍后' }).click()
    await offer.waitFor({ state: 'detached' })
  }
  await page.keyboard.press('Control+,')
  await page.locator('#tab-languages').click()
  await button('Python').click()
}
const panel = () => page.locator('#prefs-languages')
const installStatus = () => panel().locator('.package-box').getByRole('status')
const button = name => panel().getByRole('button', { name, exact: true })
const shot = async name => {
  if (artifacts) await page.locator('dialog.preferences').screenshot({ path: join(artifacts, name + '.png') })
}
const picker = async path => {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
}
const install = async path => {
  await picker(path)
  await panel().locator('.package-box').getByRole('button', { name: '离线安装…' }).click()
  await installStatus().waitFor({ state: 'hidden', timeout: 60000 })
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
  for (const [extension, [text]] of Object.entries(syntaxSamples))
    await writeFile(join(root, 'roles.' + extension), text)
  await launch(true)
  assert.equal(await panel().locator('section[aria-label="内置"] button').count(), 3)
  assert.equal(await panel().locator('section[aria-label="可安装"] button').count(), 19)
  await assert.rejects(readFile(registry), { code: 'ENOENT' })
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
  const partial = join(work, 'missing-ruff')
  await mkdir(partial)
  for (const file of (await readdir(bundles)).filter(name => /python|pyright/.test(name)))
    await copyFile(join(bundles, file), join(partial, file))
  await install(partial)
  await panel().getByRole('alert').waitFor()
  await assert.rejects(readFile(registry), { code: 'ENOENT' })
  assert.deepEqual(await readdir(join(profile, 'language-support')), [])
  assert.deepEqual(await readdir(join(profile, 'language-packs')), [])
  await highlighted(false)
  await app.close()
  app = undefined
  const legacyDir = join(profile, 'language-packs')
  await copyFile(packageFile('6.5.4'), join(legacyDir, 'legacy-modes-6.5.4.tgz'))
  await writeFile(join(legacyDir, 'installed.json'), JSON.stringify({ disabled: [], packages: { python: '6.5.4' } }))
  await launch()
  await button('补齐语言包').waitFor()
  await picker(join(bundles, 'pyright-1.1.414.tgz'))
  await page.evaluate(() => window.chert.changeSupport('python', 'offline'))
  await page.evaluate(() => window.chert.changeSupport('python', 'disable'))
  await button('补齐语言包').waitFor()
  const previous = (await installed()).python.folder
  await shot('python-upgrade')
  await install(bundles)
  await highlighted()
  const upgraded = await installed()
  assert.deepEqual(upgraded.$syntax, ['python'])
  assert.equal(upgraded.python.folder, previous)
  assert.equal(upgraded.python.enabled, false)
  assert.equal(upgraded.pythonFormat.enabled, true)
  await assert.rejects(readFile(join(legacyDir, 'legacy-modes-6.5.4.tgz')), { code: 'ENOENT' })
  assert.deepEqual(JSON.parse(await readFile(join(legacyDir, 'installed.json'), 'utf8')).packages, {})
  const toggle = panel().getByRole('switch', { name: 'Python 语法着色' })
  await toggle.click()
  await highlighted(false)
  await toggle.click()
  await highlighted()
  await shot('python-installed')
  await app.close()
  app = undefined
  await launch()
  await highlighted()
  await app.close()
  app = undefined
  await rm(join(legacyDir, 'lezer-python-1.1.22.tgz'))
  await copyFile(packageFile('6.5.5'), join(legacyDir, 'legacy-modes-6.5.5.tgz'))
  await writeFile(join(legacyDir, 'installed.json'), JSON.stringify({ disabled: [], packages: { sql: '6.5.5' } }))
  await launch()
  await button('补齐语言包').waitFor()
  await highlighted(false)
  await install(bundles)
  await highlighted()
  await app.close()
  app = undefined
  await rm(join(profile, 'language-support', upgraded.pythonFormat.folder), { recursive: true })
  await launch()
  await button('补齐语言包').waitFor()
  await install(bundles)
  assert.equal((await installed()).pythonFormat.enabled, true)
  assert.equal((await installed()).python.enabled, false)
  await button('SQL').click()
  await button('补齐语言包').waitFor()
  const legacy = await page.evaluate(async () => Object.keys(await import('chert-mode://sql/6.5.5.js')))
  assert.ok(legacy.includes('standardSQL'))
  await writeFile(join(partial, 'web-tree-sitter-0.26.7.tgz'), 'broken archive')
  await install(partial)
  await panel().getByRole('alert').filter({ hasText: '校验失败' }).waitFor()
  await readFile(join(legacyDir, 'legacy-modes-6.5.5.tgz'))
  const local = resolve(process.env.CHERT_LOCAL_PACKS ?? 'artifacts/r125d/offline')
  await install(local)
  await assert.rejects(readFile(join(legacyDir, 'legacy-modes-6.5.5.tgz')), { code: 'ENOENT' })
  for (const id of ['shell', 'powershell', 'ruby', 'java', 'csharp']) {
    await page.evaluate(id => window.chert.changeLanguage(id, 'offline'), id)
  }
  await picker(bundles)
  for (const id of ['vue', 'html', 'css', 'rust', 'web', 'toml', 'xml', 'yaml']) {
    const action = process.argv.includes('--online') && id === 'xml' ? 'install' : 'offline'
    await page.evaluate(([id, action]) => window.chert.changeLanguage(id, action), [id, action])
    console.log(id, action, 'OK')
  }
  const full = await installed()
  assert.equal(full.$syntax.length, 15)
  assert.equal(full.vueTypes.enabled, true)
  assert.equal(full.html.folder, full.vue.folder)
  assert.equal(full.css.folder, full.vue.folder)
  await button('Vue').click()
  const packageDetails = panel().locator('[aria-controls="bundle-details"]')
  if (await packageDetails.getAttribute('aria-expanded') === 'false') await packageDetails.click()
  const repairGap = await panel().locator('#bundle-details .compile-actions button').evaluateAll(buttons => {
    const [first, second] = buttons.map(button => button.getBoundingClientRect())
    return Math.max(second.left - first.right, second.top - first.bottom)
  })
  assert.ok(repairGap >= 7)
  await packageDetails.click()
  await shot('installed')
  await checkRoles()
  for (const id of ['vue', 'html', 'css', 'rust', 'web', 'toml', 'xml', 'yaml']) {
    await page.evaluate(id => window.chert.changeLanguage(id, 'uninstall'), id)
    if (id === 'vue') {
      await readFile(join(profile, 'language-packs', 'codemirror-lang-html-6.4.12.tgz'))
      assert.equal((await installed()).html.folder, full.html.folder)
    }
  }
  for (const id of ['shell', 'powershell', 'ruby', 'java', 'csharp', 'sql']) {
    assert.ok((await installed()).$syntax.includes(id))
    await page.evaluate(id => window.chert.changeLanguage(id, 'uninstall'), id)
  }
  await button('Python').click()
  await highlighted()
  await panel().locator('.package-box').getByText('卸载', { exact: true }).click()
  await button('确认卸载').click()
  await button('安装语言包').waitFor()
  await installStatus().waitFor({ state: 'hidden' })
  assert.deepEqual(await installed(), {})
  await highlighted(false)
  assert.deepEqual(await readdir(join(profile, 'language-packs')), ['installed.json'])
  if (process.argv.includes('--online')) {
    await button('安装语言包').click()
    await installStatus().waitFor({ state: 'hidden', timeout: 120000 })
    assert.equal(await panel().getByRole('alert').count(), 0, await panel().innerText())
  } else await install(bundles)
  await highlighted()
  assert.equal((await installed()).python.enabled, true)
  assert.equal((await installed()).pythonFormat.enabled, true)
  await shot('python-ready')
  await page.evaluate(() => window.chert.changeLanguage('python', 'uninstall'))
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
