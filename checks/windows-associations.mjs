import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import { quietRelease, releaseEnvironment } from './windows-release.mjs'

const application = await realpath(process.argv[2])
const root = dirname(application)
const report = resolve('artifacts/r143/mountain')
await mkdir(report, { recursive: true })
const command = '"' + application + '" -- "%1"'
const script = String.raw`
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
$user = [Microsoft.Win32.Registry]::CurrentUser
$key = $user.OpenSubKey('Software\RegisteredApplications').GetValue('Chert')
if ($key -ne 'Software\Chert\Capabilities') {throw 'Missing app'}
$types = $user.OpenSubKey("$key\FileAssociations")
$classes = $user.OpenSubKey('Software\Classes')
$rows = foreach ($extension in $types.GetValueNames()) {
  $id = $types.GetValue($extension)
  $verbs = $classes.OpenSubKey("$extension\OpenWithProgids")
  [pscustomobject]@{
    extension=$extension; id=$id; openWith=($verbs.GetValueNames() -contains $id)
    icon=$classes.OpenSubKey("$id\DefaultIcon").GetValue('')
    command=$classes.OpenSubKey("$id\shell\open\command").GetValue('')
  }
}
$rows | ConvertTo-Json -Compress
`
const types = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
  { windowsHide: true, encoding: 'utf8' }))
const installed = new Map()
const icons = new Map()
for (const { extension, id, openWith, icon, command: actual } of types) {
  assert.equal(id, 'Chert' + extension)
  assert.ok(openWith, id)
  assert.equal(actual, command)
  const [, path] = /^"(.+\.ico)",0$/.exec(icon) ?? []
  assert.equal(dirname(path), join(root, 'resources/file-icons'))
  installed.set(extension, path)
  if (icons.has(path)) continue
  const bytes = await readFile(path)
  assert.equal(bytes.readUInt32LE(0), 65536)
  const sizes = []
  for (let index = 0; index < bytes.readUInt16LE(4); ++index) {
    const position = 6 + 16 * index
    const size = bytes[position] || 256
    sizes.push(size)
    const start = bytes.readUInt32LE(position + 12)
    const length = bytes.readUInt32LE(position + 8)
    assert.ok(start + length <= bytes.length)
    assert.equal(bytes.readUInt32BE(start + 16), size)
    assert.equal(bytes.readUInt32BE(start + 20), size)
  }
  assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256])
  icons.set(path, bytes)
}
assert.notEqual(installed.get('.c'), installed.get('.h'))
for (const suffix of ['.c', '.h', '.cpp', '.rs', '.py', '.vue', '.json', '.arxml', '.ewp', '.eww',
  '.md', '.csv', '.tsv', '.png', '.svg', '.pdf', '.hex', '.bin', '.s19']) assert.ok(installed.has(suffix), suffix)
for (const suffix of ['.exe', '.dll', '.zip', '.sqlite']) assert.ok(!installed.has(suffix))
console.log(types.length, 'OpenWithProgids, commands, capabilities and', icons.size, 'multi-size icons verified')

const directory = await realpath(await mkdtemp(join(tmpdir(), 'chert-open-')))
let instance
try {
  const env = await releaseEnvironment(directory)
  const samples = [
    ['.c', 'int channel_count = 3;', 'channel_count'],
    ['.h', '#define CHERT_COUNT 3', 'CHERT_COUNT'],
    ['.py', 'sample_count = 3', 'sample_count'],
    ['.arxml', '<AUTOSAR></AUTOSAR>', 'AUTOSAR'],
    ['.csv', 'channel,sample\nCHERT_A,42\n', '表格预览'],
    ['.png', await readFile('public/chert-window.png'), '图片预览'],
    ['.s19', 'S0030000FC\r\nS10812340102030405A2\r\nS5030001FB\r\nS9030000FC\r\n', '固件预览'],
    ['.pdf', null, 'PDF 预览'],
  ]
  for (const [extension, data, expected] of samples) {
    assert.ok(installed.has(extension))
    const file = join(directory, '样例 文件' + extension)
    if (data !== null) await writeFile(file, data)
    instance = await _electron.launch({
      executablePath: application, cwd: directory, env,
      args: ['--user-data-dir=' + join(directory, 'profile' + extension), '--', file],
    })
    await quietRelease(instance)
    const page = await instance.firstWindow()
    page.setDefaultTimeout(20000)
    if (expected.endsWith('预览')) {
      const view = page.getByRole('region', { name: expected, exact: true })
      await view.waitFor()
      if (extension === '.csv') await view.getByText('CHERT_A').first().waitFor()
      if (extension === '.s19') await view.getByText('校验通过').first().waitFor()
      if (extension === '.png') await view.getByRole('img', { name: basename(file) }).waitFor()
      if (extension === '.pdf') await view.locator('.pdf-paper[aria-busy="false"] canvas').first().waitFor()
    } else {
      const editor = page.getByLabel('代码编辑区', { exact: true })
      await editor.waitFor()
      assert.ok((await editor.innerText()).includes(expected))
    }
    if (extension === '.c') {
      const pdf = await instance.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.printToPDF({})).toString('base64'))
      await writeFile(join(directory, '样例 文件.pdf'), Buffer.from(pdf, 'base64'))
    }
    console.log(extension, expected, 'OK')
    await instance.close()
    instance = undefined
  }
} catch (error) {
  const page = instance?.windows()[0]
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(-650))
    await page.screenshot({ path: join(report, 'association-error.png') })
  }
  throw error
} finally {
  if (instance) await instance.close()
  assert.equal(dirname(directory), await realpath(tmpdir()))
  assert.ok(basename(directory).startsWith('chert-open-'))
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
}
