import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'
import {
  binary, blameDoc, cAdmission, cDense, cRoutes, cWide, configuration, createConflict, gitAt, guide, header,
} from '../test/prepare-git-conflict.mjs'

const fixture = await mkdtemp(join(tmpdir(), 'chert-git-r10-'))
const root = join(fixture, '车辆通信控制')
const output = process.env.CHERT_R10_SCREENSHOTS
const appDirectory = resolve(process.env.CHERT_R09_APP || '.')
const core = resolve(appDirectory, 'target/debug', process.platform === 'win32' ? 'chert-core.exe' : 'chert-core')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app, page

const git = (...args) => gitAt(root, ...args)
function request(action, arguments_ = {}, directory = root) {
  return JSON.parse(execFileSync(core, ['--git'], {
    input: JSON.stringify({ directory, action, ...arguments_ }), encoding: 'utf8',
  }))
}
function readGit(action, arguments_, directory) {
  const response = request(action, arguments_, directory)
  assert.equal(response.error, undefined, response.error)
  return response.value
}

async function snapshot(name) {
  if (output) await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const editor = () => page.getByRole('region', { name: '合并冲突编辑器', exact: true })
const result = () => editor().getByLabel('合并结果编辑区', { exact: true })
const conflictList = () => page.getByRole('region', { name: '冲突文件', exact: true })

async function checkMerge() {
  const versions = readGit('conflict', { path: header })
  assert.equal(versions.markerSize, 9)
  assert.match(versions.base.text, /QUEUE_DEPTH = 16/)
  assert.match(versions.left.text, /QUEUE_DEPTH = 32/)
  assert.match(versions.right.text, /QUEUE_DEPTH = 48/)
  assert.deepEqual(versions.leftSource, { id: git('rev-parse', 'HEAD'), shortId: git('rev-parse', '--short', 'HEAD'), author: '主线配置维护者' })
  assert.deepEqual(versions.rightSource, { id: git('rev-parse', 'MERGE_HEAD'), shortId: git('rev-parse', '--short', 'MERGE_HEAD'), author: '发送策略维护者' })

  assert.match(versions.working.text, /\|{9} /)
  assert.match(request('resolveConflict', { path: header, expected: 'stale', text: 'result' }).error, /版本已更新/)
  assert.match(request('resolveConflict', {
    path: header, expected: versions.signature, text: 'result', contents: versions.working.text,
  }).error, /还有未处理/)
  assert.match(request('resolveConflict', {
    path: header, expected: versions.signature, text: 'incoming', dirtyPaths: [join(root, header)],
  }).error, /未保存/)
  await button('源代码管理').click()
  const conflictFile = button('处理冲突 ' + header, conflictList())
  assert.equal(await conflictFile.locator('small').innerText(), header.slice(0, header.lastIndexOf('/')))
  await conflictFile.click()
  const current = editor().getByRole('region', { name: '当前版本', exact: true })
  const incomingSide = editor().getByRole('region', { name: '合入版本', exact: true })
  await current.getByText('CANIF_TX_QUEUE_DEPTH = 32', { exact: true }).waitFor()
  await current.getByText(versions.leftSource.shortId, { exact: true }).waitFor()
  await incomingSide.getByText(versions.rightSource.shortId, { exact: true }).waitFor()
  await current.getByText(versions.leftSource.author, { exact: true }).waitFor()
  await incomingSide.getByText(versions.rightSource.author, { exact: true }).waitFor()
  await editor().getByText('2 处待处理', { exact: true }).waitFor()
  assert.equal(await button('保存并标记已解决', editor()).isDisabled(), true)
  assert.equal(await result().getByText(/<{9}|>{9}/).count(), 0)
  await button('查看第 1 处冲突', result()).waitFor()
  await result().press('ControlOrMeta+a')
  await result().press('Backspace')
  await editor().getByText('2 处待处理', { exact: true }).waitFor()
  await result().press('ControlOrMeta+Home')
  await snapshot('conflict_before')
  await button('共同基线', editor()).click()
  await editor().locator('.conflict-base').getByText('CANIF_TX_QUEUE_DEPTH = 16', { exact: true }).waitFor()
  await button('共同基线', editor()).click()
  const manual = button('手动合并', editor())
  const raw = button('原始标记', editor())
  const first = button('查看第 1 处冲突', result())
  const second = button('查看第 2 处冲突', result())
  assert.equal(await first.getAttribute('aria-current'), 'true')
  await second.click()
  assert.equal(await second.getAttribute('aria-current'), 'true')
  assert.equal(await first.getAttribute('aria-current'), 'false')
  await manual.click()
  await result().getByText('<<<<<<<<< HEAD', { exact: true }).first().waitFor()
  assert.equal(await manual.getAttribute('aria-pressed'), 'true')
  assert.equal(await raw.getAttribute('aria-pressed'), 'true')
  await first.waitFor({ state: 'hidden' })
  await manual.click()
  await second.waitFor()
  assert.equal(await second.getAttribute('aria-current'), 'true')
  await raw.click()
  assert.equal(await manual.getAttribute('aria-pressed'), 'true')
  await raw.click()
  await second.waitFor()
  assert.equal(await manual.getAttribute('aria-pressed'), 'false')
  assert.equal(await raw.getAttribute('aria-pressed'), 'false')
  await first.click()
  assert.equal(await editor().locator('.result-heading').getByRole('button', { name: '保留两边内容' }).count(), 0)
  await button('下一处冲突', editor()).click()
  await incomingSide.getByText(/CANIF_PRIORITY/).waitFor()
  await button('上一处冲突', editor()).click()
  await button('查看第 2 处冲突', result()).click()
  await incomingSide.getByText(/CANIF_PRIORITY/).waitFor()
  await snapshot('conflict_compare')
  await button('查看第 1 处冲突', result()).click()
  await button('采用合入版本', incomingSide).click()
  await editor().getByText('1 处待处理', { exact: true }).waitFor()
  await result().press('ControlOrMeta+z')
  await editor().getByText('2 处待处理', { exact: true }).waitFor()
  await button('采用合入版本', incomingSide).click()
  await editor().getByText('1 处待处理', { exact: true }).waitFor()
  await snapshot('conflict_mid_resolution')
  await button('保留两边内容', editor().getByRole('group', { name: '当前冲突操作' })).click()
  await editor().getByText('可保存并标记解决', { exact: true }).waitFor()
  assert.match(await result().innerText(), /CANIF_DEADLINE/)
  assert.match(await result().innerText(), /CANIF_PRIORITY/)
  await result().press('ControlOrMeta+z')
  await editor().getByText('1 处待处理', { exact: true }).waitFor()
  await button('采用当前版本', current).click()
  assert.match(await readFile(join(root, header), 'utf8'), /<{9} HEAD/)
  await button('保存并标记已解决', editor()).click()
  await editor().getByText('已解决', { exact: true }).waitFor()
  assert.equal(await readFile(join(root, header), 'utf8'), configuration(48, 'CANIF_DEADLINE'))
  assert.equal(git('ls-files', '-u', '--', header), '')
  assert.equal(git('show', ':' + header), configuration(48, 'CANIF_DEADLINE').trimEnd())
  assert.equal(await button('处理冲突 ' + header, conflictList()).count(), 0)

  await button('处理冲突 ' + guide, conflictList()).click()
  const incoming = () => editor().getByRole('region', { name: '合入版本', exact: true })
  await incoming().getByText('这一侧已删除此文件。', { exact: true }).waitFor()
  const markdown = editor().locator('.side-current .conflict-full span[style]').filter({ hasText: '旧版标定迁移' }).first()
  await markdown.waitFor()
  assert.notEqual(await markdown.evaluate((node) => getComputedStyle(node).color),
    await markdown.evaluate((node) => getComputedStyle(node.parentElement).color))
  await snapshot('conflict_modify_delete')
  const confirmation = () => page.getByRole('dialog', { name: '确认处理整个文件', exact: true })
  await button('保留删除结果…', incoming()).click()
  await button('取消', confirmation()).click()
  await confirmation().waitFor({ state: 'hidden' })
  assert.match(await readFile(join(root, guide), 'utf8'), /保留旧版/)
  await button('保留删除结果…', incoming()).click()
  await button('确认并标记已解决', confirmation()).click()
  await button('处理冲突 ' + guide, conflictList()).waitFor({ state: 'detached' })
  await assert.rejects(readFile(join(root, guide)), { code: 'ENOENT' })

  const incomingBinary = git('rev-parse', ':3:' + binary)
  await button('处理冲突 ' + binary, conflictList()).click()
  await incoming().getByText('此版本无法以文本预览。', { exact: true }).waitFor()
  await button('采用整份版本…', incoming()).click()
  await button('确认并标记已解决', confirmation()).click()
  await button('处理冲突 ' + binary, conflictList()).waitFor({ state: 'detached' })
  assert.deepEqual(await readFile(join(root, binary)), Buffer.from([0, 1, 48]))
  assert.equal(git('rev-parse', ':' + binary), incomingBinary)
  assert.equal(git('ls-files', '-u', '--', header, guide, binary), '')
  await page.getByRole('button', { name: 'CanIf_发送配置.toml（冲突）', exact: true }).click()
  await editor().getByText('已解决', { exact: true }).waitFor()
  await page.getByRole('region', { name: '工作台通知提示', exact: true }).waitFor({ state: 'hidden' })
  await snapshot('conflict_resolved')
  console.log('真实 diff3 文本合并、逐块处理和撤销、保存暂存、修改/删除、二进制及冲突保护通过。')
}

function conflictBlocks(file) {
  const content = readGit('conflict', { path: file }).working.text
  assert.equal(typeof content, 'string', file + ' 必须是可读的 C 冲突文本')
  return [...content.matchAll(/^<{7} [^\n]*\n([\s\S]*?)^\|{7} [^\n]*\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} [^\n]*$/gm)]
}

