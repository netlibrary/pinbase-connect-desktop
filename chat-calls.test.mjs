import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { callClaude, callCodex, chatCalls, findChat } from './chat-calls.mjs'
import { connectCodex } from './codex-client.mjs'
import { receiver } from './device.mjs'

// The hooks of whoever runs these tests are none of their business.
const home = mkdtempSync(join(tmpdir(), 'pinbase-home-'))
process.env.USERPROFILE = process.env.HOME = home
after(() => rmSync(home, { recursive: true, force: true }))

const text = 'Pinbase · Abstimmung demo: Neue Nachricht für dich. Lies sie mit messages_read.'
const signal = () => new AbortController().signal
const settle = () => new Promise(resolve => setTimeout(resolve, 20))
function area(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pinbase-call-')))
  // A program that has just ended can hold its folder for a moment.
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }))
  const folder = join(base, 'projekt'), sub = join(folder, 'sub')
  const sessions = join(base, 'setups', randomUUID(), 'sessions')
  for (const dir of [sub, sessions]) mkdirSync(dir, { recursive: true })
  let count = 0
  /** What a hook has noted of a chat */
  const save = state => {
    const chat = { id: randomUUID(), client: 'claude', chat: randomUUID(), cwd: folder, process: 4711, ...state }
    writeFileSync(join(sessions, String(++count).padStart(64, '0') + '.json'), JSON.stringify(chat))
    return chat
  }
  const find = (ids, tool = 'claude') => findChat(ids, { tool, folder, folders: [sessions, join(base, 'missing')] })
  return { base, folder, sub, sessions, setups: join(base, 'setups'), save, find }
}

test('a chat is found by the folder it was started in, and not in a folder the user has excluded since', async t => {
  const { base, folder, sub, save, find } = area(t)
  const beside = join(base, 'beside'), prefs = join(home, '.pinbase', 'agents')
  mkdirSync(beside)
  mkdirSync(prefs, { recursive: true })
  t.after(() => rmSync(prefs, { recursive: true, force: true }))
  const ignore = (...paths) => writeFileSync(join(prefs, 'folders.json'), JSON.stringify(paths.map(path => ({ path, choice: 'ignore' }))))
  const moved = [save({ start: folder, cwd: beside }), save({ start: folder, cwd: join(sub, 'gone') }), save({ start: beside, cwd: sub })]
  const all = async () => Promise.all(moved.map(async ({ id }) => !!await find([id])))
  assert.deepEqual(await all(), [true, true, true])
  ignore(sub)
  assert.deepEqual(await all(), [true, false, false])
  const codex = save({ client: 'codex', cwd: sub })
  assert.equal(await find([codex.id], 'codex'), undefined)
  ignore(beside)
  assert.deepEqual(await all(), [false, true, false])
  ignore(base)
  assert.deepEqual(await all(), [false, false, false])
  // Nobody knows what such a file excludes.
  writeFileSync(join(prefs, 'folders.json'), '{')
  await assert.rejects(find([moved[0].id]))
  writeFileSync(join(prefs, 'folders.json'), '{}')
  assert.deepEqual(await all(), [false, false, false])
})

test('only a chat of this agent and this folder is found, the newest session first', async t => {
  const { base, folder, sub, sessions, save, find } = area(t)
  const first = save({ cwd: sub }), second = save({ client: 'claude-code' })
  assert.equal((await find([second.id, first.id])).chat, second.chat)
  assert.equal((await find([randomUUID(), first.id, second.id])).chat, first.chat)
  assert.equal(await find([first.id], 'codex'), undefined)
  const codex = save({ client: 'codex' })
  assert.equal((await find([codex.id], 'codex')).chat, codex.chat)
  const beside = folder + '-2'
  mkdirSync(beside)
  for (const bad of [{ cwd: base }, { cwd: beside }, { cwd: join(folder, 'gone') }, { cwd: undefined }, { client: undefined },
    { chat: '--dangerous' }, { chat: undefined }]) assert.equal(await find([save(bad).id]), undefined)
  // The same session in two files: the one written last counts. A damaged file harms nobody.
  writeFileSync(join(sessions, 'f'.repeat(64) + '.json'), '{')
  const later = save({ id: first.id })
  assert.ok([first.chat, later.chat].includes((await find([first.id])).chat))
  assert.equal(await find([]), undefined)
})

