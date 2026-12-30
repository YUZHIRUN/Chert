import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import executablePath from 'electron'
import { fixtureElectron as electron } from './fixture-electron.mjs'

const runDir = await mkdtemp(join(tmpdir(), 'chert-r02-'))
const roots = ['动力', '车身'].map((area) => join(runDir, area, '控制器'))
const isolatedRoot = join(runDir, '仪表')
const primaryFile = join(roots[0], 'signal.rs')
const duplicate = roots.map((root) => join(root, 'ports.toml'))
const pinnedFile = join(roots[1], 'matrix.toml')
const keptFile = join(roots[0], 'filters.toml')
const longNames = [
  'motor_controller_calibration_constants.rs',
  'communication_channel_diagnostics.rs',
  'network_configuration_export.rs',
  'battery_voltage_validation_rules.rs',
]
const screenshots = resolve('artifacts/windows-preview')
const draftText = '仪表窗口的未命名草稿'
const extraLine = '// 待确认的标定值'
const primarySource =
  [
    'pub fn signal(identifier: u32) -> u32 {',
    '    identifier',
    '}',
    ...Array.from(
      { length: 180 },
      (_, index) => 'pub const CHANNEL_' + (index + 1) + ': u32 = ' + (index + 1) + ';',
    ),
  ].join('\n') + '\n'
const editorGroups = '.editor-group'
const errors = []
let app

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
async function launch(...paths) {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(runDir, 'profile'), ...paths],
    env,
    timeout: 30000,
  })
  const attached = new Set()
  function observe(page) {
    if (attached.has(page)) return
    attached.add(page)
    page.setDefaultTimeout(10000)
    page.on('pageerror', (error) => errors.push(error.message))
  }
  app.on('window', observe)
  const first = await app.firstWindow()
  for (const page of app.windows()) observe(page)
  return first
}
async function quitNormally() {
  await app.close()
  app = undefined
}
async function menu(page, section, item) {
  await page.locator('nav.menus').getByRole('button', { name: section, exact: true }).click()
  await page.getByRole('menuitem', { name: item }).click()
}
async function pickDirectory(page, item, path) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
  await menu(page, '文件', item)
}
function treeRow(page, path) {
  return page.getByTitle(path, { exact: true }).and(page.locator('.tree-row'))
}
function tabFor(group, path) {
  return group.getByTitle(path, { exact: true }).and(group.locator('.tab > button:first-child'))
}
async function checkRemoveProject(page) {
  const project = roots[1]
  const projectFile = tabFor(page, pinnedFile)
  const otherFile = tabFor(page, primaryFile)
  const groups = page.locator(editorGroups)
  const left = groups.first()
  const right = groups.nth(1)
  const fileTreeButton = page.getByRole('button', { name: '工程文件树', exact: true })
  const sourceControlButton = page.getByRole('button', { name: '源代码管理', exact: true })
  const confirmation = page.getByRole('alertdialog', { name: '移除工程并放弃未保存的修改？', exact: true })
  const rootRow = treeRow(page, project)
  const draft = 'mode = "unsaved"'
  const gitFile = join(project, 'route-changes.txt')
  await writeFile(gitFile, 'baseline route\n')
  const git = (...args) => execFileSync('git', ['-C', project,
    '-c', 'user.name=Chert workspace test', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + join(project, '.git', 'fixture-hooks'),
    ...args], { stdio: 'ignore' })
  git('init', '-q')
  git('add', '--', 'route-changes.txt')
  git('commit', '-qm', 'Add route sample')
  await writeFile(gitFile, 'updated route\n')

  if (!(await rootRow.isVisible())) await fileTreeButton.click()
  if (!(await treeRow(page, pinnedFile).isVisible())) await rootRow.click()
  await tabFor(left, primaryFile).click()
  await treeRow(page, pinnedFile).dblclick()
  await left.getByLabel('代码编辑区').press('Control+Home')
  await page.keyboard.insertText(draft + '\n')
  await tabFor(right, primaryFile).click()
  await treeRow(page, pinnedFile).dblclick()
  await waitCount(projectFile, 2)

  await sourceControlButton.click()
  await page.getByRole('button', { name: '刷新 Git 状态', exact: true }).click()
  await page.getByRole('button', { name: '查看工作区变更差异 route-changes.txt', exact: true }).click()
  const gitTab = page.getByRole('button', { name: 'route-changes.txt（工作区）', exact: true })
  await gitTab.waitFor()
  await fileTreeButton.click()
  const remove = async () => {
    await rootRow.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '从工作区移除文件夹', exact: true }).click()
  }
  await remove()
  await confirmation.getByText(/车身\/控制器.*matrix\.toml.*未保存/).waitFor()
  await page.screenshot({ path: join(screenshots, 'remove-project-confirmation.png') })
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await confirmation.waitFor({ state: 'hidden' })
  await waitCount(projectFile, 2)
  await gitTab.waitFor()
  await rootRow.waitFor()
  await tabFor(right, pinnedFile).click()
  await right.getByLabel('代码编辑区').getByText(draft, { exact: true }).waitFor()

  await remove()
  await confirmation.getByRole('button', { name: '放弃修改并移除', exact: true }).click()
  await rootRow.waitFor({ state: 'hidden' })
  await waitCount(projectFile, 0)
  await gitTab.waitFor({ state: 'hidden' })
  await treeRow(page, roots[0]).waitFor()
  await waitCount(otherFile, 2)
  await tabFor(right, primaryFile).click()
  await right.getByLabel('代码编辑区').getByText(extraLine, { exact: true }).waitFor()
  assert.equal(await readFile(pinnedFile, 'utf8'), 'mode = "pinned"\n')
  assert.equal(await readFile(gitFile, 'utf8'), 'updated route\n')

  await pickDirectory(page, /添加.*工作区/, project)
  await rootRow.waitFor()
  await remove()
  await rootRow.waitFor({ state: 'hidden' })
  assert.equal(await confirmation.count(), 0)
  await waitCount(otherFile, 2)
  console.log('移除工程关闭所有分栏及 Git 标签、取消保留草稿、确认后保留其他工程和磁盘文件通过')
}

