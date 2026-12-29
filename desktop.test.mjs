import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { browserRequest, restorePairing, rememberPairing } from './pairing.mjs'
import { connectionEvents, syncedSetup, importSetup, localDecisions, saveSetup } from './desktop.mjs'
import { receiver } from './device.mjs'
import { entriesOf, proofOf, take } from './hook-foreign.mjs'
import { keptHooks } from './hook-kept.mjs'

// Die Variable des Rechners, auf dem die Tests laufen, spielt keine Rolle.
delete process.env.PINBASE_MEMORY_KEY_CODEX

const place = name => ({id:randomUUID(),projectId:randomUUID(), folder:join(process.cwd(),name)})
test('Only a fresh pairing announces the first successful check, even after an initial retry',()=>{
  const events=[]
  const notify=connectionEvents({taskApprovals:[]},true,e=>events.push(e))
  for(const type of ['folders','offline','online','online','offline','online']) notify({type})
  assert.deepEqual(events,[
    {type:'folders'}, {type:'offline'}, {type:'online',notice:'paired'},
    {type:'online'}, {type:'offline'}, {type:'online'}
  ])
})

test('A restored connection stays quiet and each sustained outage warns once with approved folders',()=>{
  let time=0
  const events=[]
  const config={taskApprovals:['folder']}
  const notify=connectionEvents(config,false,e=>events.push(e),()=>time)
  const report=(type,after=0)=>{
    time+=after
    notify({type})
    assert.equal(events.at(-1).type,type)
    return events.at(-1).notice
  }
  assert.equal(report('online'),undefined)
  assert.equal(report('offline'),undefined)
  assert.equal(report('offline',299_999),undefined)
  assert.equal(report('online'),undefined)
  assert.equal(report('offline',1000),undefined)
  assert.equal(report('offline',299_999),undefined)
  assert.equal(report('offline',1),'unavailable')
  assert.equal(report('offline',600_000),undefined)
  assert.equal(report('online'),undefined)
  assert.equal(report('offline'),undefined)
  assert.equal(report('offline',300_000),'unavailable')
  assert.equal(report('online'),undefined)
  assert.equal(report('offline'),undefined)
  config.taskApprovals=[]
  assert.equal(report('offline',600_000),undefined)
  assert.equal(report('online'),undefined)
})

function fixture() {
  const local = place('local')
  const other = place('other')
  const config = importSetup({anchor:local.id,tool:'codex',places:[local,other],taskApprovals:[other.id]})
  let time=Date.now()
  const request = p=>({...p,request:randomUUID(),grant:randomUUID(),expires:new Date(time+120000).toISOString(),title:'Project'})
  const slot = request(local)
  const events=[], writes=[]
  const desktop=localDecisions(config,next=>writes.push(structuredClone(next)),event=>events.push(event),()=>time,()=>{})
  const decision = (s,action='allow',rights={codex:true,claude:null})=>({action,request:s.request,id:s.id,...rights})
  return {local,other,config,desktop,slot,request,events,writes,decision,expire:()=>{time+=120001}}
}

test('Import grants nothing and each explicit decision needs the same live request and grant',()=>{
  const {config,desktop,slot,decision,writes,other}=fixture()
  assert.deepEqual(config.taskApprovals,[])
  desktop.sync([slot],[])
  desktop.handle({...decision(slot),id:other.id})
  desktop.sync([slot],[])
  assert.equal(writes.length,0)
  desktop.handle(decision(slot))
  assert.equal(writes.length,0)
  desktop.sync([slot],[])
  assert.deepEqual(config.taskApprovals,[slot.id])
  desktop.handle(decision(slot,'folderSave',{codex:false,claude:null}))
  assert.deepEqual(config.taskApprovals,[])
  assert.equal(writes.length,2)
})