/** Claude Code to look at. end() ends it, say() lets it write a line. */
function claude(t, state, { processes = [], ...options } = {}) {
  const env = area(t)
  env.save(state)
  const starts = [], sent = []
  const launch = (command, args, { cwd, env }) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), pid: 1, kill() { this.emit('exit', null); this.stdout.end() } })
    starts.push({ command, args, cwd, env, child, prompt: () => String(child.stdin.read()),
      say: event => child.stdout.write(JSON.stringify(event) + '\n'), end: code => { child.emit('exit', code); child.stdout.end() } })
    return child
  }
  const call = async more => {
    const chat = await env.find([state.id])
    return callClaude({ chat, folder: env.folder, setups: env.setups, id: randomUUID(), text, signal: signal(), sent: title => sent.push(title ?? null), ...more },
      { list: async () => processes, find: () => 'claude.exe', launch, stop: async () => {}, limit: 600, ...options })
  }
  return { ...env, call, starts, sent, wake: join(env.sessions, '1'.padStart(64, '0') + '.wake') }
}

test('an open chat is woken through its hook, and the line is taken back if nobody reads it', async t => {
  const state = { id: randomUUID() }
  const open = claude(t, state, { processes: [{ pid: 4711, start: 1000 }] })
  const call = open.call()
  while (!existsSync(open.wake)) await settle()
  assert.equal(JSON.parse(readFileSync(open.wake, 'utf8')).text, text)
  unlinkSync(open.wake)
  await call
  assert.deepEqual(open.sent, [null])
  await open.call()
  assert.equal(existsSync(open.wake), false)
  assert.deepEqual([open.sent.length, open.starts.length], [1, 0])
  const stop = new AbortController()
  const stopped = open.call({ signal: stop.signal })
  while (!existsSync(open.wake)) await settle()
  stop.abort()
  await stopped
  assert.equal(existsSync(open.wake), false)
})

test('a chat that another hook has noted as open is not started a second time', async t => {
  const id = randomUUID(), chat = randomUUID(), processes = []
  const twice = claude(t, { id, chat }, { processes })
  // Opened again after the hooks were set up anew. Without an input the new note has no session yet.
  const other = join(twice.setups, randomUUID(), 'sessions')
  mkdirSync(other, { recursive: true })
  writeFileSync(join(other, '2'.padStart(64, '0') + '.json'), JSON.stringify({ client: 'claude', chat, cwd: twice.folder, process: 4712, reload: true }))
  processes.push({ pid: 4712, start: 1000 })
  await twice.call()
  assert.deepEqual([twice.sent, twice.starts.length, existsSync(twice.wake)], [[], 0, false])
  processes.length = 0
  const call = twice.call()
  while (!twice.starts.length) await settle()
  twice.starts[0].end(0)
  await call
})

