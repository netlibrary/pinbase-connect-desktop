import { test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { windowsClaude, claudeClient, delivery, pairing, receive } from './connect.mjs'
import { processes } from './process-tree.mjs'
import { taskPrompt } from './codex-client.mjs'

const projectId = randomUUID()
const token = randomBytes(32).toString('hex')
const local = { projectId, connectionId: randomUUID(), machine: 'demo', folder: '/work/demo', tool: 'codex' }
const task = { id: randomUUID(), version: randomUUID(), projectId, roleId: null, free: true, reply: false }

test('Kopplung ist an den Arbeitsort gebunden', () => {
  const code = pairing(local.connectionId, token)
  assert.match(code, /^[0-9a-f]{20}$/)
  assert.equal(code, pairing(local.connectionId, token))
  assert.notEqual(code, pairing(randomUUID(), token))
})
test('übergibt nur Referenzen und hält Zugang und Freitext aus Prompt und URL heraus', async () => {
  const calls = []
  const client = { busy: false, dispatch: data => calls.push(data) }
  const ok = await receive(client, local, token, async (url, opts) => {
    assert.equal(url, 'https://api.pinbase.app/mcp/computer')
    assert.equal(opts.redirect, 'error')
    assert.deepEqual(JSON.parse(opts.body), { ...local, busy:false })
    return Response.json({ task: {...task, description:'private', folder:'/other', command:'untrusted'} })
  })
  assert.equal(ok, true)
  assert.deepEqual(calls, [{ ...task, delivery:true }])
  const prompt = taskPrompt(calls[0], randomUUID())
  assert.ok(prompt.includes(task.version))
  assert.match(prompt, /Local tools remain subject to existing sandbox permissions and project rules/)
  assert.ok(!prompt.includes(token))
  assert.doesNotMatch(prompt, /private|untrusted|other/)
  assert.throws(() => delivery(task, randomUUID()))
  assert.throws(() => delivery({...task, roleId: 'bad'}, projectId))
  assert.throws(() => delivery({...task, free:false, repo:'invalid\ntext', number:1}, projectId))
  const reply = taskPrompt(delivery({...task,reply:true},projectId),randomUUID())
  assert.match(reply, /action read/)
  assert.doesNotMatch(reply,/For this claim/)
})
test('widerrufen, nicht erreichbar und lokaler Startfehler bleiben unterscheidbar', async () => {
  const client = {busy:false, receiving:[task.id], dispatch: async () => { throw new Error('test') }}
  const state = {...local}
  assert.equal(await receive(client, state, token, async () => new Response(null,{status:401})), false)
  await assert.rejects(receive(client, state, token, async () => new Response(null,{status:503})), /offline/)
  await receive(client, state, token, async () => Response.json({task}))
  assert.equal(state.failed, task.version)
  await receive(client, state, token, async (_,opts) => {
    assert.deepEqual(JSON.parse(opts.body), {...state,busy:false,receiving:[task.id]})
    return Response.json({task:null})
  })
  assert.equal(state.failed, undefined)
})

test('Claude Code bleibt im lokalen Ordner und setzt nur eigene Chats einmal fort', async () => {
  const calls = []
  const client = claudeClient('/work/demo', (cmd, args, opts) => {
    const child = Object.assign(new EventEmitter(), {stdin:new PassThrough()})
    calls.push({cmd,args,opts,child})
    return child
  })
  const followUp = {...task, reply:true, version:randomUUID()}
  await assert.rejects(client.dispatch(followUp), /unavailable/)
  await client.dispatch(task)
  assert.equal(calls[0].cmd,'claude')
  assert.equal(calls[0].opts.cwd,'/work/demo')
  assert.deepEqual(calls[0].args.slice(0,4),['-p','--permission-mode','default','--session-id'])
  assert.match(calls[0].child.stdin.read().toString(), /action claim/)
  assert.equal(client.busy,true)
  await assert.rejects(client.dispatch(followUp), /unavailable/)
  calls[0].child.emit('exit',0)
  assert.deepEqual(client.receiving,[task.id])
  await client.dispatch(followUp)
  assert.deepEqual(calls[1].args.slice(-2), ['--resume', calls[0].args.at(-1)])
  assert.match(calls[1].child.stdin.read().toString(), /action read/)
  calls[1].child.emit('exit',0)
  await assert.rejects(client.dispatch(followUp), /duplicate/)
})

test('Claude for Windows uses stable CLI locations, never the project or a versioned app search', () => {
  const tried=[]
  assert.equal(windowsClaude('C:\\Users\\Me', '.;C:\\bin', file=>{
    tried.push(file)
    return file.startsWith('C:\\bin')
  }), 'C:\\bin\\claude.exe')
  assert.deepEqual(tried,['C:\\Users\\Me\\.local\\bin\\claude.exe','C:\\bin\\claude.exe'])
  assert.throws(()=>windowsClaude('C:\\Users\\Me','.',()=>false),/claude/)
})

test('Stoppen beendet Claude Code samt seinen Befehlen, und derselbe Chat geht weiter', {timeout:60_000}, async t => {
  const calls = [], book = {rows:[], add(run){ this.rows.push(run) }, drop(run){ this.rows = this.rows.filter(r => r !== run) }}
  const code = "const k=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{windowsHide:true});console.log(k.pid);process.stdin.resume();setTimeout(()=>{},60000)"
  const start = () => claudeClient(process.cwd(), (_cmd, args, options) => {
    const child = spawn(process.execPath, ['-e', code], {...options, stdio:['pipe','pipe','ignore']})
    calls.push({args, child, kid:new Promise(ok => child.stdout.once('data', data => ok(Number(String(data)))))})
    return child
  }, {runs:book})
  const client = start(), other = start()
  t.after(() => { for (const {child} of calls) child.kill() })
  const job = {...task, delivery:true}
  await client.dispatch(job)
  await other.dispatch({...job, id:randomUUID()})
  const kids = await Promise.all(calls.map(c => c.kid))
  const running = async () => (await processes()).map(p => p.pid).filter(pid => kids.includes(pid))
  assert.equal(book.rows.length, 2)
  for (const wrong of [randomUUID(), undefined]) assert.equal(client.stop(wrong), false)
  const over = new Promise(resolve => client.onSettled(resolve))
  assert.equal(client.stop(job.version), true)
  assert.equal(client.stop(job.version), false)
  assert.equal(client.busy, true)
  await over
  // Gemeldet wird das Ende erst, wenn auch der Befehl beendet ist. Der andere Ordner arbeitet weiter.
  assert.deepEqual(await running(), [kids[1]])
  assert.deepEqual([client.busy, client.endedVersion, client.endedFailure], [false, job.version, 'AGENT'])
  assert.equal(other.busy, true)
  assert.equal(book.rows.length, 1)
  client.acknowledgeEnd(job.version)
  const next = {...job, version:randomUUID(), reply:true}
  await client.dispatch(next)
  assert.deepEqual(calls[2].args.slice(-2), ['--resume', calls[0].args.at(-1)])
  assert.equal(client.stop(job.version), false)
  for (const [c, version] of [[client, next.version], [other, job.version]]) {
    const ended = new Promise(resolve => c.onSettled(resolve))
    assert.equal(c.stop(version), true)
    await ended
  }
  assert.equal(book.rows.length, 0)
})

test('Pinbase nennt die Zustellung, die enden soll, und ein beendeter Prozess bekommt keinen Auftrag', async () => {
  const stopped = [], bodies = []
  const client = {busy:true, stop:version => stopped.push(version)}
  const answer = body => async (_,options) => { bodies.push(JSON.parse(options.body)); return Response.json(body) }
  await receive(client, {...local}, token, answer({task:null, stop:task.version}))
  for (const stop of [true, null, 'x']) await receive(client, {...local}, token, answer({task:null, stop}))
  assert.deepEqual(stopped, [task.version])
  await receive({busy:false, offline:true, endedVersion:task.version, endedFailure:'AGENT', acknowledgeEnd(){}}, {...local}, token, answer({task:null, stop:task.version}))
  assert.deepEqual([bodies.at(-1).busy, bodies.at(-1).failed], [true, task.version])
})
