import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { randomUUID } from 'node:crypto'
import { connection, serve, report, waitForCall, workplace } from './pinbase-claude-link.mjs'
import { memoryUrl } from './pinbase.mjs'

const area = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pb-link-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('only approved Claude folders, nested approvals, exclusions and removal take effect on the next call', async t => {
  const dir = await area(t), root = join(dir, 'work'), sub = join(root, 'client')
  const config = join(dir, 'machine.json'), prefs = join(dir, '.pinbase', 'memory')
  const child = join(sub, 'code')
  await mkdir(child, { recursive: true })
  await mkdir(prefs, { recursive: true })
  const anchor = randomUUID(), id = randomUUID(), project = randomUUID()
  const pc = { anchor, tool: 'codex', taskApprovals: [anchor, id], places: [
    { id: anchor, projectId: project, folder: root }, { id, projectId: randomUUID(), folder: sub }
  ] }
  const get = path => workplace(dir, path, dir)
  await writeFile(config, JSON.stringify(pc))
  assert.equal(await get(root), undefined)
  for (const bad of [
    { ...pc, anchor: randomUUID() },
    { ...pc, places: [...pc.places, { ...pc.places[0], folder: dir }] },
    { ...pc, places: [{ ...pc.places[0], folder: parse(root).root }] },
    { ...pc, places: [{ ...pc.places[0], folder: root + '/client/..' }] }
  ]) {
    await writeFile(config, JSON.stringify({ ...bad, claude: { [anchor]: 'edit' } }))
    assert.equal(await get(root), undefined)
  }
  await writeFile(config, JSON.stringify({ ...pc, claude: { [anchor]: 'read' } }))
  assert.deepEqual(await get(root), { project, anchor, folder: root })
  assert.equal(await get(child), undefined)
  assert.equal(await get(dir), undefined)
  await writeFile(config, JSON.stringify({ ...pc, claude: { [anchor]: 'read', [id]: 'edit' } }))
  assert.equal((await get(child)).folder, sub)
  await writeFile(join(prefs, 'folders.json'), JSON.stringify([{ path: root, choice: 'ignore' }]))
  assert.equal(await get(child), undefined)
  // As soon as the new hooks have saved their own choices, only those count.
  const agents = join(dir, '.pinbase', 'agents')
  await mkdir(agents, { recursive: true })
  await writeFile(join(agents, 'folders.json'), '[]')
  assert.equal((await get(child)).folder, sub)
  await writeFile(join(prefs, 'folders.json'), '[]')
  await writeFile(join(agents, 'folders.json'), JSON.stringify([{ path: root, choice: 'ignore' }]))
  assert.equal(await get(child), undefined)
  await writeFile(join(agents, 'folders.json'), '[]')
  await writeFile(config, JSON.stringify(pc))
  assert.equal(await get(child), undefined)
})