test('a closed chat goes on with the access of the user, reads only and ends with its answer', async t => {
  const id = randomUUID(), chat = randomUUID()
  // Its number belongs to a later program by now.
  const closed = claude(t, { id, chat }, { processes: [{ pid: 4711, start: Date.now() + 60_000 }] })
  mkdirSync(join(closed.folder, '.claude'))
  writeFileSync(join(closed.folder, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Read(./geheim)'], allow: ['Bash'] } }))
  const call = closed.call()
  while (!closed.starts.length) await settle()
  const [{ command, args, cwd, env, prompt, say, end }] = closed.starts
  const value = name => args[args.indexOf(name) + 1]
  assert.deepEqual([command, cwd, value('--resume'), args.at(-1)], ['claude.exe', closed.folder, chat, chat])
  assert.deepEqual([value('--setting-sources'), value('--permission-mode'), value('--tools')], ['user', 'dontAsk', 'Read,Glob,Grep'])
  const settings = JSON.parse(value('--settings'))
  assert.deepEqual(settings.permissions, { deny: ['Read(./geheim)'], ask: [] })
  assert.ok(settings.allowedMcpServers.some(s => s.serverName === 'pinbase-agents'))
  const allowed = value('--allowedTools').split(',')
  for (const name of ['mcp__pinbase-agents__messages_read', 'mcp__pinbase-memory__message_send', 'mcp__claude_ai_Pinbase__message_send']) assert.ok(allowed.includes(name))
  assert.ok(allowed.every(name => /__message(?:s_read|_send)$/.test(name)))
  assert.deepEqual([args.includes('--mcp-config'), env.PINBASE_DESKTOP_TASK, env.PINBASE_REMOTE], [false, process.env.PINBASE_DESKTOP_TASK, '1'])
  assert.equal(prompt(), text)
  assert.deepEqual(closed.sent, [])
  say({ type: 'system', subtype: 'init' })
  await settle()
  assert.deepEqual(closed.sent, [null])
  end(0)
  await call
})

test('a closed chat keeps what the settings of its own folder forbid and does not start outside the approved one', async t => {
  const id = randomUUID()
  const closed = claude(t, { id })
  const settings = (folder, rule) => {
    mkdirSync(join(folder, '.claude'), { recursive: true })
    writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: [rule] } }))
  }
  settings(closed.folder, 'Read(./a)')
  settings(closed.sub, 'Read(./geheim/**)')
  const state = closed.save({ id, start: closed.sub })
  rmSync(join(closed.sessions, '1'.padStart(64, '0') + '.json'))
  const call = closed.call()
  while (!closed.starts.length) await settle()
  const [{ args, cwd, end }] = closed.starts
  assert.equal(cwd, closed.sub)
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]).permissions, { deny: ['Read(./a)', 'Read(./geheim/**)'], ask: [] })
  end(0)
  await call
  writeFileSync(join(closed.sub, '.claude', 'settings.json'), '{')
  await assert.rejects(closed.call(), /claude_rules/)
  const file = join(closed.sessions, '2'.padStart(64, '0') + '.json')
  writeFileSync(file, JSON.stringify({ ...state, start: closed.base }))
  await closed.call()
  assert.equal(closed.starts.length, 1)
})

test('a closed chat that Claude Code does not know any more or whose session had ended is not reached', async t => {
  const id = randomUUID()
  const missing = claude(t, { id })
  const call = missing.call()
  while (!missing.starts.length) await settle()
  missing.starts[0].say({ type: 'result', is_error: true, errors: ['No conversation found'] })
  missing.starts[0].end(1)
  await call
  assert.deepEqual(missing.sent, [])
  for (const state of [{ expired: true }, { process: undefined }]) {
    const unsure = claude(t, { id, ...state })
    await unsure.call().catch(() => {})
    assert.deepEqual([unsure.sent, unsure.starts.length], [[], 0])
  }
})

test('a chat in Claude Code is started where it began and is called by the name it was given', async t => {
  const id = randomUUID(), chat = randomUUID()
  const named = claude(t, { id, chat }, { processes: [] })
  const project = join(named.base, named.folder.replace(/[^a-z0-9]/gi, '-'))
  mkdirSync(project)
  const transcript = join(project, chat + '.jsonl')
  named.save({ id, chat, cwd: named.sub, transcript })
  // Only the second state counts here: the first one goes.
  rmSync(join(named.sessions, '1'.padStart(64, '0') + '.json'))
  const line = event => JSON.stringify({ ...event, sessionId: chat }) + '\n'
  const title = async (...events) => {
    writeFileSync(transcript, line({ type: 'user', message: { content: '"type":"custom-title" PRIVATE' } }) + events.map(line).join(''))
    const call = named.call()
    const count = named.starts.length
    while (named.starts.length === count) await settle()
    const start = named.starts.at(-1)
    start.say({ type: 'system', subtype: 'init' })
    await settle()
    start.end(0)
    await call
    assert.equal(start.cwd, named.folder)
    return named.sent.pop()
  }
  assert.equal(await title(), null)
  assert.equal(await title({ type: 'ai-title', aiTitle: 'Found' }), 'Found')
  assert.equal(await title({ type: 'custom-title', customTitle: 'Old' }, { type: 'custom-title', customTitle: 'Mine' }, { type: 'ai-title', aiTitle: 'Found' }), 'Mine')
})

