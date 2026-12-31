import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const fixture = await mkdtemp(join(tmpdir(), 'chert-r09-'))
const root = join(fixture, '标定工程')
const remote = join(fixture, 'remote.git')
const peer = join(fixture, 'peer')
const source = join(root, 'signal.txt')
const chinese = '新建 标定.txt'
const mergeSubject = '合并提交图测试：完成收发链路与标定记录，保留完整标题以便核对各个构建目标的行为'
const mergeMessage = '核对主线与分支的测试结果。\n\n保留这段说明以验证详情面板可滚动，并能读到最后一行。'
const errors = []
const appDirectory = resolve(process.env.CHERT_R09_APP || '.')
let app, page, authServer

function git(root, ...args) {
  return execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8' }).trim()
}

function identity(root) {
  git(root, 'config', 'user.name', 'Chert Test')
  git(root, 'config', 'user.email', 'chert@example.invalid')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.autocrlf', 'false')
}

function repositoryRequest(directory, action, options) {
  const binary = resolve(appDirectory, 'target', 'debug', process.platform === 'win32' ? 'chert-core.exe' : 'chert-core')
  const output = execFileSync(binary, ['--git'], {
    input: JSON.stringify({ directory, action, ...options }),
    encoding: 'utf8',
  })
  const reply = JSON.parse(output)
  assert.equal(reply.error, undefined, reply.error)
  return reply.value
}

async function checkBranchActions() {
  const directory = join(fixture, 'branches')
  await mkdir(directory)
  git(directory, 'init', '-q', '-b', 'main')
  identity(directory)
  const path = join(directory, 'settings.txt')
  const commit = async text => {
    await writeFile(path, text + '\n')
    git(directory, 'add', '--', 'settings.txt')
    git(directory, 'commit', '-qm', text)
  }
  const main = () => ({ expected: git(directory, 'rev-parse', 'HEAD'), previous: 'main' })
  const branch = name => {
    const choices = repositoryRequest(directory, 'options', { current: true })
    return { ...main(), text: name, revision: choices.find(item => item.name === name).id }
  }
  await commit('base')
  git(directory, 'switch', '-qc', 'sensor')
  await commit('sensor')
  git(directory, 'switch', '-q', 'main')
  const selected = branch('sensor')
  const run = (action, options = selected) => repositoryRequest(directory, action, options)
  assert.throws(() => run('deleteBranch'), /尚未合入/)
  assert.throws(() => run('mergeBranch', { ...selected, dirtyPaths: [path] }), /未保存/)
  assert.throws(() => run('mergeBranch', { ...selected, revision: selected.expected }), /已变化/)
  await writeFile(path, 'unsaved to Git\n')
  assert.throws(() => run('mergeBranch'), /储藏/)
  assert.equal(await readFile(path, 'utf8'), 'unsaved to Git\n')
  git(directory, 'restore', 'settings.txt')
  run('mergeBranch')
  assert.equal(git(directory, 'rev-parse', 'HEAD'), selected.revision)
  assert.throws(() => run('deleteBranch'), /已变化/)
  run('deleteBranch', branch('sensor'))
  assert.equal(git(directory, 'branch', '--list', 'sensor'), '')
  run('renameBranch', { ...main(), text: 'release' })
  assert.equal(git(directory, 'branch', '--show-current'), 'release')
  git(directory, 'switch', '-qc', 'main')
  await commit('primary')
  git(directory, 'switch', '-q', 'release')
  await commit('alternate')
  git(directory, 'switch', '-q', 'main')
  assert.throws(() => run('mergeBranch', branch('release')), /合并遇到冲突/)
  assert.equal(run('status', {}).status.entries[0].conflict, true)
  console.log('本地分支合并、删除与重命名，未提交、过期目标与合并冲突保护通过。')
}

async function checkFirstCommitAndRename() {
  const directory = join(fixture, 'first')
  await mkdir(directory)
  git(directory, 'init', '-q', '-b', 'main')
  identity(directory)
  const old = '信号 [A].txt'
  const current = '新信号 [B].txt'
  await writeFile(join(directory, old), 'first\n')
  assert.ok(repositoryRequest(directory, 'status').status.unborn)
  repositoryRequest(directory, 'stage', { path: old })
  repositoryRequest(directory, 'unstage', { path: old })
  assert.equal(git(directory, 'ls-files'), '')
  assert.equal(await readFile(join(directory, old), 'utf8'), 'first\n')
  git(directory, 'add', '--', old)
  git(directory, 'commit', '-qm', 'Initial file')
  await rename(join(directory, old), join(directory, current))
  git(directory, 'add', '-A', '--', old, current)
  const entry = repositoryRequest(directory, 'status').status.entries[0]
  assert.equal(entry.path, current)
  assert.equal(entry.original, old)
  assert.equal(entry.index, 'R')
  const comparison = repositoryRequest(directory, 'diff', { path: current, original: old, staged: true })
  assert.deepEqual(comparison.left, { path: old, text: 'first\n', exists: true })
  assert.deepEqual(comparison.right, { path: current, text: 'first\n', exists: true })
  assert.equal(comparison.workingPath, null)
  assert.equal(repositoryRequest(directory, 'status').branches, undefined)
  assert.deepEqual(repositoryRequest(directory, 'options'), { branches: ['main'], remotes: [] })
  await writeFile(join(directory, current), 'second\n')
  repositoryRequest(directory, 'stage', { path: current })
  assert.equal(git(directory, 'show', ':' + current), 'second')
  const renamed = repositoryRequest(directory, 'status').status.entries
  for (const staged of renamed.filter((entry) => entry.index !== '.'))
    repositoryRequest(directory, 'unstage', { path: staged.path })
  assert.equal(git(directory, 'diff', '--cached', '--name-only'), '')
  assert.equal(await readFile(join(directory, current), 'utf8'), 'second\n')
  console.log('首次提交前取消暂存、中文路径、重命名 diff 和工作文件保护通过。')
}

const feedback = () => page.locator('.git-status-feedback')
const notificationPreview = () => page.getByRole('region', { name: '工作台通知提示', exact: true })
const panel = () => page.getByRole('region', { name: '源代码管理', exact: true })
const button = (name) => panel().getByRole('button', { name, exact: true })
const section = (name) => panel().getByRole('group', { name, exact: true })
const sourceControl = () => page.getByRole('button', { name: '源代码管理', exact: true })

async function fixtureRepository() {
  await mkdir(root)
  await mkdir(remote)
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  git(root, 'init', '-q', '-b', 'main')
  identity(root)
  await writeFile(source, 'old calibration\n')
  git(root, 'add', '--', 'signal.txt')
  git(root, 'commit', '-qm', 'Baseline')
  git(root, 'branch', 'review')
  git(root, 'switch', '-qc', 'history-side')
  await writeFile(join(root, '分支文件.txt'), 'side branch payload\n')
  git(root, 'add', '--', '分支文件.txt')
  git(root, 'commit', '-qm', '历史分支提交')
  git(root, 'switch', '-qc', 'history-demo', 'main')
  await writeFile(join(root, 'main-line.txt'), 'main branch payload\n')
  git(root, 'add', '--', 'main-line.txt')
  git(root, 'commit', '-qm', '历史主线提交')
  git(root, 'merge', '-q', '--no-ff', 'history-side', '-m', mergeSubject, '-m', mergeMessage)
  git(root, 'tag', 'history-demo-tag')
  git(root, 'switch', '-q', 'main')
  git(root, 'remote', 'add', 'origin', remote)
  git(root, 'push', '-qu', 'origin', 'main')
  await writeFile(source, 'new calibration\n')
  await writeFile(join(root, chinese), '标定参数\n')
}

