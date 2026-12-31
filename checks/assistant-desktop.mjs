import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import executablePath from 'electron'
import { fixtureElectron as electron } from './fixture-electron.mjs'
import { AgentLink, agents, executable } from '../dist-shell/agentProtocol.cjs'

const live = process.argv.includes('--live')
const agentLabels = { codex:'Codex', antigravity:'Antigravity', cursor:'Cursor', kimi:'Kimi Code', deepseek:'DeepSeek' }
const temp = await mkdtemp(join(tmpdir(), 'chert-assistant-'))
const root = join(temp, 'SignalLab')
const output = resolve('artifacts/r13/chat')
const file = join(root, 'signal.txt')
const source = 'SignalLab\n\n  signal     channel_id\n  type       uint8_t\n  unit       bit\n'
const prompt = '请用一句简短的中文解释 C 语言 uint8_t 的取值范围和原因。只回复纯文本，无需工具或文件。'
await mkdir(root)
await mkdir(output, { recursive: true })
await writeFile(file, source)
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const records = []
const observer = spawn('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('checks/windows-processes.ps1'), '-Stream',
], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
const rows = createInterface({ input: observer.stdout })[Symbol.asyncIterator]()
const sum = entries => +(entries.reduce((total, item) => total + item.privateWorkingSetBytes, 0) / 1048576).toFixed(2)
async function sample(pid) {
  observer.stdin.write(pid + '\n')
  const items = JSON.parse((await rows.next()).value)
  const cli = items.filter(item => /^(agy|codex|traex)$/i.test(item.name))
  const family = new Set(cli.map(item => item.pid))
  for (let count = -1; count !== family.size;) {
    count = family.size
    for (const item of items) if (family.has(item.parent)) family.add(item.pid)
  }
  return {
    chert: sum(items.filter(item => !family.has(item.pid))), cli: sum(cli),
    tools: sum(items.filter(item => family.has(item.pid) && !cli.includes(item))), total: sum(items),
    pids: [...family], items,
  }
}

const now = () => Math.round(performance.now())
const timer = () => { const start = now(); return () => now() - start }
async function monitor(record, pid, run) {
  record.samples = []
  let done = false
  const sampling = (async () => {
    while (!done) {
      record.samples.push(await sample(pid))
      await wait(120)
    }
  })()
  try { await run() }
  finally { done = true; await sampling }
}
function save(record) {
  records.push(record)
  console.log(record.agent, record.mode, 'connect', record.connect, 'first', record.first, 'close', record.close,
    'steady', [record.steady.chert, record.steady.cli, record.steady.tools, record.steady.total], 'peak', Math.max(...record.samples.map(row => row.total)))
  return writeFile(join(output, 'live.json'), JSON.stringify(records, null, 2))
}
function checkExited(record) {
  const pids = new Set([record.steady, ...record.samples].flatMap(row => row.pids))
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, '仍有助手进程 ' + pid)
}
async function standalone(agent) {
  const record = { agent, mode: 'standalone' }
  let pid, first
  const connecting = timer()
  const link = new AgentLink(agent, root, await executable(agent, [root]), event => {
    if (event.type === 'approval') link.decide(event.token, false)
    if (event.type === 'text') record.first ??= first()
  }, (program, args) => {
    const child = spawn(program, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    pid = child.pid
    return child
  })
  const timeout = setTimeout(() => link.close(), 90000)
  try {
    await link.connect('')
    record.connect = connecting()
    await wait(900)
    record.steady = await sample(pid)
    assert.ok(record.steady.cli > 0)
    await monitor(record, pid, async () => {
      first = timer()
      await link.prompt(prompt)
      assert.match(link.response, /255/)
    })
  } finally {
    const close = timer()
    await link.close()
    record.close = close()
    clearTimeout(timeout)
  }
  await wait(600)
  checkExited(record)
  await save(record)
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function launch(suffix, extra = {}, documentPath = file) {
  const app = await electron.launch({ executablePath, env: { ...env, ...extra }, args: [
    resolve('.'), '--user-data-dir=' + join(temp, 'profile-' + suffix), root, documentPath,
  ] })
  const page = await app.firstWindow()
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setSize(1200, 780)
  })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => console.error('page error', error.message))
  await page.getByLabel('代码编辑区', { exact: true }).waitFor()
  return { app, page }
}
async function open(page, agent) {
  await button(page, 'Chert Agent').click()
  const picker = button(page, '选择模型和强度')
  const setup = button(page,'下一步')
  await picker.or(setup).waitFor()
  if (await setup.count()) {
    const wizard = page.locator('.wizard')
    await wizard.getByRole('button', { name: new RegExp('^'+agentLabels[agent]+' ') }).click()
    await page.screenshot({path:join(output,agent+'-setup.png')})
    if (agent === 'cursor') await page.locator('#assistant-panel').screenshot({path:join(output,'cursor-setup-panel.png')})
    await setup.click()
    const skip = button(page,'跳过，直接使用')
    await skip.or(button(page,'开始使用')).waitFor()
    await page.screenshot({path:join(output,'skill.png')})
    await skip.or(button(page,'开始使用')).click()
  }
  await picker.waitFor()
  assert.equal(await page.locator('#assistant-panel .options, #assistant-panel select').count(), 0)
  await page.locator('#assistant-panel .agent-input[contenteditable=true]').waitFor()
}
async function connect(page, agent) {
  const picker = button(page,'选择模型和强度')
  const current = await picker.getAttribute('data-agent')
  if (!await page.getByRole('dialog',{name:'模型与强度'}).count()) {
    await picker.click()
    if (agent === current) return
  }
  await button(page, '选择 ' + agentLabels[agent]).click()
}
async function captureComposer(page, name) {
  const dock = await page.locator('#assistant-panel .dock').boundingBox()
  const popup = await page.locator('#assistant-panel .popup').first().boundingBox({timeout:1000}).catch(() => null)
  if (popup) assert.ok(popup.y + popup.height <= dock.y, '浮层不得盖住草稿')
  const y = Math.max(0,Math.floor((popup || dock).y - 18))
  await page.screenshot({path:join(output,name+'.png'),clip:{
    x: Math.floor(dock.x-10), y, width:Math.round(dock.width+20), height:Math.floor(dock.y+dock.height-y),
  }})
}

async function checkChatSurface(locator) {
  const colors = await locator.evaluateAll(nodes => {
    const root = document.documentElement
    const dark = root.dataset.theme === 'dark'
    const context = new OffscreenCanvas(1,1).getContext('2d')
    const theme = getComputedStyle(root)
    const expected = (name) => theme.getPropertyValue(name).trim()
    return nodes.map(node => {
      const color = getComputedStyle(node).backgroundColor
      context.fillStyle = color
      context.fillRect(0,0,1,1)
      const [red, green, blue] = context.getImageData(0,0,1,1).data
      const exact = node.id === 'assistant-panel' ? (dark ? '--panel' : '--surface')
        : node.matches('.excerpt') ? '--panel'
        : node.matches('.composer') ? '--canvas'
        : !dark && node.matches('.agent-reference, .attachment') ? '--panel' : ''
      if (exact) return {color, ok: context.fillStyle === expected(exact)}
      return {color, ok: dark ? red < green && green < blue && blue - red <= 26 && blue < 74
        : red >= green && green > blue && red - blue <= 8 && blue >= 210 && red < 240}
    })
  })
  assert.ok(colors.length, String(locator))
  for (const {color,ok} of colors) assert.ok(ok, String(locator)+' '+color)
}

async function checkReferenceAlignment(container) {
  await checkChatSurface(container.locator('.agent-reference'))
  // A Range measures the font box, so it can miss a visibly lower Latin filename beside CJK text.
  const screenshot = await container.screenshot({ caret:'hide' })
  const metrics = await container.evaluate(async (node,bytes) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}))
    const canvas = new OffscreenCanvas(bitmap.width,bitmap.height)
    const context = canvas.getContext('2d')
    context.drawImage(bitmap,0,0)
    bitmap.close()
    const {data,width} = context.getImageData(0,0,canvas.width,canvas.height)
    const bounds = node.getBoundingClientRect()
    const scale = devicePixelRatio
    const dark = document.documentElement.dataset.theme === 'dark'
    function inkCenter(box) {
      const left = Math.round((box.left-bounds.left)*scale)
      const right = Math.round((box.right-bounds.left)*scale)
      const start = Math.floor((box.top-bounds.top)*scale)
      const end = Math.ceil((box.bottom-bounds.top)*scale)
      let top = Infinity, bottom = -Infinity
      for (let y=start; y<end; y++) {
        for (let x=left; x<right; x++) {
          const green = data[(y*width+x)*4+1]
          if (dark ? green > 112 : green < 168) {
            top = Math.min(top,y)
            bottom = y
            break
          }
        }
      }
      return (top+bottom+1)/(2*scale)
    }
    const text = document.createRange()
    text.selectNodeContents([...node.childNodes].find(child=>child.nodeType===Node.TEXT_NODE && child.textContent.trim()))
    const chip = node.querySelector('.agent-reference')
    const box = chip.getBoundingClientRect()
    const label = inkCenter(chip.querySelector('.reference-label').getBoundingClientRect())
    const close = chip.querySelector('[data-action="移除"]')
    return {
      textOffset:label-inkCenter(text.getBoundingClientRect()),
      chipOffset:label-((box.top+box.bottom)/2-bounds.top),
      closeOffset:close ? label-inkCenter(close.getBoundingClientRect()) : 0,
      overflow:node.scrollWidth-node.clientWidth,
    }
  },Array.from(screenshot))
  console.log('引用字形位置', metrics)
  assert.ok(Math.abs(metrics.textOffset) <= 1 && Math.abs(metrics.chipOffset) <= 1 &&
    Math.abs(metrics.closeOffset) <= 1 && metrics.overflow <= 1)
}

async function pastePicture(page) {
  await page.getByLabel('给助手发送消息').evaluate(async input => {
    const canvas = document.createElement('canvas')
    canvas.width=1200
    canvas.height=720
    const context=canvas.getContext('2d')
    context.fillStyle='#101924'
    context.fillRect(0,0,1200,720)
    context.font='bold 28px sans-serif'
    context.fillStyle='#e7f3ff'
    context.fillText('CH 1    /    采样信号',60,74)
    context.font='24px monospace'
    context.fillStyle='#8da5bd'
    context.fillText('500 mV/div      2 ms/div',794,74)
    context.strokeStyle='#27394b'
    for(let x=60;x<=1140;x+=90)context.stroke(new Path2D('M'+x+' 120v480'))
    for(let y=120;y<=600;y+=60)context.stroke(new Path2D('M60 '+y+'h1080'))
    context.lineWidth=4
    context.strokeStyle='#68dbc7'
    context.stroke(new Path2D('M60 480h90l6 -240h174l6 240h264l6 -240h174l6 240h264l6 -240h84'))
    context.fillStyle=context.strokeStyle
    context.fillText('100 Hz     10.00 ms     2.00 V',60,664)
    const picture = await new Promise(resolve=>canvas.toBlob(resolve))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([picture],'波形.png',{type:'image/png'}))
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
  })
  await page.locator('.attachment img').waitFor()
}

async function exercise() {
  const { app, page } = await launch('ui', { PATH: process.env.SystemRoot + '\\System32', LOCALAPPDATA:temp, APPDATA:temp })
  try {
    await button(page, 'Chert Agent').click()
    await button(page, '安装 Antigravity CLI').waitFor()
    const wizard = page.locator('.wizard')
    assert.equal(await wizard.locator('.choice').count(), Object.keys(agents).length)
    assert.deepEqual(await wizard.locator('.choice small').allTextContents(), Array(Object.keys(agents).length).fill('未安装'))
    const sources = await wizard.locator('.choice img.avatar').evaluateAll(async images => {
      await Promise.all(images.map(image => image.decode()))
      return images.map(image => image.currentSrc)
    })
    assert.equal(new Set(sources).size, Object.keys(agents).length)
    assert.ok(sources.every(source => /^(data:image\/(?:svg\+xml|png)|file:)/.test(source)))
    for (const name of ['DeepSeek Harness', 'Kimi Code', 'Cursor', 'TRAE']) {
      await wizard.locator('.choice').filter({ hasText: name }).click()
      await button(wizard, '安装 ' + name + ' CLI').waitFor()
      assert.equal(await button(wizard, '下一步').count(), 0)
      if (name === 'Cursor' || name === 'TRAE') continue
      const dark = name === 'DeepSeek Harness'
      await button(page, '切换主题').click()
      await page.locator('.theme-menu').getByText(dark ? '深色' : '浅色', { exact:true }).click()
      const theme = dark ? 'dark' : 'light'
      await page.locator('html[data-theme=' + theme + ']').waitFor()
      await wizard.locator('.choices').screenshot({ path:join(output, 'agent-icons-' + theme + '.png'), animations:'disabled' })
    }
    await button(wizard,'重新检测').click()
    await page.locator('.choice:not([disabled])').first().waitFor()
    await page.screenshot({path:join(output,'missing.png')})
    assert.equal((await sample(app.process().pid)).cli, 0)
    await button(page,'关闭助手').click()
    await page.evaluate(() => localStorage.setItem('chert.assistant.setup', '1'))
    await open(page, 'codex')
    const panel = page.locator('#assistant-panel')
    const divider = page.getByRole('separator', { name: '调整助手宽度' })
    const start = await panel.boundingBox()
    await divider.press('ArrowLeft')
    assert.ok((await panel.boundingBox()).width > start.width)
    await connect(page,'codex')
    await panel.getByText(/找不到 codex/).waitFor()
    await button(panel,'打开助手设置').waitFor()
    await button(panel,'关闭提示').click()
    assert.equal(await panel.locator('.error').count(),0)
    assert.equal((await sample(app.process().pid)).cli, 0)
    await button(page, '关闭助手').click()
    await button(page, '工作台设置').click()
    await page.locator('#tab-layout').click()
    const toggle = page.locator('#prefs-assistant')
    const created = app.waitForEvent('window')
    await page.evaluate(() => window.chert.newWindow())
    const second = await created
    await button(second, 'Chert Agent').waitFor()
    await toggle.click()
    await button(second, 'Chert Agent').waitFor({ state: 'detached' })
    await button(page, 'Chert Agent').waitFor({ state: 'detached' })
    await assert.rejects(page.evaluate(root => window.chert.assistant({ root, agent: 'codex', action: 'history' }), root))
    await toggle.click()
    await button(second, 'Chert Agent').waitFor()
    await second.close()
    await button(page, '完成').click()
    await button(page, 'Chert Agent').waitFor()
    await assert.rejects(page.evaluate(root => window.chert.assistant({ root, agent: 'codex', action: 'connect' }), temp))
    await open(page, 'antigravity')
    await connect(page,'antigravity')
    await panel.getByText(/找不到 agy/).waitFor()
    await button(page,'添加上下文').click()
    assert.equal(await page.getByLabel('助手工程').count(),0)
    await page.keyboard.press('Escape')
    const other = join(temp,'SecondProject')
    await writeFile(join(root,'reference.h'), 'extern unsigned channel_id;')
    await mkdir(other)
    await app.evaluate(({dialog},path)=>{
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[path]})
    },other)
    await page.locator('nav.menus').getByRole('button',{name:'文件',exact:true}).click()
    await page.getByRole('menuitem',{name:/将文件夹添加到工作区/}).click()
    await electron.trust(page)
    await page.locator('.tree-row').getByText('SecondProject',{exact:true}).waitFor()
    await button(page,'添加上下文').click()
    const target = page.getByLabel('助手工程',{exact:true})
    await target.selectOption(other)
    await button(page,'添加上下文').click()
    assert.equal(await target.inputValue(),other)
    assert.ok(await page.getByRole('button',{name:/当前文件/}).and(panel.locator('.option')).isDisabled())
    await target.selectOption(root)
    await panel.locator('.agent-input[contenteditable=true]').waitFor()
    await page.locator('.cm-content').first().focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Shift+End')
    assert.equal(await page.evaluate(()=>window.getSelection()?.toString()),'SignalLab')
    await button(page,'添加上下文').click()
    await button(page,'编辑器选区').click()
    await button(page,'预览 signal.txt#L1-L1').waitFor()
    await button(page,'移除 signal.txt#L1-L1').click()
    const draft = page.getByLabel('给助手发送消息')
    await draft.fill('检查通道名')
    await button(page,'关闭助手').click()
    await panel.waitFor({ state:'hidden' })
    await page.locator('.cm-content').first().focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Shift+End')
    await page.locator('.cm-content .cm-line').nth(2).click({button:'right',position:{x:50,y:6}})
    await page.getByText('添加到 Chert Agent',{exact:true}).click()
    await button(page,'预览 signal.txt#L3-L3').waitFor()
    const selectLine = async line => {
      await page.locator('main .cm-content').first().focus()
      await page.keyboard.press('Control+Home')
      for (let current=1;current<line;current++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Shift+End')
      await page.locator('main .cm-content .cm-line').nth(line-1).click({button:'right',position:{x:40,y:6}})
      await page.getByText('添加到 Chert Agent',{exact:true}).click()
      await button(page,'预览 signal.txt#L'+line+'-L'+line).waitFor({timeout:2500})
    }
    await page.keyboard.insertText('，核对类型，最后确认单位')
    for (let i=0;i<7;i++) await draft.press('ArrowLeft')
    await selectLine(4)
    await draft.press('Control+End')
    await draft.evaluate(() => {
      const command = document.execCommand.bind(document)
      document.execCommand = (name,...args) => {
        if (name !== 'insertHTML') return command(name,...args)
        delete document.execCommand
        return true
      }
    })
    await selectLine(5)
    await page.keyboard.insertText('。')
    const parts = await draft.evaluate(node=>Array.from(node.childNodes,child=>child.title || child.textContent).filter(Boolean))
    assert.deepEqual(parts,['检查通道名','signal.txt#L3-L3','，核对类型','signal.txt#L4-L4','，最后确认单位','signal.txt#L5-L5','。'])
    await captureComposer(page,'inline-selections')
    await checkReferenceAlignment(draft)
    assert.equal(await panel.locator('.error').count(),0)
    await draft.press('ArrowLeft')
    await draft.press('Backspace')
    await button(page,'预览 signal.txt#L5-L5').waitFor({state:'detached'})
    await button(page,'移除 signal.txt#L4-L4').click()
    await pastePicture(page)
    await button(page,'添加上下文').click()
    const upload = page.waitForEvent('filechooser')
    await button(page,'添加图片或文件…').click()
    await (await upload).setFiles([
      {name:'采样说明.md', mimeType:'text/markdown', buffer:Buffer.from('# 采样说明')},
      {name:'signal.h', mimeType:'text/plain', buffer:Buffer.from('int channel_id;')},
    ])
    await button(page,'移除 signal.h').waitFor()
    await button(page,'移除 signal.h').click()
    await captureComposer(page,'references')
    await button(page,'预览 signal.txt#L3-L3').click()
    assert.match(await panel.locator('.preview pre').textContent(),/channel_id/)
    await button(page,'预览 波形.png').click()
    const viewer = page.getByRole('dialog',{name:'图片预览'})
    await viewer.getByText('1200 × 720').waitFor()
    const layout = await viewer.evaluate(node=>{
      const {width,height}=node.getBoundingClientRect()
      return {width,height,photo:node.querySelector('img').getBoundingClientRect().toJSON(),innerWidth,innerHeight,
        modal:node.matches(':modal'),backdrop:getComputedStyle(node,'::backdrop').backdropFilter}
    })
    const {photo,innerWidth,innerHeight}=layout
    assert.ok(layout.modal && layout.backdrop.includes('blur'),JSON.stringify(layout))
    assert.ok(Math.abs(layout.width-innerWidth)<1 && Math.abs(layout.height-innerHeight)<1,JSON.stringify(layout))
    assert.ok(Math.abs(photo.width/photo.height - 1200/720)<0.01 && photo.width>innerWidth*.72,JSON.stringify(layout))
    assert.ok(photo.top>=0 && photo.bottom<=innerHeight && photo.left>=0 && photo.right<=innerWidth,JSON.stringify(layout))
    await page.mouse.move(10,200)
    await page.screenshot({path:join(output,'image-preview.png'),animations:'disabled'})
    await page.keyboard.press('Escape')
    await viewer.waitFor({state:'detached'})
    await button(page,'预览 波形.png').click()
    await viewer.click({position:{x:14,y:100}})
    await viewer.waitFor({state:'detached'})
    await button(page,'预览 波形.png').click()
    await button(page,'关闭附件预览').click()
    await page.screenshot({path:join(output,'reference-desktop.png')})
    await button(page,'移除 signal.txt#L3-L3').click()
    await draft.fill('结合波形和采样说明，检查通道定义。 @reference')
    await panel.getByRole('option',{name:'reference.h'}).waitFor()
    await draft.press('Enter')
    await button(page,'移除 reference.h').waitFor()
    assert.equal(await draft.textContent(),'结合波形和采样说明，检查通道定义。 ')
    await button(page,'预览 reference.h').click()
    assert.equal(await panel.locator('.preview pre').textContent(),'extern unsigned channel_id;')
    await captureComposer(page,'file-preview')
    await button(page,'移除 reference.h').click()
    assert.equal(await panel.locator('.preview').count(),0)
    await draft.fill('结合波形和采样说明，检查通道定义。')
    await assert.rejects(page.evaluate(({root,path})=>window.chert.assistant({action:'reference',root,path}),{root,path:join(other,'other.h')}))
    await panel.locator('.composer').evaluate(el => {
      const dataTransfer=new DataTransfer()
      dataTransfer.items.add(new File(['signal_id,value'],'data.csv',{type:'text/csv'}))
      el.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}))
    })
    await button(page,'移除 data.csv').waitFor()
    assert.equal(await panel.locator('.attachment').count(),3)
    assert.equal(await page.getByLabel('给助手发送消息').textContent(),'结合波形和采样说明，检查通道定义。')
    assert.equal((await sample(app.process().pid)).cli,0)
    await draft.fill('')
    assert.equal(await button(page,'发送消息').isEnabled(),true)
    console.log('双窗口、缺少 CLI、多工程、右键片段、粘贴图片、拖放、多选上传、@ 文件、预览、单独移除和仅附件可发送通过。')
  } catch (error) {
    await page.screenshot({path:join(output,'reference-error.png')})
    throw error
  } finally { await app.close() }
}