/** An app-server that answers like Codex. resume is the answer to thread/resume, work what happens in the turn. */
const codex = ({ resume, log, work = '' }) => `
  const send = x => console.log(JSON.stringify(x))
  const note = x => require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(x) + '\\n')
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params, error } = JSON.parse(line)
    if (error) { note({ error }); return send({ method: 'turn/completed', params: { turn: { id: 'turn', status: 'completed' } } }) }
    if (method === 'command/exec') return send({ id, result: { exitCode: 0, stdout: ${JSON.stringify(process.cwd())} } })
    if (method.startsWith('t')) note({ method, params })
    if (method === 'thread/resume') return send({ id, ...${JSON.stringify(resume)} })
    if (method === 'thread/read') return send({ id, result: { thread: { name: 'Mein Chat' } } })
    if (method === 'turn/start') {
      send({ id, result: { turn: { id: 'turn', status: 'inProgress' } } })
      ${work || "return send({ method: 'turn/completed', params: { turn: { id: 'turn', status: 'completed' } } })"}
    }
    if (id) send({ id, result: {} })
  })`
function codexCall(t, resume, work) {
  const { base, folder } = area(t), log = join(base, 'log')
  const chat = { chat: randomUUID() }, sent = [], queued = []
  const answer = resume({ id: chat.chat, cwd: folder, name: 'Mein Chat', status: { type: 'idle' } })
  const run = callCodex({ chat, folder, text, signal: signal(), sent: name => sent.push(name) }, {
    connect: (cwd, _, args) => connectCodex(cwd, process.execPath, ['-e', codex({ resume: answer, log, work }), ...args]),
    queue: async (...args) => { queued.push(args) } })
  return { run, chat, folder, sent, queued, log: () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) }
}

test('a closed chat in Codex goes on with its own permissions, and a question for more is declined', async t => {
  const call = codexCall(t, thread => ({ result: { thread } }),
    `return send({ id: 'ask', method: 'item/commandExecution/requestApproval', params: { turnId: 'turn' } })`)
  await call.run
  assert.deepEqual([call.sent, call.queued], [['Mein Chat'], []])
  const [resume, turn, answer] = call.log()
  assert.deepEqual(resume.params, { threadId: call.chat.chat, excludeTurns: true })
  assert.deepEqual(turn.params, { threadId: call.chat.chat, input: [{ type: 'text', text }] })
  assert.match(answer.error.message, /Go on without it/)
})

test('an open chat in Codex gets the line in its queue, one that is gone or elsewhere gets nothing', async t => {
  const open = codexCall(t, () => ({ error: { message: 'thread x already has an active writer' } }))
  await open.run
  assert.deepEqual(open.queued.map(q => q.slice(0, 3)), [[open.folder, open.chat.chat, text]])
  assert.deepEqual(open.sent, ['Mein Chat'])
  for (const resume of [() => ({ error: { message: 'no rollout found for thread id x' } }), thread => ({ result: { thread: { ...thread, cwd: tmpdir() } } })]) {
    const gone = codexCall(t, resume)
    await assert.rejects(gone.run, /missing/)
    assert.deepEqual([gone.sent, gone.queued], [[], []])
    assert.equal(gone.log().some(l => l.method === 'turn/start'), false)
  }
})

test('a call runs once, its result stays until Pinbase has heard it, and only a line from Pinbase gets through', async t => {
  const { folder, setups, save } = area(t)
  const state = save()
  const runs = []
  let changes = 0
  const calls = chatCalls({ tool: 'claude', folder, setups, changed: () => { changes++ }, call: async run => {
    runs.push(run)
    run.sent('Mein\n Chat ' + 'x'.repeat(200))
    await new Promise(resolve => { run.over = resolve })
  } })
  const call = { id: randomUUID(), sessions: [state.id], text }
  calls.start(call)
  calls.start({ ...call, id: randomUUID() })
  assert.equal(calls.busy, true)
  while (!runs.length) await settle()
  assert.equal(runs[0].setups, setups)
  const title = ('Mein Chat ' + 'x'.repeat(200)).slice(0, 120)
  assert.deepEqual([calls.called, calls.busy, changes], [{ id: call.id, state: 'SENT', title }, true, 1])
  runs[0].over()
  await settle()
  assert.deepEqual([calls.busy, changes], [false, 2])
  calls.reported(randomUUID())
  assert.ok(calls.called)
  calls.reported(call.id)
  assert.equal(calls.called, undefined)
  // Pinbase has missed the result and asks again.
  calls.start(call)
  assert.deepEqual([calls.called.state, calls.busy, runs.length], ['SENT', false, 1])
  calls.reported(call.id)
  const missing = async more => {
    const id = randomUUID()
    calls.start({ ...call, id, ...more })
    while (calls.busy) await settle()
    assert.deepEqual(calls.called, { id, state: 'MISSING' })
    calls.reported(id)
  }
  await missing({ sessions: [randomUUID()] })
  for (const bad of ['Hallo', text + '\nmore', text + 'x'.repeat(400), undefined]) await missing({ text: bad })
  for (const bad of [undefined, ['x'], Array(21).fill(state.id)]) await missing({ sessions: bad })
  for (const bad of [undefined, 'x', null]) { calls.start({ ...call, id: bad }); assert.equal(calls.called, undefined) }
  assert.equal(runs.length, 1)
  // Without the permission it ends, and nobody hears of it.
  calls.start({ ...call, id: randomUUID() })
  while (runs.length < 2) await settle()
  calls.stop()
  assert.deepEqual([runs[1].signal.aborted, calls.called], [true, undefined])
  runs[1].over()
  await settle()
  assert.equal(calls.busy, false)
})

