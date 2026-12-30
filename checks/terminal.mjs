import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout } from 'node:timers/promises'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

if (process.platform !== 'win32') {
  console.log('终端实机检查当前在 Windows 运行，其他平台按 R14 验收。')
  process.exit(0)
}
const sandbox = await mkdtemp(join(tmpdir(), 'chert-r08-'))
const realProject = process.env.CHERT_R08_PROJECT
const screenshots = process.env.CHERT_R08_PREVIEW
const project = realProject ? resolve(realProject) : join(sandbox, '终端工程')
const source = realProject ? join(project, 'bsw', 'CanTp', 'src', 'CanTp.c') : join(project, 'main.c')
const compileOutput = join(sandbox, 'cantp-host')
const gitFixture = join(sandbox, 'git')
const errors = []
let app, page

function textFromRows(expected) {
  const text = [...document.querySelectorAll('.terminal-surface:not([style*="display: none"]) .xterm-rows > div')]
    .map((row) => row.textContent.replaceAll('\u00a0', ' '))
    .join('\n')
  return typeof expected === 'string' ? text.includes(expected) : text
}
async function expectOutput(text, timeout = 12000) {
  await page.waitForFunction(textFromRows, text, { timeout })
}
async function command(text) {
  const input = page.getByRole('tabpanel', { name: /PowerShell/ }).locator('.xterm-helper-textarea')
  await input.focus()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
}
function panel() {
  return page.getByRole('region', { name: '集成终端' })
}
function tab(number) {
  return panel().getByRole('tab', { name: 'PowerShell ' + number, exact: true })
}
function tool(name) {
  return panel().getByRole('button', { name, exact: true })
}
async function select(number) {
  await tab(number).click()
  assert.equal(await tab(number).getAttribute('aria-selected'), 'true')
}
async function closedProcess(pid) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') return
      throw error
    }
    await setTimeout(100)
  }
  assert.fail('进程关闭后仍存在：' + pid)
}

async function checkGitCompletion() {
  await command('Set-Location -LiteralPath $env:CHERT_R08_GIT_FIXTURE')
  await expectOutput('PS ' + gitFixture + '>')
  for (const [prefix, completed] of [
    ['git stat', 'git status'],
    ['git switch veri', 'git switch verify-tab'],
    ['git fetch ori', 'git fetch origin'],
    ['git commit --ame', 'git commit --amend'],
    ['Get-Chil', 'Get-ChildItem'],
  ]) {
    const input = page.locator('.terminal-host:visible .xterm-helper-textarea')
    await input.focus()
    await page.keyboard.insertText(prefix)
    await page.keyboard.press('Tab')
    await expectOutput('> ' + completed)
    await page.keyboard.press('Escape')
  }
  await command("Write-Output ('branch=' + (git branch --show-current))")
  await expectOutput('\nbranch=main')
  console.log('实际按 Tab 验证 Git 子命令、分支、远端、参数及 PowerShell 命令补全通过。')
}

