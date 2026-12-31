import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import childProcess, { execFileSync } from 'node:child_process'
import { mock } from 'node:test'
import { readDocument } from '../dist-shell/assistantDocuments.cjs'
import { AgentLink, agents, launchOptions } from '../dist-shell/agentProtocol.cjs'
import { deepseekExecutable, deepSeekWallets, readDeepSeekBalance, verifyDeepSeek } from '../dist-shell/deepseekCli.cjs'
import { kimiLimits } from '../dist-shell/kimiCli.cjs'
import { TurnReview } from '../dist-shell/assistantReview.cjs'
import { cursorCommand, cursorExecutable, loginAgent } from '../dist-shell/cursorCli.cjs'
import { CursorUsageReader } from '../dist-shell/cursorUsage.cjs'
import { TurnActivity } from '../dist-shell/assistantActivity.cjs'
import { Assistant } from '../dist-shell/assistant.cjs'

import { fileTarget, renderMessage } from '../ui/assistantMarkdown.js'
import { Text } from '@codemirror/state'
import { changedReferences, messageParts, projectSelection } from '../ui/assistantAttachments.js'
import { archiveDrafts, restoreDrafts } from '../ui/assistantDrafts.js'

{
  const root = 'C:/Demo Repo'
  const expected = {path:'src/sensor.c',line:42,column:5}
  for (const path of ['src/sensor.c:42:5','C:\\Demo Repo\\src\\sensor.c#L42C5','file:///c:/Demo%20Repo/src/sensor.c#L42C5'])
    assert.deepEqual(fileTarget(path,root), expected)
  const output = renderMessage('**进度** [源文件](file:///C:/Demo%20Repo/src/sensor.c#L42C5) 和 `src/sensor.c:2` 及 signal.txt:3',root)
  assert.match(output, /<strong>进度<\/strong>/)
  assert.equal(output.match(/class="source-link"/g).length,3)
  assert.match(output,/data-line="42" data-column="5"/)
  for (const command of ['node tests/telemetry.test.js', 'python -m pytest tests/file.py',
    'git diff src/a.c', 'cat a.js&&cat b.js', 'x=src/a.c', 'npm test -- src/a.js', 'Get-Content .\\src\\a.js']) {
    const html = renderMessage('`' + command + '`', root)
    assert.doesNotMatch(html, /source-link/)
    assert.ok(html.includes('<code>' + command.replaceAll('&','&amp;') + '</code>'))
  }
  assert.match(renderMessage('[测试](src/my%20test.js#L4)',root), /data-path="src\/my test.js" data-line="4"/)
  assert.match(renderMessage('`./test files/run.js`',root), /data-path="test files\/run.js"/)
  assert.match(renderMessage('`src/adc.js:5:4`',root), />src\/adc.js:5:4<\/button>/)
  for (const source of ['../a.c','[跳出](file:///C:/Other/a.c)', '../%2e%2e/secret.c','[网址](https://test.org/file.c)',
      'https://example.net/code.c', '<script>alert(2)</script>', '![图](https://bad.invalid/favicon.png)', '`C:/Demo Repo/.git/config.c`','```\nsrc/a.c:1\n```'])
    assert.doesNotMatch(renderMessage(source,root), /source-link|href=|<img|<script/i, source)
}

{
  const root = 'C:/Demo Repo'
  const command = 'node tests/telemetry.test.js'
  const activity = new TurnActivity(root, () => {})
  const execute = (id,status,extra={}) => activity.codex(status === 'running' ? 'item/started' : 'item/completed',
    {item:{id,type:'commandExecution',command,status,cwd:root,...extra}})
  const steps = () => activity.record(1).steps
  activity.start()
  execute('a','failed',{aggregatedOutput:'Failed to create unified exec process: app runtime provisioning service is unavailable'})
  execute('b','running')
  assert.equal(steps()[0].recovered,undefined)
  execute('b','failed',{command:undefined})
  execute('c','completed')
  assert.equal(steps()[0].launchFailed,true)
  assert.deepEqual(steps().map(s=>s.recovered),[true,true,undefined])
  assert.deepEqual(steps().map(s=>s.status),['failed','failed','completed'])
  assert.ok(!JSON.stringify(steps()).includes(command))
  for (const changed of [{command:'node tests/other.js'},{cwd:'C:/Demo Repo/src'},{exitCode:1}]) {
    activity.start()
    execute('a','failed')
    execute('b','completed',changed)
    assert.equal(steps()[0].recovered,undefined)
  }
  activity.start()
  execute('a','failed',{command:'x'.repeat(1024)+'a'})
  execute('b','completed',{command:'x'.repeat(1024)+'b'})
  assert.equal(steps()[0].recovered,undefined)
  activity.start()
  execute('a','running')
  execute('b','running')
  execute('a','failed')
  execute('b','completed')
  assert.equal(steps()[0].recovered,undefined)
  activity.start()
  for(const [id,status] of [['first','failed'],['second','completed']]){
    activity.acp({sessionUpdate:'tool_call',toolCallId:id,kind:'execute',title:'Run tests',rawInput:{command}})
    activity.acp({sessionUpdate:'tool_call_update',toolCallId:id,status})
  }
  assert.equal(steps()[0].recovered,true)
  activity.start()
  for(const [id,status] of [['first','failed'],['second','completed']])
    activity.acp({sessionUpdate:'tool_call',toolCallId:id,kind:'execute',title:'Run tests',status})
  assert.equal(steps()[0].recovered,undefined)
  activity.flush()
}

function fake(agent, access = 'ask') {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  const calls = []
  const events = []
  const send = body => child.stdout.write(JSON.stringify(body) + '\n')
  const answer = (id, result) => send({ id, result })
  const update = (text, sessionId = 'session') => send({
    method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
  })
  const next = async method => {
    for (let count = 0; count < 50; count++) {
      const packet = calls.findLast(call => call.method === method)
      if (packet) return packet
      await wait(4)
    }
    throw Error('未收到 ' + method)
  }
  child.stdin.on('data', chunk => calls.push(JSON.parse(chunk)))
  child.stdin.on('end', () => child.emit('close', 0))
  const link = new AgentLink(agent, process.cwd(), '', event => events.push(event), () => child, access)
  const connect = async (steering = false) => {
    const opening = link.connect('')
    if (agent === 'codex') {
      answer(1, { userAgent: 'Codex' })
      answer((await next('account/read')).id, { account: { type: 'chatgpt' } })
      const start = await next('thread/start')
      const sandbox = {ask:['read-only','readOnly'],auto:['workspace-write','workspaceWrite'],full:['danger-full-access','dangerFullAccess']}[access]
      assert.equal(start.params.sandbox, sandbox[0])
      assert.equal(start.params.approvalsReviewer, access === 'auto' ? 'auto_review' : 'user')
      assert.equal(start.params.approvalPolicy, access === 'full' ? 'never' : 'on-request')
      answer(start.id, { thread: { id: 'session' }, cwd: process.cwd(), approvalPolicy:start.params.approvalPolicy,
        approvalsReviewer:start.params.approvalsReviewer, sandbox: {type:sandbox[1]} })
    } else {
      answer(1, { protocolVersion: 1, _meta:{steering:{supported:steering}}, agentCapabilities: { loadSession:true, promptCapabilities:{ image:true } } })
      const start = await next('session/new')
      assert.deepEqual(start.params.mcpServers, [])
      answer(start.id, { sessionId:'session', configOptions:[{id:'mode',currentValue:'default',options:[{value:'auto'}]}] })
      if (access === 'auto') {
        const mode = await next('session/set_config_option')
        assert.equal(mode.params.value, 'auto')
        answer(mode.id,{configOptions:[{id:'mode',currentValue:'auto'}]})
      }
    }
    await opening
  }
  return { link, child, calls, events, send, answer, next, connect, update }
}