test('The desktop opens the default browser and saves the pairing only after account confirmation', {timeout:14000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-first-'))
  const stub=join(dir,'stub.mjs')
  const slot={...place('ipc'),folder:dir}
  writeFileSync(stub,[
    "import { homedir } from 'node:os'",
    "if(homedir() !== process.env.LOCALAPPDATA) process.exit(5)",
    "let count=0",
    "globalThis.fetch=async(_,options)=>{",
    "  const report=JSON.parse(options.body)",
    "  if(report.device!=="+JSON.stringify(slot.id)+" || report.desktop!=='windows') process.exit(6)",
    "  if(report.discover) return ++count===1 ? new Response(null,{status:401}) : Response.json({places:["+JSON.stringify(slot)+"]})",
    "  if(report.approved.length!==0) process.exit(7)",
    "  return Response.json({desktop:'windows',enabled:[]})",
    "}"
  ].join('\n'))
  // Without a pairing nobody sees what the hooks noted.
  const runs=join(dir,'.pinbase','hook-runs')
  mkdirSync(runs,{recursive:true})
  const child=spawn(process.execPath,['--import',pathToFileURL(stub).href,'desktop.mjs'],{
    env:{HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SystemRoot:process.env.SystemRoot??''},
    stdio:['pipe','pipe','ignore'],windowsHide:true
  })
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})})
  const done=once(child,'exit')
  const send=action=>child.stdin.write(JSON.stringify({action})+'\n')
  const events=[]
  for await(const line of createInterface({input:child.stdout})){
    if(!line.startsWith('PBC '))continue
    const event=JSON.parse(line.slice(4))
    events.push(event.type)
    if(event.type==='welcome'){
      assert.ok(!existsSync(runs))
      send('connect')
    }
    if(event.type==='browser'){
      const [,port,challenge]=new URL(event.url).hash.split('/')
      const r=await visit('http://127.0.0.1:'+port+'/pinbase/'+challenge+'/'+slot.id+'/'+'f'.repeat(64))
      assert.equal(r.status,303)
      assert.throws(()=>readFileSync(join(dir,'Pinbase','Connect Desktop','machine.json')))
    }
    if(event.type==='online'){
      assert.equal(event.notice,'paired')
      send('stop')
    }
  }
  assert.equal((await done)[0],0)
  assert.deepEqual(events,['welcome','browser','hooks','folders','online'])
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'Pinbase','Connect Desktop','machine.json'),'utf8')).taskApprovals,[])
})

test('A saved connection comes back by itself once the network is there', {timeout:14000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-late-'))
  const stub=join(dir,'stub.mjs')
  const slot={...place('ipc'),folder:dir}
  await rememberPairing({anchor:slot.id,token:'a'.repeat(64)},join(dir,'.pinbase','connect'))
  writeFileSync(stub,[
    "import { homedir } from 'node:os'",
    "if(homedir() !== process.env.LOCALAPPDATA) process.exit(5)",
    // The clock runs 100 times as fast, so the pauses between two attempts pass quickly.
    "const [timer,clock]=[globalThis.setTimeout,performance.now.bind(performance)]",
    "globalThis.setTimeout=(fn,ms,...args)=>timer(fn,ms>=1000?ms/100:ms,...args)",
    "performance.now=()=>clock()*100",
    "AbortSignal.timeout=()=>new AbortController().signal",
    "let count=0",
    "globalThis.fetch=async(_,options)=>{",
    "  const report=JSON.parse(options.body)",
    "  if(!report.discover) return Response.json({desktop:'windows',enabled:[]})",
    "  if(++count===1) throw Error('no network')",
    "  if(count===2) return new Response(null,{status:503})",
    "  return Response.json({places:["+JSON.stringify(slot)+"]})",
    "}"
  ].join('\n'))
  const child=spawn(process.execPath,['--import',pathToFileURL(stub).href,'desktop.mjs'],{
    env:{HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SystemRoot:process.env.SystemRoot??''},
    stdio:['pipe','pipe','ignore'],windowsHide:true
  })
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})})
  const done=once(child,'exit')
  const events=[]
  for await(const line of createInterface({input:child.stdout})){
    if(!line.startsWith('PBC '))continue
    const {type}=JSON.parse(line.slice(4))
    events.push(type)
    if(type==='online') child.stdin.write(JSON.stringify({action:'stop'})+'\n')
  }
  assert.equal((await done)[0],0)
  // One notice for the whole outage, and no click.
  assert.deepEqual(events.filter(type=>['welcome','retry','expired','online'].includes(type)),['retry','online'])
})