async function checkTabStyle(button, preview, dirty = false) {
  const style = await button.evaluate((element) => {
    const name = element.querySelector('.document-name')
    const marker = getComputedStyle(name, '::after')
    return {
      font: getComputedStyle(name).fontStyle,
      hint: element.getAttribute('aria-description'),
      underline: marker.borderBottomStyle,
      thickness: marker.borderBottomWidth,
    }
  })
  assert.equal(style.font, 'normal')
  if (preview) {
    assert.match(style.hint, /预览/)
    assert.equal(style.underline, 'dashed')
    const thickness = Number.parseFloat(style.thickness)
    assert.ok(thickness > 0 && thickness <= 1.1, '预览虚线应为细线')
  } else {
    assert.equal(style.hint, dirty ? '有未保存的修改' : null)
    assert.notEqual(style.underline, 'dashed')
  }
}
async function goTo(page, line, column) {
  await page.keyboard.press('Control+g')
  await page.getByLabel('跳转到行', { exact: true }).fill(line + ':' + column)
  await page.keyboard.press('Enter')
  await page
    .locator('.shell > footer')
    .filter({ hasText: '行 ' + line + '，列 ' + column })
    .waitFor()
}
async function waitCount(locator, count) {
  if (count > 0) await locator.nth(count - 1).waitFor()
  await locator.nth(count).waitFor({ state: 'detached' })
  assert.equal(await locator.count(), count)
}
const divider = (page) => page.getByRole('separator', { name: '调整侧栏宽度' })
const sidebarWidth = (page) =>
  page.locator('.side').evaluate((el) => el.getBoundingClientRect().width)