{
  const root = 'C:/Demo Repo'
  const images = []
  const html = renderMessage('![采样](output/图%201.png) ![示例](https://images.example.com/chart.png)\n\n' +
    '[报告](output/report.pdf) [表格](output/data.tsv) `demo.s19` app.bin app.hex',root,images)
  assert.deepEqual(images, [
    {name:'采样',path:'output/图 1.png'},
    {name:'示例',url:'https://images.example.com/chart.png',host:'images.example.com'},
  ])
  assert.equal(html.match(/data-picture=/g).length,2)
  assert.equal(html.match(/class="source-link"/g).length,5)
  assert.doesNotMatch(html,/src=|href=|<img|images.example/)
  for (const source of ['![图](../outside.png)','![图](C:/Private/secret.png)','![图](file:///C:/Demo%20Repo/.git/file.png)',
      '![图](https://user:pw@example.org/a.png)','![图](data:image/png;base64,QQ==)','![图](http://localhost/image.png)',
      '`![代码](image.png)`','```\n![图](output/plot.png)\n```']) {
    const blocked = []
    assert.doesNotMatch(renderMessage(source,root,blocked),/data-picture|<img|src=|href=/)
    assert.deepEqual(blocked,[])
  }
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
{
  const {picture,inlinePicture,projectFile,externalPicture} = await import('../dist-shell/assistantMedia.cjs')
  const bytes = Buffer.from(png,'base64')
  assert.equal(picture(bytes).mimeType,'image/png')
  assert.throws(() => picture(Buffer.from('<svg></svg>')),/损坏/)
  assert.throws(() => inlinePicture(png,'image/gif',bytes.length),/损坏/)
  assert.throws(() => inlinePicture(png,'image/png',bytes.length-1),/超过/)
  bytes.writeUInt32BE(0xffffffff,16)
  assert.throws(() => picture(bytes),/分辨率/)
  for (const url of ['file:///a.png','https://127.1/logo','https://[::1]/','http://example.com','https://a:b@site.invalid/','https://example.com:9443/a'])
    await assert.rejects(externalPicture(url,new AbortController().signal),/HTTPS/)
  const root = process.cwd()
  assert.equal(await projectFile(root,'README.md'),join(root,'README.md'))
  const sandbox = await mkdtemp(join(tmpdir(),'chert-media-'))
  try {
    const work = join(sandbox,'workspace')
    const other = join(sandbox,'other')
    await mkdir(work)
    await mkdir(other)
    await writeFile(join(other,'outside.png'),Buffer.from(png,'base64'))
    await symlink(other,join(work,'linked'),process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(projectFile(work,'linked/outside.png'),/其他位置/)
  } finally { await rm(sandbox,{recursive:true,force:true}) }
  for (const file of ['../README.md','.git/config','C:/Windows/win.ini','\\\\other\\share\\image.png','file.png:alt.png'])
    await assert.rejects(projectFile(root,file),/当前工程/)
}

for (const agent of ['antigravity','codex']) {
  const {link,events,send,answer,next,connect,update} = fake(agent)
  await connect()
  try {
    const request = link.prompt('图片')
    if (agent === 'codex') {
      const params = {threadId:'session',turnId:'media'}
      const output = item => send({method:'item/completed',params:{...params,item:{type:'imageGeneration',status:'completed',...item}}})
      answer((await next('turn/start')).id,{turn:{id:'media'}})
      send({method:'item/agentMessage/delta',params:{...params,itemId:'text',delta:'波形'}})
      output({id:'1',result:png})
      output({id:'2',result:'',fileId:'unknown',savedPath:join(process.cwd(),'output','chart.png')})
      output({id:'3',fileId:'unknown'})
      output({id:'4',savedPath:join(process.cwd(),'..','private.png')})
      send({method:'turn/completed',params:{...params,turn:{id:'media',status:'completed'}}})
    } else {
      const id = (await next('session/prompt')).id
      const image = (sessionId,data) => send({method:'session/update',params:{sessionId,update:{
        sessionUpdate:'agent_message_chunk',content:{type:'image',data,mimeType:'image/png'},
      }}})
      update('波形')
      image('other',png)
      image('session',png)
      image('session','invalid')
      update('结束')
      answer(id,{stopReason:'end_turn'})
    }
    await request
    const pictures = events.filter(event => event.type === 'picture')
    assert.equal(pictures.length,agent === 'codex' ? 4 : 2)
    assert.equal(pictures[0].image.at,2)
    assert.equal(pictures[0].file.data,png)
    assert.deepEqual(events.filter(event=>event.type==='text' || event.type==='picture').slice(0,2).map(event=>event.type),['text','picture'])
    assert.equal(link.response,agent === 'codex' ? '波形' : '波形结束')
    assert.doesNotMatch(JSON.stringify(link.replyImages),/iVBOR|unknown|private\.png/)
    if (agent === 'codex') {
      assert.equal(link.replyImages[1].path,'output/chart.png')
      assert.match(link.replyImages[2].error,/未返回/)
      assert.match(link.replyImages[3].error,/范围/)
    } else assert.match(link.replyImages[1].error,/损坏|无效/)
  } finally { await link.close() }
}
console.log('Agent 图片输出、文件边界、格式与内存限额通过。')

for (const id of ['other', '', undefined, 'x'.repeat(513), 7]) {
  const { link, answer, next, events, calls } = fake('codex')
  try {
    const rejected = assert.rejects(link.connect('session'), /有效会话|其他会话/)
    answer(1, {})
    answer((await next('account/read')).id, { account: { type: 'chatgpt' } })
    answer((await next('thread/resume')).id, { thread: { id }, cwd: process.cwd(),
      approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } })
    await rejected
    assert.equal(link.connected, false)
    assert.equal(link.conversation, '')
    assert.ok(!events.some(event => event.type === 'ready'))
    await assert.rejects(link.prompt('test'), /尚未就绪/)
    assert.ok(!calls.some(call => call.method === 'turn/start'))
  } finally { await link.close() }
}

{
  const commands = []
  const login = mock.method(childProcess,'execFile',(program,args,options,done)=>{
    commands.push([program,...args])
    assert.equal(options.windowsHide,true)
    assert.equal(options.env.NO_OPEN_BROWSER,undefined)
    done(null)
  })
  try {
    const {signal} = new AbortController()
    await loginAgent('traex.exe','trae',signal)
    await loginAgent('traex.exe','trae',signal,true)
    await loginAgent('codex.exe','codex',signal)
    assert.deepEqual(commands,[['traex.exe','login','--personal'],['traex.exe','login','--enterprise'],['codex.exe','login']])
  } finally { login.mock.restore() }
  const sessionId = 'session'
  const hello = {protocolVersion:1,agentInfo:{name:'traecli-acp'},_meta:{steering:{supported:true}},
    agentCapabilities:{sessionCapabilities:{resume:{}},promptCapabilities:{image:true}}}
  const config = (access,collaboration='default',model='Auto') => ({sessionId,configOptions:[
    {id:'mode',currentValue:access,options:['default','auto','bypass_permissions'].map(value=>({value}))},
    {id:'collaboration_mode',currentValue:collaboration,options:[{value:'default'},{value:'plan'}]},
    {id:'model',currentValue:model,options:[{value:'Auto'},{value:'Seed-Code'}]},
  ]})
  for (const failure of ['identity','login','mode','entitlement']) {
    const {link,answer,next,send,update,events} = fake('trae')
    const opening = link.connect('')
    const check = error=>/未识别到 TRAE|请先登录 TRAE|所选权限|当前账号没有 TRAE CLI/.test(error.message) && !error.message.includes('private')
    const rejected = failure === 'entitlement' ? null : assert.rejects(opening,check)
    answer(1,failure === 'identity'?{...hello,agentInfo:{name:'other'}}:hello)
    if (failure !== 'identity') {
      const start = await next('session/new')
      if (failure === 'login') send({id:start.id,error:{code:-32000,message:'private'}})
      else if (failure === 'mode') answer(start.id,{sessionId})
      else {
        answer(start.id,config('default'))
        await opening
        const task = assert.rejects(link.prompt('test'),check)
        const prompt = await next('session/prompt')
        update('Warning: Automatic continuation of background results is paused after this turn failed. Resolve the error, then send a message to continue.\n\n')
        send({id:prompt.id,error:{code:-32603,message:'Internal error',data:{message:'会员可使用 CLI 功能，请升级权益 (private)'}}})
        await task
        assert.equal(link.response,'')
        assert.ok(!events.some(event=>event.type==='text'))
      }
    }
    await rejected
    await link.close()
  }
  for (const [access,mode] of Object.entries({ask:'default',auto:'auto',full:'bypass_permissions'})) {
    assert.deepEqual(launchOptions('trae',access),['--permission-mode',mode,'acp','serve'])
    const {link,answer,next,send,update,calls,events} = fake('trae',access)
    const opening = link.connect(sessionId)
    answer(1,hello)
    const resume = await next('session/resume')
    assert.equal(resume.params.sessionId,sessionId)
    answer(resume.id,config(access==='ask'?'bypass_permissions':'default'))
    const setting = await next('session/set_config_option')
    assert.deepEqual(setting.params,{sessionId,configId:'mode',value:mode})
    answer(setting.id,config(mode))
    await opening
    if (access !== 'ask') { await link.close(); continue }
    assert.deepEqual(link.controls.snapshot().modes,['default','plan'])
    await assert.rejects(link.controls.selectMode(sessionId,'bypass_permissions'),/不可用/)
    const change = link.controls.selectMode(sessionId,'plan')
    const plan = calls.at(-1)
    assert.deepEqual(plan.params,{sessionId,configId:'collaboration_mode',value:'plan'})
    answer(plan.id,config(mode,'plan'))
    assert.equal((await change).mode,'plan')
    const selection = link.controls.select(sessionId,'Seed-Code')
    assert.equal(calls.at(-1).params.configId,'model')
    answer(calls.at(-1).id,config(mode,'plan','Seed-Code'))
    assert.equal((await selection).model,'Seed-Code')
    await assert.rejects(link.controls.usage(),/未提供/)
    const task = link.prompt('test',[{mimeType:'image/png',data:'123'}])
    const prompt = await next('session/prompt')
    assert.equal(prompt.params.prompt[1].type,'image')
    const steer = link.steer('保留注释')
    answer((await next('_session/steering')).id,{outcome:'injected'})
    await steer
    const request = (id,rawInput) => send({id,method:'session/request_permission',params:{sessionId,
      toolCall:{toolCallId:'t1',title:'Shell',rawInput},options:[{kind:'allow_always',optionId:'always'},
        {kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'reject'}]}})
    request(51,{})
    assert.equal(calls.at(-1).result.outcome.outcome,'cancelled')
    request(52,{command:'git status'})
    const approval = events.find(event=>event.type==='approval')
    assert.match(approval.details,/git status/)
    link.decide(approval.token,true)
    assert.equal(calls.at(-1).result.outcome.optionId,'once')
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'usage_update',used:17,size:1000}}})
    update('其他会话','other')
    update('17 ms')
    answer(prompt.id,{stopReason:'end_turn'})
    await task
    assert.equal(link.response,'17 ms')
    assert.deepEqual(link.activity.record(1).context,{used:17,size:1000})
    const cancelled = link.prompt('stop')
    const last = calls.at(-1)
    link.stop()
    assert.equal(calls.at(-1).method,'session/cancel')
    answer(last.id,{stopReason:'cancelled'})
    await cancelled
    assert.equal(link.stopped,true)
    await link.close()
  }
  console.log('TRAE 模拟协议通过，覆盖身份、登录、权益、恢复权限、Plan、模型、审批、图片、追加、上下文和取消。')
}

{
  assert.deepEqual(launchOptions('kimi','auto'),['acp'])
  const hello = {protocolVersion:1,agentInfo:{name:'Kimi Code CLI'},_meta:{steering:{supported:true}},
    agentCapabilities:{sessionCapabilities:{resume:{}},promptCapabilities:{image:true}}}
  const sessionId = 'session'
  const config = (mode,thinking='on') => ({sessionId,configOptions:[
    {id:'mode',currentValue:mode,options:['default','plan','yolo','auto'].map(value=>({value}))},
    {id:'model',category:'model',currentValue:'code/kimi',options:[{value:'code/kimi',name:'Kimi'}]},
    {id:'thinking',category:'thought_level',currentValue:thinking,options:[{value:'off'},{value:'on'}]},
  ]})
  for (const failure of ['identity','login','mode','unconfirmed']) {
    const {link,answer,next,send} = fake('kimi')
    const opening = link.connect('')
    const rejected = assert.rejects(opening,error=>/未识别到 Kimi|登录 Kimi|所选权限|未确认权限/.test(error.message) && !error.message.includes('secret'))
    answer(1,failure === 'identity'?{...hello,agentInfo:{name:'other'}}:hello)
    if (failure !== 'identity') {
      const start = await next('session/new')
      if (failure === 'login') send({id:start.id,error:{code:-32000,message:'secret'}})
      else if (failure === 'mode') answer(start.id,{sessionId})
      else {
        answer(start.id,config('auto'))
        answer((await next('session/set_config_option')).id,config('auto'))
      }
    }
    await rejected
    assert.equal(link.connected,false)
    await link.close()
  }

  for (const [access,mode] of Object.entries({ask:'default',auto:'yolo',full:'auto'})) {
    const {link,answer,next,send,events,calls} = fake('kimi',access)
    const opening = link.connect(sessionId)
    answer(1,hello)
    const resume = await next('session/resume')
    assert.equal(resume.params.sessionId,sessionId)
    answer(resume.id,config(access==='ask'?'auto':'default'))
    const setting = await next('session/set_config_option')
    assert.deepEqual(setting.params,{sessionId,configId:'mode',value:mode})
    answer(setting.id,config(mode))
    await opening
    if (access !== 'ask') { await link.close(); continue }
    const change = link.controls.select(sessionId,'code/kimi','off')
    const selection = await next('session/set_config_option')
    assert.equal(selection.params.configId,'thinking')
    answer(selection.id,config(mode,'off'))
    assert.equal((await change).effort,'off')
    await assert.rejects(link.controls.usage(),/找不到 Kimi/)
    const task = link.prompt('test',[{mimeType:'image/png',data:'123'}])
    const prompt = await next('session/prompt')
    assert.equal(prompt.params.prompt[1].type,'image')
    const steer = link.steer('保留注释')
    answer((await next('_session/steering')).id,{outcome:'injected'})
    await steer
    const request = (id, optionId, content) => send({id,method:'session/request_permission',params:{sessionId,
      toolCall:{toolCallId:'edit',title:'Edit',content},
      options:[{kind:'allow_once',optionId},{kind:'allow_always',optionId:'approve_always'},{kind:'reject_once',optionId:'reject'}]}})
    request(51,'choice_0',[])
    assert.equal(calls.at(-1).result.outcome.outcome,'cancelled')
    request(52,'approve_once',[])
    assert.equal(calls.at(-1).result.outcome.optionId,'reject')
    const diff = {type:'diff',path:'signal.c',oldText:'period=10',newText:'period=20'}
    request(53,'approve_once',[diff])
    const approval = events.find(event=>event.type==='approval')
    assert.match(approval.details,/period=10\n\+ period=20/)
    link.decide(approval.token,false)
    assert.equal(calls.at(-1).result.outcome.optionId,'reject')
    answer(prompt.id,{stopReason:'end_turn'})
    await wait(5)
    const usage = sessionId=>send({method:'session/update',params:{sessionId,update:{sessionUpdate:'usage_update',used:149,size:262144}}})
    usage('other')
    assert.equal(link.activity.record(1).context,undefined)
    usage(sessionId)
    await task
    assert.deepEqual(link.activity.record(1).context,{used:149,size:262144})
    await link.close()
  }
  console.log('Kimi 身份、认证失败、恢复权限、强度、图片、追加、拒绝与异步上下文通过。')
}