async function expectPreviewPositions(expected) {
  await page.waitForFunction((expected) => {
    const previews = [...document.querySelectorAll('.git-conflict .version-scroll')]
    return previews.length === 2 && previews.every((preview, index) =>
      Math.abs(preview.scrollLeft - expected[index][0]) < 1 && Math.abs(preview.scrollTop - expected[index][1]) < 1)
  }, expected, { timeout: 5000 })
}

async function checkConflictSplit() {
  const split = editor().getByRole('separator', { name: '调整冲突对照与合并结果比例', exact: true })
  const heights = () => page.locator('.git-conflict').evaluate((root) => [
    '.conflict-review', '.conflict-result', '.conflict-preview',
  ].map((selector) => root.querySelector(selector).getBoundingClientRect().height))
  await split.waitFor()
  const origin = await heights()
  const grip = await split.boundingBox()
  const x = grip.x + grip.width / 2
  const y = grip.y + grip.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 110, { steps: 12 })
  await page.mouse.up()
  const expanded = await heights()
  assert.ok(expanded[0] > origin[0] + 95)
  assert.ok(expanded[1] < origin[1] - 95)
  assert.ok(expanded[2] > origin[2] + 95)
  await snapshot('c_conflict_resized')

  const beforeKey = Number(await split.getAttribute('aria-valuenow'))
  await split.press('ArrowUp')
  assert.equal(Number(await split.getAttribute('aria-valuenow')), beforeKey - 16)
  await split.press('Home')
  assert.equal(await split.getAttribute('aria-valuenow'), await split.getAttribute('aria-valuemin'))
  await split.press('End')
  assert.equal(await split.getAttribute('aria-valuenow'), await split.getAttribute('aria-valuemax'))
  assert.ok((await heights())[1] >= 89)
  await split.dblclick()
  const restored = await heights()
  assert.ok(restored.every((height, index) => Math.abs(height - origin[index]) < 2))
}