async function typing(page) {
  const editor = page.locator('.cm-content').first()
  await editor.focus()
  await page.keyboard.press('Control+End')
  await page.evaluate(() => {
    const delays = []
    const tasks = []
    const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(entry => entry.duration)))
    observer.observe({ type: 'longtask' })
    const keydown = event => {
      if (event.key !== 'a') return
      const start = performance.now()
      requestAnimationFrame(() => delays.push(performance.now() - start))
    }
    window.addEventListener('keydown', keydown, true)
    window.finishKeys = () => {
      window.removeEventListener('keydown', keydown, true)
      observer.disconnect()
      delays.sort((a, b) => a - b)
      return { keys: delays.length, p95: +delays[Math.ceil(delays.length * .95) - 1].toFixed(2), tasks }
    }
  })
  await page.keyboard.type('a'.repeat(100), { delay: 10 })
  await wait(120)
  const results = await page.evaluate(() => window.finishKeys())
  assert.equal(results.keys, 100)
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(source)
  return results
}

async function desktop(agent) {
  const record = { agent, mode: 'desktop' }
  const { app, page } = await launch(agent)
  const pid = app.process().pid
  const error = page.locator('#assistant-panel .error')
  const confirm = page.getByRole('alertdialog')
  const chat = page.getByLabel('给助手发送消息')
  try {
    if (agent === 'codex') {
      await button(page, '切换主题').click()
      await page.getByRole('menuitemradio', { name: /深色/ }).click()
    }
    record.idleTyping = await typing(page)
    await open(page, agent)
    record.before = await sample(pid)
    assert.equal(record.before.cli, 0)
    const connecting = timer()
    await connect(page,agent)
    await page.locator('.model[data-connected=true]').or(error).waitFor({ timeout: 45000 })
    if (await error.count()) throw Error(await error.textContent())
    assert.equal(await confirm.count(),0)
    record.connect = connecting()
    await wait(900)
    record.steady = await sample(pid)
    assert.ok(record.steady.cli > 0)
    await page.locator('#assistant-panel .agent-input[contenteditable=true]').waitFor()
    const picker = page.getByRole('dialog',{name:'模型与强度'})
    if (!await picker.count()) await button(page, '选择模型和强度').click()
    await picker.locator('.option').first().waitFor()
    assert.ok(await picker.locator('.option').count() > 1)
    assert.equal(await picker.locator('.agents button').count(), Object.keys(agents).length)
    assert.equal(await picker.locator('.option[aria-pressed=true]').count(), 1)
    await page.screenshot({path:join(output,agent+'-models.png')})
    const strength = picker.getByRole('slider',{name:'思考强度'})
    if (await strength.count()) {
      const initial = await strength.inputValue()
      await strength.press(initial === '0' ? 'ArrowRight' : 'ArrowLeft')
      await page.locator('.scale input:enabled').waitFor()
      assert.notEqual(await strength.inputValue(), initial)
      await strength.press(initial === '0' ? 'ArrowLeft' : 'ArrowRight')
      await page.locator('.scale input:enabled').waitFor()
      assert.equal(await strength.inputValue(), initial)
    }
    await picker.getByLabel('搜索模型').fill('no-such-model')
    await picker.getByText('无匹配模型').waitFor()
    await page.keyboard.press('Escape')
    await button(page,'查看使用量').click()
    await page.locator('.quota').first().waitFor({timeout:20000})
    await page.screenshot({path:join(output,agent+'-quota.png')})
    await button(page,'查看使用量').click()
    await chat.fill(prompt)
    await page.evaluate(() => {
      window.chert.onAssistantEvent(event => {
        if (event.type === 'text') window.firstText ??= performance.now() - window.sentAt
      })
      document.querySelector('#assistant-panel .agent-input').addEventListener('keydown', () => { window.sentAt = performance.now() }, { once: true })
    })
    await monitor(record, pid, async () => {
      await chat.press('Enter')
      record.activeTyping = await typing(page)
      await page.locator('#assistant-panel[data-busy=false]').or(error).waitFor({ timeout: 90000 })
      if (await error.count()) throw Error(await error.textContent())
      assert.match(await page.locator('.thread .reply').first().textContent(), /255/)
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.cm-content')), true, '回复时不应抢走编辑焦点')
      record.first = Math.round(await page.evaluate(() => window.firstText))
    })
    await chat.focus()
    await wait(200)
    await page.screenshot({ path: join(output, agent + '.png') })
    await button(page,'查看上下文用量').click()
    const context = page.getByRole('dialog',{name:'上下文用量'})
    console.log(agent, 'context', await context.textContent())
    await page.screenshot({path:join(output,agent+'-context.png')})
    await button(page,'查看上下文用量').click()
    const closing = timer()
    await button(page, '关闭助手').click()
    await page.locator('#assistant-panel').waitFor({ state: 'hidden' })
    record.close = closing()
    await wait(1200)
    record.after = await sample(pid)
    assert.equal(record.after.cli, 0)
    checkExited(record)
    await save(record)
    await open(page, agent)
    await page.locator('.thread .reply').first().waitFor()
    console.log('100 keys, idle and active', record.idleTyping, record.activeTyping)
    assert.equal((await sample(pid)).cli, 0)
    assert.equal(await confirm.count(),0)
    await button(page,'选择模型和强度').click()
    await picker.locator('.option[aria-pressed=true]').waitFor()
    assert.equal(await confirm.count(),0)
    await page.keyboard.press('Escape')
    await chat.fill('上一条问的类型有多少位？只回数字，不使用工具。')
    await button(page, '发送消息').click()
    await page.locator('#assistant-panel[data-busy=false]').or(error).waitFor({ timeout: 90000 })
    if (await error.count()) throw Error(await error.textContent())
    assert.match(await page.locator('.thread .reply').nth(1).textContent(), /8/)
    await page.screenshot({ path: join(output, agent + '-resume.png') })
    await chat.fill('仅回复一个 OK，不使用任何工具。')
    await button(page, '发送消息').click()
    await button(page, '停止回复').click()
    await page.locator('#assistant-panel .agent-input[contenteditable=true]').waitFor()
    await page.locator('#assistant-panel').getByText(/已停止/).first().waitFor()
    await page.evaluate(() => window.chert.enableAssistant(false))
    await page.locator('#assistant-panel').waitFor({ state: 'detached' })
    assert.equal((await sample(pid)).cli, 0)
    console.log(agent, '真实桌面流式对话、关闭后恢复追问、停止、全局回收通过。')
  } catch (failure) {
    await page.screenshot({ path: join(output, agent + '-failure.png') })
    console.error('助手状态', await error.allTextContents(), await page.evaluate(() => [document.activeElement?.tagName,document.activeElement?.className]))
    throw failure
  } finally { await app.close() }
}

async function switchAgents() {
  const {app,page} = await launch('switch')
  const model = button(page,'选择模型和强度')
  const picker = page.getByRole('dialog',{name:'模型与强度'})
  const chat = page.getByLabel('给助手发送消息')
  const confirm = page.getByRole('alertdialog')
  try {
    await open(page, 'antigravity')
    const draft = '检查采样范围，说明边界条件。'
    await chat.fill(draft)
    for (const agent of ['antigravity','codex']) {
      if (agent === 'codex') {
        await button(page, '切换主题').click()
        await page.getByRole('menuitemradio', { name: /深色/ }).click()
      }
      await connect(page,agent)
      const error = page.locator('#assistant-panel .error')
      await picker.locator('.option[aria-pressed=true]').first().or(error).or(confirm).waitFor({timeout:40000})
      assert.equal(await confirm.count(),0,'首次选模型不应显示连接确认框')
      if (await error.count()) throw Error(await error.textContent())
      assert.equal(await model.getAttribute('data-agent'),agent)
      assert.equal(await chat.textContent(), draft)
      assert.equal(await picker.locator('.agents img').count(), Object.keys(agents).length)
      const bounds = await picker.boundingBox()
      assert.ok(bounds.width <= 294 && bounds.height <= 246)
      await page.screenshot({path:join(output,agent+'-models.png')})
      await page.locator('#assistant-panel').screenshot({path:join(output,agent+'-picker-panel.png')})
      await captureComposer(page,agent+'-picker')
      const original = await picker.locator('.option[aria-pressed=true]').first().getAttribute('title')
      const other = picker.locator('.option[aria-pressed=false]').first()
      const target = await other.getAttribute('title')
      await other.click()
      await picker.locator('.option[aria-pressed=true]:enabled').first().waitFor()
      assert.equal(await model.locator('span').textContent(), target)
      await picker.getByRole('button',{name:original,exact:true}).click()
      await picker.locator('.option[aria-pressed=true]:enabled').first().waitFor()
      assert.equal(await model.locator('span').textContent(),original)
      await page.keyboard.press('Escape')
      await button(page,'查看使用量').click()
      await page.locator('.quota').first().waitFor({timeout:20000})
      assert.doesNotMatch(await page.getByRole('dialog',{name:'账户用量'}).innerText(),/快照/)
      await page.screenshot({path:join(output,agent+'-quota.png')})
      await page.locator('#assistant-panel').screenshot({path:join(output,agent+'-usage-panel.png')})
      await captureComposer(page,agent+'-usage')
      await page.keyboard.press('Escape')
      const processes = (await sample(app.process().pid)).items.filter(item=>/^(agy|codex)$/i.test(item.name))
      assert.ok(processes.length && processes.every(item=>item.name.toLowerCase()===(agent==='codex'?'codex':'agy')))
    }
    await button(page,'关闭助手').click()
    await page.locator('#assistant-panel').waitFor({state:'hidden'})
    assert.equal((await sample(app.process().pid)).cli,0)
    await open(page,'codex')
    await model.click()
    await picker.locator('.option[aria-pressed=true]').waitFor()
    await button(page,'选择 Antigravity').click()
    await picker.locator('.option[aria-pressed=true]').waitFor()
    assert.equal(await confirm.count(),0)
    assert.equal(await model.getAttribute('data-agent'),'antigravity')
    assert.equal((await sample(app.process().pid)).cli,0)
    await button(page,'刷新模型').click()
    await page.locator('.model[data-connected=true]').waitFor({ timeout:40000 })
    assert.equal(await confirm.count(),0)
    await picker.waitFor()
    await page.keyboard.press('Escape')
    const permissions = button(page, '权限模式')
    await permissions.click()
    await page.getByRole('dialog',{name:'权限模式'}).getByText('替我批准').waitFor()
    assert.equal(await button(page,'替我批准').getAttribute('aria-pressed'),'true')
    await page.locator('#assistant-panel').screenshot({path:join(output,'permission-panel.png')})
    await captureComposer(page,'permission')
    await button(page,'完全访问').click()
    await confirm.getByText('取消', {exact:true}).click()
    await page.locator('.policy.auto:enabled').waitFor()
    await permissions.click()
    await button(page,'请求批准').click()
    await page.locator('.policy.ask:enabled').waitFor()
    await button(page,'关闭助手').click()
    await page.reload()
    await page.getByLabel('代码编辑区', { exact:true }).waitFor()
    await open(page,'antigravity')
    await page.locator('.policy.ask:enabled').waitFor()
    await model.click()
    await picker.locator('.option[aria-pressed=true]').waitFor()
    await button(page,'选择 Codex').click()
    await page.locator('.policy.auto:enabled').waitFor()
    assert.equal(await confirm.count(),0)
    await button(page,'刷新模型').click()
    await page.locator('.model[data-connected=true]').waitFor({ timeout:40000 })
    assert.equal(await confirm.count(),0)
    console.log('真实双 CLI 模型切换、刷新免重复授权、草稿保留、用量隔离、完全访问取消、按助手记住权限、窗口重载与回收通过。')
  } catch (error) {
    await page.screenshot({path:join(output,'switch-error.png')})
    throw error
  } finally { await app.close() }
}

async function replayEdits() {
  const { TurnActivity } = await import('../dist-shell/assistantActivity.cjs')
  const {app,page} = await launch('sample')
  try {
    await writeFile(join(root,'sensor.c'), 'unsigned scale(unsigned channel) {\n    return channel * 2;\n}\n')
    let payload
    const activity = new TurnActivity(root, state => { payload = state })
    activity.start()
    activity.codex('turn/plan/updated',{plan:[
      {step:'检查调用点和数据范围',status:'completed'},
      {step:'更新采样函数与通道定义',status:'completed'},
    ]})
    activity.codex('turn/diff/updated',{diff:[
      'diff --git a/sensor.c b/sensor.c','--- a/sensor.c','+++ b/sensor.c','@@ -1 +1,3 @@',
      '-unsigned scale(unsigned channel) { return channel; }',
      '+unsigned scale(unsigned channel) {','+    return channel * 2;','+}',
      'diff --git a/signal.txt b/signal.txt','--- a/signal.txt','+++ b/signal.txt','@@ -3 +3 @@',
      '-  signal     id','+  signal     channel_id',
    ].join('\n')})
    activity.codex('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:38420},modelContextWindow:256000}})
    activity.flush()
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
    })
    await app.evaluate(({ipcMain},activity)=>{
      ipcMain.removeHandler('chert:assistant')
      ipcMain.handle('chert:assistant',async ({sender},query)=>{
        const event=data=>sender.send('chert:assistantEvent',{root:query.root,agent:query.agent,...data})
        if (query.action==='reference') return process.getBuiltinModule('node:fs/promises').readFile(query.path)
        if(query.action==='history')return {turns:[],before:0}
        if(query.action==='preferences')return {access:'auto'}
        if(query.action==='disconnect')return
        if(query.action==='catalog')return {models:[{id:'sample',label:'示例模型',efforts:['medium','high']}],model:'sample',effort:'high'}
        if(query.action!=='send' || query.attachments?.[0]?.name!=='signal.txt' || !query.attachments[0].text.includes('channel_id'))throw Error('未收到编辑器内容')
        if (query.attachments.length !== 2 || query.attachments[1].mimeType !== 'image/png' || !query.attachments[1].data.startsWith('iVBOR'))
          throw Error('图片和文件没有同时送达')
        event({type:'ready',version:'示例'})
        event({type:'activity',activity})
        await new Promise(resolve=>setTimeout(resolve,4300))
        const text = '已更新 **采样倍率**，通道名统一为 `channel_id`。\n\n- `sensor.c` 返回输入值的两倍\n- 保留原有类型和单位'
        event({type:'text',text})
        const {changes,...state}=activity
        return {...state,text,connected:true,key:'demo',duration:4300,model:'交互示例'}
      })
    },payload)
    await button(page,'Chert Agent').click()
    assert.equal(await button(page,'选择模型和强度').getAttribute('data-agent'),'codex')
    await button(page,'添加上下文').click()
    await page.getByRole('button',{name:/当前文件.*signal.txt/}).click()
    await pastePicture(page)
    await page.getByLabel('给助手发送消息').fill('采样值改为两倍，同时统一通道名称。')
    await page.getByLabel('给助手发送消息').press('Enter')
    await typing(page)
    await page.locator('article .formatted strong').first().waitFor()
    assert.ok(await page.evaluate(()=>!!document.activeElement?.closest('.cm-content')), '编辑器在回复结束后保持焦点')
    assert.deepEqual(await page.locator('article .question span').allTextContents(),['signal.txt','波形.png'])
    assert.equal(await page.locator('.attachment').count(),0)
    await page.locator('article .message-image').click()
    await page.getByRole('dialog',{name:'图片预览'}).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('article .process-toggle').click()
    await page.locator('.trace summary').click()
    await page.locator('.patch summary').first().click()
    await page.locator('.patch pre').first().waitFor()
    await page.locator('article .files').getByText('+4',{exact:true}).waitFor()
    await page.locator('article .files').getByText('−2',{exact:true}).waitFor()
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1200,840))
    await page.locator('article .files').evaluate(el=>el.scrollIntoView({block:'end'}))
    await page.screenshot({path:join(output,'changes-demo.png')})
    await page.locator('.file button').first().click()
    await page.waitForFunction(()=>document.querySelector('.cm-content')?.textContent.includes('unsigned scale'))
    await button(page,'查看上下文用量').click()
    await page.getByText(/38\.4K.*256K/).first().waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('separator',{name:'调整助手宽度'}).press('Home')
    assert.ok(await page.locator('.dock').evaluate(el=>el.scrollWidth <= el.clientWidth+1))
    await button(page,'选择模型和强度').click()
    await page.locator('.scale').waitFor()
    assert.ok(await page.locator('.popup').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await page.getByLabel('搜索模型').fill('antig')
    await button(page,'切换到 Antigravity').waitFor()
    await page.keyboard.press('Escape')
    await button(page,'添加上下文').click()
    await button(page,'断开连接').click()
    await page.locator('.model[data-connected=false]').waitFor()
    console.log('模拟文件改动、Markdown、附件、编辑器焦点与跳转、上下文、窄面板和断开连接通过。')
  } catch (err) {
    await page.screenshot({path:join(output,'replay-error.png')})
    throw err
  } finally { await app.close() }
}

async function exerciseContext() {
  const diagnostic = join(root, 'gain.c')
  await writeFile(diagnostic, 'int gain = ;\n')
  await writeFile(join(root, 'compile_commands.json'), JSON.stringify([
    { directory:root, file:diagnostic, arguments:['clang', '-c', diagnostic] },
  ]))
  execFileSync('git', ['init','--quiet'], { cwd:root, windowsHide:true })
  execFileSync('git', ['config','--local','core.autocrlf','false'], { cwd:root, windowsHide:true })
  execFileSync('git', ['add','--','signal.txt'], { cwd:root, windowsHide:true })
  await writeFile(file,source.replace('uint8_t','uint16_t'))
  const { app, page } = await launch('context')
  try {
    await page.evaluate(() => {
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
    })
    await page.locator('.tree-row[data-path=' + JSON.stringify(diagnostic) + ']').dblclick()
    await button(page,'问题').click()
    await button(page,'将诊断添加到 Chert Agent').first().click({timeout:35000})
    const chips = page.locator('.agent-input .reference-label')
    await chips.first().waitFor()
    assert.match(await chips.nth(0).textContent(),/诊断 · gain.c:1/)
    await page.keyboard.insertText(' 请解释原因，再核对 ')
    await button(page,'关闭问题面板').click()
    await button(page,'源代码管理').click()
    await button(page,'查看工作区变更差异 signal.txt').click({button:'right'})
    await page.getByRole('menuitem',{name:'将差异添加到 Chert Agent'}).click()
    await chips.nth(1).waitFor()
    assert.match(await chips.nth(1).textContent(),/工作区 · signal.txt/)
    await page.keyboard.insertText(' 和终端结果 ')
    await button(page,'集成终端').click()
    const terminal = page.locator('.terminal-host:visible .xterm-helper-textarea')
    await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('SignalLab>'))
    await terminal.focus()
    await page.keyboard.insertText("Write-Output ('probe-' + 'gain')")
    await page.keyboard.press('Enter')
    const line = page.locator('.terminal-surface:visible .xterm-rows > div').filter({hasText:/^probe-gain$/})
    await line.waitFor()
    const row = await line.boundingBox()
    await page.mouse.click(row.x + 12, row.y + row.height / 2, {clickCount:3})
    await button(page,'将终端选区添加到 Chert Agent').click()
    await chips.nth(2).waitFor()
    assert.match(await chips.nth(2).textContent(),/终端 · PowerShell/)
    await page.keyboard.insertText('。')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1390,828))
    await page.mouse.move(480,100)
    await wait(250)
    assert.equal(await page.locator('#assistant-panel article').count(),0)
    await page.screenshot({path:join(output,'review-context.png')})
    console.log('桌面引用通过 · 实际 clangd 诊断、Git 差异和 PowerShell 选区留在草稿。')
  } catch (error) {
    await page.screenshot({path:join(output,'context-error.png')})
    throw error
  } finally {
    await app.close()
    await writeFile(file,source)
  }
}

async function cursorProcesses(app) {
  return (await sample(app.process().pid)).items.filter(item => /^(node|cursor-agent|agent)$/i.test(item.name))
}

async function closeCursor(app, page, runtime) {
  const elapsed = timer()
  await button(page,'关闭助手').click()
  await page.locator('#assistant-panel').waitFor({state:'hidden',timeout:6000})
  const closed = elapsed()
  const running = child => {
    try { return process.kill(child.pid,0) }
    catch (error) { if (error.code === 'ESRCH') return false; throw error }
  }
  while (runtime.some(running) && elapsed() < 6000) await wait(100)
  assert.deepEqual(runtime.filter(running),[])
  const exited = elapsed()
  // Windows performance counters can still list an exited PID for a sampling interval.
  let remaining = await cursorProcesses(app)
  while (remaining.length && elapsed() < 6000) {
    await wait(200)
    remaining = await cursorProcesses(app)
  }
  assert.deepEqual(remaining,[])
  console.log('Cursor 关闭耗时',closed,'ms，PID 退出',exited,'ms，进程计数归零',elapsed(),'ms')
}

async function checkSpeedLayout(page, name) {
  const picker = page.getByRole('dialog',{ name:'模型与强度' })
  const controls = picker.locator('.model-controls')
  const other = await controls.locator('.modes,.strength').last().boundingBox()
  const fast = await controls.locator('.fast').boundingBox()
  assert.ok(fast.width <= 44 && fast.height >= 22 && fast.x > other.x + other.width)
  assert.ok(Math.abs(fast.y + fast.height / 2 - other.y - other.height / 2) < 1)
  assert.ok(await controls.evaluate(node => node.scrollWidth <= node.clientWidth))
  await page.mouse.move(20,80)
  await picker.screenshot({path:join(output,name+'-menu.png')})
  await captureComposer(page,name)
}

