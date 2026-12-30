import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const fixture = await mkdtemp(join(tmpdir(), 'chert-git-parent-'))
const appDirectory = resolve(process.env.CHERT_R09_APP || '.')
const profile = join(fixture, 'profile')
const actual = process.argv[2] && resolve(process.argv[2])
const repo = actual ? execFileSync('git', ['-C', actual, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim() : join(fixture, '标定工程')
const folder = actual || join(repo, 'sample', 'IAR')
const other = join(fixture, 'independent')
const relativeFile = 'apps/other.txt'
const screenshots = resolve('artifacts/git-parent/screens')
const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const panel = () => page.getByRole('region', { name: '源代码管理', exact: true })
const count = () => button('源代码管理').locator('.git-change-count')
const branch = () => button('Git 分支与同步')
const repository = () => panel().locator('.git-repository-name')
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const shot = name => page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })

async function createFixture() {
  await mkdir(folder, { recursive: true })
  await mkdir(join(repo, 'apps'))
  await mkdir(other)
  git(repo, 'init', '-q', '-b', 'main')
  git(other, 'init', '-q', '-b', 'other')
  await writeFile(join(repo, relativeFile), 'original\n')
  await writeFile(join(repo, 'unchanged.txt'), 'unchanged\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture', 'commit', '-qm', 'baseline')
  await writeFile(join(repo, relativeFile), 'modified\n')
  await writeFile(join(folder, 'local.txt'), 'inside\n')
  await writeFile(join(other, 'another.txt'), 'another\n')
}

async function launch() {
  app = await electron.launch({ executablePath, args: [appDirectory, '--user-data-dir=' + profile, folder], env })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  await page.emulateMedia({ colorScheme: actual ? 'dark' : 'light', reducedMotion: 'reduce' })
  await page.locator('.project-chip').filter({ hasText: basename(folder) }).waitFor()
  if (actual) {
    const prompt = page.locator('dialog.iar-target-prompt')
    await button('稍后', prompt).click()
  }
}

async function openPanel() {
  if (!await panel().isVisible()) await button('源代码管理').click()
  await panel().waitFor()
}

async function switchProject(path) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
  await page.keyboard.press('Control+Shift+o')
  if (path !== folder) await electron.trust(page)
  await page.locator('.project-chip').filter({ hasText: basename(path) }).waitFor()
  await openPanel()
}

async function verifyActivation() {
  await launch()
  const preview = page.getByRole('region', { name: '工作台通知提示', exact: true })
  await button('使用整个仓库', preview).waitFor()
  if (actual) await shot('iar-notice')
  else {
    await button('暂不使用', preview).click()
    await preview.waitFor({ state: 'hidden' })
  }
  await openPanel()
  const proposal = panel().locator('.git-parent-offer')
  await proposal.waitFor()
  await preview.waitFor({ state: 'hidden' })
  assert.equal(resolve(await proposal.locator('span').innerText()), resolve(repo))
  assert.equal(await branch().count(), 0)
  assert.equal(await count().count(), 0)
  assert.equal(await panel().locator('.git-file').count(), 0)
  if (!actual) {
    const result = await page.evaluate(folder => window.chert.git(folder, 'status'), folder)
    assert.deepEqual(Object.keys(result), ['parentRoot'])
    for (const action of ['history', 'stageAll', 'worktrees']) {
      await assert.rejects(page.evaluate(([folder, action]) => window.chert.git(folder, action), [folder, action]), /尚未启用/)
    }
    assert.equal(git(repo, 'diff', '--cached', '--name-only'), '')
  }
  await shot(actual ? 'iar-offer' : 'offer')
  await button('使用此仓库', panel()).click()
  await branch().waitFor()
  await repository().getByText(basename(repo), { exact: true }).waitFor()
  assert.equal(resolve(await repository().getAttribute('title')), resolve(repo))
  assert.equal(await page.locator('.project-chip').innerText(), basename(folder))
  assert.ok((await branch().innerText()).includes(git(repo, 'branch', '--show-current')))
  if (actual) {
    const total = git(repo, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).length
    if (total) assert.equal(await count().innerText(), total > 999 ? '999+' : String(total))
    else assert.equal(await count().count(), 0)
    console.log('IAR', basename(repo), await branch().innerText(), total)
  }
  await shot(actual ? 'iar-enabled' : 'enabled')
}