async function checkComplexConflicts() {
  const awaiting = (count) => editor().getByText(count + ' 处待处理', { exact: true })
  const side = (name) => editor().getByRole('region', { name, exact: true })
  const save = () => button('保存并标记已解决', editor())
  const lineCount = (text) => text.split('\n').length - 1
  for (const [file, size, screenshot] of [
    [cAdmission, 48, 'c_conflict_48_lines'],
    [cRoutes, 128, 'c_conflict_128_lines'],
  ]) {
    const blocks = conflictBlocks(file)
    assert.equal(blocks.length, 1)
    assert.deepEqual([lineCount(blocks[0][1]), lineCount(blocks[0][3])], [size, size])
    await button('处理冲突 ' + file, conflictList()).click()
    await awaiting(1).waitFor()
    const current = side('当前版本')
    const incoming = side('合入版本')
    assert.equal(await current.locator('.preview-change').count(), size)
    assert.equal(await incoming.locator('.preview-change').count(), size)
    const tokenSelector = size === 48 ? '.cpp-ink-key' : '.cpp-ink-number'
    const leftToken = current.locator('.preview-change ' + tokenSelector).first()
    const rightToken = incoming.locator('.preview-change ' + tokenSelector).first()
    await leftToken.waitFor()
    await rightToken.waitFor()
    const color = await leftToken.evaluate((node) => getComputedStyle(node).color)
    assert.notEqual(color, await leftToken.evaluate((node) => getComputedStyle(node.parentElement).color))
    if (size === 48) {
      assert.equal(await leftToken.textContent(), 'case')
      await button('共同基线', editor()).click()
      await editor().locator('.conflict-base .cpp-ink-key').filter({ hasText: 'case' }).first().waitFor()
      await button('共同基线', editor()).click()
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      await page.waitForFunction((oldColor) => {
        const token = document.querySelector('.side-current .preview-change .cpp-ink-key')
        return token && getComputedStyle(token).color !== oldColor
      }, color)
      await snapshot('c_conflict_syntax_dark')
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    }
    await snapshot(screenshot)
    const panel = incoming.locator('.conflict-preview')
    await panel.evaluate((element) => element.scrollTo(0, 245))
    await expectPreviewPositions([[0, 245], [0, 245]])
    await current.locator('.conflict-preview').evaluate((element) => element.scrollTo(0, 510))
    await expectPreviewPositions([[0, 510], [0, 510]])
    if (size === 128) {
      await snapshot('c_conflict_scroll_vertical')
      await checkConflictSplit()
    }
    const expected = git('show', ':3:' + file)
    await button('采用合入版本', incoming).click()
    await save().click()
    await editor().getByText('已解决', { exact: true }).waitFor()
    assert.equal(git('show', ':' + file), expected)
  }

  const wide = conflictBlocks(cWide)
  assert.equal(wide.length, 1)
  assert.deepEqual([lineCount(wide[0][1]), lineCount(wide[0][3])], [1, 1])
  assert.ok(wide[0][1].length > 450 && wide[0][3].length > 450)
  await button('处理冲突 ' + cWide, conflictList()).click()
  await awaiting(1).waitFor()
  const sync = button('同步滚动', editor())
  const before = side('当前版本').locator('.conflict-preview')
  const after = side('合入版本').locator('.conflict-preview')
  assert.equal(await sync.getAttribute('aria-pressed'), 'true')
  assert.ok(await before.evaluate((element) => element.scrollWidth > element.clientWidth))
  assert.ok(await after.evaluate((element) => element.scrollWidth > element.clientWidth))
  const longLine = after.locator('.preview-change')
  await longLine.locator('.cpp-ink-string').first().waitFor()
  const originalLine = wide[0][3].trimEnd()
  assert.equal(await longLine.textContent(), originalLine)
  assert.equal(await longLine.evaluate((node) => {
    const range = node.ownerDocument.createRange()
    range.selectNodeContents(node)
    return range.toString()
  }), originalLine)
  await before.evaluate((element) => element.scrollTo(420, 0))
  await expectPreviewPositions([[420, 0], [420, 0]])
  await sync.click()
  await after.evaluate((element) => element.scrollTo(670, 0))
  await expectPreviewPositions([[420, 0], [670, 0]])
  await sync.click()
  await expectPreviewPositions([[670, 0], [670, 0]])
  await after.evaluate((element) => element.scrollTo(940, 0))
  await expectPreviewPositions([[940, 0], [940, 0]])
  await snapshot('c_conflict_scroll_horizontal')
  const expected = git('show', ':2:' + cWide)
  await button('采用当前版本', side('当前版本')).click()
  await save().click()
  await editor().getByText('已解决', { exact: true }).waitFor()
  assert.equal(git('show', ':' + cWide), expected)

  const blocks = conflictBlocks(cDense)
  assert.equal(blocks.length, 10)
  assert.ok(blocks.every((block) => lineCount(block[1]) === 2 && lineCount(block[3]) === 2))
  await button('处理冲突 ' + cDense, conflictList()).click()
  await awaiting(10).waitFor()
  await button('查看第 3 处冲突', result()).click()
  await side('当前版本').getByText(/channel == 2u.*depth/, { exact: false }).first().waitFor()
  assert.equal(await button('查看第 3 处冲突', result()).getAttribute('aria-current'), 'true')
  assert.equal(await button('查看第 2 处冲突', result()).getAttribute('aria-current'), 'false')
  await snapshot('c_conflict_selected')
  await button('上一处冲突', editor()).click()
  await side('当前版本').getByText(/channel == 1u.*depth/, { exact: false }).first().waitFor()
  await button('上一处冲突', editor()).click()
  await snapshot('c_conflict_dense')
  for (let remaining = 10; remaining > 0; remaining--) {
    await awaiting(remaining).waitFor()
    const name = remaining % 2 ? '当前版本' : '合入版本'
    await button('采用' + name, side(name)).click()
    if (remaining === 6) {
      await awaiting(5).waitFor()
      await snapshot('c_conflict_dense_partial')
    }
  }
  await save().click()
  await editor().getByText('已解决', { exact: true }).waitFor()
  const resolved = git('show', ':' + cDense)
  assert.match(resolved, /channel == 0u && depth >= 11u/)
  assert.match(resolved, /channel == 1u && depth >= 8u/)
  assert.equal(git('ls-files', '-u'), '')
  console.log('真实 C 代码冲突的两侧着色、共同基线、长行选取、区域拖动、双轴滚动和选中态通过。')
}

