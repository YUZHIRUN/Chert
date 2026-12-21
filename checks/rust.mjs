import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'

const sources = resolve('artifacts/r125a/sources')
const shots = resolve('artifacts/r125a/screens')
const online = process.argv.includes('--online')
const work = await mkdtemp(join(tmpdir(), 'chert-r125a-'))
const profile = join(work, 'profile')
const env = { ...process.env, RUSTUP_AUTO_INSTALL: '0' }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, mainPid, page, editor, currentSource
const shot = async name => page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
const panel = () => page.locator('#prefs-languages')
const tool = name => panel().locator('.support-box').filter({ has: page.getByRole('heading', { name, exact: true }) })
async function settings() {
  await page.keyboard.press('Control+,')
  await page.locator('#tab-languages').click()
  await panel().waitFor()
}
async function done() {
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await panel().waitFor({ state: 'hidden' })
}
async function install(name, files, fail = false) {
  const box = tool(name)
  if (online && !fail && files[0] === original) await box.getByRole('button', { name: /安装并启用|使用本机版本/ }).click()
  else {
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
    }, files.map(file => resolve(sources, file)))
    await box.getByRole('button', { name: /离线安装/ }).click()
  }
  await box.locator('[role="status"]').waitFor({ state: 'hidden', timeout: 110000 })
  if (fail) {
    await box.getByRole('alert').waitFor()
    return
  }
  assert.equal(await box.getByRole('alert').count(), 0, await box.innerText())
  await box.getByRole('switch', { name: name + ' 服务', exact: true }).waitFor()
  console.log(name, '已启用')
}
async function position(line, column) {
  await editor.focus()
  await page.keyboard.press('Control+g')
  const input = page.getByLabel('跳转到行', { exact: true })
  await input.fill(line + ':' + column)
  await input.press('Enter')
  await input.waitFor({ state: 'hidden' })
}
async function replace(text) {
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
}
async function toggle(name) {
  const box = tool(name)
  const control = box.getByRole('switch', { name: name + ' 服务', exact: true })
  const enabled = await control.getAttribute('aria-checked')
  await control.click()
  await control.and(box.locator('[aria-checked="' + (enabled !== 'true') + '"]')).waitFor()
}
const levelRow = key => panel().locator('[data-rule="' + key + '"]')
const levelOption = (key, value) => levelRow(key).locator('[data-level="' + value + '"]')
const root = join(work, '仪表 Rust')
const main = join(root, 'display/src/main.rs')
const source = join(root, 'sensor/src/lib.rs')
const manifest = join(root, 'Cargo.toml')
const dependency = `pub fn scale_sample(value: u32, gain: u32) -> u32 {
    value * gain
}

pub struct Reading {
    pub voltage: u32,
    pub channel: u8,
}
`
currentSource = `use sensor::{Reading, scale_sample};

fn main() {
    let result=scale_sample(4, 2);
    let probe = Reading { voltage: result, channel: 1 };
    let _scaled = scale_sample(probe.voltage, 3);
}
`
const service = 'rust-analyzer'
const original = 'rust-analyzer-x86_64-pc-windows-msvc.zip'
const status = () => page.getByRole('button', { name: '查看语言工具', exact: true })
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(description, check, timeout = 25000) {
  const end = Date.now() + timeout
  do {
    if (await check()) return
    await pause(250)
  } while (Date.now() < end)
  throw Error('超时：' + description)
}
async function launch(project, file) {
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, project, file] })
  app.process().stderr.on('data', bytes => {
    const text = bytes.toString().trim()
    if (text && !/DevTools|Autofill|Debugger ending/.test(text)) console.log(text.slice(0, 480))
  })
  mainPid = await app.evaluate(() => process.pid)
  page = await app.firstWindow()
  page.setDefaultTimeout(13000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', entry => { if (['warning', 'error'].includes(entry.type())) console.log(entry.text().slice(0, 300)) })
  editor = page.getByLabel('代码编辑区', { exact: true })
  await editor.waitFor()
  await page.evaluate(() => {
    window.packets = []
    window.chert.onDiagnostics(({ provider, items }) => {
      if (provider === 'rust-analyzer') window.packets.push(items)
    })
  })
}
function processes() {
  const command = `$ErrorActionPreference = 'Stop'
    $rows = Get-CimInstance Win32_Process -Filter "Name='chert-core.exe' OR Name='rust-analyzer.exe'" -Property Name,ProcessId,ParentProcessId,WorkingSetSize
    $cores = @($rows | Where-Object { $_.Name -eq 'chert-core.exe' -and $_.ParentProcessId -eq ${mainPid} })
    $analyzers = @($rows | Where-Object { $_.Name -eq 'rust-analyzer.exe' })
    foreach ($item in $analyzers) {
      if ($item.ProcessId -in $analyzers.ParentProcessId) { continue }
      $parent = $item.ParentProcessId
      while ($parent -in $analyzers.ProcessId) {
        $parent = ($analyzers | Where-Object ProcessId -eq $parent).ParentProcessId
      }
      if ($parent -in $cores.ProcessId) { "$($item.ProcessId) $($item.WorkingSetSize)" }
    }
    exit 0`
  const rows = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', windowsHide: true }).trim()
  return rows ? rows.split(/\r?\n/).map(row => row.split(' ').map(Number)) : []
}
const check = (method, line, at, option) => page.evaluate(({ file, line, at, method, option }) =>
  window.chert[method](file, line, at, {}, [file], {}, option), { file: main, line, at, method, option })