function wideText(value) {
  return Array.from({ length: 115 }, (_, index) => 'const char *line_' + index +
    ' = "' + String(index).padStart(3, '0') + ': ' + (index % 10 === 0 ? value : 'unchanged') +
    ' ' + 'long sample '.repeat(8) + '";').join('\n') + '\n'
}

async function checkDiffToolsAndFileSelection() {
  await writeFile(join(root, '.gitignore'), '/.chert-ignored/\n*.scratch\n!keep.scratch\n')
  await mkdir(join(root, '.chert-ignored'))
  await writeFile(join(root, '.chert-ignored', 'inside.txt'), 'ignored directory contents\n')
  await writeFile(join(root, 'cache.scratch'), 'ignored file\n')
  await writeFile(join(root, 'wide-diff.c'), wideText('baseline'))
  await Promise.all(['batch-a.txt', 'batch-b.txt', 'unrelated.txt', 'keep.scratch']
    .map((name) => writeFile(join(root, name), 'baseline\n')))
  git(root, 'add', '--', '.gitignore', 'wide-diff.c', 'batch-a.txt', 'batch-b.txt', 'unrelated.txt', 'keep.scratch')
  git(root, 'commit', '-qm', 'Diff tools fixture')
  const fileTree = page.getByRole('group', { name: '项目文件', exact: true })
  await page.getByRole('button', { name: '工程文件树', exact: true }).click()
  await fileTree.getByRole('button', { name: '.chert-ignored', exact: true }).waitFor()
  for (const name of ['.chert-ignored', 'cache.scratch']) {
    await fileTree.locator('.tree-ignored').getByText(name, { exact: true }).waitFor()
  }
  assert.equal(await fileTree.getByRole('button', { name: 'keep.scratch', exact: true }).getAttribute('aria-description'), null)
  await fileTree.getByRole('button', { name: '.chert-ignored', exact: true }).click()
  await fileTree.locator('.tree-ignored').getByText('inside.txt', { exact: true }).waitFor()
  await sourceControl().click()

  const wide = 'wide-diff.c'
  const working = '查看工作区变更差异 '
  const menu = page.getByRole('menu', { name: '文件变更操作', exact: true })
  const openMenu = (file) => button(working + file).click({ button: 'right' })
  await writeFile(join(root, wide), wideText('updated'))
  await button(working + wide).click()
  const tools = page.getByRole('group', { name: '差异工具栏', exact: true })
  const editor = (side) => page.locator('.git-diff .cm-merge-' + side)
  const next = tools.getByRole('button', { name: '下一个差异', exact: true })
  const restore = editor('b').getByRole('button', { name: '从左侧恢复此差异', exact: true })
  if (process.env.CHERT_GIT_HUNK_PREVIEW) {
    await restore.first().waitFor()
    await page.screenshot({ path: process.env.CHERT_GIT_HUNK_PREVIEW })
  }
  await restore.first().click()
  await editor('b').getByText(/line_0 = "000: baseline/).waitFor()
  await editor('b').getByText(/line_10 = "010: updated/).waitFor()
  assert.equal(await readFile(join(root, wide), 'utf8'), wideText('updated'))
  await page.getByLabel('工作区版本', { exact: true }).press('ControlOrMeta+z')
  await editor('b').getByText(/line_0 = "000: updated/).waitFor()
  await next.click()
  const activeLine = editor('b').locator('.cm-activeLine')
  const first = await activeLine.innerText()
  await next.click()
  assert.notEqual(await activeLine.innerText(), first)
  await tools.getByRole('button', { name: '上一个差异', exact: true }).click()
  assert.equal(await activeLine.innerText(), first)

  const scrollers = page.locator('.git-diff .cm-mergeViewEditor .cm-scroller')
  async function scroll(side, x, y) {
    await editor(side).locator('.cm-scroller').evaluate((node, position) => node.scrollTo(...position), [x, y])
  }
  async function verifyScroll(expected) {
    await page.waitForFunction((expected) => {
      const nodes = [...document.querySelectorAll('.git-diff .cm-mergeViewEditor .cm-scroller')]
      return nodes.length === 2 && nodes.every((node, index) =>
        Math.abs(node.scrollLeft - expected[index][0]) < 1 && Math.abs(node.scrollTop - expected[index][1]) < 1)
    }, expected, { timeout: 4000 }).catch(async (error) => {
      const measured = await scrollers.evaluateAll((nodes) => nodes.map((node) => {
        const css = getComputedStyle(node)
        return { x: node.scrollLeft, y: node.scrollTop, width: node.clientWidth, height: node.clientHeight,
          fullWidth: node.scrollWidth, fullHeight: node.scrollHeight, overflow: css.overflow, computedHeight: css.height }
      }))
      throw new Error('滚动未达到 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(measured), { cause: error })
    })
  }
  const sync = tools.getByRole('button', { name: '同步滚动', exact: true })
  assert.equal(await sync.getAttribute('aria-pressed'), 'true')
  await scroll('b', 170, 140)
  await verifyScroll([[170, 140], [170, 140]])
  await scroll('a', 260, 225)
  await verifyScroll([[260, 225], [260, 225]])
  assert.deepEqual(await scrollers.evaluateAll((nodes) => nodes.map((node) => {
    const gutter = node.querySelector('.cm-gutters')
    const rect = gutter.getBoundingClientRect()
    const scroller = node.getBoundingClientRect()
    const point = document.elementFromPoint(rect.left + rect.width / 2, scroller.top + 12)
    return [point?.closest('.cm-gutters') === gutter, getComputedStyle(gutter).backgroundColor !== 'rgba(0, 0, 0, 0)']
  })), [[true, true], [true, true]])
  if (process.env.CHERT_DIFF_TOOLS_PREVIEW) await page.screenshot({ path: process.env.CHERT_DIFF_TOOLS_PREVIEW })
  await sync.click()
  await scroll('b', 75, 85)
  await verifyScroll([[260, 225], [75, 85]])
  await sync.click()
  await verifyScroll([[75, 85], [75, 85]])
  await page.waitForFunction(() => {
    const alignedLines = ['a', 'b'].map((side) => [...document.querySelectorAll('.cm-merge-' + side + ' .cm-line')]
      .find((line) => line.textContent.startsWith('const char *line_10 =')))
    return alignedLines.every(Boolean) &&
      Math.abs(alignedLines[0].getBoundingClientRect().top - alignedLines[1].getBoundingClientRect().top) < 1
  })
  await tools.getByRole('button', { name: '暂存此文件', exact: true }).click()
  await section('已暂存').getByText(wide, { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('button[aria-label="下一个差异"]')?.disabled)
  assert.equal(git(root, 'show', ':' + wide), wideText('updated').trimEnd())
  await button('取消暂存 ' + wide).click()
  await button(working + wide).waitFor()

  const tracked = 'batch-a.txt'
  const second = 'batch-b.txt'
  const unrelated = 'unrelated.txt'
  const untracked = '选择 新文件.txt'
  const other = '保留 新文件.txt'
  await writeFile(join(root, tracked), 'already staged\n')
  git(root, 'add', '--', tracked)
  await writeFile(join(root, tracked), 'working copy\n')
  await writeFile(join(root, second), 'selected second\n')
  await writeFile(join(root, untracked), 'untracked\n')
  await writeFile(join(root, other), 'preserve\n')
  await writeFile(join(root, unrelated), 'outside selection\n')
  git(root, 'add', '--', unrelated)

  const discard = page.getByRole('dialog', { name: '放弃工作区变更？', exact: true })
  await openMenu(tracked)
  await menu.getByRole('menuitem', { name: '放弃变更…', exact: true }).click()
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await readFile(join(root, tracked), 'utf8'), 'working copy\n')
  await button('放弃变更 ' + tracked).click()
  await discard.getByLabel('所选文件', { exact: true }).getByText(tracked, { exact: true }).waitFor()
  await discard.getByRole('button', { name: '放弃变更', exact: true }).click()
  await discard.waitFor({ state: 'hidden' })
  assert.equal(await readFile(join(root, tracked), 'utf8'), 'already staged\n')
  await button('取消暂存 ' + tracked).click()
  await button(working + tracked).click()
  await button(working + second).hover()
  const rowStyle = (file) => button(working + file).evaluate((row) => {
    const style = getComputedStyle(row)
    return {
      height: row.offsetHeight,
      fill: style.backgroundColor,
      inset: style.backgroundClip === 'padding-box' &&
        parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderBottomWidth) > 0,
    }
  })
  const selected = await rowStyle(tracked)
  const hovered = await rowStyle(second)
  assert.notEqual(selected.fill, hovered.fill)
  assert.ok(selected.inset && hovered.inset)
  await button(working + second).click({ modifiers: ['Shift'] })
  assert.deepEqual(await rowStyle(second), { ...hovered, fill: selected.fill })
  assert.equal(await section('工作区变更').locator('.git-file[aria-pressed="true"]').count(), 2)
  await button('放弃变更 ' + other).click()
  assert.deepEqual(await discard.locator('.git-action-paths li').allTextContents(), [other])
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  await button('放弃变更 ' + second).click()
  assert.deepEqual((await discard.locator('.git-action-paths li').allTextContents()).sort(), [tracked, second].sort())
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  await button('暂存 ' + tracked).click()
  await button('取消暂存 ' + second).waitFor()
  await button('查看已暂存差异 ' + tracked).click()
  await button('查看已暂存差异 ' + second).click({ modifiers: ['ControlOrMeta'] })
  await button('取消暂存 ' + second).click()
  await button('暂存 ' + tracked).waitFor()
  await button('暂存 ' + second).waitFor()
  assert.equal(git(root, 'diff', '--cached', '--name-only'), unrelated)
  await button(working + tracked).click()
  await button(working + second).click({ modifiers: ['Shift'] })
  await openMenu(second)
  await menu.getByText('已选中 2 个文件', { exact: true }).waitFor()
  await menu.getByRole('menuitem', { name: '暂存所选变更', exact: true }).click()
  await section('已暂存').getByText(second, { exact: true }).waitFor()
  assert.equal(git(root, 'show', ':' + second), 'selected second')

  await writeFile(join(root, tracked), 'selected tracked\n')
  await button(working + tracked).click()
  await button(working + untracked).click({ modifiers: ['ControlOrMeta'] })
  await openMenu(untracked)
  if (process.env.CHERT_GIT_SELECTION_PREVIEW) await page.screenshot({ path: process.env.CHERT_GIT_SELECTION_PREVIEW })
  await menu.getByRole('menuitem', { name: '提交所选变更…', exact: true }).click()
  const commit = page.getByRole('dialog', { name: '提交所选变更', exact: true })
  await commit.getByLabel('提交说明', { exact: true }).fill('Selected files')
  await commit.getByRole('button', { name: '提交', exact: true }).click()
  await commit.waitFor({ state: 'hidden' })
  assert.deepEqual(git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split(/\r?\n/).sort(),
    [tracked, untracked].sort())
  assert.deepEqual(git(root, 'diff', '--cached', '--name-only').split(/\r?\n/).sort(), [second, unrelated].sort())

  await writeFile(join(root, second), 'changes to discard\n')
  await writeFile(join(root, untracked + '.bak'), 'new file to discard\n')
  await button(working + second).click()
  await button(working + untracked + '.bak').click({ modifiers: ['ControlOrMeta'] })
  await openMenu(second)
  await menu.getByRole('menuitem', { name: '放弃所选变更…', exact: true }).click()
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  await button('放弃变更 ' + second).click()
  assert.deepEqual((await discard.locator('.git-action-paths li').allTextContents()).sort(), [second, untracked + '.bak'].sort())
  await discard.getByRole('button', { name: '放弃变更', exact: true }).click()
  await discard.waitFor({ state: 'hidden' })
  assert.equal(await readFile(join(root, second), 'utf8'), 'selected second\n')
  await assert.rejects(readFile(join(root, untracked + '.bak')), { code: 'ENOENT' })
  assert.equal(await readFile(join(root, other), 'utf8'), 'preserve\n')
  assert.deepEqual(git(root, 'diff', '--cached', '--name-only').split(/\r?\n/).sort(), [second, unrelated].sort())
}

async function checkGitSelectionColors() {
  const tracked = '配色对比.txt'
  const added = '新增选区.txt'
  const text = 'alpha            omega\nbeta             theta\n'
  const context = '\nkeep a line after it\nkeep another line after it\n\n'
  await writeFile(join(root, tracked), 'before           old\nprevious         value\n\nconst timeout = 15;' +
    context + 'base end\n')
  git(root, 'add', '--', tracked)
  git(root, 'commit', '--only', '-qm', 'Selection rendering fixture', '--', tracked)
  await writeFile(join(root, tracked), text + '\nconst timeout = 30;' + context +
    'block example first\nblock example second\n\nbase end\n')
  await writeFile(join(root, added), text)

  async function pixelAt({ x, y }) {
    const image = await page.screenshot({
      clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 },
      scale: 'css',
    })
    return app.evaluate(({ nativeImage }, encoded) => {
      const pixel = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64')).getBitmap()
      return [pixel[2], pixel[1], pixel[0]]
    }, image.toString('base64'))
  }

  async function checkInlineMarkers(diff, editor, theme) {
    const partial = editor.locator('.cm-line').filter({ hasText: 'const timeout = 30;' })
    const timeout = partial.locator('.cm-changedText').getByText('30', { exact: true })
    await timeout.waitFor()
    assert.equal(await timeout.evaluate((element) => getComputedStyle(element).textDecorationLine), 'underline')
    assert.equal(await partial.locator('.cm-changedText').innerText(), '30')
    const original = diff.getByLabel('暂存区版本', { exact: true })
      .locator('.cm-line').filter({ hasText: 'const timeout = 15;' }).locator('.cm-changedText')
    assert.equal(await original.evaluate((element) => getComputedStyle(element).textDecorationLine), 'underline')
    for (const text of ['alpha', 'beta', 'block example first', 'block example second']) {
      const row = editor.locator('.cm-line.cm-changedLine').filter({ hasText: text })
      await row.waitFor()
      const marks = await row.locator('.cm-changedText').evaluateAll((elements) =>
        elements.map((element) => getComputedStyle(element).textDecorationLine))
      assert.ok(marks.length > 0, theme + ' 整行含有底层差异标记 ' + text)
      assert.ok(marks.every((mark) => mark === 'none'), theme + ' 整行只显示差异底色 ' + text)
    }
    if (theme === 'light' && process.env.CHERT_GIT_PARTIAL_DIFF_PREVIEW)
      await page.screenshot({ path: process.env.CHERT_GIT_PARTIAL_DIFF_PREVIEW })
  }

  async function checkSelection(name, label, capture = false) {
    await button(name).click()
    const diff = page.getByRole('region', { name: '文件对比', exact: true })
    const editor = diff.getByLabel(label, { exact: true })
    await editor.getByText(/alpha\s+omega/).waitFor()
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, theme)
      await editor.press('Control+Home')
      await editor.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      if (name.endsWith(tracked)) await checkInlineMarkers(diff, editor, theme)
      const points = await editor.evaluate((content) => {
        const rows = content.querySelectorAll('.cm-line')
        const position = (row, column) => {
          const walker = document.createTreeWalker(rows[row], NodeFilter.SHOW_TEXT)
          let text = walker.nextNode()
          while (text && column > text.length) {
            column -= text.length
            text = walker.nextNode()
          }
          const cursor = document.createRange()
          cursor.setStart(text, column)
          cursor.collapse(true)
          const rect = cursor.getBoundingClientRect()
          const line = rows[row].getBoundingClientRect()
          return { x: rect.left, y: line.top + line.height / 2 }
        }
        const styles = getComputedStyle(content)
        const rgb = (name) => {
          const hex = styles.getPropertyValue(name).trim()
          return [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16))
        }
        return {
          firstSample: position(0, 9), unselectedSample: position(0, 16), secondSample: position(1, 9),
          addition: rgb('--diff-added'), selection: rgb('--diff-selection'),
        }
      })
      assert.deepEqual(await pixelAt(points.firstSample), points.addition, theme + ' 新增底色 ' + name)
      assert.deepEqual(await pixelAt(points.secondSample), points.addition, theme + ' 邻行新增底色 ' + name)
      const selections = diff.locator('.cm-editor')
        .filter({ has: page.getByLabel(label, { exact: true }) }).locator('.cm-selectionBackground')
      for (let column = 0; column < 5; column++) await editor.press('ArrowRight')
      for (let column = 5; column < 15; column++) await editor.press('Shift+ArrowRight')
      await selections.first().waitFor({ timeout: 6000 })
      assert.deepEqual(await pixelAt(points.firstSample), points.selection, theme + ' 单行选区 ' + name)
      assert.deepEqual(await pixelAt(points.unselectedSample), points.addition, theme + ' 行内未选中片段 ' + name)
      assert.deepEqual(await pixelAt(points.secondSample), points.addition, theme + ' 未选中行 ' + name)
      await editor.press('Shift+ArrowDown')
      await selections.nth(1).waitFor({ timeout: 6000 })
      assert.deepEqual(await pixelAt(points.firstSample), points.selection, theme + ' 跨行首行选区 ' + name)
      assert.deepEqual(await pixelAt(points.secondSample), points.selection, theme + ' 跨行末行选区 ' + name)
      if (capture && process.env.CHERT_GIT_SELECTION_SCREENSHOTS) {
        const filename = label === '工作区版本' && name.endsWith(added) ? 'git-new-file-selection-' : 'git-diff-selection-'
        await page.screenshot({ path: join(process.env.CHERT_GIT_SELECTION_SCREENSHOTS, filename + theme + '.png') })
      }
      await editor.press('ArrowRight')
      await selections.first().waitFor({ state: 'detached', timeout: 6000 })
      assert.deepEqual(await pixelAt(points.firstSample), points.addition, theme + ' 取消选择后底色 ' + name)
    }
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  }

  await checkSelection('查看工作区变更差异 ' + tracked, '工作区版本', true)
  await checkSelection('查看工作区变更差异 ' + added, '工作区版本', true)
  await button('暂存 ' + added).click()
  await checkSelection('查看已暂存差异 ' + added, '暂存区版本')
  console.log('Windows 验证整行与整块新增只有底色、局部差异有下划线，浅深模式单行与跨行选区像素通过。')
}