test('Desktop IPC with a synthetic pairing, confirmation and revoke, no CLI or network', {timeout:14000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-ipc-'))
  const stub=join(dir,'stub.mjs')
  const slot={...place('ipc'),folder:dir,request:randomUUID(),grant:randomUUID(),expires:new Date(Date.now()+90000).toISOString()}
  await rememberPairing({anchor:slot.id,token:'a'.repeat(64)},join(dir,'.pinbase','connect'))
  writeFileSync(stub,[
    "import { homedir } from 'node:os'",
    "if(homedir() !== process.env.LOCALAPPDATA) process.exit(5)",
    "const schedule=globalThis.setTimeout",
    "globalThis.setTimeout=(fn,ms,...args)=>{",
    "  if(ms>=7000) console.log('PBC '+JSON.stringify({type:'cooldown'}))",
    "  return schedule(fn,ms,...args)",
    "}",
    "globalThis.fetch=async(_,options)=>{",
    "  const report=JSON.parse(options.body)",
    "  if(!report.device || report.desktop!=='windows') process.exit(6)",
    "  if(report.discover) return Response.json({places:["+JSON.stringify(slot)+"]})",
    // Nur der Fingerabdruck des eigenen Zugangs verlässt den Rechner.
    "  if(process.platform==='win32' && (options.body.includes('pbd_') || (report.approved && !/^[a-f0-9]{64}$/.test(report.agentAccess?.hash)))) process.exit(9)",
    "  if(report.hooks) console.log('PBC '+JSON.stringify({type:'hooksReport'}))",
    "  if('hookOrders' in report) console.log('PBC '+JSON.stringify({type:'orders',taken:report.hookOrders}))",
    "  if(report.approved.length){",
    "    if(report.approved[0]!=="+JSON.stringify(slot.grant)+") process.exit(7)",
    "    console.log('PBC '+JSON.stringify({type:'approvedReport'}))",
    "    return Response.json({desktop:'windows',enabled:["+JSON.stringify({id:slot.id,projectId:slot.projectId,grant:slot.grant})+"]})",
    "  }",
    "  return Response.json({desktop:'windows',enabled:["+JSON.stringify(slot)+"]})",
    "}"
  ].join('\n'))
  const child=spawn(process.execPath,['--import',pathToFileURL(stub).href,'desktop.mjs'],{
    env:{HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SystemRoot:process.env.SystemRoot??''},
    stdio:['pipe','pipe','ignore'],windowsHide:true
  })
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})})
  const done=once(child,'exit')
  const events=createInterface({input:child.stdout})
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n')
  let approved=false, reported=false, revoked=false, code=false, shown=false, hooks=0, refused=0, took=0
  for await (const line of events) {
    if(!line.startsWith('PBC '))continue
    const event=JSON.parse(line.slice(4))
    if(event.type==='online') assert.equal(event.notice,undefined)
    if(['code','welcome','retry'].includes(event.type))code=true
    if(event.type==='hooks' && !hooks++) send({action:'hooksSave',show:true,accept:true})
    if(event.type==='hooksReport') shown=true
    if(event.type==='ask' && !revoked)send({action:'allow',id:slot.id,request:slot.request,folder:null,codex:true,claude:null})
    if(event.type==='cooldown' && approved && !reported) assert.fail('cooldown before approval report')
    if(event.type==='folders' && event.items.length) approved=true
    if(event.type==='approvedReport'){
      assert.ok(approved)
      reported=true
      send({action:'folderSave',id:slot.id,codex:false,claude:null})
    }else if(event.type==='folders' && approved && !event.items.length && !revoked){
      revoked=true
      // The next heartbeat is seconds away, but this one does not wait for it.
      refused=performance.now()
      send({action:'hookNotMe',id:randomUUID()})
    }
    if(event.type==='orders' && refused && !event.taken){
      took=performance.now()-refused
      send({action:'stop'})
    }
  }
  assert.equal((await done)[0],0)
  assert.ok(!code && approved && reported && revoked && shown)
  const app=join(dir,'Pinbase','Connect Desktop')
  assert.ok(!readFileSync(join(app,'machine.json'),'utf8').includes('pbd_'))
  if(process.platform==='win32') assert.equal(JSON.parse(readFileSync(join(app,'access',slot.id+'.bin'),'utf8')).v,1)
  assert.ok(took<3000,String(took))
  const saved=JSON.parse(readFileSync(join(dir,'Pinbase','Connect Desktop','hooks.json'),'utf8'))
  assert.deepEqual([saved.show,saved.accept],[true,false])
  // Quitting keeps what the hooks noted.
  assert.ok(existsSync(join(dir,'.pinbase','hook-runs')))
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'Pinbase','Connect Desktop','machine.json'),'utf8')).taskApprovals,[])
})