async function setup() {
  await mkdir(shots, { recursive: true })
  for (const member of ['display', 'sensor']) {
    await mkdir(join(root, member, 'src'), { recursive: true })
    await writeFile(join(root, member, 'Cargo.toml'), '[package]\nname = "' + member + '"\nversion = "0.1.0"\nedition.workspace = true\n' +
      (member === 'display' ? '[dependencies]\nsensor = { path = "../sensor" }\n' : ''))
  }
  await writeFile(manifest, '[workspace]\nmembers = ["display", "sensor"]\nresolver = "3"\n[workspace.package]\nedition = "2024"\n')
  await writeFile(source, dependency)
  await writeFile(main, currentSource)
  await writeFile(join(root, 'notes.txt'), 'Chert Rust')
  await launch(root, join(root, 'notes.txt'))
  await settings()
  await panel().getByRole('button', { name: 'Rust', exact: true }).click()
  if (process.argv.includes('--packages')) {
    await install(service, ['previous.zip'])
    await tool(service).getByText('v0.3.3146-standalone').waitFor()
    const damaged = join(work, 'damaged.zip')
    await writeFile(damaged, 'invalid archive')
    await install(service, [damaged], true)
    await tool(service).getByText('v0.3.3146-standalone').waitFor()
    if (online) {
      await tool(service).getByRole('button', { name: /^更新至/ }).click()
      await tool(service).getByText('v0.3.3154-standalone').waitFor({ timeout: 110000 })
    } else await install(service, [original])
    console.log('原包校验失败保留旧版本、升级通过')
  } else await install(service, [original])
  await panel().locator('.language-detail').evaluate(pane => { pane.scrollTop = 0 })
  await shot('rust-settings')
  await done()
  assert.equal(processes().length, 0)
  console.log('启用后仅打开文本，语言服务未启动')
  await app.close()
  await launch(root, main)
  await status().filter({ hasText: '已连接' }).waitFor()
  await waitFor('Cargo workspace', async () => {
    const target = await check('definition', 3, 18)
    return target?.path.toLowerCase() === source.toLowerCase()
  })
  console.log('跨包定义已定位', processes())
}

