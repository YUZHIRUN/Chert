import assert from 'node:assert/strict'
import { enableScriptSyntax } from './bundle-fixtures.mjs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const tempBase = resolve(tmpdir())
const fixture = await mkdtemp(join(tempBase, 'chert-r07-'))
const root = join(fixture, '验收工程')
const assets = join(root, 'assets')
const docs = join(root, '文档')
const guide = join(docs, '指南.md')
const target = join(docs, '细节.md')
const alpha = join(root, '甲.txt')
const beta = join(root, '乙.txt')
const gamma = join(root, '丙.txt')
const longFile = join(root, '长文件.js')
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB6kAAAAASUVORK5CYII='
const article = [
  '# 工作区指南',
  '',
  '[打开详细文档](细节.md#目标标题) · [越界链接](../../范围之外.txt)',
  '',
  '![工程图片](/assets/测试.png)',
  '',
  '<script>globalThis.markdownExecuted = true</script>',
  '',
  '## 交付清单',
  '',
  '- 编辑代码和 Markdown。',
  '- 从搜索结果定位文件。',
  '',
  '| # | 目标 | 出口 | 备注 |',
  '| --- | --- | --- | ---: |',
  '| **V1.0.0** | 产品达到内部工程交付成熟度 | 全部 M0–M26 与下表条件 | 唯一当前发布目标，里程碑通过后仍需检查是否符合发布条件 |',
  '| `V2.0.0` | 文档 | 待定 | 可编辑 |',
  '',
  '| CHERT_BUILD_CONFIGURATION_IDENTIFIER | CHERT_GENERATED_HEADER_OUTPUT_DIRECTORY | CHERT_CLANGD_COMPILATION_DATABASE_SOURCE |',
  '| --- | --- | --- |',
  '| 构建配置 | 生成目录 | 编译数据库 |',
  '',
  ...Array.from({ length: 48 }, (_, index) => '第 ' + (index + 1) + ' 段说明\n'),
  '## 页面末尾',
  '',
  '尾部正文。',
].join('\n')
const screenshots = resolve('artifacts/windows-preview')
await mkdir(assets, { recursive: true })
await mkdir(docs, { recursive: true })
await mkdir(screenshots, { recursive: true })
await Promise.all([
  writeFile(join(assets, '测试.png'), Buffer.from(png, 'base64')),
  writeFile(join(fixture, '范围之外.txt'), '工程外'),
  writeFile(guide, article),
  writeFile(target, '# 详细说明\n\n' + '具体说明\n\n'.repeat(50) + '## 目标标题\n\n跳转目标。'),
  writeFile(alpha, 'alpha needle\n'),
  writeFile(beta, 'beta needle\n'),
  writeFile(gamma, 'gamma needle\n'),
  writeFile(
    longFile,
    Array.from({ length: 4000 }, (_, index) =>
      index < 3900
        ? `const signal${index} = ${index} + ${index};`
        : `const signal${index} = "地图末尾的字符串";`,
    ).join('\n'),
  ),
])
await writeFile(
  join(root, '着色.cpp'),
  [
    '#define VALUE_MASK 0xFFFFu',
    '#define TRACE(value) \\',
    '  debug("quoted \\"text\\"", value, 0xffULL) /* 123 */',
    '#define RAW_FLAG R"raw(#if FAKE_FLAG == 9)raw"',
    '#if ((FEATURE_SWITCH == STD_ON) && (FLAG < 0u))',
    'static VAR(uint8, DEMO_MEM) CurrentSample = FALSE;',
    'static VAR(uint32, DEMO_MEM) NextSample = TRUE;',
    '#endif',
    'unsigned sample(unsigned source) {',
    '  int table[2] = {0xF1u, 0XBBULL};',
    '  return outer((table[source] + (1.25e-1f > 0.0f)), \'[\', "not (a pair)");',
    '}',
  ].join('\n') + '\n',
)
await writeFile(
  join(root, '着色.c'),
  [
    '#define TRACE_MASK 0xF1u',
    'static int LifecycleFault(int Reason, const char *Item)',
    '{',
    '    if (Reason == 0u)',
    '    {',
    '\t\tReason += 1u;',
    '',
    '        /* Nested comment:',
    ' '.repeat(40) + '* nested comment alignment',
    ' '.repeat(40) + '*/',
    '        return Reason;',
    '    }',
    '    return 0u;',
    '}',
    'static const int values[] = { 0,',
    '  1 };                                 /* Referenced by:',
    ' '.repeat(40) + '* top-level comment alignment',
    '',
    ' '.repeat(40) + '*/',
    '/** @brief 描述一个字段。 */',
    'unsigned read_field(struct Record* record) {',
    '    return record->Value;',
    '}',
    'typedef struct {',
    '    boolean NmTimeoutPending;',
    '    uint8 Recoveries;',
    '    uint32 TxEnsuredTicks;',
    '} NetworkStatus;',
    'int pick_stop(int state,',
    '              int fallback) {',
    '    switch (state) {',
    '#if (CANSM_SET_BAUDRATE_API == STD_ON)',
    '        case CANSM_BAUD_STOP:',
    '#endif',
    '        case CANSM_WAKE_STOP:',
    '            if (fallback > 0)',
    '            {',
    ' '.repeat(14),
    '',
    '                return fallback;',
    '',
    '            }',
    '',
    '            return 1;',
    '        default:',
    '            return 0;',
    '    }',
    '}',
    'static VAR(uint8, DEMO_MEM) CurrentPhase = DEFAULT_PHASE;',
    '#if (MODE_ENABLED == STD_ON)',
    'static VAR(boolean, DEMO_MEM) ModeEnabled = (boolean)FALSE;',
    '#endif',
    'static P2CONST(ConfigAlias, DEMO_MEM, DEMO_CONFIG) ActiveConfig = NULL_PTR;',
    '/**',
    ' * @product Demo',
    ' * @module Demo',
    ' */',
    '#define DEFAULT_MODE ((ModeType)0x00u)',
    'typedef P2FUNC(void, DEMO_CODE, ModeChangedCallback)(int mode);',
  ].join('\n'),
)
const env = { ...process.env, CHERT_CLANGD: join(fixture, 'unavailable-clangd.exe') }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page
async function launch(...paths) {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(fixture, 'profile'), ...paths],
    env,
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(14000)
}
const editor = () => page.getByLabel('代码编辑区', { exact: true })
const panel = () => page.getByRole('dialog', { name: '工作台设置' })
const rendered = () => page.getByRole('region', { name: 'Markdown 预览' })
const buttons = (name) => page.getByRole('button', { name, exact: true })
const file = (name) =>
  page
    .getByRole('group', { name: '项目文件', exact: true })
    .getByRole('button', { name, exact: true })