async function exercise() {
  await page.keyboard.press('Control+Backquote')
  await tab(1).waitFor()
  await expectOutput('PS ')
  await command("Write-Output ('chert-cwd=' + (Get-Location).Path)")
  await expectOutput('chert-cwd=' + project)

  await command("Write-Output ('编译' + '终端中文测试')")
  await expectOutput('编译终端中文测试')
  await command('Write-Output (6 * 7)')
  await expectOutput('\n42')
  await app.evaluate(({ clipboard }) => {
    let text = "Write-Output ('粘贴' + '通过')"
    clipboard.readText = () => text
    clipboard.writeText = (value) => { text = value }
  })
  await tool('粘贴到终端').click()
  await page.locator('.terminal-host:visible .xterm-helper-textarea').focus()
  await page.keyboard.press('Enter')
  await expectOutput('粘贴通过')
  await command("Write-Output ('copy-' + 'probe')")
  await expectOutput('\ncopy-probe\nPS ')
  const copyRow = page.locator('.terminal-surface:visible .xterm-rows > div').filter({ hasText: /^copy-probe$/ })
  const row = await copyRow.boundingBox()
  await page.mouse.click(row.x + 12, row.y + row.height / 2, { clickCount: 3 })
  await tool('复制终端选区').click()
  assert.equal((await app.evaluate(({ clipboard }) => clipboard.readText())).trim(), 'copy-probe')

  const separator = panel().getByRole('separator', { name: '调整终端面板高度' })
  const measured = async () => Number(await separator.getAttribute('aria-valuenow'))
  const initial = await measured()
  const grip = await separator.boundingBox()
  const pointer = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }
  await page.mouse.move(pointer.x, pointer.y)
  await page.mouse.down()
  await page.mouse.move(pointer.x, pointer.y - 94, { steps: 10 })
  await page.mouse.up()
  assert.ok(await measured() >= initial + 85, '拖动后高度增加')
  await separator.focus()
  const changed = await measured()
  await page.keyboard.press('ArrowDown')
  assert.equal(await measured(), changed - 16)
  await command("Write-Output ('pty-columns=' + $Host.UI.RawUI.WindowSize.Width)")
  await expectOutput('\npty-columns=')
  assert.ok(Number((await page.evaluate(textFromRows)).match(/\npty-columns=(\d+)/)?.[1]) > 40)

  await tool('新建终端').click()
  await tab(2).waitFor()
  await expectOutput('PS ')
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await page.waitForFunction(mode => {
      if (document.documentElement.dataset.theme !== mode) return false
      const background = getComputedStyle(document.querySelector('.code-editor')).backgroundColor
      const surfaces = document.querySelectorAll('.terminal-surface .xterm-scrollable-element')
      return surfaces.length === 2 && [...surfaces].every(node => getComputedStyle(node).backgroundColor === background)
    }, colorScheme)
  }
  assert.equal(await panel().locator('.terminal-tab .offline').count(), 0)
  await command("Write-Output ('second=' + $PID)")
  await expectOutput('\nsecond=')
  const secondPid = Number((await page.evaluate(textFromRows)).match(/\nsecond=(\d+)/)?.[1])
  assert.ok(secondPid > 0)
  assert.equal((await page.evaluate(textFromRows)).includes('编译终端中文测试'), false)
  await select(1)
  await expectOutput('编译终端中文测试')
  await select(2)

  await command("Write-Output ('sleep=' + 'running'); Start-Sleep -Seconds 30")
  await expectOutput('\nsleep=running')
  await page.keyboard.press('Control+c')
  await expectOutput('\nsleep=running\nPS ')
  await command("Write-Output ('interrupt=' + (20 + 3))")
  await expectOutput('\ninterrupt=23', 6000)

  await tool('隐藏终端面板').click()
  await panel().waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '集成终端', exact: true }).click()
  await expectOutput('\nsecond=' + secondPid)
  await checkGitCompletion()
  await command("$probe = Start-Process powershell.exe -ArgumentList '-NoProfile -Command Start-Sleep -Seconds 60' -NoNewWindow -PassThru; Write-Output ('child=' + $probe.Id)")
  await expectOutput('\nchild=')
  const nestedPid = Number((await page.evaluate(textFromRows)).match(/\nchild=(\d+)/)?.[1])
  assert.ok(nestedPid > 0)
  process.kill(nestedPid, 0)
  await select(1)
  await tool('关闭 PowerShell 2').click()
  await tab(2).waitFor({ state: 'detached' })
  await Promise.all([closedProcess(secondPid), closedProcess(nestedPid)])
  assert.equal(await tab(1).getAttribute('aria-selected'), 'true')

  await tool('新建终端').click()
  await tab(3).waitFor()
  await expectOutput('PS ')
  await command('exit 3')
  await expectOutput('[已退出 · 3]')
  await tab(3).locator('.offline').waitFor()
  const compact = await panel().evaluate(dock => {
    const previous = dock.style.width
    dock.style.width = '290px'
    try {
      return [...dock.querySelectorAll('.session-label')].map(label => {
        const range = document.createRange()
        range.selectNodeContents(label.querySelector('.short-name'))
        const text = range.getBoundingClientRect()
        const space = label.getBoundingClientRect()
        return text.width > 0 && text.left >= space.left && text.right <= space.right
      })
    } finally {
      dock.style.width = previous
    }
  })
  assert.deepEqual(compact, [true, true], '窄栏会话编号应完整显示，退出标识不能覆盖名称')
  await tool('关闭当前终端').click()
  await tab(3).waitFor({ state: 'detached' })
  await expectOutput('编译终端中文测试')
  console.log('工程目录、中文、剪贴板复制与粘贴、拖动及键盘调高、会话切换、隐藏恢复、Ctrl+C、退出码和子进程清理通过。')
}

