import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { finishTasks, receiver, readyCodex,validate } from './device.mjs'
import { connectCodex, windowsCodex } from './codex-client.mjs'

const place = name => ({id:randomUUID(), projectId:randomUUID(),folder:join(process.cwd(),name)})
const a=place('a'),b=place('b')
const config={anchor:a.id,tool:'codex',places:[a,b],taskApprovals:[a.id,b.id]}
const slot = p => ({...p,folder:'remote',grant:randomUUID()})
test('updating waits for the active turn and skips new claims after the heartbeat',async ()=>{
  const enabled=[slot(a)]
  let claims=0, busy=true, ticks=0, closed=false
  const desktop={declined:()=>[],sync:()=>{},stopping:false}
  const device=receiver(config,async ()=>({
    get busy(){return busy},
    close(){closed=true}
  }),async (_,options)=>{
    if(JSON.parse(options.body).device) return Response.json({enabled})
    claims++
    return Response.json({task:null})
  },desktop)
  await device.poll('test')
  desktop.stopping=true
  await device.poll('test')
  assert.equal(claims,1)
  await finishTasks(device,async ()=>{
    assert.equal(closed,false)
    if(++ticks===2) busy=false
  })
  assert.equal(ticks,2)
  device.close()
  assert.equal(closed,true)
})
test('the heartbeat carries the hook switch and reads only after the offer of the server',async ()=>{
  const bodies=[]
  let offer=false,reads=0
  const hooks={show:false,sync:()=>{reads++}}
  const desktop={declined:()=>[],sync:()=>{},stopping:false,hooks}
  const poll=d=>receiver(config,async ()=>({}),async (_,options)=>{
    bodies.push(JSON.parse(options.body))
    return Response.json({enabled:[],...(offer ? {hooks:true} : {})})
  },d).poll('test')
  await poll(desktop)
  offer=hooks.show=true
  await poll(desktop)
  await poll({...desktop,hooks:undefined})
  assert.deepEqual(bodies.map(b=>b.hooks),[false,true,undefined])
  // Switched on while a heartbeat was under way: that one still said no
  const before=reads
  hooks.show=false
  const late={...desktop,hooks:{get show(){const now=hooks.show;hooks.show=true;return now},sync:hooks.sync}}
  await poll(late)
  assert.equal(reads,before)
  assert.equal(reads,1)
})
test('the heartbeat says whether this computer takes hook orders and never waits for them',async ()=>{
  const bodies=[],offers=[]
  let reply={}
  const hooks={show:true,accept:false,sync:()=>{},offer:(...a)=>{offers.push(a)},get busy(){return this.writing===true}}
  const desktop={declined:()=>[],sync:()=>{},stopping:false,hooks}
  const device=receiver(config,async ()=>({}),async (_,options)=>{
    bodies.push(JSON.parse(options.body))
    return Response.json({enabled:[],hooks:true,...reply})
  },desktop)
  await device.poll('test')
  reply={hookOrders:[{id:'x'}]}
  hooks.accept=true
  await device.poll('test')
  // Only a server that knows protection hooks says so.
  reply={hookOrders:[],hookGuards:true}
  await device.poll('test')
  // And only one that knows adopted and kept hooks says that.
  reply={hookOrders:[],hookGuards:true,hookForeign:true}
  await device.poll('test')
  assert.deepEqual(bodies.map(b=>[b.hookOrders,b.hookGuards,b.hookForeign]),[[false,true,true],[true,true,true],[true,true,true],[true,true,true]])
  assert.deepEqual(offers,[[undefined,false,false,false],[[{id:'x'}],true,false,false],[[],true,true,false],[[],true,true,true]])
  assert.equal(device.busy,false)
  hooks.writing=true
  assert.equal(device.busy,true)
  await receiver(config,async ()=>({}),async (_,options)=>{
    bodies.push(JSON.parse(options.body))
    return Response.json({enabled:[]})
  },{...desktop,hooks:undefined}).poll('test')
  assert.equal(['hookOrders','hookGuards','hookForeign'].some(k=>k in bodies.at(-1)),false)
})
test('switches that cannot be read yet are not reported as off',async ()=>{
  const bodies=[],offers=[]
  let reads=0
  const hooks={show:undefined,accept:undefined,sync:()=>{reads++},offer:(...a)=>offers.push(a),
    async ready(){if(bodies.length===1)hooks.show=hooks.accept=true}}
  const device=receiver(config,async ()=>({}),async (_,options)=>{
    bodies.push(JSON.parse(options.body))
    return Response.json({enabled:[],hooks:true,...(bodies.at(-1).hookOrders===undefined ? {} : {hookOrders:[]})})
  },{declined:()=>[],sync:()=>{},stopping:false,hooks})
  await device.poll('test')
  assert.deepEqual([bodies[0].hooks,'hookOrders' in bodies[0],'hookGuards' in bodies[0],'hookForeign' in bodies[0],reads],[true,false,false,false,0])
  await device.poll('test')
  assert.deepEqual([bodies[1].hooks,bodies[1].hookOrders,reads],[true,true,1])
  assert.deepEqual(offers,[[undefined,false,false,false],[[],true,false,false]])
})
test('Windows uses an explicit CLI first and falls back to the registered app only', async () => {
  const cli = 'D:\\Program Files\\CLI\\codex.exe'
  const root = 'C:\\Apps\\OpenAI.Codex_1'
  const app = root + '\\app\\resources\\codex.exe'
  let queries = 0
  const lookup = async () => { queries++; return root }
  const checked = []
  const exists = async path => { checked.push(path); return [cli, app].includes(path) }
  assert.equal(await windowsCodex(';.;relative;"D:\\Program Files\\CLI"',lookup,exists),cli)
  assert.equal(queries,0)
  assert.equal(await windowsCodex(';;.\\bin;\\\\server\\share',lookup,exists),app)
  assert.deepEqual(checked,[cli,app])
  await assert.rejects(windowsCodex('',async () => '',exists),/codex_missing/)
  await assert.rejects(windowsCodex('',lookup,async () => false),/codex_missing/)
  await assert.rejects(windowsCodex('',async () => {throw Error('private')},exists),/codex_start/)
})

