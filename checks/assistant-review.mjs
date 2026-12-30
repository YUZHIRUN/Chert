import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { TurnReview, ReviewBook } from '../dist-shell/assistantReview.cjs'
import { TurnActivity } from '../dist-shell/assistantActivity.cjs'
import { gitReference } from '../ui/assistantAttachments.js'

const directory = await mkdtemp(join(tmpdir(), 'chert-review-'))
const root = join(directory, 'project')
const path = 'sensor.c'
const file = join(root, path)
const before = '\uFEFF/* user calibration */\r\nint offset = 7;\r\nint gain = 2;\r\n'
const after = before.replace('gain = 2', 'gain = 4')
const patch = '@@ -2,2 +2,2 @@\n int offset = 7;\n-int gain = 2;\n+int gain = 4;\n'
const scope = { root, agent:'codex', owner:1, session:'first', turn:'one' }
const book = new ReviewBook()
const client = {
  opened: new Set([file]), dirty: () => false,
  restore: async (target, expected, replacement) => {
    const input = [
      { id:1, method:'root', path:root },
      { id:2, method:'undoAgentEdit', path:target, text:expected, replacement },
    ].map(request => JSON.stringify(request) + '\n').join('')
    const result = spawnSync(resolve('target/debug/chert-core' + (process.platform === 'win32' ? '.exe' : '')),
      [], { input, encoding:'utf8', windowsHide:true })
    assert.equal(result.status, 0, result.stderr)
    const reply = result.stdout.trim().split('\n').map(line => JSON.parse(line)).find(item => item.id === 2)
    assert.ok(reply)
    if (reply.error) throw Error(reply.error)
  },
}
async function start(text = before, current = client) {
  await writeFile(file, text)
  const activity = new TurnActivity(root, () => {})
  activity.start()
  activity.review = new TurnReview(root, current)
  await activity.review.capture([])
  return activity
}
function edit(activity, diff = patch, kind = 'update') {
  activity.codex('item/completed', { item:{type:'fileChange', id:'step', status:'completed',
    changes:[{path:file, kind:{type:kind}, diff}]}})
}
async function finish(activity) {
  activity.flush()
  const changes = activity.record(100).changes
  const files = await activity.review.finish(changes)
  book.store(scope,files)
  assert.ok(!JSON.stringify(book.describe(scope,changes)).includes('user calibration'))
  return files[0]
}
const action = (name, extra = {}, current = client) => book.request({...scope,...extra},path,name,current)