{
  assert.deepEqual(launchOptions('deepseek','auto'), ['--profile','acp'])
  const root = await mkdtemp(join(tmpdir(),'chert-deepseek-'))
  try {
    const file = join(root,'signal.txt')
    const review = new TurnReview(root,{})
    await writeFile(file,'period=10\nunit=ms\n')
    await review.capture(['signal.txt'])
    if (process.platform === 'win32') {
      await writeFile(join(root,'dsh.exe'),'')
      await writeFile(join(root,'dsh.cmd'),'')
      await assert.rejects(deepseekExecutable([root],[],''),/找不到 DeepSeek/)
      const folder = join(root,'node_modules','@deepseek-ai','dsh')
      await mkdir(join(folder,'lib'),{recursive:true})
      await writeFile(join(folder,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh',bin:{dsh:'lib/bin.js'}}))
      await writeFile(join(folder,'lib','bin.js'),'')
      await assert.rejects(deepseekExecutable([root],[],''),/找不到 Node/)
      await writeFile(join(root,'node.exe'),'')
      const cli = await deepseekExecutable([root],[],'')
      assert.equal(cli.program,join(root,'node.exe'))
      assert.deepEqual(cli.args,[join(folder,'lib','bin.js')])
      await assert.rejects(deepseekExecutable([root],[root],''),/找不到/)
      await writeFile(join(folder,'profile-boot.js'),`
        exports.runProfile = async () => ({
          ctx:{
            deepseekAccount:{getBalance:async () => ({
              status:'ready',value:[{currency:'USD',balance:'2.59'}],bonusWallets:[{currency:'USD',balance:'1'}],
            })},
            deepseekAuth:{authorize:async request => ({
              endpoint:request.destination.url,headers:{Authorization:'Bearer fixture'},
            })},
          },
          shutdown:{shutdown:async () => process.exit(0)},
        })
        global.fetch = async (url, options) => {
          if (url !== 'https://api.deepseek.com/user/balance' || options.redirect !== 'error' ||
              options.headers.Authorization !== 'Bearer fixture') throw Error('unexpected request')
          return Response.json({balance_infos:[{currency:'CNY',total_balance:'12.34'}]})
        }
      `)
      await writeFile(join(folder,'..','dsh-app-boot.js'),'exports.loadLayeredEnv = () => ({})')
      const balance = route => readDeepSeekBalance(process.execPath,cli.args[0],JSON.stringify([route,'model']),
        new AbortController().signal)
      assert.deepEqual((await balance('deepseek-account')).balances, [
        {name:'充值余额',currency:'USD',amount:'2.59'}, {name:'赠送余额',currency:'USD',amount:'1'},
      ])
      assert.deepEqual((await balance('deepseek-official')).balances, [{name:'可用余额',currency:'CNY',amount:'12.34'}])
      const verify = () => verifyDeepSeek({...cli,program:process.execPath},new AbortController().signal)
      assert.equal((await verify()).api.ok,true)
      await writeFile(join(folder,'profile-boot.js'),`
        global.fetch = async () => Response.json({error:'sensitive text'},{status:401})
      `, {flag:'a'})
      const report = await verify()
      assert.equal(report.account.ok,true)
      assert.equal(report.api.ok,false)
      assert.match(report.api.message,/密钥无效/)
      assert.doesNotMatch(JSON.stringify(report),/sensitive|fixture/)
      const fallback = await balance('deepseek-official')
      assert.equal(fallback.fallback,true)
      assert.equal(fallback.plan,'账号')
      assert.match(fallback.notice,/仍使用 API/)
      await assert.rejects(balance('custom'),/仅 DeepSeek 官方/)
    }
    const {link,answer,next,send,events,calls} = fake('deepseek')
    const opening = link.connect('session')
    answer(1,{protocolVersion:1,agentInfo:{name:'deepseek-harness-acp'},authMethods:[],
      agentCapabilities:{sessionCapabilities:{resume:{}}}})
    const resume = await next('session/resume')
    assert.equal(resume.params.sessionId,'session')
    assert.equal(calls.some(call=>call.method==='authenticate'),false)
    const flash = '["deepseek-official","deepseek-v4-flash"]'
    const pro = '["deepseek-official","deepseek-v4-pro"]'
    const config = (model,level) => ({configOptions:[
      {id:'model',type:'select',category:'model',currentValue:model,options:[{group:'deepseek-official',name:'API',
        options:[{value:flash,name:'Flash'},{value:pro,name:'Pro'}]}]},
      {id:'reasoning_effort',type:'select',category:'thought_level',currentValue:level,options:[{value:'off'},{value:'high'}]},
    ]})
    answer(resume.id,config(flash,'high'))
    await opening
    assert.equal(link.controls.snapshot().models.length,2)
    await assert.rejects(link.controls.usage(),/找不到 DeepSeek/)
    await assert.rejects(link.prompt('image',[{mimeType:'image/png',data:'x'}]),/图片/)
    const change = link.controls.select('session',pro)
    const select = await next('session/set_config_option')
    assert.deepEqual(select.params,{sessionId:'session',configId:'model',value:pro})
    answer(select.id,config(pro,'high'))
    await change
    const effort = link.controls.select('session',pro,'off')
    const setting = await next('session/set_config_option')
    assert.equal(setting.params.configId,'reasoning_effort')
    answer(setting.id,config(pro,'off'))
    assert.equal((await effort).effort,'off')
    const sessionId = 'session'
    const update = update => send({method:'session/update',params:{sessionId,update}})
    const message = (messageId,text) => update({sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text}})
    const permission = (id,toolCallId) => send({id,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId},
      options:[{kind:'allow_once',optionId:'allow-once'},{kind:'reject_once',optionId:'reject-once'}]}})
    const prompt = link.prompt('adjust',[],()=>{link.activity.review=review})
    message('one','先检查')
    message('one','。')
    permission(91,'unknown')
    assert.equal(calls.at(-1).result.outcome.optionId,'reject-once')
    update({sessionUpdate:'tool_call',kind:'other',title:'edit',toolCallId:'change',status:'in_progress',
      rawInput:{file_path:'signal.txt',old_string:'period=10',new_string:'period=20',sandbox_permissions:'workspace-write'}})
    permission(0,'change')
    const approval = events.find(event=>event.type==='approval')
    assert.match(approval.details,/修改 signal\.txt · 工作区写入/)
    assert.match(approval.details,/− period=10\n\+ period=20/)
    link.decide(approval.token,true)
    assert.equal(calls.at(-1).result.outcome.optionId,'allow-once')
    permission(92,'change')
    assert.equal(calls.at(-1).result.outcome.optionId,'reject-once')
    await writeFile(file,'period=20\nunit=ms\n')
    update({sessionUpdate:'tool_call_update',toolCallId:'change',status:'completed',content:[]})
    message('two','已更新。')
    update({sessionUpdate:'usage_update',used:100,size:1000})
    answer((await next('session/prompt')).id,{stopReason:'end_turn'})
    await prompt
    assert.equal(link.response,'先检查。\n\n已更新。')
    const {changes,context} = link.activity.record(1)
    assert.deepEqual(context,{used:100,size:1000})
    assert.equal(changes[0].path,'signal.txt')
    assert.equal((await review.finish(changes))[0].state,'ready')
    await writeFile(file,'period=20\nunit=user\n')
    assert.equal((await review.finish(changes))[0].state,'readonly')
    const failed = link.prompt('failure')
    send({id:(await next('session/prompt')).id,error:{code:-32603,message:'no API key for provider route secret'}})
    await assert.rejects(failed,error=>error.message.includes('配置 DeepSeek')&&!error.message.includes('secret'))
    const stopped = link.prompt('stop')
    link.stop()
    assert.equal((await next('session/cancel')).params.sessionId,'session')
    answer((await next('session/prompt')).id,{stopReason:'cancelled'})
    await stopped
    assert.equal(link.stopped,true)
    await link.close()
  } finally { await rm(root,{recursive:true,force:true}) }
  console.log('DeepSeek CLI 发现、恢复、模型与强度、单次授权、审阅保护、认证异常、停止通过。')
}