test('missing executable and early exit preserve a safe startup diagnostic', async () => {
  await assert.rejects(connectCodex(process.cwd(), join(process.cwd(),randomUUID())),/codex_missing/)
  await assert.rejects(connectCodex(process.cwd(), process.execPath,['-e','process.exit(1)']),/codex_start/)
})

test('Codex and its hooks can tell that Pinbase Remote started them', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-remote-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'env.txt')
  const before = process.env.PINBASE_REMOTE
  const code = "require('fs').writeFileSync(process.argv[1],String(process.env.PINBASE_REMOTE)+!!process.env.PATH)"
  await assert.rejects(connectCodex(dir, process.execPath, ['-e', code, out]), /codex_start/)
  assert.equal(readFileSync(out, 'utf8'), '1true')
  assert.equal(process.env.PINBASE_REMOTE, before)
})

test('two failed launches report only the expected codes and keep folder errors distinct', async () => {
  const reports = []
  const failures = [Error('codex_missing'), Error('codex'), Error('timeout'), Object.assign(Error('private'),{code:'ENOENT'})]
  let failure
  const device = receiver(config,async()=>{throw failure},async (_,options)=>{
    const data = JSON.parse(options.body)
    assert.ok(data.device)
    reports.push(data.diagnostics)
    return Response.json({enabled:[slot(a),slot(b)]})
  })
  for (failure of failures) await device.poll('test')
  await device.poll('test')
  assert.deepEqual(reports.slice(1),['codex_missing','codex_start','codex_timeout','folder']
    .map(code=>({[a.id]:code,[b.id]:code})))
})
test('granted workspaces only, no remote paths, no duplicated clients, revocation and individual close',async ()=>{
  const started=[], polled=[],closed=[]
  const one=slot(a),two=slot(b)
  let enabled=[one]
  const device=receiver(config,async p=>{
    started.push(p.folder)
    return {busy:false,close:()=>closed.push(p.id)}
  },async (_,opts)=>{
    const data=JSON.parse(opts.body)
    if(data.device) return Response.json({enabled})
    polled.push(data)
    return Response.json({task:null})
  })
  await device.poll('test')
  assert.deepEqual(started,[a.folder])
  assert.equal(polled[0].grant,one.grant)
  assert.equal(polled[0].anchor,a.id)
  enabled=[one,two,slot(place('unknown'))]
  await device.poll('test')
  assert.deepEqual(started,[a.folder,b.folder])
  enabled=[two]
  await device.poll('test')
  assert.deepEqual(closed,[a.id])
  assert.equal(polled.at(-1).folder,b.folder)
  enabled=[]
  await device.poll('test')
  assert.deepEqual(closed,[a.id,b.id])
  device.close()
})
test('missing agent never dequeues a task',async()=>{
  const reports=[]
  const device=receiver(config,async()=>{throw Error('offline')},async (_,opts)=>{
    const data=JSON.parse(opts.body)
    reports.push(data)
    return Response.json({enabled:[slot(a)]})
  })
  await device.poll('test')
  await device.poll('test')
  assert.equal(reports.length,2)
  assert.deepEqual(reports[1].problems,[a.id])
  assert.throws(()=>validate({...config,places:[{...a,folder:'relative'}]}))
  assert.throws(()=>validate({...config,places:[a,a]}))
})
test('Codex readiness requires both Memory tools and never embeds a credential in arguments',async()=>{
  let closed=false
  const mock=async(folder,cmd,args)=>{
    assert.equal(cmd,'codex')
    assert.equal(folder,a.folder)
    assert.ok(args.every(arg=>['-c','app-server','--listen','stdio://','mcp_servers.pinbase-memory.url="https://api.pinbase.app/mcp"'].includes(arg) ||
      /^mcp_servers\.pinbase-memory\.bearer_token_env_var="PINBASE_MEMORY_KEY(_CODEX)?"$/.test(arg)))
    return {checkWorkspace:async()=>{},memoryReady:async()=>{throw Error('missing')},close:()=>{closed=true}}
  }
  await assert.rejects(readyCodex(a.folder,mock),/missing/)
  assert.equal(closed,true)
})

