import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { randomUUID } from 'node:crypto'
import { connection, serve, report, workplace } from './pinbase-claude-link.mjs'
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
    prompt: 'PRIVATE_INPUT', transcript_path: 'PRIVATE_INPUT', tool_input: 'PRIVATE_INPUT', ...data }, place, dir, call, now)
  await run('SessionStart')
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
  assert.equal((JSON.stringify(calls) + saved).includes(chat), false)
  assert.equal(saved.includes('hello'), false)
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