test('A computer disconnected in Pinbase leaves no journal behind', {timeout:14000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-gone-'))
  const stub=join(dir,'stub.mjs')
  const slot={...place('gone'),folder:dir}
  const runs=join(dir,'.pinbase','hook-runs')
  await rememberPairing({anchor:slot.id,token:'a'.repeat(64)},join(dir,'.pinbase','connect'))
  writeFileSync(stub,[
    "import { homedir } from 'node:os'",
    "if(homedir() !== process.env.LOCALAPPDATA) process.exit(5)",
    "globalThis.fetch=async(_,options)=>{",
    "  const report=JSON.parse(options.body)",
    "  if(report.discover) return Response.json({places:["+JSON.stringify(slot)+"]})",
    "  return report.hooks ? new Response(null,{status:401}) : Response.json({desktop:'windows',enabled:[]})",
    "}"
  ].join('\n'))
  const child=spawn(process.execPath,['--import',pathToFileURL(stub).href,'desktop.mjs'],{
    env:{HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,CLAUDE_CONFIG_DIR:join(dir,'claude'),CODEX_HOME:join(dir,'codex'),
      SystemRoot:process.env.SystemRoot??''},
    stdio:['pipe','pipe','ignore'],windowsHide:true
  })
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})})
  const done=once(child,'exit')
  let shown=false
  for await(const line of createInterface({input:child.stdout})){
    if(!line.startsWith('PBC '))continue
    const event=JSON.parse(line.slice(4))
    if(event.type==='online') child.stdin.write(JSON.stringify({action:'hooksSave',show:true,accept:false})+'\n')
    if(event.type==='hooks' && event.show) shown=existsSync(runs)
  }
  assert.equal((await done)[0],0)
  assert.ok(shown)
  assert.ok(!existsSync(runs))
})

for(const paired of [false,true])test('Kept hooks come back and go for good '+(paired?'with':'without')+' a pairing', {timeout:20000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-kept-'))
  const stub=join(dir,'stub.mjs'),claude=join(dir,'claude'),root=join(dir,'Pinbase','Connect Desktop')
  const slot={...place('kept'),folder:dir}
  for(const folder of [claude,root])mkdirSync(folder,{recursive:true})
  const settings=join(claude,'settings.json')
  const text=JSON.stringify({model:'x',hooks:{Stop:[{hooks:[{type:'command',command:'node C:/w/a.mjs'}]},{hooks:[{type:'command',command:'node C:/w/b.mjs'}]}]}},null,2)
  writeFileSync(settings,text)
  // Two entries were taken out, each sealed by Windows itself.
  const store=keptHooks({file:join(root,'kept-hooks.json')})
  const [first,second]=[randomUUID(),randomUUID()]
  let left=text
  for(const [id,until] of [[second,store.inDays(30)],[first,null]]){
    const entry=entriesOf({text:left,hooks:JSON.parse(left).hooks},'claude')[id===second?1:0]
    const {text:next,gone}=take(left,entry,'claude')
    await store.put({id,pairing:'another',tool:'claude',short:{program:'node',file:id===first?'a.mjs':'b.mjs'},known:proofOf(entry.content),beside:0,text:await store.seal(gone),until})
    left=next
  }
  writeFileSync(settings,left)
  if(paired)await rememberPairing({anchor:slot.id,token:'a'.repeat(64)},join(dir,'.pinbase','connect'))
  writeFileSync(stub,[
    "import { homedir } from 'node:os'",
    "if(homedir() !== process.env.LOCALAPPDATA) process.exit(5)",
    "globalThis.fetch=async(_,options)=>{",
    "  const report=JSON.parse(options.body)",
    "  if(report.hookOrder) process.exit(6)",
    "  return Response.json(report.discover ? {places:["+JSON.stringify(slot)+"]} : {desktop:'windows',enabled:[]})",
    "}"
  ].join('\n'))
  const child=spawn(process.execPath,['--import',pathToFileURL(stub).href,'desktop.mjs'],{
    env:{HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,CLAUDE_CONFIG_DIR:claude,CODEX_HOME:join(dir,'codex'),SystemRoot:process.env.SystemRoot??''},
    stdio:['pipe','pipe','ignore'],windowsHide:true
  })
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})})
  const done=once(child,'exit')
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n')
  const windows=[],asked=[]
  let started=false,back='',ready=false
  for await(const line of createInterface({input:child.stdout})){
    if(!line.startsWith('PBC '))continue
    const event=JSON.parse(line.slice(4))
    if(event.type==='hooksKept')windows.push(event.items.map(i=>[i.id,i.name,i.off,i.readable]))
    if(event.type===(paired?'online':'welcome'))ready=true
    if(ready && windows.length && !started){
      started=true
      send({action:'keptBack',id:first})
    }
    if(event.type!=='hook')continue
    asked.push([event.action,event.state,event.local])
    if(event.state==='ask')send({action:'hookAllow',id:event.id,hash:event.hash})
    if(event.state==='done' && event.action==='undo'){
      back=readFileSync(settings,'utf8')
      send({action:'keptDrop',id:second})
    }
    if(event.state==='failed' || event.state==='done' && event.action==='drop')send({action:'stop'})
  }
  assert.equal((await done)[0],0)
  assert.deepEqual(asked,['undo','drop'].flatMap(action=>['ask','writing','done'].map(state=>[action,state,true])))
  assert.deepEqual(windows[0],[[first,'a.mjs',true,true],[second,'b.mjs',false,true]])
  assert.deepEqual(JSON.parse(back).hooks.Stop.map(g=>g.hooks[0].command),['node C:/w/a.mjs'])
  assert.deepEqual(JSON.parse(readFileSync(join(root,'kept-hooks.json'),'utf8')).items.map(i=>i.id),[first])
})