async function cleanCursor() {
  const signedIn = process.argv.includes('--reuse-cursor-login')
  const home = join(temp, 'new-user')
  const profile = join(temp, 'profile-clean')
  const packages = join(profile, 'agent-cli')
  const roaming = join(home, 'Roaming')
  const local = join(home, 'Local')
  const settings = join(home, 'cursor-settings')
  for (const path of [roaming, local, settings]) await mkdir(path, { recursive:true })
  for (const key of Object.keys(env)) {
    if (/^(?:CURSOR|OPENAI|ANTHROPIC|AGENT|NODE_|CODEX|ORCA|GITHUB|XDG_|ELECTRON_RUN_AS_NODE|PATH$)/i.test(key)) delete env[key]
  }
  const isolated = { HOME:home, USERPROFILE:home, APPDATA:roaming, LOCALAPPDATA:local, CURSOR_CONFIG_DIR:settings,
    PATH:[join(env.SystemRoot,'System32'),env.SystemRoot,join(env.SystemRoot,'System32','WindowsPowerShell','v1.0')].join(';') }
  const environment = signedIn ? { PATH:isolated.PATH } : isolated
  const {app,page} = await launch('clean', environment)
  const panel = page.locator('#assistant-panel')
  const shot = name => panel.screenshot({path:join(output,(signedIn ? 'managed-cursor-' : 'clean-cursor-')+name+'.png')})
  const problems = panel.locator('.warning[role=alert], .error').first()
  async function expectControl(control, timeout = 40000) {
    await control.or(problems).first().waitFor({ timeout })
    if (await problems.isVisible()) throw Error(await problems.innerText())
  }
  try {
    await button(page,'Chert Agent').click()
    const wizard = panel.locator('.wizard')
    const cursor = wizard.locator('.choice').filter({hasText:'Cursor'})
    await cursor.click()
    if (!signedIn) assert.match(await cursor.innerText(), /未安装/)
    assert.equal((await cursorProcesses(app)).length,0)
    await shot('empty')
    const install = signedIn ? button(wizard,'改用 Chert 管理').or(button(wizard,'安装 Cursor CLI')) : button(wizard,'安装 Cursor CLI')
    await install.click()
    await expectControl(button(page,'确认安装'))
    await button(page,'确认安装').click()
    await wizard.locator('.transfer').waitFor()
    await shot('install')
    const login = button(wizard,'登录 Cursor')
    await expectControl(login, 300000)
    const state = await page.evaluate(() => window.chert.assistant({action:'setup'}))
    const managed = state.choices.find(item => item.agent === 'cursor')
    assert.ok(managed.managed && managed.path.startsWith(join(packages,'cursor') + '\\'))
    assert.equal(state.choices.filter(item => item.managed).length,1)
    assert.ok(!managed.path.toLowerCase().includes('\\orca\\'))
    await button(wizard,'检查更新').click()
    await expectControl(button(wizard,'已是最新版本'))
    await shot('installed')
    console.log('Cursor installed',managed.version, signedIn ? 'using existing account' : 'in clean profile, no external runtime')
    const status = () => {
      try {
        const result = execFileSync(managed.launch.program,[...managed.launch.args,'status'], {
          env:{...env,...environment,NO_OPEN_BROWSER:'1'},cwd:home,windowsHide:true,encoding:'utf8',
          timeout:20000,stdio:['ignore','pipe','pipe'],
        })
        return /logged in|authenticated as/i.test(result) && !/not logged in|not authenticated/i.test(result)
      } catch (error) {
        if (error.status !== 1) throw Error('Cursor status unavailable')
        return false
      }
    }
    const prior = status()
    console.log('Cursor signed in before login?', prior)
    if (signedIn) {
      assert.equal(prior,true,'This test requires an existing signed-in Cursor account')
      await button(wizard,'使用已有登录').click()
    } else {
      assert.equal(prior,false,'Isolated profile unexpectedly has access to credentials')
      await login.click()
      await expectControl(wizard.getByText('等待浏览器授权…'))
      console.log('Awaiting browser approval')
      await shot('login')
      await expectControl(button(wizard,'已登录'),13 * 60 * 1000)
      await shot('authorized')
      await button(wizard,'下一步').click()
    }
    await button(wizard,'跳过，直接使用').or(button(wizard,'开始使用')).click()
    const input = page.getByLabel('给助手发送消息')
    assert.equal(await button(page,'选择模型和强度').getAttribute('data-agent'),'cursor')
    await input.fill('只用一句中文说明 C 语言 uint8_t 的取值范围和原因。不要读取文件或使用工具。')
    await button(page,'发送消息').click()
    await button(page,'信任并继续').click()
    const response = panel.locator('.thread .reply').last()
    await expectControl(response,120000)
    await page.locator('#assistant-panel[data-busy=false]').waitFor({timeout:90000})
    const reply = await response.innerText()
    assert.match(reply,/255/)
    assert.equal(await problems.count(),0)
    await shot('reply')
    const runtime = await cursorProcesses(app)
    assert.ok(runtime.length > 0)
    await button(page,'关闭助手').click()
    const start = now()
    while ((await cursorProcesses(app)).length && now() - start < 12000) await wait(200)
    assert.equal((await cursorProcesses(app)).length,0)
    console.log('Cursor live reply', reply.slice(0,140), 'cleanup ms', now()-start)
  } catch (error) {
    await shot('failure').catch(() => {})
    throw error
  } finally { await app.close() }
}

async function cursorCatalog(app, page, testSpeed = false) {
  const picker = page.getByRole('dialog',{ name:'模型与强度' })
  const input = page.getByLabel('给助手发送消息')
  const error = page.locator('#assistant-panel .error-message')
  const trust = page.getByRole('alertdialog')
  const shot = name => page.screenshot({path:join(output,'cursor-live-'+name+'.png')})
  assert.equal((await cursorProcesses(app)).length,0)
  await input.fill('检查传感器的校准值。')
  await button(page,'选择模型和强度').click()
  await trust.waitFor()
  await shot('trust')
  await button(trust,'取消').click()
  await page.locator('#assistant-panel[data-busy=false]').waitFor()
  assert.equal(await error.count(),0)
  assert.equal(await input.textContent(),'检查传感器的校准值。')
  assert.equal((await cursorProcesses(app)).length,0)
  await page.keyboard.press('Escape')
  if (await picker.count()) await button(page,'选择模型和强度').click()
  await button(page,'发送消息').click()
  await button(trust,'取消').click()
  await page.locator('#assistant-panel[data-busy=false]').waitFor()
  assert.equal(await error.count(),0)
  assert.equal(await input.textContent(),'检查传感器的校准值。')
  assert.equal((await cursorProcesses(app)).length,0)
  await button(page,'选择模型和强度').click()
  await button(trust,'信任并继续').click()
  const active = picker.locator('.catalog .option[aria-pressed=true]:enabled').first()
  await page.locator('.model[data-connected=true]:enabled').or(error).waitFor({timeout:50000})
  if (!await picker.count() && !await error.count()) await button(page,'选择模型和强度').click()
  await active.or(error).waitFor()
  if (await error.count()) throw Error(await error.innerText())
  assert.equal(await picker.locator('.agents button').count(), Object.keys(agents).length)
  assert.equal(await button(page,'查看使用量').count(),1)
  assert.equal(await button(page,'选择工作模式').count(),1)
  const original = await active.getAttribute('title')
  const chooseModel = async (pattern, name) => {
    const option = picker.locator('.catalog .option').filter({hasText:pattern}).first()
    const target = await option.getAttribute('title')
    await option.click()
    await active.waitFor()
    assert.equal(await active.getAttribute('title'),target)
    const speed = button(picker,'Fast')
    const start = await speed.getAttribute('aria-pressed') === 'true'
    const toggle = async fast => {
      await speed.click()
      await picker.locator('.fast[aria-pressed='+fast+']:enabled').waitFor()
      assert.equal(await page.locator('.model .fast-on').count(),Number(fast))
    }
    if (!start) await toggle(true)
    await checkSpeedLayout(page,name)
    const strength = picker.locator('.scale input')
    if (await strength.count()) {
      const initial = await strength.inputValue()
      await strength.press(initial === '0' ? 'ArrowRight' : 'ArrowLeft')
      await active.waitFor()
      assert.notEqual(await strength.inputValue(),initial)
      assert.equal(await speed.getAttribute('aria-pressed'),'true')
      await strength.press(initial === '0' ? 'ArrowLeft' : 'ArrowRight')
      await active.waitFor()
      assert.equal(await strength.inputValue(),initial)
    }
    await toggle(false)
    if (start) await toggle(true)
    return target
  }
  if (testSpeed) {
    const composer = await chooseModel(/^Composer 2\.5$/i,'cursor-composer-fast')
    const gpt = await chooseModel(/^GPT-6\.3 Astra$/i,'cursor-fast')
    await picker.getByRole('button',{name:original,exact:true}).first().click()
    await active.waitFor()
    assert.equal(await active.getAttribute('title'),original)
    console.log('Cursor Fast 实测',original,'→',composer,'→',gpt,'→',original)
  }
  if (original === 'Auto') {
    assert.equal(await picker.locator('.strength').count(),0)
    assert.equal(await page.locator('.model .fast-on').count(),0)
  }
  const choose = async label => {
    const choice = button(picker,label)
    await choice.click()
    await picker.locator('.modes [aria-pressed=true]:enabled').filter({hasText:label}).waitFor()
  }
  await choose('Plan')
  await choose('Ask')
  await choose('Agent')
  await picker.locator('.catalog .list').evaluate(list => {list.scrollTop=0})
  await shot('models')
  await page.locator('#assistant-panel').screenshot({path:join(output,'cursor-live-panel.png')})
  const runtime = await cursorProcesses(app)
  assert.ok(runtime.length)
  console.log('Cursor 目录与模式通过',await picker.locator('.catalog .option').count(),original,'运行进程',runtime.map(item=>[item.name,item.pid]),'MiB',sum(runtime))
  await page.keyboard.press('Escape')
  await input.fill('')
  return runtime
}

async function resumeCursor(app, page) {
  await open(page,'cursor')
  const panel = page.locator('#assistant-panel')
  await button(page,'历史会话').click()
  const previous = panel.locator('#agent-history .entry .open').filter({hasText:'Cursor'})
  await previous.click()
  await panel.locator('.thread .reply').first().waitFor()
  assert.equal((await cursorProcesses(app)).length,0)
  const input = page.getByLabel('给助手发送消息')
  const idle = page.locator('#assistant-panel[data-busy=false]')
  await input.fill('上次我让你把哪个宏改到了什么值？只回复宏名称和值，不读取文件，不用工具。')
  await button(page,'发送消息').click()
  await idle.or(page.getByRole('alertdialog')).waitFor({timeout:90000})
  assert.equal(await page.getByRole('alertdialog').count(),0)
  const issue = panel.locator('.error-message')
  if (await issue.count()) throw Error(await issue.innerText())
  assert.match(await panel.locator('.thread .reply').last().innerText(), /SENSOR_GAIN[^\d]*4/)
  await panel.screenshot({path:join(output,'cursor-live-resume.png')})
  const runtime = await cursorProcesses(app)
  assert.ok(runtime.length)
  await input.fill('只回一句中文问候，不使用工具。')
  await button(page,'发送消息').click()
  await button(page,'停止回复').click()
  await idle.waitFor()
  await panel.getByText(/已停止/).first().waitFor()
  await closeCursor(app,page,runtime)
  console.log('Cursor 历史读取、跨进程恢复、追问、停止与二次回收通过')
}

async function liveModels() {
  const {app,page} = await launch('live-models')
  try {
    await open(page,'cursor')
    const runtime = await cursorCatalog(app,page,true)
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('深色',{exact:true}).click()
    await page.getByRole('separator',{name:'调整助手宽度'}).press('Home')
    await button(page,'选择模型和强度').click()
    const catalog = page.getByRole('dialog',{ name:'模型与强度' })
    const original = await catalog.locator('.option[aria-pressed=true]').first().getAttribute('title')
    for (const [pattern,name] of [[/^Composer 2\.5$/i,'cursor-composer-narrow'],[/^GPT-6\.3 Astra$/i,'cursor-gpt-narrow']]) {
      await catalog.locator('.option').filter({hasText:pattern}).first().click()
      await catalog.locator('.fast:enabled').waitFor()
      await checkSpeedLayout(page,name)
    }
    await button(catalog,original).click()
    await catalog.locator('.option[aria-pressed=true]:enabled').waitFor()
    await page.keyboard.press('Escape')
    await closeCursor(app,page,runtime)
    await open(page,'cursor')
    await page.getByRole('separator',{name:'调整助手宽度'}).press('End')
    await connect(page,'codex')
    const panel = page.locator('#assistant-panel')
    const picker = page.getByRole('dialog',{name:'模型与强度'})
    const toggle = button(picker,'Fast')
    const issue = panel.locator('.error-message')
    await toggle.or(issue).waitFor({timeout:40000})
    if (await issue.count()) throw Error(await issue.innerText())
    const start = await toggle.getAttribute('aria-pressed') === 'true'
    const change = async fast => {
      await toggle.click()
      await picker.locator('.fast[aria-pressed='+fast+']:enabled').waitFor()
      assert.equal(await panel.locator('.model .fast-on').count(),Number(fast))
    }
    if (!start) await change(true)
    await checkSpeedLayout(page,'codex-fast')
    await change(false)
    if (start) await change(true)
    await page.keyboard.press('Escape')
    await button(page,'关闭助手').click()
    await panel.waitFor({state:'hidden'})
    console.log('真实模型列表、Cursor Fast 状态及 Codex Fast 切换通过，未发消息')
  } catch (error) {
    await page.screenshot({path:join(output,'models-failure.png')})
    throw error
  } finally { await app.close() }
}

async function liveReview(agent) {
  if (!['codex','antigravity','cursor'].includes(agent)) throw Error('Specify an assistant for --live-review')
  const code = join(root, 'sensor.c')
  const header = join(root, 'sensor.h')
  const original = [
    '#include "sensor.h"', '', '/* Bench calibration */', 'static const int offset = 12;', '',
    'int read_sensor(int raw)', '{', '    int sample = raw - offset;', '    return sample * 2;', '}', '',
  ].join('\n')
  const settings = '#pragma once\n#define SENSOR_GAIN 2\n'
  const edited = original.replace('sample * 2;', 'sample * SENSOR_GAIN;')
  const git = (...args) => execFileSync('git', ['-c','core.autocrlf=false',...args], { cwd:root, windowsHide:true, encoding:'utf8' })
  git('init','--quiet')
  await writeFile(header,settings)
  await writeFile(code,original.replace('offset = 12','offset = 8'))
  git('add','--','sensor.c','sensor.h')
  const staged = git('show',':sensor.c')
  await writeFile(code, original)
  const {app,page} = await launch('live-review-'+agent)
  const errors = []
  const shot = name => page.screenshot({path:join(output,agent+'-live-'+name+'.png')})
  page.on('pageerror', error => errors.push(error.message))
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1390,828))
    await page.evaluate(async ({agent,code,header}) => {
      for (const path of [code,header]) await window.chert.open(path)
      if (agent !== 'cursor') localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant',agent)
    },{agent,code,header})
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText(agent === 'antigravity' ? '深色':'浅色',{exact:true}).click()
    await open(page,agent)
    const runtime = agent === 'cursor' ? await cursorCatalog(app,page) : []
    const chat = page.getByLabel('给助手发送消息')
    await chat.fill('只用内置文件编辑工具修改两个现有文件。在 sensor.h 把 SENSOR_GAIN 的值从 2 改为 4，sensor.c 把 return sample * 2; 改成 return sample * SENSOR_GAIN;。保留我的偏移量和其他内容，不执行命令。完成后简短说明。')
    await button(page,'发送消息').click()
    const idle = page.locator('#assistant-panel[data-busy=false]')
    await idle.or(page.locator('.permission')).waitFor({timeout:150000})
    if (await page.locator('.permission').count()) {
      console.log('Approval type', (await page.locator('.permission pre').innerText()).slice(0,180))
      throw Error('Manual permission requested, no automatic approval')
    }
    const issue = page.locator('#assistant-panel .error-message')
    if (await issue.count()) throw Error(await issue.innerText())
    const updated = await readFile(code,'utf8')
    const newHeader = await readFile(header,'utf8')
    assert.equal(updated.replaceAll('\r\n','\n'),edited)
    assert.equal(newHeader.replaceAll('\r\n','\n'),settings.replace('GAIN 2','GAIN 4'))
    const review = page.locator('.agent-review')
    const undo = button(review,'撤销修改')
    const confirm = page.getByRole('alertdialog').getByText('撤销修改',{exact:true})
    for (const path of ['sensor.c','sensor.h']) {
      await button(page,'审阅变更 '+path).click()
      await review.getByText(path,{exact:true}).first().waitFor()
      await review.locator('.cm-merge-b .cm-line').first().waitFor()
      await wait(400)
      assert.ok(await undo.isEnabled(),path+' not verified')
      if (path === 'sensor.c') {
        await shot('review')
        await undo.click()
        await confirm.click()
        await review.getByText('已撤销').waitFor()
        assert.equal(await readFile(code,'utf8'),original)
        assert.equal(await readFile(header,'utf8'),newHeader)
        assert.equal(git('show',':sensor.c'),staged)
        console.log(agent,'撤销通过，用户工作区偏移量 12、暂存版本 8 和另一文件均保留')
      } else {
        await undo.click()
        const userEdit = newHeader.replace('GAIN 4','GAIN 9')
        await writeFile(header,userEdit)
        await confirm.click()
        await button(review,'对照当前').click()
        await review.locator('.cm-merge-b').getByText(/SENSOR_GAIN 9/).waitFor()
        assert.ok(await undo.isDisabled())
        assert.equal(await readFile(header,'utf8'),userEdit)
        assert.equal(git('show',':sensor.h'),settings)
        await page.locator('.notification-toast').first().waitFor({state:'hidden'})
        await shot('protected')
      }
    }
    if (agent === 'cursor') {
      await closeCursor(app,page,runtime)
      await resumeCursor(app,page)
    } else {
      await button(page,'关闭助手').click()
      await page.locator('#assistant-panel').waitFor({state:'hidden'})
      await wait(1500)
      assert.equal((await sample(app.process().pid)).cli,0)
    }
    assert.deepEqual(errors,[])
    console.log(agent,'实机双文件审阅、确认期间同一行改动保护、关闭回收通过')
  } catch(error) {
    await shot('failure')
    console.log('review state',await page.locator('.agent-review header,.agent-review .notice,.thread .changes,.error-message').allTextContents())
    throw error
  } finally { await app.close() }
}

async function exerciseReferences() {
  const settings = join(root,'sampling.ini')
  const initial = 'period_ms = 10\nretry_count = 3'
  await writeFile(settings,initial)
  const errors = []
  let app, page, panel, chat
  const start = async () => {
    ;({ app,page } = await launch('references',{},settings))
    page.on('pageerror',error => errors.push(error.message))
    await app.evaluate(({ipcMain},settings)=>{
      ipcMain.removeHandler('chert:assistant')
      globalThis.sent = []
      globalThis.reads = 0
      ipcMain.handle('chert:assistant',async (_,query)=>{
        if (query.action === 'reference' && query.path === settings) {
          globalThis.reads++
          return process.getBuiltinModule('node:fs/promises').readFile(settings)
        }
        if (query.action === 'preferences') return {access:'auto'}
        if (query.action === 'sessions') return query.agent === 'codex' ? [{key:'one',title:'采样参数检查',count:1}] : []
        if (query.action === 'history') return {session:'one',before:0,title:'采样参数检查',turns:[
          {key:'initial',session:'one',agent:'codex',model:'模拟会话',input:'检查采样配置。',text:'采样周期为 **10 ms**，最多重试 **3 次**。'},
        ]}
        if (query.action === 'disconnect') return
        if (query.action === 'send') {
          const id = globalThis.sent.push(query)
          if (query.input === '检查重试次数') await new Promise(resolve=>{globalThis.release=resolve})
          return {agent:'codex',session:'one',key:'turn-'+id,model:'模拟会话',text:'已核对。',connected:false}
        }
        throw Error('unexpected mock action '+query.action)
      })
    },settings)
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','408')
    })
    await open(page,'codex')
    panel = page.locator('#assistant-panel')
    chat = page.getByLabel('给助手发送消息',{exact:true})
  }
  const close = async () => {
    const exited = app.waitForEvent('close',{timeout:8000})
    await button(page,'关闭窗口').click()
    await exited
    app = null
  }
  const attach = async () => {
    await button(page,'添加上下文').click()
    await page.getByRole('button',{name:/当前文件.*sampling.ini/}).click()
    await panel.locator('.attachment').first().waitFor()
  }
  const edit = async (text,save=false) => {
    const editor = page.locator('main .cm-content').first()
    await editor.focus()
    await editor.press('Control+a')
    await page.keyboard.insertText(text)
    if (save) {
      await page.keyboard.press('Control+s')
      for (let i=0;i<80 && (await readFile(settings,'utf8'))!==text;i++) await wait(50)
      assert.equal(await readFile(settings,'utf8'),text)
    }
  }
  const sent = () => app.evaluate(()=>globalThis.sent)
  const ask = async text => { await chat.fill(text); await chat.press('Enter') }
  const shot = async name => {
    await page.mouse.move(120,130)
    await panel.screenshot({path:join(output,'r13e-'+name+'.png'),animations:'disabled',caret:'hide'})
  }
  try {
    await start()
    await attach()
    await edit(initial.replace('10','20'),true)
    await ask('核对采样周期，确认是否需要同步修改超时值。')
    const diff = panel.getByLabel('引用差异')
    await diff.waitFor()
    assert.match(await diff.innerText(),/-period_ms = 10[\s\S]*\+period_ms = 20/)
    assert.equal((await sent()).length,0)
    await shot('references')
    await button(page,'取消发送').click()
    assert.match(await chat.innerText(),/核对采样周期/)
    await chat.press('Enter')
    await button(page,'更新并发送').click()
    await panel.getByText('已核对。',{exact:true}).first().waitFor()
    assert.equal((await sent())[0].attachments[0].text,initial.replace('10','20'))
    assert.equal((await sent())[0].attachments[0].source,undefined)
    await ask('检查重试次数')
    await panel.getByLabel('正在回复').waitFor()
    await attach()
    await ask('检查当前周期')
    await button(page,'暂停队列').waitFor()
    await edit(initial.replace('10','30'))
    await chat.fill('另一条尚未发送的消息')
    await app.evaluate(()=>globalThis.release())
    await diff.waitFor()
    assert.match(await diff.innerText(),/\+period_ms = 30/)
    assert.equal((await sent()).length,2)
    await shot('queued-reference')
    await button(page,'保留原文发送').click()
    await panel.getByText('已核对。',{exact:true}).nth(2).waitFor()
    assert.equal((await sent())[2].attachments[0].text,initial.replace('10','20'))
    assert.equal(await chat.innerText(),'另一条尚未发送的消息')
    await chat.fill('只核对这段配置。')
    const editor = page.locator('main .cm-content').first()
    await editor.press('Control+Home')
    await editor.press('Shift+End')
    await button(page,'添加上下文').click()
    await button(panel,'编辑器选区').click()
    await chat.locator('.agent-reference').waitFor()
    await edit(initial.replace('10','40'))
    await chat.press('Enter')
    await diff.waitFor()
    assert.match(await diff.innerText(),/period_ms = 40/)
    assert.doesNotMatch(await diff.innerText(),/retry_count/)
    await shot('selection')
    await button(page,'更新并发送').click()
    await panel.getByText('已核对。',{exact:true}).nth(3).waitFor()
    assert.equal((await sent())[3].attachments[0].text,'period_ms = 40')
    await chat.fill('对照 @sampling.ini')
    await panel.locator('.files .option').filter({hasText:'sampling.ini'}).first().click()
    await panel.locator('.attachment').waitFor()
    await edit(initial.replace('10','50'))
    await chat.press('Enter')
    await diff.waitFor()
    assert.match(await diff.innerText(),/period_ms = 50/)
    await edit(initial.replace('10','60'))
    await button(page,'更新并发送').click()
    await panel.getByLabel('引用差异').filter({hasText:'period_ms = 60'}).waitFor()
    assert.equal((await sent()).length,4)
    await button(page,'更新并发送').click()
    await panel.getByText('已核对。',{exact:true}).nth(4).waitFor()
    assert.equal((await sent())[4].attachments[0].text,initial.replace('10','60'))
    await chat.fill('再检查一下边界条件。')
    await edit(initial,true)
    await button(page,'新建对话').click()
    await panel.locator('.empty').waitFor()
    await chat.fill('按最新配置检查超时和重试条件。')
    await attach()
    await pastePicture(page)
    const directory = await app.evaluate(({app})=>app.getPath('userData'))
    await close()
    const folder = join(directory,'sessions')
    const records = (await readdir(folder)).filter(name=>name.endsWith('.json'))
    assert.equal(records.length,1)
    const drafts = JSON.parse(await readFile(join(folder,records[0]),'utf8')).snapshot.assistantDrafts
    assert.equal(drafts.length,2)
    console.log('两份草稿含文件与图片名称，窗口记录中占',Buffer.byteLength(JSON.stringify(drafts)),'字节。')
    assert.doesNotMatch(JSON.stringify(drafts),/iVBOR|image\/png|period_ms|retry_count|助手回复|采样周期为/)
    assert.deepEqual(drafts.find(item=>item.unsent).missing,['sampling.ini','波形.png'])
    await start()
    assert.equal(await chat.innerText(),'按最新配置检查超时和重试条件。')
    await panel.getByText(/待重新添加/).waitFor()
    await shot('draft')
    assert.equal(await app.evaluate(()=>globalThis.reads),0)
    await chat.press('Enter')
    await panel.getByText(/草稿中的引用/).waitFor()
    assert.equal((await sent()).length,0)
    await button(page,'仅用文字').click()
    await button(page,'历史会话').click()
    await panel.locator('#agent-history .open').filter({hasText:'采样参数检查'}).click()
    await panel.getByText(/最多重试/).waitFor()
    assert.equal(await chat.innerText(),'再检查一下边界条件。')
    assert.equal((await sent()).length,0)
    assert.deepEqual(errors,[])
    console.log('引用验证通过 · 保存后变更、未保存编辑、出队复核、更新或保留、关闭重启、两份草稿隔离、附件不落盘且不自动读取或发送。')
  } catch(error) {
    if (page && !page.isClosed()) await page.screenshot({path:join(output,'r13e-reference-error.png')})
    throw error
  } finally { if (app) await app.close() }
}

