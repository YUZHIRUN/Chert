import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rename, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const temporary = await mkdtemp(join(tmpdir(), 'chert-project-search-'))
const project = join(temporary, '平台', '动力控制')
const screenshots = resolve('artifacts/windows-preview')
await mkdir(project, { recursive: true })
await mkdir(screenshots, { recursive: true })
const small = join(project, 'signal.rs')
const query = '传感器'
const prefix = '// 🚙 '
await writeFile(small, '\uFEFFfn read_signal() {\r\n' + prefix + query + '、' + query + '\r\n}\r\n')
await mkdir(join(project, 'calibration'))
await writeFile(join(project, 'calibration', 'sensor.xml'), '<label>传感器</label>\n')
const filler = Buffer.from('// calibration channel\n'.repeat(48000))
for (const [name, chunks] of [
  ['标定记录.txt', 5],
  ['采样记录.txt', 33],
]) {
  const prefixChunks = Array(chunks).fill(filler)
  await writeFile(
    join(project, name),
    Buffer.concat([...prefixChunks, Buffer.from('通道：传感器\n')]),
  )
}
await writeFile(
  join(project, '错误编码.bin'),
  Buffer.concat([Buffer.from(query), Buffer.from([0xff])]),
)
await writeFile(join(project, '二进制.bin'), Buffer.from(query + '\0'))
await writeFile(join(project, '批量.txt'), 'channel_tick();\n'.repeat(10001))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({
  executablePath,
  args: ['.', '--user-data-dir=' + join(temporary, 'profile'), project, small],
  env,
})

