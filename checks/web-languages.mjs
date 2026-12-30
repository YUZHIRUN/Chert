import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import executablePath from 'electron'

const typedVue = process.argv.includes('--vue-types')
const temp = await mkdtemp(join(typedVue ? resolve('artifacts') : tmpdir(), 'chert-web-'))
const root = join(temp, '仪表')
const profile = join(temp, 'profile')
const output = resolve('artifacts/r125b/screens')
import { installLanguage, sourceDirectory } from './bundle-fixtures.mjs'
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
const withVue = typedVue || process.argv.includes('--vue')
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
const dashboard = `<script setup lang="ts">
import SensorCard from '@widgets/SensorCard.vue'
import type { Reading } from '@models/Reading'
const sensor:Reading={channelId:23,label:'温度'}
</script>

<template>
  <SensorCard :value="sensor.channelId" />
  <p>{{ sensor.label }}</p>
</template>

<style scoped>
p { color: #1470bc; }
</style>`
if (typedVue) {
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }))
  await writeFile(join(root, 'tsconfig.app.json'), JSON.stringify({
    compilerOptions: { strict: true, composite: true, baseUrl: '.', paths: {
      '@widgets/*': ['./*'], '@models/*': ['./models/*'],
    } }, include: ['Typed.vue', 'SensorCard.vue', 'models/*.ts'],
  }))
  await mkdir(join(root, 'models'))
  await writeFile(join(root, 'models', 'Reading.ts'), 'export interface Reading {\n  channelId: number\n  label: string\n}\n')
  await writeFile(join(root, 'Typed.vue'), dashboard)
}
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
async function launch(project = root, file = html, sample = '传感器读数') {
  app = await electron.launch({ executablePath, env, args: [entry, '--user-data-dir=' + profile, project, file] })
  await app.evaluate(() => {
    const threads = process.getBuiltinModule('node:worker_threads')
    globalThis.tailwindThreads = { created: 0, running: 0 }
    globalThis.markupThreads = { created: 0, running: 0 }
    threads.Worker = class extends threads.Worker {
      constructor(file, options) {
        super(file, options)
        if (String(file).endsWith('tailwindWorker.cjs')) {
          globalThis.tailwindThreads.created++
          globalThis.tailwindThreads.running++
          this.once('exit', () => globalThis.tailwindThreads.running--)
        }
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
  await waitText(sample)
}
async function install() {
  await settings('HTML')
  assert.equal((await workers()).created, 0)
  await installLanguage(app, page)
  await page.getByRole('switch', { name: 'HTML 服务' }).waitFor({ timeout: 60000 })
  await page.locator('#language-directory').getByRole('button', { name: 'CSS', exact: true }).click()
  await installLanguage(app, page)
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

async function singleFileComponents() {
  await tree('Dashboard.vue').dblclick()
  await waitText('const temperature')
  await settings('Vue')
  await installLanguage(app, page)
  await page.getByRole('switch', { name: 'Vue Language Tools 服务' }).click()
  await page.locator('[aria-label="Vue Language Tools 服务"][aria-checked="false"]').waitFor()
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
  if (typedVue) await typeAnalysis(typeAt)
  await page.evaluate(() => window.chert.changeLanguage('vue', 'uninstall'))
  await page.getByText('Vue 就绪', { exact: true }).waitFor({ state: 'hidden' })
  await tree('panel.css').dblclick()
  await colors.first().waitFor()
  assert.equal(await readFile(join(root, 'Dashboard.vue'), 'utf8'), component)
  console.log('Vue 跨组件与模板跳转、分区补全、诊断、格式化、线程复用及独立卸载通过')
}
const vueProcesses = () => app.evaluate(({ app }) => app.getAppMetrics()
  .filter(item => item.name === 'Chert Vue Language Tools' || item.serviceName === 'Chert Vue Language Tools')
  .map(item => ({ pid: item.pid, workingSetKiB: item.memory.workingSetSize })))

async function awaitVueExit() {
  const active = await vueProcesses()
  console.log('Vue Language Tools', active)
  assert.equal(active.length, 1)
  const start = Date.now()
  while ((await vueProcesses()).length) {
    assert.ok(Date.now() - start < 40000)
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  assert.equal(await app.evaluate(({ app }, pid) => app.getAppMetrics().some(item => item.pid === pid), active[0].pid), false)
  console.log('Vue + TypeScript 空闲回收', Date.now() - start, 'ms')
  return active[0].pid
}

async function typeAnalysis(typeAt) {
  assert.equal((await vueProcesses()).length, 0)
  await tree('Typed.vue').dblclick()
  await waitText('const sensor:Reading')
  await settings('Vue')
  await page.getByRole('switch', { name: 'Vue Language Tools 服务' }).click()
  await page.locator('[aria-label="Vue Language Tools 服务"][aria-checked="true"]').waitFor()
  await shot('vue-tools')
  await button('完成').click()
  await page.getByText('Vue · TS 就绪', { exact: true }).waitFor({ timeout: 30000 })
  await page.locator('.cm-chert-color').first().waitFor()
  assert.equal(await page.locator('.cm-chert-diagnostic').count(), 0)
  assert.equal((await vueProcesses()).length, 1)
  const tag = editor.locator('.cm-line').filter({ hasText: '<SensorCard' }).getByText('SensorCard', { exact: true })
  await tag.click({ modifiers: ['Control'] })
  await waitText('defineProps<')
  await press('Alt+ArrowLeft')
  await waitText('const sensor:Reading')
  await typeAt(dashboard.replace('</script>', 'const id = sensor§\n</script>'), '.')
  await option('channelId').waitFor()
  await option('label').waitFor()
  await shot('vue-types-completion')
  await option('channelId').click()
  await waitText('const id = sensor.channelId')
  await press('F12')
  await waitText('export interface Reading')
  await editor.locator('.cm-activeLine').filter({ hasText: 'channelId: number' }).waitFor()
  await press('Alt+ArrowLeft')
  await waitText('const sensor:Reading')
  await typeAt(dashboard.replace('sensor.label', 'sensor§'), '.')
  await option('label').click()
  await waitText('sensor.label')
  await edit(dashboard.replace('channelId:23', "channelId:'wrong'"))
  await button('问题').click()
  await page.locator('.problem-item[title$="TS2322"]').first().waitFor()
  await shot('vue-types-diagnostic')
  await button('问题').click()
  await edit(dashboard)
  await tree('Typed.vue').locator('.tree-problem-count').waitFor({ state: 'hidden' })
  await press('Control+Alt+l')
  await waitText('const sensor: Reading = { channelId: 23, label:')
  await waitText('sensor.channelId')
  await shot('vue-types-format')
  assert.equal(await readFile(join(root, 'Typed.vue'), 'utf8'), dashboard)
  if (process.argv.includes('--idle')) {
    const previous = await awaitVueExit()
    await typeAt(dashboard.replace('sensor.label', 'sensor§'), '.')
    await option('label').click()
    await waitText('sensor.label')
    const restarted = await vueProcesses()
    assert.equal(restarted.length, 1)
    assert.notEqual(restarted[0].pid, previous)
  }
  await page.evaluate(() => window.chert.changeSupport('vueTypes', 'disable'))
  await page.getByText('Vue 就绪', { exact: true }).waitFor()
  await page.evaluate(() => window.chert.changeSupport('vueTypes', 'uninstall'))
  assert.equal((await inspect('vueTypes')).path, undefined)
  assert.ok((await inspect('vue')).path)
  console.log('Vue 官方服务安装、跨文件和模板成员、别名、类型诊断、脚本格式化及回退通过')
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
  await page.evaluate(() => window.chert.changeLanguage('html', 'uninstall'))
  const remaining = await inspect('css')
  assert.ok(remaining.path && !remaining.error)
  await page.evaluate(() => window.chert.changeSupport('css', 'enable'))
  await page.locator('.cm-chert-color').first().waitFor()
  await page.evaluate(() => window.chert.changeLanguage('css', 'uninstall'))
  await page.locator('.cm-chert-color').first().waitFor({ state: 'hidden' })
  assert.equal((await inspect('css')).path, undefined)
  await assert.rejects(readFile(join(remaining.path, 'node_modules', 'htmlhint', 'package.json')), { code: 'ENOENT' })
  console.log('保存时格式化、独立停用、重新启用、共享包卸载通过')
}
async function micaProject(project) {
  const src = join(project, 'apps/web/src')
  const path = join(src, 'components/dialogs/AutosarImportDialog.vue')
  const other = join(src, 'components/ComSignalLayoutView.vue')
  const original = await readFile(path, 'utf8')
  const layout = await readFile(other, 'utf8')
  const text = original.replaceAll('\r', '')
  await launch(project, path, 'autosarImportAnalysis')
  await settings('Vue')
  await installLanguage(app, page)
  await button('完成').click()
  await page.getByText('Vue · TS 就绪', { exact: true }).waitFor({ timeout: 30000 })
  assert.equal(await page.locator('.cm-chert-diagnostic').count(), 0)
  const request = (method, file, source) => page.evaluate(({ method, file, source }) => {
    const lines = source.split('§')[0].split('\n')
    const doc = source.replace('§', '')
    return window.chert[method](file, lines.length - 1, lines.at(-1).length, { [file]: doc }, [file], {}, { tabSize: 2, insertSpaces: true })
  }, { method, file, source })
  const insert = value => text.replace('</script>', value + '\n</script>')
  const members = await request('completion', path, insert('autosarImportAnalysis.value?.§'))
  assert.ok(members.some(item => item.label === 'filesScanned'))
  const destination = await request('definition', other, layout.replaceAll('\r', '').replace('@glass-ui/kit/ui.js', '@glass-§ui/kit/ui.js'))
  assert.equal(destination?.path, join(project, 'glass-ui/kit/ui.js'))
  const edits = await request('formatLanguageDocument', path, insert('const status:number=43;void status'))
  assert.ok(edits.some(edit => edit.newText.includes('const status: number = 43')))
  await shot('vue-mica')
  const line = editor.locator('.cm-line').filter({ hasText: 'studioSelect as vStudioSelect' })
  const point = await line.evaluate(row => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    for (let node; (node = walker.nextNode());) {
      const start = node.textContent.indexOf('studioSelect')
      if (start < 0) continue
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + 12)
      const box = range.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }
  })
  assert.ok(point)
  await page.keyboard.down('Control')
  try { await page.mouse.click(point.x, point.y) }
  finally { await page.keyboard.up('Control') }
  await page.locator('.tab-current').filter({ hasText: 'studioSelect.ts' }).first().waitFor()
  await editor.locator('.cm-activeLine').filter({ hasText: 'studioSelect' }).waitFor()
  await shot('vue-mica-definition')
  await press('Alt+ArrowLeft')
  await waitText('autosarImportAnalysis')
  if (process.argv.includes('--idle')) await awaitVueExit()
  assert.equal(await readFile(path, 'utf8'), original)
  assert.equal(await readFile(other, 'utf8'), layout)
  console.log('MicaStudio 实际组件、@/ 和 @glass-ui/ 跳转、脚本格式化、源文件未改动，跨文件成员', members.map(item => item.label))
}
const tailwindThreads = () => app.evaluate(() => globalThis.tailwindThreads)
async function installTailwind() {
  await settings('CSS')
  const pack = page.getByRole('region', { name: 'Tailwind CSS 语言工具' })
  if (process.argv.includes('--online')) {
    await pack.getByRole('button', { name: '安装并启用' }).click()
  } else {
    await app.evaluate(({ dialog }, archive) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] })
    }, resolve('artifacts/r125tailwind/sources/tailwindcss-4.3.5.tgz'))
    await pack.getByRole('button', { name: '离线安装 Tailwind CSS…' }).click()
  }
  await pack.getByRole('switch', { name: 'Tailwind CSS 服务' }).waitFor({ timeout: 60000 })
  await shot('tailwind-settings')
  await button('完成').click()
  assert.equal((await tailwindThreads()).created, 0)
}