async function exerciseReview(interrupted = false) {
  const notes = join(root, 'notes.txt')
  const manual = join(root, 'manual.txt')
  await writeFile(notes, 'before the task')
  await writeFile(manual, 'original')
  const code = join(root, 'sensor.c')
  const header = join(root, 'sensor.h')
  const original = [
    '#include "sensor.h"', '', '/* Bench calibration. */',
    'static const int offset = 12;', '', 'int read_sensor(int raw)', '{',
    '    int value = raw - offset;', '    return value * 2;', '}', '',
    'int sensor_ready(int raw)', '{', '    return raw >= offset;', '}', '',
  ].join('\r\n')
  const updated = original.replace('    return value * 2;', '    if (value < 0) {\r\n        return 0;\r\n    }\r\n    return value * SENSOR_GAIN;')
  const settings = '#pragma once\n#define SENSOR_GAIN 2\n'
  const helper = join(temp, process.platform === 'win32' ? 'codex.exe' : 'codex')
  await writeFile(helper, '')
  await writeFile(code, original)
  await writeFile(header, settings)
  const { app, page } = await launch(interrupted ? 'review-stop' : 'review')
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await app.evaluate(({ BrowserWindow }, { root, helper, code, updated, header, file, source, interrupted, notes }) => {
      BrowserWindow.getAllWindows()[0].setSize(1390, 828)
      const paths = process.getBuiltinModule('node:path')
      process.env.PATH = paths.dirname(helper) + paths.delimiter + process.env.PATH
      const processApi = process.getBuiltinModule('node:child_process')
      const { PassThrough } = process.getBuiltinModule('node:stream')
      const { EventEmitter } = process.getBuiltinModule('node:events')
      const disk = process.getBuiltinModule('node:fs')
      const spawn = processApi.spawn
      processApi.spawn = function (command, ...args) {
        if (command !== helper) {
          if (/codex(?:\.exe)?$/i.test(command)) throw Error('Unexpected CLI')
          return spawn.call(this, command, ...args)
        }
        const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough() })
        const send = value => child.stdout.write(JSON.stringify(value) + '\n')
        const event = (method, data) => send({method,params:{threadId:'review',turnId:'calibrate',...data}})
        child.stdin.on('end', () => child.emit('close',0))
        child.stdin.on('data', chunk => {
          const { id, method } = JSON.parse(chunk)
          const reply = result => send({ id, result })
          if (method === 'initialize') reply({})
          if (method === 'account/read') reply({account:{type:'chatgpt'}})
          if (method === 'thread/start') reply({thread:{id:'review'},cwd:root,approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:{type:'workspaceWrite'},model:'模拟会话'})
          if (method === 'model/list') reply({data:[{model:'模拟会话',inputModalities:['text'],defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]})
          if (method === 'account/rateLimits/read') reply({rateLimits:{}})
          if (method === 'turn/start') {
            reply({turn:{id:'calibrate'}})
            if (!interrupted) {
              disk.writeFileSync(notes,'external update')
              disk.writeFileSync(paths.join(root,'untracked.txt'),'no baseline')
            }
            disk.writeFileSync(code,updated)
            disk.writeFileSync(header,'#pragma once\n#define SENSOR_GAIN 4\n')
            disk.writeFileSync(file,source.replace('channel_id','channel'))
            event('item/completed',{item:{type:'fileChange',id:'calibration-edit',status:'completed',changes:[
              {path:code,kind:{type:'update'},diff:'@@ -8,3 +8,6 @@\n     int value = raw - offset;\n-    return value * 2;\n+    if (value < 0) {\n+        return 0;\n+    }\n+    return value * SENSOR_GAIN;\n }\n'},
              {path:header,kind:{type:'update'},diff:'@@ -2 +2 @@\n-#define SENSOR_GAIN 2\n+#define SENSOR_GAIN 4\n'},
              {path:file,kind:{type:'update'},diff:'@@ -3 +3 @@\n-  signal     channel_id\n+  signal     channel\n'},
            ]}})
            event('item/completed',{item:{type:'agentMessage',id:'response',text:'已将负采样值限制为 **0**，并把倍率移到头文件。\n\n保留了你在传感器文件里设置的校准偏移量。'}})
            if (interrupted) globalThis.interruptReview = () => event('error',{willRetry:false,error:{message:'模拟中断'}})
            else globalThis.completeReview = () => event('turn/completed',{turn:{id:'calibrate',status:'completed'}})
          }
        })
        return child
      }
    }, { root, helper, code, updated, header, file, source, interrupted, notes })
    await page.evaluate(async paths => {
      for (const path of paths) await window.chert.open(path)
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
    }, [code, header, notes, manual])
    await open(page,'codex')
    const input = page.getByLabel('给助手发送消息')
    await input.fill('处理负采样值，把倍率改成可配置的参数。保留我调好的偏移量。')
    await input.press('Enter')
    await page.locator('#assistant-panel .reply').getByText(/保留了你/).first().waitFor()
    if (interrupted) {
      await input.fill('再检查一下边界值。')
      await input.press('Enter')
      await button(page,'暂停队列').waitFor()
      await app.evaluate(() => globalThis.interruptReview())
      await button(page,'继续发送').waitFor()
      await page.locator('#assistant-panel .interrupted').waitFor()
      assert.equal(await page.locator('#assistant-panel article').count(),1)
    } else {
      await page.evaluate(async path => {
        const { version } = await window.chert.open(path)
        await window.chert.save(path,'user edit',version)
      }, manual)
      await app.evaluate(() => globalThis.completeReview())
      await page.locator('#assistant-panel .other-changes summary').waitFor()
      const changes = page.locator('#assistant-panel .files')
      assert.equal(await changes.locator('.file-row').count(),3)
      assert.doesNotMatch(await changes.innerText(),/notes|manual|untracked/)
    }
    await button(page,'审阅变更 sensor.c').click()
    const review = page.locator('.agent-review')
    const next = button(review, '下一个文件')
    const undo = button(review, '撤销修改')
    await review.locator('.cm-merge-b').getByText(/SENSOR_GAIN/).first().waitFor()
    if (interrupted) {
      await page.screenshot({path:join(output,'r13e-interruption.png'),animations:'disabled'})
      await button(page,'撤回到输入框').click()
      assert.equal(await input.innerText(),'再检查一下边界值。')
      await input.fill('')
    }
    assert.ok(await undo.isEnabled())
    assert.equal(await review.locator('.cm-content[contenteditable=true]').count(),0)
    await review.locator('.cm-merge-a .cpp-syntax-token').first().waitFor()
    await review.locator('.cm-merge-b .cpp-syntax-token').first().waitFor()
    const theme = async name => {
      await button(page, '切换主题').click()
      await page.locator('.theme-menu').getByText(name, { exact:true }).click()
      await wait(250)
    }
    if (!interrupted) {
      await theme('浅色')
      await page.locator('.notification-toast').first().waitFor({state:'hidden'})
      await page.screenshot({path:join(output,'review-light.png')})
    }
    await theme('深色')
    await page.screenshot({path:join(output,interrupted ? 'r13e-interruption-dark.png' : 'review-dark.png')})
    await undo.click()
    await page.getByRole('alertdialog').getByText('取消',{exact:true}).click()
    assert.equal(await readFile(code,'utf8'),updated)
    await undo.click()
    await page.getByRole('alertdialog').getByText('撤销修改',{exact:true}).click()
    await review.getByText('已撤销').waitFor()
    assert.deepEqual(await readFile(code),Buffer.from(original))
    assert.equal(await readFile(header,'utf8'),'#pragma once\n#define SENSOR_GAIN 4\n')
    await next.click()
    await review.getByText('sensor.h', {exact:true}).first().waitFor()
    assert.ok(await undo.isEnabled())
    await undo.click()
    const user = '#pragma once\n#define SENSOR_GAIN 9\n'
    await writeFile(header,user)
    await page.getByRole('alertdialog').getByText('撤销修改',{exact:true}).click()
    await button(review, '对照当前').click()
    await page.waitForFunction(() => document.querySelector('.cm-merge-b')?.textContent.includes('SENSOR_GAIN 9'))
    assert.ok(await undo.isDisabled())
    assert.equal(await readFile(header,'utf8'),user)
    await page.screenshot({path:join(output,interrupted ? 'r13e-guard.png' : 'review-guard.png')})
    await next.click()
    await review.getByText('signal.txt', {exact:true}).first().waitFor()
    await button(review, '打开当前文件').click()
    const editor = page.getByLabel('代码编辑区', {exact:true})
    await editor.click()
    await editor.press('Control+End')
    await page.keyboard.insertText('user draft')
    await button(page,'审阅变更 signal.txt').click()
    await review.getByText(/未保存的编辑/).waitFor()
    assert.ok(await undo.isDisabled())
    await button(review,'对照当前').click()
    await review.locator('.cm-merge-b').getByText('user draft').waitFor()
    if (!interrupted) await page.screenshot({path:join(output,'review-draft.png')})
    await button(review,'保留').click()
    await review.getByText('已保留').waitFor()
    assert.equal(await readFile(file,'utf8'),source.replace('channel_id','channel'))
    await button(review, '打开当前文件').click()
    assert.match(await editor.textContent(), /user draft/)
    await editor.press('Control+z')
    await wait(180)
    if (!interrupted) {
      const concurrent = page.locator('#assistant-panel .other-changes')
      assert.equal(await concurrent.getAttribute('open'),null)
      await concurrent.locator('summary').click()
      assert.equal(await concurrent.locator('.file-row').count(),1)
      await button(concurrent,'查看同期变化 notes.txt').click()
      await review.locator('.cm-merge-b').getByText('external update').waitFor()
      assert.equal(await undo.count(),0)
      assert.equal(await button(review,'保留').count(),0)
      assert.equal(await next.count(),0)
      assert.equal(await readFile(manual,'utf8'),'user edit')
      assert.equal(await readFile(notes,'utf8'),'external update')
      await page.screenshot({path:join(output,'review-concurrent.png')})
      console.log('归属通过 · 3 个助手文件、1 个同期只读变化，排除 Chert 保存和无基线通知。')
    }
    assert.deepEqual(errors,[])
    console.log('审阅通过 · 多文件、取消、逐字节撤销、确认期间同一行外部改动、未保存草稿与保留。')
  } catch (error) {
    await page.screenshot({path:join(output,'review-error.png')})
    throw error
  } finally {
    await app.close()
    await writeFile(file, source)
  }
}

async function liveCursorUsage() {
  const {app,page} = await launch('live-cursor-usage')
  const panel = page.locator('#assistant-panel')
  const usage = button(panel,'查看使用量')
  const dialog = panel.getByRole('dialog',{name:'账户用量'})
  try {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1200,910))
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','cursor')
    })
    await open(page,'cursor')
    await usage.click()
    await button(page.getByRole('alertdialog'),'信任并继续').click()
    await panel.locator('.model[data-connected=true]:enabled').waitFor({timeout:50000})
    if (!await dialog.count()) await usage.click()
    for (const index of [0,1]) {
      if (index) {
        await usage.click()
        const dark = await page.locator('html').getAttribute('data-theme') === 'dark'
        await button(page,'切换主题').click()
        await page.locator('.theme-menu').getByText(dark ? '浅色':'深色',{exact:true}).click()
        await page.getByRole('separator',{name:'调整助手宽度'}).press('Home')
        await usage.click()
        await button(dialog,'刷新用量').click()
      }
      await dialog.locator('button[aria-label="刷新用量"]:enabled').waitFor({timeout:40000})
      assert.equal(await dialog.locator('[role=status]').count(),0)
      const plan = dialog.locator('.quota').filter({hasText:'套餐'})
      await plan.waitFor()
      assert.ok((await usage.innerText()).includes(await plan.locator('b').innerText()))
      assert.equal(await button(panel,'选择工作模式').count(),1)
      assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1)
      await page.mouse.move(50,50)
      await captureComposer(page,'cursor-usage-real-' + await page.locator('html').getAttribute('data-theme'))
    }
    await usage.click()
    await closeCursor(app,page,await cursorProcesses(app))
    console.log('Cursor CLI 真实套餐用量、刷新、双主题和进程退出通过，未发送对话。')
  } finally {await app.close()}
}

