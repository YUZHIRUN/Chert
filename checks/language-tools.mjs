import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'
import registry from '../dist-shell/languages.js'

const { languageOf, serviceFor, languages } = registry
const extensions = new Set()
const providers = {
  vue: 'vue-sfc', html: 'vscode-html', css: 'vscode-css', c: 'clangd', cpp: 'clangd',
  javascript: 'typescript-language-server', typescript: 'typescript-language-server', python: 'pyright',
  rust: 'rust-analyzer', xml: 'xml-tools', json: 'vscode-json', toml: 'taplo', yaml: 'yaml-language-server',
  java: 'tree-sitter', csharp: 'tree-sitter', ruby: 'tree-sitter', powershell: 'tree-sitter', shell: 'tree-sitter',
  sql: 'tree-sitter', swift: 'tree-sitter', php: 'tree-sitter', dockerfile: 'tree-sitter', make: 'tree-sitter',
}
for (const [id, language] of Object.entries(languages)) {
  for (const extension of language.extensions) {
    assert(!extensions.has(extension), extension)
    extensions.add(extension)
    assert.equal(languageOf('dir.with.dots/name.' + extension.toUpperCase()), id)
  }
  assert.equal(serviceFor(id, 'completion'), providers[id], id)
}
for (const [path, expected] of [['src.c\\Makefile', 'make'], ['Dockerfile', 'dockerfile'], ['.bashrc', 'shell'], ['Gemfile', 'ruby']])
  assert.equal(languageOf(path), expected)
for (const path of [null, '', 'ts', 'src.c\\README', 'test.constructor', 'demo.c.backup'])
  assert.equal(languageOf(path), 'text')
assert.equal(serviceFor('cpp', 'unknown'), undefined)
assert.equal(serviceFor('c', 'formatDocument'), 'clang-format')
assert.equal(serviceFor('c', 'references'), 'clangd')
for (const id of ['rust', 'xml', 'toml', 'yaml']) assert.equal(serviceFor(id, 'formatDocument'), 'lsp')
assert.equal(serviceFor('json', 'formatDocument'), 'prettier')
assert.equal(serviceFor('rust', 'compilationStatus'), undefined)
assert.equal(serviceFor('rust', 'codeActions'), 'rust-analyzer')

