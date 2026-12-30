import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import executablePath from 'electron'
import { fixtureElectron as electron } from './fixture-electron.mjs'

function checkExecution(events,selected) {
  assert.equal(events.length,1)
  const [event] = events
  // Codex can render the outer PowerShell command with escaped Windows separators.
  const normalize = value => value.toLowerCase().replace(/[\\/]+/g,'/')
  assert.ok(normalize(event.command).includes(normalize(selected)))
  assert.match(event.command,/-make\s+['"]?Debug\b/i)
  assert.equal(event.exit,0)
}

const [mode,folder,version] = process.argv.slice(2)
const real = mode === '--live' || mode === '--inspect'
if (real && (!folder || !version || !process.argv[5])) throw Error('Specify the IAR directory, installed version and expected IarBuild path.')
if (mode && !real) throw Error('Unrecognized test option.')
const temp = await mkdtemp(join(tmpdir(),'chert-iar-'))
const root = real ? resolve(folder) : join(temp,"Sensor's ECU")
const output = resolve('artifacts/r13/chat')
const env = {...process.env}
delete env.ELECTRON_RUN_AS_NODE
const button = (page,name) => page.getByRole('button',{name,exact:true})
let app, page
try {
  await mkdir(output,{recursive:true})
  if (!real) {
    const executable = 'C:\\tools\\9.70.4\\common\\bin\\iarbuild.exe'
    const recorded = [{command:"pwsh.exe -Command \"& 'C:\\\\tools\\\\9.70.4\\\\common\\\\bin\\\\iarbuild.exe' 'project.ewp' -make 'Debug' -log warnings\"",exit:0}]
    checkExecution(recorded,executable)
    assert.throws(()=>checkExecution(recorded,executable.replace('9.70.4','9.32.1')))
    await mkdir(root)
    const config = name => '<configuration><name>' + name + '</name><toolchain><name>ARM</name></toolchain>' +
      '<settings><data><option><name>ExePath</name><state>' + name + '\\Exe</state></option></data></settings></configuration>'
    await writeFile(join(root,'ECU.ewp'),'<project>' + config('Debug') + config('Release') + '</project>')
    await writeFile(join(root,'main.c'),'int main(void) { return 0; }\n')
    for (const name of ['9.32.1','9.70.4']) {
      await mkdir(join(temp,name))
      await writeFile(join(temp,name,'iarbuild.exe'),'fixture only')
    }
  }
  const projects = (await readdir(root)).filter(path=>/\.ewp$/i.test(path))
  assert.equal(projects.length,1)
  const path = join(root,projects[0])
  const before = await readFile(path)
  app = await electron.launch({executablePath,env,args:[resolve('.'),'--user-data-dir='+join(temp,'profile'),root]})
  page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await app.evaluate(({BrowserWindow},{real,temp,base})=>{
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setSize(1330,820)
    const load = process.getBuiltinModule('node:module').createRequire(base)
    globalThis.results = []
    if (real) {
      const {TurnActivity} = load('./dist-shell/assistantActivity.cjs')
      const codex = TurnActivity.prototype.codex
      TurnActivity.prototype.codex = function(method,params,position) {
        const item = params.item
        if (method==='item/completed' && item?.type==='commandExecution' && /iarbuild\.exe.*-make/i.test(item.command)) {
          const counts = (item.aggregatedOutput || '').split(/\r?\n/).filter(line=>/total number|up.to.date|build (succeeded|failed)|no work/i.test(line))
          globalThis.results.push({command:item.command,exit:item.exitCode,status:item.status,counts})
        }
        return codex.call(this,method,params,position)
      }
      return
    }
    const {IarBuildTools} = load('./dist-shell/iarBuild.cjs')
    const options = IarBuildTools.prototype.options
    const fs = process.getBuiltinModule('node:fs')
    const {join} = process.getBuiltinModule('node:path')
    globalThis.versions = ['9.32.1']
    IarBuildTools.prototype.options = function(root,entry,roots) {
      this.tools.clear()
      for (const version of globalThis.versions) {
        const path = join(temp,version,'iarbuild.exe')
        const info = fs.statSync(path)
        this.tools.set(path.toLowerCase(),{path,version,stamp:info.size+'/'+info.mtimeMs})
      }
      this.checked=Date.now()
      return options.call(this,root,entry,roots,false)
    }
    const protocol = load('./dist-shell/agentProtocol.cjs')
    protocol.executable = async () => 'fixture'
    protocol.AgentLink = class {
      controls = {snapshot:()=>({models:[]}), restore:async()=>true}
      connected = true
      access = 'auto'
      conversation = 'fixture'
      replyImages = []
      activity = {record:()=>({steps:[],changes:[],summary:''})}
      async connect() {}
      async prompt(prompt,images,start) {
        start()
        globalThis.results.push(prompt)
        this.response = '已收到测试消息。'
        if (prompt.startsWith('等待')) await new Promise(done=>{globalThis.finish=done})
        if (prompt.includes('chert-workbench / IAR')) this.response = '模拟编译失败，未生成新产物。'
      }
      async close() { this.connected=false }
    }
  },{real,temp,base:resolve('package.json')})
  const dialog = page.locator('dialog.iar-target-prompt')
  await button(dialog,'选择配置').click()
  await button(dialog,'Debug').click()
  await dialog.waitFor({state:'hidden'})
  await page.evaluate(()=>{
    localStorage.setItem('chert.assistant.setup','1')
    localStorage.setItem('chert.assistant','codex')
    localStorage.setItem('chert.assistantWidth','462')
  })
  await page.getByText('main.c',{exact:true}).first().dblclick()
  await page.getByLabel('代码编辑区',{exact:true}).waitFor()
  await button(page,'Chert Agent').click()
  const panel=page.locator('#assistant-panel')
  const build=button(panel,'编译当前工程')
  const chat=page.getByLabel('给助手发送消息',{exact:true})
  const issue=panel.locator('.error-message')
  const settings=panel.getByRole('dialog',{name:'IAR 构建设置'})
  const shot=async name=>{
    await page.mouse.move(200,150)
    await panel.screenshot({path:join(output,'r13f-'+name+'.png'),animations:'disabled'})
  }
  const result=()=>app.evaluate(()=>globalThis.results)
  const idle=async()=>{
    await page.locator('#assistant-panel[data-busy=false]').or(panel.locator('.permission')).waitFor({timeout:real ? 1800000 : 20000})
    if(await panel.locator('.permission').count()) throw Error('Manual approval requested.')
    if(await issue.count()) throw Error(await issue.innerText())
  }
  await panel.locator('.target').getByText('Debug').waitFor()
  assert.equal(await panel.locator('.empty button').count(),0)
  assert.equal(await panel.getByText(/检查当前文件|解释选中代码/).count(),0)
  if (!real) {
    await chat.fill('等待上一个任务结束。')
    await chat.press('Enter')
    await page.locator('#assistant-panel[data-busy=true]').waitFor()
    await panel.locator('input[type=file]').last().setInputFiles({name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('secret-draft')})
    await button(panel,'移除 note.txt').waitFor()
  }
  const draft='下一步帮我分析一下警告。'
  await chat.fill(draft)
  if (real) await button(panel,'IAR 构建设置').click()
  else await build.click()
  await settings.or(issue).first().waitFor()
  if(await issue.count()) throw Error(await issue.innerText())
  if (!real) {
    assert.equal(await button(settings,'编译').isDisabled(),true)
    assert.equal((await result()).length,1)
    await app.evaluate(()=>globalThis.versions.push('9.70.4'))
    await button(settings,'重新检测 IAR').click()
  }
  const choice = settings.getByText(real?version:'9.70.4',{exact:true})
  const row = choice.locator('..')
  assert.equal(await button(settings,'编译').isDisabled(),true)
  await choice.click()
  assert.equal(await row.getAttribute('aria-pressed'),'true')
  const selected = await row.getAttribute('title')
  assert.ok(selected && /iarbuild\.exe$/i.test(selected))
  if (real) assert.equal(selected.toLowerCase(),resolve(process.argv[5]).toLowerCase())
  await shot(real?'tools':'fixture-tools')
  assert.equal((await result()).length,real?0:1)
  if(mode==='--inspect') {
    await button(settings,'关闭构建设置').click()
    await shot('ready')
  } else if(real) {
    await app.evaluate(({},{base,selected})=>{
      const load = process.getBuiltinModule('node:module').createRequire(base)
      const {AgentLink}=load('./dist-shell/agentProtocol.cjs')
      const send = AgentLink.prototype.prompt
      AgentLink.prototype.prompt = function(text,images,start) {
        if (!text.toLowerCase().includes(selected.toLowerCase()) || !text.includes("-make 'Debug'") || images.length)
          throw Error('Unexpected IAR selection or payload, test aborted before dispatch.')
        return send.call(this,text,images,start)
      }
    },{base:resolve('package.json'),selected})
    await button(settings,'关闭构建设置').click()
    await build.click()
    await page.locator('#assistant-panel[data-busy=true]').waitFor()
    await panel.locator('.trace').or(issue).or(page.locator('#assistant-panel[data-busy=false]')).first().waitFor({timeout:160000})
    await shot('running')
    await idle()
    await shot('result')
    const events=await result()
    console.log('Codex IAR execution',JSON.stringify(events))
    console.log((await panel.innerText()).slice(-900))
    checkExecution(events,selected)
  } else {
    await button(settings,'编译').click()
    await button(panel,'取消排队').waitFor()
    await shot('queued')
    assert.equal(await build.isDisabled(),true)
    assert.equal(await button(panel,'立即发送').count(),0)
    await button(panel,'取消排队').click()
    await build.click()
    await button(panel,'取消排队').waitFor()
    assert.equal((await result()).length,1)
    await app.evaluate(()=>globalThis.finish())
    await panel.getByText('模拟编译失败，未生成新产物。').waitFor()
    await idle()
    const requests=await result()
    assert.equal(requests.length,2)
    assert.match(requests[1],/chert-workbench \/ IAR/)
    assert.match(requests[1],/请用 Chert 工作台技能编译当前工程（IAR 9\.70\.4 · Debug）/)
    assert.match(requests[1],/9\.70\.4\\iarbuild\.exe' '.*Sensor''s ECU\\ECU\.ewp' -make 'Debug'/)
    assert.doesNotMatch(requests[1],/警告。|secret-draft|note\.txt/)
    await button(panel,'移除 note.txt').waitFor()
    await app.evaluate(()=>{globalThis.versions=['9.32.1']})
    await build.click()
    await settings.getByText('之前选择的版本不可用，请重新选择。').waitFor()
    assert.equal((await result()).length,2)
    assert.equal(await button(settings,'编译').isDisabled(),true)
    await app.evaluate(()=>globalThis.versions.push('9.70.4'))
    await button(settings,'重新检测 IAR').click()
    await settings.locator('button[aria-pressed=true]').getByText('9.70.4',{exact:true}).waitFor()
    await writeFile(join(temp,'9.70.4','iarbuild.exe'),'updated fixture')
    await button(settings,'重新检测 IAR').click()
    await settings.getByText('之前选择的版本不可用，请重新选择。').waitFor()
    assert.equal(await button(settings,'编译').isDisabled(),true)
    await choice.click()
    await settings.getByText('Release',{exact:true}).click()
    await panel.locator('.target').getByText('Release').waitFor()
    await button(settings,'编译').click()
    await panel.locator('article').nth(2).waitFor()
    await idle()
    assert.match((await result())[2],/-make 'Release'/)
    await chat.fill('等待修改工程。')
    await chat.press('Enter')
    await page.locator('#assistant-panel[data-busy=true]').waitFor()
    await chat.fill(draft)
    await build.click()
    await button(panel,'取消排队').waitFor()
    await writeFile(path,Buffer.concat([before,Buffer.from('\n')]))
    await app.evaluate(()=>globalThis.finish())
    await issue.getByText(/配置已变化/).waitFor()
    assert.equal((await result()).length,4)
    await writeFile(path,before)
    await page.evaluate(path=>window.chert.setDirty(true,[path]),join(root,'main.c'))
    await build.click()
    await issue.getByText(/未保存/).waitFor()
    await page.evaluate(()=>window.chert.setDirty(false,[]))
    assert.equal((await result()).length,4)
    console.log('IAR actions, single and missing installations, version selection, Debug / Release, cancellation, queue, draft isolation, stale configuration and unsaved files OK')
  }
  assert.equal(await chat.innerText(),draft)
  assert.deepEqual(await readFile(path),before)
  assert.deepEqual(errors,[])
} catch(error) {
  console.error(error.message)
  if(page && !page.isClosed()) {
    await page.screenshot({path:join(output,'r13f-error.png')})
    console.error((await page.locator('#assistant-panel').allInnerTexts()).join('').slice(-450))
    console.error(await app.evaluate(()=>globalThis.results?.length))
  }
  throw error
} finally {
  if(app) await app.close()
  await rm(temp,{recursive:true,force:true})
}
