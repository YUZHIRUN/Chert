import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const sources = resolve(process.env.CHERT_LOCAL_PACKS ?? 'artifacts/r125d/offline')
const output = resolve('artifacts/r125d/screens')
const work = await mkdtemp(join(tmpdir(), 'chert-local-'))
const root = join(work, 'Motor')
const profile = join(work, 'profile')
const plain = join(root, 'notes.txt')
const names = {
  "java": "Motor.java",
  "csharp": "Motor.cs",
  "swift": "Motor.swift",
  "php": "motor.php",
  "powershell": "motor.ps1",
  "ruby": "motor.rb",
  "shell": "speed.sh",
  "sql": "query.sql",
  "make": "Makefile",
  "dockerfile": "Dockerfile"
}
const samples = {
  "java": "class Motor { int speed() { return 2; } int start() { return speed(); } }",
  "csharp": "class Motor { int Speed() { return 2; } int Start() { return Speed(); } }",
  "swift": "func speed() -> Int { return 2 }\nlet result = speed()\n",
  "php": "<?php function speed() { return 2; }\necho speed();",
  "powershell": "function Get-Speed { return 2 }\nGet-Speed\n",
  "ruby": "def speed\n  2\nend\nputs speed\n",
  "sql": "SELECT id, name FROM users WHERE id = 12;",
  "make": "all: build\n\t@echo done\nbuild:\n\tcc -o app app.c\n",
  "dockerfile": "FROM alpine:3.19\nRUN echo hello\nCMD [\"sh\"]\n",
  "shell": "speed() { echo 42; }\nspeed\n"
}
const invalid = {
  "java": "class Sensor { int level = ; }",
  "csharp": "class Motor { int value = ; }",
  "swift": "func read( {",
  "php": "<?php echo ;",
  "ruby": "def sample\n",
  "powershell": "function Read-Sensor {",
  "sql": "SELECT (id FROM users;",
  "make": "build:\n    cc -o app app.c\n",
  "dockerfile": "FROM\n",
  "shell": "if true; then\n"
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page, editor
const button = name => page.getByRole('button', { name, exact: true })
const press = key => page.keyboard.press(key)
const shot = name => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
const tree = name => page.getByRole('group', { name: '项目文件', exact: true }).getByRole('button', { name, exact: true })
const status = label => page.locator('.compilation-status').filter({ hasText: label }).first().waitFor()
const finding = severity => page.locator('.cm-chert-diagnostic[data-severity="' + severity + '"]').first()
const waitText = text => page.waitForFunction(text => Array.from(document.querySelectorAll('.code-host .cm-content .cm-line'))
  .map(line => line.textContent).join('\n').includes(text), text)
const choice = label => page.getByRole('option', { name: label, exact: true })
async function launch(project, path, expected) {
  app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, project, path] })
  await app.evaluate(() => {
    const threads = process.getBuiltinModule('node:worker_threads')
    globalThis.localThreads = { created: 0, running: 0 }
    threads.Worker = class extends threads.Worker {
      constructor(file, options) {
        super(file, options)
        if (String(file).endsWith('localWorker.cjs')) {
          globalThis.localThreads.created++
          globalThis.localThreads.running++
          this.once('exit', () => globalThis.localThreads.running--)
        }
      }
    }
  })
  page = await app.firstWindow()
  page.on('pageerror', reason => { errors.push(reason.stack); console.log(reason.stack) })
  page.setDefaultTimeout(13000)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setBounds({ width: 1460, height: 900, x: -3500, y: 50 })
  })
  editor = page.locator('.code-host .cm-content').first()
  await waitText(expected)
}
const workers = () => app.evaluate(() => globalThis.localThreads)
const change = (language, action) => page.evaluate(([id, action]) => window.chert.changeLanguage(id, action), [language, action])
const choose = (source) => app.evaluate(({ dialog }, source) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
}, source)
async function request(language, method, text = samples[language], line = 0, column = 0) {
  return page.evaluate(({ path, method, text, line, column }) => {
    const docs = { [path]: text }
    if (method === 'syncDocument') return window.chert.syncDocument(path, docs, [path], {}, {})
    return window.chert[method](path, line, column, docs, [path], {}, method === 'formatLanguageDocument' ? { insertSpaces: true, tabSize: 4 } : undefined)
  }, { path: join(root, names[language]), method, text, line, column })
}