async function checkBlame() {
  const known = readGit('blame', { path: header, line: 1 })
  assert.equal(known.subject, '初始化 CAN 接口配置')
  assert.equal(readGit('blame', { path: header, line: 11 }).id, undefined)
  const draft = readGit('blame', { path: header, line: 1, contents: '// 未提交\n' + configuration(48, 'CANIF_DEADLINE') })
  assert.equal(draft.id, undefined)
  await button('工程文件树').click()
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  await button('bsw', tree).click()
  await button('CanIf', tree).click()
  await button('CanIf_发送配置.toml', tree).dblclick()
  const code = page.getByLabel('代码编辑区', { exact: true })
  const context = page.getByRole('menu', { name: '代码编辑操作', exact: true })
  const menuItem = (name) => context.getByRole('menuitem', { name: new RegExp('^' + name) })
  await app.evaluate(({ clipboard }) => {
    let text = ''
    clipboard.readText = () => text
    clipboard.writeText = (value) => { text = value }
  })
  const line = (contents) => code.locator('.cm-line').filter({ hasText: contents })
  await line('[can_if]').click({ button: 'right', position: { x: 35, y: 10 } })
  await menuItem('查看提交信息').waitFor()
  await snapshot('code_context_menu')
  await menuItem('查看提交信息').click()
  const popup = page.getByRole('dialog', { name: 'Git 逐行追溯', exact: true })
  await popup.getByText('初始化 CAN 接口配置', { exact: true }).waitFor()
  await popup.getByText(known.id.slice(0, 9), { exact: true }).waitFor()
  await line('CANIF_TX_BUFFER_POLICY').click()
  await popup.getByText('第 10 行', { exact: true }).waitFor()
  await popup.getByText('调整主线发送策略', { exact: true }).waitFor()
  await snapshot('git_blame')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('[data-theme="dark"]').first().waitFor()
  await snapshot('git_blame_dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('[data-theme="light"]').first().waitFor()
  await line('[can_if]').click()
  await popup.getByText('初始化 CAN 接口配置', { exact: true }).waitFor()
  await button('查看提交详情', popup).click()
  const details = page.getByRole('region', { name: '提交详情', exact: true })
  await details.getByRole('heading', { name: '初始化 CAN 接口配置', exact: true }).waitFor()
  await button('查看提交差异 ' + header, details).waitFor()
  await code.press('Control+End')
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await button('逐行追溯').getAttribute('aria-pressed'), 'true')
  await code.press('Control+Home')
  await popup.getByText('初始化 CAN 接口配置', { exact: true }).waitFor()
  assert.equal(await page.getByText('读取逐行追溯失败', { exact: true }).count(), 0)
  await page.keyboard.insertText('// 尚未提交的草稿\n')
  await code.press('Control+Home')
  await popup.waitFor({ state: 'hidden' })
  assert.equal(await button('逐行追溯').getAttribute('aria-pressed'), 'true')
  await code.press('ControlOrMeta+z')
  assert.equal(await code.getByText('// 尚未提交的草稿', { exact: true }).count(), 0)
  await code.press('Control+Home')
  await popup.getByText('初始化 CAN 接口配置', { exact: true }).waitFor()
  assert.equal(await page.getByText('读取逐行追溯失败', { exact: true }).count(), 0)
  await button('关闭逐行追溯', popup).click()
  await code.press('Control+Home')
  await code.press('Shift+End')
  await line('[can_if]').click({ button: 'right', position: { x: 25, y: 10 } })
  await menuItem('复制').click()
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), '[can_if]')
  await code.press('Control+Home')
  await code.press('Shift+F10')
  await menuItem('粘贴').click()
  await line('[can_if][can_if]').waitFor()
  await code.press('ControlOrMeta+z')
  await line('[can_if][can_if]').waitFor({ state: 'hidden' })
  await code.press('Control+Home')
  await code.press('Shift+End')
  await code.press('Shift+F10')
  await menuItem('剪切').click()
  await line('[can_if]').waitFor({ state: 'hidden' })
  await code.press('ControlOrMeta+z')
  await line('[can_if]').waitFor()
  console.log('代码右键菜单、键盘打开、剪贴板、持续逐行追溯与真实提交详情通过。')
}