const layoutSetting = (name) => panel().getByRole('switch', { name })
const tab = (name) => panel().getByRole('tab', { name, exact: true })
const choice = (group, label) =>
  panel().getByRole('group', { name: group }).getByRole('button', { name: label, exact: true })
const outline = () => page.getByRole('dialog', { name: '当前文件大纲' })
async function checkIndentGuides(row, levels) {
  const { span, indent } = await row.evaluate((line) => {
    const guide = getComputedStyle(line, '::before')
    const start = line.getBoundingClientRect().left + parseFloat(guide.left)
    const nodes = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      const index = node.data.search(/\S/)
      if (index < 0) continue
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      return { span: parseFloat(guide.width), indent: range.getBoundingClientRect().left - start }
    }
    throw new Error('未找到缩进后的代码')
  })
  const lastGuide = indent * (levels - 1) / levels
  assert.ok(span >= lastGuide + 1 && span <= indent - 1, `${levels} 级缩进线绘制范围异常 ${span} / ${indent}px`)
}
async function checkCodePalette(theme) {
  await editor().focus()
  await page.keyboard.press('Control+Home')
  const comment = editor().locator('.cpp-ink-comment').filter({ hasText: 'Nested comment' }).first()
  const color = node => getComputedStyle(node).color
  const normal = await comment.evaluate(color)
  assert.notEqual(normal, await editor().evaluate(color))
  await page.keyboard.press('Control+a')
  await editor().locator('.cm-chert-selection').first().waitFor()
  const contrast = await page.locator('.code-editor').evaluate((element) => {
    const styles = getComputedStyle(element)
    const luminance = (hex) => {
      const coefficients = [0.2126, 0.7152, 0.0722]
      return coefficients.reduce((sum, coefficient, index) => {
        const offset = 1 + index * 2
        const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255
        const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
        return sum + coefficient * linear
      }, 0)
    }
    const selected = getComputedStyle(element.querySelector('.cm-chert-selection'))
    const syntaxColors = Array.from(styles).filter(name => name.startsWith('--syntax-'))
    const ratio = (foreground, background, source = styles) => {
      const ink = luminance(source.getPropertyValue(foreground).trim())
      const surface = luminance(styles.getPropertyValue(background).trim())
      return (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05)
    }
    return {
      minimum: Math.min(...[...syntaxColors, '--code-ink'].flatMap(name => [
        ratio(name, '--code-canvas'), ratio(name, '--code-line'), ratio(name, '--code-selection', selected),
      ])),
      keyword: ratio('--syntax-key', '--code-canvas'),
      syntaxColors: syntaxColors.length,
      editor: styles.backgroundColor,
      gutter: getComputedStyle(element.querySelector('.cm-gutters')).backgroundColor,
      minimap: getComputedStyle(element.querySelector('.editor-minimap')).backgroundColor,
    }
  })
  assert.equal(await comment.evaluate(color), await editor().evaluate(color))
  await page.keyboard.press('Control+Home')
  assert.equal(await comment.evaluate(color), normal)
  assert.equal(contrast.syntaxColors, 20)
  assert.equal(contrast.editor, contrast.minimap)
  assert.equal(contrast.editor, theme === '浅色' ? 'rgb(247, 246, 241)' : 'rgb(16, 23, 32)')
  assert.equal(contrast.gutter, theme === '浅色' ? 'rgb(240, 239, 234)' : contrast.editor)
  assert.ok(contrast.minimum >= 4.5, String(contrast.minimum))
  assert.ok(contrast.keyword >= 7, String(contrast.keyword))
  const keyword = editor().locator('.cpp-ink-key').getByText('if', { exact: true }).first()
  assert.equal(await keyword.evaluate(node => getComputedStyle(node).fontWeight), '600')
  console.log(theme + '正文、当前行、选区最低对比度 ' + contrast.minimum.toFixed(2) +
    ':1，关键字对比度 ' + contrast.keyword.toFixed(2) + ':1。')
}