async function navigation() {
  const sample = editor.locator('.cm-line').filter({ hasText: 'let result=' })
  await sample.locator('[data-clangd-kind="function"]').waitFor()
  await editor.locator('.cm-cpp-hint[data-kind=type]').first().waitFor()
  await editor.locator('.cm-cpp-hint[data-kind=parameter]').first().waitFor()
  await shot('rust-hints')
  const tabCount = processes()
  assert.equal(tabCount.length, 1)
  const symbols = await page.evaluate(root => window.chert.workspaceSymbols(root, 'scale_sample', {}, 'rust'), root)
  assert.ok(symbols.rows.some(row => row.name === 'scale_sample'))
  await editor.focus()
  await page.keyboard.press('Control+t')
  const picker = page.getByRole('dialog', { name: '工程符号搜索' })
  const query = picker.getByRole('combobox', { name: '搜索工程符号' })
  await picker.getByText('Rust', { exact: true }).waitFor()
  assert.equal(await picker.getByRole('status').count(), 0)
  await query.fill('chert_missing_symbol_for_test')
  await picker.getByText('没有匹配的工程符号', { exact: true }).waitFor()
  await query.fill('scale_sample')
  await picker.getByRole('option').filter({ hasText: 'scale_sample' }).first().waitFor()
  await shot('rust-symbols')
  await query.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  assert.match(JSON.stringify(await check('hover', 3, 18)), /scale_sample/)
  assert.match(JSON.stringify(await check('signatureHelp', 3, 28)), /value/)
  const module = 'lib.rs'
  const extension = 'rs'
  const column = 19
  await position(4, column)
  await page.keyboard.press('F12')
  await page.locator('.tab-current').filter({ hasText: module }).waitFor()
  await page.keyboard.press('Alt+ArrowLeft')
  await page.locator('.tab-current').filter({ hasText: 'main.' + extension }).waitFor()
  await position(4, column)
  await page.keyboard.press('Shift+F12')
  const references = page.getByRole('dialog', { name: '查找引用', exact: true })
  await references.getByRole('option', { name: new RegExp(module) }).first().waitFor()
  await references.getByRole('option', { name: new RegExp('main.' + extension) }).first().waitFor()
  await shot('rust-references')
  await page.keyboard.press('Escape')
  await references.waitFor({ state: 'hidden' })
  await position(4, column)
  await page.keyboard.press('F12')
  await page.locator('.tab-current').filter({ hasText: module }).waitFor()
  await position(1, dependency.indexOf('scale_sample') + 3)
  await page.keyboard.press('F2')
  const rename = page.getByRole('dialog', { name: '重命名符号', exact: true })
  const field = rename.getByRole('textbox', { name: '新名称' })
  await field.waitFor()
  assert.equal(await field.inputValue(), 'scale_sample')
  await field.fill('read_voltage')
  await rename.getByRole('button', { name: '预览修改' }).click()
  await rename.getByText(/sensor.*lib\.rs$/).waitFor()
  await rename.getByText(/display.*main\.rs$/).waitFor()
  await shot('rust-rename')
  await rename.getByRole('button', { name: '应用重命名' }).click()
  await rename.waitFor({ state: 'hidden' })
  await editor.locator('.cm-line').filter({ hasText: 'read_voltage(' }).waitFor()
  assert.equal(await page.locator('.tab-dirty').count(), 2)
  await editor.focus()
  await page.keyboard.press('Control+z')
  await editor.locator('.cm-line').filter({ hasText: 'scale_sample(' }).waitFor()
  await page.locator('.tab').filter({ hasText: 'main.' + extension }).locator('button').first().click()
  await editor.locator('.cm-line').filter({ hasText: 'read_voltage(4, 2)' }).waitFor()
  await editor.focus()
  await page.keyboard.press('Control+z')
  await page.locator('.tab-dirty').first().waitFor({ state: 'hidden' })
  await page.locator('.tab-current').filter({ hasText: 'main.' + extension }).waitFor()
  console.log(extension, 'F12、返回、引用、跨文件重命名预览、应用与撤销通过')
  assert.deepEqual(processes().map(item => item[0]), tabCount.map(item => item[0]))
  console.log('同一工作区跨包复用服务，PID、抽样工作集（字节）', processes())
  await editor.focus()
  await page.keyboard.press('Control+Alt+l')
  await editor.locator('.cm-line').filter({ hasText: 'result = scale_sample(4, 2)' }).waitFor()
  await page.keyboard.press('Control+z')
  await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
  await replace(currentSource.replace('    let _scaled = scale_sample(probe.voltage, 3);\n}\n', '    probe'))
  await page.keyboard.type('.')
  const item = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'voltage' }).first()
  await item.waitFor()
  await shot('rust-completion')
  await item.click()
  await editor.locator('.cm-line').filter({ hasText: 'probe.voltage' }).waitFor()
  await replace(currentSource)
  console.log('语义标记、行内提示、符号、rustfmt、成员补全通过')
}