async function exerciseCursorUsage() {
  const {app,page} = await launch('cursor-usage')
  const panel = page.locator('#assistant-panel')
  const usage = button(panel,'查看使用量')
  const dialog = panel.getByRole('dialog',{name:'账户用量'})
  const refresh = button(dialog,'刷新用量')
  const input = page.getByLabel('给助手发送消息')
  try {
    await app.evaluate(({ipcMain}) => {
      globalThis.reads = 0
      ipcMain.removeHandler('chert:assistant')
      ipcMain.handle('chert:assistant', ({sender},query) => {
        const emit = data => sender.send('chert:assistantEvent',{root:query.root,agent:query.agent,...data})
        if (query.action === 'history') return {turns:[],before:0}
        if (query.action === 'preferences') return {access:'auto'}
        if (query.action === 'disconnect') return
        if (query.action === 'connect') {
          globalThis.invalidate = () => emit({type:'quotaChanged'})
          emit({type:'ready',version:'ACP'})
          return {connected:true,catalog:{
            models:[{id:'auto',label:'Auto',efforts:[]}],model:'auto',modes:['agent','plan','ask'],mode:'agent',
          }}
        }
        if (query.action === 'setup') return {supported:true,choices:[
          {agent:'cursor',label:'Cursor',chat:true,path:'C:\\Orca\\agent-runtimes\\cursor.exe'},
          {agent:'antigravity',label:'Antigravity',chat:true,path:'C:/local/agy.exe'},
          {agent:'codex',label:'Codex',chat:true,path:'C:/managed/codex.exe',managed:true,version:'1.2.3'},
          {agent:'deepseek',label:'DeepSeek Harness',chat:true,path:'C:/managed/dsh.exe'},
          {agent:'kimi',label:'Kimi Code',chat:true,path:'C:/managed/kimi.exe'},
        ]}
        if (query.action === 'setAccess') return query.access === 'full' ? {cancelled:true} : {access:query.access}
        if (query.action === 'verifyDeepSeek') return {
          account:{ok:true,message:'已登录',balances:[{name:'充值余额',currency:'CNY',amount:'7.21'}]},
          api:globalThis.validKey ? {ok:true,message:'密钥有效',balances:[{name:'可用余额',currency:'CNY',amount:'12.34'}]}
            : {ok:false,message:'API 密钥无效',balances:[]},
        }
        if (query.action === 'loginCli') {
          emit({type:'cliProgress',stage:'在浏览器中配置 DeepSeek'})
          return new Promise(resolve => { globalThis.closeConfig = () => resolve({cancelled:true}) })
        }
        if (query.action === 'cancelSetup') return globalThis.closeConfig()
        if (query.action !== 'usage') throw Error(query.action)
        const at = Date.now() - 65000
        if (query.agent === 'antigravity') throw Error('Antigravity 暂不支持当前地区。')
        if (query.agent === 'kimi') return {at,limits:[{name:'5 小时',left:71},{name:'每周',left:43}]}
        if (query.agent === 'deepseek') return {at,limits:[],balances:[{name:'可用余额',currency:'CNY',amount:'12.34'}]}
        if (globalThis.error) throw Error('Cursor 用量查询失败，请稍后重试。')
        return {at,plan:'Free',resetLabel:'1月2日',limits:[
          {name:'套餐',left:91-globalThis.reads++},
          {name:'Auto',left:82},
          {name:'API',left:100},
        ]}
      })
    })
    await page.evaluate(() => {
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','cursor')
      localStorage.setItem('chert.assistantWidth','396')
    })
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('浅色',{exact:true}).click()
    await button(page,'Chert Agent').click()
    const greeting = panel.getByText('今天，我们一起构建什么？',{exact:true})
    await greeting.waitFor()
    await panel.locator('.empty').screenshot({path:join(output,'chat-greeting.png')})
    await input.fill('检查一下采样数据的单位。')
    await usage.click()
    await usage.getByText('套餐剩余 91%').waitFor()
    assert.equal(await dialog.locator('.meter').count(),3)
    assert.match(await dialog.innerText(),/1月2日重置/)
    await page.mouse.move(50,50)
    await captureComposer(page,'cursor-usage-light')
    await refresh.click()
    await usage.getByText('套餐剩余 90%').waitFor()
    await app.evaluate(()=> { for (let i=0; i<5; i++) globalThis.invalidate() })
    await usage.getByText('套餐剩余 89%').waitFor()
    assert.equal(await app.evaluate(()=>globalThis.reads),3)
    await usage.click()
    await button(panel,'选择工作模式').click()
    const models = panel.getByRole('dialog',{name:'模型与强度'})
    for (const name of ['Agent','Plan','Ask']) await models.getByText(name,{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('深色',{exact:true}).click()
    await page.getByRole('separator',{name:'调整助手宽度'}).press('Home')
    await usage.click()
    await dialog.waitFor()
    await page.mouse.move(50,50)
    await captureComposer(page,'cursor-usage-dark')
    assert.ok(await panel.locator('.foot').evaluate(node=>node.scrollWidth <= node.clientWidth+1))
    await app.evaluate(()=> {globalThis.error=true})
    await refresh.click()
    await dialog.getByText(/查询失败/).waitFor()
    assert.doesNotMatch(await usage.innerText(),/%/)
    await button(dialog,'在 Cursor 查看').waitFor()
    await app.evaluate(()=> {globalThis.error=false})
    await refresh.click()
    await dialog.locator('.quota').first().waitFor()
    assert.equal(await input.textContent(),'检查一下采样数据的单位。')
    assert.equal(await button(panel,'选择工作模式').innerText(),'Agent')
    await page.keyboard.press('Escape')
    await connect(page, 'antigravity')
    await panel.locator('.model[data-agent="antigravity"]').waitFor()
    await page.getByRole('dialog',{name:'模型与强度'}).waitFor()
    await page.keyboard.press('Escape')
    await usage.click()
    await dialog.getByText(/暂不支持当前地区/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /Cursor|快照|%/)
    assert.doesNotMatch(await usage.innerText(), /Cursor|%/)
    await captureComposer(page,'antigravity-usage-unavailable')
    await page.keyboard.press('Escape')
    for (const agent of ['kimi','deepseek']) {
      await connect(page,agent)
      await panel.locator('.model[data-agent="'+agent+'"]').waitFor()
      await page.getByRole('dialog',{name:'模型与强度'}).waitFor()
      await page.keyboard.press('Escape')
      await usage.click()
      await dialog.getByText(agent === 'kimi' ? '71%' : 'CNY 12.34', {exact:true}).waitFor()
      assert.match(await usage.innerText(),agent === 'kimi' ? /每周剩余 43%/ : /可用余额 CNY 12.34/)
      assert.doesNotMatch(await dialog.innerText(),agent === 'kimi' ? /CNY|Cursor/ : /%|Kimi/)
      await refresh.click()
      await captureComposer(page,agent+'-usage')
      await page.keyboard.press('Escape')
    }
    await connect(page,'antigravity')
    await panel.locator('.model[data-agent="antigravity"]').waitFor()
    await page.keyboard.press('Escape')
    await button(panel,'助手设置').click()
    const wizard = panel.locator('.agent-preferences')
    await wizard.waitFor()
    assert.equal(await button(wizard,'下一步').count(), 0)
    assert.match(await button(wizard,'恢复助手默认字号').innerText(), /^14\s*px$/)
    await button(wizard,'增大助手字号').click()
    assert.equal(await page.evaluate(() => localStorage.getItem('chert.chatFont')), '15')
    await button(wizard,'恢复助手默认字号').click()
    assert.equal(await page.evaluate(() => localStorage.getItem('chert.chatFont')), '14')
    assert.equal(await wizard.locator('.font-adjust button').nth(1).evaluate(el => el.scrollHeight <= el.clientHeight + 1), true)
    const access = wizard.getByRole('combobox', { name: '当前助手权限' })
    await access.selectOption('full')
    await access.locator('option[value="auto"]:checked').waitFor({state:'attached'})
    assert.equal(await access.inputValue(), 'auto', '取消完全访问后应保留原权限')
    await access.selectOption('ask')
    await access.locator('option[value="ask"]:checked').waitFor({state:'attached'})
    assert.equal(await access.inputValue(), 'ask')
    const fold = wizard.getByRole('checkbox', { name: '完成后折叠处理过程' })
    assert.equal(await wizard.locator('.gui-check__box').count(), 1)
    await fold.uncheck()
    assert.equal(await page.evaluate(() => localStorage.getItem('chert.foldProcess')), 'false')
    await fold.check()
    await wizard.locator('.choice').filter({hasText:'DeepSeek'}).click()
    const check = wizard.locator('.deepseek-check')
    await check.getByText('已登录',{exact:true}).waitFor()
    await check.getByText(/API 密钥无效/).waitFor()
    assert.doesNotMatch(await check.innerText(),/7\.21/)
    await button(check,'查看余额').click()
    await check.getByText(/7\.21/).waitFor()
    await button(check,'验证连接').click()
    await check.getByText(/API 密钥无效/).waitFor()
    await check.screenshot({path:join(output,'deepseek-check.png')})
    await button(check,'配置 DeepSeek').click()
    await button(wizard,'关闭配置页').waitFor()
    await app.evaluate(() => { globalThis.validKey = true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await check.getByText('密钥有效',{exact:true}).waitFor()
    await button(wizard,'关闭配置页').click()
    await button(check,'配置 DeepSeek').waitFor()
    await button(check,'查看余额').click()
    await check.getByText(/12\.34/).waitFor()
    assert.ok(await check.evaluate(node=>node.scrollWidth <= node.clientWidth+1))
    await wizard.locator('.choice').filter({hasText:'Cursor'}).click()
    assert.deepEqual(await wizard.locator('.choice small').allTextContents(), Array(5).fill('已安装'))
    await page.mouse.move(50,50)
    await wizard.screenshot({path:join(output,'agent-setup-status.png')})
    console.log('新对话提示、Cursor 和 Kimi 额度、DeepSeek 余额、刷新、错误恢复与草稿保留通过（模拟数据）。')
  } catch (error) {
    await page.screenshot({path:join(output,'cursor-usage-error.png')})
    throw error
  } finally {await app.close()}
}

async function exerciseMedia() {
  const folder = join(root,'output')
  await mkdir(folder, {recursive:true})
  const files = {
    'signal.csv':'Channel,Frequency (Hz),Period (ms),Amplitude (V)\nCH1,100,10,2.0\n',
    'signal.tsv':'Channel\tMode\nCH1\tPWM\n',
    'firmware.bin':Buffer.from([1,2,3,4,5]),
    'firmware.hex':':051234000102030405A6\n:00000001FF\n',
    'firmware.s19':'S0030000FC\nS10812340102030405A2\nS5030001FB\nS9030000FC\n',
    'broken.png':'not an image',
  }
  for (const [name,data] of Object.entries(files)) await writeFile(join(folder,name),data)
  const {app,page} = await launch('reply-images')
  const panel = page.locator('#assistant-panel')
  const chat = page.getByLabel('给助手发送消息')
  const send = async text => { await chat.fill(text); await chat.press('Enter') }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const network = []
  await page.route(/^https?:/, route => { network.push(route.request().url()); return route.abort() })
  try {
    assert.equal(await page.evaluate(() => performance.getEntriesByType('resource')
      .some(item => /AssistantPanel-.*\.js/.test(item.name))),false)
    await page.evaluate(() => {
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','420')
    })
    await app.evaluate(async ({BrowserWindow,ipcMain},folder) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setSize(1340,866)
      const fs = process.getBuiltinModule('node:fs/promises')
      const {join} = process.getBuiltinModule('node:path')
      await fs.writeFile(join(folder,'report.pdf'),await win.webContents.printToPDF({}))
      const {PassThrough} = process.getBuiltinModule('node:stream')
      const https = process.getBuiltinModule('node:https')
      const module = process.getBuiltinModule('node:module')
      globalThis.imageLoads = []
      let file
      https.get = (url,options,receive) => {
        const stream = new PassThrough()
        globalThis.imageLoads.push([url.hostname,Object.keys(options.headers)])
        if (globalThis.imageLoads.length === 1) {
          options.signal.addEventListener('abort',() => {
            globalThis.cancelledImage = true
            stream.destroy(Error('cancel'))
          })
        } else {
          stream.statusCode = 200
          stream.headers = {}
          receive(stream)
          stream.end(Buffer.from(file.data,'base64'))
        }
        return stream
      }
      module.syncBuiltinESMExports()
      const turns = []
      ipcMain.removeHandler('chert:assistant')
      ipcMain.handle('chert:assistant',async ({sender},query) => {
        const emit = data => sender.send('chert:assistantEvent',{root:query.root,agent:query.agent,requestId:query.requestId,...data})
        if (query.action === 'history' && query.root.endsWith('OtherLab')) return {turns:[],before:0}
        if (query.action === 'history') return {turns,before:0,session:turns.length ? 'signal' : ''}
        if (query.action === 'preferences') return {access:'auto'}
        if (query.action === 'catalog') return {models:[{id:'fixture',label:'本地回放',efforts:[]}],model:'fixture'}
        if (query.action === 'usage') return {limits:[],at:Date.now()}
        if (query.action !== 'send') return
        const turn = {input:query.input,key:'turn-'+turns.length,session:'signal',model:'本地回放',duration:260,text:''}
        const output = text => { emit({type:'text',text}); turn.text += text }
        if (!turns.length) {
          file = query.attachments[0]
          await fs.writeFile(join(folder,'signal.png'),Buffer.from(file.data,'base64'))
          output('通道 1 的周期是 **10 ms**，频率是 **100 Hz**。\n\n![通道 1 · 采样波形](output/sig')
          await new Promise(resolve => { globalThis.finishImage = resolve })
          output('nal.png)\n\n[采样数据](output/signal.csv) · [测量报告](output/report.pdf) · [固件](output/firmware.s19)')
          await new Promise(resolve => { globalThis.finishText = resolve })
          output('\n\n![外部示例](https://images.example.invalid/trace.png)')
        } else {
          turn.steps = [{kind:'read',status:'completed',label:'检查通道',at:0}]
          output('已读取采样记录。')
          const first = {at:turn.text.length,id:'native-1'}
          // Exercise a last image arriving after the IPC turn result.
          globalThis.deliverPicture = () => emit({type:'picture',image:first,file})
          turn.finalOffset = turn.text.length
          output('**采样结果** · 通道 1\n\n')
          const second = {at:turn.text.length,id:'native-2',path:'output/signal.png'}
          emit({type:'picture',image:second})
          turn.replyImages = [first,second]
          output('output/signal.tsv · output/firmware.bin · output/firmware.hex\n\n![损坏](output/broken.png)\n\n![缺少](output/missing.png)')
        }
        turns.push(turn)
        return {...turn,connected:true}
      })
    },folder)
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('浅色',{exact:true}).click()
    await button(page,'Chert Agent').click()
    await pastePicture(page)
    await send('帮我分析采样波形，导出结果。')
    const first = panel.locator('article').first()
    await first.getByText(/通道 1 的周期/).waitFor()
    assert.equal(await first.locator('.reply-image').count(),0)
    await app.evaluate(() => globalThis.finishImage())
    const local = first.locator('.thumbnail img').first()
    await local.waitFor()
    await local.evaluate(async el => { await el.decode(); el.dataset.identity = 'stream' })
    await app.evaluate(() => globalThis.finishText())
    const remote = first.locator('.reply-image').last()
    await button(remote,'加载图片').waitFor()
    assert.equal(await local.getAttribute('data-identity'),'stream')
    assert.deepEqual(await app.evaluate(() => globalThis.imageLoads),[])
    await page.mouse.move(15,240)
    await panel.screenshot({path:join(output,'media-light.png')})
    await local.click()
    const dialog = page.getByRole('dialog',{name:'图片预览'})
    await dialog.waitFor()
    await dialog.getByText('1200 × 720').waitFor()
    await dialog.evaluate(async node => {
      await Promise.allSettled(node.getAnimations({subtree:true}).map(animation => animation.finished))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    await page.screenshot({path:join(output,'media-full.png'),animations:'disabled'})
    await page.keyboard.press('Escape')
    await button(first,'打开 output/signal.png').click()
    await page.getByRole('region',{name:'图片预览',exact:true}).getByRole('img').waitFor()
    const openFile = async name => panel.locator('.source-link[data-path="output/'+name+'"]').click()
    await openFile('report.pdf')
    await page.locator('.pdf-paper[aria-busy="false"] canvas').first().waitFor()
    await openFile('firmware.s19')
    const firmware = page.getByRole('region',{name:'固件预览'})
    await firmware.getByText('校验通过').waitFor()
    await openFile('signal.csv')
    const table = page.getByRole('region',{name:'表格预览'})
    await table.getByText('2.0',{exact:true}).waitFor()
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('深色',{exact:true}).click()
    await page.screenshot({path:join(output,'media-dark.png')})
    await button(remote,'加载图片').click()
    await button(remote,'取消加载图片').waitFor()
    await button(remote,'取消加载图片').click()
    assert.equal(await app.evaluate(()=>globalThis.cancelledImage),true)
    await button(remote,'加载图片').click()
    await remote.locator('img').waitFor()
    assert.deepEqual(await app.evaluate(()=>globalThis.imageLoads),Array(2).fill(['images.example.invalid',['Accept']]))
    await send('对照这两张图，附上其他格式。')
    const last = panel.locator('article').nth(1)
    await last.getByTitle('展开过程').waitFor()
    await app.evaluate(()=>globalThis.deliverPicture())
    await last.getByText(/找不到工程文件/).waitFor()
    await last.getByText(/图片损坏/).waitFor()
    await page.waitForFunction(() => {
      const feed = document.querySelector('.thread')
      return feed.scrollHeight - feed.clientHeight - feed.scrollTop < 3
    })
    assert.equal(await last.locator('.reply-image').count(),4)
    const pictures = last.locator('.thumbnail img')
    await pictures.nth(1).waitFor()
    assert.deepEqual(await last.locator('.timeline > *').evaluateAll(nodes => nodes.slice(0,3).map(n=>n.tagName)),['SPAN','DIV','SPAN'])
    await last.getByTitle('展开过程').click()
    await last.getByText('已读取采样记录。').waitFor()
    await last.getByTitle('收起过程').click()
    await openFile('signal.tsv')
    await table.getByText('PWM',{exact:true}).waitFor()
    await openFile('firmware.bin')
    await firmware.getByText('BIN',{exact:true}).waitFor()
    await openFile('firmware.hex')
    await firmware.getByText('Intel HEX').waitFor()
    await button(page,'Chert Agent').click()
    await panel.locator('.reply-image').first().waitFor({state:'detached'})
    await button(page,'Chert Agent').click()
    await first.scrollIntoViewIfNeeded()
    await local.waitFor()
    await button(remote,'加载图片').waitFor()
    assert.equal(await app.evaluate(()=>globalThis.imageLoads.length),2)
    await page.getByRole('separator',{name:'调整助手宽度'}).press('Home')
    await first.scrollIntoViewIfNeeded()
    await local.evaluate(image=>image.decode())
    assert.equal(await panel.locator('.thread').evaluate(el => el.scrollWidth > el.clientWidth + 1),false)
    await panel.screenshot({path:join(output,'media-narrow.png')})
    const other = join(temp,'OtherLab')
    await mkdir(other,{recursive:true})
    await app.evaluate(({dialog},path) => {
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[path]})
    },other)
    await button(page,'文件').click()
    await page.getByRole('menuitem',{name:/打开工程/}).click()
    await electron.trust(page)
    await page.locator('.project-chip').filter({hasText:'OtherLab'}).waitFor()
    await first.waitFor({state:'detached'})
    const staleRoot = await page.evaluate(async root=>{
      try { await window.chert.assistantMedia({action:'image',root,path:'output/signal.png'});return true }
      catch {return false}
    },root)
    assert.equal(staleRoot,false)
    assert.deepEqual(network,[])
    assert.deepEqual(errors,[])
    console.log('Agent 按需加载、图片、流式多图与折叠、历史重开、窄栏与工程切换、外链离线回放与取消、PDF/CSV/TSV/BIN/HEX/S19 跳转通过。')
  } catch (error) {
    console.error((await panel.innerText()).slice(-480))
    await page.screenshot({path:join(output,'media-failure.png')})
    throw error
  } finally { await app.close() }
}

async function exerciseConversation() {
  await mkdir(join(root,'tests'),{recursive:true})
  await mkdir(join(root,'include'),{recursive:true})
  const files = [
    {path:'sensor.c',added:8,removed:3,preview:'@@ -2 +2 @@\n-    return channel;\n+    return channel * 2;'},
    {path:'include/sensor.h',added:2,removed:1,preview:'-#define SCALE 1\n+#define SCALE 2'},
    {path:'tests/sample_test.c',added:12,removed:0,preview:'+assert(scale(4) == 8);'},
    {path:'signal.txt',added:1,removed:1,preview:'-signal id\n+signal channel_id'},
  ]
  await writeFile(join(root,'sensor.c'), 'unsigned scale(unsigned channel) {\n    return channel * 2;\n}\n')
  await writeFile(join(root,'include','sensor.h'),'#define SCALE 2\n')
  await writeFile(join(root,'tests','sample_test.c'),'void test(void) { assert(scale(4) == 8); }\n')
  const suite = ['zero','maximum','minimum','rounding','signed','limits','voltage','speed','current','offset','gain','resolution',
    'saturation','temperature','overflow','unit','channel_map','conversion','lookup','timeout','buffer','timestamp','cycle']
  const batch = suite.map((name,index) => ({
    path:'tests/test_'+name+'.c',added:4+index,removed:index%3,preview:'+    assert(scale(0) == 0);',
  }))
  for (const item of batch) await writeFile(join(root,item.path),item.preview.slice(1)+'\n')
  const {app,page} = await launch('stream')
  const panel = page.locator('#assistant-panel')
  const chat = page.getByLabel('给助手发送消息')
  const errors = []
  page.on('pageerror', error=>errors.push(error.message))
  try {
    await app.evaluate(({BrowserWindow,ipcMain},changes)=>{
      BrowserWindow.getAllWindows()[0].setSize(1280,872)
      globalThis.prompts = []
      let reads = 0, active = false
      ipcMain.removeHandler('chert:assistant')
      ipcMain.handle('chert:assistant',async ({sender},query)=>{
        const emit = data => sender.send('chert:assistantEvent',{root:query.root,agent:query.agent,...data})
        if (query.action==='reference') return process.getBuiltinModule('node:fs/promises').readFile(query.path)
        if(query.action==='history') return {turns:[],before:0}
        if(query.action==='preferences') return {access:'auto'}
        if(query.action==='disconnect') return
        if(query.action==='stop') return globalThis.releaseReply(true)
        if(query.action==='usage') {
          reads++
          return {at:Date.now(),plan:'Pro Lite',limits:[
            {name:'5 小时',reset:Date.now()+7200000,left:94-reads},
            {name:'每周',reset:Date.now()+360000000,left:99},
          ]}
        }
        if(query.action!=='send'||active) throw Error('不允许并发发送')
        active = true
        globalThis.prompts.push([query.input,query.attachments.map(item=>item.name),query.revision])
        const id = globalThis.prompts.length
        const catalog = {models:[{id:'fixture',label:'测试模型',efforts:['high']}],model:'fixture',effort:'high'}
        emit({type:'ready',version:'测试服务'})
        let stopped = false
        let text = ''
        if (id===1) {
          const first = '我会先核对 **采样倍率** 和通道定义，再检查调用方用的是哪一种单位。'
          const second = '\n\n在 `sensor.c:2` 找到了倍率换算。通道号来自 [信号表](signal.txt#L3)，我会保留它的原始值，只调整采样结果。'
          const third = '\n\n倍率和头文件已经同步更新。现在运行 `node tests/check.js`，确认最大输入值不会溢出。'
          const steps = []
          const commands = (at,count,failed) => {
            for(let i=0;i<count;i++)steps.push({at,kind:'execute',label:'执行命令',
              detail:i===0?'rg -n scale tests':'ctest -R sample_'+i,status:failed&&i===0?'failed':'completed'})
          }
          globalThis.previousRequest = query.requestId
          emit({type:'text',text:first,requestId:query.requestId})
          commands(first.length,18,true)
          emit({type:'activity',activity:{steps}})
          emit({type:'text',text:second})
          commands(first.length+second.length,7,false)
          for (const change of changes.slice(0,2))
            steps.push({at:first.length+second.length,kind:'edit',status:'completed',label:'编辑文件',detail:change.path})
          emit({type:'text',text:third})
          const finalOffset = first.length+second.length+third.length
          commands(finalOffset,3,false)
          Object.assign(steps.at(-2), {status:'failed', recovered:true, launchFailed:true, detail:steps.at(-1).detail})
          steps.push({at:finalOffset,kind:'execute',status:'running',label:'执行命令',detail:'ctest --test-dir build -R sample_boundary --output-on-failure'})
          const activity = {steps,changes,context:{used:18642,size:128000}}
          emit({type:'activity',activity})
          globalThis.pushUsage = () => emit({type:'quotaChanged'})
          globalThis.moreFiles = files => {
            activity.changes = [...activity.changes,...files]
            emit({type:'activity',activity})
          }
          stopped = await new Promise(resolve => {globalThis.releaseReply=resolve})
          steps.at(-1).status = 'completed'
          emit({type:'activity',activity})
          const answer = '\n\n所有 **边界用例** 已通过。'
          emit({type:'text',text:answer})
          text = first + second + third + answer
        } else if (id===3) {
          text = '这条消息用于验证停止。'
          emit({type:'text',text:'上一轮迟到的正文',requestId:globalThis.previousRequest})
          emit({type:'text',text,requestId:query.requestId})
          stopped = await new Promise(resolve => {globalThis.releaseReply=resolve})
        } else {
          text = '已补充示例。'
          emit({type:'text',text})
        }
        active = false
        return {catalog,model:'测试模型',key:'turn-'+id,connected:true,stopped,text}
      })
    },files)
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','504')
    })
    await button(page,'Chert Agent').click()
    const send = async message => { await chat.fill(message); await chat.press('Enter') }
    await send('采样值改成两倍，检查一下边界情况。')
    await panel.locator('.formatted strong').first().waitFor()
    assert.equal(await panel.getAttribute('data-busy'),'true')
    assert.equal(await chat.isEditable(),true)
    assert.deepEqual(await panel.locator('.timeline > *').evaluateAll(nodes => nodes.map(n=>n.tagName)),
      ['DIV','DETAILS','DIV','DETAILS','DIV','DETAILS'])
    assert.equal(await panel.locator('.trace[open],.trace .step,.patch pre').count(),0)
    assert.match(await panel.locator('.trace summary').first().textContent(),/18 条命令.*1 次失败/)
    assert.match(await panel.locator('.trace summary').last().textContent(),/正在运行 3 条命令/)
    assert.match(await panel.locator('.trace summary').last().textContent(),/重试成功/)
    assert.doesNotMatch(await panel.locator('.trace summary').last().textContent(),/次失败/)
    assert.equal(await panel.locator('.timeline code').first().textContent(),'node tests/check.js')
    assert.equal(await panel.locator('.source-link[data-path^="node "]').count(),0)
    assert.match(await panel.locator('.files > summary').textContent(),/4 个已更改的文件.*\+23.*−5/)
    const clock = panel.getByRole('timer')
    const time = await clock.innerText()
    assert.match(time,/已工作/)
    await page.waitForFunction(time=>document.querySelector('[role=timer]').innerText!==time,time)
    await panel.screenshot({path:join(output,'work-running.png')})
    await panel.locator('.source-link[data-line="2"]').click()
    await page.waitForFunction(()=>[...document.querySelectorAll('.cm-activeLine')].some(line=>line.textContent.includes('return channel * 2')))
    await page.screenshot({path:join(output,'stream-jump.png')})
    await panel.locator('.source-link[data-line="3"]').click()
    await page.waitForFunction(()=>[...document.querySelectorAll('.cm-activeLine')].some(line=>line.textContent.includes('channel_id')))
    await panel.locator('.foot .usage').filter({hasText:'93%'}).waitFor()
    await app.evaluate(()=>globalThis.pushUsage())
    await panel.locator('.foot .usage').filter({hasText:'92%'}).waitFor()
    await send('补一个输入为 0 的用例。')
    await send('这条先不发。')
    await button(page,'撤回到输入框').last().click()
    assert.equal(await chat.textContent(),'这条先不发。')
    await chat.fill('')
    await chat.fill('检查通道名')
    const selectSource = async line => {
      await page.locator('main .cm-content').first().focus()
      await page.keyboard.press('Control+Home')
      for (let current=1;current<line;current++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Shift+End')
      await button(page,'添加上下文').click()
      await button(page,'编辑器选区').click()
      await button(page,'预览 signal.txt#L'+line+'-L'+line).waitFor()
    }
    await selectSource(3)
    await chat.press('Shift+Enter')
    await page.keyboard.insertText('核对类型')
    await selectSource(4)
    await page.keyboard.insertText('，最后确认单位')
    await selectSource(5)
    await chat.press('Enter')
    await button(page,'撤回到输入框').last().click()
    await button(page,'预览 signal.txt#L5-L5').waitFor()
    assert.deepEqual(await chat.evaluate(node=>Array.from(node.childNodes,child=>child.title || child.textContent).filter(Boolean)),
      ['检查通道名','signal.txt#L3-L3','\n核对类型','signal.txt#L4-L4','，最后确认单位','signal.txt#L5-L5'])
    await button(page,'预览 signal.txt#L4-L4').click()
    assert.match(await panel.locator('.preview pre').textContent(),/uint8_t/)
    await button(page,'关闭附件预览').click()
    await chat.fill('')
    await button(page,'查看使用量').click()
    await button(page,'刷新用量').click()
    await panel.locator('.quota b').filter({hasText:'91%'}).waitFor()
    await captureComposer(page,'stream-usage')
    await page.keyboard.press('Escape')
    const checkTrace = async theme => {
      const timeline = panel.locator('.timeline').first()
      const summary = timeline.locator('.trace summary').first()
      assert.ok(await summary.evaluate(node => {
        const color = getComputedStyle(node.querySelector('.summary')).color
        return color === getComputedStyle(node.querySelector('.outcome')).color &&
          color !== getComputedStyle(node.closest('.timeline')).color
      }))
      await timeline.screenshot({path:join(output,'trace-'+theme+'.png')})
    }
    await page.mouse.move(100,200)
    await checkTrace('light')
    await panel.screenshot({path:join(output,'stream-light.png')})
    await button(page,'切换主题').click()
    await page.getByRole('menuitemradio',{name:/深色/}).click()
    await page.mouse.move(100,200)
    await checkTrace('dark')
    await panel.screenshot({path:join(output,'stream-dark.png')})
    await app.evaluate((_,batch)=>globalThis.moreFiles(batch),batch)
    const list = panel.locator('article .files')
    await button(page,'显示其余 19 个文件').waitFor()
    assert.equal(await list.locator('.file').count(),8)
    await list.evaluate(node=>node.scrollIntoView({block:'end'}))
    await panel.screenshot({path:join(output,'stream-folded.png')})
    await button(page,'显示其余 19 个文件').click()
    await list.locator('.file').nth(26).waitFor()
    assert.match(await list.locator(':scope > summary').textContent(),/27 个已更改的文件.*\+368.*−27/)
    await list.evaluate(node=>node.scrollIntoView({block:'start'}))
    await button(page,'跳到最新消息').waitFor()
    await panel.screenshot({path:join(output,'stream-batch.png')})
    await button(page,'收起列表').click()
    assert.equal(await list.locator('.file').count(),8)
    await list.locator(':scope > summary').click()
    assert.equal(await list.locator('.file').first().isVisible(),false)
    await panel.locator('.trace summary').first().click()
    await panel.locator('.trace[open] .step').first().waitFor()
    assert.equal(await panel.locator('.trace .step').count(),18)
    assert.ok(await panel.locator('.trace .step').filter({hasText:'失败'}).first().evaluate(node =>
      [node.querySelector('svg'),node.querySelector('small')].every(part=>getComputedStyle(part).color===getComputedStyle(node).color)))
    await panel.locator('.step .command').first().click()
    assert.equal(await panel.locator('.step pre').first().textContent(),'rg -n scale tests')
    await panel.locator('.step .command').first().click()
    await panel.locator('.trace summary').first().click()
    await page.getByRole('separator',{name:'调整助手宽度'}).press('Home')
    assert.ok(await panel.locator('.timeline,.trace summary,.file-row,.thread').evaluateAll(nodes=>
      nodes.every(node=>node.scrollWidth<=node.clientWidth+1)))
    await button(page,'添加上下文').click()
    await page.getByRole('button',{name:/当前文件.*signal.txt/}).click()
    await send('对照这个文件。')
    await send('取消这条排队消息。')
    await button(page,'取消排队').last().click()
    await chat.fill('这里是未发送的草稿')
    await button(page,'暂停队列').click()
    await app.evaluate(()=>globalThis.releaseReply(false))
    await page.locator('#assistant-panel[data-busy=false]').waitFor()
    assert.equal(await panel.locator('article').count(),1)
    await panel.locator('.foot .usage').filter({hasText:'90%'}).waitFor()
    const firstTurn = panel.locator('article').first()
    const processButton = firstTurn.locator('.process-toggle')
    assert.equal(await clock.count(),0)
    assert.equal(await processButton.getAttribute('aria-expanded'),'false')
    assert.match(await processButton.innerText(),/共耗时/)
    assert.equal(await firstTurn.locator('.trace').count(),0)
    const resultText = (await firstTurn.locator('.timeline').innerText()).trim()
    assert.equal(resultText,'所有 边界用例 已通过。')
    await page.getByRole('separator',{name:'调整助手宽度'}).dblclick()
    await firstTurn.locator('.files > summary').click()
    await firstTurn.scrollIntoViewIfNeeded()
    await page.mouse.move(50,200)
    await panel.screenshot({path:join(output,'work-finished.png')})
    await processButton.click()
    assert.match(await firstTurn.locator('.timeline').innerText(),/所有 边界用例 已通过。/)
    assert.equal(await firstTurn.locator('.trace').count(),3)
    assert.ok(await firstTurn.locator('.source-link').first().isVisible())
    await processButton.click()
    assert.equal(await firstTurn.locator('.trace').count(),0)
    await button(page,'继续发送').click()
    await panel.getByText('这条消息用于验证停止。',{exact:true}).waitFor()
    assert.equal(await panel.getByText(/上一轮迟到的正文/).count(),0)
    assert.equal(await chat.textContent(),'这里是未发送的草稿')
    assert.deepEqual(await app.evaluate(()=>globalThis.prompts),[
      ['采样值改成两倍，检查一下边界情况。',[],''],['补一个输入为 0 的用例。',[],'turn-1'],['对照这个文件。',['signal.txt'],'turn-2'],
    ])
    await send('稍后处理。')
    await button(page,'停止回复').click()
    await button(page,'继续发送').waitFor()
    assert.equal(await app.evaluate(()=>globalThis.prompts.length),3)
    await button(page,'取消排队').click()
    await button(page,'显示其余 19 个文件').click()
    await firstTurn.locator('.file').nth(26).waitFor()
    await panel.locator('.thread').evaluate(el=>{el.scrollTop=0})
    await button(page,'跳到最新消息').click()
    await page.waitForFunction(()=>{const el=document.querySelector('.thread');return el.scrollTop+el.clientHeight>=el.scrollHeight-2})
    assert.deepEqual(errors,[])
    console.log('流式 Markdown、命令分组、行号定位、用量自动与手动刷新、队列暂停与撤回、连续发送与停止保护、回到底部通过。')
  } catch (error) {
    await page.screenshot({path:join(output,'stream-error.png')})
    throw error
  } finally {await app.close()}
}

async function liveContinuity() {
  const directory=join(temp,'profile-live-continuity','assistant-v1')
  await mkdir(directory,{recursive:true})
  const digest=createHash('sha256').update(process.platform==='win32'?root.toLowerCase():root).digest('hex')
  await writeFile(join(directory,digest+'-cursor.jsonl'),JSON.stringify({
    key:'sample',id:'fixture',first:true,title:'采样周期换算',input:'示例传感器的周期是多少？',
    text:'示例传感器的采样周期为 25 ms。',model:'离线示例',
  })+'\n')
  const {app,page}=await launch('live-continuity')
  const panel=page.locator('#assistant-panel')
  const chat=page.getByLabel('给助手发送消息')
  const issue=panel.locator('.error-message')
  async function waitFor(target) {
    await target.or(issue).first().waitFor({timeout:90000})
    if(await issue.count()) throw Error(await issue.innerText())
  }
  try {
    await page.evaluate(root=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','cursor')
      localStorage.setItem('chert.assistantWidth','418')
      localStorage.setItem('chert.chat.models.'+JSON.stringify([root,'cursor']),
        JSON.stringify({version:2,models:[{id:'auto',label:'Auto',efforts:[]}],model:'auto'}))
    },root)
    await open(page,'cursor')
    await panel.locator('article').waitFor()
    await connect(page,'codex')
    assert.equal((await sample(app.process().pid)).cli,0)
    await button(panel,'加载 Codex 模型').click()
    await waitFor(panel.locator('.model[data-agent="codex"][data-connected=true]:enabled'))
    await page.keyboard.press('Escape')
    await chat.fill('把示例中的采样周期换算成频率。只用一行纯文本回答，单位用 Hz，不用工具。')
    await chat.press('Enter')
    await button(panel,'附带摘录发送').click()
    await waitFor(page.locator('#assistant-panel[data-steering=true]'))
    await chat.fill('请在结尾附上“换算完成”。')
    await chat.press('Control+Enter')
    await waitFor(panel.locator('.instruction'))
    if (process.argv.includes('--park')) {
      await button(panel,'关闭助手').click()
      await panel.waitFor({state:'hidden'})
      await page.waitForFunction(()=>document.querySelector('.assistant-toggle')?.dataset.status==='已完成',undefined,{timeout:90000})
      await page.screenshot({path:join(output,'background-live-done.png')})
      await button(page,'查看任务').click()
      await panel.locator('.instruction').waitFor()
    }
    await waitFor(page.locator('#assistant-panel[data-busy=false]'))
    const answer=await panel.locator('article').last().innerText()
    assert.match(answer,/40[\\\s]*Hz/i)
    assert.match(await panel.locator('article').last().locator('.reply').innerText(),/换算完成/)
    await page.mouse.move(50,50)
    await panel.screenshot({path:join(output,'continuity-live-codex.png')})
    await button(page,'关闭助手').click()
    await panel.waitFor({state:'hidden'})
    assert.equal((await sample(app.process().pid)).cli,0)
    await open(page,'cursor')
    await panel.locator('.instruction').waitFor()
    assert.equal(await panel.locator('article').count(),2)
    assert.equal(await panel.locator('.model').getAttribute('data-agent'),'codex')
    console.log('真实 Codex 接收离线摘录并回答 40 Hz，追加指令生效、历史重开与进程回收通过。')
  } catch(error) {
    await panel.screenshot({path:join(output,'continuity-live-error.png')})
    throw error
  } finally {await app.close()}
}

async function exerciseBackground() {
  const {app,page} = await launch('background')
  const panel = page.locator('#assistant-panel')
  const chat = page.getByLabel('给助手发送消息',{exact:true})
  const trigger = button(page,'Chert Agent')
  const dot = trigger.locator('.agent-dot')
  async function captureTitlebar(name) {
    await page.mouse.move(20,170)
    const buttons = page.locator('.theme-trigger svg')
    const [agent,theme] = await buttons.evaluateAll(nodes=>nodes.map(node=>{
      const {color,strokeWidth}=getComputedStyle(node)
      return {color,strokeWidth,height:node.getBoundingClientRect().height}
    }))
    assert.deepEqual(agent,theme)
    const rect = await trigger.boundingBox()
    await page.screenshot({path:join(output,'toolbar-'+name+'.png'),clip:{
      x:rect.x-136,y:0,width:350,height:Math.ceil(rect.y+rect.height+6)
    }})
  }
  const errors = []
  page.on('pageerror',error => errors.push(error.message))
  const shot = async name => {
    await page.mouse.move(20,170)
    await panel.screenshot({path:join(output,'background-'+name+'.png'),animations:'disabled'})
  }
  const send = async message => { await chat.fill(message); await chat.press('Enter') }
  try {
    await app.evaluate(({ipcMain})=>{
      ipcMain.removeHandler('chert:assistant')
      const rows = [{key:'sensor',title:'采样周期与边界检查'},{key:'frame',title:'诊断报文格式'}]
      const turns = {sensor:[],frame:[{key:'read',agent:'codex',session:'frame',input:'报文的计数器占几位？',text:'低 **4 位** 是计数器，取值范围为 0 到 15。'}]}
      globalThis.log = []
      ipcMain.handle('chert:assistant',async ({sender},request)=>{
        if (request.action==='reference') return process.getBuiltinModule('node:fs/promises').readFile(request.path)
        const {action,agent,root,session,input} = request
        const emit = event=>sender.send('chert:assistantEvent',{root,agent,...event})
        if (action==='preferences') return {access:'auto'}
        if (action==='sessions') return agent==='codex' ? rows : []
        if (action==='history') {
          const row = rows.find(item=>item.key===session) || rows[0]
          return {session:row.key,title:row.title,turns:turns[row.key],before:0}
        }
        if (action==='usage') return {limits:[],at:Date.now()}
        if (action==='disconnect') return
        globalThis.log.push([action,session,input || request.token])
        if (action==='steer') return {delivered:true}
        if (action==='decide') {emit({type:'approval'});return}
        if (action==='stop') {globalThis.finish(true);return}
        if (action!=='send' || globalThis.running) throw Error('unexpected '+action)
        globalThis.running=true
        emit({type:'ready',version:'test'})
        emit({type:'steerReady',enabled:input!=='不支持追加'})
        emit({type:'text',text:'正在检查采样周期和溢出边界。'})
        globalThis.ask=()=>emit({type:'approval',token:'sample',details:'运行采样模块的单元测试'})
        const stopped=input.startsWith('检查') || input==='不支持追加' ? await new Promise(resolve=>{globalThis.finish=resolve}) : false
        const turn={session,key:'turn'+globalThis.log.length,agent,model:'GPT-5.5',input,text:'已完成边界检查。',stopped}
        turns[session].push(turn)
        globalThis.running=false
        return {...turn,connected:true}
      })
    })
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','400')
    })
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('浅色',{exact:true}).click()
    await open(page,'codex')
    if (process.argv.includes('--release')) {
      await chat.fill('保留这份草稿和引用')
      await button(panel,'添加上下文').click()
      await page.getByRole('button',{name:/当前文件.*signal.txt/}).click()
      await panel.locator('.attachment').waitFor()
      for (const delay of [800,31500]) {
        await button(panel,'关闭助手').click()
        await panel.waitFor({state:'hidden'})
        await wait(delay)
        assert.equal(await panel.count(),delay>30000 ? 0 : 1)
        await open(page,'codex')
        assert.equal(await chat.innerText(),'保留这份草稿和引用')
        assert.equal(await panel.locator('.attachment').count(),1)
      }
      await shot('restore')
      await button(panel,'移除 signal.txt').click()
    }
    await send('检查采样模块')
    await panel.getByText('正在检查采样周期和溢出边界。').waitFor()
    assert.equal(await dot.count(),0)
    await captureTitlebar('active')
    await chat.fill('原任务草稿')
    await button(panel,'历史会话').click()
    await panel.getByText('诊断报文格式',{exact:true}).click()
    await panel.getByText('报文的计数器占几位？').waitFor()
    await chat.fill('帮我补充一个计数器回绕的例子。')
    await chat.press('Enter')
    await shot('history')
    await button(panel,'新建对话').click()
    await chat.fill('另一个草稿')
    await button(panel,'返回原会话').click()
    assert.equal(await chat.innerText(),'原任务草稿')
    assert.equal(await app.evaluate(()=>globalThis.log.length),1)
    await button(panel,'关闭助手').click()
    await panel.waitFor({state:'hidden'})
    assert.equal(await panel.locator('.thread').count(),0)
    assert.equal(await trigger.getAttribute('data-status'),'运行中')
    assert.equal(await dot.count(),0)
    await app.evaluate(()=>globalThis.ask())
    await button(page,'查看任务').waitFor()
    assert.equal(await trigger.getAttribute('data-status'),'待审批')
    assert.equal(await dot.count(),0)
    await page.screenshot({path:join(output,'background-approval.png')})
    await button(page,'查看任务').click()
    await shot('permission')
    await button(panel,'拒绝').click()
    assert.deepEqual(await app.evaluate(()=>globalThis.log[1]),['decide','sensor','sample'])
    await send('补充零值用例')
    await send('检查上限')
    await send('记录测试结果')
    const rows=panel.locator('.queued > div')
    await button(rows.last(),'调整消息顺序').dragTo(rows.first())
    assert.match(await rows.first().innerText(),/记录测试结果/)
    await button(rows.first(),'调整消息顺序').press('ArrowDown')
    await button(rows.first(),'立即发送').click()
    await panel.locator('.instruction').waitFor()
    assert.deepEqual(await app.evaluate(()=>globalThis.log.at(-1)),['steer','sensor','补充零值用例'])
    await shot('queue')
    await button(rows.first(),'编辑排队消息').click()
    const edit=page.getByLabel('编辑待发送消息',{exact:true})
    await edit.fill('更新测试记录')
    await shot('edit')
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('深色',{exact:true}).click()
    await shot('edit-dark')
    const divider=page.getByRole('separator',{name:'调整助手宽度'})
    await divider.press('Home')
    assert.ok(await rows.evaluateAll(nodes=>nodes.every(row=>row.scrollWidth<=row.clientWidth+1)))
    await divider.dblclick()
    await app.evaluate(()=>globalThis.finish(false))
    await panel.locator('.submit.stop').waitFor({state:'detached'})
    assert.equal(await app.evaluate(()=>globalThis.log.length),3)
    await button(panel,'保存排队消息').click()
    await page.waitForFunction(()=>document.querySelector('.submit.stop') && !document.querySelector('.queued'))
    assert.deepEqual(await app.evaluate(()=>globalThis.log.slice(-2)),[['send','sensor','更新测试记录'],['send','sensor','检查上限']])
    await button(panel,'关闭助手').click()
    await panel.waitFor({state:'hidden'})
    await app.evaluate(()=>globalThis.finish(false))
    await button(page,'查看任务').waitFor()
    await dot.waitFor()
    assert.ok((await dot.boundingBox()).width<=5)
    await captureTitlebar('result')
    await page.locator('.notification-preview').screenshot({path:join(output,'background-done.png')})
    await button(page,'查看任务').click()
    await dot.waitFor({state:'detached'})
    await captureTitlebar('read')
    await button(panel,'历史会话').click()
    await panel.getByText('诊断报文格式',{exact:true}).click()
    await page.waitForFunction(()=>document.querySelector('.agent-input')?.innerText.includes('计数器回绕'))
    await send('不支持追加')
    await panel.locator('.submit.stop').waitFor()
    await send('只输出结论')
    await chat.fill('尚未发送的内容')
    await button(panel,'立即发送').click()
    await button(panel,'保留排队').click()
    await button(panel,'立即发送').click()
    await button(panel,'停止并发送').click()
    await panel.locator('.submit.stop').waitFor({state:'detached'})
    assert.equal(await chat.innerText(),'尚未发送的内容')
    assert.equal(await panel.locator('.queued').count(),0)
    assert.deepEqual(await app.evaluate(()=>globalThis.log.at(-1)),['send','frame','只输出结论'])
    await send('检查新任务')
    await panel.locator('.submit.stop').waitFor()
    await button(panel,'新建对话').click()
    await chat.fill('跨会话保留这段草稿')
    await app.evaluate(()=>globalThis.finish(false))
    await button(panel,'继续此对话').click()
    await page.waitForFunction(()=>document.querySelector('.agent-input')?.innerText.includes('跨会话保留'))
    assert.equal(await panel.locator('article').count(),0)
    assert.equal(await dot.count(),0)
    await button(panel,'关闭助手').click()
    await panel.waitFor({state:'hidden'})
    assert.equal(await dot.count(),0)
    await trigger.click()
    await button(panel,'历史会话').click()
    const unread = panel.locator('.entry').filter({hasText:'诊断报文格式'})
    await unread.getByText('未读',{exact:true}).waitFor()
    await shot('unread')
    await unread.locator('.open').click()
    assert.equal(await dot.count(),0)
    assert.equal((await sample(app.process().pid)).cli,0)
    assert.deepEqual(errors,[])
    console.log('后台运行、审批与完成通知、历史浏览、隔离草稿、编辑与排序、立即追加和中断确认通过。')
  } catch(error) {
    await page.screenshot({path:join(output,'background-error.png')})
    throw error
  } finally { await app.close() }
}

