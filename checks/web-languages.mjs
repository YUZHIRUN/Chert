import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import executablePath from 'electron'

const temp = await mkdtemp(join(tmpdir(), 'chert-web-'))
const root = join(temp, '仪表')
const profile = join(temp, 'profile')
const output = resolve('artifacts/r125b/screens')
const sources = resolve('artifacts/r125b/sources')
const entry = resolve(process.env.CHERT_WEB_APP ?? '.')
const html = join(root, 'index.html')
const css = join(root, 'panel.css')
const sample = '<!doctype html>\n<html lang="zh-CN">\n<head>\n  <title>通道状态</title>\n  <link rel="stylesheet" href="panel.css">\n</head>\n<body>\n  <main class="panel">\n    <h1>传感器读数</h1>\n    <div class="reading">42.8 ℃</div>\n\n  </main>\n</body>\n</html>\n'
const styles = '.panel {\n  display: flex;\n  gap: 12px;\n  color: #175db7;\n  background: rgb(237, 244, 254);\n}\n\n.reading {\n  color: #16805e;\n  border: 1px solid #76b296;\n}\n'
await mkdir(root)
await mkdir(output, { recursive: true })
await writeFile(html, sample)
await writeFile(css, styles)
if (process.argv.includes('--real')) {
  await copyFile('index.html', join(root, 'Chert.html'))
  await copyFile('ui/style.css', join(root, 'Chert.css'))
}
const withVue = process.argv.includes('--vue')
const component = `<script setup lang="ts">
import SensorCard from './SensorCard.vue'
const temperature: number = 26
</script>

<template>
  <main class="reading">
    <SensorCard :value="temperature" />
    <p v-if="temperature > 0">温度 {{ temperature }} ℃</p>
  </main>
</template>

<style scoped>
.reading {
  color: #1470bc;
  display: flex;
}
</style>`
const child = '<script setup lang="ts">\ndefineProps<{ value: number }>()\n</script>\n<template><strong>{{ value }} °C</strong></template>'
if (withVue) {
  await writeFile(join(root, 'Dashboard.vue'), component)
  await writeFile(join(root, 'SensorCard.vue'), child)
  if (process.argv.includes('--real')) {
    await copyFile('ui/App.vue', join(root, 'App.vue'))
    await copyFile('ui/EditorPane.vue', join(root, 'EditorPane.vue'))
  }
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const errors = []
let app, page, editor
const button = name => page.getByRole('button', { name, exact: true })
const shot = name => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
const press = key => page.keyboard.press(key)
const tree = name => page.getByRole('group', { name: '项目文件', exact: true }).getByRole('button', { name, exact: true })
const waitText = async expected => {
  await page.waitForFunction(expected => Array.from(document.querySelectorAll('.code-host .cm-content .cm-line'))
    .map(line => line.textContent).join('\n').includes(expected), expected)
}
const settings = async language => {
  await button('工作台设置').click()
  await page.getByRole('tab', { name: '语言工具', exact: true }).click()
  await page.locator('#language-directory').getByRole('button', { name: language, exact: true }).click()
}
const edit = async value => {
  await editor.click()
  await press('Control+a')
  await page.keyboard.insertText(value)
}
const option = label => page.locator('.cm-completionLabel').filter({ hasText: new RegExp('^' + label + '$') }).first()
const workers = () => app.evaluate(() => globalThis.markupThreads)
const inspect = language => page.evaluate(language => window.chert.inspectSupport(language), language)
async function launch() {
  app = await electron.launch({ executablePath, env, args: [entry, '--user-data-dir=' + profile, root, html] })
  await app.evaluate(() => {
    const threads = process.getBuiltinModule('node:worker_threads')
    globalThis.markupThreads = { created: 0, running: 0 }
    threads.Worker = class extends threads.Worker {
      constructor(file, options) {
        super(file, options)
        if (String(file).endsWith('webWorker.cjs')) {
          globalThis.markupThreads.created++
          globalThis.markupThreads.running++
          this.once('exit', () => globalThis.markupThreads.running--)
        }
      }
    }
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  page.on('pageerror', reason => errors.push(reason.message))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  editor = page.locator('.code-host .cm-content').first()
  await waitText('传感器读数')
}
async function install() {
  await settings('HTML')
  assert.equal((await workers()).created, 0)
  if (process.argv.includes('--online')) await button('安装并启用').click()
  else {
    await app.evaluate(({ dialog }, sources) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sources] })
    }, sources)
    await button('离线安装…').click()
  }
  await page.getByRole('switch', { name: 'HTML 服务' }).waitFor({ timeout: 60000 })
  await page.locator('#language-directory').getByRole('button', { name: 'CSS', exact: true }).click()
  await button('复用并启用').click()
  await page.getByRole('switch', { name: 'CSS 服务' }).waitFor()
  const installed = (await inspect('html')).path
  assert.ok(installed)
  assert.equal(installed, (await inspect('css')).path)
  await shot('web-settings')
  await button('完成').click()
  await page.getByText('HTML 就绪', { exact: true }).waitFor()
  console.log('按需安装、共用资源通过', await workers())
}
async function markup() {
  await editor.click()
  await press('Control+Home')
  for (let i = 0; i < 10; i++) await press('ArrowDown')
  await press('Home')
  await page.keyboard.type('    <sec')
  await option('section').waitFor()
  await shot('html-tags')
  await option('section').click()
  await page.keyboard.type(' cl')
  await option('class').waitFor()
  await page.waitForFunction(() => document.querySelector('.cm-tooltip-autocomplete [aria-selected=true] .cm-completionLabel')?.textContent === 'class')
  await page.waitForTimeout(100)
  await press('Tab')
  await page.keyboard.type('status')
  await press('ArrowRight')
  await page.keyboard.type('>')
  await waitText('<section class="status"></section>')
  await edit('<input type="te')
  await press('Control+Space')
  await option('text').waitFor()
  await edit('<div style="display: fl')
  await option('flex').click()
  await waitText('display: flex')
  await edit('<div id="d" id="e"><em>仪表</div>')
  await page.waitForFunction(() => document.querySelectorAll('.cm-chert-diagnostic[data-severity="error"]').length >= 2)
  await shot('html-errors')
  await edit('<div id="a"></div><div id="a"></div>')
  await page.locator('.cm-chert-diagnostic[data-severity="warning"]').first().waitFor()
  await edit('<div style=\n"color:#175db7;">温度</div>')
  await page.locator('.cm-line').filter({ hasText: /温度/ }).locator('.cm-chert-color').waitFor()
  await edit('<ul><li>温度<li>压力</ul>\n<style>.alarm {color:#d82742}</style>')
  await page.locator('.cm-chert-color').first().waitFor()
  await page.locator('.cm-chert-diagnostic').first().waitFor({ state: 'hidden' })
  await edit('<style>.badge{background-co')
  await option('background-color').click()
  await page.keyboard.type('#157abc')
  await waitText('background-color: #157abc;')
  await edit('<section><div>测试</div></section>')
  await press('Control+Alt+l')
  await waitText('\n  <div>')
  console.log('标签、属性、自动闭合、手动补全、HTML 诊断、内嵌样式和格式化通过')
}
async function stylesheet() {
  await tree('panel.css').dblclick()
  await waitText('display: flex;')
  await page.locator('.cm-chert-color').first().waitFor()
  assert.equal(await page.locator('.cm-chert-color').count(), 4)
  await editor.click()
  await press('Control+End')
  await page.keyboard.type('\n.badge {\n  background-co')
  await option('background-color').waitFor()
  await shot('css-properties')
  await option('background-color').click()
  await page.keyboard.type('#008cff')
  await waitText('background-color: #008cff;')
  await edit('.panel { display: fl')
  await option('flex').click()
  await waitText('display: flex')
  await edit('.badge {}')
  await page.locator('.cm-chert-diagnostic[data-severity=hint]').first().waitFor()
  await edit(styles + '\n.alert {\n  backgroun: #ccc;\n  display: ;\n}')
  for (const level of ['error', 'warning']) await page.locator('.cm-chert-diagnostic[data-severity=' + level + ']').first().waitFor()
  await button('问题').click()
  await page.locator('.problem-item[data-severity=warning]').waitFor()
  await page.locator('.problem-item[data-severity=error]').waitFor()
  await page.locator('.diagnostic-tick').first().waitFor()
  await tree('panel.css').locator('.tree-problem-count').waitFor()
  await shot('css-errors')
  await settings('CSS')
  await button('诊断级别').click()
  await page.locator('[data-rule="code:unknownProperties"] [data-level=hidden]').click()
  await button('完成').click()
  await page.locator('.problem-item[data-severity=warning]').waitFor({ state: 'hidden' })
  await page.locator('.problem-item[data-severity=error]').waitFor()
  await edit('.panel{color:#175db7;display:flex}')
  await press('Control+Alt+l')
  await waitText('color: #175db7;')
  await page.locator('.cm-chert-diagnostic').first().waitFor({ state: 'hidden' })
  await tree('panel.css').locator('.tree-problem-count').waitFor({ state: 'hidden' })
  await page.locator('.problem-item,.diagnostic-tick').first().waitFor({ state: 'hidden' })
  await button('问题').click()
  await page.locator('.cm-chert-color').first().waitFor()
  assert.equal((await workers()).created, 1)
  console.log('CSS 属性、属性值、颜色、诊断与格式化通过', await workers())
}
async function realDocuments() {
  for (const [name, language, needle] of [
    ['Chert.html', 'HTML', 'Content-Security-Policy'],
    ['Chert.css', 'CSS', 'Inter Brand'],
  ]) {
    await tree(name).dblclick()
    await waitText(needle)
    await page.getByText(language + ' 就绪', { exact: true }).waitFor()
    assert.equal((await workers()).created, 1)
    const count = await tree(name).locator('.tree-problem-count').allTextContents()
    console.log(name, '实际诊断数', count[0] ?? '0')
    assert.equal(count.length, 0)
    await shot('real-' + language.toLowerCase())
  }
  await tree('panel.css').dblclick()
  await waitText('color: #175db7;')
  await page.locator('.cm-chert-color').first().waitFor()
}
async function singleFileComponents() {
  await tree('Dashboard.vue').dblclick()
  await waitText('const temperature')
  await settings('Vue')
  await button('复用并启用').click()
  await page.getByRole('switch', { name: 'Vue 服务' }).waitFor()
  assert.equal((await inspect('vue')).path, (await inspect('css')).path)
  await button('完成').click()
  const ready = () => page.getByText('Vue 就绪', { exact: true }).waitFor()
  const colors = page.locator('.cm-chert-color')
  await ready()
  await colors.first().waitFor()
  assert.equal(await page.locator('.cm-chert-diagnostic').count(), 0)
  await shot('vue-editor')
  const tag = editor.locator('.cm-line').filter({ hasText: '<SensorCard' }).getByText('SensorCard', { exact: true })
  await tag.click({ modifiers: ['Control'] })
  await waitText('defineProps<')
  await press('Alt+ArrowLeft')
  await waitText('const temperature')
  await editor.locator('.cm-line').filter({ hasText: '温度' }).click()
  await press('End')
  for (let column = 0; column < 12; column++) await press('ArrowLeft')
  await press('F12')
  await editor.locator('.cm-activeLine').filter({ hasText: 'const temperature' }).waitFor()
  const typeAt = async (content, key) => {
    const [left, right] = content.split('§')
    await edit(left + right)
    await press('Control+Home')
    const lines = left.split('\n')
    for (let row = 1; row < lines.length; row++) await press('ArrowDown')
    await press('End')
    for (let i = 0; i < right.split('\n')[0].length; i++) await press('ArrowLeft')
    await page.keyboard.type(key)
  }
  const replaceTag = fragment => component.replace('<SensorCard :value="temperature" />', fragment)
  await typeAt(replaceTag('§ />'), '<Sen')
  await option('SensorCard').waitFor()
  await shot('vue-completion')
  await option('SensorCard').click()
  await waitText('<SensorCard')
  await typeAt(replaceTag('<p §></p>'), 'v-i')
  await option('v-if').click()
  await waitText('<p v-if="">')
  await typeAt(replaceTag('<p §></p>'), '@cl')
  await option('@click').click()
  await waitText('<p @click="">')
  await typeAt(replaceTag('<p>{{ § }}</p>'), 'tem')
  await option('temperature').click()
  await waitText('<p>{{ temperature }}</p>')
  await typeAt('<script setup lang="ts">defineProps<{ reading: number }>()</script>\n<template><p>{{ § }}</p></template>', 'rea')
  await option('reading').click()
  await waitText('{{ reading }}')
  await typeAt(replaceTag('<p v-for="station in stations">{{ § }}</p>'), 'sta')
  await option('station').click()
  await waitText('{{ station }}')
  await typeAt(component.replace('26', '26\nfunction read() { const channelId = 7; return § }'), 'cha')
  await option('channelId').click()
  await waitText('return channelId')
  await typeAt(component.replace('flex;', '§;'), 'fl')
  await option('flex').click()
  await waitText('display: flex;')
  const broken = component.replace('26', '')
    .replace('</main>', '</div>').replace('display:', 'displa:')
  await edit(broken)
  await button('问题').click()
  for (const code of ['vue-template', 'vue-script', 'unknownProperties'])
    await page.locator('.problem-item[title$="' + code + '"]').first().waitFor()
  assert.match(await page.locator('.problem-item[title$="vue-script"]').first().innerText(), /第\s*3\s*行/)
  await shot('vue-diagnostics')
  await button('问题').click()
  const expression = '{{ temperature < 30 ? "normal  range" : "high" }}'
  await edit(component.replace('{{ temperature }}', expression)
    .replace('.reading {', ' .reading{').replace('display: flex;', 'display:flex;'))
  await press('Control+Alt+l')
  await waitText('display: flex;')
  await waitText(expression)
  await waitText('const temperature: number = 26')
  await colors.first().waitFor()
  await tree('Dashboard.vue').locator('.tree-problem-count').waitFor({ state: 'hidden' })
  if (process.argv.includes('--real')) {
    await tree('App.vue').dblclick()
    await waitText('defineAsyncComponent')
    await ready()
    await editor.click()
    await press('Control+Home')
    const row = (await readFile(join(root, 'App.vue'), 'utf8')).split('\n').findIndex(line => line.includes('const CodePane ='))
    assert.ok(row > 0)
    for (let index = 0; index < row; index++) await press('ArrowDown')
    await editor.locator('.cm-activeLine').filter({ hasText: 'const CodePane =' }).waitFor()
    await press('Home')
    for (let column = 0; column < 8; column++) await press('ArrowRight')
    await press('F12')
    await waitText('Editor')
    await page.locator('.tab-current').filter({ hasText: 'EditorPane.vue' }).first().waitFor()
    await ready()
    await shot('vue-real')
    for (const path of ['App.vue', 'EditorPane.vue']) {
      assert.deepEqual(await readFile(join(root, path)), await readFile(join('ui', path)))
      assert.equal(await tree(path).locator('.tree-problem-count').count(), 0)
    }
  }
  assert.equal((await workers()).created, 1)
  await page.evaluate(() => window.chert.changeSupport('vue', 'uninstall'))
  await page.getByText('Vue 就绪', { exact: true }).waitFor({ state: 'hidden' })
  await tree('panel.css').dblclick()
  await colors.first().waitFor()
  assert.equal(await readFile(join(root, 'Dashboard.vue'), 'utf8'), component)
  console.log('Vue 跨组件与模板跳转、分区补全、诊断、格式化、线程复用及独立卸载通过')
}
async function lifecycle() {
  await settings('CSS')
  const toggle = name => page.getByRole('switch', { name, exact: true }).click()
  await toggle('CSS 保存时格式化')
  await button('完成').click()
  await edit('div{display:block;color:#2b6fe2}')
  await press('Control+s')
  await waitText('display: block;')
  for (let attempt = 0; !(await readFile(css, 'utf8')).includes('display: block;'); attempt++) {
    assert.ok(attempt < 40)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (process.argv.includes('--idle')) {
    const start = Date.now()
    while ((await workers()).running) {
      assert.ok(Date.now() - start < 40000)
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    console.log('空闲回收', Date.now() - start, 'ms')
    await edit('.test {color:#eee;}')
    await page.locator('.cm-chert-color').first().waitFor()
    assert.equal((await workers()).running, 1)
  }
  await settings('CSS')
  await toggle('CSS 服务')
  await page.locator('.cm-chert-color').first().waitFor({ state: 'hidden' })
  await page.locator('#language-directory').getByRole('button', { name: 'HTML', exact: true }).click()
  await toggle('HTML 服务')
  await button('完成').click()
  await page.getByText('CSS 就绪', { exact: true }).waitFor({ state: 'hidden' })
  for (let attempt = 0; (await workers()).running; attempt++) {
    assert.ok(attempt < 40)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (!process.argv.includes('--online')) {
    const badPackage = join(temp, 'damaged')
    await mkdir(badPackage)
    await writeFile(join(badPackage, 'vscode-html-languageservice-5.6.2.tgz'), 'broken')
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, badPackage)
    const original = await inspect('html')
    await assert.rejects(page.evaluate(() => window.chert.changeSupport('html', 'offline')), /校验失败/)
    assert.deepEqual(await inspect('html'), original)
    console.log('损坏离线包拒绝安装，原包保留')
  }
  await page.evaluate(() => window.chert.changeSupport('html', 'uninstall'))
  const remaining = await inspect('css')
  assert.ok(remaining.path && !remaining.error)
  await page.evaluate(() => window.chert.changeSupport('css', 'enable'))
  await page.locator('.cm-chert-color').first().waitFor()
  await page.evaluate(() => window.chert.changeSupport('css', 'uninstall'))
  await page.locator('.cm-chert-color').first().waitFor({ state: 'hidden' })
  assert.equal((await inspect('css')).path, undefined)
  await assert.rejects(readFile(join(remaining.path, 'node_modules', 'htmlhint', 'package.json')), { code: 'ENOENT' })
  console.log('保存时格式化、独立停用、重新启用、共享包卸载通过')
}
try {
  await launch()
  await install()
  await markup()
  await stylesheet()
  if (process.argv.includes('--real')) await realDocuments()
  if (withVue) await singleFileComponents()
  await lifecycle()
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    await shot('web-failure')
    console.log((await page.locator('body').innerText()).slice(-460), errors, await workers())
  }
  throw error
} finally {
  if (app) await app.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
}
