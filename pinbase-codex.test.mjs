import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { hostname, tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { processes } from './process-tree.mjs'
import { listen } from './pinbase-codex.mjs'
import { connectCodex, permitsTaskCall, taskPrompt } from './codex-client.mjs'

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

test('ein neuer Chat bekommt seinen Namen, ein fortgesetzter behält ihn', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-name-'))
  const file = join(dir, 'names')
  const mock = `
    const send = x => console.log(JSON.stringify(x))
    const thread = { id: 'thread', status: { type: 'idle' } }
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'thread/name/set') {
        require('node:fs').appendFileSync(${JSON.stringify(file)}, JSON.stringify(params) + '\\n')
        return send({ id, error: { message: 'unknown method' } })
      }
      if (method === 'turn/start') {
        const turn = { id: String(id), status: 'completed' }
        send({ method:'turn/completed', params: { turn } })
        return send({ id, result: { turn } })
      }
      if (id) send({ id, result: method.startsWith('thread/') ? { thread } : { data: [] } })
    })`
  const client = await connectCodex(process.cwd(), process.execPath, ['-e', mock])
  t.after(() => { client.close(); rmSync(dir, { recursive:true, force:true }) })
  const title = 'Pinbase · rulio · Abstimmung'
  // Auch ein Codex, das keine Namen kennt, beginnt den Lauf.
  assert.equal(await client.dispatch({...task, title}), 'thread')
  assert.equal(await client.dispatch({...task, version: randomUUID(), reply: true, title: 'Anders'}), 'thread')
  assert.deepEqual(readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [{ threadId: 'thread', name: title }])
})