test('No change after timeout, revocation, project or path switch, replaced grant or refusal',()=>{
  for(const kind of ['expire','off','path','grant','project','deny']) {
    const {config,desktop,slot,expire,decision,writes}=fixture()
    desktop.sync([slot],[])
    desktop.handle(decision(slot,kind==='deny'?'deny':'allow'))
    const next={...slot}
    if(kind==='expire')expire()
    if(kind==='path')next.folder=join(slot.folder,'new')
    if(kind==='project')next.projectId=randomUUID()
    if(kind==='grant')next.grant=randomUUID()
    if(kind==='deny')assert.deepEqual(desktop.declined(),[slot.request])
    desktop.sync(kind==='off'?[]:[next],[])
    assert.deepEqual(config.taskApprovals,[])
    assert.equal(writes.length,0)
  }
})

test('Only a matching path from the local picker adds a new folder',()=>{
  const {config,desktop,request,events,decision}=fixture()
  const slot=request(place('new'))
  desktop.sync([slot],[])
  assert.equal(events.find(e=>e.type==='ask').pick,true)
  assert.throws(()=>desktop.handle({...decision(slot),folder:join(slot.folder,'other')}),/folder/)
  assert.deepEqual(desktop.declined(),[slot.request])
  const retry={...slot,request:randomUUID()}
  desktop.sync([retry],[slot.request])
  desktop.handle({...decision(retry),folder:slot.folder})
  desktop.sync([retry],[])
  assert.equal(config.places.at(-1).folder,slot.folder)
  assert.deepEqual(config.taskApprovals,[slot.id])
})

test('Missing approval prevents any launch or task poll, revocation takes effect without restarting',async()=>{
  const {config,desktop,slot,decision}=fixture()
  let launches=0, polls=0, closed=0
  const responses=[]
  const client={close(){closed++},busy:false,signedIn:async()=>true,memoryReady:async()=>true}
  const device=receiver(config,async()=>{launches++;return client},async (_,options)=>{
    const data=JSON.parse(options.body)
    if(data.device){
      responses.push(data)
      return Response.json({enabled:[slot],desktop:'windows'})
    }
    polls++
    assert.equal(data.folder,slot.folder)
    return Response.json({task:null})
  },desktop)
  await device.poll('test')
  await device.poll('test')
  assert.equal(responses.at(-1).diagnostics[slot.id],'permission')
  assert.equal(launches+polls,0)
  desktop.handle(decision(slot))
  await device.poll('test')
  assert.equal(device.reportDue,true)
  assert.equal(launches+polls,0)
  await device.poll('test')
  assert.equal(device.reportDue,false)
  assert.equal(responses.at(-1).diagnostics[slot.id],undefined)
  assert.deepEqual(responses.at(-1).approved,[slot.grant])
  assert.equal(launches,1)
  assert.equal(polls,1)
  desktop.handle(decision(slot,'folderSave',{codex:false,claude:null}))
  await device.poll('test')
  assert.deepEqual(responses.at(-1).approved,[])
  assert.equal(polls,1)
  assert.equal(closed,1)
})