async function tailwindFixtures() {
  const theme = join(root, 'tokens.css')
  const config = join(root, 'tailwind.config.ts')
  await writeFile(join(root, 'screen.vue'), '<template><main class="screen" /></template>')
  await writeFile(join(root, 'view.tsx'), 'const view = <main className="screen"/>')
  await writeFile(join(root, 'panel.jsx'), 'const panel = <main className="screen"/>')
  await launch()
  await installTailwind()
  await typeAt('<main class="§"></main>', 'bg-red-')
  await page.waitForTimeout(350)
  assert.equal((await tailwindThreads()).created, 0)
  const installHost = async id => {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, sourceDirectory)
    await page.evaluate(async id => {
      await window.chert.changeLanguage(id, 'offline')
      await window.chert.changeSupport(id, 'disable')
    }, id)
  }
  await installHost('html')
  for (const id of ['css', 'vue', 'web']) assert.equal((await inspect(id)).path, undefined)
  await typeAt('<div id="§"></div>', 'bg-red-')
  await page.waitForTimeout(350)
  assert.equal((await tailwindThreads()).created, 0)
  const suggest = (token, path = html, css) => page.evaluate(({ path, token, css }) =>
    window.chert.tailwindCompletion(path, token, css), { path, token, css })
  assert.equal(await suggest('bg-red-'), null)
  await writeFile(config, `throw new Error("do not execute config")
export default { prefix: 'tw-', theme: { extend: { colors: { brand: { 500: '#115580' } } } },
plugins: [require('missing-plugin')] } satisfies Config`)
  await page.waitForTimeout(2650)
  await typeAt('<main class="p-1 hover:§"></main>', 'tw-bg-bra')
  await option('tw-bg-brand-500').click()
  await waitText('p-1 hover:tw-bg-brand-500"')
  await writeFile(join(root, 'main.css'), '@import "tailwindcss";\n@import "./tokens.css";')
  await writeFile(theme, '@theme { --color-chert: #1256aa; } @utility chert-card { padding: 1rem; }')
  await page.waitForTimeout(2650)
  await typeAt('<div class="§"></div>', 'ho')
  await option('hover:').click()
  await waitText('class="hover:"')
  await page.keyboard.type('bg-che')
  await option('bg-chert').click()
  await waitText('class="hover:bg-chert"')
  await typeAt('<div class="§"></div>', 'chert-c')
  await option('chert-card').click()
  await waitText('class="chert-card"')
  await writeFile(theme, '@theme { --color-chert: #cd4523; --color-other: #3366ff; }')
  assert.equal((await suggest('bg-chert'))[0].detail, '#cd4523')
  const pick = async (name, content, word) => {
    await tree(name).dblclick()
    await waitText(word)
    await typeAt(content, 'bg-che')
    await option('bg-chert').waitFor()
    // CodeMirror ignores keyboard acceptance for 75 ms after a popup opens.
    await page.waitForTimeout(110)
    await press('Tab')
    await waitText('bg-chert')
    console.log(name, '类名补全与 Tab 接受通过')
  }
  for (const id of ['css', 'vue', 'web']) await installHost(id)
  await pick('screen.vue', '<template><div :class="[ok ? \'§\' : \'hidden\']"/></template>', 'screen')
  await pick('view.tsx', 'const view = <main className="§"/>', 'const view')
  await pick('panel.jsx', 'const panel = <main className={ok ? "§" : ""}/>', 'const panel')
  await pick('panel.css', '.panel { @apply §; }', 'panel')
  await typeAt('@import "tailwindcss";\n@theme { --color-local: #113388; }\n.x { @apply §; }', 'bg-loc')
  await option('bg-local').click()
  await waitText('@apply bg-local;')
  await shot('tailwind-apply')
  assert.equal((await tailwindThreads()).created, 1)
  await page.evaluate(() => window.chert.changeSupport('tailwind', 'disable'))
  for (let i = 0; (await tailwindThreads()).running; i++) {
    assert.ok(i < 40)
    await page.waitForTimeout(100)
  }
  assert.equal(await suggest('bg-chert'), null)
  await page.evaluate(() => window.chert.changeSupport('tailwind', 'uninstall'))
  assert.equal((await inspect('tailwind')).path, undefined)
  console.log('普通工程无候选、v3 静态配置、v4 主题与导入、更新、停用和卸载通过')
}