test('the first user input gets the rules, resuming uses the same session and posts no text or transcript', async t => {
  const dir = await area(t)
  const place = { anchor: randomUUID(), project: randomUUID(), folder: dir }
  const id = randomUUID(), note = randomUUID(), calls = []
  const call = async (name, args) => {
    calls.push({ name, args })
    if (name === 'preview') return { _meta: { 'pinbase/place': { project: 'demo' } } }
    if (name === 'start') return { content: [{ text: 'Windows project rule' }], _meta: { 'pinbase/session': { id } } }
    if (name === 'update') return { _meta: { 'pinbase/session': { id, inbox: [{ id: note, text: 'hello' }] } } }
    return {}
  }
  const chat = randomUUID()
  const run = (event, data, now) => report({ session_id: chat, hook_event_name: event,
    prompt: 'PRIVATE_INPUT', transcript_path: 'LOCAL_PATH', cwd: join(dir, 'sub'), tool_input: 'PRIVATE_INPUT', ...data }, place, dir, call, now, { program: 4711, start: dir })
  await run('SessionStart')
  // Pinbase hears nothing of it yet, but this computer knows that the chat is open.
  const [opened] = await readdir(join(dir, 'sessions'))
  const local = JSON.parse(await readFile(join(dir, 'sessions', opened), 'utf8'))
  assert.deepEqual([local.chat, local.process, 'id' in local], [chat, 4711, false])
  await run('PostToolUse')
  await run('UserPromptSubmit', { agent_id: 'sub' })
  assert.deepEqual(calls, [])
  const start = await run('UserPromptSubmit')
  assert.match(start, /Windows project rule/)
  assert.ok(start.includes(id))
  const first = calls.at(-1)
  assert.equal(first.args.os, 'windows')
  assert.equal(first.args.project, place.project)
  assert.equal(first.args.folder, dir)
  assert.match(first.args.client_session, /^claude-code:[\da-f]{64}$/)
  assert.equal(await run('UserPromptSubmit'), 'hello')
  assert.equal(await run('UserPromptSubmit'), '')
  assert.equal(calls.at(-1).args.session_id, id)
  const before = calls.length
  await run('PostToolUse')
  assert.equal(calls.length, before)
  await run('PostToolUse', {}, Date.now() + 310000)
  assert.equal(calls.at(-1).args.user_prompt_at, undefined)
  await run('SessionStart', { source: 'resume' })
  await run('UserPromptSubmit')
  assert.equal(calls.at(-1).args.session_id, id)
  assert.equal(calls.at(-1).args.resume, true)
  await run('SessionStart', { source: 'compact' })
  assert.equal(calls.at(-1).args.session_id, id)
  const files = await readdir(join(dir, 'sessions'))
  assert.equal(files.length, 1)
  const saved = await readFile(join(dir, 'sessions', files[0]), 'utf8')
  assert.equal((JSON.stringify(calls) + saved).includes('PRIVATE_INPUT'), false)
  // Only this computer knows which chat it is and where it runs.
  for (const local of [chat, 'LOCAL_PATH', '4711', JSON.stringify(join(dir, 'sub')).slice(1, -1)]) {
    assert.ok(saved.includes(local))
    assert.equal(JSON.stringify(calls).includes(local), false)
  }
  const { client, process, start: startedIn } = JSON.parse(saved)
  assert.deepEqual([client, process, startedIn], ['claude', 4711, dir])
  assert.equal(saved.includes('hello'), false)
})

test('a call keeps the session alive but is no contact of the user', async t => {
  const dir = await area(t)
  const place = { anchor: randomUUID(), project: randomUUID(), folder: dir }
  const id = randomUUID(), calls = []
  const call = async (name, args) => {
    if (name) calls.push({ name, args })
    return name === 'preview' ? { _meta: { 'pinbase/place': { project: 'demo' } } }
      : { content: [{ text: 'rules' }], _meta: { 'pinbase/session': { id } } }
  }
  const chat = randomUUID()
  const run = (prompt, event = 'UserPromptSubmit') =>
    report({ session_id: chat, cwd: dir, hook_event_name: event, prompt }, place, dir, call)
  const machine = ['Pinbase · Abstimmung demo: Neue Nachricht', '<task-notification>\n<summary>', '<cross-session-message from="x">']
  // Nobody has written here yet, so there is nothing to keep alive.
  for (const prompt of machine) await run(prompt)
  assert.deepEqual(calls, [])
  await run('hello')
  assert.ok(calls.at(-1).args.user_prompt_at)
  for (const prompt of machine) {
    await run(prompt)
    assert.deepEqual(calls.at(-1), { name: 'update', args: { session_id: id } })
  }
  // A chat that was opened again for a call gets its rules, still without a word of the user.
  await run('', 'SessionStart')
  assert.match(await run(machine[0]), /rules/)
  assert.deepEqual([calls.at(-1).name, calls.at(-1).args.resume, 'user_prompt_at' in calls.at(-1).args], ['start', true, false])
  await run('Erklär mir Pinbase · kurz')
  assert.ok(calls.at(-1).args.user_prompt_at)
})