test('ein Start, keine Wiederholung und ein weiterer Durchlauf im selben Chat', async t => {
  const mock = `
    const send = x => console.log(JSON.stringify(x))
    const thread = { id: 'thread', status: { type: 'idle' } }
    let started = false, resumed = false
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: {} })
      if (method === 'mcpServerStatus/list') send({ id, result: { data: [] } })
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
      if (method === 'mcpServerStatus/list') send({ id, result: { data: [] } })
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
    threadId:active.threadId,turnId:active.turnId,serverName:'pinbase-agents',mode:'form',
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
  // Mit dem Zugang von Pinbase Desktop sind Rechner und Ordner Pflicht.
  const own = {...active,ownAccess:true}, place = {machine:hostname(),folder:active.cwd}
  assert.ok(permitsTaskCall(approval('memory_session_start',{...args,...place}),own))
  for (const missing of ['machine','folder']) {
    assert.equal(permitsTaskCall(approval('memory_session_start',{...args,...place,[missing]:undefined}),own),false)
  }
  assert.equal(permitsTaskCall(start,undefined),false)
  assert.equal(permitsTaskCall(start,{...active,started:true}),false)
  assert.equal(permitsTaskCall(start,{...active,projectId:randomUUID()}),false)
  assert.equal(permitsTaskCall(start,{...active,input:task}),false)
  assert.equal(permitsTaskCall(approval('memory_note',args),active),false)
})
test('die neuen Namen der beiden Werkzeuge gelten mit denselben Grenzen',()=>{
  const args = {project:projectId, role:active.input.roleId, client_session:active.threadId}
  const claim = {id:task.id,action:'claim',version:task.version}
  assert.ok(permitsTaskCall(approval('session_start',args),active))
  assert.ok(permitsTaskCall(approval('task',claim),active))
  assert.equal(permitsTaskCall(approval('session_start',{...args,project:randomUUID()}),active),false)
  assert.equal(permitsTaskCall(approval('session_start',args),{...active,started:true}),false)
  assert.equal(permitsTaskCall(approval('task',{...claim,version:randomUUID()}),active),false)
  assert.equal(permitsTaskCall({...approval('task',claim),serverName:'pinbase-memory'},active),false)
  for (const name of ['message_send','session_update','rules_load','Task','toString']) {
    assert.equal(permitsTaskCall(approval(name,claim),active),false,name)
  }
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
  for (const [action,extra] of [['read',{}],['finish',{result:'ok'}],['ask',{question:'continue?'}]]) {
    assert.ok(call(action,{...extra,delivery:task.version}))
    assert.equal(call(action,{...extra,delivery:randomUUID()}),false)
    assert.equal(call(action,{...extra,delivery:null}),false)
  }
  assert.equal(call('read',{id:'x'}),false)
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

test('eine Aufgabe für einen anderen Rechner nur mit Ziel und ohne fremde Felder, ihr Stand nur über die Kennung',()=>{
  const call = args => permitsTaskCall(approval('memory_task',args),active)
  const suggest = {action:'suggest',question:'Build the app',subject:'Build',reason:'Needs that computer',computer:'laptop 2'}
  assert.ok(call(suggest))
  assert.ok(call({...suggest,computer:undefined,tool:'codex'}))
  assert.ok(call({...suggest,id:randomUUID()}))
  for (const patch of [{computer:undefined},{computer:' '},{computer:1},{id:task.id},{id:'x'},{options:['a']},{version:task.version},
    {delivery:task.version},{session_id:randomUUID()},{project:projectId}]) {
    const args = Object.fromEntries(Object.entries({...suggest,...patch}).filter(([,v])=>v!==undefined))
    assert.equal(call(args),false,JSON.stringify(patch))
  }
  const read = {action:'read',id:randomUUID()}
  assert.ok(call(read))
  assert.ok(call({...read,session_id:randomUUID()}))
  for (const patch of [{session_id:'x'},{delivery:task.version},{question:'x'},{action:'finish'},{action:'ask'}]) {
    assert.equal(call({...read,...patch}),false,JSON.stringify(patch))
  }
})

test('endet Codex ohne Antwort in Pinbase, zählen seine letzten Worte', async t => {
  const run = async (items, status = 'completed', more = {}) => {
    const turn = {id:active.turnId, status}
    const mock=`
      const send = x => console.log(JSON.stringify(x))
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method}=JSON.parse(line)
        if(method==='initialize')send({id,result:{}})
        if(method==='mcpServerStatus/list')send({id,result:{data:[]}})
        if(method==='thread/start')send({id,result:{thread:{id:${JSON.stringify(active.threadId)},status:{type:'idle'}}}})
        if(method==='turn/start')process.stdout.write([{id,result:{turn:{id:${JSON.stringify(active.turnId)},status:'inProgress'}}},
          ...${JSON.stringify(items.map(item => ({method:'item/completed',params:{threadId:active.threadId,turnId:active.turnId,item}})))},
          {method:'turn/completed',params:{turn:${JSON.stringify(turn)}}}].map(x=>JSON.stringify(x)+'\\n').join(''))
      })`
    const client=await connectCodex(process.cwd(),process.execPath,['-e',mock],projectId)
    t.after(()=>client.close())
    const over = new Promise(resolve => client.onSettled(resolve))
    await client.dispatch({...active.input,...more,version:randomUUID()})
    if(client.busy)await over
    return client.endedReport
  }
  const said = text => ({type:'agentMessage',id:randomUUID(),text})
  const called = (action, more) => ({type:'mcpToolCall',id:randomUUID(),server:'pinbase-agents',tool:'task',status:'completed',arguments:{action},...more})
  assert.deepEqual(await run([said('Ich sehe nach.'),called('claim'),said(' Fertig. ')]),{answer:'Fertig.'})
  assert.deepEqual(await run([called('finish',{status:'failed'}),said('Fertig.')]),{answer:'Fertig.'})
  for (const action of ['finish','ask']) assert.equal(await run([called(action),said('Gesendet')]),undefined)
  assert.equal(await run([said('Halb')],'failed'),undefined)
  assert.equal(await run([said('Ich teste jetzt.'),{type:'commandExecution',id:'c',status:'completed'}]),undefined)
  assert.equal(await run([said('Fertig.')],'completed',{discussion:true}),undefined)
  assert.equal(await run([]),undefined)
})

test('Codex bekommt die Werkzeugnamen, die der Server nennt, und der erste Aufruf gilt auch direkt mit der Antwort auf den Start',async t=>{
  const args = {project:projectId, role:active.input.roleId, client_session:active.threadId}
  const run = async (names, called) => {
    const mock=`
      const send = x => console.log(JSON.stringify(x))
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method,params,result}=JSON.parse(line)
        if(method==='initialize')send({id,result:{}})
        if(method==='mcpServerStatus/list')send({id,result:{data:[{name:'other',tools:{task:{}}},{name:'pinbase-agents',tools:${JSON.stringify(Object.fromEntries(names.map(name=>[name,{}])))}}]}})
        if(method==='thread/start')send({id,result:{thread:{id:${JSON.stringify(active.threadId)},status:{type:'idle'}}}})
        if(method==='turn/start'){
          require('node:fs').writeFileSync('prompt.txt',params.input[0].text)
          process.stdout.write([{id,result:{turn:{id:${JSON.stringify(active.turnId)},status:'inProgress'}}},
            {id:'ask',method:'mcpServer/elicitation/request',params:${JSON.stringify(approval(called,args))}}].map(x=>JSON.stringify(x)+'\\n').join(''))
        }
        if(id==='ask')send({method:'turn/completed',params:{turn:{id:${JSON.stringify(active.turnId)},status:result?.action==='accept'?'completed':'failed'}}})
      })`
    const dir = mkdtempSync(join(tmpdir(),'pinbase-names-'))
    const client=await connectCodex(dir,process.execPath,['-e',mock],projectId)
    t.after(async()=>{ client.close(); await new Promise(r=>setTimeout(r,200)); rmSync(dir,{recursive:true,force:true,maxRetries:5}) })
    const over = new Promise(resolve => client.onSettled(resolve))
    assert.equal(await client.memoryReady(),names.length>0)
    await client.dispatch({...active.input,version:randomUUID()})
    if(client.busy)await over
    assert.equal(client.endedFailure,'UNCONFIRMED',called)
    return readFileSync(join(dir,'prompt.txt'),'utf8')
  }
  const old = await run(['memory_session_start','memory_task','memory_load'],'memory_session_start')
  assert.match(old,/Start or continue memory_session_start .*[^]*call memory_task action claim/)
  assert.doesNotMatch(old,/ (?:session_start|task) (?:with|action)|does not offer/)
  // Beide Namen sind frei: Der Server kann zwischen Nachsehen und Aufruf gewechselt haben.
  const now = await run(['session_start','task','rules_load'],'memory_session_start')
  assert.match(now,/Start or continue session_start .*[^]*call task action claim/)
  assert.doesNotMatch(now,/memory_(?!conflict)/)
  assert.match(await run([],'session_start'),/If Pinbase does not offer session_start and task, use memory_session_start and memory_task instead\./)
})

test('der Auftragstext nennt die Zustellung, trennt Fragen von Rechten und nennt nur Codex den Server',()=>{
  const prompt = taskPrompt(active.input,active.threadId,active.cwd)
  const run = {id:task.id,delivery:task.version}
  assert.ok(prompt.includes(JSON.stringify({action:'claim',id:task.id,version:task.version})))
  for (const action of ['ask','finish']) assert.ok(prompt.includes(JSON.stringify({action,...run})))
  assert.match(prompt,/permission is missing, do not ask/)
  assert.match(prompt,/action suggest/)
  assert.doesNotMatch(prompt,/short verified|Do not send suggestions|mcp__pinbase_agents/)
  assert.match(taskPrompt(active.input,active.threadId,active.cwd,undefined,true),/only the MCP server pinbase-agents \(tools mcp__pinbase_agents\)\./)
  const reply = taskPrompt({...active.input,reply:true},active.threadId,active.cwd)
  assert.ok(reply.includes(JSON.stringify({action:'read',...run})))
  // Ein Start aus dem Browser kennt keine Zustellung.
  assert.ok(!taskPrompt(task,active.threadId,active.cwd).includes('"delivery"'))
})

/** Gestelltes Codex: Der Auftrag startet einen eigenen Prozess, der weiterläuft. interrupt legt fest, was ein Abbruch bewirkt. */
const working = interrupt => `
  const send = x => console.log(JSON.stringify(x))
  const thread = {id:'thread',status:{type:'idle'}}, turn = {id:'turn',status:'inProgress'}
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id,method,params}=JSON.parse(line)
    if(method==='initialize')send({id,result:{}})
    if(method==='mcpServerStatus/list')send({id,result:{data:[]}})
    if(method==='thread/start')send({id,result:{thread}})
    if(method==='turn/start'){
      const kid=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore',windowsHide:true})
      require('node:fs').writeFileSync('kid.txt',String(kid.pid))
      send({id,result:{turn}})
    }
    if(method==='turn/interrupt'){
      require('node:fs').writeFileSync('interrupt.txt',JSON.stringify(params))
      ${interrupt}
    }
  })
  setTimeout(()=>{},60000)`
const ends = "send({id,result:{}});send({method:'turn/completed',params:{turn:{...turn,status:'interrupted'}}})"
async function startWorking(t, interrupt) {
  const dir = mkdtempSync(join(tmpdir(),'pinbase-stop-'))
  const client = await connectCodex(dir,process.execPath,['-e',working(interrupt)],projectId)
  t.after(async () => { client.close(); await new Promise(r=>setTimeout(r,200)); rmSync(dir,{recursive:true,force:true,maxRetries:5}) })
  await client.dispatch(active.input)
  const kid = Number(readFileSync(join(dir,'kid.txt'),'utf8'))
  return {client, dir, runs:async () => (await processes()).some(p => p.pid === kid)}
}

test('Stoppen beendet nur den Lauf mit dieser Zustellung, samt allem, was er gestartet hat',{timeout:60_000},async t=>{
  const one = await startWorking(t,ends), two = await startWorking(t,ends)
  const {client, dir} = one
  for (const wrong of [randomUUID(),undefined,null,'']) assert.equal(client.stop(wrong),false)
  assert.ok(await one.runs())
  const over = new Promise(resolve => client.onSettled(resolve))
  assert.equal(client.stop(task.version),true)
  assert.equal(client.stop(task.version),false)
  assert.equal(client.busy,true)
  assert.equal(client.endedVersion,undefined)
  await assert.rejects(client.dispatch({...active.input,id:randomUUID(),version:randomUUID()}),/busy/)
  await over
  assert.equal(await one.runs(),false)
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'interrupt.txt'),'utf8')),{threadId:'thread',turnId:'turn'})
  assert.deepEqual([client.endedVersion,client.endedFailure,client.busy,client.offline],[task.version,'AGENT',false,true])
  assert.equal(client.stop(task.version),false)
  // Der zweite Ordner arbeitet weiter.
  assert.ok(two.client.busy && await two.runs())
  two.client.stop(task.version)
  await new Promise(resolve => two.client.onSettled(resolve))
})

test('reagiert Codex nicht auf das Stoppen, endet der Prozess nach zehn Sekunden',{timeout:60_000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const real = await startWorking({after:fn => t.after(() => { t.mock.timers.reset(); return fn() })},'')
  const over = new Promise(resolve => real.client.onSettled(resolve))
  real.client.stop(task.version)
  t.mock.timers.tick(9_999)
  assert.equal(real.client.offline,false)
  assert.ok(await real.runs())
  t.mock.timers.tick(1)
  await over
  assert.equal(await real.runs(),false)
  assert.equal(real.client.endedVersion,task.version)
})

test('Schließen mitten im Lauf beendet sofort alles, was er gestartet hat',{timeout:60_000},async t=>{
  const {client, dir, runs} = await startWorking(t,ends)
  const over = new Promise(resolve => client.onSettled(resolve))
  client.close()
  await over
  assert.deepEqual([await runs(),client.busy,client.offline],[false,false,true])
  assert.throws(() => readFileSync(join(dir,'interrupt.txt')),{code:'ENOENT'})
})

test('ein Stopp während des Starts verhindert den Lauf',{timeout:60_000},async t=>{
  const mock=`
    const send = x => console.log(JSON.stringify(x))
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method}=JSON.parse(line)
      if(method==='initialize')send({id,result:{}})
      if(method==='mcpServerStatus/list')send({id,result:{data:[]}})
      if(method==='thread/start')setTimeout(()=>send({id,result:{thread:{id:'thread',status:{type:'idle'}}}}),300)
      if(method==='turn/start')process.exit(3)
    })`
  const client=await connectCodex(process.cwd(),process.execPath,['-e',mock],projectId)
  t.after(()=>client.close())
  const start=client.dispatch(active.input)
  assert.equal(client.stop(randomUUID()),false)
  assert.equal(client.stop(task.version),true)
  await assert.rejects(start,/stopped/)
  for(let i=0;i<300 && client.busy;i++) await new Promise(resolve=>setTimeout(resolve,50))
  assert.equal(client.offline,true)
})

test('abgelehnte Aufrufe von Pinbase gelten nicht als fehlendes Recht am Rechner',async t=>{
  const run = async request => {
    const mock=`
      const send = x => console.log(JSON.stringify(x))
      const turn = {id:${JSON.stringify(active.turnId)},status:'completed'}
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method,error}=JSON.parse(line)
        if(method==='initialize')send({id,result:{}})
        if(method==='mcpServerStatus/list')send({id,result:{data:[]}})
        if(method==='thread/start')send({id,result:{thread:{id:${JSON.stringify(active.threadId)},status:{type:'idle'}}}})
        if(method==='turn/start'){
          // In one piece, so the request is there before anybody could act on the answer.
          process.stdout.write([{id,result:{turn:{...turn,status:'inProgress'}}},{id:'ask',...${JSON.stringify(request)}}].map(x=>JSON.stringify(x)+'\\n').join(''))
        }
        if(id==='ask' && error?.message.includes(${JSON.stringify(request.expect)}))send({method:'turn/completed',params:{turn}})
      })`
    const client=await connectCodex(process.cwd(),process.execPath,['-e',mock],projectId)
    t.after(()=>client.close())
    await client.dispatch(active.input)
    for(let i=0;i<300 && client.busy;i++) await new Promise(resolve=>setTimeout(resolve,50))
    return client.endedFailure
  }
  const params = approval('memory_note',{text:'x'})
  assert.equal(await run({method:'mcpServer/elicitation/request',params,expect:'not available in this delivery'}),'UNCONFIRMED')
  assert.equal(await run({method:'item/commandExecution/requestApproval',params,expect:'Do not ask for it'}),'APPROVAL')
  assert.equal(await run({method:'mcpServer/elicitation/request',params:{...params,serverName:'github'},expect:'action finish'}),'APPROVAL')
})

test('der Zugang geht nur an den Codex-Prozess, ein Namenskonflikt und andere Pinbase-Server werden erkannt',async t=>{
  const servers = {
    'pinbase-agents':{url:'https://api.pinbase.app/mcp'}, 'pinbase-memory':{url:'https://api.pinbase.app/mcp'}, Pinbase:{url:'https://api.pinbase.app/mcp/'}, zwei:{url:'https://api.pinbase.app/mcp',enabled:true},
    aus:{url:'https://api.pinbase.app/mcp',enabled:false}, fremd:{url:'https://example.org/mcp'}, lokal:{command:'node'}, 'mit.punkt':{url:'https://api.pinbase.app/mcp'}
  }
  const mock = warning => `
    const send = x => console.log(JSON.stringify(x))
    ${warning ? `send({method:'configWarning',params:{summary:${JSON.stringify(warning)}}})` : ''}
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line)
      if(method==='initialize')send({id,result:{}})
      if(method==='config/read')send(params.cwd===process.cwd() ? {id,result:{config:{mcp_servers:${JSON.stringify(servers)}}}} : {id,error:{}})
      if(method==='command/exec')send({id,result:{exitCode:process.env.TEST_ACCESS==='geheim' && process.env.PINBASE_REMOTE==='1' ? 0 : 1,stdout:process.cwd()}})
    })`
  const client=await connectCodex(process.cwd(),process.execPath,['-e',mock()],projectId,undefined,{TEST_ACCESS:'geheim'})
  t.after(()=>client.close())
  assert.deepEqual(await client.otherMemory(),['pinbase-memory','Pinbase','zwei'])
  await client.checkWorkspace()
  assert.equal(client.conflict,false)
  assert.equal(process.env.TEST_ACCESS,undefined)
  const warning = 'url is not supported for stdio in mcp_servers.pinbase-agents'
  const clash=await connectCodex(process.cwd(),process.execPath,['-e',mock(warning)],projectId)
  t.after(()=>clash.close())
  assert.equal(clash.conflict,true)
  const other=await connectCodex(process.cwd(),process.execPath,['-e',mock('unknown key in mcp_servers.other')],projectId)
  t.after(()=>other.close())
  assert.equal(other.conflict,false)
  await assert.rejects(connectCodex(process.cwd(),process.execPath,['-e',`console.log(JSON.stringify({method:'configWarning',params:{summary:'${warning}'}}));process.stdout.write('',()=>setTimeout(()=>process.exit(1),200))`]),/memory_conflict/)
})