async function nuxtDashboard(project) {
  const path = join(project, 'app/pages/index.vue')
  const cssPath = join(project, 'app/assets/css/main.css')
  const original = await readFile(path, 'utf8')
  const theme = await readFile(cssPath, 'utf8')
  const color = theme.match(/--color-green-400:\s*([^;]+);/)[1]
  await launch(project, path, 'flex-col flex-1 min-w-0')
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, sourceDirectory)
  await page.evaluate(() => window.chert.changeLanguage('vue', 'offline'))
  await page.evaluate(() => window.chert.changeSupport('vueTypes', 'disable'))
  await page.getByText('Vue 就绪', { exact: true }).waitFor()
  await page.evaluate(() => window.chert.changeLanguage('css', 'offline'))
  await installTailwind()
  const diagnose = text => page.evaluate(async ({ path, text }) =>
    (await window.chert.syncDocument(path, { [path]: text }, [path], {})).items, { path: cssPath, text })
  assert.deepEqual(await diagnose(theme + '\n.badge { @apply bg-green-400; }'), [])
  const negative = await diagnose(theme + '\n.badge { unknown-style: red; }\n@theem {}')
  assert.ok(negative.some(item => item.code === 'unknownProperties'))
  assert.ok(negative.some(item => item.code === 'unknownAtRules'))
  assert.equal((await tailwindThreads()).created, 0)
  console.log('Nuxt 原始 CSS 与 @apply 零误报，错误指令和属性仍有诊断')
  const row = editor.locator('.cm-line').filter({ hasText: 'flex-col flex-1 min-w-0' }).first()
  await row.click()
  await press('End')
  await press('ArrowLeft')
  await press('ArrowLeft')
  await page.keyboard.type(' sm:hover:bg-green-')
  const choice = option('bg-green-400')
  await choice.waitFor()
  assert.ok((await choice.locator('..').innerText()).includes(color))
  await choice.locator('..').locator('.chert-class-swatch').waitFor()
  await shot('tailwind-nuxt')
  await choice.click()
  await waitText('min-w-0 sm:hover:bg-green-400"')
  await shot('tailwind-applied')
  console.log('Nuxt Dashboard，自定义主题与组合变体通过', color, await tailwindThreads())
  if (process.argv.includes('--idle')) {
    const start = Date.now()
    while ((await tailwindThreads()).running) {
      assert.ok(Date.now() - start < 40000)
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    console.log('Tailwind 空闲释放', Date.now() - start, 'ms')
    await press('Control+Space')
    await option('bg-green-400').waitFor()
    assert.equal((await tailwindThreads()).created, 2)
    await press('Escape')
  }
  assert.equal(await readFile(path, 'utf8'), original)
  assert.equal(await readFile(cssPath, 'utf8'), theme)
}

async function runSuite() {
  await launch()
  await install()
  await markup()
  await stylesheet()
  if (process.argv.includes('--real')) await realDocuments()
  if (withVue) await singleFileComponents()
  await lifecycle()
}
try {
  const mica = process.argv.find(value => value.startsWith('--mica='))
  const nuxt = process.argv.find(value => value.startsWith('--nuxt='))
  if (nuxt) await nuxtDashboard(resolve(nuxt.slice(7)))
  else if (process.argv.includes('--tailwind')) await tailwindFixtures()
  else if (mica) await micaProject(resolve(mica.slice(7)))
  else await runSuite()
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