test('Pinbase hears of the calls with every report, and a called chat keeps its folder busy', async () => {
  const [a, b] = ['a', 'b'].map(() => ({ id: randomUUID(), projectId: randomUUID(), folder: join(process.cwd(), 'a'), grant: randomUUID() }))
  const config = { anchor: a.id, tool: 'codex', taskApprovals: [a.id, b.id], places: [a, b].map(({ grant, ...p }) => p) }
  const asks = [], started = [], woken = new Set(), dispatched = []
  let call = { id: randomUUID(), sessions: [], text }, task, status = 200
  const fakes = new Map()
  const calls = (slot, changed) => {
    const fake = { busy: false, called: undefined, changed, start(c) { started.push([slot.grant, c]); fake.busy = true },
      reported() { fake.called = undefined }, stop() { fake.busy = false } }
    fakes.set(slot.grant, fake)
    return fake
  }
  const device = receiver(config, async () => ({ dispatch: async input => { dispatched.push(input.id) }, close() {} }), async (_, { body }) => {
    const data = JSON.parse(body)
    if (data.device) return Response.json({ enabled: [a, b].map(p => ({ ...p, claude: randomUUID() })) })
    asks.push(data)
    if (status !== 200) return new Response(null, { status })
    const free = data.grant === a.grant && !data.busy && !data.hold
    return Response.json({ ...(free && task ? { task } : {}), ...(data.grant === a.grant ? { call } : {}) })
  }, { declined: () => [], sync() {}, stopping: false }, { calls, wake: grant => woken.add(grant) })
  const poll = async () => { asks.length = 0; await device.poll('test'); return Object.fromEntries(asks.map(r => [r.grant, r])) }
  task = { id: randomUUID(), version: randomUUID(), projectId: a.projectId, roleId: null, free: true, reply: false }
  assert.equal((await poll())[a.grant].calls, true)
  // A task goes first.
  assert.deepEqual([dispatched.length, started.length], [1, 0])
  task = undefined
  await poll()
  assert.deepEqual([started, device.busy], [[[a.grant, call]], true])
  const fake = fakes.get(a.grant)
  fake.called = { id: call.id, state: 'SENT' }
  status = 500
  await poll()
  assert.ok(fake.called)
  status = 200
  const reports = await poll()
  assert.deepEqual([reports[a.grant].busy, reports[a.grant].called, 'called' in reports[b.grant]], [true, { id: call.id, state: 'SENT' }, false])
  assert.equal(reports[b.grant].hold, true)
  assert.deepEqual([fake.called, started.length], [undefined, 1])
  fake.busy = false
  woken.clear()
  fake.changed()
  assert.ok([a.grant, b.grant].every(grant => woken.has(grant)))
  call = undefined
  assert.equal((await poll())[b.grant].hold, undefined)
  assert.equal(device.busy, false)
  // Without the permission a running call ends.
  call = { id: randomUUID(), sessions: [], text }
  await poll()
  assert.equal(fake.busy, true)
  config.taskApprovals = [b.id]
  device.enforce()
  assert.equal(fake.busy, false)
  device.close()
})
