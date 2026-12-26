import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import assert from 'node:assert/strict'
import { listen } from './pinbase-codex.mjs'
import { connectCodex, permitsTaskCall } from './codex-client.mjs'

const projectId = randomUUID()
const task = {
  id: randomUUID(), version: randomUUID(), projectId, roleId: null,
  repo: 'sample/app', number: 44, reply: false
}

test('Verbindung nur für den gewählten Ursprung, Code und das lokale Projekt', async t => {
  const threadId = randomUUID()
  let calls = 0
  const server = await listen(projectId, { dispatch: async () => { calls++; return threadId } })
  t.after(() => server.close())
  const [port, pairing] = server.code.split('.')
  const post = (body, origin = 'https://pinbase.app', code = pairing) =>
    fetch('http://127.0.0.1:' + port + '/start', {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-pinbase-pair': code },
      body: JSON.stringify(body)
    })
  assert.equal((await post(task, 'https://example.org')).status, 403)
  assert.equal((await post(task, undefined, 'invalid')).status, 403)
  assert.equal((await post({ ...task, projectId: randomUUID() })).status, 403)
  assert.equal((await post({ ...task, repo: 'bad/input\nnew' })).status, 400)
  assert.equal((await post({ ...task, number: 0 })).status, 400)
  assert.equal((await post({ ...task, id: 'x'.repeat(1200) })).status, 413)
  assert.equal(calls, 0)
  assert.deepEqual(await (await post(task)).json(), { threadId })
  assert.equal(calls, 1)
  const free = { ...task, free: true, repo: null, number: null }
  assert.equal((await post({ ...free, description: 'private' })).status, 400)
  assert.equal((await post({ ...task, free: true })).status, 400)
  assert.equal((await post(free)).status, 200)
})

test('ein Start, keine Wiederholung und ein weiterer Durchlauf im selben Chat', async t => {
  const mock = `
    const send = x => console.log(JSON.stringify(x))
    const thread = { id: 'thread', status: { type: 'idle' } }
    let started = false, resumed = false
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: {} })
      if (method === 'thread/start') {
        if (started || params.sandbox !== 'workspace-write') return send({ id, error: 'wrong start' })
        started = true
        send({ id, result: { thread } })
      }
      if (method === 'thread/resume') {
        if (!started || params.threadId !== thread.id) return send({ id, error: 'wrong thread' })
        resumed = true
        send({ id, result: { thread } })
      }
      if (method === 'turn/start') {
        const turn = { id: String(id), status: 'completed' }
        if (!params.input[0].text.includes(resumed ? 'action read' : 'action claim')) return send({ id, error: 'wrong input' })
        send({ method:'turn/completed', params: { turn } })
        send({ id, result: { turn } })
      }
    })`
  const client = await connectCodex(process.cwd(), process.execPath, ['-e', mock])
  t.after(() => client.close())
  assert.equal(await client.dispatch(task), 'thread')
  await assert.rejects(client.dispatch(task), /duplicate/)
  const reply = { ...task, version: randomUUID(), reply: true }
  await assert.rejects(client.dispatch({ ...reply, id: randomUUID() }), /unknown/)
  assert.equal(await client.dispatch(reply), 'thread')
  await assert.rejects(client.dispatch(reply), /duplicate/)
})

test('Abschluss vor und nach der Startantwort meldet nur die Zustellversion und erteilt keine Freigabe', async t => {
  const mock = `
    const send = x => console.log(JSON.stringify(x))
    const thread = { id: 'thread', status: { type: 'idle' } }
    let count = 0
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params, error } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: {} })
      if (method === 'command/exec') {
        if (params.sandboxPolicy.networkAccess || params.sandboxPolicy.type !== 'workspaceWrite') process.exit(1)
        send({ id, result: {exitCode:0, stdout:process.cwd()} })
      }
      if (method === 'thread/start') {
        if (params.approvalPolicy !== 'on-request' || params.sandbox !== 'workspace-write') process.exit(1)
        send({ id, result: { thread } })
      }
      if (method === 'turn/start') {
        const turn = { id: String(id), status: 'inProgress' }
        if (++count === 1) send({method:'turn/completed',params:{turn}})
        send({ id, result: {turn} })
        if(count === 2) send({id:'approval',method:'mcpServer/elicitation/request',params:{}})
        global.lastTurn = turn
      }
      if (id === 'approval' && error) send({method:'turn/completed',params:{turn:global.lastTurn}})
    })`
  const client = await connectCodex(process.cwd(), process.execPath, ['-e', mock])
  t.after(() => client.close())
  await client.checkWorkspace()
  await client.dispatch({...task,delivery:true})
  assert.equal(client.busy,false)
  assert.equal(client.endedVersion,task.version)
  client.acknowledgeEnd(randomUUID())
  assert.equal(client.endedVersion,task.version)
  client.acknowledgeEnd(task.version)
  const version = randomUUID()
  await client.dispatch({...task, id:randomUUID(), delivery:true, version})
  for (let i=0; i<100 && client.busy; i++) await new Promise(r=>setTimeout(r,10))
  assert.equal(client.endedVersion,version)
  client.acknowledgeEnd(version)
  assert.equal(client.endedVersion,undefined)
})