const work = await mkdtemp(join(tmpdir(), 'chert-language-'))
const root = join(work, 'workspace')
const profile = join(work, 'profile')
const source = join(root, 'sample.py')
const manifest = join(work, 'sdk', 'package.json')
const server = join(work, 'sdk', 'lib', 'tsserver.js')
const saved = join(profile, 'language-tools.json')
const previous = join(work, process.platform === 'win32' ? 'clangd.exe' : 'clangd')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
const artifacts = process.argv[2] && resolve(process.argv[2])
let app
try {
  await mkdir(root)
  await mkdir(profile)
  if (process.platform === 'win32') {
    const pathKey = Object.keys(env).find(name => name.toLowerCase() === 'path')
    const directories = [join(work, 'stale'), join(work, 'working')]
    for (const directory of directories) {
      const entry = join(directory, 'node_modules', 'typescript')
      await mkdir(join(entry, 'lib'), { recursive: true })
      await writeFile(join(entry, 'lib', 'tsserver.js'), 'throw Error("do not execute")')
      if (directory === directories[1])
        await writeFile(join(entry, 'package.json'), JSON.stringify({ name: 'typescript', version: '5.9.3' }))
    }
    for (const command of ['python', 'node', 'cargo']) {
      await copyFile(join(env.SystemRoot, 'System32', 'where.exe'), join(directories[0], command + '.exe'))
    }
    env[pathKey] = [...directories, env[pathKey]].join(delimiter)
  }
  if (artifacts) await mkdir(artifacts, { recursive: true })
  await writeFile(join(profile, 'cpp-tools.json'), JSON.stringify({ clangd: previous }))
  await writeFile(source, 'def sample():\n    return 42\n')
  await mkdir(join(work, 'sdk', 'lib'), { recursive: true })
  await writeFile(server, 'throw Error("must not execute during discovery")')
  for (const restart of [false, true]) {
    app = await electron.launch({ executablePath, env, args: ['.', '--user-data-dir=' + profile, root, source] })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(error.message))
    await page.getByLabel('代码编辑区', { exact: true }).waitFor()
    await page.locator('.shell > footer').getByText('Python', { exact: true }).waitFor()
    await page.getByRole('button', { name: '工作台设置', exact: true }).click()
    await page.getByRole('tab', { name: '语言工具', exact: true }).click()
    const panel = page.locator('#prefs-languages')
    const select = name => panel.getByRole('button', { name, exact: true }).click()
    const row = name => panel.locator('[data-tool="' + name + '"]')
    await row('python').waitFor()
    if (!restart && process.platform === 'win32') {
      const tools = await page.evaluate(async () => (await Promise.all(['python', 'web', 'rust'].map(
        group => window.chert.languageTools(group)))).flat())
      for (const name of ['python', 'node', 'cargo', 'typescript']) {
        const tool = tools.find(tool => tool.name === name)
        assert.ok(tool.version && !tool.path.includes('stale'), JSON.stringify(tool))
        if (name === 'typescript') assert.ok(tool.path.startsWith(join(work, 'working')))
      }
      console.log('已跳过 PATH 中同名失效的 Python、Node、Cargo 和不完整的 TypeScript。')
    }
    if (!restart && artifacts) await page.locator('dialog.preferences').screenshot({ path: join(artifacts, 'python.png') })
    if (!restart) {
      for (const invalid of ['constructor', 'toString', '__proto__', 'shell']) {
        await assert.rejects(page.evaluate(group => window.chert.languageTools(group), invalid), /未知语言工具组/)
      }
      await assert.rejects(page.evaluate(() => window.chert.chooseLanguageTool('web', 'clangd', true)), /未知工具/)
      await assert.rejects(page.evaluate(path => window.chert.definition(path, 0, 0, {}, []), source), /请在语言工具中启用 Pyright/)
      await select('Rust')
      await select('Python')
      await select('Rust')
      for (const tool of ['cargo', 'rust-analyzer', 'rustfmt']) await row(tool).waitFor()
      assert.equal(await row('python').count(), 0)
      console.log(await panel.locator('.language-tools').innerText())
      await panel.locator('.package-box .compile-action[aria-pressed=true]:enabled').waitFor()
      const dialog = page.locator('dialog.preferences')
      const details = panel.locator('.package-box .tool-details-toggle')
      const content = panel.locator('#bundle-details')
      const help = panel.getByRole('button', { name: '工具链说明' })
      assert.equal(await content.isVisible(), false)
      assert.equal(await panel.locator('#toolchain-help').isVisible(), false)
      if (artifacts) await dialog.screenshot({ path: join(artifacts, 'rust.png') })
      await details.press('Enter')
      await content.getByText(/跨文件重命名/).waitFor()
      await content.getByText(/rust-lang\/rust-analyzer/).waitFor()
      const divider = panel.getByRole('separator', { name: '调整语言列表和详情宽度' })
      await divider.press('End')
      const detail = panel.locator('#language-detail')
      assert.equal(await detail.evaluate(element => element.scrollWidth > element.clientWidth), false)
      assert.equal(await content.locator('.support-features span').evaluateAll(items =>
        items.every(item => item.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(item).lineHeight)))), true)
      await divider.dblclick()
      await help.click()
      await panel.getByText(/标准库跳转需要 rust-src/).waitFor()
      await select('Python')
      await panel.locator('.package-box .tool-details-toggle').click()
      await panel.locator('#bundle-details').getByText(/ruff/).waitFor()
      assert.equal(await panel.locator('.support-box .tool-details:visible').count(), 0)
      await select('Rust')
      await row('cargo').waitFor()
      assert.equal(await details.getAttribute('aria-expanded'), 'false')
      assert.equal(await help.getAttribute('aria-expanded'), 'false')
      if (artifacts) {
        await page.locator('#tab-appearance').click()
        await dialog.getByRole('button', { name: '深色', exact: true }).click()
        await page.locator('#tab-languages').click()
        await select('Rust')
        await row('rustfmt').waitFor()
        await panel.locator('.package-box .compile-action[aria-pressed=true]:enabled').waitFor()
        await dialog.screenshot({ path: join(artifacts, 'rust-dark.png') })
        await details.click()
        await dialog.screenshot({ path: join(artifacts, 'rust-details.png') })
        await page.locator('#tab-appearance').click()
        await dialog.getByRole('button', { name: '浅色', exact: true }).click()
        await page.locator('#tab-languages').click()
      }
    }
    await select('JavaScript / TypeScript')
    const ts = row('typescript')
    const manual = ts.locator('button[aria-pressed="true"]').filter({ hasText: '选择文件' })
    if (!restart) {
      await row('node').waitFor()
      console.log(await panel.locator('.language-tools').innerText())
      if (artifacts) await page.locator('dialog.preferences').screenshot({ path: join(artifacts, 'web.png') })
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, server)
      await ts.getByText('选择文件…').click()
      await panel.getByRole('alert').filter({ hasText: '无法确认 TypeScript 版本' }).waitFor()
      await writeFile(manifest, JSON.stringify({ name: 'typescript', version: '99.0.0' }))
      await ts.getByText('选择文件…').click()
      await panel.getByRole('alert').filter({ hasText: '当前语言服务支持 TypeScript' }).waitFor()
      await assert.rejects(readFile(saved), { code: 'ENOENT' })
      await writeFile(manifest, JSON.stringify({ name: 'typescript', version: '5.8.3' }))
      await ts.getByText('选择文件…').click()
    }
    await manual.waitFor()
    await ts.getByText('typescript 5.8.3').waitFor()
    assert.equal(await ts.locator('.cpp-tool-path').innerText(), server)
    const migrated = { clangd: previous, typescript: server }
    const external = { ...migrated, futureTool: 'future-config' }
    assert.deepEqual(JSON.parse(await readFile(saved, 'utf8')), restart ? external : migrated)
    if (restart) {
      await ts.getByText('自动检测').click()
      await ts.locator('button[aria-pressed="true"]').filter({ hasText: '自动检测' }).waitFor()
      assert.deepEqual(JSON.parse(await readFile(saved, 'utf8')), { clangd: previous, futureTool: 'future-config' })
      await page.getByRole('button', { name: 'C/C++', exact: true }).click()
      await page.locator('[data-tool="clangd"]').getByText('找不到 clangd', { exact: false }).waitFor()
    }
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await app.close()
    app = undefined
    if (!restart) await writeFile(saved, JSON.stringify(external))
  }
  assert.deepEqual(errors, [])
  console.log('语言识别、服务隔离、并发切换、工具校验、旧设置兼容、重启及自动检测通过。')
} finally {
  if (app) await app.close()
  await rm(work, { recursive: true, force: true })
}