async function previewDark(path) {
  if (!path) return
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await page.screenshot({ path })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
}

async function checkChangeSections() {
  const chip = sourceControl().getByTestId('git-change-count')
  assert.equal(await chip.innerText(), '2')
  const divider = panel().getByRole('separator', { name: '调整暂存区和工作区比例', exact: true })
  await page.waitForFunction(() => {
    const grip = document.querySelector('[aria-controls="git-staged-files"][role="separator"]')
    if (!grip || Number(grip.getAttribute('aria-valuenow')) <= 0) return false
    const { left, top, width, height } = grip.getBoundingClientRect()
    return document.elementFromPoint(left + width / 2, top + height / 2) === grip
  })
  const before = Number(await divider.getAttribute('aria-valuenow'))
  const bounds = await divider.boundingBox()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 55)
  await page.mouse.up()
  await page.waitForFunction((initial) =>
    Number(document.querySelector('[aria-controls="git-staged-files"][role="separator"]')
      ?.getAttribute('aria-valuenow')) > initial, before)
  const dragged = Number(await divider.getAttribute('aria-valuenow'))
  await button('折叠已暂存').click()
  await divider.waitFor({ state: 'hidden' })
  await section('已暂存').getByText('暂无变更').waitFor({ state: 'hidden' })
  await button('展开已暂存').click()
  await divider.waitFor()
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), dragged)
  await button('折叠工作区变更').click()
  await section('工作区变更').getByText('signal.txt').waitFor({ state: 'hidden' })
  const seam = await page.locator('.git-history-group').evaluate(history => {
    const changes = history.previousElementSibling.lastElementChild
    return parseFloat(getComputedStyle(changes.firstElementChild).borderBottomWidth) +
      parseFloat(getComputedStyle(history).borderTopWidth)
  })
  assert.ok(seam > 0 && seam <= 1, '折叠的工作区与提交历史之间只应有一条细线')
  await button('展开工作区变更').click()
  await section('工作区变更').getByText('signal.txt').waitFor()
  await button('暂存 signal.txt').click()
  await section('已暂存').getByText('signal.txt').waitFor()
  await writeFile(source, 'partially staged calibration\n')
  await section('工作区变更').getByText('signal.txt').waitFor()
  assert.equal(await chip.innerText(), '2')
  await previewDark(process.env.CHERT_R10_CHANGES_PREVIEW)
  await button('取消暂存 signal.txt').click()
  await section('已暂存').getByText('暂无变更').waitFor()
  await writeFile(source, 'new calibration\n')
  await divider.dblclick()
}