async function conditionalCompilation() {
  const cfg = condition => currentSource + '\n#[cfg(' + condition + ')]\npub fn alternative() -> u32 {\n    123\n}\n'
  await replace(cfg('any()'))
  const disabled = editor.locator('.cm-line').filter({ hasText: 'alternative' })
  await disabled.locator('.cm-inactive-code').first().waitFor()
  await editor.locator('.cm-line').filter({ hasText: '123' }).locator('.cm-inactive-code').first().waitFor()
  assert.equal(await disabled.locator('.cm-chert-diagnostic').count(), 0)
  assert.equal(await editor.locator('.cm-line').filter({ hasText: 'fn main' }).locator('.cm-inactive-code').count(), 0)
  await replace(cfg('all()'))
  await disabled.locator('[data-clangd-kind="function"]').first().waitFor()
  await editor.locator('.cm-inactive-code').first().waitFor({ state: 'detached' })
  await replace(currentSource)
  console.log('Rust 条件编译范围、切换及恢复通过')
}

async function diagnostics() {
  const mismatched = currentSource.replace('let result=', 'let result: bool = ').replace('voltage: result','voltage: 24')
  await replace(mismatched.trimEnd())
  const problems = page.locator('.problem-item')
  const error = problems.filter({ hasText: /expected.*bool/i })
  await editor.locator('.cm-chert-diagnostic[data-severity=error]').first().waitFor()
  await editor.locator('.cm-cpp-hint[data-kind=type]').first().waitFor()
  await page.getByRole('button', { name: '问题', exact: true }).click()
  await error.first().waitFor()
  await shot('rust-errors')
  await replace(currentSource)
  await problems.first().waitFor({ state: 'hidden' })
  await settings()
  const checkOnSave = tool(service).getByRole('switch', { name: /cargo check/ })
  assert.equal(await checkOnSave.getAttribute('aria-checked'), 'false')
  await checkOnSave.click()
  await done()
  await status().filter({ hasText: '已连接' }).waitFor()
  await editor.locator('.cm-cpp-hint[data-label*="Reading"]').first().waitFor()
  const save = async text => {
    await replace(text)
    await page.keyboard.press('Control+s')
    await page.locator('.tab-current .tab-dirty').waitFor({ state: 'hidden' })
  }
  await save(mismatched)
  await waitFor('Cargo 类型错误', () => page.evaluate(() =>
    window.packets.some(items => items.some(item => item.code === 'E0308' && item.message.includes('mismatched types')))))
  await error.first().waitFor()
  assert.equal(await problems.and(page.locator('[data-severity=error]')).count(), 1)
  const unused = currentSource.replace('    let _scaled', '    let mut unused = 42;\n    let _scaled')
  await save(unused)
  const mutable = problems.filter({ hasText: /does not need to be mutable/ }).first()
  await mutable.waitFor()
  assert.ok(await page.evaluate(() => window.packets.some(items => items.some(item => item.code === 'unused_mut' && item.severity === 2))))
  await problems.filter({ hasText: /unused variable/ }).first().waitFor()
  assert.equal(await problems.count(), 2)
  assert.equal(await mutable.getAttribute('data-severity'), 'hint')
  await settings()
  const levels = panel().getByRole('button', { name: '诊断级别', exact: true })
  await levels.click()
  await levelOption('code:unused_mut', 'warning').click()
  await done()
  await problems.and(page.locator('[data-severity=warning]')).first().waitFor()
  await settings()
  await levels.click()
  await panel().locator('.language-diagnostics .reset').click()
  await done()
  await problems.and(page.locator('[data-severity=warning]')).first().waitFor({ state: 'hidden' })
  const row = page.locator('.problem-row').filter({ hasText: /does not need to be mutable/ }).first()
  await row.getByRole('button', { name: '快速修复' }).click()
  const fix = row.locator('.diagnostic-fix-option').filter({ hasText: /remove this/ }).first()
  await fix.waitFor()
  await shot('rust-fixes')
  await fix.click()
  await editor.locator('.cm-line').filter({ hasText: 'let unused = 42;' }).waitFor()
  await save('#![deny(unused_variables)]\n' + unused.replace('mut unused', 'unused'))
  await problems.and(page.locator('[data-severity=error]')).filter({ hasText: 'unused variable' }).first().waitFor()
  await save(currentSource)
  await problems.first().waitFor({ state: 'hidden' })
  await settings()
  await checkOnSave.click()
  const formatter = tool(service).getByRole('switch', { name: /保存时格式化/ })
  await formatter.click()
  await done()
  await editor.locator('.cm-cpp-hint[data-label*="Reading"]').first().waitFor()
  await save(currentSource.replace('result=', 'result  ='))
  assert.match(await readFile(main, 'utf8'), /result = scale_sample/)
  await settings()
  await formatter.click()
  await done()
  await save(currentSource)
  console.log('原生诊断、Cargo 错误去重、未使用提示、级别调整、恢复默认、快速修复和 deny 通过')
}