try {
  await mkdir(root)
  const git = (...args) => execFileSync('git', args, { cwd:root, windowsHide:true, encoding:'utf8' })
  git('init','--quiet')
  await writeFile(file,before.replace('offset = 7','offset = 5'))
  git('add','--',path)
  const staged = git('show', ':' + path)
  let activity = await start()
  edit(activity)
  await writeFile(file,after)
  assert.equal((await finish(activity)).state,'ready')
  for (const other of [{owner:2},{root:directory},{session:'unrelated'},{turn:'other'},{agent:'antigravity'}])
    await assert.rejects(action('undoFile',other), /过期/)
  await assert.rejects(action('undoFile',{}, {...client,dirty:()=>true}), /未保存/)
  assert.equal((await action('undoFile')).state,'undone')
  assert.equal(git('show', ':' + path),staged)
  assert.deepEqual(await readFile(file),Buffer.from(before))
  await assert.rejects(action('undoFile'))
  assert.deepEqual(await readFile(file),Buffer.from(before))

  activity = await start()
  edit(activity)
  await writeFile(file,after)
  await finish(activity)
  const newer = after.replace('gain = 4','gain = 11')
  await writeFile(file, newer)
  await assert.rejects(action('undoFile'),/更改/)
  await assert.rejects(client.restore(file,after,before),/冲突/)
  assert.equal(await readFile(file,'utf8'),newer)

  activity = await start()
  edit(activity)
  await writeFile(file,after.replace('offset = 7','offset = 9'))
  assert.equal((await finish(activity)).state,'readonly')
  await assert.rejects(action('undoFile'))
  activity = await start()
  edit(activity)
  await writeFile(file,after)
  await finish(activity)
  await action('keepFile')
  await assert.rejects(action('undoFile'))
  assert.equal(await readFile(file,'utf8'),after)

  activity = await start()
  activity.codex('turn/diff/updated',{diff:'diff --git a/sensor.c b/sensor.c\n--- a/sensor.c\n+++ b/sensor.c\n'+patch})
  await writeFile(file,after)
  assert.equal((await finish(activity)).state,'readonly')
  await assert.rejects(action('undoFile'))
  activity = await start()
  edit(activity,patch.replace('@@ -2,2','@@ -1,3'))
  await writeFile(file,after)
  assert.equal((await finish(activity)).state,'readonly')

  activity = await start('A\nB\nC\nD\n')
  edit(activity,'@@ -1 +1 @@\n-A\n+aa\n@@ -3 +3,2 @@\n-C\n+c1\n+c2\n')
  edit(activity,'@@ -2 +2 @@\n-B\n+bb\n')
  await writeFile(file,'aa\nbb\nc1\nc2\nD\n')
  assert.equal((await finish(activity)).state,'ready')
  await action('undoFile')
  assert.equal(await readFile(file,'utf8'),'A\nB\nC\nD\n')

  activity = await start()
  activity.acp({sessionUpdate:'tool_call',toolCallId:'stage',kind:'edit',status:'in_progress',
    content:[{type:'diff',path:file,oldText:before,newText:after}]})
  activity.acp({sessionUpdate:'tool_call_update',toolCallId:'stage',status:'completed'})
  await writeFile(file,after)
  assert.equal((await finish(activity)).state,'ready')
  await action('undoFile')
  assert.deepEqual(await readFile(file),Buffer.from(before))

  if (process.platform === 'win32') {
    const urlPath = '/' + file.replaceAll('\\','/')
    activity = await start()
    activity.acp({sessionUpdate:'tool_call',toolCallId:'native',kind:'edit',status:'in_progress',locations:[{path:file}]})
    activity.acp({sessionUpdate:'tool_call_update',toolCallId:'native',kind:'edit',status:'completed',
      content:[{type:'diff',path:urlPath,oldText:before,newText:after}]})
    await writeFile(file,after)
    assert.equal((await finish(activity)).state,'ready')
    assert.equal(activity.record(100).changes[0].path,path)
    await action('undoFile')
    assert.deepEqual(await readFile(file),Buffer.from(before))
    for (const external of ['/' + join(directory,'outside.c').replaceAll('\\','/'),urlPath+'/../.git/config','//server/share/x']) {
      activity = await start()
      activity.acp({sessionUpdate:'tool_call',toolCallId:'invalid',kind:'edit',status:'completed',
        content:[{type:'diff',path:external,oldText:before,newText:after}]})
      assert.deepEqual(activity.record(100).changes,[])
    }
  }

  activity = await start(before, {...client, dirty:()=>true})
  edit(activity)
  await writeFile(file,after)
  assert.equal((await finish(activity)).state,'readonly')
  let observe
  const watched = {...client, observe:listener => { observe = listener; return () => { observe = null } }}
  activity = await start(before, watched)
  const stop = activity.review.observe()
  await writeFile(file,after)
  observe(file)
  observe(join(directory,'outside.c'))
  observe(join(root,'.git','index'))
  stop()
  const observed = await activity.review.finish(Object.freeze([]))
  assert.equal(observed.length,1)
  assert.equal(observed[0].state,'readonly')
  assert.equal(observed[0].before,before)
  assert.equal(observed[0].after,after)
  assert.equal(observe,null)
  book.store(scope,observed)
  const legacy = [{path,observed:true},{path:'real.c',added:1}]
  const mixed = book.describe(scope,legacy)
  assert.deepEqual(mixed.changes,[{path:'real.c',added:1}])
  assert.deepEqual(mixed.otherChanges,[{path,review:'readonly',observed:true}])
  assert.ok((await action('reviewFile')).observed)
  for (const name of ['undoFile','keepFile']) await assert.rejects(action(name),/仅可查看/)
  assert.equal(await readFile(file,'utf8'),after)
  assert.equal(book.describe({...scope,owner:2},legacy).otherChanges,undefined)
  book.release(scope.owner)
  assert.deepEqual(book.describe(scope,legacy).changes,[{path:'real.c',added:1}])
  assert.equal(book.describe(scope,legacy).otherChanges,undefined)

  for (const scenario of ['no baseline','unchanged','reverted','saved','dirty','empty','no tools']) {
    let dirty = false
    activity = await start(scenario === 'empty' ? '' : before, {
      ...watched, opened:scenario === 'no baseline' ? new Set() : client.opened, dirty:() => dirty,
    })
    const detach = activity.review.observe()
    if (scenario !== 'unchanged') await writeFile(file,after)
    if (scenario === 'reverted') await writeFile(file,before)
    if (scenario === 'saved') observe(file,'editor')
    dirty = scenario === 'dirty'
    observe(file)
    observe(file)
    detach()
    const changes = []
    const reviews = await activity.review.finish(changes,scenario !== 'no tools')
    assert.deepEqual(changes,[],scenario)
    if (scenario === 'empty') {
      assert.equal(reviews.length,1)
      assert.equal(reviews[0].before,'')
      assert.equal(reviews[0].state,'readonly')
    } else assert.deepEqual(reviews,[],scenario)
  }

  activity = await start(before,watched)
  const detach = activity.review.observe()
  await writeFile(file,after)
  observe(file,'editor')
  activity.codex('turn/diff/updated',{diff:'diff --git a/sensor.c b/sensor.c\n--- a/sensor.c\n+++ b/sensor.c\n'+patch})
  assert.deepEqual(activity.record(0).changes,[])
  edit(activity)
  detach()
  assert.equal((await finish(activity)).state,'readonly')
  await assert.rejects(action('undoFile'))
  assert.equal(await readFile(file,'utf8'),after)
  activity = await start(before,watched)
  const stopMixed = activity.review.observe()
  const manual = before.replace('offset = 7','offset = 8')
  const combined = manual.replace('gain = 2','gain = 4')
  await writeFile(file,manual)
  observe(file,'editor')
  edit(activity,'@@ -3 +3 @@\n-int gain = 2;\n+int gain = 4;\n')
  await writeFile(file,combined)
  observe(file)
  activity.codex('turn/diff/updated',{diff:'diff --git a/sensor.c b/sensor.c\n--- a/sensor.c\n+++ b/sensor.c\n' +
    '@@ -2,2 +2,2 @@\n-int offset = 7;\n-int gain = 2;\n+int offset = 8;\n+int gain = 4;\n'})
  stopMixed()
  assert.deepEqual(activity.record(0).changes,[{path,added:1,removed:1}])
  const review = await finish(activity)
  assert.equal(review.before,manual)
  assert.equal(review.after,combined)
  assert.equal(review.state,'readonly')
  await assert.rejects(action('undoFile'))
  assert.equal(await readFile(file,'utf8'),combined)
  edit(activity,'@@ -3 +3 @@\n-int gain = 4;\n+int gain = 6;\n')
  await writeFile(file,combined.replace('gain = 4','gain = 6').replace('offset = 8','offset = 9'))
  activity.flush()
  const shared = activity.record(0).changes
  assert.deepEqual(shared,[{path}])
  const [separable] = await activity.review.finish(shared)
  assert.equal(separable.state,'readonly')
  assert.equal(separable.before,before.replace('offset = 7','offset = 9'))
  assert.equal(separable.after,separable.before.replace('gain = 2','gain = 6'))
  const overlap = manual.replace('gain = 2','gain = 11')
  await writeFile(file,overlap)
  assert.deepEqual(await activity.review.finish(shared),[])
  assert.equal(await readFile(file,'utf8'),overlap)
  console.log('归属检查通过 · 无基线、空文件、重复通知、内容还原、编辑器保存、草稿、同文件共同编辑、历史记录及只读对照。')
  activity = await start()
  edit(activity,after,'add')
  await writeFile(file,after)
  assert.equal((await finish(activity)).state,'readonly')
  await assert.rejects(action('undoFile'))
  activity = await start()
  edit(activity)
  await writeFile(file,after)
  await finish(activity)
  const external = join(directory,'outside.c')
  await link(file,external)
  await assert.rejects(action('undoFile'))
  assert.equal(await readFile(external,'utf8'),after)
  book.release(1)
  await assert.rejects(action('reviewFile'),/过期/)

  const diff = await gitReference({ left:{exists:true,text:before},right:{exists:true,text:after} },path)
  assert.match(diff, /-int gain = 2;\n\+int gain = 4;/)
  assert.doesNotMatch(diff,/user calibration/)
  const eof = await gitReference({left:{exists:true,text:'a\n'},right:{exists:true,text:'a'}},path)
  assert.match(eof,/@@ -1,1 \+1,1 @@\n-a\n\+a\n\\ No newline at end of file/)
  await assert.rejects(gitReference({left:{exists:true,text:null},right:{exists:false}},path), /文本差异/)
  console.log('审阅保护通过 · 真实磁盘读写、双协议、冲突、草稿、跨窗口隔离、多处修改、BOM/CRLF、硬链接、Git 引用。')
} finally {
  await rm(directory,{recursive:true,force:true,maxRetries:4})
}