async function exerciseContinuity() {
  const {app,page} = await launch('continuity')
  const panel = page.locator('#assistant-panel')
  const chat = page.getByLabel('给助手发送消息')
  const shot = async name => {
    await page.mouse.move(50,50)
    await panel.screenshot({path:join(output,'continuity-'+name+'.png'), animations:'disabled'})
  }
  const errors = []
  page.on('pageerror', error=>errors.push(error.message))
  try {
    await app.evaluate(({ipcMain})=>{
      ipcMain.removeHandler('chert:assistant')
      const turns = [{key:'a',input:'检查采样周期的单位',text:'采样周期为 **10 ms**。建议将配置值和注释的单位统一为毫秒。',model:'GPT-5.5',agent:'codex',session:'one'}]
      globalThis.requests = []
      ipcMain.handle('chert:assistant',async ({sender},q)=>{
        const emit = event=>sender.send('chert:assistantEvent',{root:q.root,agent:q.agent,...event})
        if (q.action==='preferences') return {access:'auto'}
        if (q.action==='reference') return process.getBuiltinModule('node:fs/promises').readFile(q.path)
        if (q.action==='history') return {session:'one',title:'采样周期与边界检查',turns,before:0}
        if (q.action==='sessions') return q.agent==='codex' ? [{key:'one',title:'采样周期与边界检查',count:turns.length}] : []
        if (q.action==='disconnect') return
        if (q.action==='usage') return {limits:[],at:Date.now()}
        if (q.action==='steer') {globalThis.steered=q.input; return {delivered:true}}
        if (q.action==='stop') {globalThis.finish(true); return}
        if (q.action!=='send') throw Error(q.action)
        globalThis.requests.push(q)
        emit({type:'ready',version:'test'})
        const hold=q.input.startsWith('检查边界') || q.input==='检查输入'
        const reply=hold?'我会先核对零值、上限和溢出情况。':q.input==='仅列出问题'?'已停止之前的任务。':'建议覆盖 **0 ms**、**10 ms** 和最大周期，分别验证禁用、常规采样和上限处理。'
        const result={key:'r'+turns.length,input:q.input,session:'one',agent:q.agent,model:q.model,connected:true,text:reply}
        if (hold) {
          emit({type:'steerReady',enabled:q.input!=='检查输入'})
          emit({type:'text',text:reply})
          result.stopped=await new Promise(resolve=>{globalThis.finish=resolve})
        }
        turns.push(result)
        return result
      })
    })
    await page.evaluate(root=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','417')
      for (const [agent,model] of [['codex','GPT-5.5'],['cursor','Composer 2.5']]) {
        localStorage.setItem('chert.chat.models.'+JSON.stringify([root,agent]),JSON.stringify({model,models:[{id:model,label:model,efforts:[]}],version:2}))
      }
    },root)
    await button(page,'切换主题').click()
    await page.locator('.theme-menu').getByText('浅色',{exact:true}).click()
    await open(page,'codex')
    await panel.locator('.question').waitFor()
    await chat.fill('保留这份草稿和引用')
    await button(page,'添加上下文').click()
    await page.getByRole('button',{name:/当前文件.*signal.txt/}).click()
    await button(page,'新建对话').click()
    await panel.locator('.empty').waitFor()
    await chat.fill('检查诊断报文')
    await button(page,'历史会话').click()
    const history=panel.locator('#agent-history')
    await history.getByText('草稿',{exact:true}).waitFor()
    await history.locator('.open').first().click()
    await panel.locator('.attachment').waitFor()
    assert.equal(await chat.textContent(),'保留这份草稿和引用')
    await button(page,'历史会话').click()
    await history.getByText('检查诊断报文',{exact:true}).waitFor()
    await shot('drafts')
    await button(history,'删除 检查诊断报文').click()
    await button(history,'确认删除').click()
    await history.getByText('检查诊断报文',{exact:true}).waitFor({state:'detached'})
    await button(page,'关闭会话列表').click()
    await button(panel,'编辑并重发').first().click()
    assert.equal(await chat.textContent(),'检查采样周期的单位')
    await chat.fill('检查采样周期，并补充边界测试建议。')
    await shot('edit')
    await button(page,'取消重发').click()
    assert.equal(await chat.textContent(),'保留这份草稿和引用')
    await button(panel,'重新生成').first().click()
    await connect(page,'cursor')
    const picker=page.getByRole('dialog',{name:'模型与强度'})
    const option=button(picker,'Composer 2.5')
    await option.waitFor()
    assert.equal(await panel.locator('.model').getAttribute('data-agent'),'codex')
    await option.click()
    await panel.locator('.model[data-agent=cursor]').waitFor()
    await page.keyboard.press('Escape')
    await chat.fill('再帮我梳理一下边界用例。')
    await chat.press('Enter')
    const excerpt=panel.getByLabel('交接内容')
    const confirmation=panel.getByRole('dialog',{name:'发送确认'})
    await confirmation.waitFor()
    assert.equal(await excerpt.count(),0)
    await shot('handoff')
    await checkChatSurface(panel.locator('.excerpt'))
    await confirmation.screenshot({path:join(output,'continuity-card.png')})
    await button(confirmation,'编辑').click()
    assert.match(await excerpt.inputValue(),/10 ms/)
    assert.equal(await excerpt.evaluate(node=>getComputedStyle(node).resize),'none')
    await shot('edit-handoff')
    const divider=page.getByRole('separator',{name:'调整助手宽度'})
    await divider.press('Home')
    await excerpt.fill('很长的摘录 '.repeat(800))
    assert.ok(await excerpt.evaluate(node=>node.scrollHeight>node.clientHeight))
    assert.ok(await confirmation.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
    await divider.press('End')
    await divider.dblclick()
    await button(panel,'取消发送').click()
    assert.equal(await app.evaluate(()=>globalThis.requests.length),0)
    await chat.press('Enter')
    await button(confirmation,'编辑').click()
    await excerpt.fill('采样周期为 10 ms。')
    await button(confirmation,'完成').click()
    await button(panel,'附带摘录发送').click()
    await panel.locator('article').nth(1).waitFor()
    const first=await app.evaluate(()=>globalThis.requests[0])
    assert.deepEqual([first.session,first.agent,first.logAgent,first.handoff,first.model],['one','cursor','codex','采样周期为 10 ms。','Composer 2.5'])
    await panel.locator('.attachment').waitFor()
    for (const theme of ['浅色','深色']) {
      if (theme === '深色') {
        await button(page,'切换主题').click()
        await page.locator('.theme-menu').getByText('深色',{exact:true}).click()
      }
      await shot(theme === '浅色' ? 'mixed' : 'mixed-dark')
      await checkChatSurface(panel)
      for (const selector of ['.composer','.question','.attachment']) await checkChatSurface(panel.locator(selector))
    }
    await button(panel,'移除 signal.txt').click()
    await chat.fill('检查边界条件')
    await chat.press('Enter')
    await panel.getByText('我会先核对零值、上限和溢出情况。').waitFor()
    await chat.fill('下一步补充测试')
    await chat.press('Enter')
    await chat.fill('先不要修改文件，只给出结论。')
    await chat.press('Control+Enter')
    await panel.locator('.instruction').waitFor()
    assert.equal(await app.evaluate(()=>globalThis.steered),'先不要修改文件，只给出结论。')
    assert.equal(await panel.locator('.queued > div').count(),1)
    await chat.fill('也检查一下负数')
    await shot('steer')
    const bubbles = await panel.locator('article').last().locator('.question').evaluateAll(nodes=>nodes.map(node=>{
      const style = getComputedStyle(node)
      return [style.backgroundColor,style.borderRadius,style.padding,style.borderLeftWidth]
    }))
    assert.equal(bubbles.length,2)
    assert.deepEqual(bubbles[0],bubbles[1])
    assert.equal(bubbles[1][3],'0px')
    await button(panel,'取消排队').click()
    await app.evaluate(()=>globalThis.finish(false))
    await panel.locator('.typing').waitFor({state:'detached'})
    await chat.fill('检查输入')
    await chat.press('Enter')
    await panel.locator('.typing').waitFor()
    await chat.fill('仅列出问题')
    await button(page,'立即追加').click()
    await button(page,'停止并发送').click()
    await panel.getByText('已停止之前的任务。',{exact:true}).waitFor()
    assert.deepEqual(await app.evaluate(()=>globalThis.requests.map(q=>q.input)),['再帮我梳理一下边界用例。','检查边界条件','检查输入','仅列出问题'])
    assert.equal((await sample(app.process().pid)).cli,0)
    assert.deepEqual(errors,[])
    console.log('跨助手预览和交接、历史编辑、重发、草稿与附件、追加和排队、停止后接续通过。模拟环境未启动 CLI。')
  } catch(error) {
    await shot('error')
    throw error
  } finally { await app.close() }
}