{
  const kimi = usages => kimiLimits({code:0,data:{kind:'ok',quota:{usages}}})
  const resetAt = '2030-01-01T00:00:00Z'
  assert.deepEqual(kimi({limit5h:{usedRatio:0.25,resetAt},limit7d:{usedRatio:1},monthTotal:{usedRatio:0}}),[
    {name:'5 小时',left:75,reset:Date.parse(resetAt)}, {name:'每周',left:0,reset:undefined},
    {name:'每月',left:100,reset:undefined},
  ])
  assert.throws(()=>kimi({limit5h:{usedRatio:null},monthCode:{usedRatio:0.1}}), /未返回/)
  assert.throws(()=>kimiLimits({code:0,data:{kind:'error',status:401,message:'secret'}}),/^Error: 请重新登录 Kimi Code 后刷新用量。$/)
  assert.deepEqual(deepSeekWallets({wallets:[{currency:'CNY',amount:'0.0001',kind:'total',private:'secret'}]}),
    [{name:'可用余额',currency:'CNY',amount:'0.0001'}])
  assert.throws(()=>deepSeekWallets({wallets:[]}), /无法读取/)
  assert.throws(()=>deepSeekWallets({wallets:[{currency:'CNY',amount:'not a number',kind:'normal'}]}),/格式/)
  for (const [error, message] of [['signedOut',/未登录/],['invalidKey',/无效/],['missingKey',/未配置/],
    ['timeout',/超时/],['unavailable',/网络/],['forbidden',/403/],['rateLimited',/频繁/]])
    assert.throws(()=>deepSeekWallets({error}), message)
  const sent = []
  const reader = new CursorUsageReader(text => sent.push(text))
  reader.feed('\x1b[6')
  reader.feed('n')
  assert.deepEqual(sent,['\x1b[1;1R'])
  reader.feed('Cursor Agent\r\nAsk (shift+tab to cycle)')
  reader.feed('→ /usage\r\n /context   Show context usage breakdown')
  reader.feed('→ /usage-test   Show plan and on-demand usage')
  assert.deepEqual(sent,['\x1b[1;1R','/usage'])
  const menu = '→ \x1b[1m/usage\x1b[22m\x1b[20X\x1b[20CShow plan and on-demand usage'
  for (const char of menu) reader.feed(char)
  assert.deepEqual(sent,['\x1b[1;1R','/usage','\r'])
  const panel = [
    'Loading usage data...', '\x1b[1mUsage\x1b[m • Free\x1b[71X\x1b[71CResets 1月2日',
    'Monthly plan and on-demand usage', 'Category   Current   Usage',
    'Included   9% used   ░░░', 'Auto\x1b[10X\x1b[10C18% used', 'API   0% used',
    'On-Demand  Disabled', 'Esc to close',
  ].join('\r\n')
  let result
  for (const char of panel) result = reader.feed(char)
  assert.equal(result.plan,'Free')
  assert.equal(result.resetLabel,'1月2日')
  assert.deepEqual(result.limits.map(item=>[item.name,item.left]),[['套餐',91],['Auto',82],['API',100]])
  const read = text => {
    const query = new CursorUsageReader(()=>{})
    query.feed('Grok Build Ask (shift+tab to cycle)')
    query.feed(menu)
    return query.feed(text)
  }
  const demand = read(panel.replace('1月2日','Jan 2').replace('Disabled','$20 / $80').replace('9% used','<1% used'))
  assert.equal(demand.resetLabel,'Jan 2')
  assert.equal(demand.limits[0].qualifier,'>')
  assert.equal(demand.limits.at(-1).left,75)
  assert.equal(read(panel.replace('9% used','100% used')).limits[0].left,0)
  assert.throws(()=>read(panel.replace('9% used','150% used')),/未提供/)
  assert.throws(()=>read('Failed to load usage data: private information'),/^Error: Cursor 用量查询失败，请稍后重试。$/)
  assert.throws(()=>read('Not logged in. Run /login first.'),/先登录 Cursor/)
  assert.throws(()=>read('Usage • Free Current period Category Current Usage On-Demand Disabled Esc to close'),/未提供/)
  assert.throws(()=>read('X'.repeat(262145)),/未提供/)
  console.log('Cursor 内置命令确认、终端分片、套餐、Auto、API、按量付费、重置日期与异常通过。')
}