async function checkPathControls(page, field, complete) {
  const nested = join(project, '供应商', '动力控制')
  const outerFile = join(project, 'src', 'drivetrain', 'signals.rs')
  const nestedFile = join(nested, 'src', 'drivetrain', 'signals.rs')
  const testFile = join(project, 'tests', 'simulation', 'signals.rs')
  const manual = join(project, 'src', 'drivetrain', 'calibration.md')
  const generated = join(project, 'src', 'generated', 'status.rs')
  const term = 'drive_signal'
  const fixtures = [
    [outerFile, 'fn drive_signal() {}\n// drive_signal calibration\n'],
    [nestedFile, '// 供应商驱动\nfn vehicle() {\n    drive_signal();\n}\n'],
    [testFile, 'fn drive_signal() {}\n'],
    [manual, '标定项目 drive_signal\n'],
    [generated, 'fn drive_signal() {}\n'],
  ]
  await Promise.all(
    fixtures.map(async ([path, contents]) => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, contents)
    }),
  )
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, nested)
  await page.locator('nav.menus').getByRole('button', { name: '文件', exact: true }).click()
  await page.getByRole('menuitem', { name: /添加.*工作区/ }).click()
  await electron.trust(page)
  await page.getByTitle(nested, { exact: true }).and(page.locator('.tree-root')).waitFor()
  await page.keyboard.press('Control+Shift+f')
  await field.fill(term)

  const normalize = (path) => path.replaceAll('\\', '/')
  const leaves = page.locator('.match-list section[data-path]')
  const paths = () =>
    leaves.evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.path.replaceAll('\\', '/')).sort(),
    )
  async function checkResults(expected, count) {
    const summary = await complete()
    assert.ok(summary.includes(expected.length + ' 个文件，' + count + ' 处匹配'), summary)
    assert.deepEqual(await paths(), expected.map(normalize).sort())
  }
  const all = [outerFile, nestedFile, testFile, manual, generated]
  await checkResults(all, 6)
  const options = page.getByRole('button', { name: '路径筛选' })
  await options.click()
  const include = page.getByLabel('包含的文件', { exact: true })
  const exclude = page.getByLabel('排除的文件', { exact: true })
  const clear = page.getByRole('button', { name: '清除路径筛选' })
  await include.fill('./src/**')
  await checkResults([outerFile, nestedFile, generated, manual], 5)
  await exclude.fill('**/generated/**')
  await checkResults([outerFile, nestedFile, manual], 4)
  await include.fill('')
  await checkResults([outerFile, nestedFile, testFile, manual], 5)
  await clear.click()
  assert.equal(await include.inputValue(), '')
  assert.equal(await exclude.inputValue(), '')
  await checkResults(all, 6)
  const failure = page.locator('.search-error[role=alert]')
  for (const [input, wording] of [
    [include, '包含文件规则'],
    [exclude, '排除文件规则'],
  ]) {
    await input.fill('src/[')
    await failure.filter({ hasText: wording }).waitFor()
    assert.equal(await input.getAttribute('aria-invalid'), 'true')
    assert.equal(await leaves.count(), 0, '无效规则不应显示未过滤的匹配')
    await input.fill('')
    await checkResults(all, 6)
    await failure.waitFor({ state: 'hidden' })
  }
  await include.fill('./src/**')
  await exclude.fill('**/generated/**')
  await checkResults([outerFile, nestedFile, manual], 4)
  const divider = page.getByRole('separator', { name: '调整侧栏宽度' })
  for (let step = 0; step < 9; step++) await divider.press('ArrowRight')
  await page.getByRole('button', { name: '切换主题' }).click()
  await page.getByRole('menuitemradio', { name: '浅色' }).click()
  await page.screenshot({ path: join(screenshots, 'r04-search-filter-list.png') })

  await page.getByRole('button', { name: '切换到目录树视图' }).click()
  const directory = (path) =>
    page.locator('button.result-directory[data-path=' + JSON.stringify(normalize(path)) + ']')
  async function expandDirectory(path) {
    const row = directory(path)
    await row.waitFor()
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
  }
  for (const folder of [project, nested]) {
    for (const path of [folder, join(folder, 'src'), join(folder, 'src', 'drivetrain')])
      await expandDirectory(path)
  }
  await checkResults([outerFile, nestedFile, manual], 4)
  const outerFolder = directory(join(project, 'src', 'drivetrain'))
  await outerFolder.click()
  assert.equal(await outerFolder.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await paths(), [normalize(nestedFile)])
  await outerFolder.click()
  const matchingFile = leaves.filter({ has: page.getByTitle(nestedFile, { exact: true }) })
  const fileRow = matchingFile.locator('.group-toggle')
  if ((await fileRow.getAttribute('aria-expanded')) !== 'true') await fileRow.click()
  await matchingFile.locator('.match-hit').click()
  await page.locator('.shell > footer').filter({ hasText: '行 3，列 5' }).waitFor()
  await page.locator('.tab-current').getByTitle(nestedFile, { exact: true }).waitFor()
  await page.getByRole('button', { name: '切换主题' }).click()
  await page.getByRole('menuitemradio', { name: '深色' }).click()
  await page.locator('html[data-theme=dark]').waitFor({ state: 'attached' })
  await page.screenshot({ path: join(screenshots, 'r04-search-filter-tree-dark.png') })
  await page.getByRole('button', { name: '切换到文件列表视图' }).click()
  await checkResults([outerFile, nestedFile, manual], 4)
  assert.equal(await page.locator('button.result-directory').count(), 0)
  await page.getByRole('button', { name: '文件名', exact: true }).click()
  await page.getByLabel('搜索文件名').fill('signals.rs')
  assert.match(await complete(), /2 个文件/)
  const files = page.locator('button.result')
  assert.deepEqual(
    (await files.evaluateAll((nodes) => nodes.map((node) => node.title))).map(normalize).sort(),
    [outerFile, nestedFile].map(normalize).sort(),
  )
  console.log('路径包含/排除/组合、无效恢复、清空、多根重名和目录树跳转通过')
}