async function checkHistoryPaging() {
  const directory = join(fixture, 'history-pages')
  await mkdir(directory)
  git(directory, 'init', '-q', '-b', 'main')
  const stream = []
  for (let index = 1; index <= 83; index++) {
    const subject = 'History page commit ' + index
    stream.push(
      'commit refs/heads/main',
      'committer Chert Test <chert@example.invalid> ' + (1700000000 + index) + ' +0000',
      'data ' + Buffer.byteLength(subject),
      subject,
      '',
    )
  }
  execFileSync('git', ['-C', directory, 'fast-import', '--quiet'], { input: stream.join('\n') + '\n' })
  const first = repositoryRequest(directory, 'history', { offset: 0 })
  const second = repositoryRequest(directory, 'history', {
    offset: first.next, previous: first.commits.at(-1).id,
  })
  assert.equal(first.commits.length, 80)
  assert.equal(first.next, 80)
  assert.equal(second.commits.length, 3)
  assert.equal(second.next, null)
  assert.equal(first.commits[0].subject, 'History page commit 83')
  assert.equal(second.commits.at(-1).subject, 'History page commit 1')
  assert.equal(new Set([...first.commits, ...second.commits].map((commit) => commit.id)).size, 83)
}

async function checkHistory() {
  const empty = join(fixture, 'history-empty')
  await mkdir(empty)
  git(empty, 'init', '-q', '-b', 'main')
  assert.deepEqual(repositoryRequest(empty, 'history'), { commits: [], next: null })
  assert.deepEqual(repositoryRequest(empty, 'history', { current: true }), { commits: [], next: null })

  const merge = git(root, 'rev-parse', 'history-demo')
  const details = repositoryRequest(root, 'commitDetails', { revision: merge })
  assert.equal(details.parentCount, 2)
  assert.equal(details.base, git(root, 'rev-parse', merge + '^1'))
  assert.deepEqual(details.files, [{ kind: 'A', path: '分支文件.txt', original: null }])
  const versions = repositoryRequest(root, 'diff', {
    path: '分支文件.txt', revision: merge, base: details.base,
  })
  assert.equal(versions.left.exists, false)
  assert.equal(versions.right.text, 'side branch payload\n')
  assert.equal(versions.workingPath, null)
  const initial = repositoryRequest(root, 'commitDetails', { revision: git(root, 'rev-parse', 'main') })
  assert.equal(initial.base, null)
  assert.deepEqual(initial.files, [{ kind: 'A', path: 'signal.txt', original: null }])

  const history = panel().getByRole('region', { name: 'Git 提交历史', exact: true })
  const mergeRow = history.locator('.history-row').filter({ hasText: mergeSubject })
  assert.equal(await history.count(), 0)
  await button('展开提交历史').click()
  await history.getByText('Baseline', { exact: true }).waitFor()
  assert.equal(await history.getByRole('button', { name: '当前分支', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await history.getByRole('button', { name: '分支图', exact: true }).getAttribute('aria-pressed'), 'true')
  await mergeRow.waitFor({ state: 'hidden' })
  await history.getByRole('button', { name: '所有分支', exact: true }).click()
  await mergeRow.waitFor()
  await section('工作区变更').getByText('signal.txt').waitFor()
  const historyDivider = panel().getByRole('separator', { name: '调整变更区和提交历史比例' })
  const beforeHistory = Number(await historyDivider.getAttribute('aria-valuenow'))
  await historyDivider.press('ArrowUp')
  assert.ok(Number(await historyDivider.getAttribute('aria-valuenow')) < beforeHistory)
  assert.ok(await history.locator('.history-connector path').count() > 0)
  assert.ok(await history.locator('.history-graph circle').count() >= 4)
  await history.getByRole('button', { name: '当前分支', exact: true }).click()
  await history.getByText('Baseline', { exact: true }).waitFor()
  await mergeRow.waitFor({ state: 'hidden' })
  await gitAction('history-demo')
  await mergeRow.waitFor()
  await gitAction('main')
  await mergeRow.waitFor({ state: 'hidden' })
  await history.getByRole('button', { name: '所有分支', exact: true }).click()
  await mergeRow.waitFor()
  await history.getByRole('button', { name: '提交列表', exact: true }).click()
  assert.equal(await history.locator('.history-graph').count(), 0)
  await history.getByRole('button', { name: '分支图', exact: true }).click()

  await mergeRow.click()
  const detail = history.getByRole('region', { name: '提交详情', exact: true })
  const headline = detail.getByRole('heading', { name: mergeSubject, exact: true })
  await headline.waitFor()
  await detail.getByText('保留这段说明以验证详情面板可滚动，并能读到最后一行。', { exact: false }).waitFor()
  await detail.getByText(merge, { exact: true }).waitFor()
  assert.ok(await headline.evaluate((element) => {
    const style = getComputedStyle(element)
    return element.scrollWidth <= element.clientWidth && element.offsetHeight > parseFloat(style.lineHeight)
  }))
  const detailDivider = history.getByRole('separator', { name: '调整提交列表和详情比例' })
  const beforeDetails = Number(await detailDivider.getAttribute('aria-valuenow'))
  const bounds = await detailDivider.boundingBox()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 - 34)
  await page.mouse.up()
  assert.ok(Number(await detailDivider.getAttribute('aria-valuenow')) < beforeDetails)
  await history.getByRole('button', { name: '提交列表', exact: true }).click()
  if (process.env.CHERT_HISTORY_LIST_PREVIEW)
    await page.screenshot({ path: process.env.CHERT_HISTORY_LIST_PREVIEW })
  await history.getByRole('button', { name: '分支图', exact: true }).click()
  const change = history.getByRole('button', { name: '查看提交差异 分支文件.txt', exact: true })
  await change.click()
  const diff = page.getByRole('region', { name: '文件对比', exact: true })
  await diff.getByText('新增', { exact: true }).waitFor()
  assert.equal(await diff.locator('.cm-mergeView').count(), 0)
  const revised = diff.getByLabel(/^提交 .+版本$/)
  await revised.getByText('side branch payload', { exact: true }).waitFor()
  await page.locator('.tab-current.tab-preview').filter({ hasText: '分支文件.txt' }).waitFor()
  await change.dblclick()
  await page.locator('.tab-current:not(.tab-preview)').filter({ hasText: '分支文件.txt' }).waitFor()
  assert.equal(await revised.getAttribute('contenteditable'), 'false')
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  await previewDark(process.env.CHERT_R10_HISTORY_PREVIEW)
  await page.getByRole('button', { name: /^关闭 分支文件\.txt（[0-9a-f]+）$/ }).click()
  await button('折叠提交历史').click()
  await history.waitFor({ state: 'hidden' })
  await button('展开提交历史').click()
  await headline.waitFor()
  await button('折叠提交历史').click()
}

async function checkMenus() {
  const edit = page.getByRole('navigation', { name: '应用菜单' }).getByRole('button', { name: '编辑', exact: true })
  await edit.click()
  const menu = page.getByRole('menu')
  const search = menu.getByRole('menuitem', { name: /在工程中搜索/ })
  const replace = menu.getByRole('menuitem', { name: /在工程中替换/ })
  for (const item of [search, replace]) {
    assert.ok(await item.locator('span').evaluate((label) => {
      const style = getComputedStyle(label)
      return style.whiteSpace === 'nowrap' && label.scrollWidth <= label.clientWidth + 1
    }))
  }
  assert.equal(await page.locator('.rail').evaluate((rail) => rail.getBoundingClientRect().width), 52)
  if (process.env.CHERT_MAIN_MENU_PREVIEW) await page.screenshot({ path: process.env.CHERT_MAIN_MENU_PREVIEW })
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
}

async function checkBranchPicker() {
  await gitAction('合并分支…')
  const dialog = page.getByRole('dialog', { name: '合并分支', exact: true })
  const field = dialog.getByRole('combobox', { name: '来源分支' })
  const confirm = dialog.getByRole('button', { name: '合并', exact: true })
  await field.click()
  assert.ok(await confirm.isDisabled())
  const picker = await field.evaluate(element => ({
    appearance: getComputedStyle(element).appearance,
    open: element.matches(':open'),
    inset: element.getBoundingClientRect().right - element.querySelector('button svg').getBoundingClientRect().right,
    values: [...element.options].filter(option => option.getBoundingClientRect().height).map(option => option.value),
  }))
  assert.equal(picker.appearance, 'base-select')
  assert.ok(picker.open && picker.inset >= 8)
  assert.ok(picker.values.includes('review') && !picker.values.includes('main') && !picker.values.includes(''))
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  assert.equal(await field.inputValue(), picker.values.at(-1))
  assert.ok(await confirm.isEnabled())
  await field.click()
  await page.keyboard.press('Escape')
  assert.ok(await dialog.isVisible())
  assert.equal(await field.evaluate(element => element.matches(':open')), false)
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function checkMoreActions() {
  async function action(name) {
    await button('更多 Git 操作').click()
    const menu = page.getByRole('dialog', { name: '更多 Git 操作', exact: true })
    await menu.getByRole('button', { name, exact: true }).click()
  }
  if (process.env.CHERT_GIT_MENU_PREVIEW) {
    await button('更多 Git 操作').click()
    await page.getByRole('dialog', { name: '更多 Git 操作', exact: true }).waitFor()
    await page.screenshot({ path: process.env.CHERT_GIT_MENU_PREVIEW })
    await page.keyboard.press('Escape')
  }
  await action('新建分支…')
  const branch = page.getByRole('dialog', { name: '新建分支', exact: true })
  const checkout = branch.getByRole('checkbox', { name: '创建后切换' })
  assert.ok(await checkout.isChecked())
  await checkout.uncheck()
  await checkout.check()
  await branch.getByLabel('分支名称').fill('invalid branch name')
  await branch.getByRole('button', { name: '创建', exact: true }).click()
  await branch.getByRole('alert').getByText('分支名称无效', { exact: true }).waitFor()
  assert.equal(await notificationPreview().count(), 0)
  await branch.getByLabel('分支名称').fill('ui/git-menu-check')
  await branch.getByRole('button', { name: '创建', exact: true }).click()
  await branch.waitFor({ state: 'hidden' })
  assert.equal(git(root, 'branch', '--show-current'), 'ui/git-menu-check')
  await gitAction('main')
  await feedback().getByText('已切换分支。', { exact: true }).waitFor()

  await action('暂存已跟踪变更')
  await feedback().getByText('已暂存已跟踪变更。', { exact: true }).waitFor()
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'signal.txt')

  const stash = async (menu, name, message) => {
    await action(menu)
    const dialog = page.getByRole('dialog', { name, exact: true })
    await dialog.getByLabel('储藏说明（可选）', { exact: true }).fill(message)
    await dialog.getByRole('button', { name: '储藏', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const apply = async (message) => {
    await action('应用储藏…')
    const dialog = page.getByRole('dialog', { name: '应用储藏', exact: true })
    await dialog.getByRole('button', { name: new RegExp(message) }).click()
    await dialog.getByRole('button', { name: '应用', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await readFile(source, 'utf8'), 'new calibration\n')
  }

  await stash('储藏已跟踪变更…', '储藏已跟踪变更', '保留未跟踪文件')
  assert.equal(await readFile(source, 'utf8'), 'old calibration\n')
  assert.equal(await readFile(join(root, chinese), 'utf8'), '标定参数\n')
  await apply('保留未跟踪文件')
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'signal.txt')
  await button('取消暂存 signal.txt').click()
  await section('已暂存').getByText('暂无变更').waitFor()

  await stash('储藏全部变更…', '储藏全部变更', '包含未跟踪文件')
  await assert.rejects(readFile(join(root, chinese), 'utf8'), { code: 'ENOENT' })
  await apply('包含未跟踪文件')
  assert.equal(await readFile(join(root, chinese), 'utf8'), '标定参数\n')
  assert.equal(repositoryRequest(root, 'stashes').length, 2)
}

async function openDiff(name, expected) {
  await button(name).click()
  const diff = page.getByRole('region', { name: '文件对比', exact: true })
  const left = name.includes('已暂存') ? '上次提交版本' : '暂存区版本'
  const right = name.includes('已暂存') ? '暂存区版本' : '工作区版本'
  if (expected[0]) await diff.getByLabel(left).getByText(expected[0], { exact: true }).waitFor()
  else await diff.getByText('新增', { exact: true }).waitFor()
  const revised = diff.getByLabel(right)
  await revised.getByText(expected[1], { exact: true }).waitFor()
  assert.equal(await page.locator('.tab-current.tab-preview').count(), 1, name + ' 应单击预览')
  assert.equal(await revised.getAttribute('contenteditable'), name.includes('已暂存') ? 'false' : 'true')
  if (expected[0]) assert.equal(await diff.getByLabel(left).getAttribute('contenteditable'), 'false')
  assert.equal(await page.locator('dialog:modal').count(), 0)
  if (name.includes('已暂存'))
    assert.equal(await diff.getByRole('button', { name: '从左侧恢复此差异', exact: true }).count(), 0)
  if (expected[0]) {
    const sideBySide = await diff.locator('.cm-mergeViewEditor').evaluateAll((panes) => {
      const [left, right] = panes.map((pane) => pane.getBoundingClientRect())
      return left && right && left.x < right.x && left.y === right.y
    })
    assert.ok(sideBySide)
  } else {
    assert.equal(await diff.locator('.cm-editor').count(), 1)
    assert.equal(await diff.getByLabel(left, { exact: true }).count(), 0)
    assert.equal(await diff.locator('.cm-mergeView').count(), 0)
    assert.equal(await page.getByRole('button', { name: '同步滚动', exact: true }).count(), 0)
    assert.equal(await diff.getByRole('button', { name: '从左侧恢复此差异', exact: true }).count(), 0)
    if (!name.includes('已暂存') && process.env.CHERT_GIT_ADDITION_PREVIEW)
      await page.screenshot({ path: process.env.CHERT_GIT_ADDITION_PREVIEW })
  }
  if (name.endsWith('signal.txt') && !name.includes('已暂存') && process.env.CHERT_R09_DIFF_PREVIEW)
    await page.screenshot({ path: process.env.CHERT_R09_DIFF_PREVIEW })
  const strip = page.getByLabel('打开的文件', { exact: true })
  const close = strip.getByRole('button', { name: /^关闭 .*（(?:暂存|工作区)）$/ })
  await strip.getByRole('button', { name: 'signal.txt', exact: true }).click()
  await diff.waitFor({ state: 'hidden' })
  await strip.getByRole('button', { name: /（(?:暂存|工作区)）$/ }).and(strip.locator('.tab > button:first-child')).click()
  await diff.waitFor()
  await close.click()
  await diff.waitFor({ state: 'hidden' })
}

async function checkEditableDiff() {
  await button('查看工作区变更差异 signal.txt').click()
  const diff = page.getByRole('region', { name: '文件对比', exact: true })
  const right = diff.getByLabel('工作区版本', { exact: true })
  const left = diff.getByLabel('暂存区版本', { exact: true })
  const strip = page.getByLabel('打开的文件', { exact: true })
  const tabTitles = strip.locator('.tab > button:first-child')
  const editTab = tabTitles.filter({ has: page.getByText('signal.txt', { exact: true }) })
  const diffTab = tabTitles.filter({ has: page.getByText('signal.txt（工作区）', { exact: true }) })
  const dirtyMark = diffTab.locator('..').locator('.dirty')
  const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'
  const save = process.platform === 'darwin' ? 'Meta+s' : 'Control+s'
  await right.getByText('new calibration', { exact: true }).waitFor()
  const restore = diff.getByRole('button', { name: '从左侧恢复此差异', exact: true })
  await restore.click()
  await right.getByText('old calibration', { exact: true }).waitFor()
  assert.equal(await readFile(source, 'utf8'), 'new calibration\n')
  await dirtyMark.waitFor()
  assert.equal(await strip.locator('.tab-current.tab-preview').count(), 0, '编辑右侧文件后应保留对比标签')
  await right.press(undo)
  await right.getByText('new calibration', { exact: true }).waitFor()
  await dirtyMark.waitFor({ state: 'hidden' })
  await right.press('Control+Home')
  await right.press('End')
  await page.keyboard.insertText(' revised')
  await right.getByText('new calibration revised', { exact: true }).waitFor()
  await left.getByText('old calibration', { exact: true }).waitFor()
  assert.equal(await readFile(source, 'utf8'), 'new calibration\n')

  await editTab.click()
  const editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.getByText('new calibration revised', { exact: true }).waitFor()
  await editor.press(undo)
  await editor.getByText('new calibration', { exact: true }).waitFor()
  await diffTab.click()
  await right.getByText('new calibration', { exact: true }).waitFor()
  await right.press('Control+Home')
  await right.press('End')
  await page.keyboard.insertText(' revised')
  await right.press(save)
  await dirtyMark.waitFor({ state: 'hidden' })
  assert.equal(await readFile(source, 'utf8'), 'new calibration revised\n')
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  await right.press(undo)
  await right.getByText('new calibration', { exact: true }).waitFor()
  await right.press(save)
  await dirtyMark.waitFor({ state: 'hidden' })
  assert.equal(await readFile(source, 'utf8'), 'new calibration\n')
  await strip.getByRole('button', { name: '关闭 signal.txt（工作区）', exact: true }).click()
}

async function checkVisibleDiffSync() {
  await page.getByRole('button', { name: '向右拆分编辑器', exact: true }).click()
  await button('查看工作区变更差异 signal.txt').click()
  const right = page.getByRole('region', { name: '文件对比', exact: true })
    .getByLabel('工作区版本', { exact: true })
  const ordinary = page.getByLabel('代码编辑区', { exact: true })
  await right.getByText('new calibration', { exact: true }).waitFor()
  await right.press('Control+Home')
  await right.press('End')
  await page.keyboard.insertText(' synced')
  await ordinary.getByText('new calibration synced', { exact: true }).waitFor()
  await ordinary.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await right.getByText('new calibration', { exact: true }).waitFor()

  const second = page.getByLabel('第 2 组打开的文件', { exact: true })
  await second.getByRole('button', { name: '关闭 signal.txt（工作区）', exact: true }).click()
  await second.getByRole('button', { name: '关闭 signal.txt', exact: true }).click()
  await page.getByLabel('打开的文件', { exact: true }).waitFor()
}

async function checkClosingDiffDraft() {
  await button('查看工作区变更差异 ' + chinese).click()
  const compare = page.getByRole('region', { name: '文件对比', exact: true })
  const right = compare.getByLabel('工作区版本', { exact: true })
  await right.getByText('标定参数', { exact: true }).waitFor()
  await right.press('End')
  await page.keyboard.insertText('草稿')
  await right.getByText('标定参数草稿', { exact: true }).waitFor()
  const close = page.getByRole('button', { name: '关闭 ' + chinese + '（工作区）', exact: true })
  await close.click()
  const confirm = page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true })
  await confirm.getByRole('button', { name: '继续编辑', exact: true }).click()
  await right.getByText('标定参数草稿', { exact: true }).waitFor()
  await close.click()
  await confirm.getByRole('button', { name: '放弃修改', exact: true }).click()
  await compare.waitFor({ state: 'hidden' })
  assert.equal(await readFile(join(root, chinese), 'utf8'), '标定参数\n')
}

const status = () => page.getByRole('button', { name: 'Git 分支与同步', exact: true })
const gitPopup = () => page.getByRole('dialog', { name: 'Git 分支与同步', exact: true })
async function gitAction(name) {
  if (!(await gitPopup().isVisible())) await status().click()
  await gitPopup().getByRole('button', { name, exact: true }).click()
}

try {
  await checkFirstCommitAndRename()
  await checkBranchActions()
  await checkHistoryPaging()
  await fixtureRepository()
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath,
    args: [appDirectory, '--user-data-dir=' + join(fixture, 'profile'), root, source],
    env,
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const tree = page.getByRole('group', { name: '项目文件', exact: true })
  await tree.getByRole('button', { name: 'signal.txt', exact: true }).locator('.git-mark[data-kind="M"]').waitFor()
  await tree.getByRole('button', { name: chinese, exact: true }).locator('.git-mark[data-kind="?"]').waitFor()

  await sourceControl().click()
  await section('工作区变更').getByText('signal.txt').waitFor()
  await checkChangeSections()
  await checkHistory()
  await checkBranchPicker()
  await section('工作区变更').getByText('signal.txt').waitFor()
  await status().getByText('main', { exact: true }).waitFor()
  assert.equal(await panel().getByText('main', { exact: true }).count(), 0)
  assert.equal(await panel().getByLabel('提交说明').count(), 0)
  await openDiff('查看工作区变更差异 signal.txt', ['old calibration', 'new calibration'])
  await openDiff('查看工作区变更差异 ' + chinese, [null, '标定参数'])
  await button('暂存 ' + chinese).click()
  await openDiff('查看已暂存差异 ' + chinese, [null, '标定参数'])
  await button('取消暂存 ' + chinese).click()
  await button('查看工作区变更差异 ' + chinese).waitFor()
  await button('查看工作区变更差异 ' + chinese).click()
  await page.locator('.tab-current.tab-preview').filter({ hasText: chinese }).waitFor()
  await checkEditableDiff()
  assert.equal(await page.locator('.tab').filter({ hasText: chinese }).count(), 0, '相邻变更应复用预览位')
  await checkVisibleDiffSync()
  await checkClosingDiffDraft()
  await checkMenus()
  await checkMoreActions()
  const more = page.getByRole('dialog', { name: '更多 Git 操作', exact: true })
  await button('更多 Git 操作').click()
  await more.getByRole('button', { name: '全部暂存', exact: true }).click()
  await feedback().getByText('已全部暂存。', { exact: true }).waitFor()
  assert.deepEqual(git(root, 'diff', '--cached', '--name-only').split(/\r?\n/).sort(), ['signal.txt', chinese].sort())
  await button('更多 Git 操作').click()
  await more.getByRole('button', { name: '取消全部暂存', exact: true }).click()
  await feedback().getByText('已取消全部暂存。', { exact: true }).waitFor()
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  const screenshot = process.env.CHERT_R09_PREVIEW
  if (screenshot) await page.screenshot({ path: screenshot })
  await button('暂存 signal.txt').click()
  await section('已暂存').getByText('signal.txt').waitFor()
  assert.equal(git(root, 'diff', '--cached', '--name-only'), 'signal.txt')
  await openDiff('查看已暂存差异 signal.txt', ['old calibration', 'new calibration'])
  await button('取消暂存 signal.txt').click()
  await section('已暂存').getByText('暂无变更').waitFor()
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  assert.equal(await readFile(source, 'utf8'), 'new calibration\n')
  await button('暂存 signal.txt').click()
  await section('已暂存').getByText('signal.txt').waitFor()
  await button('提交已暂存变更').click()
  const commit = page.getByRole('dialog', { name: '提交已暂存变更', exact: true })
  await commit.getByLabel('提交说明', { exact: true }).fill('校准：更新信号')
  await commit.getByRole('button', { name: '提交', exact: true }).click()
  await commit.waitFor({ state: 'hidden' })
  await feedback().getByText('提交已创建。', { exact: true }).waitFor()
  assert.equal(git(root, 'log', '-1', '--format=%s'), '校准：更新信号')
  assert.equal(git(root, 'ls-files', '--', chinese), '')
  await section('工作区变更').getByText(chinese).waitFor()

  const editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.focus()
  await page.keyboard.insertText('未保存')
  await gitAction('review')
  await notificationPreview().getByRole('alert').getByText(/先保存/).waitFor()
  await notificationPreview().getByRole('button', { name: '收起通知提示', exact: true }).click()
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  await editor.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await gitAction('review')
  await feedback().getByText('已切换分支。', { exact: true }).waitFor()
  assert.equal(git(root, 'branch', '--show-current'), 'review')
  assert.equal(await readFile(source, 'utf8'), 'old calibration\n')
  await gitAction('main')
  await feedback().getByText('已切换分支。', { exact: true }).waitFor()
  assert.equal(git(root, 'branch', '--show-current'), 'main')

  await gitAction('推送')
  await feedback().getByText('已推送。', { exact: true }).waitFor()
  assert.equal(git(remote, 'rev-parse', 'main'), git(root, 'rev-parse', 'main'))
  git(fixture, 'clone', '-q', remote, peer)
  identity(peer)
  await writeFile(join(peer, 'peer.txt'), 'upstream calibration\n')
  git(peer, 'add', '--', 'peer.txt')
  git(peer, 'commit', '-qm', 'Remote update')
  git(peer, 'push', '-q', 'origin', 'main')
  await gitAction('获取')
  await feedback().getByText('已获取远端更新。', { exact: true }).waitFor()
  await status().click()
  await gitPopup().getByText(/落后 1/).waitFor()
  await gitAction('拉取')
  await feedback().getByText('已拉取。', { exact: true }).waitFor()
  assert.equal(git(root, 'rev-parse', 'main'), git(peer, 'rev-parse', 'main'))
  assert.equal(await readFile(join(root, 'peer.txt'), 'utf8'), 'upstream calibration\n')

  git(root, 'remote', 'set-url', 'origin', join(fixture, 'missing.git'))
  await gitAction('获取')
  await notificationPreview().getByText('获取远端更新失败', { exact: true }).waitFor()
  await notificationPreview().getByText('技术详情', { exact: true }).click()
  await notificationPreview().getByText(/repository|remote/i).waitFor()
  await notificationPreview().getByRole('button', { name: '收起通知提示', exact: true }).click()
  git(root, 'add', '--', chinese)
  await section('已暂存').getByText(chinese, { exact: true }).waitFor()
  await button('取消暂存 ' + chinese).click()
  await section('已暂存').getByText('暂无变更', { exact: true }).waitFor()

  authServer = createServer((_request, response) => {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Chert fixture"' })
    response.end()
  })
  await new Promise((resolve, reject) => {
    authServer.once('error', reject)
    authServer.listen(0, '127.0.0.1', resolve)
  })
  git(root, 'config', 'credential.helper', '')
  git(root, 'remote', 'set-url', 'origin', 'http://127.0.0.1:' + authServer.address().port + '/repo')
  const geometry = () => page.locator('.git-workspace, .editor-group[data-active="true"]').evaluateAll((nodes) => nodes.map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  }))
  const beforeFailure = await geometry()
  assert.equal(beforeFailure.length, 2, '测量侧栏和当前编辑组')
  await gitAction('获取')
  const toast = notificationPreview()
  const rawError = /terminal prompts disabled|could not read Username|authentication|credential/i
  await toast.getByRole('alert').getByText('Git 认证失败', { exact: true }).waitFor()
  await toast.getByText(/检查本机 Git 凭据/).waitFor()
  assert.equal(await toast.getByText(rawError).isVisible(), false)
  assert.equal(await panel().getByText(rawError).count(), 0)
  await page.getByText('正在处理 Git 操作…', { exact: true }).waitFor({ state: 'hidden' })
  assert.deepEqual(await geometry(), beforeFailure, '通知不改变侧栏或编辑区尺寸')
  if (process.env.CHERT_GIT_ERROR_PREVIEW) await page.screenshot({ path: process.env.CHERT_GIT_ERROR_PREVIEW })
  await toast.getByText('技术详情', { exact: true }).click()
  await toast.getByText(rawError).waitFor()
  if (process.env.CHERT_GIT_ERROR_DETAILS) await page.screenshot({ path: process.env.CHERT_GIT_ERROR_DETAILS })
  await toast.waitFor({ state: 'hidden', timeout: 5500 })
  await page.getByRole('button', { name: '通知', exact: true }).click()
  const center = page.getByRole('region', { name: '工作台通知', exact: true })
  await center.getByText('Git 认证失败', { exact: true }).waitFor()
  await center.getByRole('button', { name: '清除通知：Git 认证失败', exact: true }).click()
  assert.equal(await center.getByText('Git 认证失败', { exact: true }).count(), 0)
  await center.getByText('获取远端更新失败', { exact: true }).waitFor()
  await center.getByRole('button', { name: '清除全部通知', exact: true }).click()
  await center.getByText('暂无通知', { exact: true }).waitFor()
  await center.getByRole('button', { name: '关闭通知面板', exact: true }).click()
  assert.deepEqual(await geometry(), beforeFailure)
  await checkDiffToolsAndFileSelection()
  await checkGitSelectionColors()
  assert.deepEqual(errors, [])
  console.log('Windows Git 回归通过：历史默认项、菜单单行、列表拖动、分支创建、批量暂存、储藏与应用、历史差异、单栏新增文件、单块恢复、行内放弃、远端同步和认证通知。')
} catch (error) {
  if (page && !page.isClosed()) console.log((await page.locator('body').innerText()).slice(-3300))
  throw error
} finally {
  try {
    authServer?.close()
    if (app) await app.close()
  } finally {
    await rm(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 160 })
  }
}