async function checkLongBlame() {
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  if (!(await tree.isVisible())) await button('工程文件树').click()
  await button('docs', tree).click()
  await button(basename(blameDoc), tree).dblclick()
  const code = page.getByLabel('代码编辑区', { exact: true })
  const text = code.getByText('发送容量与缓冲区分配要分别验收。', { exact: true })
  const row = await text.boundingBox()
  const click = { x: row.x + 30, y: row.y + row.height / 2 }
  await page.mouse.click(click.x, click.y, { button: 'right' })
  const context = page.getByRole('menu', { name: '代码编辑操作', exact: true })
  await context.getByRole('menuitem', { name: '查看提交信息', exact: true }).click()
  const popup = page.getByRole('dialog', { name: 'Git 逐行追溯', exact: true })
  await popup.getByRole('heading', { name: /补充发送队列的配置与验收说明/ }).waitFor()
  const start = await popup.boundingBox()
  assert.ok(Math.abs(start.x - click.x) < 50 && Math.abs(start.y - click.y) < 50, '打开时卡片应靠近鼠标')
  const body = popup.getByRole('region', { name: '提交内容', exact: true })
  const overflow = await body.evaluate((node) => ({ vertical: node.scrollHeight > node.clientHeight,
    horizontal: node.scrollWidth > node.clientWidth }))
  assert.deepEqual(overflow, { vertical: true, horizontal: false })
  await body.hover()
  await page.mouse.wheel(0, 165)
  await page.waitForFunction(() => document.querySelector('.blame-body')?.scrollTop > 0)
  await snapshot('commit_near_pointer')
  const handle = await popup.locator('header').boundingBox()
  await page.mouse.move(handle.x + 90, handle.y + 12)
  await page.mouse.down()
  await page.mouse.move(handle.x + 385, handle.y + 180, { steps: 12 })
  await page.mouse.up()
  const moved = await popup.boundingBox()
  assert.ok(moved.x > start.x + 200 && moved.y > start.y + 100, '拖动后卡片应移动')
  await code.getByText('发送策略说明', { exact: true }).click({ position: { x: 12, y: 9 } })
  await popup.getByText('初始化 CAN 接口配置', { exact: true }).waitFor()
  const pinned = await popup.boundingBox()
  assert.ok(Math.abs(pinned.x - moved.x) < 2 && Math.abs(pinned.y - moved.y) < 2)
  await snapshot('commit_dragged')
  await button('关闭逐行追溯', popup).click()
  console.log('提交卡片贴近鼠标、长标题换行滚动、拖动定位及换行追溯通过。')
}