async function checkMatchOptions(page, field, complete, expand, editor) {
  const folder = join(project, 'src', 'detection')
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, 'diagnostics.rs'),
    [
      '// 🚗 Body body BODY body_error_code antibody',
      '// error_4 ERROR_404 error_12345',
      '// 中间码_7 和 中间码_404',
      '// Z' + 'x'.repeat(420) + 'Q',
    ].join('\r\n'),
  )
  const ignored = join(folder, 'ignore-check')
  await mkdir(join(ignored, 'scratch'), { recursive: true })
  await mkdir(join(ignored, 'target'))
  await writeFile(join(ignored, '.gitignore'), 'scratch/*\n!scratch/scope-item-keep.rs\n*.skip\n')
  for (const path of [
    'scope-item.rs',
    'scratch/scope-item-hidden.rs',
    'scratch/scope-item-keep.rs',
    'scope-item.skip',
    'target/scope-item-build.rs',
  ]) {
    await writeFile(join(ignored, path), 'ScopedNeedle\n')
  }

  await page.keyboard.press('Control+Shift+f')
  const pathButton = page.getByRole('button', { name: '路径筛选', exact: true })
  if ((await pathButton.getAttribute('aria-expanded')) !== 'true') await pathButton.click()
  const include = page.getByLabel('包含的文件', { exact: true })
  const exclude = page.getByLabel('排除的文件', { exact: true })
  await include.fill('./src/detection/diagnostics.rs')
  await exclude.fill('')
  const option = (name) => page.getByRole('button', { name, exact: true })
  const sensitive = option('区分大小写')
  const whole = option('全词匹配')
  const regex = option('正则表达式')
  const respect = page.getByRole('switch', { name: '遵循 .gitignore', exact: true })
  for (const control of [sensitive, whole, regex])
    assert.equal(await control.getAttribute('aria-pressed'), 'false')
  assert.equal(await respect.isChecked(), false)
  async function expectMarks(values) {
    const message = await complete()
    assert.ok(message.includes(values.length + ' 处匹配'), message)
    const section = await expand('diagnostics.rs')
    assert.deepEqual(await section.locator('.match-hit mark').allTextContents(), values)
    return section
  }
  await field.fill('body')
  await expectMarks(['Body', 'body', 'BODY', 'body', 'body'])
  await sensitive.click()
  await expectMarks(['body', 'body', 'body'])
  await whole.click()
  await expectMarks(['body'])
  await sensitive.click()
  await expectMarks(['Body', 'body', 'BODY'])
  await whole.click()
  await regex.click()
  await field.fill('[broken')
  await page.locator('.search-error[role=alert]').waitFor()
  assert.equal(await field.getAttribute('aria-invalid'), 'true')
  assert.equal(await page.locator('.match-hit').count(), 0)
  await field.fill('error_[0-9]+')
  const section = await expectMarks(['error_4', 'ERROR_404', 'error_12345'])
  await page.locator('.search-error[role=alert]').waitFor({ state: 'hidden' })
  await section.locator('.match-hit').nth(1).click()
  await page.screenshot({ path: join(screenshots, 'r04-match-options.png') })
  await page.keyboard.insertText('已处理')
  await editor
    .locator('.cm-line')
    .filter({ hasText: /^\/\/ error_4 已处理 error_12345$/ })
    .waitFor()
  await page.keyboard.press('Control+z')
  await field.fill('中间码_[0-9]+')
  await expectMarks(['中间码_7', '中间码_404'])
  await field.fill('Zx+Q')
  assert.match(await complete(), /1 处匹配/)
  const long = (await expand('diagnostics.rs')).locator('.match-hit')
  await long.click()
  await page.keyboard.insertText('LONG_OK')
  await editor
    .locator('.cm-line')
    .filter({ hasText: /^\/\/ LONG_OK$/ })
    .waitFor()
  await page.keyboard.press('Control+z')
  await field.fill('^')
  assert.match(await complete(), /4 处匹配/)
  const anchors = (await expand('diagnostics.rs')).locator('.match-hit')
  assert.equal(await anchors.locator('mark.empty-match').count(), 4)
  await anchors.nth(1).click()
  await page.keyboard.insertText('|')
  await editor
    .locator('.cm-line')
    .filter({ hasText: '|// error_4 ERROR_404 error_12345' })
    .waitFor()
  await page.keyboard.press('Control+z')
  await regex.click()

  await include.fill('./src/detection/ignore-check/**')
  await field.fill('scopedneedle')
  assert.match(await complete(), /5 个文件，5 处匹配/)
  await respect.click()
  assert.match(await complete(), /2 个文件，2 处匹配/)
  await respect.click()
  assert.match(await complete(), /5 个文件，5 处匹配/)
  await exclude.fill('*.skip')
  assert.match(await complete(), /4 个文件，4 处匹配/)
  await option('文件名').click()
  const filename = page.getByLabel('搜索文件名')
  await filename.fill('scope-item')
  assert.match(await complete(), /4 个文件/)
  assert.ok(!(await respect.isChecked()))
  await respect.click()
  assert.match(await complete(), /2 个文件/)
  await option('文件内容').click()
  assert.match(await complete(), /2 个文件，2 处匹配/)
  assert.ok(await respect.isChecked())
  console.log('默认忽略大小写、全词、正则、长与零宽命中真实选区、.gitignore 开关及路径条件组合通过')
}

