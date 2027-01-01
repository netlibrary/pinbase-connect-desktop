import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { finishTasks, receiver, readyCodex,validate } from './device.mjs'
import { connectCodex, windowsCodex } from './codex-client.mjs'
import { claudeClient } from './connect.mjs'

// Die Variable des Rechners, auf dem die Tests laufen, spielt keine Rolle.
for (const name of ['PINBASE_AGENTS_KEY_CODEX', 'PINBASE_MEMORY_KEY_CODEX']) delete process.env[name]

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

test('Codex and its hooks can tell that Pinbase started them', async t => {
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
    assert.ok(args.every(arg=>['-c','app-server','--listen','stdio://','mcp_servers.pinbase-agents.url="https://api.pinbase.app/mcp"'].includes(arg) ||
      /^mcp_servers\.pinbase-agents\.bearer_token_env_var="PINBASE_MEMORY_KEY(_CODEX)?"$/.test(arg)))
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

test('Rechte für Claude Code gelten nur für eigene Ordner und nur in der Windows-App',()=>{
  assert.equal(validate(config).claude,undefined)
  assert.deepEqual(validate({...config,claude:{[a.id]:'read',[b.id]:'edit'}}).claude,{[a.id]:'read',[b.id]:'edit'})
  for(const claude of [null,true,'edit',['edit'],{[a.id]:'all'},{[a.id]:true},{[randomUUID()]:'read'}]) {
    assert.throws(()=>validate({...config,claude}),/claude/)
  }
  assert.throws(()=>validate({...config,tool:'claude',taskApprovals:undefined,claude:{}}),/claude/)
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

const key = 'pbd_' + 'x'.repeat(43)
const variable = (t, value = 'pbm_' + 'v'.repeat(43)) => {
  process.env.PINBASE_MEMORY_KEY_CODEX = value
  t.after(() => { delete process.env.PINBASE_MEMORY_KEY_CODEX })
  return value
}
const windowsApp = extra => ({declined:()=>[],sync:()=>{},stopping:false,...extra})
/** Codex, das alles kann. change ändert einzelne Aufrufe je Start. */
const codex = change => {
  const starts = []
  const connect = async (folder, _cmd, args, project, signal, env) => {
    const n = starts.push({args, env, project}) - 1
    const client = {signedIn:async()=>true,checkWorkspace:async()=>{},memoryReady:async()=>true,otherMemory:async()=>[],
      close(){ starts[n].closed = true }}
    return Object.assign(client, change?.(n, args) ?? {})
  }
  return {starts, connect}
}

test('mit Variable bleiben die Argumente gleich und der eigene Zugang ungenutzt', async t => {
  variable(t)
  const {starts, connect} = codex(() => ({otherMemory:() => assert.fail('nicht gefragt')}))
  await readyCodex(a.folder, connect, 'win32', a.projectId, key)
  assert.deepEqual(starts.map(s => [s.args, s.env]), [[['-c','mcp_servers.pinbase-agents.url="https://api.pinbase.app/mcp"',
    '-c','mcp_servers.pinbase-agents.bearer_token_env_var="PINBASE_MEMORY_KEY_CODEX"','app-server','--listen','stdio://'], undefined]])
  // Die neue Anleitung nennt einen anderen Namen. Stehen beide da, gilt er.
  process.env.PINBASE_AGENTS_KEY_CODEX = 'pbm_' + 'n'.repeat(43)
  t.after(() => { delete process.env.PINBASE_AGENTS_KEY_CODEX })
  await readyCodex(a.folder, connect, 'win32', a.projectId, key)
  assert.ok(starts[1].args.includes('mcp_servers.pinbase-agents.bearer_token_env_var="PINBASE_AGENTS_KEY_CODEX"'))
  const bodies = []
  const desktop = windowsApp({access:{read:() => assert.fail('nicht gelesen')}})
  await receiver(config, async()=>({busy:false,close(){}}), async (url,options) => {
    if (url.endsWith('/mcp')) return new Response('{}')
    bodies.push(JSON.parse(options.body))
    return Response.json({enabled:[]})
  }, desktop).poll('test')
  assert.equal('agentAccess' in bodies[0], false)
})

test('der eigene Zugang geht nur an den Prozess, unter immer neuem Namen und in Befehlen leer', async t => {
  variable(t, ' ')
  const {starts, connect} = codex()
  await readyCodex(a.folder, connect, 'win32', a.projectId, key)
  await readyCodex(a.folder, connect, 'win32', a.projectId, key)
  const names = starts.map(({args, env}) => {
    const [[name, value], ...more] = Object.entries(env)
    assert.equal(more.length, 0)
    assert.equal(value, key)
    assert.match(name, /^PINBASE_ACCESS_[a-f0-9]{16}$/)
    assert.deepEqual(args, ['-c','mcp_servers.pinbase-agents.url="https://api.pinbase.app/mcp"',
      '-c','mcp_servers.pinbase-agents.bearer_token_env_var="'+name+'"','-c','mcp_servers.pinbase-agents.enabled=true',
      '-c','shell_environment_policy.set.'+name+'=""','app-server','--listen','stdio://'])
    assert.equal(process.env[name], undefined)
    return name
  })
  assert.notEqual(names[0], names[1])
  await assert.rejects(readyCodex(a.folder, connect, 'win32', a.projectId), /approval/)
  assert.equal(starts.length, 2)
})

const off = ['-c','mcp_servers.Pinbase.enabled=false','-c','mcp_servers.zwei_2.enabled=false']
const mxc = ['-c','windows.sandbox=mxc']
const flags = ({args}) => args.slice(0, args.indexOf('mcp_servers.pinbase-agents.url="https://api.pinbase.app/mcp"') - 1)
const noIdentity = args => ({checkWorkspace:async()=>{ if (!args.includes('windows.sandbox=mxc')) throw Error('windows-identity') }})

test('ein zweiter Pinbase-Server ist für diesen Prozess aus, zusammen mit der Windows-Isolation', async () => {
  const {starts, connect} = codex((n, args) => ({otherMemory:async()=>['Pinbase','zwei_2'], ...noIdentity(args)}))
  await readyCodex(a.folder, connect, 'win32', a.projectId, key)
  assert.deepEqual(starts.map(flags), [[], off, [...mxc, ...off]])
  assert.deepEqual(starts.map(s => !!s.closed), [true, true, false])
  assert.equal(new Set(starts.map(s => JSON.stringify(s.env))).size, 1)
})

test('startet Codex ohne den zweiten Server nicht, bleiben Zugang und Isolation erhalten', async () => {
  const setup = failing => codex((n, args) => {
    if (failing(args)) throw Error('codex_start')
    return {otherMemory:async()=>['Pinbase','zwei_2'], ...noIdentity(args)}
  })
  const early = setup(args => args.includes(off[1]))
  await readyCodex(a.folder, early.connect, 'win32', a.projectId, key)
  assert.deepEqual(early.starts.map(flags), [[], off, [], mxc])
  const late = setup(args => args.includes(off[1]) && args.includes(mxc[1]))
  await readyCodex(a.folder, late.connect, 'win32', a.projectId, key)
  assert.deepEqual(late.starts.map(flags), [[], off, [...mxc, ...off], mxc])
  for (const {starts} of [early, late]) assert.equal(new Set(starts.map(s => JSON.stringify(s.env))).size, 1)
  const never = codex(n => { if (n) throw Error('codex_start'); return {otherMemory:async()=>['Pinbase','zwei_2']} })
  await assert.rejects(readyCodex(a.folder, never.connect, 'win32', a.projectId, key), /codex_start/)
  assert.equal(never.starts.length, 3)
})

test('ein fremder Server mit demselben Namen ergibt eine eigene Meldung ohne zweiten Versuch', async t => {
  const conflict = {conflict:true, otherMemory:async()=>{ throw Error('codex') }, checkWorkspace:async()=>{ throw Error('codex') }}
  const own = codex(() => conflict)
  await assert.rejects(readyCodex(a.folder, own.connect, 'win32', a.projectId, key), /^Error: memory_conflict$/)
  assert.deepEqual(own.starts.map(s => s.closed), [true])
  const failed = codex(n => { if (n) throw Error('memory_conflict'); return {otherMemory:async()=>['Pinbase']} })
  await assert.rejects(readyCodex(a.folder, failed.connect, 'win32', a.projectId, key), /memory_conflict/)
  assert.equal(failed.starts.length, 2)
  // Eine Codex-Fassung ohne diese Abfrage startet wie sonst.
  const plain = codex(() => ({otherMemory:async()=>{ throw Error('codex') }}))
  await readyCodex(a.folder, plain.connect, 'win32', a.projectId, key)
  assert.equal(plain.starts.length, 1)
  variable(t)
  await assert.rejects(readyCodex(a.folder, codex(() => conflict).connect, 'win32', a.projectId), /memory_conflict/)
})

/** Pinbase Desktop mit eigenem Zugang. state ist die Antwort des Servers zum Zugang. */
function withAccess({state = 'active', read = async () => ({key, hash:'f'.repeat(64)}), client, enabled = [slot(a)]} = {}) {
  const io = {state, task:null, heartbeats:[], reports:[], started:0, closed:0, enabled}
  const device = receiver(config, async () => {
    io.started++
    return Object.assign(client ?? {busy:false}, {close(){ io.closed++ }})
  }, async (_,options) => {
    const data = JSON.parse(options.body)
    if (data.device) {
      io.heartbeats.push(data)
      return Response.json({enabled:io.enabled, ...(io.state ? {agentAccess:io.state} : {})})
    }
    io.reports.push(data)
    return Response.json({task:data.busy ? null : io.task})
  }, windowsApp({access:{read}}), io.live = {})
  return Object.assign(io, {device})
}

test('mit Variable gehört der eigene Zugang nur Claude Code, sobald Pinbase beide kennt', async t => {
  variable(t)
  const both = {...slot(a), claude:randomUUID()}, beats = [], starts = []
  let state = 'expired', knows = false
  const asked = [], expired = []
  // Das Fenster erfährt, wer noch einen Klick in Pinbase braucht, sobald Pinbase jede Änderung kennt.
  const desktop = windowsApp({access:{read:async () => ({key, hash:'f'.repeat(64)})}, decisionVersion:0,
    reported:needs => expired.push(['codex', 'claude'].filter(needs))})
  const device = receiver({...config, claude:{[a.id]:'read'}}, async p => { starts.push(p.agent); return {busy:false, close(){}} }, async (url, options) => {
    if (url.endsWith('/mcp')) return new Response('{}')
    const data = JSON.parse(options.body)
    if (!data.device) { asked.push(data.tool); return Response.json({task:null}) }
    beats.push(data)
    return Response.json({enabled:[knows ? both : {...both, claude:undefined}], ...(data.agentAccess ? {agentAccess:state} : {})})
  }, desktop)
  await device.poll('test')
  knows = true
  await device.poll('test')
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual(beats.map(b => b.agentAccess), [undefined, undefined, ...Array(2).fill({hash:'f'.repeat(64), tools:['claude']})])
  // Codex arbeitet weiter mit der Variable, nur Claude Code wartet auf „Aktivieren“.
  assert.deepEqual([starts, beats[3].diagnostics], [['codex'], {[both.claude]:'approval'}])
  assert.deepEqual(expired, [[], [], ['claude'], ['claude']])
  desktop.sync = () => { desktop.decisionVersion++ }
  await device.poll('test')
  assert.equal(expired.length, 4)
  desktop.sync = () => {}
  state = 'active'
  await device.poll('test')
  assert.deepEqual([starts, asked.at(-1), expired.at(-1)], [['codex', 'claude'], 'claude', []])
})

test('jeder Zustand des Zugangs startet Codex oder nennt den passenden Grund', async () => {
  for (const [state, code] of [['active'], ['waiting'], ['expired','approval'], ['locked','access_locked'],
    ['mismatch','access_changed'], [undefined,'approval'], ['neu','approval']]) {
    const io = withAccess()
    io.state = state
    await io.device.poll('test')
    await io.device.poll('test')
    await io.device.poll('test')
    assert.equal(io.started, state === 'active' ? 1 : 0, state)
    // Der Grund steht in jedem Lebenszeichen, nicht nur im ersten.
    assert.deepEqual(io.heartbeats.map(h => h.diagnostics), [{}, ...Array(2).fill(code ? {[a.id]:code} : {})], state)
    assert.deepEqual(io.heartbeats[0].agentAccess, {hash:'f'.repeat(64), tools:['codex','claude']})
    assert.ok(!JSON.stringify([io.heartbeats, io.reports]).includes(key))
  }
})

test('ohne lesbaren Zugang startet nichts, und der Grund bleibt der Speicher', async () => {
  let broken = true
  const io = withAccess({read:async () => { if (broken) throw Error('access_store'); return {key, hash:'e'.repeat(64)} }})
  await io.device.poll('test')
  io.state = undefined
  await io.device.poll('test')
  assert.equal(io.started, 0)
  assert.ok(io.heartbeats.every(h => !('agentAccess' in h)))
  assert.deepEqual(io.heartbeats[1].diagnostics, {[a.id]:'access_store'})
  broken = false
  io.state = 'active'
  await io.device.poll('test')
  assert.equal(io.started, 1)
})

test('fehlt der Zugang in der Antwort, schließt der ruhende Prozess und der arbeitende läuft zu Ende', async () => {
  const idle = withAccess()
  await idle.device.poll('test')
  idle.state = undefined
  await idle.device.poll('test')
  assert.deepEqual([idle.started, idle.closed, idle.reports.length], [1, 1, 1])
  idle.state = 'active'
  await idle.device.poll('test')
  assert.deepEqual([idle.started, idle.closed], [2, 1])

  const client = {busy:true, dispatch:() => assert.fail('kein neuer Auftrag')}
  const io = withAccess({client})
  await io.device.poll('test')
  io.state = 'expired'
  await io.device.poll('test')
  assert.deepEqual([io.closed, io.reports.length, io.reports[1].busy], [0, 2, true])
  // Der Lauf endet, und schon wartet der nächste Auftrag.
  const version = randomUUID()
  Object.assign(client, {busy:false, endedVersion:version, endedFailure:'UNCONFIRMED'})
  io.task = {id:randomUUID(), version:randomUUID(), projectId:a.projectId, roleId:null, free:true, reply:false}
  await io.device.pull('test', new Set([io.enabled[0].grant]))
  // Pinbase erfährt sofort vom Ende und seinem Grund. Der nächste Auftrag bleibt liegen, bis der Zugang wieder gilt.
  const told = () => io.reports.map(r => [r.busy, r.failed, r.failure]).slice(2)
  assert.deepEqual([io.closed, told()], [1, [[true, version, 'UNCONFIRMED']]])
  await io.device.poll('test')
  assert.deepEqual(io.heartbeats.at(-1).diagnostics, {[a.id]:'approval'})
  assert.equal(told().length, 1)
})

test('stürzt Codex ab, bleibt der Grund bis zur nächsten Meldung erhalten', async () => {
  for (const pulled of [false, true]) {
    const client = {busy:true}
    const io = withAccess({client})
    await io.device.poll('test')
    const version = randomUUID()
    let acknowledged = 0
    Object.assign(client, {busy:false, offline:true, endedVersion:version, endedFailure:'APPROVAL',
      acknowledgeEnd(){ acknowledged++; client.endedVersion = undefined }})
    if (pulled) {
      // Das Ergebnis geht sofort hinaus. Ein beendeter Prozess bekommt keinen Auftrag mehr.
      await io.device.pull('test', new Set([io.enabled[0].grant]))
      assert.equal(io.reports.at(-1).busy, true)
      assert.equal(acknowledged, 1)
    } else await io.device.poll('test')
    const last = io.reports.at(-1)
    assert.deepEqual([last.failed, last.failure], [version, 'APPROVAL'])
    const count = io.reports.length
    await io.device.pull('test', new Set([io.enabled[0].grant]))
    if (pulled) assert.equal(io.reports.length, count)
  }
})

test('eine Abfrage prüft die Variable für alle Ordner, und nur 401 heißt ungültig', async t => {
  const value = variable(t)
  for (const [answer, code] of [[401,'access_env'], [429], [500], [503], ['offline'], [200]]) {
    let time = 1_000_000, probes = 0, starts = 0
    const heartbeats = []
    const device = receiver(config, async () => { starts++; return {busy:false, close(){}} }, async (url, options) => {
      const data = JSON.parse(options.body)
      if (url === 'https://api.pinbase.app/mcp') {
        probes++
        assert.deepEqual([options.headers.authorization, options.redirect, data.method], ['Bearer '+value, 'error', 'tools/list'])
        if (answer === 'offline') throw Error('timeout')
        return new Response('{}', {status:answer})
      }
      if (!data.device) return Response.json({task:null})
      heartbeats.push(data)
      return Response.json({enabled:[slot(a), slot(b)]})
    }, undefined, {now:() => time})
    await device.poll('test')
    await device.poll('test')
    await device.poll('test')
    assert.equal(probes, 1, String(answer))
    assert.equal(starts > 0, !code, String(answer))
    const problems = code ? {[a.id]:code,[b.id]:code} : {}
    assert.deepEqual(heartbeats.slice(1).map(h => h.diagnostics), [problems, problems], String(answer))
    assert.ok(!JSON.stringify(heartbeats).includes(value))
    if (!code) continue
    time += 30 * 60_000 - 1
    await device.poll('test')
    assert.equal(probes, 1)
    time++
    await device.poll('test')
    assert.equal(probes, 2)
  }
})

test('erreicht Codex Pinbase mit der Variable nicht, fragt Pinbase Desktop vor dem nächsten Start selbst nach', async t => {
  variable(t)
  let status = 500, probes = 0, starts = 0
  const heartbeats = []
  const device = receiver(config, async () => { starts++; throw Error('memory') }, async (url, options) => {
    if (url.endsWith('/mcp')) { probes++; return new Response('{}', {status}) }
    heartbeats.push(JSON.parse(options.body))
    return Response.json({enabled:[slot(a)]})
  })
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual([probes, starts, heartbeats[1].diagnostics], [2, 2, {[a.id]:'memory'}])
  status = 401
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual([probes, starts, heartbeats[3].diagnostics], [3, 2, {[a.id]:'access_env'}])
})

test('Claude Code wird im Ruhezustand jedes Mal gesucht und darf später dazukommen', async () => {
  let installed = false
  const reports = [], heartbeats = []
  const own = {...config, tool:'claude', taskApprovals:undefined}
  const device = receiver(own, async () => claudeClient(a.folder, () => assert.fail('kein Start'),
    {find(){ if (!installed) throw Error('claude'); return 'claude' }}), async (_,options) => {
    const data = JSON.parse(options.body)
    if (data.device) { heartbeats.push(data); return Response.json({enabled:[slot(a)]}) }
    reports.push(data)
    return Response.json({task:null})
  })
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual([reports.length, heartbeats[1].diagnostics], [0, {[a.id]:'claude'}])
  installed = true
  await device.poll('test')
  assert.equal(reports.length, 1)
  installed = false
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual([reports.length, heartbeats[4].diagnostics], [1, {[a.id]:'claude'}])
})