async function checkAlignedGap() {
  const updated = configuration(48, 'CANIF_DEADLINE').replace(
    'CANIF_TX_CONFIRMATION = true', 'CANIF_TX_TIMEOUT = 250\nCANIF_TX_MONITOR = true\nCANIF_TX_CONFIRMATION = true')
  await writeFile(join(root, header), updated)
  const panel = page.getByRole('region', { name: '源代码管理', exact: true })
  if (!(await panel.isVisible())) await button('源代码管理').click()
  await button('查看工作区变更差异 ' + header).click()
  const diff = page.locator('.git-diff')
  const left = diff.locator('.cm-merge-a')
  const spacer = left.locator('.cm-mergeSpacer').first()
  await spacer.waitFor()
  assert.match(await spacer.evaluate((node) => getComputedStyle(node).backgroundImage), /repeating-linear-gradient/)
  await page.waitForFunction(() => {
    const lines = ['a', 'b'].map((side) => [...document.querySelectorAll('.git-diff .cm-merge-' + side + ' .cm-line')]
      .find((line) => line.textContent.startsWith('CANIF_TX_CONFIRMATION')))
    return lines.every(Boolean) &&
      Math.abs(lines[0].getBoundingClientRect().top - lines[1].getBoundingClientRect().top) < 1
  })
  await snapshot('diff_alignment_gap')
  await left.getByText('[can_if]', { exact: true }).click({ button: 'right', position: { x: 35, y: 10 } })
  const context = page.getByRole('menu', { name: '代码编辑操作', exact: true })
  assert.equal(await context.getByRole('menuitem', { name: /^粘贴/ }).isDisabled(), true)
  await page.keyboard.press('Escape')
  console.log('单侧新增的斜纹占位、后续行对齐和只读差异右键菜单通过。')
}