async function verifyIsolation() {
  assert.equal(await count().innerText(), '2')
  await assert.rejects(page.evaluate(([folder, path]) => window.chert.gitFile(folder, path),
    [folder, join(repo, 'unchanged.txt')]), /不在已启用/)
  const change = button('查看工作区变更差异 ' + relativeFile, panel())
  await change.click()
  const diff = page.getByRole('region', { name: '文件对比' })
  const right = diff.getByLabel('工作区版本', { exact: true })
  await right.getByText('modified', { exact: true }).waitFor()
  await right.press('Control+End')
  await page.keyboard.insertText('draft')
  await diff.getByText('draft', { exact: true }).waitFor()
  await button('停用父仓库').click()
  await button('使用此仓库', panel()).waitFor()
  await diff.waitFor({ state: 'hidden' })
  await page.getByLabel('代码编辑区', { exact: true }).getByText('draft').waitFor()
  assert.equal(await readFile(join(repo, relativeFile), 'utf8'), 'modified\n')
  assert.equal(await branch().count(), 0)
  assert.equal(await count().count(), 0)
  await page.keyboard.press('Control+s')
  await page.locator('.tab-current .dirty').waitFor({ state: 'detached' })
  assert.match(await readFile(join(repo, relativeFile), 'utf8'), /draft/)
  await button('使用此仓库', panel()).click()
  await button('暂存 ' + relativeFile, panel()).click()
  await button('取消暂存 ' + relativeFile, panel()).waitFor()
  assert.equal(git(repo, 'diff', '--cached', '--name-only'), relativeFile)
  await button('取消暂存 ' + relativeFile, panel()).click()
  await change.waitFor()
  await change.click()
  await diff.waitFor()
  await switchProject(other)
  await repository().getByText('independent').waitFor()
  await branch().getByText('other').waitFor()
  assert.equal(await count().innerText(), '1')
  assert.equal(await diff.count(), 0)
  assert.equal(await change.count(), 0)
  await switchProject(folder)
  await change.waitFor()
  await app.close()
  await launch()
  await panel().waitFor()
  assert.equal(await button('源代码管理').getAttribute('aria-pressed'), 'true')
  await button('查看工作区变更差异 ' + relativeFile, panel()).waitFor()
  const closer = join(repo, 'sample')
  git(closer, 'init', '-q', '-b', 'closer')
  await assert.rejects(page.evaluate(folder => window.chert.git(folder, 'stageAll'), folder), /尚未启用/)
  await button('刷新 Git 状态').click()
  await panel().locator('.git-parent-offer').getByText(/sample$/).waitFor()
  assert.equal(await count().count(), 0)
  assert.equal(git(closer, 'diff', '--cached', '--name-only'), '')
  await button('工程文件树').click()
  await panel().waitFor({ state: 'hidden' })
  await app.close()
  await launch()
  await button('使用整个仓库').click()
  await branch().getByText('closer').waitFor()
  await openPanel()
  await repository().getByText('sample', { exact: true }).waitFor()
  const plain = join(fixture, 'plain')
  await mkdir(plain)
  await switchProject(plain)
  await panel().getByText('当前工程不在 Git 仓库内。').waitFor()
  assert.equal(await count().count(), 0)
  assert.equal(await branch().count(), 0)
  assert.equal(await repository().count(), 0)
  console.log('父仓库拒绝、启用、工程外编辑、停用保留草稿、暂存、切换工程、重启记忆、仓库变更保护通过')
}

try {
  await mkdir(screenshots, { recursive: true })
  if (!actual) await createFixture()
  await verifyActivation()
  if (!actual) await verifyIsolation()
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(0, 700), errors)
    await shot('failure')
  }
  throw error
} finally {
  if (app) await app.close()
  await rm(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 160 })
}
