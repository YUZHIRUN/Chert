import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { latest } from '../dist-shell/agentReleases.cjs'

const local = new AbortController().signal
const fixtures = {
  cursor: '2026.12.23-abc1234', trae:'0.226.0', codex: '1.2.3', antigravity: '1.2.3', kimi: '1.2.3', deepseek: '0.3.0-rc.4',
}
const cursorRoot = 'https://downloads.cursor.com/lab/'
const archive = cursorRoot + fixtures.cursor + '/windows/x64/agent-cli-package.zip'
const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64')
const codex = { name:'@openai/codex', version:'1.2.3-win32-x64', dist:{ integrity,
  tarball:'https://registry.npmjs.org/@openai/codex/-/codex-1.2.3-win32-x64.tgz' } }
const traeBase = 'https://lf-cdn.trae.com.cn/obj/trae-com-cn/trae-cli/v2'
const traeManifest = traeBase + '/public/stable/latest.json'
const traeFile = {platform:'windows-x86_64',filename:'traex-windows-x86_64.zip',compression:'zip',layout_version:1,
  url:traeBase + '/releases/' + fixtures.trae + '/traex-windows-x86_64.zip',sha256:'3'.repeat(64)}
const release = {
  [traeManifest]: {product:'traecli',schema_version:1,distribution:'public',channel:'public',release_channel:'stable',
    version:fixtures.trae,artifacts:[traeFile]},
  'https://cursor.com/install': 'DOWNLOAD_URL="' + cursorRoot + fixtures.cursor + '/ignored"',
  [archive+'.sha256']: '1'.repeat(64) + '  agent-cli-package.zip',
  'https://registry.npmjs.org/@openai%2fcodex/latest': { name:'@openai/codex', version:'1.2.3' },
  'https://registry.npmjs.org/@openai%2fcodex/1.2.3-win32-x64': codex,
  'https://registry.npmjs.org/@deepseek-ai%2fdsh/latest': { name:'@deepseek-ai/dsh', version:fixtures.deepseek,
    dist:{ integrity, tarball:'https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-0.3.0-rc.4.tgz' } },
  'https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt':'2'.repeat(64) + '  node-v26.1.2-win-x64.zip',
  'https://registry.npmjs.org/@moonshot-ai%2fkimi-code/latest':{name:'@moonshot-ai/kimi-code',version:'1.2.3'},
  'https://github.com/MoonshotAI/kimi-code/releases/download/%40moonshot-ai%2Fkimi-code%401.2.3/kimi-code-win32-x64.zip.sha256':
    '1'.repeat(64) + '  kimi-code-win32-x64.zip\n',
}
const google = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json'
release[google] = {version:'1.2.3',url:'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.2.3-1/windows-x64/cli_windows_x64.exe',
  sha512:'1'.repeat(128)}
const respond = body => typeof body === 'string' ? new Response(body) : Response.json(body)
for (const [id,version] of Object.entries(fixtures)) {
  const result = await latest(id,local,async url=>respond(release[url]))
  assert.equal(result.version,version)
  if (id==='deepseek') assert.equal(new URL(result.node.url).hostname,'nodejs.org')
}
await assert.rejects(latest('cursor',local,async()=>new Response('<html>install</html>')),/发布信息/)
await assert.rejects(latest('antigravity',local,async()=>respond({...release[google],url:'https://example.org/other.exe'})),/发布信息/)
await assert.rejects(latest('codex',local,async url=>respond(url.endsWith('latest') ? release[url] :
  {...codex, dist:{...codex.dist,tarball:'https://example.com/app.tgz'}})),/发布信息/)
for (const checksum of ['broken', '0'.repeat(64) + '  kimi-desktop-win32-x64.zip', '1'.repeat(64) + '  kimi-code-win32-x64.zip\nextra']) {
  await assert.rejects(latest('kimi',local,async url => respond(url.endsWith('latest') ? release[url] : checksum)),/发布信息/)
}
for (const patch of [{channel:'private'},{version:'../0.226.0'},{artifacts:[traeFile,traeFile]},
  ...[{url:'https://example.org/bad'},{sha256:''},{layout_version:2},{platform:'windows-aarch64'}]
    .map(change=>({artifacts:[{...traeFile,...change}]}))]) {
  await assert.rejects(latest('trae',local,async()=>respond({...release[traeManifest],...patch})),/发布信息/)
}
let cancelled=false
await assert.rejects(latest('cursor',local,async()=>new Response(new ReadableStream({
  start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)) },
  cancel() { cancelled=true },
}))),/大小限制/)
assert.equal(cancelled,true)
console.log('六个发布渠道的版本解析、超大响应中止、无效安装页和非官方来源拒绝通过。')