async function openTree() {
  const button = buttons('工程文件树')
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click()
}
async function search() {
  const button = buttons('在工程中搜索')
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click()
  await page.getByLabel('搜索文件内容').fill('needle')
  await buttons('在编辑区查看片段').waitFor()
}

try {
  await launch(root, guide)
  const controls = page.getByRole('group', { name: 'Markdown 显示方式' })
  const splitPreview = controls.getByRole('button', { name: 'Markdown 并排预览', exact: true })
  const fullPreview = controls.getByRole('button', { name: 'Markdown 预览', exact: true })
  const viewer = rendered()
  await viewer.getByRole('heading', { name: '工作区指南' }).waitFor()
  await editor().waitFor({ state: 'hidden' })
  assert.equal(await fullPreview.getAttribute('aria-pressed'), 'true')
  assert.equal(await splitPreview.getAttribute('aria-pressed'), 'false')
  assert.equal(await controls.locator('button svg').count(), 2)
  assert.equal((await controls.innerText()).trim(), '')
  await page.keyboard.press('Control+f')
  const findField = page.getByLabel('文件内查找', { exact: true })
  await findField.waitFor()
  await editor().waitFor()
  assert.equal(await splitPreview.getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await findField.waitFor({ state: 'hidden' })
  await viewer.getByRole('cell', { name: '可编辑' }).waitFor()
  await viewer.evaluate((preview) => { preview.style.maxWidth = '320px' })
  try {
    const versions = viewer.getByRole('cell', { name: /^V[12]\.0\.0$/ })
    assert.deepEqual(await versions.evaluateAll((cells) => cells.map((cell) => {
      const range = document.createRange()
      range.selectNodeContents(cell.firstElementChild)
      return new Set(Array.from(range.getClientRects(), ({ top }) => top)).size
    })), [1, 1], '窄预览中粗体和行内代码的版本号保持完整')
    const description = viewer.getByRole('cell', { name: /唯一当前发布目标/ })
    assert.ok(await description.evaluate((cell) => {
      const range = document.createRange()
      range.selectNodeContents(cell)
      return new Set(Array.from(range.getClientRects(), ({ top }) => top)).size > 1
    }), '长说明可自然换行')
    const wideTable = viewer.getByRole('table').filter({ hasText: 'CHERT_BUILD_CONFIGURATION_IDENTIFIER' })
    assert.ok(await wideTable.evaluate((table) => {
      const scrollArea = table.parentElement
      scrollArea.scrollLeft = 50
      return scrollArea.scrollLeft > 0
    }), '宽表格可独立横向滚动')
    assert.ok(await viewer.evaluate((preview) => preview.scrollWidth === preview.clientWidth),
      '宽表格不会把预览页面撑宽')
  } finally {
    await viewer.evaluate((preview) => { preview.style.maxWidth = '' })
  }
  await viewer.getByRole('img', { name: '工程图片' }).waitFor()
  await page.waitForFunction(
    () => document.querySelector('.markdown-content img')?.naturalWidth > 0,
  )
  assert.equal(await viewer.locator('script').count(), 0)
  assert.equal(await page.evaluate(() => globalThis.markdownExecuted), undefined)
  await page.screenshot({ path: join(screenshots, 'r07-markdown.png'), animations: 'disabled' })
  await page.locator('.editor-navigation').screenshot({
    path: join(screenshots, 'r07-markdown-toolbar.png'),
    animations: 'disabled',
  })
  await viewer.getByRole('link', { name: '越界链接' }).click()
  await page.getByRole('alert').filter({ hasText: '工程之外' }).waitFor()
  await page.getByRole('region', { name: '工作台通知提示', exact: true })
    .getByRole('button', { name: '收起通知提示', exact: true }).click()
  const divider = page.getByRole('separator', { name: '调整源码与 Markdown 预览宽度' })
  await divider.focus()
  const width = Number(await divider.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowRight')
  assert.ok(Number(await divider.getAttribute('aria-valuenow')) > width)
  await editor().focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n## 实时草稿\n\n保存之前也能看到。')
  await viewer.getByRole('heading', { name: '实时草稿' }).waitFor()
  assert.equal(await readFile(guide, 'utf8'), article)
  await page.keyboard.press('Control+F12')
  await outline().getByRole('option', { name: '页面末尾', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.markdown-render').scrollTop > 100)
  await fullPreview.click()
  await editor().waitFor({ state: 'hidden' })
  assert.equal(await fullPreview.getAttribute('aria-pressed'), 'true')
  assert.equal(await splitPreview.getAttribute('aria-pressed'), 'false')
  await fullPreview.click()
  await editor().waitFor()
  await viewer.waitFor({ state: 'hidden' })
  assert.equal(await fullPreview.getAttribute('aria-pressed'), 'false')
  await fullPreview.click()
  await editor().waitFor({ state: 'hidden' })
  await viewer.getByRole('link', { name: '打开详细文档' }).click()
  await viewer.getByRole('heading', { name: '详细说明' }).waitFor()
  await page.waitForFunction(() => document.querySelector('.markdown-render').scrollTop > 100)
  await splitPreview.click()
  await editor().waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 540))
  await page.waitForFunction(() => window.innerWidth <= 760)
  const sourceBox = await editor().boundingBox()
  const previewBox = await viewer.boundingBox()
  assert.ok(sourceBox.x < previewBox.x && sourceBox.width > 130 && previewBox.width > 130)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 800))
  console.log('Markdown 实时并排、预览模式、目录跳转、工程图片和脚本隔离通过。')

  await search()
  await buttons('在编辑区查看片段').click()
  const fragments = page.getByRole('region', { name: '多文件片段视图' })
  await fragments.getByRole('heading', { name: '甲.txt' }).waitFor()
  await fragments.getByRole('heading', { name: '乙.txt' }).waitFor()
  await fragments
    .locator('.snippet-file')
    .filter({ hasText: '甲.txt' })
    .getByRole('button', { name: '跳到第 1 行第 7 列' })
    .click()
  await editor().getByText('alpha needle').waitFor()
  await editor().focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('未保存内容')
  await search()
  await buttons('在编辑区查看片段').click()
  const editMatch = async (filename, value) => {
    const group = fragments.locator('.snippet-file').filter({ hasText: filename })
    await group.getByRole('button', { name: '编辑第 1 行的匹配' }).click()
    await group.getByRole('textbox', { name: '编辑第 1 行的匹配' }).fill(value)
  }
  await editMatch('甲.txt', '甲修改')
  await page.getByRole('button', { name: '关闭多文件片段' }).click()
  const confirmation = page.getByRole('alertdialog', { name: '放弃未保存的修改？' })
  await confirmation.getByRole('button', { name: '继续编辑' }).click()
  await fragments.getByText('甲修改', { exact: true }).waitFor()
  await editMatch('乙.txt', '乙修改')
  await editMatch('丙.txt', '丙修改')
  await writeFile(gamma, '外部更改\n')
  await page.screenshot({ path: join(screenshots, 'r07-snippets.png'), animations: 'disabled' })
  await fragments.getByRole('button', { name: '应用 3 处编辑' }).click()
  await fragments.getByRole('status').filter({ hasText: '已更新 2 个文件' }).waitFor()
  await fragments.locator('h3').filter({ hasText: '甲.txt' }).getByText('待保存').waitFor()
  await fragments.locator('h3').filter({ hasText: '乙.txt' }).getByText('已写入磁盘').waitFor()
  for (const [name, replacement] of [['甲.txt', '甲修改'], ['乙.txt', '乙修改'], ['丙.txt', '丙修改']]) {
    const group = fragments.locator('.snippet-file').filter({ hasText: name })
    assert.equal(await group.locator('mark').innerText(), replacement)
  }
  assert.equal(await fragments.locator('.snippet-report li').count(), 1)
  assert.equal(await fragments.locator('.snippet-row .snippet-state').count(), 0)
  await page.screenshot({ path: join(screenshots, 'r07-snippets-result.png'), animations: 'disabled' })
  assert.equal(await readFile(alpha, 'utf8'), 'alpha needle\n')
  assert.equal(await readFile(beta, 'utf8'), 'beta 乙修改\n')
  assert.equal(await readFile(gamma, 'utf8'), '外部更改\n')
  const conflict = fragments.locator('.snippet-report li').filter({ hasText: '丙.txt' })
  assert.match(await conflict.innerText(), /变化|冲突|失效|匹配/)
  await buttons('关闭多文件片段').click()
  await confirmation.getByRole('button', { name: '放弃修改' }).click()
  await editor().getByText('alpha 甲修改').waitFor()
  await editor().getByText('未保存内容').waitFor()
  await editor().focus()
  await page.keyboard.press('Control+z')
  await editor().getByText('alpha needle').waitFor()
  console.log('多文件片段定位、草稿保护、按文件写入、已打开文件的撤销通过。')

  await openTree()
  await buttons('工作台设置').click()
  await panel().getByRole('button', { name: '深色', exact: true }).click()
  await choice('界面字体', '微软雅黑').click()
  await choice('文件图标', '单色线框').click()
  await tab('编辑器').click()
  await choice('代码字体', 'Consolas').click()
  await layoutSetting('显示小地图').click()
  assert.equal(await panel().locator('#prefs-editor').getByText(/C\/C\+\+/).count(), 0)
  await tab('语言工具').click()
  await panel().getByRole('button', { name: 'C/C++', exact: true }).click()
  const syntaxSwitch = () => panel().getByRole('switch', { name: '语法着色', exact: true })
  assert.equal(await syntaxSwitch().getAttribute('aria-checked'), 'true')
  await tab('工作台布局').click()
  await choice('侧栏位置', '右侧').click()
  await layoutSetting('在标题栏显示工程名').click()
  await layoutSetting('显示底部状态栏').click()
  await page.screenshot({
    path: join(screenshots, 'r07-layout-settings.png'),
    animations: 'disabled',
  })
  await panel().getByRole('button', { name: '完成' }).click()
  assert.equal(await page.locator('.project-chip').count(), 0)
  assert.equal(await page.locator('.shell > footer').count(), 0)
  assert.equal(await page.locator('.shell').getAttribute('data-file-icons'), 'mono')
  assert.match(
    await page.locator('html').evaluate((node) => getComputedStyle(node).fontFamily),
    /Microsoft YaHei UI/,
  )
  await enableScriptSyntax(app, page)
  await file('长文件.js').click()
  await controls.waitFor({ state: 'hidden' })
  assert.match(
    await page.locator('.cm-scroller').evaluate((node) => getComputedStyle(node).fontFamily),
    /Consolas/,
  )
  const minimap = page.getByRole('scrollbar', { name: '编辑器小地图' })
  await minimap.waitFor()
  assert.equal(await minimap.getAttribute('aria-valuemax'), '4000')
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.editor-minimap canvas')
    const hex = getComputedStyle(canvas).getPropertyValue('--syntax-str').trim()
    const rgb = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16))
    const top = Math.floor(canvas.height * 0.98)
    const pixels = canvas
      .getContext('2d')
      .getImageData(0, top, canvas.width, canvas.height - top).data
    for (let pixel = 0; pixel < pixels.length; pixel += 4) {
      if (
        pixels[pixel + 3] > 230 &&
        rgb.every((value, index) => Math.abs(pixels[pixel + index] - value) <= 2)
      )
        return true
    }
    return false
  })
  await minimap.focus()
  await page.keyboard.press('End')
  await page.waitForFunction(
    () => Number(document.querySelector('.editor-minimap').getAttribute('aria-valuenow')) > 3900,
  )
  await page.screenshot({ path: join(screenshots, 'r07-minimap.png'), animations: 'disabled' })
  const box = await minimap.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3)
  await page.waitForFunction(() => {
    const line = Number(document.querySelector('.editor-minimap').getAttribute('aria-valuenow'))
    return line > 1000 && line < 1500
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 540))
  const side = await page.locator('#workspace-sidebar').boundingBox()
  const main = await page.locator('main').boundingBox()
  assert.ok(side.x >= main.x + main.width - 1)
  const sideDivider = page.getByRole('separator', { name: '调整侧栏宽度' })
  await sideDivider.focus()
  const before = Number(await sideDivider.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowLeft')
  assert.ok(Number(await sideDivider.getAttribute('aria-valuenow')) > before)
  await app.close()
  app = null
  await launch()
  await editor().waitFor()
  await page.getByRole('scrollbar', { name: '编辑器小地图' }).waitFor()
  assert.equal(await page.locator('.body.sidebar-right').count(), 1)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  assert.equal(await page.locator('.shell').getAttribute('data-file-icons'), 'mono')
  assert.equal(await page.locator('.project-chip').count(), 0)
  assert.equal(await page.locator('.shell > footer').count(), 0)
  assert.match(
    await page.locator('.cm-scroller').evaluate((node) => getComputedStyle(node).fontFamily),
    /Consolas/,
  )
  await page.locator('.tabs').getByTitle(target, { exact: true }).click()
  await rendered().getByRole('heading', { name: '详细说明' }).waitFor()
  await editor().waitFor()
  assert.equal(
    await page
      .getByRole('button', { name: 'Markdown 并排预览', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  )
  await buttons('工作台设置').click()
  assert.equal(await choice('界面字体', '微软雅黑').getAttribute('aria-pressed'), 'true')
  console.log('小地图键盘与鼠标导航、独立字体、窄窗口右侧布局及重启后的偏好恢复通过。')
  await panel().getByRole('button', { name: '完成' }).click()
  await openTree()
  await file('着色.cpp').click()
  await editor().getByText('VALUE_MASK', { exact: true }).waitFor()
  const ink = (row, kind) =>
    editor()
      .locator('.cm-line')
      .filter({ hasText: row })
      .locator('.cpp-ink-' + kind)
  await ink('VALUE_MASK', 'number').getByText('0xFFFFu', { exact: true }).waitFor()
  assert.deepEqual(await ink('quoted', 'number').allTextContents(), ['0xffULL'])
  assert.deepEqual(await ink('int table', 'number').allTextContents(), ['2', '0xF1u', '0XBBULL'])
  assert.deepEqual(await ink('return outer', 'number').allTextContents(), ['1.25e-1f', '0.0f'])
  assert.ok(await ink('return outer', 'bracket-4').count() > 0)
  assert.deepEqual(await ink('FLAG <', 'operator').allTextContents(), ['==', '&&', '<'])
  await editor().locator('.cpp-ink-macro').getByText('FEATURE_SWITCH', { exact: true }).waitFor()
  await editor().locator('.cpp-ink-operator').getByText('==', { exact: true }).waitFor()
  await editor()
    .locator('.cpp-ink-string')
    .getByText(/FAKE_FLAG/)
    .waitFor()
  assert.equal(
    await editor().locator('.cpp-ink-macro').getByText('FAKE_FLAG', { exact: true }).count(),
    0,
  )
  assert.deepEqual(await ink('int table', 'type').allTextContents(), ['int'])
  assert.equal(
    await editor()
      .locator('.cm-line')
      .filter({ hasText: 'int table' })
      .evaluate((line) => line.style.getPropertyValue('--chert-indent-width')),
    '2ch',
  )
  await checkIndentGuides(editor().locator('.cm-line').filter({ hasText: 'int table' }), 1)
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.editor-minimap canvas')
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    return ['macro', 'number', 'call', 'string'].every((kind) => {
      const token = document.querySelector('.cm-content .cpp-ink-' + kind)
      if (!token) return false
      const rgb = getComputedStyle(token).color.match(/\d+/g).map(Number)
      for (let pixel = 0; pixel < pixels.length; pixel += 4) {
        if (
          pixels[pixel + 3] > 230 &&
          rgb.every((value, index) => Math.abs(pixels[pixel + index] - value) <= 2)
        )
          return true
      }
      return false
    })
  })
  await file('着色.c').click()
  const functionName = editor()
    .locator('.cpp-syntax-token.cpp-ink-call')
    .getByText('LifecycleFault', { exact: true })
  await functionName.waitFor()
  const docTag = editor()
    .locator('.cpp-syntax-token.cpp-ink-doc-tag')
    .getByText('@brief', { exact: true })
  const member = editor()
    .locator('.cpp-syntax-token.cpp-ink-member')
    .getByText('Value', { exact: true })
  await docTag.waitFor()
  await member.waitFor()
  const inkColor = (node) => getComputedStyle(node).color
  assert.notEqual(await docTag.evaluate(inkColor), await member.evaluate(inkColor))
  assert.notEqual(await member.evaluate(inkColor), await editor().evaluate(inkColor))
  await editor().focus()
  await page.keyboard.press('Control+End')
  const structural = (line, role, text) =>
    editor()
      .locator('.cm-line')
      .filter({ hasText: line })
      .locator('.cpp-syntax-token.cpp-ink-' + role)
      .getByText(text, { exact: true })
  await structural('case CANSM_BAUD_STOP:', 'key', 'case').waitFor()
  await structural('case CANSM_WAKE_STOP:', 'key', 'case').waitFor()
  await structural('default:', 'key', 'default').waitFor()
  const deepReturn = editor().locator('.cm-line').filter({ hasText: 'return fallback;' })
  await checkIndentGuides(deepReturn, 4)
  assert.deepEqual(
    await deepReturn.evaluate((line) => {
      const start = line.previousElementSibling.previousElementSibling
      const rows = []
      for (let row = start; rows.length < 6; row = row.nextElementSibling)
        rows.push(row.style.getPropertyValue('--chert-indent-end'))
      return rows
    }),
    ['16ch', '16ch', '16ch', '16ch', '12ch', '12ch'],
  )
  assert.equal(
    await editor()
      .locator('.cm-line')
      .filter({ hasText: 'int fallback)' })
      .evaluate((node) => node.style.getPropertyValue('--chert-indent-end')),
    '4ch',
  )
  await structural('boolean NmTimeoutPending;', 'type', 'boolean').waitFor()
  await structural('uint8 Recoveries;', 'type', 'uint8').waitFor()
  await structural('uint32 TxEnsuredTicks;', 'type', 'uint32').waitFor()
  assert.equal(await structural('uint32 TxEnsuredTicks;', 'type', 'TxEnsuredTicks').count(), 0)
  const type = structural('CurrentPhase', 'type', 'uint8')
  await type.waitFor()
  const expectedTypeColor = await type.evaluate((node) => {
    const probe = document.createElement('span')
    probe.style.color = getComputedStyle(node).getPropertyValue('--syntax-type').trim()
    node.appendChild(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  assert.equal(await type.evaluate(inkColor), expectedTypeColor)
  await structural('DEFAULT_MODE ((', 'type', 'ModeType').waitFor()
  await structural('ModeChangedCallback', 'type', 'ModeChangedCallback').waitFor()
  for (const tag of ['@product', '@module'])
    await ink(tag, 'doc-tag').getByText(tag, { exact: true }).waitFor()
  assert.equal(
    await page.locator('.cm-gutters').evaluate((node) => getComputedStyle(node).borderRightWidth),
    '0px',
  )
  await page.keyboard.press('Control+Home')
  const nested = editor().locator('.cm-line').filter({ hasText: 'Reason += 1u;' })
  assert.deepEqual(
    await nested.evaluate((line) => {
      const before = getComputedStyle(line, '::before')
      return {
        width: line.style.getPropertyValue('--chert-indent-width'),
        extent: line.style.getPropertyValue('--chert-indent-end'),
        blank: line.nextElementSibling.style.getPropertyValue('--chert-indent-end'),
        gradient: before.backgroundImage.startsWith('repeating-linear-gradient'),
      }
    }),
    { width: '4ch', extent: '8ch', blank: '8ch', gradient: true },
  )
  await checkIndentGuides(nested, 2)
  const nestedComment = editor().locator('.cm-line').filter({ hasText: 'nested comment alignment' })
  assert.equal(await nestedComment.evaluate((line) => line.style.getPropertyValue('--chert-indent-end')), '8ch')
  const topLevelComment = editor().locator('.cm-line').filter({ hasText: 'top-level comment alignment' })
  assert.deepEqual(
    await topLevelComment.evaluate((line) => [line, line.nextElementSibling, line.nextElementSibling.nextElementSibling]
      .map((row) => row.classList.contains('cm-chert-indent'))),
    [false, false, false],
  )
  await editor().focus()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText('/*\n')
  await editor()
    .locator('.cpp-syntax-token.cpp-ink-comment')
    .filter({ hasText: 'LifecycleFault' })
    .waitFor()
  assert.equal(await functionName.count(), 0)
  await page.keyboard.press('Control+z')
  await functionName.waitFor()
  await buttons('工作台设置').click()
  await tab('语言工具').click()
  assert.equal(await syntaxSwitch().getAttribute('aria-checked'), 'true')
  await syntaxSwitch().click()
  await panel().getByRole('button', { name: '完成' }).click()
  await page.locator('[data-cpp-highlight="tree-sitter"]').waitFor({ state: 'detached' })
  assert.equal(await editor().locator('[class*="cpp-ink-"]').count(), 0)
  assert.equal(
    await nested.evaluate((line) => line.style.getPropertyValue('--chert-indent-end')),
    '8ch',
  )
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.editor-minimap canvas')
    const rgb = getComputedStyle(canvas).color.match(/\d+/g).map(Number)
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let seenText = false
    for (let pixel = 0; pixel < pixels.length; pixel += 4) {
      if (pixels[pixel + 3] <= 230) continue
      if (!rgb.every((value, index) => Math.abs(pixels[pixel + index] - value) <= 2)) return false
      seenText = true
    }
    return seenText
  })
  assert.equal(
    await page.evaluate(() => localStorage.getItem('chert.cppSyntaxHighlighting')),
    'false',
  )
  await buttons('工作台设置').click()
  await tab('语言工具').click()
  await syntaxSwitch().click()
  await panel().getByRole('button', { name: '完成' }).click()
  await functionName.waitFor()
  console.log('C/C++ 默认 Tree-sitter、条件编译 case、声明类型、单色回退、缩进线和小地图配色通过。')
  await checkCodePalette('深色')
  await buttons('工作台设置').click()
  await tab('外观').click()
  await choice('文件图标', '类型彩色').click()
  const cppGlyph = file('着色.cpp').locator('.chert-file-glyph[data-type="cpp"]')
  const fileTone = (glyph) => getComputedStyle(glyph).getPropertyValue('--file-tone').trim()
  assert.equal(await cppGlyph.evaluate(fileTone), '#7db5ff')
  const condition = editor().locator('.cm-line').filter({ hasText: 'if (Reason == 0u)' })
  const scopes = () => condition.locator('.cpp-syntax-token').evaluateAll((nodes) =>
    nodes.map((node) => ({
      text: node.textContent,
      scope: node.dataset.syntaxScope,
      classes: node.className,
    })),
  )
  const darkScopes = await scopes()
  const symbolMatchesLineWeight = (node) =>
    getComputedStyle(node).fontWeight === getComputedStyle(node.closest('.cm-line')).fontWeight
  assert.equal(await functionName.evaluate(symbolMatchesLineWeight), true)
  assert.ok(darkScopes.some(({ classes }) => classes.includes('cpp-ink-bracket-')))
  await panel().getByRole('button', { name: '浅色', exact: true }).click()
  await panel().getByRole('button', { name: '完成' }).click()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  assert.deepEqual(await scopes(), darkScopes)
  assert.equal(await functionName.evaluate(symbolMatchesLineWeight), true)
  assert.equal(await cppGlyph.evaluate(fileTone), '#195daf')
  await file('着色.c').locator('.chert-file-glyph[data-type="c"]').waitFor()
  await checkCodePalette('浅色')
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText().catch(String)).slice(-5000))
    await page.screenshot({ path: join(screenshots, 'r07-failed.png') }).catch(console.error)
  }
  throw error
} finally {
  if (app) await app.close()
  const targetPath = resolve(fixture)
  if (dirname(targetPath) === tempBase && basename(targetPath).startsWith('chert-r07-'))
    await rm(targetPath, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
