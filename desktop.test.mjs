import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { importSetup, localDecisions, saveSetup } from './desktop.mjs'
import { receiver } from './device.mjs'

const place = name => ({id:randomUUID(),projectId:randomUUID(), folder:join(process.cwd(),name)})
function fixture() {
  const local = place('local')
  const other = place('other')
  const config = importSetup({anchor:local.id,tool:'codex',places:[local,other],taskApprovals:[other.id]})
  let time=Date.now()
  const request = p=>({...p,request:randomUUID(),grant:randomUUID(),expires:new Date(time+120000).toISOString(),title:'Project'})
  const slot = request(local)
  const events=[], writes=[]
  const desktop=localDecisions(config,next=>writes.push(structuredClone(next)),event=>events.push(event),()=>time,()=>{})
  const decision = (s,action='allow')=>({action,request:s.request,id:s.id})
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
  desktop.handle(decision(slot,'revoke'))
  assert.deepEqual(config.taskApprovals,[])
  assert.equal(writes.length,2)
})

test('Desktop IPC with a synthetic pairing, confirmation and revoke, no CLI or network', {timeout:14000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-ipc-'))
  const setup=join(dir,'setup.pinbase')
  const stub=join(dir,'stub.mjs')
  const slot={...place('ipc'),folder:dir,request:randomUUID(),grant:randomUUID(),expires:new Date(Date.now()+90000).toISOString()}
  writeFileSync(setup,JSON.stringify({anchor:slot.id,tool:'codex',places:[slot],taskApprovals:[slot.id]}))
  writeFileSync(stub,[
    "import { homedir } from 'node:os'",
    "if(homedir() !== process.env.LOCALAPPDATA) process.exit(5)",
    "globalThis.fetch=async(_,options)=>{",
    "  const report=JSON.parse(options.body)",
    "  if(!report.device || report.desktop!=='windows') process.exit(6)",
    "  return Response.json({desktop:'windows',enabled:["+JSON.stringify(slot)+"]})",
    "}"
  ].join('\n'))
  const child=spawn(process.execPath,['--import',pathToFileURL(stub).href,'desktop.mjs',setup],{
    env:{HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,SystemRoot:process.env.SystemRoot??''},
    stdio:['pipe','pipe','ignore'],windowsHide:true
  })
  t.after(()=>{child.kill();rmSync(dir,{recursive:true,force:true})})
  const done=once(child,'exit')
  const events=createInterface({input:child.stdout})
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n')
  let approved=false, revoked=false, code=false
  for await (const line of events) {
    if(!line.startsWith('PBC '))continue
    const event=JSON.parse(line.slice(4))
    if(event.type==='code')code=true
    if(event.type==='ask')send({action:'allow',id:slot.id,request:slot.request})
    if(event.type==='grants' && event.items.length) {
      approved=true
      send({action:'revoke',id:slot.id})
    }else if(event.type==='grants' && approved){
      revoked=true
      send({action:'stop'})
    }
  }
  assert.equal((await done)[0],0)
  assert.ok(code && approved && revoked)
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'Pinbase','Connect Desktop','machine.json'),'utf8')).taskApprovals,[])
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
  assert.equal(events[0].pick,true)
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
  await device.poll('test')
  assert.deepEqual(responses.at(-1).approved,[slot.grant])
  assert.equal(launches,1)
  assert.equal(polls,1)
  desktop.handle(decision(slot,'revoke'))
  await device.poll('test')
  assert.deepEqual(responses.at(-1).approved,[])
  assert.equal(polls,1)
  assert.equal(closed,1)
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