async function installation() {
  const root = await mkdtemp(join(tmpdir(),'chert-cli-check-'))
  const base = join(root,'packages')
  const project = join(root,'project')
  const bundle = join(root,'dist-package')
  const file = join(root,'cursor.zip')
  const original = childProcess.execFile
  let version = fixtures.cursor, valid = true, payload, attempts=0
  // Use the real system tar, but never execute a fixture as a program.
  childProcess.execFile = Object.assign(function () { throw Error('unexpected execution') }, {
    [promisify.custom]: async (path,args,options) => {
      if (basename(path) !== 'node.exe') return promisify(original)(path,args,options)
      assert.equal(args[1],'--version')
      assert.equal(options.windowsHide,true)
      return {stdout:valid ? version : 'other',stderr:''}
    },
  })
  try {
    const { AgentPackages } = await import('../dist-shell/agentPackages.cjs')
    await mkdir(bundle)
    await mkdir(project)
    await writeFile(join(bundle,'node.exe'),'fixture')
    await writeFile(join(bundle,'index.js'),'fixture')
    await writeFile(join(bundle,'package.json'),'{"name":"@anysphere/agent-cli-runtime"}')
    await promisify(original)(join(process.env.SystemRoot,'System32','tar.exe'),['-acf',file,'-C',root,'dist-package'],{windowsHide:true})
    const content=await readFile(file)
    const digest=createHash('sha256').update(content).digest('hex')
    const calls=[]
    payload=content
    const request=async (url,options)=>{
      assert.equal(options.redirect,'manual')
      calls.push(url)
      if (url==='https://cursor.com/install') return respond(release[url].replace(fixtures.cursor,version))
      if (url.endsWith('.sha256')) return respond(digest+'  agent-cli-package.zip')
      if (url===archive.replace(fixtures.cursor,version)) {
        attempts++
        if (payload instanceof Error) throw payload
        return new Response(payload)
      }
      throw Error('unexpected source')
    }
    const manager = new AgentPackages(base,request)
    const run=(action, confirm=async()=>true) => manager.manage('cursor',[project],1,action,confirm,()=>{})
    assert.equal(await manager.resolve('cursor',[project]),undefined)
    assert.equal(calls.length,0)
    await assert.rejects(manager.resolve('cursor',[root]),/工程目录/)
    await assert.rejects(manager.resolve('../outside',[project]),/未知助手/)
    assert.equal((await run('installCli',async()=>false)).cancelled,true)
    assert.equal(attempts,0)
    assert.equal((await run('installCli')).installed,true)
    const first=await manager.resolve('cursor',[project])
    assert.ok(first.startsWith(join(base,'cursor')))
    await assert.rejects(manager.manage('cursor',[bundle,first],1,'removeCli',async()=>true,()=>{}),/工程目录/)
    const other = join(base,'antigravity')
    const slot='build-'+randomUUID()
    const otherVersion=JSON.stringify({slot,version:'1.2.3',digest:'1'.repeat(128)})
    await mkdir(join(other,slot),{recursive:true})
    await writeFile(join(other,slot,'agy.exe'),'unchanged')
    await writeFile(join(other,'current.json'),otherVersion)
    const otherPath=await manager.resolve('antigravity',[project])
    assert.equal(otherPath,join(other,slot,'agy.exe'))
    assert.equal((await run('checkCli')).upToDate,true)
    assert.equal((await run('installCli')).upToDate,true)
    assert.equal(attempts,1)
    version='2026.12.24-1234567'
    assert.equal((await run('checkCli')).upToDate,false)
    payload=Buffer.from('broken')
    await assert.rejects(run('installCli'),/校验失败/)
    payload=Error('offline')
    await assert.rejects(run('installCli'),/网络/)
    payload=content
    valid=false
    await assert.rejects(run('installCli'),/版本验证失败/)
    valid=true
    const aborted=await run('installCli',async()=>{
      await assert.rejects(run('removeCli'),/正在进行/)
      manager.cancel(2)
      manager.cancel(1)
      return true
    })
    assert.equal(aborted.cancelled,true)
    assert.equal(await manager.resolve('cursor',[project]),first)
    assert.equal((await readdir(join(base,'cursor'))).length,2)
    assert.equal((await run('installCli')).installed,true)
    const second=await manager.resolve('cursor',[project])
    assert.notEqual(first,second)
    await assert.rejects(readFile(first),{code:'ENOENT'})
    await rm(second)
    assert.equal((await manager.installed('cursor',[project])).broken,true)
    assert.equal((await run('installCli')).installed,true)
    assert.equal((await run('removeCli',async()=>false)).cancelled,true)
    assert.ok(await manager.resolve('cursor',[project]))
    assert.equal((await run('removeCli')).removed,true)
    assert.equal(await manager.resolve('cursor',[project]),undefined)
    assert.deepEqual(await readdir(join(base,'cursor')),[])
    assert.equal(await manager.resolve('antigravity',[project]),otherPath)
    assert.equal(await readFile(otherPath,'utf8'),'unchanged')
    assert.equal(await readFile(join(other,'current.json'),'utf8'),otherVersion)
    console.log('按需、跨助手隔离、重复安装、模拟断网、损坏、版本不符、取消、更新、修复、移除通过。')
  } finally {
    childProcess.execFile = original
    await rm(root,{recursive:true,force:true,maxRetries:4})
  }
}
if (process.platform==='win32' && process.arch==='x64') await installation()
