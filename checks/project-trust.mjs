import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import executablePath from 'electron'
import { _electron as electron } from 'playwright-core'

const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'chert-trust-')))
const profile = join(sandbox, 'profile')
const record = join(profile, 'project-trust.json')
const folder = join(sandbox, '测试工程', 'SignalLab')
const second = join(sandbox, 'other', 'SignalLab')
const source = join(folder, 'main.c')
const text = 'int sample = 42;\nint main(void) { return sample; }\n'
const output = resolve('artifacts/r14/trust')
const errors = []
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app
const prompt = page => page.locator('dialog.trust-dialog[open]')
const badge = page => page.locator('footer .restricted-mode')
const editor = page => page.getByLabel('代码编辑区', { exact: true })
const button = (page, name) => page.getByRole('button', { name, exact: true })

async function launch(...paths) {
  app = await electron.launch({ executablePath, env, args: [resolve('.'), '--user-data-dir=' + profile, ...paths] })
  app.on('window', observe)
  const page = await app.firstWindow()
  observe(page)
  return page
}
const pages = new Set()
function observe(page) {
  if (pages.has(page)) return
  pages.add(page)
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
}
async function close() {
  await app.close()
  app = undefined
  pages.clear()
}
async function checkDenied(page, root, file) {
  const failures = await page.evaluate(async ({root,file}) => {
    const api = window.chert
    const attempts = {
      git: () => api.git(root, 'status'),
      terminal: () => api.openTerminal(901, root, 80, 24),
      assistant: () => api.assistant({root, action:'preferences', agent:'codex'}),
      build: () => api.assistant({root, action:'iarBuildOptions'}),
      iar: () => api.iarTargets(root),
      generate: () => api.generateIarDatabase(root, 'Debug'),
      index: () => api.indexCompilation(root, file),
      format: () => api.formatDocument(file, 'int test;', {}),
      symbols: () => api.workspaceSymbols(root, 'sample'),
      diagnostics: () => api.semanticTokens(file, {}, []),
      navigation: () => api.definition(file, 0, 5, {}, []),
      css: () => api.tailwindCompletion(file, ''),
    }
    const result = []
    for (const [name,run] of Object.entries(attempts)) {
      try { await run(); result.push(name) }
      catch (error) { if (!String(error).includes('受限模式')) result.push(name + ' ' + String(error)) }
    }
    return result
  }, {root,file})
  assert.deepEqual(failures, [])
}
async function choice(page, label) {
  await button(prompt(page), label).click()
  await prompt(page).waitFor({state:'hidden'})
}
async function manage(page, label) {
  await button(page,'管理工程').click()
  await button(page, label + ' SignalLab').first().click()
  await prompt(page).waitFor()
}
async function snapshot(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => true))
  await page.screenshot({path:join(output, name + '.png')})
}
async function menu(page, name) {
  await button(page.locator('nav.menus'), '文件').click()
  await page.getByRole('menuitem', {name, exact:true}).click()
}
try {
  await mkdir(output, {recursive:true})
  for (const root of [folder,second]) {
    await mkdir(root, {recursive:true})
    await writeFile(join(root, 'main.c'), text)
  }
  execFileSync('git', ['-C', folder, 'init', '-q', '--template=', '-b', 'main'], {windowsHide:true})
  let page = await launch(folder,source)
  await prompt(page).waitFor()
  await editor(page).waitFor()
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), '受限打开')
  await checkDenied(page,folder,source)
  await choice(page,'受限打开')
  await badge(page).waitFor()
  const results = await page.evaluate(() => window.chert.findFile('main.c'))
  assert.ok(JSON.stringify(results).includes('main.c'))
  assert.ok((await editor(page).innerText()).includes('sample'))
  await button(page,'源代码管理').click()
  await page.locator('.restricted-git').waitFor()
  await button(page,'工程文件树').click()
  await button(page,'Chert Agent').click()
  await choice(page,'保持受限')
  assert.equal(await page.locator('#assistant-panel').count(),0)
  await close()

  page = await launch(folder,source)
  await editor(page).waitFor()
  await badge(page).waitFor()
  assert.equal(await prompt(page).count(),0)
  await button(page,'集成终端').click()
  await choice(page,'保持受限')
  assert.equal(await page.locator('[data-terminal-tab]').count(),0)
  await badge(page).click()
  await choice(page,'信任工程')
  await badge(page).waitFor({state:'detached'})
  await page.locator('[data-testid="git-change-count"]').waitFor()
  await close()
  page = await launch(folder,source)
  await page.locator('[data-testid="git-change-count"]').waitFor()
  assert.equal(await prompt(page).count(),0)
  assert.equal(await badge(page).count(),0)
  await manage(page, '撤销信任')
  await snapshot(page, 'revoke')
  await choice(page, '取消')
  assert.equal(await badge(page).count(),0)
  console.log('PASS 首次询问、受限浏览与搜索、12 个执行入口、按目录记住两种选择、取消撤销')

  const nextWindow = app.waitForEvent('window')
  await page.evaluate(() => window.chert.newWindow())
  const other = await nextWindow
  await other.getByRole('heading', { name: '欢迎使用 Chert' }).waitFor()
  await app.evaluate(({dialog}, path) => {
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[path]})
  }, folder)
  await other.keyboard.press('Control+Shift+o')
  await other.locator('[data-testid="git-change-count"]').waitFor()
  await other.getByTitle(source, { exact:true }).and(other.locator('.tree-row')).click()
  await editor(other).waitFor()
  for (const window of [other,page]) {
    await button(window,'集成终端').click()
    await window.locator('[data-terminal-tab]:not([aria-description])').waitFor()
  }
  await editor(page).click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText('// unsaved\n')
  await page.waitForFunction(() => document.querySelector('.cm-content')?.innerText.includes('unsaved'))
  await menu(page,'工程信任…')
  await choice(page, '撤销信任')
  await badge(page).waitFor()
  await badge(other).waitFor()
  for (const window of [other,page]) {
    await window.locator('[data-terminal-tab]').waitFor({state:'detached'})
    await checkDenied(window,folder,source)
  }
  assert.ok((await editor(page).innerText()).includes('unsaved'))
  assert.equal(await readFile(source,'utf8'),text)
  assert.equal(await page.locator('[data-testid="git-change-count"]').count(),0)
  await editor(page).click()
  await page.keyboard.press('Control+z')
  await page.waitForFunction(() => !document.querySelector('.cm-content')?.innerText.includes('unsaved'))
  await editor(page).click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.insertText('// restricted save\n')
  await page.keyboard.press('Control+s')
  const limit = Date.now() + 5000
  while (!(await readFile(source,'utf8')).includes('restricted save') && Date.now() < limit) await wait(50)
  assert.match(await readFile(source,'utf8'), /^\/\/ restricted save/)
  console.log('PASS 跨窗口撤销、两个运行中终端关闭、接口拒绝、未保存文本与撤销栈保留、受限编辑保存')

  await app.evaluate(({dialog}, path) => {
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[path]})
  },second)
  await menu(page,'将文件夹添加到工作区…')
  await prompt(page).waitFor()
  assert.ok((await prompt(page).innerText()).includes(second))
  await choice(page, '信任工程')
  assert.deepEqual((await page.evaluate(() => window.chert.initial())).trust, {[folder]: false,[second]: true})
  await checkDenied(page,folder,source)
  assert.deepEqual(await page.evaluate(root => window.chert.iarTargets(root),second),[])
  await close()
  const nested = join(second,'嵌套工程' + 'LongPath'.repeat(12))
  await mkdir(nested)
  page = await launch(nested)
  await prompt(page).waitFor()
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setMinimumSize(320,320)
    win.setContentSize(440,530)
  })
  await page.waitForFunction(() => innerWidth <= 440)
  const longPath = await prompt(page).locator('.trust-folder').evaluate(node => ({
    path: node.querySelector('bdi').innerText, overflow: node.scrollWidth > node.clientWidth,
  }))
  assert.deepEqual(longPath,{path:nested,overflow:false})
  await snapshot(page,'long-path')
  await page.keyboard.press('Escape')
  await badge(page).waitFor()
  await close()
  await writeFile(record,'not json')
  page = await launch(folder, source)
  await prompt(page).waitFor()
  await choice(page, '受限打开')
  await checkDenied(page,folder,source)
  assert.deepEqual(errors,[])
  console.log('PASS 同名工程隔离、多根独立授权、子目录不继承、损坏配置保持受限')
} catch (error) {
  if (app) {
    const page = app.windows()[0]
    if (page) {
      console.error((await page.locator('body').innerText()).slice(0,680),errors)
      await snapshot(page,'trust-failure')
    }
  }
  throw error
} finally {
  if (app) await close()
  await rm(sandbox,{recursive:true,force:true,maxRetries:6})
}