test('the folder a chat was started in stays the same, also if Claude Code does not name it', async t => {
  const dir = await area(t)
  const place = { anchor: randomUUID(), project: randomUUID(), folder: dir }, session_id = randomUUID()
  const call = async name => name === 'preview' ? { _meta: { 'pinbase/place': { project: 'demo' } } }
    : { content: [], _meta: { 'pinbase/session': { id: randomUUID() } } }
  for (const folder of ['a', 'b']) {
    await report({ session_id, cwd: join(dir, folder), hook_event_name: 'UserPromptSubmit', prompt: 'hello' }, place, dir, call, Date.now(), { start: undefined })
    const [name] = await readdir(join(dir, 'sessions'))
    const { cwd, start } = JSON.parse(await readFile(join(dir, 'sessions', name), 'utf8'))
    assert.deepEqual([cwd, start], [join(dir, folder), join(dir, 'a')])
  }
})

test('nothing waits any more once the program of the chat has ended', async t => {
  const dir = await area(t), sessions = join(dir, 'sessions')
  const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' })
  const waits = waitForCall({ session_id: randomUUID(), cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'hello' },
    { anchor: randomUUID(), project: randomUUID(), folder: dir }, dir, { pause: 20, program: program.pid })
  while (!(await readdir(sessions).catch(() => [])).some(name => name.endsWith('.wait'))) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(await Promise.race([waits.then(() => 'over'), new Promise(resolve => setTimeout(resolve, 200, 'waits'))]), 'waits')
  program.kill()
  assert.equal(await waits, undefined)
})

test('the waiting hook takes one line, and only the newest one of a chat goes on waiting', async t => {
  const dir = await area(t)
  const place = { anchor: randomUUID(), project: randomUUID(), folder: dir }
  const call = async name => name === 'preview' ? { _meta: { 'pinbase/place': { project: 'demo' } } }
    : { content: [], _meta: { 'pinbase/session': { id: randomUUID() } } }
  const input = { session_id: randomUUID(), cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'hello' }
  const wait = (more, options) => waitForCall({ ...input, ...more }, place, dir, { pause: 5, ...options })
  // A new chat that was only opened is not known to Pinbase yet.
  for (const other of [{ agent_id: 'sub' }, { agent_type: 'subagent' }, { hook_event_name: 'PostToolUse' }, { hook_event_name: 'SessionStart' }]) assert.equal(await wait(other), undefined)
  assert.equal(await waitForCall(input, undefined, dir), undefined)
  await report(input, place, dir, call)
  const sessions = join(dir, 'sessions')
  const file = join(sessions, (await readdir(sessions))[0]).replace(/json$/, 'wake')
  const text = 'Pinbase · Abstimmung demo: Neue Nachricht'
  // Opened again, the chat waits without an input.
  const older = wait({ hook_event_name: 'SessionStart' })
  await new Promise(resolve => setTimeout(resolve, 50))
  const waits = wait()
  assert.equal(await older, undefined)
  await writeFile(file, JSON.stringify({ id: randomUUID(), text }))
  assert.equal(await waits, text)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  // Anything else is no line for a chat. The hook ends with Claude Code.
  await writeFile(file, JSON.stringify({ text: 'rm -rf' }))
  assert.equal(await wait({}, { program: 2 ** 30 }), undefined)
  // Without its own file the setup is gone.
  const last = wait()
  await new Promise(resolve => setTimeout(resolve, 50))
  for (const name of await readdir(sessions)) if (name.endsWith('.wait')) await rm(join(sessions, name))
  assert.equal(await last, undefined)
})

