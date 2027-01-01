import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { chatBook, taskChannel } from './task-channel.mjs'
import { connectCodex, sameFolder, taskPrompt, toolInventory } from './codex-client.mjs'
import { claudeClient, receive } from './connect.mjs'
import { receiver } from './device.mjs'

// Die Variable des Rechners, auf dem die Tests laufen, spielt keine Rolle.
delete process.env.PINBASE_MEMORY_KEY_CODEX

const token = randomBytes(32).toString('hex')
const grant = randomUUID()
const projectId = randomUUID()
const anchor = randomUUID()
const place = { anchor, connectionId:anchor, projectId, folder:process.cwd(), tool:'codex', grant }
const first = { id:randomUUID(), projectId, roleId:null, version:randomUUID(), free:true, reply:false, binding:randomUUID() }
const reply = {...first, version:randomUUID(), reply:true}
const thread = randomUUID()
const reopen = async t => {
  const home = await mkdtemp(join(tmpdir(), 'pinbase-chat-test-'))
  t.after(() => rm(home,{recursive:true,force:true}))
  return { home, load:(secret=token) => chatBook(home,anchor,secret) }
}

test('reopens only the exact grant and chat after restart, persists no contents and forgets finished work', async t => {
  const {home,load} = await reopen(t)
  const local = load().forPlace(place)
  local.prepare({...first, description:'private example'}).remember(thread)
  const raw = await readFile(join(home, anchor + '.chats'),'utf8')
  for (const value of ['private example',token,projectId,place.folder,first.version]) assert.ok(!raw.includes(value))
  for (const change of [{tool:'claude'},{projectId:randomUUID()},{grant:randomUUID()},
    {folder:'/other'},{connectionId:randomUUID()},{anchor:randomUUID()}]) {
    const foreign = load().forPlace({...place,...change})
    assert.deepEqual(foreign.bindings,[])
    assert.throws(() => foreign.prepare(reply),/unknown/)
  }
  assert.deepEqual(load('another pairing').forPlace(place).bindings,[])
  const next = load().forPlace(place)
  assert.deepEqual(next.bindings,[first.binding])
  for (const changes of [{roleId:randomUUID()},{id:randomUUID()},{binding:randomUUID()}])
    assert.throws(() => next.prepare({...reply,...changes}),/unknown/)
  assert.throws(() => next.prepare(first),/duplicate/)
  const route = next.prepare(reply)
  assert.equal(route.threadId,thread)
  assert.throws(() => route.remember(randomUUID()),/unknown/)
  route.remember(thread)
  assert.throws(() => load().forPlace(place).prepare(reply),/duplicate/)
  load().forPlace(place).keep([])
  assert.deepEqual(load().forPlace(place).bindings,[])
})

test('drops invalid entries, revocations and old assignments of a reissued task', async t => {
  const {home,load} = await reopen(t)
  load().forPlace(place).prepare(first).remember(thread)
  const path = join(home,anchor+'.chats')
  await writeFile(path,(await readFile(path,'utf8')).replace(thread,randomUUID()))
  assert.deepEqual(load().forPlace(place).bindings,[])
  load().forPlace(place).prepare(first).remember(thread)
  const again = {...first,version:randomUUID(),binding:randomUUID()}
  const other = randomUUID()
  load().forPlace(place).prepare(again).remember(other)
  assert.throws(() => load().forPlace(place).prepare(reply),/unknown/)
  assert.equal(load().forPlace(place).prepare({...reply,binding:again.binding}).threadId,other)
  load().reconcile([])
  assert.deepEqual(load().forPlace(place).bindings,[])
})