async function realProject() {
  const root = resolve('.')
  const file = join(root, 'backend/definition.rs')
  const target = join(root, 'backend/lsp.rs')
  const text = await readFile(file, 'utf8')
  const lock = await readFile(join(root, 'Cargo.lock'), 'utf8')
  const lines = text.split('\n')
  const line = lines.findIndex(row => row.includes('crate::lsp::ranged_change('))
  assert.ok(line > 0)
  const column = lines[line].indexOf('ranged_change') + 3
  await app.close()
  await launch(root, file)
  await status().filter({ hasText: '已连接' }).waitFor()
  const start = Date.now()
  await waitFor('Chert backend → lsp.rs', async () => {
    const location = await page.evaluate(({ file, line, column }) =>
      window.chert.definition(file, line, column, {}, [file]), { file, line, column })
    return location?.path?.toLowerCase() === target.toLowerCase()
  }, 60000)
  console.log('Chert backend/definition.rs → lsp.rs', Date.now() - start, 'ms', processes())
  await position(line + 1, column + 1)
  await page.keyboard.press('F12')
  await page.locator('.tab-current').filter({ hasText: 'lsp.rs' }).waitFor()
  await editor.locator('.cm-activeLine').filter({ hasText: 'pub fn ranged_change' }).waitFor()
  await shot('rust-real')
  console.log('工程索引后 PID、工作集（字节）', processes())
  await page.keyboard.press('Control+w')
  await page.keyboard.press('Control+w')
  const closed = Date.now()
  await waitFor('空闲释放', () => processes().length === 0, 52000)
  console.log('关闭最后文件后自动释放', Date.now() - closed, 'ms')
  await app.close()
  await launch(join(work, '仪表 Rust'), main)
  await editor.locator('.cm-cpp-hint[data-label*="Reading"]').first().waitFor()
  assert.equal(await readFile(file, 'utf8'), text)
  assert.equal(await readFile(join(root, 'Cargo.lock'), 'utf8'), lock)
}

async function lifecycle() {
  await settings()
  await toggle(service)
  await done()
  await status().waitFor({ state: 'hidden' })
  assert.equal(processes().length, 0)
  await editor.locator('.cm-cpp-hint').first().waitFor({ state: 'hidden' })
  await settings()
  await toggle(service)
  await done()
  await editor.locator('.cm-cpp-hint[data-kind=type]').first().waitFor()
  assert.equal(processes().length, 1)
  await settings()
  const box = tool(service)
  await box.getByRole('button', { name: /^(卸载|解除关联)$/ }).click()
  await box.getByRole('button', { name: '确认卸载', exact: true }).click()
  await box.getByRole('button', { name: /安装并启用|使用本机版本/ }).waitFor()
  assert.equal(processes().length, 0)
  console.log('停用、重启、卸载通过')
  if (!process.argv.includes('--packages')) return
  const analyzer = join(sources, 'rust-analyzer.exe')
  const originalBytes = await readFile(analyzer)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, analyzer)
  await panel().locator('[data-tool="rust-analyzer"]').getByText('选择程序…').click()
  await box.getByRole('button', { name: '使用本机版本' }).click()
  await box.getByRole('button', { name: 'rust-analyzer 详情' }).click()
  await box.getByText('本机已有', { exact: true }).waitFor()
  await done()
  await editor.locator('.cm-cpp-hint[data-label*="Reading"]').first().waitFor()
  assert.equal(processes().length, 1)
  await settings()
  await box.getByRole('button', { name: '解除关联', exact: true }).click()
  await box.getByRole('button', { name: '确认卸载', exact: true }).click()
  await box.getByRole('button', { name: /安装并启用|使用本机版本/ }).waitFor()
  assert.equal(processes().length, 0)
  assert.deepEqual(await readFile(analyzer), originalBytes)
  console.log('使用手选程序、解除关联不删除本机版本通过')
}

try {
  await setup()
  await navigation()
  await conditionalCompilation()
  await diagnostics()
  if (process.argv.includes('--real')) await realProject()
  await lifecycle()
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    await shot('rust-failure')
    console.log((await page.locator('body').innerText()).slice(-800), errors)
  }
  throw error
} finally {
  if (app) await app.close()
  await rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
}