test('missing MCP tools close the client after one probe instead of starting parallel discovery loops', async () => {
  let checks=0, closed=0
  await assert.rejects(readyCodex(a.folder,async()=>({
    async memoryReady(){checks++;return false},
    close(){closed++}
  }),'linux'),/memory/)
  assert.equal(checks,1)
  assert.equal(closed,1)
})

test('Windows checks the requested folder and retries only a missing package identity with native isolation', async () => {
  const calls = []
  let closed = 0
  const mock = async (folder, cmd, args) => {
    assert.equal(folder, a.folder)
    calls.push(args)
    return {
      async checkWorkspace() {
        if (!args.includes('windows.sandbox=mxc')) throw Error('windows-identity')
      },
      memoryReady: async () => true,
      close() { closed++ }
    }
  }
  const client = await readyCodex(a.folder, mock, 'win32')
  assert.equal(closed, 1)
  assert.deepEqual(calls[1], ['-c', 'windows.sandbox=mxc', ...calls[0]])
  client.close()
  assert.equal(closed, 2)
  const blocked = async () => ({
    checkWorkspace: async () => { throw Error('workspace') },
    close() { closed++ }
  })
  await assert.rejects(readyCodex(a.folder, blocked, 'win32'), /workspace/)
  assert.equal(closed, 3)
})

test('interrupted version stays with its original grant until the next successful poll',async()=>{
  const grant = slot(a), version = randomUUID()
  const requests = []
  const dead = { close() {}, offline:false, busy:false }
  let first = true
  const device = receiver(config,async()=>first ? dead : {close() {},busy:false},async (_,opts)=>{
    const data = JSON.parse(opts.body)
    if(data.device) return Response.json({enabled:[grant]})
    requests.push(data.failed)
    if(requests.length === 2) throw Error('offline')
    return Response.json({task:null})
  })
  await device.poll('test')
  first = false
  Object.assign(dead,{offline:true,endedVersion:version})
  await device.poll('test')
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual(requests,[undefined,version,version,undefined])
  device.close()
})

test('nur lokal aufgeführte Codex-Arbeitsorte können freigegeben werden',()=>{
  assert.equal(validate({...config,taskApprovals:undefined}).taskApprovals,undefined)
  assert.deepEqual(validate({...config,taskApprovals:[a.id]}).taskApprovals,[a.id])
  for(const taskApprovals of [true,'all',[randomUUID()],[a.projectId]]) {
    assert.throws(()=>validate({...config,taskApprovals}),/taskApprovals/)
  }
  assert.throws(()=>validate({...config,tool:'claude',taskApprovals:[a.id]}),/taskApprovals/)
})

test('version matches package and offline check never starts pairing',async t=>{
  const {spawnSync}=await import('node:child_process')
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const folder=await mkdtemp(join(tmpdir(),'pinbase-connect-desktop-test-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const run=(...args)=>spawnSync(process.execPath,['device.mjs',...args],{encoding:'utf8',timeout:4500,windowsHide:true})
  const {version}=JSON.parse(await readFile('package.json','utf8'))
  assert.equal(run('--version').stdout.trim(),'Pinbase Desktop '+version)
  const file=join(folder,'machine.json')
  await writeFile(file,JSON.stringify({...config,taskApprovals:[]}))
  const check=run(file,'--check')
  assert.equal(check.status,0)
  assert.ok(check.stdout.includes(JSON.stringify(a.folder)))
  assert.doesNotMatch(check.stdout,/Confirm only|Connected/)
  assert.equal(run(file,'--unknown').status,1)
  await writeFile(file,JSON.stringify({...config,taskApprovals:[randomUUID()]}))
  assert.equal(run(file,'--check').status,1)
})

test('Codex login is checked before work and a signed-out client closes', async () => {
  let closed = false
  await assert.rejects(readyCodex(a.folder, async () => ({
    signedIn: async () => false,
    close() { closed = true }
  })), /login/)
  assert.equal(closed,true)
})

test('only diagnostic codes travel, and recovery clears the previous problem', async () => {
  const reports = []
  const grant = slot(a)
  let error = 'workspace'
  const device = receiver(config, async () => {
    if (error) throw Error(error)
    return { close() {}, busy:false }
  }, async (_,options) => {
    const data = JSON.parse(options.body)
    if (!data.device) return Response.json({task:null})
    reports.push(data)
    return Response.json({enabled:[grant]})
  })
  await device.poll('test')
  error = 'sensitive text'
  await device.poll('test')
  error = null
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual(reports.map(r=>r.diagnostics),[{}, {[a.id]:'workspace'}, {[a.id]:'unknown'}, {}])
  const {version} = JSON.parse(await readFile('package.json','utf8'))
  assert.ok(reports.every(r => r.desktopVersion === version))
  assert.ok(!JSON.stringify(reports).includes('sensitive text'))
  device.close()
})