async function exerciseDiscovery() {
  const directory = join(temp,'profile-discovery','assistant-v1')
  await mkdir(directory,{recursive:true})
  const digest = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')
  const now = Date.now()
  const turns = Array.from({length:65},(_,index) => ({
    key:'sensor-'+index,id:'sensor-private',session:'sensor',agent:'codex',model:'GPT-5.5',
    first:index === 0,title:index === 0 ? '采样周期与边界检查' : undefined,
    input:'核对通道 '+index+' 的配置',text:'通道 '+index+' 的采样周期是 10 ms。',updated:now-(70-index)*60000,
  }))
  Object.assign(turns[5],{input:'信号采样周期是多少？',text:'默认每 **10 ms** 采样一次。'})
  Object.assign(turns[6],{input:'帮我检查一下延迟。',text:'连续两次采样都有效时，最迟 **20 ms** 更新。'})
  Object.assign(turns[7],{input:'如果接收中断了呢？',steers:['也看下超时边界。'],text:'建议单独记录最后一帧的接收时间。'})
  Object.assign(turns[8],{input:'哪些情况需要测试？',text:'重点测 **计数器回绕** 和超时边界。先用 15、0、1 验证连续接收。'})
  const progress = turns[8].text
  turns[8].steps = [{at:progress.length,kind:'read',label:'读取文件',status:'completed'}]
  turns[8].text += '\n\n已覆盖三组测试。'
  turns[8].duration = 83000
  Object.assign(turns[9],{input:'接着检查校验位。'})
  turns.push({key:'frame',id:'frame-private',first:true,title:'接收报文解析',input:'信号里哪些位需要保留？',
    text:'低 **4 位** 是滚动计数器，取值区间为 0 到 15。\n\n在 `Frame.c:15` 中，掩码 `0x0F` 只保留最低四位。\n\n```c\nuint8_t count = byte & 0x0Fu;\n```',updated:now-3000})
  turns.push({key:'frame2',id:'frame-private',session:'frame',first:false,input:'还有哪些边界需要注意？',
    text:'除了超时，还需要覆盖 **计数器回绕**。\n\n- 15 → 0 是正常跳转。\n- 15 → 1 表示可能漏了一帧。\n- 0 → 0 可能是重复帧。',updated:now})
  const message = '我会先读一下报文格式。\n\n'
  const latest = turns.at(-1)
  latest.finalOffset = message.length
  latest.text = message + latest.text
  latest.duration = 3700
  await writeFile(join(directory,digest+'-codex.jsonl'),turns.map(turn=>JSON.stringify(turn)+'\n').join(''))
  await writeFile(join(directory,digest+'-antigravity.jsonl'),JSON.stringify({
    key:'period',id:'another-private',first:true,title:'通信测试用例',input:'补一个计数器回绕用例',text:'用例已补齐。',updated:now-420000,
  })+'\n')
  const sampleFile = join(root,'Frame.c')
  await writeFile(sampleFile,`#include <stdint.h>
#include <stdbool.h>

#define COUNTER_MASK   0x0Fu
#define TIMEOUT_MS     20u

typedef struct {
    uint32_t last_rx_ms;
    uint8_t counter;
    bool ready;
} FrameState;

static uint8_t read_counter(uint8_t byte)
{
    return byte & COUNTER_MASK;
}

bool accept_frame(FrameState *state,
                  uint8_t byte, uint32_t now)
{
    const uint8_t count = read_counter(byte);

    if (state->ready) {
        // The counter wraps from 15 to 0.
        uint8_t next = read_counter(state->counter + 1u);
        if (count != next) {
            return false;
        }
    }

    state->counter = count;
    state->last_rx_ms = now;
    state->ready = true;
    return true;
}

bool expired(const FrameState *state, uint32_t now)
{
    return state->ready &&
           now - state->last_rx_ms >= TIMEOUT_MS;
}
`)
  const {app,page} = await launch('discovery',{},sampleFile)
  const panel = page.locator('#assistant-panel')
  const card = panel.locator('#agent-history')
  const chat = page.getByLabel('给助手发送消息',{exact:true})
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  const shot = async (name, target=panel) => {
    await page.mouse.move(20,150)
    await target.screenshot({path:join(output,'p1-'+name+'.png'),animations:'disabled',caret:'hide'})
  }
  try {
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','418')
    })
    await open(page,'codex')
    await button(page,'切换主题').click()
    await page.getByRole('menuitemradio',{name:'深色',exact:true}).click()
    const latest = panel.locator('article[data-turn="frame2"]')
    await latest.waitFor()
    assert.doesNotMatch(await latest.innerText(),/我会先读/)
    assert.match(await latest.innerText(),/超时/)
    await latest.locator('.process-toggle').click()
    assert.match(await latest.innerText(),/我会先读/)
    await latest.locator('.process-toggle').click()
    await checkChatSurface(panel)
    await checkChatSurface(panel.locator('.question'))
    await checkChatSurface(panel.locator('.composer'))
    await shot('dark',page)
    await chat.fill('这一条先保留')
    await chat.press('Control+f')
    const search = card.getByLabel('搜索历史会话')
    await search.fill('计数器回绕')
    await card.locator('.hit').first().waitFor()
    assert.equal(await card.locator('.hit').count(),1)
    await button(card,'仅搜索当前会话').click()
    await card.locator('.hit').nth(2).waitFor()
    assert.doesNotMatch(await card.innerText(),/\*\*/)
    await shot('search')
    await search.fill('超时边界')
    await card.locator('.hit').filter({hasText:'追加'}).waitFor()
    await search.fill('通道')
    await button(card,'显示更多消息').click()
    await card.locator('.hit').nth(47).waitFor()
    await search.fill('计数器回绕')
    await card.locator('.hit').filter({hasText:'第 9 轮'}).click()
    const target = panel.locator('article[data-turn="sensor-8"]')
    await target.waitFor()
    await page.waitForFunction(()=>CSS.highlights.has('chert-chat-match'))
    assert.equal(await page.evaluate(()=>[...CSS.highlights.get('chert-chat-match')][0].toString()),'计数器回绕')
    assert.equal(await target.locator('.process-toggle').getAttribute('aria-expanded'),'true')
    assert.match(await target.locator('.process-toggle').innerText(),/共耗时 1 分 23 秒/)
    const recent = button(panel,'返回最近对话')
    await recent.waitFor()
    const panelBox = await panel.boundingBox()
    const backBox = await recent.boundingBox()
    assert.ok(backBox.x > panelBox.x && backBox.x + backBox.width < panelBox.x + panelBox.width)
    await shot('match')
    await recent.click()
    await panel.locator('article[data-turn="sensor-64"]').waitFor()
    await chat.press('Control+f')
    await search.fill('计数器回绕')
    await search.press('Enter')
    await target.waitFor()
    await button(target,'从此处创建分支').click()
    await panel.locator('.origin').waitFor()
    await panel.locator('.origin').scrollIntoViewIfNeeded()
    await shot('source')
    assert.equal(await panel.locator('article').count(),4)
    assert.doesNotMatch(await panel.locator('.thread').textContent(),/校验位|通道 64/)
    await chat.fill('在这里单独补齐回绕测试。')
    await chat.press('Enter')
    await panel.locator('.excerpt').waitFor()
    await shot('branch')
    await button(panel,'编辑').click()
    const excerpt = panel.getByLabel('交接内容')
    assert.match(await excerpt.inputValue(),/计数器回绕/)
    assert.doesNotMatch(await excerpt.inputValue(),/校验位|通道 64/)
    await button(panel,'取消发送').click()
    await button(panel,'历史会话').click()
    await card.getByText('接收报文解析',{exact:true}).click()
    await page.waitForFunction(()=>document.querySelector('.agent-input')?.innerText.includes('这一条先保留'))
    await button(panel,'历史会话').click()
    await card.getByText('采样周期与边界检查 · 分支',{exact:true}).click()
    await panel.locator('.origin').waitFor()
    assert.equal(await chat.innerText(),'在这里单独补齐回绕测试。')
    assert.equal((await sample(app.process().pid)).cli,0)
    assert.deepEqual(errors,[])
    console.log('正文跨助手和会话内搜索、追加命中、翻页定位、分支与草稿隔离、深色主题通过。')
  } catch(error) {
    await page.screenshot({path:join(output,'p1-error.png')})
    throw error
  } finally {await app.close()}
}

async function exerciseHistory() {
  const directory = join(temp,'profile-history','assistant-v1')
  await mkdir(directory,{recursive:true})
  const digest = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')
  const now = Date.now()
  const records = [
    {key:'a',id:'first-thread',first:true,input:'检查采样范围',text:'采样范围上限为 255。'},
    {key:'b',id:'second-thread',first:true,input:'检查通道名，核对类型，最后确认单位。',text:'已核对 channel_id、uint8_t 和 bit。',updated:now,
      attachments:['signal.txt#L3-L3','signal.txt#L4-L4','signal.txt#L5-L5'],offsets:[5,10,17]},
    {key:'c',id:'first-thread',session:'a',first:false,input:'补充边界检查',text:'边界检查完成。',updated:now-1200000},
  ]
  await writeFile(join(directory,digest+'-codex.jsonl'),records.map(item=>JSON.stringify(item)+'\n').join(''))
  await writeFile(join(directory,digest+'-antigravity.jsonl'),JSON.stringify({
    key:'d',id:'another',first:true,input:'整理信号表和注释',text:'信号表已整理。',model:'Gemini Neon',duration:6500,updated:now-3600000,
  })+'\n')
  const {app,page} = await launch('history')
  const errors = []
  page.on('pageerror', error=>errors.push(error.message))
  try {
    await page.evaluate(()=>{
      localStorage.setItem('chert.assistant.setup','1')
      localStorage.setItem('chert.assistant','codex')
      localStorage.setItem('chert.assistantWidth','392')
    })
    await open(page,'codex')
    const panel = page.locator('#assistant-panel')
    const card = page.getByRole('dialog',{name:'历史会话'})
    const title = button(panel,'重命名当前会话')
    const name = panel.getByLabel('当前会话名称',{exact:true})
    await panel.getByText('边界检查完成。').waitFor()
    assert.equal(await panel.locator('article').count(),2)
    assert.equal(await title.textContent(),'检查采样范围')
    await title.click()
    await name.fill('未保存的修改')
    await name.press('Escape')
    assert.equal(await title.textContent(),'检查采样范围')
    await button(page,'历史会话').click()
    await button(page,'重命名 检查采样范围').click()
    await page.getByLabel('会话名称').fill('采样范围与边界测试')
    await button(page,'保存名称').click()
    await button(page,'重命名 采样范围与边界测试').waitFor()
    assert.equal(await title.textContent(),'采样范围与边界测试')
    await card.getByLabel('搜索历史会话').fill('检查通道名')
    assert.equal(await card.locator('.entry').count(),1)
    await card.getByLabel('搜索历史会话').press('Enter')
    await panel.getByText('已核对 channel_id、uint8_t 和 bit。').waitFor()
    assert.equal(await panel.locator('.question .inline').count(),3)
    await title.click()
    await name.fill('检查通道名与信号类型')
    await panel.locator('.heading').screenshot({path:join(output,'title-edit.png')})
    await name.press('Enter')
    await title.waitFor()
    assert.equal(await title.textContent(),'检查通道名与信号类型')
    const article = panel.locator('article[data-turn]').first()
    await article.evaluate(element => element.dataset.samePage = 'yes')
    await button(page,'关闭助手').click()
    await panel.waitFor({ state:'hidden' })
    await open(page,'codex')
    assert.equal(await article.getAttribute('data-same-page'),'yes','重开未改变的空闲会话应复用消息')
    assert.equal(await title.textContent(),'检查通道名与信号类型')
    await page.mouse.move(50,50)
    await page.screenshot({path:join(output,'inline-history.png')})
    await checkReferenceAlignment(panel.locator('.question'))
    await panel.locator('.question').screenshot({path:join(output,'inline-sent.png')})
    await panel.locator('.heading').screenshot({path:join(output,'title-saved.png')})
    await button(page,'历史会话').click()
    await card.getByText('检查通道名与信号类型',{exact:true}).waitFor()
    await card.getByText('采样范围与边界测试',{exact:true}).waitFor()
    await card.locator('.entry').nth(1).hover()
    assert.equal(await card.locator('.open').nth(1).evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)')
    await button(page,'重命名 采样范围与边界测试').focus()
    await panel.screenshot({path:join(output,'session-list.png')})
    await card.screenshot({path:join(output,'session-card.png')})
    await button(page,'删除 采样范围与边界测试').click()
    await button(page,'取消').click()
    await button(page,'删除 采样范围与边界测试').click()
    await button(page,'确认删除').click()
    await card.getByText('采样范围与边界测试',{exact:true}).waitFor({state:'detached'})
    await card.getByText('整理信号表和注释',{exact:true}).click()
    await panel.getByText('信号表已整理。').waitFor()
    assert.equal(await title.textContent(),'整理信号表和注释')
    const headers = await panel.evaluate(panel => {
      const row = panel.querySelector('.author')
      const name = [...row.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim() === 'Antigravity')
      const range = document.createRange()
      range.selectNodeContents(name)
      const original = panel.style.width
      try {
        return [260, 320, 360].map(width => {
          panel.style.width = width + 'px'
          const model = row.querySelector('small')
          const elapsed = row.querySelector('.elapsed')
          return { width: panel.offsetWidth, lines: range.getClientRects().length,
            fits: row.scrollWidth <= row.clientWidth && [model, elapsed].every(item =>
              item.clientWidth > 0 && item.scrollWidth <= item.clientWidth + 1) }
        })
      } finally { panel.style.width = original }
    })
    assert.deepEqual(headers, [260, 320, 360].map(width => ({ width, lines: 1, fits: true })))
    await button(page,'切换主题').click()
    await page.getByRole('menuitemradio',{name:'深色',exact:true}).click()
    await button(page,'历史会话').click()
    await card.getByText('整理信号表和注释',{exact:true}).hover()
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark')
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).filter),'none')
    await page.screenshot({path:join(output,'session-dark.png')})
    await button(page,'删除 整理信号表和注释').click()
    await card.screenshot({path:join(output,'session-delete.png')})
    await button(page,'确认删除').click()
    await panel.locator('.empty').waitFor()
    assert.equal(await panel.getByRole('group',{name:'Chert 工作台技能'}).count(),0)
    assert.equal(await panel.getByText(/解释选中代码|检查当前文件/).count(),0)
    assert.equal(await title.textContent(),'新对话')
    await title.click()
    await name.fill('信号接口检查')
    await button(panel,'保存当前会话名称').click()
    assert.equal(await title.textContent(),'信号接口检查')
    await button(page,'历史会话').click()
    await card.getByText(/检查通道名/).waitFor()
    assert.equal(await card.locator('.entry').count(),1)
    await button(card,'关闭会话列表').click()
    await app.evaluate(({BrowserWindow},root)=>{
      BrowserWindow.getAllWindows()[0].webContents.send('chert:assistantEvent',{
        root,agent:'antigravity',type:'warning',text:'无法插入代码引用，请重新选择。',
      })
    },root)
    const notice = panel.getByRole('alert')
    await notice.waitFor()
    assert.equal(await notice.locator('button').count(),1)
    await panel.screenshot({path:join(output,'agent-notice.png')})
    await notice.screenshot({path:join(output,'short-notice.png')})
    await button(panel,'关闭提示').click()
    await notice.waitFor({state:'detached'})
    await button(page,'切换主题').click()
    await page.getByRole('menuitemradio',{name:'浅色',exact:true}).click()
    const divider = page.getByRole('separator',{name:'调整助手宽度'})
    await divider.press('Home')
    assert.equal((await panel.boundingBox()).width,260)
    await app.evaluate(({BrowserWindow},root)=>{
      BrowserWindow.getAllWindows()[0].webContents.send('chert:assistantEvent',{
        root,agent:'antigravity',type:'warning',
        text:'无法读取以下引用的文件，请检查路径或重新选择。\n' +
          Array.from({length:12},(_,index)=>'src/controllers/SignalController/GeneratedSignalChannel'+(index+1)+'.cpp').join('\n'),
      })
    },root)
    const message = notice.locator('.error-message')
    await button(notice,'展开详情').waitFor()
    const collapsed = await message.boundingBox()
    await button(notice,'展开详情').click()
    assert.ok((await message.boundingBox()).height > collapsed.height)
    assert.ok(await message.evaluate(node=>node.scrollHeight > node.clientHeight && node.scrollWidth <= node.clientWidth+1))
    await page.mouse.move(50,50)
    await captureComposer(page,'long-notice')
    await button(notice,'收起').click()
    assert.equal((await message.boundingBox()).height,collapsed.height)
    await button(notice,'关闭提示').click()
    await notice.waitFor({state:'detached'})
    assert.equal((await sample(app.process().pid)).cli,0)
    assert.deepEqual(errors,[])
    console.log('本机会话列表、跨服务切换、搜索、重命名、确认删除、回看行内片段通过。')
  } catch (error) {
    await page.screenshot({path:join(output,'history-error.png')})
    throw error
  } finally {await app.close()}
}