if (process.platform === 'win32') {
  const folder = await mkdtemp(join(tmpdir(), 'chert-cursor-runtime-'))
  const project = join(folder, 'project')
  const local = join(folder, 'cursor-agent', 'versions')
  const fallback = join(folder, 'orca', 'agent-runtimes', 'cursor', '2026.12.20', 'dist-package')
  const paths = [project, folder]
  const environment = { APPDATA:process.env.APPDATA, LOCALAPPDATA:process.env.LOCALAPPDATA }
  const runtime = async (path, name = '@anysphere/agent-cli-runtime') => {
    await mkdir(path,{recursive:true})
    await writeFile(join(path,'package.json'),JSON.stringify({name}))
    await writeFile(join(path,'node.exe'),'')
    await writeFile(join(path,'index.js'),'')
    return join(path,'index.js')
  }
  try {
    process.env.APPDATA = process.env.LOCALAPPDATA = folder
    await mkdir(project)
    await writeFile(join(project,'cursor-agent.exe'),'')
    await writeFile(join(folder,'agent.exe'),'')
    await runtime(join(local,'2026.12.24'),'unrelated')
    await assert.rejects(cursorExecutable(paths,[project]),/找不到 Cursor/)
    const bundled = await runtime(fallback)
    assert.equal(await cursorExecutable(paths,[project]),bundled)
    assert.deepEqual(cursorCommand(bundled,['acp']),{program:join(fallback,'node.exe'),args:[bundled,'acp']})
    await runtime(join(local,'2026.12.8'))
    const latest = await runtime(join(local,'2026.12.23-abc123'))
    assert.equal(await cursorExecutable(paths,[project]),latest)
    const native = join(folder,'cursor-agent.exe')
    await writeFile(native,'')
    assert.equal(await cursorExecutable(paths,[project]),native)
    await assert.rejects(cursorExecutable(paths,[folder]),/找不到 Cursor/)
    console.log('Cursor CLI 发现顺序、工程隔离、无关程序排除通过。')
  } finally {
    for (const [key,value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(folder,{recursive:true,force:true,maxRetries:4})
  }
}

{
  const greeting = { protocolVersion:1, authMethods:[{id:'cursor_login'}], agentCapabilities:{
    loadSession:true, promptCapabilities:{image:true} } }
  const model = 'composer'
  const options = (mode, value, fast = false) => [
    {id:'mode',category:'mode',type:'select',currentValue:mode,options:['agent','plan','ask'].map(value=>({value}))},
    {id:'model',category:'model',type:'select',currentValue:value,options:[{value:'default[]',name:'Auto'},{value:model,name:'Composer'}]},
    ...(value === model ? [
      {id:'fast',category:'model_config',type:'select',currentValue:String(fast),options:[{value:'true'},{value:'false'}]},
      {id:'reasoning',category:'thought_level',currentValue:'high',options:[{value:'low'},{value:'high'}]},
    ] : []),
  ]
  const {link,answer,next,send,calls,update,events} = fake('cursor','auto')
  const connect = link.connect('session')
  assert.equal(calls[0].params.clientCapabilities._meta.parameterizedModelPicker,true)
  answer(1,greeting)
  const auth = await next('authenticate')
  assert.deepEqual(auth.params,{methodId:'cursor_login'})
  answer(auth.id,{})
  const load = await next('session/load')
  assert.equal(load.params.sessionId,'session')
  update('旧记录不应重复')
  answer(load.id,{configOptions:options('agent','default[]')})
  await connect
  const controls = link.controls
  assert.deepEqual(controls.snapshot().modes,['agent','plan','ask'])
  assert.equal((await controls.catalog()).models.length,2)
  assert.equal(calls.length,3)
  await assert.rejects(controls.usage(),/找不到 Cursor CLI/)
  await assert.rejects(controls.selectMode('session','auto'))
  assert.equal(calls.length,3)
  const planned = controls.selectMode('session','plan')
  const change = await next('session/set_config_option')
  assert.equal(change.params.configId,'mode')
  answer(change.id,{configOptions:options('plan','default[]')})
  assert.equal((await planned).mode,'plan')
  const choice = controls.select('session',model)
  const choose = await next('session/set_config_option')
  assert.equal(choose.params.value,model)
  answer(choose.id,{configOptions:options('plan',model)})
  assert.equal((await choice).model,model)
  assert.equal(controls.snapshot().fast,false)
  assert.deepEqual(controls.snapshot().models.map(item=>item.efforts),[[],['low','high']])
  const fast = controls.selectSpeed('session',model,true)
  const speed = await next('session/set_config_option')
  assert.deepEqual(speed.params,{sessionId:'session',configId:'fast',value:'true'})
  answer(speed.id,{configOptions:options('plan',model,true)})
  assert.equal((await fast).fast,true)
  const stale = controls.selectSpeed('session',model,false)
  answer((await next('session/set_config_option')).id,{configOptions:options('plan',model,true)})
  await assert.rejects(stale,/未确认 Fast/)
  const restore = controls.restore('session',model,'high','plan',false)
  const restored = await next('session/set_config_option')
  assert.equal(restored.params.value,'false')
  answer(restored.id,{configOptions:options('plan',model,false)})
  assert.ok(await restore)
  assert.equal(await controls.restore('session',model,undefined,'missing'),false)
  const turn = link.prompt('review', [{mimeType:'image/png',data:'test'}])
  assert.equal((await next('session/prompt')).params.prompt[1].type,'image')
  update('正文')
  send({id:72,method:'session/request_permission',params:{sessionId:'session',toolCall:{title:'写入测试文件'},
    options:[{optionId:'once',kind:'allow_once'},{optionId:'reject',kind:'reject_once'}]}})
  link.decide(events.find(event=>event.type==='approval').token,false)
  assert.equal(calls.at(-1).result.outcome.optionId,'reject')
  link.stop()
  await next('session/cancel')
  answer((await next('session/prompt')).id,{stopReason:'cancelled'})
  await turn
  assert.equal(link.stopped,true)
  assert.equal(link.response,'正文')
  await link.close()
  const absent = fake('cursor')
  const opening = absent.link.connect('')
  absent.answer(1,greeting)
  absent.send({id:(await absent.next('authenticate')).id,error:{code:-32602,message:'Invalid params',
    data:{message:'Failed to open browser for login. https://example.org/private'}}})
  await assert.rejects(opening,/^Error: 请先登录 Cursor CLI，再重试。$/)
  assert.ok(!absent.calls.some(call=>call.method==='session/new'))
  await absent.link.close()
  const incompatible = fake('cursor')
  const incompatibleLogin = incompatible.link.connect('')
  incompatible.answer(1,{protocolVersion:1,authMethods:[]})
  await assert.rejects(incompatibleLogin,/未提供 Cursor/)
  await incompatible.link.close()
  for (const access of ['ask','auto','full']) {
    const args = launchOptions('cursor',access)
    assert.ok(args.includes('acp') && !args.includes('--trust'))
    assert.equal(args.includes('--force'),access==='full')
    assert.equal(args.includes('--auto-review'),access==='auto')
    assert.equal(args.includes('enabled'),access!=='full')
  }
  console.log('Cursor ACP 登录、恢复、模型、工作模式、拒绝、停止、能力边界通过。')
}

{
  for (const agent of ['antigravity','codex']) {
    for (const access of ['auto','full']) {
      const {link,connect} = fake(agent,access)
      await connect()
      await link.close()
    }
  }
  const { link, child, events, calls, send, answer, next, connect, update } = fake('antigravity')
  await connect()
  const turn = link.prompt('test', [{mimeType:'image/png',data:'abc'}])
  assert.deepEqual((await next('session/prompt')).params.prompt[1], {type:'image',mimeType:'image/png',data:'abc'})
  update('错', 'other')
  const fragment = Buffer.from(JSON.stringify({ method: 'session/update', params: {
    sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '测试' } },
  } }) + '\n')
  const boundary = fragment.indexOf('测') + 1
  child.stdout.write(fragment.subarray(0, boundary))
  child.stdout.write(fragment.subarray(boundary))
  const permission = id => send({ id, method: 'session/request_permission', params: {
    sessionId: 'session', toolCall: { title: '读取测试文件' },
    options: [{ optionId: 'all', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
  } })
  permission(3)
  permission(4)
  const first = events.find(event => event.type === 'approval')
  link.decide(first.token, false)
  assert.equal(calls.at(-1).result.outcome.optionId, 'deny')
  assert.throws(() => link.decide(first.token, true))
  link.decide(events.at(-1).token, true)
  assert.equal(calls.at(-1).result.outcome.optionId, 'once')
  send({ id: 5, method: 'fs/write_text_file', params: { sessionId: 'session' } })
  assert.equal(calls.at(-1).error.code, -32601)
  update('完成')
  answer((await next('session/prompt')).id, { stopReason: 'end_turn' })
  await turn
  update('迟到')
  assert.equal(link.response, '测试完成')
  assert.equal(events.filter(event => event.type === 'text').map(event => event.text).join(''), '测试完成')
  const interrupted = link.prompt('cancel')
  permission(8)
  link.stop()
  await next('session/cancel')
  assert.equal(calls.find(call => call.id === 8).result.outcome.optionId, 'deny')
  update('不该显示')
  answer((await next('session/prompt')).id, { stopReason: 'cancelled' })
  await interrupted
  assert.equal(link.response, '')
  assert.equal(link.stopped, true)
  await link.close()
}
{
  const {link,connect,answer,next} = fake('antigravity')
  await connect(true)
  const current = link.prompt('检查输入范围')
  const initial = await next('session/prompt')
  const direct = link.steer('只读')
  const request = await next('_session/steering')
  assert.deepEqual(request.params,{sessionId:'session',prompt:[{type:'text',text:'只读'}]})
  answer(request.id,{outcome:'injected'})
  await direct
  const failure = link.steer('不允许自动重试')
  answer((await next('_session/steering')).id,{outcome:'promptRequired'})
  await assert.rejects(failure,/未确认/)
  answer(initial.id,{stopReason:'end_turn'})
  await current
  await link.close()
}
{
  const { link, events, calls, send, answer, next, connect } = fake('codex')
  await connect()
  const input = link.prompt('first')
  const params = { threadId: 'session', turnId: 't1' }
  answer((await next('turn/start')).id, { turn: { id: 't1' } })
  send({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'item', delta: 'hello' } })
  send({ method: 'item/agentMessage/delta', params: { ...params, turnId: 'stale', delta: 'bad' } })
  send({ method: 'item/completed', params: { ...params, item: { type: 'agentMessage', id: 'item', text: 'hello!' } } })
  const authorize = (id, extra) => send({ id, method: 'item/commandExecution/requestApproval', params: { ...params, command: 'echo test', ...extra } })
  authorize(10)
  link.decide(events.at(-1).token, false)
  assert.equal(calls.at(-1).result.decision, 'decline')
  authorize(11, { availableDecisions: ['acceptForSession', 'decline'] })
  assert.equal(calls.at(-1).result.decision, 'decline')
  authorize(12, { threadId: 'wrong' })
  assert.equal(calls.at(-1).error.code, -32601)
  send({ method: 'turn/completed', params: { ...params, turn: { id: 't1', status: 'completed' } } })
  await input
  assert.equal(link.response, 'hello!')
  const cancelled = link.prompt('stop')
  link.stop()
  answer((await next('turn/start')).id, { turn: { id: 't2' } })
  const stop = await next('turn/interrupt')
  assert.equal(stop.params.turnId, 't2')
  answer(stop.id, {})
  send({ method: 'turn/completed', params: { threadId: 'session', turn: { id: 't2', status: 'interrupted' } } })
  await cancelled
  assert.ok(link.stopped)
  await link.close()
}
{
  const { link, send, calls, events, connect, answer, next } = fake('codex')
  await connect()
  const input = link.prompt('permissions')
  const params = { threadId: 'session', turnId: 'current' }
  send({ method: 'turn/started', params: { threadId: 'session', turn: { id: 'older' } } })
  send({ method: 'item/agentMessage/delta', params: { ...params, turnId:'older', itemId:'done',delta:'上次会话' } })
  send({ method: 'item/agentMessage/delta', params: { ...params, itemId:'fast',delta:'已找到配置。' } })
  assert.equal(link.response,'')
  answer((await next('turn/start')).id, { turn: { id: 'current' } })
  assert.equal(link.response,'已找到配置。')
  send({ method: 'item/permissions/requestApproval', id: 51, params })
  assert.deepEqual(calls.at(-1).result, { permissions: {}, scope: 'turn' })
  send({ method: 'item/commandExecution/requestApproval', id: 52, params: { ...params, command: 'echo ok' } })
  const approval = events.at(-1)
  link.decide(approval.token, true)
  assert.equal(calls.at(-1).result.decision, 'accept')
  send({ method: 'item/fileChange/requestApproval', id: 53, params })
  assert.equal(calls.at(-1).result.decision, 'decline')
  send({ method: 'item/commandExecution/requestApproval', id: 54, params: { ...params, command: 'echo other' } })
  const expired = events.at(-1)
  send({ method: 'serverRequest/resolved', params: { ...params, requestId: 54 } })
  assert.throws(() => link.decide(expired.token, true))
  send({ method: 'account/updated', params: { authMode: null } })
  await assert.rejects(input, /账号状态/)
  await link.close()
}
for (const scenario of ['malformed', 'size', 'crash', 'offline', 'protocol']) {
  const { link, child, answer, connect, update } = fake('antigravity')
  if (scenario === 'protocol') {
    const pending = link.connect('')
    answer(1, { protocolVersion: 99 })
    await assert.rejects(pending, /协议/)
  } else {
    await connect()
    const result = link.prompt('test')
    if (scenario === 'malformed') child.stdout.write('bad\n')
    if (scenario === 'size') update('x'.repeat(524289))
    if (scenario === 'crash') child.emit('exit', 1)
    if (scenario === 'offline') child.stdout.end()
    await assert.rejects(result)
  }
  await link.close()
}
{
  const { link, answer, next } = fake('codex')
  const start = link.connect('')
  answer(1, {})
  answer((await next('account/read')).id, { account: null, requiresOpenaiAuth: true })
  await assert.rejects(start, /登录/)
  await link.close()
}
const directory = await mkdtemp(join(tmpdir(), 'chert-assistant-history-'))
try {
  const root = join(directory, '工程')
  const host = new Assistant(directory)
  await mkdir(root)
  const client = { id: 1, roots: [root], current: () => true, send() {}, confirmFull: async () => false }
  const key = process.platform === 'win32' ? root.toLowerCase() : root
  const file = join(directory, createHash('sha256').update(key).digest('hex') + '-codex.jsonl')
  const query = { agent: 'codex', root, action: 'history' }
  const lines = Array.from({ length: 5000 }, (_, i) => JSON.stringify({ key: String(i), id: 'hidden', input: '第' + i, text: '回复'.repeat(60) }))
  await writeFile(file, lines.join('\n') + '\n')
  let remaining = lines.length
  let before
  do {
    const result = await host.request(client, { ...query, before })
    assert.ok(result.turns.length <= 50)
    for (const turn of result.turns.reverse()) {
      assert.equal(turn.input, '第' + --remaining)
      assert.ok(!('id' in turn))
    }
    before = result.before
  } while (before)
  assert.equal(remaining, 0)
  assert.deepEqual(await host.request(client, { ...query, revision: '4999' }), { unchanged: true, title:'第0' })
  const sessions = await host.request(client, {...query,action:'sessions'})
  assert.equal(sessions.length,1)
  assert.equal(sessions[0].count,5000)
  const search = { ...query,action:'searchHistory',input:'第1555' }
  const started = performance.now()
  const {hits} = await host.request(client,search)
  console.log('5000 轮历史，单个正文命中耗时 ' + Math.round(performance.now()-started) + ' ms')
  assert.equal(hits.length,1)
  assert.equal(hits[0].position,1556)
  assert.equal(hits[0].pageEnd,1556)
  assert.equal(hits[0].role,'提问')
  assert.equal((await host.request(client,{...query,before:hits[0].position})).turns.at(-1).key,hits[0].turn)
  const batch = await host.request(client,{...search,input:'回复'})
  assert.equal(batch.hits.length,24)
  const next = await host.request(client,{...search,input:'回复',cursor:batch.cursor})
  assert.equal(next.hits[0].position,batch.hits.at(-1).position-1)
  assert.equal((await host.request(client,{...search,input:'hidden'})).hits.length,0)
  assert.equal((await host.request(client,{...search,session:'other'})).hits.length,0)
  await assert.rejects(host.request(client,{...search,input:'X'.repeat(129)}),/128/)
  const obsolete = host.request(client,{...search,input:'回复'})
  await host.request(client,{...search,input:''})
  assert.deepEqual(await obsolete,{hits:[]})
  assert.ok(!JSON.stringify(sessions).includes('hidden'))
  await host.request(client,{...query,action:'renameSession',session:sessions[0].key,title:'旧记录'})
  assert.deepEqual(await host.request(client, { ...query, revision: '4999' }), { unchanged: true, title:'旧记录' })
  assert.equal((await host.request(client,{ ...query, before:160 })).title,'旧记录')
  assert.equal((await new Assistant(directory).request(client,{...query,action:'sessions'}))[0].title,'旧记录')
  await assert.rejects(host.request(client,{...query,action:'deleteSession',session:'unknown'}),/会话/)
  await assert.rejects(host.request(client,{...query,action:'renameSession',session:sessions[0].key,title:'  '}),/名称/)
  await assert.rejects(host.request(client, { ...query, root: directory }))
  await assert.rejects(host.request(client, { ...query, agent: '__proto__' }))
  await assert.rejects(host.request(client, { ...query, action: 'send', revision: 'old', input: 'text' }), /更新/)
  for (const attachment of [{name:'broken\nfile',text:'x'},{name:'file',text:'a'.repeat(24001)}])
    await assert.rejects(host.request(client, { ...query, action:'send', input:'text', attachments:[attachment] }),/附件无效/)
  const params = { ...query, action:'preferences' }
  assert.equal((await host.request(client,params)).access,'auto')
  await host.request(client,{...query, action:'setAccess', access:'ask'})
  const reopened = new Assistant(directory)
  assert.equal((await reopened.request(client,params)).access,'ask')
  assert.equal((await reopened.request(client,{...params,agent:'antigravity'})).access,'auto')
  await assert.rejects(host.request(client,{...query, action:'setAccess', access:'bypass'}))
  await assert.rejects(host.request(client,{...query, action:'send',input:'x', attachments:[{name:'test.png',mimeType:'image/png',data:'YQ=='}]}),/图片格式无效/)
  await assert.rejects(host.request(client,{...query, action:'send',input:'x', attachments:Array(9).fill({name:'x',text:'ok'})}),/8 个附件/)
  await host.request(client,{...query,action:'setAccess',access:'auto'})
  assert.equal((await reopened.request(client,params)).access,'auto')
  assert.deepEqual((await host.request(client, { ...query, agent: 'antigravity' })).turns, [])
} finally { await rm(directory, { recursive: true, force: true }) }
console.log('双协议握手、消息分片、单次授权与拒绝、取消、越界、异常、隔离及 1 万条消息分页通过。')

{
  const { skillStatus } = await import('../dist-shell/assistant.cjs')
  const home = await mkdtemp(join(tmpdir(), 'chert-setup-'))
  try {
    assert.equal((await skillStatus(home)).installed,false)
    const installed = await skillStatus(home,true)
    assert.ok(installed.installed)
    assert.ok((await skillStatus(home,true)).installed)
    await writeFile(installed.path,'已有技能')
    assert.ok((await skillStatus(home,true)).conflict)
    assert.equal(await (await import('node:fs/promises')).readFile(installed.path,'utf8'),'已有技能')
  } finally { await rm(home,{recursive:true,force:true}) }
}
{
  const { SessionControls, googleLimits, antigravityUsageError } = await import('../dist-shell/assistantOptions.cjs')
  assert.equal(antigravityUsageError('Eligibility check failed: it is not currently available in your location.',false), 'Antigravity 暂不支持当前地区。')
  assert.match(antigravityUsageError('',true), /超时/)
  assert.equal(antigravityUsageError('unknown failure: private information',false), '暂时无法获取用量，请稍后重试。')
  const cli = {
    accountId: 'test',
    rateLimits: { limitId: 'codex', primary: { usedPercent: 23, windowDurationMins: 300, resetsAt: 1900000000 } },
    rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'sample-card', resetType: 'codexRateLimits', status: 'available' }] },
  }
  const spent = []
  const provider = new SessionControls('codex','','',async (method,args) => {
    if (method === 'account/rateLimits/read') return cli
    assert.equal(method,'account/rateLimitResetCredit/consume')
    spent.push(args)
    return {outcome:'reset'}
  })
  const snapshot = await provider.usage()
  assert.equal(snapshot.limits[0].left,77)
  assert.equal(snapshot.count,1)
  assert.ok(snapshot.canUse)
  await provider.reset(async () => false)
  assert.equal(spent.length,0)
  await assert.rejects(provider.reset(async () => {cli.accountId = 'changed'; return true}),/额度已变化/)
  assert.equal(spent.length,0)
  await provider.usage()
  await provider.reset(async () => true)
  assert.equal(spent[0].creditId,'sample-card')
  assert.match(spent[0].idempotencyKey,/^[a-z0-9-]{36}$/)
  await assert.rejects(provider.reset(async () => true))
  assert.equal(spent.length,1)
  const quota = googleLimits({command:{data:{groups:[{name:'Gemini Models', buckets:[
    {remaining_fraction:0, window:'weekly'}, {remaining_fraction:0.74,window:'rolling',name:'Five Hour Limit Remaining'}, {name:'unknown'},
  ]}]}}})
  assert.deepEqual(quota.map(v=>v.left),[0,74])
  assert.equal(quota[1].name, 'Gemini · 5 小时')
}
{
  const { link, connect, next, send, answer, events } = fake('codex')
  await connect()
  const list = link.controls.catalog()
  answer((await next('model/list')).id, {data:[{
    model:'sample',displayName:'Demo',serviceTiers:[{id:'priority',name:'Fast'}],inputModalities:['text','image'],supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}], defaultReasoningEffort:'low',
  },{model:'basic',displayName:'Basic'}]})
  await list
  await link.controls.select('session','sample')
  assert.equal(link.controls.snapshot().fast,false)
  await assert.rejects(link.controls.selectSpeed('session','basic',true))
  await assert.rejects(link.controls.selectSpeed('session','sample','false'))
  assert.equal(await link.controls.restore('session','basic',undefined,undefined,true),false)
  assert.equal((await link.controls.selectSpeed('session','sample',true)).fast,true)
  await link.controls.select('session','sample','high')
  await assert.rejects(link.controls.select('session','other'))
  await assert.rejects(link.controls.select('session','sample','unsupported'))
  const turn = link.prompt('test',[{mimeType:'image/png',data:'abc'}])
  const start = await next('turn/start')
  assert.deepEqual(start.params.input[1], {type:'image',url:'data:image/png;base64,abc'})
  assert.equal(start.params.model,'sample')
  assert.equal(start.params.effort,'high')
  assert.equal(start.params.serviceTier,'priority')
  const ids = {threadId:'session',turnId:'example'}
  answer(start.id,{turn:{id:'example'}})
  send({method:'account/rateLimits/updated',params:{}})
  send({method:'item/agentMessage/delta',params:{...ids,itemId:'first',delta:'我会检查调用点。'}})
  send({method:'item/started',params:{...ids,item:{type:'commandExecution',id:'exec',command:'test command detail'}}})
  send({method:'item/completed',params:{...ids,item:{type:'agentMessage',id:'first',text:'我会检查调用点。'}}})
  send({method:'item/agentMessage/delta',params:{...ids,itemId:'second',delta:'检查'}})
  send({method:'item/completed',params:{...ids,item:{type:'agentMessage',id:'second',text:'检查完成。',phase:'final_answer'}}})
  send({method:'item/completed',params:{...ids,item:{type:'commandExecution',id:'exec',status:'failed'}}})
  send({method:'thread/tokenUsage/updated',params:{...ids,tokenUsage:{last:{totalTokens:401},modelContextWindow:3000}}})
  send({method:'item/reasoning/summaryTextDelta',params:{...ids,delta:'公开摘要'}})
  send({method:'item/reasoning/textDelta',params:{...ids,delta:'private'}})
  send({method:'turn/diff/updated',params:{...ids,diff:'diff --git a/a.c b/a.c\n--- a/a.c\n+++ b/a.c\n@@ -1 +1,2 @@\n-one\n+two\n+three\ndiff --git a/../bad b/../bad\n+++ b/../bad\n+bad'}})
  send({method:'turn/completed',params:{...ids,turn:{id:'example',status:'completed'}}})
  await turn
  assert.equal(link.response,'我会检查调用点。\n\n检查完成。')
  assert.equal(link.response.slice(link.finalOffset).trim(),'检查完成。')
  assert.ok(events.some(event => event.type === 'quotaChanged'))
  assert.deepEqual(link.activity.record(1).steps,[{label:'执行命令',at:'我会检查调用点。'.length,kind:'execute',status:'failed'}])
  assert.equal(events.findLast(event=>event.type==='activity').activity.steps[0].detail,'test command detail')
  assert.equal(link.activity.record(1).summary,'公开摘要')
  assert.deepEqual(link.activity.record(1).context,{used:401,size:3000})
  assert.deepEqual(link.activity.record(1).changes,[{path:'a.c',added:2,removed:1}])
  const stream = events.filter(event => event.type === 'activity' || event.type === 'text')
  assert.deepEqual(stream.map(event => event.type),['text','activity','text','activity'])
  assert.equal(stream[1].activity.steps[0].status,'running')
  assert.ok(stream.at(-1).activity.changes[0].preview.includes('+two'))
  assert.equal((await link.controls.selectSpeed('session','sample',false)).fast,false)
  assert.equal(link.controls.overrides().serviceTier,'default')
  assert.ok(await link.controls.restore('session','sample','high',undefined,true))
  assert.equal(link.controls.overrides().serviceTier,'priority')
  await link.controls.select('session','basic')
  assert.equal(link.controls.snapshot().fast,undefined)
  assert.equal(link.controls.overrides().serviceTier,'default')
  console.log('Codex Fast 开关、请求参数、恢复与模型隔离通过。')
  await link.close()
}
{
  const { link, connect, next, send, answer } = fake('antigravity')
  await connect()
  const options = currentValue => [
    {id:'model',category:'model',currentValue:'test',options:[{value:'test',name:'Demo'}]},
    {id:'thought_level',category:'thought_level',currentValue,options:[{value:'medium'},{value:'high'}]},
  ]
  link.controls.config(options('medium'))
  const change = link.controls.select('session','test','high')
  const option = await next('session/set_config_option')
  assert.deepEqual(option.params,{sessionId:'session',configId:'thought_level',value:'high'})
  answer(option.id,{configOptions:options('high')})
  assert.equal((await change).effort,'high')
  const turn = link.prompt('update')
  const update = data => send({method:'session/update',params:{sessionId:'session',update:data}})
  update({sessionUpdate:'usage_update',used:150,size:600})
  update({sessionUpdate:'agent_thought_chunk',content:{text:'private'}})
  update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'准备更新文件。'}})
  update({sessionUpdate:'tool_call',toolCallId:'file',kind:'edit',title:'更新文件',content:[{type:'diff',path:'hello.c',oldText:'a\nb',newText:'c\nd\nb'}]})
  assert.deepEqual(link.activity.record(10).changes,[])
  update({sessionUpdate:'tool_call_update',toolCallId:'file',status:'completed'})
  answer((await next('session/prompt')).id,{stopReason:'end_turn'})
  await turn
  const record = link.activity.record(30)
  assert.ok(!JSON.stringify(record).includes('private'))
  assert.equal(record.context.used,150)
  assert.equal(record.steps[0].at, '准备更新文件。'.length)
  assert.equal(record.steps[0].kind,'edit')
  assert.deepEqual(record.changes,[{path:'hello.c',added:2,removed:1}])
  await link.close()
}
console.log('技能冲突保护、模型强度、上下文、模拟重置卡与差异归属通过。')