try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.waitFor()
  await page.keyboard.press('Control+Shift+f')
  const field = page.getByLabel('搜索文件内容')
  const summary = page.locator('.search-summary')
  const group = (name) =>
    page.locator('.match-list section').filter({ has: page.getByText(name, { exact: true }) })
  async function complete() {
    await page.locator('.search-results[aria-busy="false"]').waitFor()
    return summary.innerText()
  }
  async function expand(name) {
    const section = group(name)
    const button = section.locator('.group-toggle')
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
    return section
  }

  await field.evaluate((input) => {
    input.addEventListener(
      'input',
      () => {
        const start = performance.now()
        const container = document.querySelector('.search-results')
        const timing = { firstMs: null, completeMs: null }
        window.searchTiming = timing
        const observer = new MutationObserver(() => {
          if (container.querySelector('.match-hit') && timing.firstMs === null)
            timing.firstMs = Math.round(performance.now() - start)
          if (timing.firstMs !== null && container.getAttribute('aria-busy') === 'false') {
            timing.completeMs = Math.round(performance.now() - start)
            observer.disconnect()
          }
        })
        observer.observe(container, { childList: true, subtree: true, attributes: true })
      },
      { once: true },
    )
  })
  await field.fill(query)
  assert.match(await complete(), /4 个文件，5 处匹配/)
  console.log('输入到首批结果与搜索完成（毫秒）', await page.evaluate(() => window.searchTiming))
  assert.match(await summary.innerText(), /2 项已跳过/)
  await page.getByRole('button', { name: '折叠全部结果' }).click()
  assert.equal(await page.locator('.match-hit').count(), 0)
  const file = await expand('signal.rs')
  assert.equal(await file.locator('small').innerText(), '2')
  const second = file.locator('.match-hit').nth(1)
  assert.equal(await second.getAttribute('data-column'), String(prefix.length + query.length + 1))
  await second.click()
  await page.locator('.shell > footer').filter({ hasText: '行 2，列 11' }).waitFor()
  for (const name of ['sensor.xml', '标定记录.txt', '采样记录.txt']) await expand(name)
  await page.screenshot({ path: join(screenshots, 'r03-project-search.png') })
  const large = await expand('采样记录.txt')
  await large.locator('.match-hit').click()
  const dialog = page.getByRole('dialog', { name: '大文件匹配片段' })
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /第 1584001 行，第 4 列/)
  assert.equal(await dialog.locator('mark').innerText(), query)
  await page.screenshot({ path: join(screenshots, 'r03-large-match.png') })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  await second.click()
  await page.keyboard.insertText('压力')
  await editor.locator('.cm-line').filter({ hasText: '// 🚙 传感器、压力' }).waitFor()
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('fn update() { /* 修改中的信号 */ }')
  await page.locator('.tab-current .dirty').waitFor()
  await field.fill('修改中的信号')
  assert.match(await complete(), /1 个文件，1 处匹配/)
  assert.equal(await group('signal.rs').count(), 1)
  await field.fill(query)
  assert.match(await complete(), /3 个文件，3 处匹配/)
  assert.equal(await group('signal.rs').count(), 0)
  await field.fill('channel_tick')
  assert.match(await complete(), /前 10,?000 处匹配/)
  const batch = await expand('批量.txt')
  const displayed = await batch.locator('.match-hit').count()
  assert.ok(displayed > 0 && displayed < 100)
  await batch.getByRole('button', { name: '下一页匹配' }).click()
  assert.equal(
    await batch.locator('.match-hit').first().getAttribute('data-line'),
    String(displayed),
  )

  await field.fill('calibration')
  await page.getByRole('button', { name: '停止搜索' }).click()
  await summary.filter({ hasText: '已停止' }).waitFor()
  await field.fill('channel_tick')
  await field.fill('修改中的信号')
  assert.match(await complete(), /1 个文件，1 处匹配/)
  await page.getByRole('button', { name: '重新搜索' }).click()
  assert.match(await complete(), /1 个文件，1 处匹配/)
  await page.getByRole('button', { name: '清除搜索' }).click()
  assert.equal(await field.inputValue(), '')
  assert.equal(await page.locator('.match-list section').count(), 0)
  const named = join(project, '标定表')
  await mkdir(named)
  for (let n = 0; n < 100; n++)
    await writeFile(join(named, '标定_' + String(n).padStart(3, '0') + '.csv'), '')
  await page.getByRole('button', { name: '文件名', exact: true }).click()
  const filename = page.getByLabel('搜索文件名')
  await page.evaluate(() => {
    window.filenameBatches = []
    window.releaseFilenameBatches = window.chert.onSearchBatch((batch) => {
      if (batch.paths) window.filenameBatches.push(batch.paths)
    })
  })
  await filename.fill('标定_')
  const exactlyAtLimit = await complete()
  assert.match(exactlyAtLimit, /100 个文件/)
  assert.doesNotMatch(exactlyAtLimit, /前 100/)
  const fileBatches = await page.evaluate(() => {
    window.releaseFilenameBatches()
    return window.filenameBatches
  })
  assert.ok(fileBatches.some(batch => batch.length > 0 && batch.length < 100))
  assert.ok(fileBatches.flat().every(path => /标定_\d{3}\.csv$/.test(path)))
  await writeFile(join(named, '标定_100.csv'), '')
  await page.getByRole('button', { name: '重新搜索' }).click()
  assert.match(await complete(), /前 100 个文件/)
  assert.equal(
    await page
      .locator('button.result')
      .first()
      .locator('span')
      .innerText()
      .then((text) => text.split('\n')[0]),
    '标定_000.csv',
  )
  const earlierFolder = join(project, 'aaa-obsolete')
  const laterFolder = join(project, 'zzz-current')
  await mkdir(earlierFolder)
  await mkdir(laterFolder)
  await Promise.all([
    writeFile(join(laterFolder, 'abc.c'), ''),
    writeFile(join(laterFolder, 'abc_main.c'), ''),
    writeFile(join(earlierFolder, 'efghiabc.c'), ''),
    ...Array.from({ length: 101 }, (_, number) =>
      writeFile(join(earlierFolder, 'generated_' + number + '_abc.c'), ''),
    ),
  ])
  const choices = page.locator('.filename-list button.result')
  await filename.fill('ABC')
  assert.match(await complete(), /前 100 个文件/)
  assert.deepEqual(
    (await choices.evaluateAll(nodes => nodes.slice(0, 3).map(node =>
      node.title.split(/[\\/]/).at(-1),
    ))),
    ['abc.c', 'abc_main.c', 'efghiabc.c'],
  )
  await page.getByRole('button', { name: '切换到目录树视图' }).click()
  assert.match(await choices.first().getAttribute('title'), /abc\.c$/)
  await page.getByRole('button', { name: '切换到文件列表视图' }).click()
  await filename.fill('abc.c')
  assert.match(await complete(), /前 100 个文件/)
  assert.equal(await choices.first().getAttribute('title'), join(laterFolder, 'abc.c'))
  await choices.first().click()
  await page.locator('.tab-current').getByTitle(join(laterFolder, 'abc.c'), { exact: true }).waitFor()
  await page.evaluate(() => {
    window.rankedFileChange = false
    const unsubscribe = window.chert.onFileChanges(({ paths }) => {
      if (paths.some(path => path.endsWith('abc_renamed.c'))) {
        window.rankedFileChange = true
        unsubscribe()
      }
    })
  })
  await rename(join(laterFolder, 'abc_main.c'), join(laterFolder, 'abc_renamed.c'))
  await page.waitForFunction(() => window.rankedFileChange)
  await filename.fill('abc_renamed.c')
  assert.match(await complete(), /1 个文件/)
  assert.equal(await choices.first().getAttribute('title'), join(laterFolder, 'abc_renamed.c'))
  await filename.fill('abc_main.c')
  assert.match(await complete(), /未找到匹配文件/)
  const incoming = join(project, '新增目录')
  const moved = join(project, '改名目录')
  await filename.fill('live_update.c')
  assert.match(await complete(), /未找到匹配文件/)
  await mkdir(incoming)
  await writeFile(join(incoming, 'live_update.c'), '')
  await choices.and(page.getByTitle(join(incoming, 'live_update.c'), { exact: true })).waitFor()
  await rename(incoming, moved)
  await choices.and(page.getByTitle(join(moved, 'live_update.c'), { exact: true })).waitFor()
  assert.equal(await choices.count(), 1)
  await rm(join(moved, 'live_update.c'))
  await choices.first().waitFor({ state: 'detached' })
  assert.match(await complete(), /未找到匹配文件/)
  console.log('文件名排序、截断优先级、文件及目录增删改名后自动刷新通过')
  const appFolder = join(project, 'APP')
  const recentFolder = join(project, 'zzz-current')
  const rare = join(appFolder, 'CtAppEcuErrDetect.c')
  const recent = join(recentFolder, 'CtAppEcuErrDetect.c')
  await mkdir(appFolder)
  await Promise.all([writeFile(rare, ''), writeFile(recent, '')])
  await filename.fill('CAEE')
  await complete()
  await choices.and(page.getByTitle(rare, { exact: true })).waitFor()
  await choices.and(page.getByTitle(recent, { exact: true })).waitFor()
  assert.equal(await choices.first().getAttribute('title'), rare)
  await filename.fill('APP/CtApp')
  assert.match(await complete(), /1 个文件/)
  assert.equal(await choices.first().getAttribute('title'), rare)
  await filename.fill('zzz\\CtApp')
  assert.match(await complete(), /1 个文件/)
  await choices.first().click()
  await page.locator('.tab-current').getByTitle(recent, { exact: true }).waitFor()
  await filename.fill('ctecudetect')
  assert.match(await complete(), /2 个文件/)
  assert.equal(await choices.first().getAttribute('title'), recent)
  await filename.fill('APP/CtAppEcuErrDetect.c')
  await complete()
  assert.equal(await choices.first().getAttribute('title'), rare)
  console.log('首字母、跳字符、路径分隔符及同名文件最近访问排序通过')
  await checkPathControls(page, field, complete)
  await checkMatchOptions(page, field, complete, expand, editor)
  assert.deepEqual(errors, [])
  console.log(
    '工程搜索桌面验收通过，已核对逐处定位、分组、大文件片段、未保存内容、分页、停止和刷新。',
  )
} finally {
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((window) => window.destroy()),
  )
  await app.close()
  await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