test('Codex uses thread/resume on a new app-server and verifies the returned thread and folder', async t => {
  const { load } = await reopen(t)
  const start = async (method, invalid=false) => {
    const mock = [
      "const send=x=>console.log(JSON.stringify(x))",
      "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
      "const {id,method,params}=JSON.parse(line)",
      "if(method==='initialize')send({id,result:{}})",
      "if(method==='mcpServerStatus/list')send({id,result:{data:[{name:'pinbase-memory',tools:{task:{},session_start:{}}}]}})",
      "if(method.startsWith('thread/')){",
      "if(method!=='"+method+"' || (method==='thread/resume' && params.threadId!=='"+thread+"') || params.cwd!==process.cwd())return send({id,error:true})",
      "send({id,result:{thread:{id:'"+(invalid?randomUUID():thread)+"',cwd:process.cwd(),status:{type:'idle'}}}})}",
      "if(method==='turn/start'){const text=params.input[0].text;",
      "if(params.threadId!=='"+thread+"' || !text.includes('"+thread+"') || !text.includes('"+(method==='thread/resume'?'action read':'action claim')+"'))return send({id,error:true});",
      "send({id,result:{turn:{id:'turn',status:'completed'}}})}",
      "})"
    ].join('\n')
    const client = await connectCodex(place.folder,process.execPath,['-e',mock],projectId)
    t.after(() => client.close())
    return client
  }
  const client = await start('thread/start')
  const deliver = (target,task) => receive(target, {...place},token, async (_, options) => {
    assert.deepEqual(JSON.parse(options.body).bindings,task.reply ? [first.binding] : [])
    return Response.json({task, keep:[first.binding]})
  },()=>true,load().forPlace(place))
  await deliver(client, first)
  assert.equal(client.endedVersion,first.version)
  client.close()
  const fresh = await start('thread/resume')
  await deliver(fresh, reply)
  assert.equal(fresh.endedVersion,reply.version)
  assert.deepEqual(fresh.receiving,[first.id])
  fresh.close()
  const wrong = await start('thread/resume',true)
  await deliver(wrong,{...reply,version:randomUUID()})
  assert.deepEqual(wrong.receiving,[])
  assert.deepEqual(load().forPlace(place).bindings,[])
})

test('tool discovery is shared per process only, expires, and retries unsuccessful checks', async () => {
  let time=0, calls=0, available=true
  const check=async()=>{calls++;return available}
  const a=toolInventory(check,()=>time)
  const b=toolInventory(check,()=>time)
  assert.deepEqual(await Promise.all([a.ready(),a.ready(),b.ready()]),[true,true,true])
  assert.equal(calls,2)
  time=179999
  assert.ok(await a.ready())
  assert.equal(calls,2)
  time++
  available=false
  assert.equal(await a.ready(),false)
  assert.equal(calls,3)
  available=true
  assert.ok(await a.ready())
  assert.equal(calls,4)
  a.clear()
  assert.ok(await a.ready())
  assert.equal(calls,5)
  a.clear()
  const pending=a.ready()
  a.clear()
  await pending
  assert.ok(await a.ready())
  assert.equal(calls,7)
  let attempts=0
  const failing=toolInventory(async()=>{if(!attempts++)throw Error('offline');return true})
  await assert.rejects(failing.ready(),/offline/)
  assert.ok(await failing.ready())
})

test('Codex polls still check sign-in and discard a known inventory on logout',async t=>{
  const mock=`
    let queries=0, auth=0
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method}=JSON.parse(line)
      const send=result=>console.log(JSON.stringify({id,result}))
      if(method==='initialize')send({})
      if(method==='account/read')send({requiresOpenaiAuth:true,account:++auth===3?null:{}})
      if(method==='mcpServerStatus/list')send({data:++queries===1?[
        {name:'pinbase-memory',tools:{memory_task:{},memory_session_start:{}}}
      ]:[]})
    })`
  const client=await connectCodex(place.folder,process.execPath,['-e',mock],projectId)
  t.after(()=>client.close())
  assert.ok(await client.signedIn())
  assert.ok(await client.memoryReady())
  assert.ok(await client.signedIn())
  assert.ok(await client.memoryReady())
  assert.equal(await client.signedIn(),false)
  assert.ok(await client.signedIn())
  assert.equal(await client.memoryReady(),false)
})

test('a discussion asks for an answer, also when its chat continues, and never names the project', () => {
  for (const input of [first,reply]) {
    const prompt = taskPrompt({...input,delivery:true,discussion:true,title:'Pinbase · Geheim'},thread,place.folder)
    assert.match(prompt,/Always answer in result/)
    assert.doesNotMatch(prompt,/explicit user request|Do not infer a task|action ask|"action":"ask"|action suggest|Geheim/)
  }
})