test('a local approval during a slow check wakes the next report without repeating other work',async()=>{
  const {config,desktop,slot,other,request,decision}=fixture()
  const second=request(other)
  config.taskApprovals=[other.id]
  const starts=[],sent=[],approved=[]
  const device=receiver(config,async p=>{
    starts.push(p.id)
    if(p.id===other.id) desktop.handle(decision(slot))
    return {close(){},busy:false}
  },async (_,options)=>{
    const data=JSON.parse(options.body)
    if(data.device){
      approved.push(data.approved)
      return Response.json({enabled:[slot,second],desktop:'windows'})
    }
    sent.push(data.connectionId)
    return Response.json({task:null})
  },desktop)
  await device.poll('test')
  assert.equal(device.reportDue,false)
  await device.poll('test')
  assert.equal(device.reportDue,true)
  assert.deepEqual(sent,[other.id])
  await device.poll('test')
  assert.deepEqual(config.taskApprovals,[other.id,slot.id])
  assert.equal(device.reportDue,true)
  assert.deepEqual(sent,[other.id])
  await device.poll('test')
  assert.deepEqual(approved,[[],[second.grant],[second.grant],[slot.grant,second.grant]])
  assert.equal(device.reportDue,false)
  assert.deepEqual(starts,[other.id,slot.id])
  assert.equal(sent.filter(id=>id===slot.id).length,1)
  device.close()
})

test('Local persistence is atomic and failed writes do not enable tasks',t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'machine.json')
  const {config,slot,decision}=fixture()
  saveSetup(file,config)
  const desktop=localDecisions(config,()=>{throw Error('denied')},()=>{},Date.now,()=>{})
  desktop.sync([slot],[])
  desktop.handle(decision(slot))
  desktop.sync([slot],[])
  assert.deepEqual(config.taskApprovals,[])
  saveSetup(file,{...config,taskApprovals:[slot.id]})
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).taskApprovals,[slot.id])
})