function testPdf() {
  const drawing = '0.1 0.3 0.6 rg 20 20 30 45 re f\n'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Resources <<>> /MediaBox [0 0 100 100] /Contents 4 0 R >>',
    '<< /Length ' + drawing.length + ' >>\nstream\n' + drawing + 'endstream']
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body,index) => {
    const position = pdf.length
    pdf += (index+1) + ' 0 obj\n' + body + '\nendobj\n'
    return String(position).padStart(10,'0') + ' 00000 n \n'
  })
  const length = pdf.length
  return Buffer.from(pdf + 'xref\n0 5\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + length + '\n%%EOF\n').toString('base64')
}
async function checkDocuments() {
  const source = [
    'Add-Type -AssemblyName System.IO.Compression',
    '$stream = [IO.MemoryStream]::new()',
    '$archive = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true)',
    ...['word/document.xml','ppt/slides/slide1.xml','xl/worksheets/sheet1.xml','xl/sharedStrings.xml'].map((part,index) => {
      const body = ['<w:p xmlns:w="test"><w:r><w:t>Reading</w:t></w:r></w:p>','<p><t>Slide</t></p>',
        '<row><c r="A1" t="s"><v>0</v></c></row>','<sst><si><t>Column</t></si></sst>'][index]
      return "$writer=[IO.StreamWriter]::new($archive.CreateEntry('" + part + "').Open());$writer.Write('" + body + "');$writer.Dispose()"
    }),
    '$archive.Dispose()',
    '[Console]::Write([Convert]::ToBase64String($stream.ToArray()))'
  ].join('\n')
  const data = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',source],{encoding:'utf8',windowsHide:true})
  for(const [format,word] of [['docx','Reading'],['xlsx','A1=Column'],['pptx','Slide']]){
    const {text} = await readDocument(format,data,8)
    assert.ok(text.includes(word),text)
  }
  const {pages} = await readDocument('pdf',testPdf(),1)
  assert.equal(pages.length,1)
  assert.ok(pages[0].startsWith('iVBORw0KGgo'))
  console.log('Windows PDF, DOCX, XLSX, PPTX OK')
}
if (process.platform === 'win32') await checkDocuments()