async function traeDesktop(clean) {
  const { AgentPackages } = await import('../dist-shell/agentPackages.cjs')
  const extra = { PATH:join(process.env.SystemRoot,'System32')+';C:\\Program Files\\Git\\cmd' }
  if (clean) {
    const home = join(temp,'home')
    const cliHome = join(home,'.trae','cli')
    await mkdir(cliHome,{recursive:true})
    for (const key of Object.keys(env)) if (/^TRAE/i.test(key)) delete env[key]
    Object.assign(extra, { HOME:home, USERPROFILE:home, LOCALAPPDATA:home, APPDATA:home,
      TRAE_HOME:join(home,'.trae'), TRAECLI_HOME:cliHome, NO_OPEN_BROWSER:'1' })
    const packages = new AgentPackages(join(temp,'profile-trae','agent-cli'))
    const install = await packages.manage('trae',[root],1,'installCli',async()=>true,()=>{})
    assert.equal(install.installed,true)
    assert.equal((await packages.manage('trae',[root],1,'checkCli',async()=>false,()=>{})).upToDate,true)
    console.log('独立安装与更新检测通过',install.version)
  } else {
    const packages = new AgentPackages(join(process.env.APPDATA, 'Chert', 'agent-cli'))
    const cli = await packages.resolve('trae', [root]) || await executable('trae',[root])
    extra.PATH = join(cli,'..')+';'+extra.PATH
  }
  const code = join(root,'signal.c')
  const original = '#include <stdint.h>\n#define SAMPLE_PERIOD_MS 17u\n#define ADC_CHANNEL 6u\n\nuint32_t sample_period(void) { return SAMPLE_PERIOD_MS; }\n'
  await writeFile(code, original)
  const {app,page} = await launch('trae',extra,code)
  const panel = page.locator('#assistant-panel')
  const processes = async () => (await sample(app.process().pid)).items.filter(item=>/^traex$/i.test(item.name))
  const shot = name => panel.screenshot({path:join(output,'r13g-'+name+'.png'),animations:'disabled'})
  const error = panel.locator('.error-message')
  async function waitForResult(target) {
    await target.or(error).first().waitFor({timeout:90000})
    if (await error.isVisible()) throw Error(await error.textContent())
  }
  try {
    page.setDefaultTimeout(30000)
    assert.equal((await processes()).length,0)
    await button(page,'Chert Agent').click()
    await panel.locator('.choice').filter({hasText:'TRAE'}).click()
    await button(panel,'个人登录').waitFor()
    await button(panel,'企业登录').waitFor()
    await shot(clean ? 'managed' : 'setup')
    if (clean) await button(panel,'检查更新').waitFor()
    assert.equal((await processes()).length,0)
    await button(panel,'下一步').click()
    await button(panel,'跳过，直接使用').or(button(panel,'开始使用')).click()
    await button(panel,'权限模式').click()
    await button(panel,'工作区编辑').click()
    await button(panel,'选择模型和强度').click()
    if (clean) {
      await error.filter({hasText:/请先登录 TRAE/}).waitFor()
      await button(panel,'打开助手设置').waitFor()
      assert.equal((await processes()).length,0)
      await shot('login')
      console.log('无桌面版、无登录信息的 TRAE 安装、登录引导和进程回收通过')
      return
    }
    const selected = panel.locator('.catalog .option[aria-pressed=true]')
    await waitForResult(selected)
    const options = panel.locator('.list .option[title]')
    const initial = await selected.textContent()
    const alternate = options.filter({hasNotText:initial}).first()
    await alternate.click()
    await waitForResult(selected.filter({hasText:await alternate.textContent()}))
    await options.getByText(initial,{exact:true}).click()
    await waitForResult(selected.filter({hasText:initial}))
    await button(panel,'Plan').click()
    await waitForResult(panel.locator('.modes button[aria-pressed=true]').filter({hasText:'Plan'}))
    const clients = await processes()
    assert.ok(clients.length)
    console.log('TRAE models',await options.count(),'processes',clients.length,'private MiB',sum(clients))
    await shot('models')
    await button(panel,'选择模型和强度').click()
    const input = panel.getByLabel('给助手发送消息')
    async function ask(text, index) {
      await input.fill(text)
      await input.press('Enter')
      const reply = panel.locator('.thread .reply').nth(index)
      await waitForResult(reply)
      await waitForResult(page.locator('#assistant-panel[data-busy=false]'))
      return reply.innerText()
    }
    const response = await ask('只读查看 signal.c，告诉我采样周期和通道号，并给出源文件行号。仅用读取文件工具，不执行命令，不修改文件。请用中文简短回答。',0)
    await shot('answer')
    assert.match(response,/17/)
    assert.match(response,/6/)
    assert.equal(await readFile(code,'utf8'),original)
    await button(page,'关闭助手').click()
    await panel.waitFor({state:'hidden'})
    await wait(1200)
    assert.equal((await processes()).length,0)
    await button(page,'Chert Agent').click()
    await panel.locator('.thread .reply').first().waitFor()
    assert.equal((await processes()).length,0)
    const followUp = await ask('仅依据上一条回答，采样周期翻倍后是多少毫秒？不要调用工具，只回答数值和单位。',1)
    await shot('resume')
    assert.match(followUp,/34/)
    assert.equal(await readFile(code,'utf8'),original)
    console.log('TRAE read + resume verified, file unchanged')
  } catch (reason) {
    await shot('diagnostic')
    if (process.argv.includes('--expect-trae-denied') && reason.message.includes('当前账号没有 TRAE CLI')) {
      await button(panel,'打开助手设置').waitFor()
      assert.doesNotMatch(await panel.innerText(),/Automatic continuation/)
      assert.match(await panel.getByLabel('给助手发送消息').innerText(),/signal\.c/)
      assert.equal(await readFile(code,'utf8'),original)
      assert.equal((await processes()).length,0)
      console.log('TRAE 权益不足，原问题保留，未修改文件，进程已退出')
      return
    }
    throw reason
  } finally { await app.close() }
}

async function cleanCli(agent) {
  const kimi = agent === 'kimi'
  const label = kimi ? 'Kimi Code' : 'DeepSeek Harness'
  const { AgentPackages } = await import('../dist-shell/agentPackages.cjs')
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('此安装验收需要 Windows x64。')
  const packages = new AgentPackages(join(temp,'profile-'+agent,'agent-cli'))
  const install = await packages.manage(agent,[root],1,'installCli',async()=>true,()=>{})
  assert.equal(install.installed,true)
  console.log('已在独立测试目录安装',label,install.version)
  const home = join(temp,'home')
  await mkdir(home)
  const { skillStatus } = await import('../dist-shell/assistant.cjs')
  assert.equal((await skillStatus(home,true)).installed,true)
  const code = join(root,'signal.c')
  const original = '#define CHANNEL_ID 3u\n#define SAMPLE_PERIOD_MS 10u\n\nunsigned sample_period(void) {\n    return SAMPLE_PERIOD_MS;\n}\n'
  await writeFile(code,original)
  const requests = []
  const responses = ['我先核对采样周期的定义。','采样周期是 10 ms，我会只改这一项。',
    '已将 **采样周期** 从 10 ms 改为 **20 ms**，保留了原来的通道号。\n\n修改位置 [signal.c:2](signal.c:2)。',
    '通道号仍是 **3**，修改前的采样周期是 **10 ms**。']
  const tools = kimi ? [
    { name:'Read', input:{path:'signal.c'} },
    { name:'Edit', input:{path:'signal.c',old_string:'SAMPLE_PERIOD_MS 10u',new_string:'SAMPLE_PERIOD_MS 20u'} },
  ] : [
    { name:'read', input:{file_path:'signal.c'} },
    { name:'edit', input:{file_path:'signal.c',old_string:'SAMPLE_PERIOD_MS 10u',new_string:'SAMPLE_PERIOD_MS 20u',
      sandbox_permissions:'workspace-write',justification:'只修改采样周期'} },
  ]
  const authorization = Promise.withResolvers()
  const server = createServer(async (request,response) => {
    if (kimi && request.url !== '/coding/v1/chat/completions') {
      const route = new URL(request.url, 'http://127.0.0.1').pathname
      const verify = 'http://127.0.0.1:' + server.address().port + '/verify'
      let result = {}
      if (route === '/api/oauth/device_authorization') result = {
        device_code:'local-only',user_code:'TEST-1234',expires_in:180,interval:1,
        verification_uri:verify,verification_uri_complete:verify+'?user_code=TEST-1234',
      }
      else if (route === '/api/oauth/token') {
        await authorization.promise
        result = {access_token:'chert-local-fixture',refresh_token:'local-refresh',expires_in:3600,token_type:'Bearer'}
      } else if (route === '/coding/v1/models') {
        result = {data:[{id:'kimi-for-coding',name:'Kimi for Coding',limit:{context:262144,output:16400}}]}
      } else if (!['/coding/v1/client_configs','/coding/v1/me','/coding/v1/workspaces','/verify'].includes(route))
        return response.writeHead(404).end()
      response.setHeader('Content-Type','application/json')
      return response.end(JSON.stringify(result))
    }
    if (request.method !== 'POST' || (!kimi && !request.url.startsWith('/anthropic/v1/messages'))) return response.writeHead(404).end()
    if (request.headers['x-api-key'] !== 'chert-local-fixture' && request.headers.authorization !== 'Bearer chert-local-fixture')
      return response.writeHead(401).end()
    let data = ''
    for await (const chunk of request) data += chunk
    const body = JSON.parse(data)
    const index = requests.length
    requests.push(body)
    const text = responses[index], tool = tools[index]
    if (!text) return // Hold the last response until the user cancels.
    if (kimi) {
      response.writeHead(200,{'Content-Type':'text/event-stream'})
      const send = (delta,finish_reason=null) => response.write('data: '+JSON.stringify({
        id:'chatcmpl_'+index,object:'chat.completion.chunk',created:1780800000,model:body.model,
        choices:[{index:0,delta,finish_reason}],...(finish_reason?{usage:{prompt_tokens:123,completion_tokens:26,total_tokens:149}}:{})})+'\n\n')
      send({role:'assistant',content:text})
      if(tool) send({tool_calls:[{index:0,id:'toolu_'+index,type:'function',function:{name:tool.name,arguments:JSON.stringify(tool.input)}}]})
      send({},tool?'tool_calls':'stop')
      response.end('data: [DONE]\n\n')
      return
    }
    response.writeHead(200,{'Content-Type':'text/event-stream'})
    const send = (type,fields) => response.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n')
    send('message_start',{message:{id:'msg_'+index,type:'message',role:'assistant',model:body.model,content:[],
      stop_reason:null,stop_sequence:null,usage:{input_tokens:123,output_tokens:1}}})
    send('content_block_start',{index:0,content_block:{type:'text',text:''}})
    send('content_block_delta',{index:0,delta:{type:'text_delta',text}})
    send('content_block_stop',{index:0})
    if (tool) {
      send('content_block_start',{index:1,content_block:{type:'tool_use',id:'toolu_'+index,name:tool.name,input:{}}})
      send('content_block_delta',{index:1,delta:{type:'input_json_delta',partial_json:JSON.stringify(tool.input)}})
      send('content_block_stop',{index:1})
    }
    send('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:26}})
    send('message_stop',{})
    response.end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  let app
  try {
    const host = 'http://127.0.0.1:'+server.address().port
    for (const key of Object.keys(env)) if (/^(KIMI|MOONSHOT|DEEPSEEK|DSH)_/i.test(key)) delete env[key]
    const instance = await launch(agent,{
      HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,DSH_HOME:join(home,'.dsh'),DSH_AGENTS_HOME:join(home,'.agents'),
      DEEPSEEK_API_KEY:'',DEEPSEEK_BASE_URL:host+'/anthropic',
      KIMI_CODE_HOME:join(home,'.kimi-code'),KIMI_DISABLE_TELEMETRY:'1',KIMI_CODE_REGION_MARKER:'off',
      KIMI_CODE_OAUTH_HOST:host,KIMI_CODE_BASE_URL:host+'/coding/v1',NO_OPEN_BROWSER:'1',
      PATH:process.env.SystemRoot+'\\System32;C:\\Program Files\\Git\\cmd',
    },code)
    app = instance.app
    const { page } = instance
    page.setDefaultTimeout(30000)
    const panel = page.locator('#assistant-panel')
    const shot = async (name,element=panel) => {
      await page.mouse.move(50,90)
      await element.screenshot({path:join(output,(kimi?'r13c-':'r13b-')+name+'.png'),animations:'disabled'})
    }
    if (!kimi) await app.evaluate(({BrowserWindow,shell})=>{
      shell.openExternal = async url=>{
        if (!/^http:\/\/127\.0\.0\.1:\d+\/\?token=/.test(url)) throw Error('配置地址必须是本机地址。')
        const window = new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,partition:'deepseek-test'}})
        window.webContents.session.webRequest.onBeforeRequest((details,done)=>done({
          cancel:!(/^(https?|ws):\/\/127\.0\.0\.1:/.test(details.url) || /^(data|blob):/.test(details.url))
        }))
        await window.loadURL(url)
      }
    })
    await button(page,'Chert Agent').click()
    await panel.locator('.choice').filter({hasText:label}).click()
    const kimiProcesses = async () => (await sample(app.process().pid)).items.filter(item => /^kimi$/i.test(item.name))
    if (kimi) {
      await button(panel,'登录 Kimi Code').waitFor()
      await shot('setup')
      assert.equal((await kimiProcesses()).length,0)
      const deviceCode = panel.locator('.device code').getByText('TEST-1234')
      await button(panel,'登录 Kimi Code').click()
      await deviceCode.waitFor()
      await button(panel,'取消').click()
      await button(panel,'登录 Kimi Code').waitFor()
      await deviceCode.waitFor({state:'hidden'})
      assert.equal(await button(panel,'已登录').count(),0)
      await button(panel,'登录 Kimi Code').click()
      await deviceCode.waitFor()
      await shot('login')
      authorization.resolve()
      await button(panel,'已登录').waitFor()
      assert.equal((await kimiProcesses()).length,0)
    } else {
      await button(panel,'配置 DeepSeek').waitFor()
      await shot('setup')
      const [config] = await Promise.all([
        app.waitForEvent('window',{timeout:35000}),
        button(panel,'配置 DeepSeek').click(),
      ])
      await button(panel,'关闭配置页').waitFor()
      assert.match(await config.title(),/DeepSeek Harness/i)
      const welcome = config.getByRole('button',{name:/^(继续|Continue)$/})
      await welcome.waitFor({timeout:35000})
      await welcome.click()
      await config.getByRole('button',{name:/^(添加|Add).*API Key/i}).click()
      const keyField = config.locator('input[type=password],input[placeholder*="API" i]').first()
      await keyField.fill('chert-local-fixture')
      await config.getByRole('button',{name:/保存.*继续|Save and continue/i}).click()
      await keyField.waitFor({state:'hidden'})
      await config.close()
      await button(panel,'关闭配置页').click()
    }
    await button(panel,'下一步').click()
    await button(panel,'开始使用').click()
    await button(panel,'权限模式').click()
    await button(panel,'请求批准').click()
    await button(panel,'选择模型和强度').click()
    if (kimi) {
      await panel.locator('.catalog .option[aria-pressed=true]').filter({hasText:/kimi-for-coding/i}).waitFor()
      assert.equal(await panel.locator('.agents button').count(), Object.keys(agents).length)
      const connected = await kimiProcesses()
      assert.ok(connected.length > 0)
      console.log('Kimi 选择与登录结束后各 0 个进程，载入模型后',connected.length,'个进程，私有工作集',sum(connected),'MiB')
      await shot('models')
    } else {
      const strength = panel.locator('input[aria-label="思考强度"]')
      await strength.waitFor()
      const model = panel.locator('.catalog .option').filter({hasText:/v4-pro/i}).first()
      await model.click()
      await panel.locator('.catalog .option[aria-pressed=true]').filter({hasText:/v4-pro/i}).waitFor()
      await shot('models')
      await strength.press('ArrowLeft')
    }
    await panel.locator('.model:not([disabled])').waitFor()
    const input = panel.getByLabel('给助手发送消息')
    await input.fill('把采样周期改成 20 ms，保留我的通道号。')
    await input.press('Enter')
    await button(panel,'仅本次允许').waitFor()
    assert.equal(await readFile(code,'utf8'),original)
    assert.match(await panel.locator('.permission').innerText(),/SAMPLE_PERIOD_MS 20u/)
    if (kimi) {
      assert.match(await panel.locator('.permission').innerText(),/修改 signal\.c/)
      assert.doesNotMatch(await panel.innerText(),/已编辑 1 次/)
    }
    await shot('permission')
    await button(panel,'仅本次允许').click()
    await button(panel,'审阅变更 signal.c').waitFor()
    assert.equal(await readFile(code,'utf8'),original.replace('10u','20u'))
    assert.equal(await button(panel,'查看使用量').count(),0)
    await shot('answer')
    await button(panel,'审阅变更 signal.c').click()
    const review = page.locator('.agent-review')
    await button(review,'撤销修改').waitFor()
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1440,780))
    await shot('review',page)
    await button(review,'撤销修改').click()
    await page.getByRole('alertdialog').getByText('撤销修改',{exact:true}).click()
    await review.getByText('已撤销').waitFor()
    assert.equal(await readFile(code,'utf8'),original)
    assert.match(requests[0].model,kimi?/kimi-for-coding/:/pro/)
    assert.ok(JSON.stringify(requests[0]).includes('chert-workbench'),'工作台技能未加载')
    await button(panel,'查看上下文用量').click()
    await panel.locator('.popup.context .meter').waitFor()
    await shot('context')
    if (kimi) {
      await button(page, '切换主题').click()
      await page.getByRole('menuitemradio', { name: /深色/ }).click()
      await page.locator('html[data-theme=dark]').waitFor()
      await button(panel,'选择模型和强度').click()
      await panel.locator('.agents img[data-provider=kimi]').waitFor()
      await shot('dark')
      await button(panel,'选择模型和强度').click()
    }
    await page.evaluate(({root,agent})=>window.chert.assistant({action:'disconnect',root,agent}),{root,agent})
    if (kimi) assert.equal((await kimiProcesses()).length,0)
    await input.fill('刚才通道号和初始周期是多少？')
    await input.press('Enter')
    await panel.getByText(/通道号仍是/).waitFor()
    assert.ok(JSON.stringify(requests.at(-1).messages).includes('保留我的通道号'))
    await input.fill('现在停止测试')
    await input.press('Enter')
    for(let count=0;count<200 && requests.length<5;count++) await wait(50)
    assert.equal(requests.length,5)
    await button(panel,'停止回复').click()
    await button(panel,'停止回复').waitFor({state:'hidden'})
    if (kimi) {
      const beforeClose = timer()
      await button(page,'关闭助手').click()
      for (let count=0;count<40 && (await kimiProcesses()).length;count++) await wait(100)
      assert.equal((await kimiProcesses()).length,0)
      console.log('关闭面板后确认 Kimi 进程清零，含采样耗时',beforeClose(),'ms')
    }
    console.log(label,'独立安装、配置入口、模型、工具、审阅撤销、重连续问和停止通过。授权和模型使用本机模拟服务。')
  } finally {
    authorization.resolve()
    server.closeAllConnections()
    server.close()
    await app?.close()
  }
}

try {
  if (process.argv.includes('--media')) await exerciseMedia()
  else if (process.argv.includes('--clean-trae') || process.argv.includes('--live-trae')) await traeDesktop(process.argv.includes('--clean-trae'))
  else if (process.argv.includes('--clean-kimi')) await cleanCli('kimi')
  else if (process.argv.includes('--clean-deepseek')) await cleanCli('deepseek')
  else if (process.argv.includes('--live-cursor-usage')) await liveCursorUsage()
  else if (process.argv.includes('--cursor-usage')) await exerciseCursorUsage()
  else if (process.argv.includes('--clean-cursor')) await cleanCursor()
  else if (process.argv.includes('--live-models')) await liveModels()
  else if (process.argv.includes('--live-review')) await liveReview(process.argv[process.argv.indexOf('--live-review') + 1])
  else if (process.argv.includes('--context')) await exerciseContext()
  else if (process.argv.includes('--review')) await exerciseReview()
  else if (process.argv.includes('--reliability')) {
    await exerciseReferences()
    await exerciseReview(true)
  }
  else if (process.argv.includes('--live-continuity')) await liveContinuity()
  else if (process.argv.includes('--background')) await exerciseBackground()
  else if (process.argv.includes('--continuity')) await exerciseContinuity()
  else if (process.argv.includes('--discovery')) await exerciseDiscovery()
  else if (process.argv.includes('--history')) await exerciseHistory()
  else if (process.argv.includes('--switch')) await switchAgents()
  else if (!process.argv.includes('--sample') && !process.argv.includes('--stream')) await exercise()
  if (!['--media','--live-trae','--clean-trae','--clean-kimi','--clean-deepseek','--reliability','--discovery','--background','--context','--review','--switch','--continuity','--live-continuity','--history','--live-review','--live-models','--clean-cursor','--cursor-usage','--live-cursor-usage'].some(flag => process.argv.includes(flag)) && (!live || process.argv.includes('--sample'))) {
    if (!process.argv.includes('--sample') && !process.argv.includes('--stream')) {
      await exerciseMedia()
      await exerciseCursorUsage()
      await exerciseContinuity()
      await exerciseBackground()
      await exerciseDiscovery()
      await exerciseReferences()
      await exerciseReview()
      await exerciseReview(true)
    }
    if (!process.argv.includes('--stream')) await exerciseHistory()
    if (!process.argv.includes('--stream')) await replayEdits()
    await exerciseConversation()
  }
  if (live && !process.argv.includes('--switch')) {
    for (const agent of ['antigravity', 'codex']) {
      if (process.argv.includes('--only-codex') && agent !== 'codex') continue
      if (!process.argv.includes('--ui-only')) await standalone(agent)
      await desktop(agent)
    }
  }
  assert.equal(await readFile(file, 'utf8'), source)
} finally {
  observer.stdin.end('quit\n')
  await rm(temp, { recursive: true, force: true, maxRetries: 6 })
}
