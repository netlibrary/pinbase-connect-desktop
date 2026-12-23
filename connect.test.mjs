import { test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { windowsClaude, claudeClient, delivery, pairing, receive } from './connect.mjs'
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