async function checkWorktrees() {
  const source = process.env.CHERT_R10_WORKTREE_ROOT
  if (!source) return
  const available = readGit('worktrees', {}, source)
  assert.ok(available.some((item) => item.current))
  const other = available.find((item) => !item.current && item.branch && !item.prunable && !item.bare)
  assert.ok(other, '实机验证需要一个现有的关联工作树')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, source)
  await page.locator('nav.menus').getByRole('button', { name: '文件', exact: true }).click()
  await page.getByRole('menuitem', { name: /打开工程/ }).click()
  await button('源代码管理').click()
  await button('更多 Git 操作').click()
  await button('Git 工作树…', page.getByRole('dialog', { name: '更多 Git 操作', exact: true })).click()
  const picker = page.getByRole('dialog', { name: 'Git 工作树', exact: true })
  await picker.getByText('当前工作树', { exact: true }).waitFor()
  const open = button('打开工作树 ' + other.branch, picker)
  await open.waitFor()
  await snapshot('git_worktrees')
  await open.click()
  await picker.waitFor({ state: 'hidden' })
  const gitStatus = button('Git 分支与同步')
  await gitStatus.getByText(other.branch, { exact: true }).waitFor()
  const count = button('源代码管理').locator('.git-change-count')
  const otherCount = readGit('status', {}, other.path).status.entries.length
  if (otherCount) assert.equal(await count.innerText(), String(otherCount))
  else await count.waitFor({ state: 'hidden' })
  await page.locator('.git-repository-choice summary[aria-label="选择 Git 工程"]').click()
  const current = available.find((item) => item.current)
  const choice = page.getByRole('region', { name: '源代码管理', exact: true }).locator('.git-repository-list')
  const rootName = current.path.split(/[\\/]/).at(-1)
  await button(rootName, choice).click()
  await gitStatus.getByText(current.branch, { exact: true }).waitFor()
  const currentCount = readGit('status', {}, current.path).status.entries.length
  if (currentCount) assert.equal(await count.innerText(), String(currentCount))
  else await count.waitFor({ state: 'hidden' })
  console.log('读取现有真实关联工作树并分别核对分支及状态通过。')
}

try {
  await createConflict(root)
  assert.equal(readGit('status').status.entries.filter((entry) => entry.conflict).length, 7)
  if (output) await mkdir(output, { recursive: true })
  app = await electron.launch({ executablePath, args: [appDirectory, '--user-data-dir=' + join(fixture, 'profile'), root], env })
  page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await checkMerge()
  await checkComplexConflicts()
  await checkBlame()
  await checkLongBlame()
  await checkAlignedGap()
  await checkWorktrees()
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(-4000))
  throw error
} finally {
  if (app) await app.close()
  await rm(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 160 })
}