function visit(url,headers={}) {
  return new Promise((ok,fail)=>{
    httpRequest(url,{headers:{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document',...headers}},res=>{
      res.resume()
      ok({status:res.statusCode,location:res.headers.location})
    }).on('error',fail).end()
  })
}

test('Browser round trip is local, one-use and returns no device credential',async t=>{
  const session=await browserRequest({machine:'work-pc'})
  t.after(session.close)
  const link=new URL(session.url)
  assert.equal(link.origin,'https://pinbase.app')
  const launcher=readFileSync(new URL('./windows/ConnectDesktop.cs',import.meta.url),'utf8')
  const prefix=launcher.match(/link\.StartsWith\("([^"]+)"/)?.[1]
  assert.equal(prefix,'https://pinbase.app/app/connect#desktop/')
  assert.ok(session.url.startsWith(prefix))
  const [,port,challenge,machine]=link.hash.split('/')
  assert.equal(machine,'work-pc')
  const anchor=randomUUID(),state='d'.repeat(64)
  const target='http://127.0.0.1:'+port+'/pinbase/'+challenge+'/'+anchor+'/'+state
  assert.equal((await visit(target.replace(challenge,'bad'))).status,404)
  assert.equal((await visit(target,{'Sec-Fetch-Mode':'cors'})).status,404)
  assert.equal((await visit(target,{Host:'other.example'})).status,404)
  const {status,location}=await visit(target)
  assert.equal(status,303)
  const result=await session.result
  assert.equal(result.anchor,anchor)
  assert.ok(location.startsWith('https://pinbase.app/app/connect#desktop-return/'+state+'/'))
  assert.ok(!location.includes(result.token) && !session.url.includes(result.token))
  await assert.rejects(visit(target))
})

test('Closing the pairing window cancels an outstanding request',async()=>{
  const session=await browserRequest()
  session.close()
  assert.equal(await session.result,null)
})

/** Folder that Pinbase lists for both agents, and what the window has been told */
function shared() {
  const all=fixture()
  const {config,desktop,slot,other,request,events}=all
  const second={...request(other),request:undefined}
  const both=(...slots)=>slots.map(s=>({...s,claude:s.claude??=randomUUID()}))
  const told=type=>events.filter(e=>e.type===type)
  // What a heartbeat does with a valid answer
  const answer=(enabled,expired=()=>false)=>{
    desktop.retain(enabled)
    desktop.reported(expired)
    desktop.sync(enabled,[])
  }
  const change=(s,codex,claude)=>desktop.handle({action:'folderSave',id:s.id,codex,claude})
  return {...all,second,both,told,answer,change,state:()=>[config.taskApprovals,config.claude]}
}

test('One window decides for both agents, and the folder is saved once Pinbase knows of it',()=>{
  const {config,slot,second,both,told,answer,change,decision,desktop,state,writes}=shared()
  const {id,projectId,grant,request,folder}=slot
  answer(both(slot,second))
  assert.deepEqual(told('ask'),[{type:'ask',id,projectId,grant,request,title:'Project',folder,pick:false,expires:Date.parse(slot.expires),claudeAvailable:true}])
  assert.deepEqual(told('folders'),[{type:'folders',claudeAvailable:true,items:[]}])
  desktop.handle(decision(slot,'allow',{codex:false,claude:'read'}))
  answer(both(slot,second))
  assert.deepEqual(state(),[[],{[id]:'read'}])
  assert.deepEqual(told('folderSaved'),[])
  assert.deepEqual(told('folders').at(-1).items,[{id,title:'Project',folder,codex:false,claude:'read'}])
  // One agent is enough. The request that is still listed opens nothing.
  answer(both(slot,second),tool=>tool==='claude')
  assert.deepEqual([told('ask').length,told('cancel').length,told('folderSaved')],[1,0,[{type:'folderSaved',id,activate:true}]])
  // Only what Pinbase has to learn first takes a moment.
  change(slot,false,'edit')
  assert.deepEqual([told('folderSaved').length,config.claude],[2,{[id]:'edit'}])
  change(slot,true,'edit')
  assert.equal(told('folderSaved').length,2)
  answer(both(slot,second),tool=>tool==='claude' && config.claude[id]===undefined)
  assert.deepEqual(told('folderSaved').at(-1),{type:'folderSaved',id,activate:false})
  assert.deepEqual(state(),[[id],{[id]:'edit'}])
  change(slot,false,null)
  assert.deepEqual([state(),told('folders').at(-1).items,told('folderSaved').length],[[[],{}],[],4])
  assert.deepEqual([writes.at(-1).taskApprovals,writes.at(-1).claude],[[],{}])
})

test('Invalid choices change nothing and never widen what is allowed',()=>{
  for(const rights of [{},{codex:true},{codex:'true',claude:null},{codex:true,claude:'all'},{codex:false,claude:null}]) {
    const {slot,both,answer,desktop,state,writes}=shared()
    answer(both(slot))
    assert.throws(()=>desktop.handle({action:'allow',id:slot.id,request:slot.request,...rights}),/save/)
    answer(both(slot))
    assert.deepEqual([state(),writes.length,desktop.declined()],[[[],{}],0,[slot.request]])
  }
  const {slot,second,both,answer,change,config,state}=shared()
  config.claude={[slot.id]:'read'}
  answer(both(slot,second))
  assert.throws(()=>change(slot,true,'write'),/save/)
  // Without a request nobody can allow a folder.
  assert.throws(()=>change(second,true,'edit'),/save/)
  assert.throws(()=>change({id:randomUUID()},true,null),/save/)
  assert.deepEqual(state(),[[],{[slot.id]:'read'}])
})

test('A folder turned off in Pinbase loses both approvals here, even if the file cannot be written yet',()=>{
  const {config,local,other}=fixture()
  let broken=true,file
  const events=[]
  const desktop=localDecisions(config,data=>{if(broken)throw Error('denied');file=structuredClone(data)},e=>events.push(e),Date.now,()=>{})
  config.taskApprovals=[local.id,other.id]
  config.claude={[local.id]:'edit',[other.id]:'read'}
  const listed=[{id:other.id,grant:randomUUID()}]
  desktop.retain(listed)
  assert.deepEqual([config.taskApprovals,config.claude,file],[[other.id],{[other.id]:'read'},undefined])
  assert.deepEqual(events.at(-1).items.map(i=>i.id),[other.id])
  broken=false
  desktop.retain(listed)
  assert.deepEqual([file.taskApprovals,file.claude,file.grants],[[other.id],{[other.id]:'read'},{[other.id]:listed[0].grant}])
  file=undefined
  desktop.retain(listed)
  assert.equal(file,undefined)
})

test('A folder turned off and on again in Pinbase asks again, even if no heartbeat saw it missing',()=>{
  const {config,slot,second,both,told,answer,change,decision,desktop,state,writes}=shared()
  const {id}=slot, quiet=s=>({...s,request:undefined})
  answer(both(slot))
  desktop.handle(decision(slot,'allow',{codex:true,claude:'edit'}))
  answer(both(slot))
  assert.deepEqual(writes.at(-1).grants,{[id]:slot.grant})
  // Changing the rights here keeps the grant, and so does a restart.
  change(slot,true,'read')
  answer(both(quiet(slot)))
  const remote={anchor:config.anchor,tool:'codex',places:config.places}
  assert.deepEqual(syncedSetup(remote,writes.at(-1)).grants,{[id]:slot.grant})
  assert.deepEqual([state(),told('ask').length],[[[id],{[id]:'read'}],1])
  const again={...slot,grant:randomUUID(),claude:randomUUID(),request:randomUUID()}
  answer([again])
  assert.deepEqual([state(),told('ask').length,writes.at(-1).grants],[[[],{}],2,{}])
  desktop.handle(decision(again))
  answer([again])
  assert.deepEqual([state(),writes.at(-1).grants],[[[id],{}],{[id]:again.grant}])
  assert.throws(()=>saveSetup('unused',{...writes.at(-1),grants:{[second.id]:'x'}}),/grants/)
})

test('An older Pinbase hides Claude Code and leaves its approvals alone until the folder is ended',()=>{
  const {config,slot,second,told,answer,change,decision,desktop,state,both}=shared()
  config.claude={[slot.id]:'edit',[second.id]:'read'}
  config.taskApprovals=[second.id]
  answer([slot,second])
  assert.deepEqual(told('folders').at(-1),{type:'folders',claudeAvailable:false,items:[{id:second.id,title:'Project',folder:second.folder,codex:true,claude:null}]})
  // Codex is not allowed in the first folder, so Pinbase still needs an answer.
  assert.equal(told('ask')[0].claudeAvailable,false)
  desktop.handle(decision(slot))
  answer([slot,second])
  answer([slot,second])
  assert.deepEqual(state(),[[second.id,slot.id],{[slot.id]:'edit',[second.id]:'read'}])
  change(second,false,null)
  assert.deepEqual(state(),[[slot.id],{[slot.id]:'edit'}])
  answer(both(slot,second))
  assert.deepEqual(told('folders').at(-1).items.map(i=>i.claude),['edit'])
  // An empty answer says nothing about what Pinbase knows.
  answer([])
  assert.equal(told('folders').at(-1).claudeAvailable,true)
})

test('Files of 1.9.2 mean the same, and Claude Code keeps its rights only in the same folder',()=>{
  const {local,other}=fixture()
  const remote={anchor:local.id,tool:'codex',places:[local,other]}
  const old={...remote,taskApprovals:[local.id]}
  assert.deepEqual(syncedSetup(remote,old),{...remote,taskApprovals:[local.id],claude:{}})
  const saved={...old,claude:{[local.id]:'read',[other.id]:'edit'}}
  assert.deepEqual(syncedSetup(remote,saved).claude,saved.claude)
  const moved={...remote,places:[local,{...other,folder:join(process.cwd(),'moved')}]}
  assert.deepEqual(syncedSetup(moved,saved).claude,{[local.id]:'read'})
  assert.deepEqual(syncedSetup({...remote,places:[{...local,projectId:randomUUID()},other]},saved).claude,{[other.id]:'edit'})
  // Pinbase itself never allows anything.
  assert.deepEqual(importSetup({...remote,claude:{[local.id]:'edit'}}).claude,{})
})

test('A long outage is also announced if only Claude Code is allowed somewhere',()=>{
  let time=0
  const events=[]
  const notify=connectionEvents({taskApprovals:[],claude:{folder:'read'}},false,e=>events.push(e),()=>time)
  notify({type:'offline'})
  time+=300_000
  notify({type:'offline'})
  assert.equal(events.at(-1).notice,'unavailable')
})

test('Reuse only an authenticated device and identical local folders. Never inherit remote permissions',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-restore-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const {config,local,other}=fixture()
  await rememberPairing({anchor:local.id,token:'c'.repeat(64)},dir)
  assert.equal(await restorePairing(null,async()=>new Response(null,{status:401}),dir),null)
  const found=await restorePairing(null,async(url,options)=>{
    assert.equal(url,'https://api.pinbase.app/mcp/computer')
    assert.equal(JSON.parse(options.body).discover,true)
    return Response.json({places:[local,other],taskApprovals:[other.id]})
  },dir)
  config.taskApprovals=[local.id]
  assert.deepEqual(syncedSetup(found,config).taskApprovals,[local.id])
  assert.deepEqual(syncedSetup(found).taskApprovals,[])
  found.places[0].folder=other.folder
  assert.deepEqual(syncedSetup(found,config).taskApprovals,[])
})