async function compile() {
  const theme = page.getByRole('button', { name: '切换主题', exact: true })
  const setTheme = async (name) => {
    await theme.click()
    await page.getByRole('menu', { name: '外观主题' }).getByText(name, { exact: true }).click()
  }
  await tool('新建终端').click()
  await tab(4).waitFor()
  await expectOutput('PS ')
  await select(1)
  await setTheme('浅色')
  await command('Clear-Host')
  await expectOutput('PS ')
  await command('& .\\scripts\\test-cantp-host.ps1 -OutputDirectory $env:CHERT_R08_BUILD_OUTPUT')
  await command("Write-Output ('CanTp host exit: ' + $LASTEXITCODE)")
  await expectOutput('\nCanTp host exit: 0', 90000)
  for (const name of ['cantp-host-zero.exe', 'cantp-host-full.exe'])
    assert.ok((await stat(join(compileOutput, name))).size > 0)
  console.log('MicaStudio CanTp 实际编译与运行成功，确认两个 Windows 主机测试程序均出现在输出目录。')
  console.log((await page.evaluate(textFromRows)).trim())
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    await page.screenshot({ path: join(screenshots, 'r08_cantp_light.png'), scale: 'css' })
    await setTheme('深色')
    await page.screenshot({ path: join(screenshots, 'r08_cantp_dark.png'), scale: 'css' })
  }
}

try {
  if (!realProject) {
    await mkdir(project)
    await writeFile(source, 'int main(void) { return 0; }\n')
  }
  await mkdir(gitFixture)
  const git = (...args) => execFileSync('git', ['-C', gitFixture, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=Chert Test', '-c', 'user.email=chert@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'Initialize completion fixture')
  git('branch', 'verify-tab')
  git('remote', 'add', 'origin', join(sandbox, 'remote.git'))
  const env = {
    ...process.env,
    CHERT_R08_BUILD_OUTPUT: compileOutput,
    CHERT_R08_GIT_FIXTURE: gitFixture,
  }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    executablePath,
    args: ['.', '--user-data-dir=' + join(sandbox, 'profile'), project, source],
    env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  if (screenshots) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1460, 900))
  }
  await page.locator('.tab-current').getByTitle(source, { exact: true }).waitFor()
  if (realProject) {
    await page.keyboard.press('Control+g')
    await page.getByLabel('跳转到行', { exact: true }).fill('329')
    await page.keyboard.press('Enter')
  }
  await exercise()
  if (realProject) await compile()
  else {
    await tool('关闭当前终端').click()
    await tool('启动终端').click()
    await tab(4).waitFor()
    await expectOutput('PS ')
  }
  await command("Write-Output ('window-pid=' + $PID)")
  await expectOutput('\nwindow-pid=')
  const remainingPid = Number((await page.evaluate(textFromRows)).match(/\nwindow-pid=(\d+)/)?.[1])
  assert.ok(remainingPid > 0)
  assert.deepEqual(errors, [])
  await Promise.all([
    page.waitForEvent('close'),
    page.getByRole('button', { name: '关闭窗口', exact: true }).click(),
  ])
  await closedProcess(remainingPid)
  console.log('关闭 Chert 窗口时，剩余终端进程已清理。')
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText().catch(String)).slice(-5000))
    console.error((await page.evaluate(textFromRows).catch(String)).slice(-5000))
  }
  throw error
} finally {
  try {
    if (app) await app.close()
  } finally {
    await rm(sandbox, { recursive: true, force: true, maxRetries: 4, retryDelay: 160 })
  }
}