try {
  await mkdir(output, { recursive: true })
  await mkdir(root)
  await writeFile(plain, 'Motor notes')
  await writeFile(join(root, 'Motor.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />')
  await writeFile(join(root, 'pom.xml'), '<project/>')
  await writeFile(join(root, 'Package.swift'), '// swift-tools-version: 5.7')
  for (const [id, name] of Object.entries(names)) await writeFile(join(root, name), samples[id])
  const real = [{id: 'powershell', path: 'public/terminal/posh-git/GitUtils.ps1'}]
  const studio = process.argv.find(value => value.startsWith('--studio='))?.slice('--studio='.length)
  if (studio) real.push({ id: 'csharp', path: join(studio, 'bridge/MicaStudio.Bridge/BridgeServer.CodeGeneration.cs') })
  for (const file of real) {
    file.name = file.path.split(/[\\/]/).pop()
    file.text = (await readFile(file.path, 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    assert.ok(file.text.length > 100 && file.text.length < 262144 && !file.text.includes('\0'), file.name)
    await writeFile(join(root, file.name), file.text)
  }
  await launch(root, plain, 'Motor notes')
  await choose(sources)
  assert.equal((await workers()).created, 0)
  if (process.platform === 'win32' && !process.argv.includes('--online')) {
    await app.evaluate(() => {
      const fs = process.getBuiltinModule('node:fs/promises')
      const original = fs.rename
      globalThis.blocked = { count: 0, failures: 2 }
      fs.rename = async (source, target) => {
        if (target.includes('language-packs') && target.endsWith('.wasm') && globalThis.blocked.failures-- > 0) {
          globalThis.blocked.count++
          throw Object.assign(Error('test handle in use'), { code: 'EPERM' })
        }
        return original(source, target)
      }
    })
    await change('java', 'offline')
    assert.equal(await app.evaluate(() => globalThis.blocked.count), 2)
    await app.evaluate(() => { globalThis.blocked.failures = 10 })
    await assert.rejects(change('swift', 'offline'), /被占用/)
    await app.evaluate(() => { globalThis.blocked.failures = 0 })
    const record = JSON.parse(await readFile(join(profile, 'language-support', 'services.json'), 'utf8'))
    assert.deepEqual(record.$syntax, ['java'])
  }
  for (const id of Object.keys(names)) await change(id, process.argv.includes('--online') ? 'install' : 'offline')
  assert.equal((await workers()).created, 0)
  await app.close()
  await launch(root, plain, 'Motor notes')
  assert.equal((await workers()).created, 0)
  const memory = () => app.evaluate(({ app }) => Math.round(app.getAppMetrics().reduce((sum, item) => sum + item.memory.workingSetSize, 0) / 1024))
  console.log('baseline working set MiB', await memory())
  for (const [id, name] of Object.entries(names)) {
    await tree(name).click()
    await waitText(samples[id].split('\n')[0])
    const packet = await request(id, 'syncDocument')
    console.log(id, packet.tokens.length, packet.project, packet.items)
    assert.deepEqual(packet.items, [])
    assert.ok(packet.tokens.length >= 3)
    await page.locator('.cm-content .cpp-syntax-token').first().waitFor()
    if (['java','csharp','swift'].includes(id)) assert.equal(packet.project.label.split(' ')[0], {java:'pom.xml',csharp:'Motor.csproj',swift:'Package.swift'}[id])
    const candidates = await request(id, 'completion', samples[id] + '\n', samples[id].split('\n').length)
    assert.ok(candidates.length, id)
    const diagnosis = await request(id, 'syncDocument', invalid[id])
    assert.ok(diagnosis.items.length, 'missing diagnostic for ' + id)
    assert.equal(diagnosis.items[0].severity, ['sql', 'powershell'].includes(id) ? 2 : 1)
    if (!['sql', 'dockerfile'].includes(id)) {
      const word = { csharp: 'Speed', powershell: 'Get-Speed', make: 'build' }[id] ?? 'speed'
      const start = id === 'make' ? samples[id].indexOf(word) : samples[id].lastIndexOf(word)
      const prefix = samples[id].slice(0, start + 1).split('\n')
      const target = await request(id, 'definition', samples[id], prefix.length - 1, prefix.at(-1).length)
      assert.equal(target?.label, word, 'definition ' + id)
      assert.equal(target?.line, id === 'make' ? 2 : 0)
    }
    if (['sql','shell'].includes(id)) {
      const value = id === 'sql' ? 'SELECT id,name FROM users WHERE id = 12;' : 'if true; then\necho hi\nfi\n'
      const edits = await request(id, 'formatLanguageDocument', value)
      console.log(id, edits[0]?.newText)
      assert.ok(edits[0]?.newText.includes('\n    '))
    }
  }
  assert.equal((await workers()).created, 1)
  console.log('workers', await workers(), 'loaded working set MiB', await memory())
  await assert.rejects(request('java', 'syncDocument', ' '.repeat(262145)), /暂停智能分析/)
  for (const {id, name, text} of real) {
    await tree(name).click()
    await waitText(text.split('\n').find(line => line.trim()))
    await page.locator('.cm-content .cpp-syntax-token').first().waitFor()
    const started = Date.now()
    const packet = await page.evaluate(([path, text]) =>
      window.chert.syncDocument(path, { [path]: text }, [path], {}, {}), [join(root, name), text])
    assert.ok(packet.tokens.length > 30)
    console.log(name, text.length, packet.tokens.length, packet.items.length, Date.now() - started, 'ms')
    if (id === 'powershell') assert.ok(packet.items.every(item => item.code === 'path-argument'))
    assert.equal(await finding('warning').count(), 0)
    await shot(id + '-real')
  }
  await tree('Makefile').click()
  await waitText('all: build')
  await page.locator('.indentation-status').filter({ hasText: /Tab|制表符/ }).waitFor()
  await tree('Dockerfile').click()
  await waitText('FROM alpine')
  await editor.click()
  await press('Control+End')
  await page.keyboard.type('WOR')
  await page.locator('.cm-completionLabel').filter({ hasText: 'WORKDIR' }).waitFor()
  await shot('docker')
  await press('Escape')
  await tree('query.sql').click()
  await waitText(samples.sql)
  await editor.click()
  await press('Control+Alt+l')
  await waitText('SELECT\n')
  await shot('sql')
  await tree('Motor.java').click()
  await waitText(samples.java)
  await editor.click()
  await press('Control+a')
  await page.keyboard.insertText('class Motor {\n    int speed() { return 2; }\n    int start() { return spe; }\n}')
  await press('Control+Home')
  await press('ArrowDown')
  await press('ArrowDown')
  await press('End')
  await press('ArrowLeft')
  await press('ArrowLeft')
  await press('ArrowLeft')
  await press('Control+Space')
  const option = page.locator('.cm-completionLabel').filter({ hasText: 'speed' }).first()
  await option.waitFor()
  await shot('java-completion')
  await press('Escape')
  await press('Control+a')
  await page.keyboard.insertText('class Motor {\n    int speed() { return 2; }\n    int count = ;\n}')
  await finding('error').waitFor()
  await shot('java-diagnostic')
  await press('Control+a')
  await page.keyboard.insertText(samples.java)
  await finding('error').waitFor({ state: 'hidden' })
  await status('pom.xml')
  await change('java', 'disable')
  await page.locator('.cm-content .cpp-syntax-token').first().waitFor({ state: 'hidden' })
  await change('java', 'enable')
  await page.locator('.cm-content .cpp-syntax-token').first().waitFor()
  if (process.argv.includes('--idle')) {
    const start = Date.now()
    while ((await workers()).running && Date.now() - start < 40000) await page.waitForTimeout(500)
    assert.equal((await workers()).running, 0)
    console.log('idle ms', Date.now() - start, 'working set MiB', await memory())
    await request('java', 'syncDocument')
    assert.equal((await workers()).running, 1)
  }
  await change('sql', 'uninstall')
  assert.ok((await request('java', 'syncDocument')).tokens.length > 3)
  for (const id of Object.keys(names).filter(id => id !== 'sql')) await change(id, 'uninstall')
  assert.equal((await workers()).running, 0)
  assert.deepEqual(await readdir(join(profile, 'language-packs')), ['installed.json'])
  assert.deepEqual(errors, [])
  console.log('Local language package lifecycle passed')
} catch (error) {
  if (page && !page.isClosed()) {
    await shot('local-failure')
    console.log((await page.locator('body').innerText()).slice(-350))
  }
  throw error
} finally {
  if (app) await app.close()
  assert.equal(dirname(work), resolve(tmpdir()))
  assert.ok(basename(work).startsWith('chert-local-'))
  await rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
}