async function checkRestore() {
  const folder = await mkdtemp(join(tmpdir(),'chert-fake-cli-'))
  const root = join(folder,'draft')
  const executable = join(folder,process.platform === 'win32' ? 'codex.exe' : 'codex')
  const originalPath = process.env.PATH
  const requests = []
  let complete, waitForUsage, releaseUsage
  let nextThread = 'stored'
  const spawn = mock.method(childProcess, 'spawn', (file) => {
    assert.equal(file,executable)
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough() })
    const send = value => child.stdout.write(JSON.stringify(value)+'\n')
    let threadId
    child.stdin.on('end',()=>child.emit('close',0))
    child.stdin.on('data', chunk => {
      const {id,method,params} = JSON.parse(chunk)
      requests.push({method,params})
      const reply = result => send({id,result})
      if (method === 'initialize') reply({})
      if (method === 'account/read') reply({account:{type:'chatgpt'}})
      if (method === 'thread/start' || method === 'thread/resume') {
        threadId = method === 'thread/start' ? nextThread : params.threadId
        reply({thread:{id:threadId},cwd:root,approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:{type:'workspaceWrite'},model:'base'})
      }
      if (method === 'model/list') reply({data:[{model:'fixture',inputModalities:['image','text'],defaultReasoningEffort:'low',
        supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}]})
      if (method === 'account/rateLimits/read') {
        releaseUsage = () => reply({rateLimits:{primary:{usedPercent:20,windowDurationMins:300}}})
        waitForUsage?.()
      }
      if (method === 'turn/steer') reply({turnId:'step'})
      if (method === 'turn/start') {
        reply({turn:{id:'step'}})
        if (params.input.some(row => row.type === 'image'))
          send({method:'item/completed',params:{threadId,turnId:'step',item:{
            type:'imageGeneration',id:'reply-chart',status:'completed',result:png,savedPath:join(root,'reply.png'),
          }}})
        if (threadId === 'continued') send({method:'item/agentMessage/delta',params:{threadId,turnId:'step',itemId:'note',delta:'采样周期已核对。'}})
        complete = () => send({method:'turn/completed',params:{threadId,turn:{id:'step',status:'completed'}}})
        if (threadId === 'after-edit' || threadId === 'before-confirmation') {
          const event = {threadId,turnId:'step'}
          const file = join(root,'timing.h')
          const item = {id:'change', type:'fileChange', changes:[{path:file,kind:{type:'update'},
            diff:'@@ -1 +1 @@\n-#define PERIOD_MS 10\n+#define PERIOD_MS 20\n'}]}
          send({method:'item/agentMessage/delta',params:{...event,itemId:'progress',delta:'正在调整采样周期。'}})
          send({method:'item/started',params:{...event,item:{...item,status:'inProgress'}}})
          writeFile(file,'#define PERIOD_MS 20\n').then(() => {
            if (threadId === 'after-edit') {
              send({method:'item/completed',params:{...event,item:{...item,status:'completed'}}})
              send({method:'error',params:{...event,willRetry:false,error:{message:'simulated interruption'}}})
            } else child.emit('exit',1)
          })
        } else if (!waitForUsage) complete()
      }
    })
    return child
  })
  const client = {id:1,roots:[root],current:()=>true,send(){},confirmFull(){throw Error('不应弹出连接确认')}}
  const query = {agent:'codex',access:'auto',root,action:'send',revision:'',input:'',model:'fixture',effort:'high'}
  const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const attachments = [{name:'a.c#L2-L2',text:'int reading = 3;'},{name:'wave.png',mimeType:'image/png',data:picture}]
  let host = new Assistant(folder)
  try {
    await mkdir(root)
    await writeFile(executable,'')
    process.env.PATH = folder
    const stale = await host.request(client,{...query,attachments,model:'gone'})
    assert.equal(stale.reselect,true)
    assert.equal(requests.filter(r=>r.method==='turn/start').length,0)
    const result = await host.request(client,{...query,attachments})
    const first = requests.at(-1).params
    assert.equal(first.model,'fixture')
    assert.equal(first.effort,'high')
    assert.ok(first.input[0].text.includes('int reading = 3;'))
    assert.match(first.input[0].text,/briefly report concrete progress/)
    assert.equal(first.input[1].url,'data:image/png;base64,'+picture)
    await host.shutdown()
    host = new Assistant(folder)
    await host.request(client,{...query,revision:result.key,input:'next'})
    assert.equal(requests.find(r=>r.method==='thread/resume').params.threadId,'stored')
    assert.equal(requests.at(-1).params.model,'fixture')
    assert.equal(requests.at(-1).params.input.length,1)
    const started = new Promise(resolve => {waitForUsage=resolve})
    complete = undefined
    const pending = host.request(client,{...query,revision:result.key,input:'while running',requestId:'active'})
    for (let index=0; index<100 && !complete; index++) await wait(5)
    assert.ok(complete)
    assert.equal(requests.at(-1).params.input[0].text,'while running')
    const steer = { ...query, action:'steer', requestId:'active', input:'不要改源文件' }
    await assert.rejects(host.request(client,{...steer,requestId:'old'}), /已变化/)
    assert.equal((await host.request(client,steer)).delivered,true)
    assert.deepEqual(requests.at(-1),{method:'turn/steer',params:{threadId:'stored',expectedTurnId:'step',
      input:[{type:'text',text:'不要改源文件',text_elements:[]}]}})
    const usage = () => host.request(client,{...query,action:'usage'})
    const reads = Promise.all([usage(),usage()])
    await started
    assert.equal(requests.filter(request => request.method==='account/rateLimits/read').length,1)
    releaseUsage()
    assert.equal((await reads)[0].limits[0].left,80)
    complete()
    await pending
    const history = await host.request(client,{...query,action:'history'})
    assert.deepEqual(history.turns.at(-1).steers,['不要改源文件'])
    await assert.rejects(host.request(client,steer), /已变化/)
    assert.deepEqual(history.turns[0].attachments,['a.c#L2-L2','wave.png'])
    assert.equal(history.turns[0].replyImages[0].path,'reply.png')
    assert.equal(history.turns.at(-1).replyImages,undefined)
    assert.ok(!JSON.stringify(history).includes('int reading = 3;'))
    assert.ok(!JSON.stringify(history).includes(picture))
    await host.shutdown()
    waitForUsage = undefined
    nextThread = 'independent'
    const second = await host.request(client,{...query,fresh:true,input:'第二段会话',title:'  自定义会话名  '})
    assert.equal(second.title,'自定义会话名')
    assert.ok(!requests.at(-1).params.input[0].text.includes('自定义会话名'))
    assert.notEqual(second.session,result.session)
    await assert.rejects(host.request(client,{...query,session:result.session,input:'不允许串话'}),/会话/)
    await host.shutdown()
    const input = '检查名字，核对类型，再核对单位。'
    const snippets = [4,9,15].map((offset,index)=>({offset,name:'data.h#L'+index+'-L'+index,text:'SOURCE'+index}))
    const firstSession = {...query,input,session:result.session,revision:history.turns.at(-1).key}
    await assert.rejects(host.request(client,{...firstSession,attachments:[...snippets].reverse()}),/引用位置/)
    await host.request(client,{...firstSession,attachments:snippets})
    assert.equal(requests.findLast(item=>item.method==='thread/resume').params.threadId,'stored')
    assert.match(requests.at(-1).params.input[0].text,/检查名字.*SOURCE0.*，核对类型.*SOURCE1.*，再核对单位.*SOURCE2.*。/s)
    await host.shutdown()
    await host.request(client,{...query,action:'renameSession',session:result.session,title:'信号检查'})
    host = new Assistant(folder)
    const list = await host.request(client,{...query,action:'sessions'})
    assert.deepEqual(list.map(item=>[item.title,item.count]),[['信号检查',4],['自定义会话名',1]])
    const latest = await host.request(client,{...query,action:'history'})
    assert.ok(!JSON.stringify(latest).includes('SOURCE0'))
    assert.deepEqual(messageParts(latest.turns.at(-1)).map(part=>part.text || part.label),
      ['检查名字','data.h:0','，核对类型','data.h:1','，再核对单位','data.h:2','。'])
    await host.request(client,{...query,action:'deleteSession',session:result.session})
    const reopened = new Assistant(folder)
    await assert.rejects(reopened.request(client,{...query,action:'history',session:result.session}),/会话/)
    const surviving = await reopened.request(client,{...query,action:'history'})
    assert.deepEqual(surviving.turns.map(turn=>turn.input),['第二段会话'])
    assert.equal(surviving.session,second.session)
    assert.equal(surviving.title,'自定义会话名')
    const digest = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')
    await writeFile(join(folder,digest+'-cursor.jsonl'),JSON.stringify({
      key:'old',id:'private-cursor-thread',input:'private question',text:'private answer',first:true,
    })+'\n')
    const handoff = {...query,session:'old',logAgent:'cursor',revision:'old',input:'继续'}
    nextThread = 'continued'
    await assert.rejects(host.request(client,handoff),/确认/)
    await host.request(client,{...handoff,handoff:'只检查采样周期'})
    assert.doesNotMatch(JSON.stringify(requests),/private question|private answer|private-cursor-thread/)
    assert.match(requests.at(-1).params.input[0].text,/只检查采样周期.*继续/s)
    await host.shutdown()
    const mixed = await host.request(client,{...query,action:'history',agent:'cursor',session:'old'})
    assert.equal(mixed.turns.length,2)
    assert.equal(mixed.turns.at(-1).agent,'codex')
    assert.equal(mixed.title,'private question')
    await host.request(client,{...handoff,revision:mixed.turns.at(-1).key,input:'again'})
    assert.equal(requests.findLast(item=>item.method==='thread/resume').params.threadId,'continued')
    assert.doesNotMatch(requests.at(-1).params.input[0].text,/只检查采样周期/)
    await host.shutdown()
    assert.equal((await host.request(client,{...query,action:'sessions'})).length,1)
    const from = { ...query, action:'forkSession', agent:'cursor', session:'old', before:2, turn:mixed.turns.at(-1).key }
    await assert.rejects(host.request(client,{...from,turn:'wrong'}),/变化/)
    const forked = await host.request(client,from)
    const readBranch = { ...query,action:'history',agent:'cursor',session:forked.key }
    const branch = await host.request(client,readBranch)
    assert.equal(branch.turns.length,2)
    assert.ok(branch.turns.every(turn => turn.branch.session === 'old' && !turn.resumable && !turn.steps && !turn.attachments))
    assert.doesNotMatch(JSON.stringify(branch),/again|private-cursor-thread/)
    assert.notEqual(branch.turns.at(-1).key,from.turn)
    assert.equal((await host.request(client,{...readBranch,session:'old'})).turns.length,3)
    const firstBranchMessage = { ...handoff, session:forked.key, revision:branch.turns.at(-1).key, input:'再看单位' }
    nextThread = 'forked'
    const initial = requests.length
    await assert.rejects(host.request(client,firstBranchMessage),/确认/)
    await host.request(client,{...firstBranchMessage,handoff:'核对单位'})
    assert.match(requests.at(-1).params.input[0].text,/核对单位.*再看单位/s)
    assert.doesNotMatch(JSON.stringify(requests.slice(initial)),/thread\/resume|private answer|private-cursor-thread|采样周期已核对/)
    await host.shutdown()
    await host.request(client,{...readBranch,action:'deleteSession',session:'old'})
    assert.equal((await host.request(client,readBranch)).turns.length,3)
    const period = join(root,'timing.h')
    for (nextThread of ['after-edit','before-confirmation']) {
      await writeFile(period,'#define PERIOD_MS 10\n')
      const interrupted = await host.request(client,{...query,fresh:true,input:'调整采样周期',
        attachments:[{name:'timing.h',text:'#define PERIOD_MS 10\n'}]})
      assert.equal(interrupted.interrupted,true)
      assert.equal(interrupted.connected,false)
      const resume = {...query,session:interrupted.session,turn:interrupted.key,path:'timing.h'}
      const saved = await host.request(client,{...resume,action:'history'})
      assert.equal(saved.turns.length,1)
      assert.equal(saved.turns[0].text,'正在调整采样周期。')
      assert.equal(saved.turns[0].interrupted,true)
      assert.ok(!JSON.stringify(saved).includes('simulated interruption'))
      const undo = {...resume,action:'undoFile'}
      client.restore = async (file,after,before) => {
        assert.equal(file,period)
        assert.equal(after,'#define PERIOD_MS 20\n')
        assert.equal(before,'#define PERIOD_MS 10\n')
        await writeFile(file,before)
      }
      if (nextThread === 'after-edit') {
        assert.equal(saved.turns[0].changes[0].review,'ready')
        client.dirty = () => true
        await assert.rejects(host.request(client,undo),/未保存/)
        client.dirty = () => false
        assert.equal((await host.request(client,undo)).state,'undone')
      } else {
        for (const turn of [interrupted,saved.turns[0]]) {
          assert.deepEqual(turn.changes,[])
          assert.deepEqual(turn.otherChanges,[{path:'timing.h',review:'readonly',observed:true}])
        }
        await assert.rejects(host.request(client,undo))
      }
    }
    console.log('模拟 CLI 写入后中断、历史保留、已验证修改撤销及未确认写入保护通过。')
    console.log('正文搜索、分页与取消、指定回合分支、确认摘录、独立线程和删除原会话后恢复通过。')
    console.log('原回合追加、过期追加拒绝、跨助手显式交接、原生 ID 隔离、单历史和重连通过。')
    console.log('旧记录兼容、多会话续接、跨会话防串、三处行内引用顺序、改名与删除持久化通过。')
    console.log('过期模型拦截、混合附件、自动恢复线程与模型、历史附件脱敏通过。')
  } finally {
    await host.shutdown()
    process.env.PATH = originalPath
    spawn.mock.restore()
    await rm(folder,{recursive:true,force:true})
  }
}
async function checkReferencesAndDrafts() {
  const root = 'SignalLab'
  const path = root + '/sampling.h'
  const doc = Text.of(['// sensor','int period = 10;','int retries = 3;'])
  const from = doc.line(2).from + 13
  const selection = projectSelection(root,path,doc,from,from+2)
  assert.equal(selection.text,'10')
  assert.equal(selection.name,'sampling.h#L2-L2')
  const whole = {name:'sampling.h',text:doc.toString(),source:{path}}
  let reads = 0
  const read = async () => {
    reads++
    return Buffer.from(doc.toString().replaceAll('\n','\r\n'))
  }
  assert.deepEqual(await changedReferences([selection,whole],()=>null,read),[])
  assert.equal(reads,1)
  const dirty = text => () => ({dirty:true,state:{doc:Text.of(text.split('\n'))}})
  const latest = await changedReferences([selection,whole],dirty(doc.toString().replace('10','250')),read)
  assert.deepEqual(latest.map(item=>item.latest),['250',whole.text.replace('10','250')])
  assert.equal(reads,1)
  assert.deepEqual(await changedReferences([selection],dirty(whole.text.replace('3','4')),read),[])
  for (const moved of [dirty('// moved\n'+whole.text),dirty('int period = 50;'),()=>({missing:true})]) {
    const [item] = await changedReferences([selection],moved,read)
    assert.ok(item.reason && !item.latest)
  }
  const [removed] = await changedReferences([selection],()=>null,async()=>{throw Error('模拟文件已移除')})
  assert.equal(removed.reason,'文件无法读取')
  const [tooLong] = await changedReferences([whole],dirty('x'.repeat(24001)),read)
  assert.ok(tooLong.reason && !tooLong.latest)
  const create = () => ({drafts:new Map()})
  const other = create()
  const archived = archiveDrafts(create(),[{root,agent:'cursor',logAgent:'codex',key:'id',current:true,
    content:'核对采样值',attachments:[{...selection,text:'DO_NOT_STORE',offset:2},{name:'plot.png',data:'NOT_AN_IMAGE'}]}])
  assert.doesNotMatch(JSON.stringify(archived),/DO_NOT_STORE|NOT_AN_IMAGE|source|offset/)
  restoreDrafts(other,archived,['OtherProject'])
  assert.equal(other.drafts.size,0)
  restoreDrafts(other,archived,[root])
  assert.deepEqual(other.drafts.get('id').missing,['sampling.h#L2-L2','plot.png'])
  assert.equal(other.resume.logAgent,'codex')
  assert.equal(other.resume.agent,'cursor')
  other.drafts.delete('id')
  assert.equal(archiveDrafts(other),undefined)
  console.log('选区边界、换行、同文件单次读取、缺失和超长、跨助手草稿隔离及附件脱敏通过。')
}