const groupWidths = (groups) =>
  groups.evaluateAll((items) => items.map((el) => el.getBoundingClientRect().width))
const divideEditors = (page, index) =>
  page.getByRole('separator', { name: '调整第 ' + index + ' 和第 ' + (index + 1) + ' 栏宽度' })
async function dragDivider(page, locator, distance) {
  const handle = await locator.boundingBox()
  assert.ok(handle)
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + distance, y, { steps: 6 })
  await page.mouse.up()
}
function near(actual, expected, label) {
  assert.ok(
    Math.abs(actual - expected) <= 2,
    label + '（实际 ' + actual + '，预期 ' + expected + '）',
  )
}
async function restoredWindow(root) {
  const until = Date.now() + 10000
  do {
    for (const page of app.windows()) {
      if (await treeRow(page, root).isVisible()) return page
    }
    await delay(80)
  } while (Date.now() < until)
  throw Error('未恢复工程窗口 ' + root)
}

try {
  await Promise.all(
    [...roots, isolatedRoot, screenshots].map((path) => mkdir(path, { recursive: true })),
  )
  await Promise.all([
    writeFile(primaryFile, primarySource),
    ...longNames.map((name) => writeFile(join(roots[0], name), '// ' + name + '\n')),
    writeFile(pinnedFile, 'mode = "pinned"\n'),
    writeFile(keptFile, 'filter = "vehicle"\n'),
    writeFile(duplicate[0], 'name = "动力"\nchannel = "共享索引 A"\n'),
    writeFile(duplicate[1], 'name = "车身"\nchannel = "共享索引 B"\n'),
    writeFile(join(isolatedRoot, 'cluster.txt'), '仪表窗口独立资源\n'),
  ])

  const page = await launch(roots[0])
  await treeRow(page, primaryFile).waitFor()
  await pickDirectory(page, /添加.*工作区/, roots[1])
  await electron.trust(page)
  await waitCount(page.locator('.tree-root'), 2)
  const rootLabels = await page.locator('.tree-root').allTextContents()
  assert.notEqual(rootLabels[0].trim(), rootLabels[1].trim(), '同名工程根的树行应可区分')

  await page.keyboard.press('Control+p')
  await page.getByLabel('搜索文件名').fill('ports.toml')
  const fileResults = page.locator('button.result')
  await waitCount(fileResults, 2)
  assert.equal(new Set((await fileResults.allTextContents()).map((text) => text.trim())).size, 2)
  await fileResults.and(page.getByTitle(duplicate[1], { exact: true })).click()
  await page.locator('.cm-line').filter({ hasText: '共享索引 B' }).waitFor()
  await page.locator('.tab-current.tab-preview').getByTitle(duplicate[1], { exact: true }).waitFor()
  await page.getByRole('button', { name: '显示本栏标签' }).waitFor({ state: 'hidden' })
  const baseTabHeight = await page.locator('.tabs').evaluate((element) => element.clientHeight)

  await page.keyboard.press('Control+Shift+f')
  await page.getByLabel('搜索文件内容').fill('共享索引')
  await waitCount(page.locator('.match-list section'), 2)
  const matchLabels = await page.locator('.match-list h3').allTextContents()
  assert.notEqual(matchLabels[0], matchLabels[1], '同名文件匹配结果的路径应可区分')
  await page.locator('.match-list button').filter({ hasText: '共享索引 A' }).click()
  await page.locator('.shell > footer').filter({ hasText: '行 2' }).waitFor()
  await page.locator('.tab-current.tab-preview').getByTitle(duplicate[0], { exact: true }).waitFor()
  assert.equal(await page.locator('.tab').getByTitle(duplicate[1], { exact: true }).count(), 0)
  await page.getByRole('button', { name: '工程文件树', exact: true }).click()
  await treeRow(page, roots[0]).click()
  await treeRow(page, duplicate[0]).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '定位当前文件' }).click()
  await treeRow(page, duplicate[0]).waitFor()
  assert.equal(
    await treeRow(page, duplicate[0]).evaluate(
      (button) => button === document.activeElement || button.classList.contains('selected'),
    ),
    true,
  )
  console.log('多根、重名文件名/内容搜索和定位通过')

  const groups = page.locator(editorGroups)
  const first = groups.first()
  await treeRow(page, primaryFile).click()
  await first.locator('.tab-current.tab-preview').filter({ hasText: 'signal.rs' }).waitFor()
  assert.equal(await tabFor(first, duplicate[0]).count(), 0, '文件树与搜索应共用预览位')
  await treeRow(page, pinnedFile).click()
  await first.locator('.tab-current.tab-preview').filter({ hasText: 'matrix.toml' }).waitFor()
  await checkTabStyle(tabFor(first, pinnedFile), true)
  assert.equal(await tabFor(first, primaryFile).count(), 0, '新的预览应复用上一个预览位')
  await menu(page, '视图', /^固定标签/)
  await first.locator('.tab-current.tab-pinned').waitFor()
  await checkTabStyle(tabFor(first, pinnedFile), false)
  await treeRow(page, primaryFile).click()
  await first.locator('.tab-current.tab-preview').waitFor()
  await first.getByLabel('代码编辑区').focus()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText(extraLine + '\n')
  await first.locator('.tab-current .dirty').waitFor()
  assert.equal(await first.locator('.tab-current.tab-preview').count(), 0, '编辑后应保留预览文件')
  await checkTabStyle(tabFor(first, primaryFile), false, true)
  await treeRow(page, keptFile).dblclick()
  await tabFor(first, keptFile).waitFor()
  assert.equal(await first.locator('.tab-current.tab-preview').count(), 0, '双击应保留文件')
  await tabFor(first, pinnedFile).click()
  await tabFor(first, primaryFile).click()
  await page.keyboard.down('Control')
  await page.keyboard.press('Tab')
  await page.locator('.tab-switcher[open]').waitFor()
  await page.keyboard.up('Control')
  await first.locator('.tab-current.tab-pinned').waitFor()
  await tabFor(first, primaryFile).click()
  console.log('预览复用、双击保留、编辑保留、固定与 Ctrl+Tab 通过')

  const originalWidth = await sidebarWidth(page)
  const sidebarHandle = divider(page)
  for (const type of ['pointercancel', 'lostpointercapture', 'pointerup']) {
    // Exercise a release coordinate that the browser never delivered in a pointermove.
    await sidebarHandle.evaluate((handle, type) => {
      handle.addEventListener(
        'pointerdown',
        (event) => {
          handle.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerId: event.pointerId,
              pointerType: event.pointerType,
              clientX: event.clientX + 32,
              clientY: event.clientY,
            }),
          )
        },
        { once: true },
      )
    }, type)
    await sidebarHandle.click()
    near(
      await sidebarWidth(page),
      originalWidth + (type === 'pointerup' ? 32 : 0),
      type + ' 结束拖动时的宽度',
    )
  }
  await sidebarHandle.dblclick()
  near(await sidebarWidth(page), originalWidth, '分隔线应恢复默认宽度')
  const editorWidth = () => page.locator('main').evaluate((el) => el.getBoundingClientRect().width)
  const originalEditor = await editorWidth()
  await first.getByLabel('代码编辑区').focus()
  await goTo(page, 8, 3)
  await dragDivider(page, divider(page), 112)
  near(await sidebarWidth(page), originalWidth + 112, '鼠标向右拖动应拓宽文件树')
  near(await editorWidth(), originalEditor - 112, '编辑区应随分隔线等量收窄')
  await dragDivider(page, divider(page), -40)
  const savedWidth = await sidebarWidth(page)
  near(savedWidth, originalWidth + 72, '反向拖动应收窄文件树')
  await first.locator('.tab-current .document-name').filter({ hasText: 'signal.rs' }).waitFor()
  await page.locator('footer').filter({ hasText: '行 8，列 3' }).waitFor()
  const searchButton = page.getByRole('button', { name: '在工程中搜索', exact: true })
  const filesButton = page.getByRole('button', { name: '工程文件树', exact: true })
  await searchButton.click()
  await page.getByLabel('搜索文件内容').waitFor()
  near(await sidebarWidth(page), savedWidth, '搜索和项目树共用侧栏宽度')
  await searchButton.click()
  await divider(page).waitFor({ state: 'hidden' })
  await filesButton.click()
  near(await sidebarWidth(page), savedWidth, '隐藏再展开应保留宽度')
  await divider(page).hover()
  await page.screenshot({ path: join(screenshots, 'workspace-sidebar-resized.png') })

  await menu(page, '视图', /向右拆分/)
  await waitCount(groups, 2)
  const right = groups.nth(1)
  await right.getByLabel('代码编辑区').focus()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText('// 同步\n')
  for (const group of [first, right]) {
    await group.locator('.cm-line').filter({ hasText: '// 同步' }).waitFor()
    await group.locator('.tab-current .dirty').waitFor()
  }
  await first.getByLabel('代码编辑区').focus()
  await page.keyboard.press('Control+z')
  for (const group of [first, right]) {
    await group.locator('.cm-line').filter({ hasText: '// 同步' }).waitFor({ state: 'detached' })
    await group.locator('.cm-line').filter({ hasText: extraLine }).waitFor()
  }
  await page.keyboard.press('Control+Shift+z')
  for (const group of [first, right]) {
    await group.locator('.cm-line').filter({ hasText: '// 同步' }).waitFor()
  }
  await goTo(page, 112, 6)
  await page.waitForFunction(
    () => document.querySelector('.editor-group .cm-scroller').scrollTop > 300,
  )
  await right.getByLabel('代码编辑区').focus()
  await goTo(page, 5, 2)
  const leftScroll = await first.locator('.cm-scroller').evaluate((el) => el.scrollTop)
  const rightScroll = await right.locator('.cm-scroller').evaluate((el) => el.scrollTop)
  assert.ok(leftScroll > rightScroll + 300)
  const geometries = await page.evaluate(() => ({
    width: window.innerWidth,
    closeEdge: document.querySelector('[aria-label="关闭窗口"]').getBoundingClientRect().right,
    mainWidth: document.querySelector('main').getBoundingClientRect().width,
    groups: [...document.querySelectorAll('.editor-group')].map((group) => {
      const { left, right, width } = group.getBoundingClientRect()
      return { left, right, width }
    }),
  }))
  assert.ok(geometries.closeEdge <= geometries.width + 1, '窗口操作区必须位于视口内')
  assert.ok(geometries.groups[1].right <= geometries.width + 1, '右侧分栏必须完整可见')
  const paneWidth = geometries.groups[1].right - geometries.groups[0].left
  assert.ok(Math.abs(paneWidth - geometries.mainWidth) <= 2, '分栏应适配可用主区宽度')
  await page.screenshot({ path: join(screenshots, 'r02-split-workspace.png') })
  console.log('分栏文字同步、独立光标和滚动位置通过')

  const equalWidths = await groupWidths(groups)
  const primaryDivider = divideEditors(page, 1)
  await dragDivider(page, primaryDivider, 64)
  const splitWidths = await groupWidths(groups)
  near(splitWidths[0], equalWidths[0] + 64, '拖动应拓宽左编辑区')
  near(splitWidths[1], equalWidths[1] - 64, '拖动应等量收窄右编辑区')
  await page.locator('.shell > footer').filter({ hasText: '行 5，列 2' }).waitFor()
  await primaryDivider.hover()
  await page.screenshot({ path: join(screenshots, 'r03-editor-divider.png') })

  await menu(page, '视图', /向右拆分/)
  await waitCount(groups, 3)
  const threeWidths = await groupWidths(groups)
  near(threeWidths[0], splitWidths[0], '向右拆分应保留相邻组以外的宽度')
  const secondaryDivider = divideEditors(page, 2)
  await secondaryDivider.press('Home')
  const minimumPane = Number(await secondaryDivider.getAttribute('aria-valuemin'))
  near((await groupWidths(groups))[1], minimumPane, 'Home 应到达相邻组最小宽度')
  await secondaryDivider.press('ArrowRight')
  near((await groupWidths(groups))[1], minimumPane + 16, '方向键应微调相邻组')
  await secondaryDivider.press('End')
  near((await groupWidths(groups))[2], minimumPane, 'End 应保留右组最小宽度')
  await secondaryDivider.dblclick()
  const balanced = await groupWidths(groups)
  near(balanced[1], balanced[2], '双击应等分相邻编辑组')
  near(balanced[0], splitWidths[0], '调整相邻编辑组应保留第三组位置')
  await groups.last().getByLabel('代码编辑区').focus()
  await menu(page, '视图', /关闭编辑器组/)
  await waitCount(groups, 2)
  near((await groupWidths(groups))[1], splitWidths[1], '关闭分栏应将空间还给相邻编辑组')
  await right.getByLabel('代码编辑区').focus()
  await goTo(page, 5, 2)
  console.log('编辑分栏指针拖动、三栏联动、键盘和双击通过', { equalWidths, splitWidths, balanced })

  const opened = app.waitForEvent('window')
  await menu(page, '文件', /新建窗口/)
  const other = await opened
  await other.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  assert.equal(await other.locator('.tree-root').count(), 0)
  await pickDirectory(other, /打开工程/, isolatedRoot)
  await electron.trust(other)
  await treeRow(other, join(isolatedRoot, 'cluster.txt')).waitFor()
  assert.equal(await treeRow(other, roots[0]).count(), 0)
  assert.equal(await treeRow(page, isolatedRoot).count(), 0)
  near(await sidebarWidth(other), originalWidth, '新窗口应使用自己的默认宽度')
  await divider(other).press('ArrowLeft')
  const otherWidth = await sidebarWidth(other)
  near(otherWidth, originalWidth - 16, '左方向键应微调宽度')
  near(await sidebarWidth(page), savedWidth, '两个窗口的侧栏宽度应独立')
  await other.keyboard.press('Control+n')
  await other.getByLabel('代码编辑区').waitFor()
  await other.keyboard.insertText(draftText)
  await other.locator('.tab-current .dirty').waitFor()
  assert.equal(
    await page.locator('.editor-group .cm-content').filter({ hasText: draftText }).count(),
    0,
  )
  const getScroll = (group) => group.locator('.cm-scroller').evaluate((el) => el.scrollTop)
  const beforeQuit = [await getScroll(first), await getScroll(right)]
  await quitNormally()

  assert.equal(await readFile(primaryFile, 'utf8'), primarySource, '关窗保存会话不能修改源文件')
  await launch()
  const mainRestored = await restoredWindow(roots[0])
  const otherRestored = await restoredWindow(isolatedRoot)
  assert.notEqual(mainRestored, otherRestored)
  near(await sidebarWidth(mainRestored), savedWidth, '重启后主窗口应恢复拖动宽度')
  near(await sidebarWidth(otherRestored), otherWidth, '重启后次窗口应恢复自己的宽度')
  const restoredGroups = mainRestored.locator(editorGroups)
  await waitCount(restoredGroups, 2)
  const restoredWidths = await groupWidths(restoredGroups)
  near(restoredWidths[0], splitWidths[0], '重启后应恢复左编辑区宽度')
  near(restoredWidths[1], splitWidths[1], '重启后应恢复右编辑区宽度')
  await waitCount(mainRestored.locator('.tree-root'), 2)
  const restoreLeft = restoredGroups.first(),
    restoreRight = restoredGroups.nth(1)
  await restoreLeft.locator('.tab-pinned').filter({ hasText: 'matrix.toml' }).waitFor()
  await restoreRight.locator('.tab-current .dirty').waitFor()
  await restoreRight.locator('.cm-line').filter({ hasText: extraLine }).waitFor()
  await otherRestored.locator('.cm-line').filter({ hasText: draftText }).waitFor()
  await otherRestored.locator('.tab-current .dirty').waitFor()
  await otherRestored.screenshot({ path: join(screenshots, 'r02-restored-draft.png') })
  const footer = mainRestored.locator('.shell > footer')
  await footer.filter({ hasText: '行 5，列 2' }).waitFor()
  const afterRestart = [await getScroll(restoreLeft), await getScroll(restoreRight)]
  const pairs = beforeQuit.map((before, index) => ({ before, restored: afterRestart[index] }))
  await restoreLeft.getByLabel('代码编辑区').evaluate((el) => el.focus({ preventScroll: true }))
  await footer.filter({ hasText: '行 112，列 6' }).waitFor()
  console.log('重启前后两栏 scrollTop', JSON.stringify(pairs))
  assert.equal(await readFile(primaryFile, 'utf8'), primarySource)
  console.log('正常退出重启后多窗口、多根、固定、分栏、光标及两类草稿恢复通过')

  const availableWidth = () =>
    mainRestored
      .locator('.body')
      .evaluate(
        (body) =>
          body.getBoundingClientRect().right -
          body.querySelector('.side').getBoundingClientRect().left,
      )
  const beforeResize = await availableWidth()
  const nativeWindow = await app.browserWindow(mainRestored)
  await nativeWindow.evaluate((win) => win.setSize(860, 650))
  await nativeWindow.dispose()
  await mainRestored.bringToFront()
  await mainRestored.waitForFunction(() => innerWidth <= 860)
  const afterResize = await availableWidth()
  near(
    await sidebarWidth(mainRestored),
    (savedWidth * afterResize) / beforeResize,
    '缩放窗口应保留侧栏比例',
  )
  const narrowWidths = await groupWidths(restoredGroups)
  near(
    narrowWidths[0],
    ((narrowWidths[0] + narrowWidths[1]) * splitWidths[0]) / (splitWidths[0] + splitWidths[1]),
    '窗口缩放应保留分栏比例',
  )
  const narrowDivider = divider(mainRestored)
  await narrowDivider.press('Home')
  const minimum = Number(await narrowDivider.getAttribute('aria-valuemin'))
  assert.ok(minimum > 0)
  near(await sidebarWidth(mainRestored), minimum, 'Home 应调整到最小宽度')
  await narrowDivider.press('ArrowRight')
  near(await sidebarWidth(mainRestored), minimum + 16, '右方向键应微调宽度')
  await narrowDivider.press('End')
  const maximum = Number(await narrowDivider.getAttribute('aria-valuemax'))
  near(await sidebarWidth(mainRestored), maximum, 'End 应调整到最大宽度')
  assert.ok(maximum > minimum)
  const narrowEditor = await mainRestored.locator('main').boundingBox()
  assert.ok(narrowEditor.width >= 359, '窄窗口中编辑区应保留可用宽度')
  await narrowDivider.dblclick()
  const resetWidth = await sidebarWidth(mainRestored)
  assert.ok(resetWidth > minimum && resetWidth < maximum, '双击应恢复默认宽度')
  console.log('侧栏拖动、键盘微调、编辑区联动、窄窗口约束及双窗口独立恢复通过', {
    originalWidth,
    savedWidth,
    otherWidth,
    resetWidth,
  })
  for (const name of longNames) {
    const path = join(roots[0], name)
    await treeRow(mainRestored, path).dblclick()
    await tabFor(restoreLeft, path).waitFor()
  }
  const trigger = restoreLeft.getByRole('button', { name: '显示本栏标签', exact: true })
  await trigger.waitFor()
  await restoreRight
    .getByRole('button', { name: '显示本栏标签', exact: true })
    .waitFor({ state: 'hidden' })
  const strips = mainRestored.locator('.editor-group .documents')
  const dimensions = await strips.first().evaluate((el) => ({
    stripHeight: el.closest('.tabs').clientHeight,
    nativeTrack: el.offsetHeight - el.clientHeight,
    scrollLeft: el.scrollLeft,
    overflow: el.scrollWidth - el.clientWidth,
  }))
  assert.ok(dimensions.overflow > 50, '长文件名应触发横向溢出')
  assert.ok(
    dimensions.nativeTrack <= 1 && Math.abs(dimensions.stripHeight - baseTabHeight) <= 1,
    '溢出时标签栏应等高且无原生滚动条 ' + JSON.stringify({ baseTabHeight, ...dimensions }),
  )
  const otherOffset = await strips.nth(1).evaluate((el) => el.scrollLeft)
  await strips.first().hover()
  await mainRestored.mouse.wheel(0, dimensions.scrollLeft > 5 ? -300 : 300)
  await mainRestored.waitForFunction(
    (previous) =>
      Math.abs(document.querySelector('.editor-group .documents').scrollLeft - previous) > 4,
    dimensions.scrollLeft,
  )
  assert.equal(await strips.nth(1).evaluate((el) => el.scrollLeft), otherOffset)
  await trigger.click()
  const tabList = mainRestored.getByRole('menu', { name: '本栏标签' })
  await tabList.waitFor()
  const target = join(roots[0], longNames[0])
  const choice = tabList.getByRole('menuitemradio').and(tabList.getByTitle(target, { exact: true }))
  const description = await choice.innerText()
  assert.ok(
    description.includes(longNames[0]) && description.includes('动力'),
    '列表需显示完整文件名和根路径',
  )
  await choice.click()
  await tabList.waitFor({ state: 'hidden' })
  await restoreLeft
    .locator('.tab-current .document-name')
    .filter({ hasText: longNames[0] })
    .waitFor()
  await restoreRight
    .locator('.tab-current .document-name')
    .filter({ hasText: 'signal.rs' })
    .waitFor()
  await trigger.click()
  await tabList.waitFor()
  await mainRestored.keyboard.press('Home')
  assert.equal(
    await tabList
      .getByRole('menuitemradio')
      .first()
      .evaluate((el) => el === document.activeElement),
    true,
  )
  await mainRestored.screenshot({ path: join(screenshots, 'r02-tab-overflow.png') })
  const strip = await strips.first().boundingBox()
  const list = await tabList.boundingBox()
  const rightStrip = await restoreRight.locator('.tabs').boundingBox()
  assert.ok(strip && list && rightStrip)
  const x = Math.max(0, Math.floor(Math.min(strip.x, list.x) - 6))
  const y = Math.max(0, Math.floor(strip.y - 5))
  await mainRestored.screenshot({
    path: join(screenshots, 'r02-tab-detail.png'),
    clip: { x, y, width: Math.floor(rightStrip.x + rightStrip.width - x), height: 204 },
  })
  await mainRestored.keyboard.press('Escape')
  await tabList.waitFor({ state: 'hidden' })
  console.log('窄窗口长标签等高、本栏滚轮横移、列表选择、右栏隔离及无溢出入口隐藏通过')
  assert.ok(
    pairs.every(({ before, restored }) => Math.abs(restored - before) < 60),
    '重启前后两栏 scrollTop ' + JSON.stringify(pairs),
  )

  await checkRemoveProject(mainRestored)
  await quitNormally()
  assert.deepEqual(errors, [])
  if (dirname(runDir) === tmpdir()) await rm(runDir, { recursive: true, force: true })
} catch (error) {
  console.error('R02 验收失败，保留测试目录', runDir)
  if (app) {
    for (const page of app.windows())
      console.error(await page.locator('body').innerText().catch(String))
    await app
      .evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.destroy()
      })
      .catch(console.error)
    await app.close().catch(console.error)
  }
  throw error
}