test('one locally scoped startup and one task action, with no inferred work', () => {
  const prompt = taskPrompt({...first,delivery:true},thread,place.folder)
  assert.ok(prompt.includes(JSON.stringify({action:'claim',id:first.id,version:first.version})))
  assert.equal(prompt.match(/action claim/g).length,1)
  assert.ok(prompt.includes(JSON.stringify(place.folder)))
  assert.ok(!prompt.includes(first.binding))
  assert.match(prompt,/Do not infer a task/)
  const follow = taskPrompt({...reply,delivery:true},thread,place.folder)
  assert.ok(follow.includes(JSON.stringify({action:'read',id:first.id,delivery:reply.version})))
  assert.ok(follow.includes(JSON.stringify({action:'continued',id:first.id,version:reply.version})))
  assert.ok(!follow.includes('action claim'))
  assert.equal(sameFolder(place.folder,join(place.folder,'child')),false)
  if (process.platform === 'win32') {
    assert.ok(sameFolder(place.folder,'\\\\?\\'+place.folder.toUpperCase()))
  }
})

test('a failed local mapping update is reported without launching a second chat',async ()=>{
  const workspace = {...place}
  const routes = {bindings:[reply.binding], keep(){throw Error('storage')}}
  let started=false, notified=false
  await receive({dispatch(){started=true}},workspace,token,async()=>Response.json({task:reply,keep:[reply.binding]}),
    ()=>true,routes,()=>{notified=true})
  assert.equal(started,false)
  assert.ok(notified)
  assert.equal(workspace.failed,reply.version)
  assert.equal(workspace.failure,'STORAGE')
})

test('Claude Code only resumes the stored local session across restarts',async t=>{
  const { load } = await reopen(t)
  const args = []
  const start = () => claudeClient(place.folder, (_cmd,argv) => {
    args.push(argv.slice(-2))
    return Object.assign(new EventEmitter(), {stdin:new PassThrough()})
  })
  const local = {...place,tool:'claude'}
  for(const task of [first,reply]) {
    await receive(start(), local, token,async () => Response.json({task,keep:[task.binding]}),
      () => true,load().forPlace(local))
  }
  assert.deepEqual(args,[['--session-id',args[0][1]],['--resume',args[0][1]]])
})

test('a live signal only wakes the approved grant, and replaced channels are inert',()=>{
  let socket
  const queue=[]
  const channel=taskChannel(id=>queue.push(id),()=>socket={send(value){this.sent=value},close(){this.closed=true}})
  const ticket=randomBytes(32).toString('base64url')
  assert.ok(channel.needsTicket([grant]))
  channel.connect(ticket,[grant])
  socket.onopen()
  assert.equal(socket.sent,ticket)
  socket.onmessage({data:'ready'})
  assert.ok(channel.ready)
  socket.onmessage({data:'wake:'+grant})
  assert.deepEqual(queue,[grant,grant])
  socket.onmessage({data:'wake:'+randomUUID()})
  assert.ok(socket.closed)
  assert.equal(channel.ready,false)
  assert.ok(channel.needsTicket([randomUUID()]))
  socket.onmessage({data:'wake:'+grant})
  assert.deepEqual(queue,[grant,grant])
  channel.close()
})

test('a fast pull uses the normal endpoint and rechecks local approval, including a revoke while in flight',async()=>{
  const config={anchor,tool:'codex',places:[{id:anchor,projectId,folder:place.folder}],taskApprovals:[anchor]}
  const grants = [{id:anchor,projectId,grant}]
  const calls=[]
  let work, starts=0
  const device=receiver(config,async()=>({busy:false,close(){},dispatch:async()=>{starts++}}),async (_,opts)=>{
    const data=JSON.parse(opts.body)
    if(data.device)return Response.json({enabled:grants,desktop:'windows'})
    calls.push(data.grant)
    if(work)config.taskApprovals=[]
    return Response.json({task:work})
  },undefined,{books:{codex:chatBook(null,anchor,token)}})
  await device.poll(token)
  await device.poll(token)
  await device.pull(token,new Set([randomUUID()]))
  assert.deepEqual(calls,[grant])
  work=first
  await device.pull(token,new Set([grant]))
  await device.pull(token,new Set([grant]))
  assert.deepEqual(calls,[grant,grant])
  assert.equal(starts,0)
  device.close()
})