async function checkSessionRecovery(agent, scenario) {
  const names = { deepseek:'deepseek-harness-acp', kimi:'Kimi Code CLI', trae:'traecli-acp', cursor:'Cursor', antigravity:'Antigravity' }
  const codex = agent === 'codex'
  const { link, child, answer, send, next, update, calls } = fake(agent)
  try {
    const rejected = ['incompatible', 'auth', 'wrong-session'].includes(scenario)
    const opening = link.connect('session')
    const handshake = rejected ? assert.rejects(opening) : opening
    const session = scenario === 'wrong-session' ? 'other' : 'session'
    if (codex) {
      answer(1, {})
      answer((await next('account/read')).id, scenario === 'auth' ? { requiresOpenaiAuth:true } : { account:{ type:'chatgpt' } })
      if (scenario !== 'auth') answer((await next('thread/resume')).id, {
        thread:{ id:session }, cwd:process.cwd(), sandbox:{ type:scenario === 'incompatible' ? 'unknown' : 'readOnly' },
        approvalPolicy:'on-request', approvalsReviewer:'user',
      })
    } else {
      answer(1, {
        protocolVersion:scenario === 'incompatible' ? 55 : 1, agentInfo:{ name:names[agent] },
        authMethods:[{ id:'cursor_login' }], agentCapabilities:{ sessionCapabilities:{ resume:{} } },
      })
      if (scenario !== 'incompatible') {
        if (agent === 'cursor') answer((await next('authenticate')).id, {})
        const { id } = await next('session/resume')
        if (scenario === 'auth') send({ id, error:{ code:-32000, message:'Authentication required' } })
        else answer(id, { sessionId:session, configOptions:[{ id:'mode', category:'mode', currentValue:'default' }] })
      }
    }
    await handshake
    const method = codex ? 'turn/start' : 'session/prompt'
    assert.equal(calls.some(packet => packet.method === method), false)
    assert.equal(link.connected, !rejected)
    if (rejected) return

    const request = link.prompt('读取示例')
    const fails = ['crash', 'malformed', 'size', 'offline'].includes(scenario)
    const done = fails ? assert.rejects(request) : request
    const outgoing = await next(method)
    if (codex) answer(outgoing.id, { turn:{ id:'now' } })
    const append = (delta, threadId = 'session') => codex
      ? send({ method:'item/agentMessage/delta', params:{ threadId, turnId:'now', itemId:'item', delta } })
      : update(delta, threadId)
    const complete = cancelled => codex
      ? send({ method:'turn/completed', params:{ threadId:'session', turn:{ id:'now', status:cancelled ? 'interrupted' : 'completed' } } })
      : answer(outgoing.id, { stopReason:cancelled ? 'cancelled' : 'end_turn' })
    if (scenario === 'crash') child.emit('exit', 1)
    else if (scenario === 'malformed') child.stdout.write('bad\n')
    else if (scenario === 'size') append('X'.repeat(524289))
    else if (scenario === 'offline') {
      append('已收到')
      child.stdout.end()
    } else if (scenario === 'interrupted') {
      link.stop()
      if (codex) answer((await next('turn/interrupt')).id, {})
      else await next('session/cancel')
      append('已取消')
      complete(true)
    } else {
      append('无关消息', 'other')
      const count = scenario === 'recovered' ? 1500 : 1
      for (let index = 0; index < count; index++) append('答')
      complete(false)
    }
    await done
    if (scenario === 'interrupted') {
      assert.equal(link.stopped, true)
      assert.equal(link.response, '')
    } else if (!fails) {
      append('迟到')
      assert.equal(link.response, scenario === 'recovered' ? '答'.repeat(1500) : '答')
    }
    assert.equal(calls.filter(packet => packet.method === method).length, 1)
  } finally {
    await link.close()
  }
}

for (const agent of Object.keys(agents)) {
  for (const scenario of ['incompatible', 'auth', 'wrong-session', 'late', 'interrupted', 'malformed', 'size', 'offline', 'crash', 'recovered']) {
    await checkSessionRecovery(agent, scenario)
  }
  console.log(agent, '本地会话恢复与异常回放 10 项通过。')
}

await checkReferencesAndDrafts()
await checkRestore()
