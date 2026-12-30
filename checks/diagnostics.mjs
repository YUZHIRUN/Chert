import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const work = await mkdtemp(join(tmpdir(), 'chert-diagnostics-'))
const actual = process.argv[2] && process.argv[2] !== '-' && resolve(process.argv[2])
const artifacts = process.argv[3] && resolve(process.argv[3])
const root = actual || join(work, 'workspace')
const source = actual ? join(root, 'ASW', 'CDD', 'CDD_DRV8705.c') : join(root, 'src', 'drivers', 'sample.c')
const sibling = join(root, 'src', 'other.c')
const alpha = join(dirname(source), 'alpha.c')
const beta = join(dirname(source), 'beta.c')
const clean = join(dirname(source), 'clean.c')
const directories = [dirname(dirname(source)), dirname(source)]
const database = actual ? join(root, '.chert', 'compile', 'Debug', 'compile_commands.json') : join(root, 'compile_commands.json')
const contents = 'int test_diagnostics(void) {\n    return 1;\n}\n'
if (!actual) {
  await mkdir(dirname(source), { recursive: true })
  await writeFile(source, contents)
  await writeFile(sibling, '#warning Sibling file warning\n')
  const previewFiles = [alpha, beta]
  for (const path of previewFiles) await writeFile(path, contents.replace('return 1;', 'return 1'))
  await writeFile(clean, contents)
  await writeFile(database, JSON.stringify([source, sibling, clean, ...previewFiles].map(file => ({
    directory: root, file, arguments: ['clang', '-c', file],
  }))))
}
if (artifacts) await mkdir(artifacts, { recursive: true })
const before = await readFile(source)
const originalLine = actual ? 'return frame;' : 'return 1;'
const rowNumber = before.toString().split(/\r?\n/).findIndex(line => line.trim() === originalLine) + 1
assert.ok(rowNumber)

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.CHERT_CLANGD_COMPILE_COMMANDS
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
let app
try {
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(work, 'profile'), root, source],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const editor = page.getByLabel('代码编辑区', { exact: true })
  const problemButton = page.getByRole('button', { name: '问题', exact: true })
  const problems = page.getByRole('region', { name: '问题', exact: true })
  const treeRow = path => page.locator('.tree-row[data-path=' + JSON.stringify(path) + ']')
  const file = treeRow(source)
  const project = treeRow(root)
  const parent = treeRow(dirname(source))
  const warning = problems.locator('.problem-item[data-severity=warning]').filter({ hasText: 'Chert diagnostic preview' })
  const marker = page.locator('.diagnostic-tick[data-severity=error]')
  const squiggle = editor.locator('.cm-chert-diagnostic[data-severity=error]')
  const finding = problems.locator('.problem-item[data-severity=error]')
  const footer = page.locator('.shell > footer')
  const warningTick = page.locator('.diagnostic-tick[data-severity=warning]')
  const warningSquiggle = editor.locator('.cm-chert-diagnostic[data-severity=warning]')

  async function setVisibility(errorsEnabled, warningsEnabled) {
    await page.getByRole('button', { name: '工作台设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '工作台设置' })
    await settings.getByRole('tab', { name: '编辑器', exact: true }).click()
    const errorSwitch = settings.getByRole('switch', { name: '显示错误提示', exact: true })
    const warningSwitch = settings.getByRole('switch', { name: '显示警告提示', exact: true })
    if ((await errorSwitch.isChecked()) !== errorsEnabled) await errorSwitch.click()
    if ((await warningSwitch.isChecked()) !== warningsEnabled) await warningSwitch.click()
    await settings.getByRole('button', { name: '完成', exact: true }).click()
  }

  async function expectFolders(errorCount, warningCount, paths = directories) {
    const severity = errorCount ? 'error' : warningCount ? 'warning' : null
    for (const path of paths) {
      const row = treeRow(path)
      await row.waitFor()
      const badge = row.locator('.tree-folder-problems')
      if (severity) {
        await row.and(page.locator('[data-diagnostic=' + severity + ']')).waitFor()
        await badge.getByText(String(errorCount + warningCount), { exact: true }).waitFor()
        assert.equal(await row.getAttribute('aria-description'), errorCount + ' 个错误，' + warningCount + ' 个警告')
      } else {
        await badge.waitFor({ state: 'detached' })
        assert.equal(await row.getAttribute('data-diagnostic'), null)
      }
    }
  }

  async function removeSemicolon(line) {
    await editor.focus()
    await page.keyboard.press(modifier + '+g')
    const goToLine = page.getByLabel('跳转到行', { exact: true })
    await goToLine.fill(String(line))
    await goToLine.press('Enter')
    await editor.locator('.cm-activeLine').filter({ hasText: originalLine }).waitFor()
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    await finding.first().waitFor()
  }

  async function capture(name) {
    if (!artifacts) return
    await page.mouse.move(8, 8)
    await page.screenshot({ path: join(artifacts, name) })
  }

  if (actual) {
    const prompt = page.locator('dialog.iar-target-prompt')
    await prompt.getByRole('button', { name: '选择配置', exact: true }).click()
    await prompt.getByRole('button', { name: 'Debug', exact: true }).click()
    await prompt.waitFor({ state: 'hidden' })
  }
  await editor.waitFor()
  const compilation = page.locator('.compilation-status').filter({ hasText: '编译数据库' })
  await page.waitForFunction(path => [...document.querySelectorAll('.compilation-status')].some(
    item => item.title.toLowerCase() === path.toLowerCase(),
  ), database, { timeout: 90000 })
  assert.ok(await compilation.count())
  await project.waitFor()
  await page.getByRole('button', { name: '定位当前文件', exact: true }).click()
  await file.waitFor({ timeout: 4000 }).catch(async () => {
    // clangd creating .cache can interrupt tree expansion on the first launch.
    await page.getByRole('button', { name: '定位当前文件', exact: true }).click()
    await file.waitFor()
  })
  if (artifacts) {
    await page.getByRole('button', { name: '切换主题', exact: true }).click()
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click()
    await page.getByRole('button', { name: '工作台设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '工作台设置' })
    await settings.getByRole('tab', { name: '编辑器', exact: true }).click()
    const minimap = settings.getByRole('switch', { name: '显示小地图', exact: true })
    if (!(await minimap.isChecked())) await minimap.click()
    await settings.getByRole('button', { name: '完成', exact: true }).click()
  }
  const viewport = page.locator('main .code-host .cm-scroller').first()
  const editorHeight = (await viewport.boundingBox()).height
  await problemButton.click()
  await problems.getByText('暂无问题', { exact: true }).waitFor()
  const divider = problems.getByRole('separator', { name: '调整问题面板高度' })
  const initial = Math.round((await problems.boundingBox()).height)
  const handle = await divider.boundingBox()
  await page.mouse.move(handle.x + 80, handle.y + 4)
  await page.mouse.down()
  await page.mouse.move(handle.x + 80, handle.y - 56, { steps: 8 })
  await page.mouse.up()
  assert.equal(Math.round((await problems.boundingBox()).height), initial + 60)
  assert.equal((await viewport.boundingBox()).height, editorHeight)
  await problemButton.click()
  await problemButton.click()
  assert.equal(Math.round((await problems.boundingBox()).height), initial + 60)
  await divider.dblclick()
  await page.waitForFunction(initial => document.querySelector('#chert-problems').offsetHeight === initial, initial)
  await editor.focus()
  await page.keyboard.press(modifier + '+Home')
  await page.keyboard.insertText('#warning Chert diagnostic preview\n')
  await warning.waitFor()
  await file.and(page.locator('[data-diagnostic=warning]')).waitFor()
  await expectFolders(0, 1)
  await removeSemicolon(rowNumber + 1)
  await expectFolders(1, 1)
  await marker.first().waitFor()
  await squiggle.first().waitFor()
  await file.and(page.locator('[data-diagnostic=error]')).waitFor()
  const status = await problems.getByRole('status').innerText()
  assert.match(status, /[1-9]\d* 个错误/)
  assert.equal(await squiggle.first().evaluate(el => getComputedStyle(el).textDecorationStyle), 'wavy')
  assert.equal(await file.evaluate(el => getComputedStyle(el.querySelector('.tree-name')).color),
    await finding.first().evaluate(el => getComputedStyle(el).color))
  const problemPosition = await finding.first().locator('.problem-position').innerText()
  const [, errorLine, errorColumn] = problemPosition.match(/^第 (\d+) 行，(\d+) 列$/)
  const statusPosition = footer.getByText('行 ' + errorLine + '，列 ' + errorColumn, { exact: true })
  await marker.first().click()
  await statusPosition.waitFor()
  await editor.focus()
  await page.keyboard.press(modifier + '+Home')
  await finding.first().click()
  await statusPosition.waitFor()
  await parent.click()
  await file.waitFor({ state: 'detached' })
  assert.equal(await parent.getAttribute('aria-expanded'), 'false')
  await expectFolders(1, 1)
  await project.click()
  await parent.waitFor({ state: 'detached' })
  assert.equal(await project.getAttribute('aria-expanded'), 'false')
  await expectFolders(0, 0, [root])
  await project.click()
  await expectFolders(1, 1)
  await expectFolders(0, 0, [root])

  await setVisibility(true, false)
  await warning.waitFor({ state: 'detached' })
  await warningTick.first().waitFor({ state: 'detached' })
  await warningSquiggle.first().waitFor({ state: 'detached' })
  await finding.first().waitFor()
  await marker.first().waitFor()
  await squiggle.first().waitFor()
  await expectFolders(1, 0)
  assert.equal(await problemButton.getAttribute('aria-description'), '1 个错误')
  assert.equal(await page.evaluate(() => localStorage.getItem('chert.diagnosticWarnings')), 'false')
  await capture('diagnostics_errors_only.png')

  await setVisibility(false, true)
  await finding.first().waitFor({ state: 'detached' })
  await marker.first().waitFor({ state: 'detached' })
  await squiggle.first().waitFor({ state: 'detached' })
  await warning.click()
  await warningTick.first().waitFor()
  await warningSquiggle.first().waitFor()
  await expectFolders(0, 1)
  assert.equal(await problemButton.getAttribute('aria-description'), '1 个警告')
  assert.equal(await page.evaluate(() => localStorage.getItem('chert.diagnosticErrors')), 'false')
  await capture('diagnostics_warnings_only.png')

  await setVisibility(false, false)
  await problems.getByText('错误和警告提示已关闭', { exact: true }).waitFor()
  await expectFolders(0, 0)
  await page.getByRole('group', { name: '诊断位置' }).waitFor({ state: 'detached' })
  await problemButton.waitFor({ state: 'detached' })
  await warningSquiggle.first().waitFor({ state: 'detached' })

  await setVisibility(true, true)
  await warning.waitFor()
  await finding.first().click()
  await expectFolders(1, 1)
  await editor.focus()
  await page.keyboard.press(modifier + '+z')
  await finding.first().waitFor({ state: 'detached' })
  await marker.first().waitFor({ state: 'detached' })
  await squiggle.first().waitFor({ state: 'detached' })
  await warning.waitFor()
  await page.locator('.diagnostic-tick[data-severity=warning]').first().waitFor()
  await expectFolders(0, 1)
  assert.equal(await parent.getAttribute('aria-expanded'), 'false')
  await capture('directory_warnings_folded.png')

  await page.keyboard.press(modifier + '+z')
  await problems.getByText('暂无问题', { exact: true }).waitFor()
  await expectFolders(0, 0)
  assert.equal(await parent.getAttribute('aria-expanded'), 'false')
  await capture('directory_diagnostics_cleared.png')

  await parent.click()
  await file.waitFor()
  await file.and(page.locator('[data-diagnostic]')).waitFor({ state: 'detached' })
  if (!actual) {
    const groupFor = name => problems.locator('.problem-group').filter({ hasText: name })
    await treeRow(alpha).click()
    await groupFor('alpha.c').locator('.problem-item').waitFor()
    await treeRow(beta).click()
    await groupFor('beta.c').locator('.problem-item').waitFor()
    assert.equal(await finding.count(), 2, '单击切换预览后应保留两个文件的诊断')
    assert.equal(await problemButton.getAttribute('aria-description'), '2 个错误，0 个警告')
    await expectFolders(2, 0)
    await treeRow(alpha).and(page.locator('[data-diagnostic=error]')).waitFor()
    await capture('preview-diagnostics.png')
    await groupFor('alpha.c').locator('.problem-item').click()
    await page.locator('.tab-current').filter({ hasText: 'alpha.c' }).waitFor()
    await squiggle.first().waitFor()
    await editor.locator('.cm-line').filter({ hasText: 'return 1' }).click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(';')
    await editor.locator('.cm-line').filter({ hasText: 'return 1;' }).waitFor()
    await groupFor('alpha.c').waitFor({ state: 'detached' })
    await expectFolders(1, 0)
    assert.equal(await problemButton.getAttribute('aria-description'), '1 个错误，0 个警告')
    assert.equal(await groupFor('beta.c').count(), 1)
    await capture('preview-after-fix.png')
    await treeRow(clean).click()
    await page.locator('.tab-current').filter({ hasText: 'clean.c' }).waitFor()
    assert.equal(await groupFor('beta.c').count(), 1)
    await writeFile(beta, contents)
    await problems.getByText('暂无问题', { exact: true }).waitFor()
    await expectFolders(0, 0)
    console.log('连续预览、跨文件跳转、单文件修复和外部变更清理通过。')
    await treeRow(sibling).dblclick()
    await problems.locator('.problem-item[data-severity=warning]').filter({ hasText: 'Sibling file warning' }).waitFor()
    await expectFolders(0, 1, directories.slice(0, -1))
    await expectFolders(0, 0, [dirname(source)])
    await file.dblclick()
    await removeSemicolon(rowNumber)
    await expectFolders(1, 1, directories.slice(0, -1))
    await expectFolders(1, 0, [dirname(source)])
    await page.keyboard.press(modifier + '+z')
    await expectFolders(0, 1, directories.slice(0, -1))
    await expectFolders(0, 0, [dirname(source)])
  }
  assert.deepEqual(await readFile(source), before)
  assert.deepEqual(errors, [])
  console.log('工程根无诊断数字，子目录折叠仍显示。两种级别可独立显示，四处联动与清除通过。源文件未写入。')
} finally {
  await app?.close()
  await rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