const active = {
  input: {...task, delivery:true, roleId:randomUUID()}, projectId,
  active:true, threadId:randomUUID(), turnId:randomUUID(), cwd:process.cwd()
}
function approval(tool_name,tool_params) {
  return {
    threadId:active.threadId,turnId:active.turnId,serverName:'pinbase-memory',mode:'form',
    requestedSchema:{type:'object',properties:{}},
    _meta:{codex_approval_kind:'mcp_tool_call',tool_name,tool_params}
  }
}
test('Start nur für den gewählten Ordner, das Projekt, die Rolle und den laufenden Chat',()=>{
  const args = {project:projectId, role:active.input.roleId, client_session:active.threadId, session_id:randomUUID()}
  const start = approval('memory_session_start',args)
  assert.ok(permitsTaskCall(start,active))
  for (const machine of [hostname(), 'pc:' + hostname()]) {
    assert.ok(permitsTaskCall(approval('memory_session_start',{...args,machine}),active))
  }
  for (const patch of [{project:randomUUID()},{role:randomUUID()},{take_over:'x'},{client_session:'other'},
    {folder:'/other'},{machine:'unconfirmed'},{machine:'pc:unconfirmed'},{machine:null},{role_chat:true},{resume:true}]) {
    assert.equal(permitsTaskCall(approval('memory_session_start',{...args,...patch}),active),false)
  }
  for(const patch of [{serverName:'untrusted'},{turnId:null},{threadId:'other'},{mode:'url'},
    {requestedSchema:{type:'object',properties:{input:{type:'string'}}}},
    {_meta:{...start._meta,codex_sensitive_action:true}},{_meta:{...start._meta,codex_requires_user_input:true}}]){
    assert.equal(permitsTaskCall({...start,...patch},active),false)
  }
  assert.equal(permitsTaskCall(start,undefined),false)
  assert.equal(permitsTaskCall(start,{...active,started:true}),false)
  assert.equal(permitsTaskCall(start,{...active,projectId:randomUUID()}),false)
  assert.equal(permitsTaskCall(start,{...active,input:task}),false)
  assert.equal(permitsTaskCall(approval('memory_note',args),active),false)
})
test('nur die aktuelle Zustellung und keine fremden Aufgaben oder zusätzlichen Nachrichten',()=>{
  const call = (action,extra={},scope=active) => permitsTaskCall(approval('memory_task',{id:task.id,action,...extra}),scope)
  assert.ok(call('claim',{version:task.version}))
  assert.ok(call('finish',{result:'ok'}))
  assert.ok(call('ask',{question:'continue?'}))
  assert.ok(call('read'))
  assert.ok(call('continued',{version:task.version},{...active,input:{...active.input,reply:true}}))
  assert.equal(call('claim',{version:randomUUID()}),false)
  assert.equal(call('claim'),false)
  assert.equal(call('suggest'),false)
  assert.equal(call('read',{id:randomUUID()}),false)
  assert.equal(call('finish',{session_id:randomUUID()}),false)
  assert.equal(call('ask',{take_over:'x'}),false)
})
test('lokale Freigabe gilt pro Aufruf, endet mit dem Turn und gibt keine Shell frei',async t=>{
  const params=approval('memory_task',{id:task.id,action:'claim',version:task.version})
  const mock = `
    const send = x => console.log(JSON.stringify(x))
    const params = ${JSON.stringify(params)}
    const request = id => send({id,method:'mcpServer/elicitation/request',params})
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,result,error}=JSON.parse(line)
      if(method==='initialize')send({id,result:{}})
      if(method==='thread/start')send({id,result:{thread:{id:params.threadId,status:{type:'idle'}}}})
      if(method==='turn/start'){
        send({id,result:{turn:{id:params.turnId,status:'inProgress'}}})
        request('first')
      }
      if(id==='first' && result?.action==='accept' && result._meta===null)
        send({id:'command',method:'item/commandExecution/requestApproval',params})
      if(id==='command' && error){
        send({method:'turn/completed',params:{turn:{id:params.turnId,status:'completed'}}})
        request('after')
      }
      if(id==='after' && error) send({id:900,result:{}})
      if(method==='mcpServerStatus/list')send({id,result:{data:[]}})
      if(id==='after' && !error)process.exit(1)
    })`
  const client=await connectCodex(process.cwd(),process.execPath,['-e',mock],projectId)
  t.after(()=>client.close())
  await client.dispatch(active.input)
  for(let i=0;i<100 && client.busy;i++) await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(client.endedVersion,task.version)
  await client.memoryReady()
  assert.equal(client.offline,false)
})