test('every open chat of a folder can be woken, but a chat its program has left cannot', async t => {
  const dir = await area(t), sessions = join(dir, 'sessions')
  const place = { anchor: randomUUID(), project: randomUUID(), folder: dir }
  const text = 'Pinbase · Abstimmung demo: Neue Nachricht'
  const settle = () => new Promise(resolve => setTimeout(resolve, 50))
  const wait = (session_id, prompt, program, hook_event_name = 'UserPromptSubmit') =>
    waitForCall({ session_id, cwd: dir, hook_event_name, prompt }, place, dir, { pause: 5, program })
  const waiting = async () => (await readdir(sessions)).filter(name => name.endsWith('.wait'))
  // Two programs that surely run: this one and the one that started it.
  const mine = process.pid, theirs = process.ppid
  const first = wait(randomUUID(), 'hello', mine)
  await settle()
  const [file] = await waiting()
  // Something in the background of another chat ends, then its user writes.
  const other = randomUUID(), before = wait(other, '<task-notification>\n<summary>', theirs)
  await settle()
  const second = wait(other, 'hello', theirs)
  assert.equal(await before, undefined)
  assert.equal((await waiting()).length, 2)
  await writeFile(join(sessions, file.replace(/wait$/, 'wake')), JSON.stringify({ id: randomUUID(), text }))
  assert.equal(await first, text)
  // After /clear the program has a new chat that Pinbase does not know yet.
  assert.equal(await wait(randomUUID(), undefined, theirs, 'SessionStart'), undefined)
  assert.equal(await second, undefined)
  assert.deepEqual(await waiting(), [file])
})

test('each connection asks once what the server calls its tools and prefers the new names', async () => {
  for (const [offered, expected] of [
    [['memory_briefing', 'memory_session_start', 'memory_session_update'], ['memory_briefing', 'memory_session_update', 'memory_session_start']],
    [['project_preview', 'session_start', 'session_update', 'memory_note'], ['project_preview', 'session_update', 'session_start']],
    [['memory_briefing', 'project_preview', 'session_update', 'session_start', 'memory_session_start'], ['project_preview', 'session_update', 'session_start']]
  ]) {
    const called = []
    const { call } = connection(async () => 'key', async (_url, opts) => {
      const { id, method, params } = JSON.parse(opts.body)
      called.push(method === 'tools/call' ? params.name : method)
      return Response.json({ id, jsonrpc: '2.0', result: method === 'tools/list' ? { tools: offered.map(name => ({ name })) } : {} })
    })
    await call()
    for (const kind of ['preview', 'update', 'start']) await call(kind, {})
    assert.deepEqual(called, ['initialize', 'tools/list', ...expected])
  }
  const { call } = connection(async () => 'key', async (_url, opts) =>
    Response.json({ id: JSON.parse(opts.body).id, jsonrpc: '2.0', result: { tools: [] } }))
  await assert.rejects(call('start', {}), /reply/)
})

test('no approved folder means an empty tool list without any connection', async () => {
  const rows = []
  const messages = ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']
    .map((method, i) => JSON.stringify({ jsonrpc: '2.0', id: i === 1 ? undefined : i, method, params: { protocolVersion: '2025-06-18' } }))
  await serve(messages, item => rows.push(item), async () => undefined)
  assert.equal(rows[0].result.protocolVersion, '2025-06-18')
  assert.deepEqual(rows[1].result.tools, [])
  assert.equal(rows[2].error.code, -32603)
})

test('access and session headers go to the MCP endpoint only, errors never contain local details', async () => {
  const rows = [], credentials = ['first', 'second']
  const client = connection(async () => credentials.shift(), async (url, opts) => {
    assert.equal(url, memoryUrl)
    assert.equal(opts.redirect, 'error')
    const msg = JSON.parse(opts.body)
    if (msg.id === 1) {
      assert.equal(opts.headers.authorization, 'Bearer first')
      return Response.json({ id: 1, jsonrpc: '2.0', result: {} }, { headers: { 'mcp-session-id': 'session' } })
    }
    assert.equal(opts.headers['mcp-session-id'], 'session')
    assert.equal(opts.headers.authorization, 'Bearer second')
    throw Error('private')
  })
  await serve(['initialize', 'tools/list'].map((method, i) => JSON.stringify({ method, id: i + 1, jsonrpc: '2.0' })),
    value => rows.push(value), async () => client)
  assert.deepEqual(rows[0].result, {})
  assert.equal(rows[1].error.code, -32603)
  assert.doesNotMatch(JSON.stringify(rows), /first|second|private/)
})
