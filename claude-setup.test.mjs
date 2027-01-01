import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { claudeSetup, install, inspect, remove } from './claude-setup.mjs'
import { describe } from './hooks.mjs'
import { memoryUrl, serverName } from './pinbase.mjs'

const original = '{"color": "a", "mcpServers": {"other": {"command":"kept"}}, "projects": {}}\r\n'
const settings = { permissions: { deny: ['Read(work)'] }, hooks: { SessionStart: [
  { matcher: 'startup', hooks: [{ type: 'command', command: 'untouched' }] }
] } }
const access = 'pbo_' + 'X'.repeat(43)
const read = file => readFile(file, 'utf8')
const json = async file => JSON.parse((await read(file)).replace(/^\uFEFF/, ''))
const save = (path, data) => writeFile(path, JSON.stringify(data))
const start = async t => {
  const home = await mkdtemp(join(tmpdir(), 'Claude profile '))
  t.after(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'Desktop'), claude = join(home, '.claude')
  const user = join(home, '.claude.json'), hooks = join(claude, 'settings.json')
  await mkdir(root)
  await mkdir(claude)
  await writeFile(user, original)
  await writeFile(hooks, '\uFEFF' + JSON.stringify(settings, null, 2).replaceAll('\n', '\r\n'))
  const options = { root, home, env: {}, anchor: randomUUID(), projects: [randomUUID()] }
  const signal = new AbortController().signal
  const calls = []
  const deps = {
    seal: async (s, back) => back ? Buffer.from(s, 'base64').toString() : Buffer.from(s).toString('base64'),
    login: async () => {
      calls.push('login')
      return { access, client: 'pbmc_' + randomUUID(), refresh: 'pbr_' + 'F'.repeat(43), until: Date.now() + 300000 }
    },
    fetcher: async (url, opts) => {
      if (url === memoryUrl + '/oauth/revoke') {
        calls.push('revoke')
        return new Response()
      }
      assert.equal(url, memoryUrl)
      const { id, method, params } = JSON.parse(opts.body)
      calls.push(method === 'tools/call' ? params.name : method)
      if (method === 'tools/list') return Response.json({ jsonrpc: '2.0', id, result: { tools: [{ name: 'project_preview' }] } })
      if (method === 'tools/call') assert.deepEqual(params.arguments, { project: options.projects[0] })
      return Response.json({ jsonrpc: '2.0', id, result: { _meta: { 'pinbase/place': { project: 'demo' } } } })
    }
  }
  const enable = async (version, override) =>
    install(options, version ?? (await inspect(options)).revision, () => {}, signal, { ...deps, ...override })
  const disable = async () => remove(options, (await inspect(options)).revision, deps)
  return { root, home, user, hooks, options, calls, deps, enable, disable }
}

test('one setup, no duplicates, preserves permissions, other hooks, MCP entries, BOM and later changes', async t => {
  const { options, calls, user, hooks, enable, disable } = await start(t)
  const plan = await inspect(options)
  assert.equal(plan.installed, false)
  assert.deepEqual(calls, [])
  assert.equal(await read(user), original)
  assert.equal(await enable(plan.revision), 'installed')
  assert.equal(await enable(), 'installed')
  assert.deepEqual(calls, ['login', 'initialize', 'tools/list', 'project_preview'])
  const active = await inspect(options)
  assert.ok(active.complete)
  assert.equal((await read(hooks))[0], '\uFEFF')
  const changed = await json(hooks)
  const mcp = (await json(user)).mcpServers[serverName]
  assert.equal(mcp.args[1], '--stdio')
  assert.equal(mcp.command, process.execPath)
  assert.match(mcp.args[0], /pinbase-claude-link\.mjs$/)
  assert.ok((await readdir(active.dir)).includes('pinbase-claude-link.mjs'))
  for (const file of [user, hooks, active.manifest.file]) {
    assert.ok(!(await read(file)).includes(access))
    assert.ok(!(await read(file)).includes('pbr_'))
  }
  assert.equal(changed.hooks.SessionStart.length, 2)
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PostToolUse']) {
    const handler = changed.hooks[event].at(-1).hooks[0]
    assert.deepEqual(handler.args, [mcp.args[0], '--hook'])
    assert.equal(handler.command, mcp.command)
    assert.equal(!!handler.async, event === 'PostToolUse')
    assert.equal(describe(event, null, handler.type, handler.command, handler.args).own, 'memory')
  }
  assert.deepEqual(changed.permissions, settings.permissions)
  changed.after = true
  await save(hooks, changed)
  assert.equal(await disable(), 'removed')
  assert.equal(await disable(), 'removed')
  assert.equal(await read(user), original)
  assert.equal((await json(hooks)).after, true)
  assert.deepEqual((await json(hooks)).hooks.SessionStart, settings.hooks.SessionStart)
  assert.equal(calls.filter(c => c === 'revoke').length, 1)
  assert.equal((await inspect(options)).installed, false)
})

test('existing access, broken settings, disabled or manual hooks are not changed', async t => {
  const { calls, user, hooks, enable } = await start(t)
  for (const mcpServers of [{ [serverName]: {} }, { misc: { url: memoryUrl } }, { manual: { command: 'node', args: ['pinbase-memory-hook.mjs'] } },
    { 'pinbase-agents': {} }, { own: { command: 'node', args: ['C:/Users/a/.pinbase/agents/pinbase-agents-hook.mjs', '--stdio'] } }]) {
    await save(user, { mcpServers })
    await assert.rejects(enable(), /conflict/)
    assert.deepEqual((await json(user)).mcpServers, mcpServers)
    const projects = { demo: { mcpServers } }
    await save(user, { projects })
    await assert.rejects(enable(), /conflict/)
    assert.deepEqual((await json(user)).projects, projects)
  }
  await writeFile(user, original)
  for (const [body, reason] of [
    ['{"disableAllHooks":true}', /disabled/], ['{"hooks":{"SessionStart":45}}', /damaged/],
    ['{"hooks":{},"hooks":{}}', /damaged/], ['{', /damaged/],
    ['{"hooks":{"PostToolUse":[{"hooks":[{"command":"node pinbase-memory-hook.mjs"}]}]}}', /conflict/],
    ['{"hooks":{"SessionStart":[{"hooks":[{"command":"node.exe","args":["C:/a/pinbase-agents-hook.mjs"]}]}]}}', /conflict/]
  ]) {
    await writeFile(hooks, body)
    await assert.rejects(enable(), reason)
    assert.equal(await read(hooks), body)
  }
  assert.deepEqual(calls, [])
})

test('a concurrent edit cancels the setup before login or revokes the just issued access', async t => {
  const { options, calls, hooks, user, deps, enable } = await start(t)
  const plan = await inspect(options)
  await save(hooks, { after: 1 })
  await assert.rejects(enable(plan.revision), /changed/)
  assert.deepEqual(calls, [])
  await assert.rejects(enable(undefined, { login: async () => {
    await save(hooks, { after: 2 })
    return deps.login()
  } }), /changed/)
  assert.equal(calls.at(-1), 'revoke')
  assert.deepEqual(await json(hooks), { after: 2 })
  assert.equal(await read(user), original)
  assert.equal((await inspect(options)).installed, false)
})

test('if the second write fails, undo only the matching MCP change and revoke access', async t => {
  const { options, hooks, user, deps, enable, calls } = await start(t)
  await assert.rejects(enable(undefined, { seal: async (s, back) => {
    if (!back) await save(hooks, { keep: 'external' })
    return deps.seal(s, back)
  } }), /changed/)
  assert.equal(await read(user), original)
  assert.deepEqual(await json(hooks), { keep: 'external' })
  assert.equal(calls.at(-1), 'revoke')
  assert.equal((await inspect(options)).installed, false)
})

test('remove preserves entries changed by the user and works with a separate Claude profile', async t => {
  const { options, home, user, hooks, enable, disable } = await start(t)
  const dir = join(home, 'Claude Work')
  options.env.CLAUDE_CONFIG_DIR = dir
  await mkdir(dir)
  await enable()
  const file = join(dir, '.claude.json')
  const config = await json(file)
  config.mcpServers[serverName].args = ['handwritten.mjs']
  await save(file, config)
  assert.equal(await disable(), 'retained')
  assert.deepEqual(await json(file), config)
  assert.equal(await read(user), original)
  assert.deepEqual(await json(hooks), settings)
})

test('a missing project grant is reported without adding a server or starting a session', async t => {
  const { enable, user, deps, calls } = await start(t)
  await assert.rejects(enable(undefined, { fetcher: async (url, opts) => {
    if (url === memoryUrl && JSON.parse(opts.body).method === 'tools/call')
      return Response.json({ jsonrpc: '2.0', id: JSON.parse(opts.body).id, result: { isError: true } })
    return deps.fetcher(url, opts)
  } }), /project/)
  assert.equal(await read(user), original)
  assert.equal(calls.at(-1), 'revoke')
})

test('only the local review can start setup or removal, and a change to the folder grant invalidates it', async t => {
  const { root, home, options, user, deps, calls } = await start(t)
  let state, ready = false
  const desk = claudeSetup(root, e => { state = e.state }, () => ready, { ...deps, profile: { home, env: {} } })
  const config = { anchor: options.anchor, places: [{ id: options.anchor, projectId: options.projects[0] }], claude: {} }
  desk.pair(config)
  await desk.handle('install')
  assert.equal(state, 'changed')
  await desk.handle('inspect')
  assert.equal(state, 'missing')
  ready = true
  await desk.handle('inspect')
  assert.equal(state, 'preview')
  config.claude[config.anchor] = 'read'
  await desk.handle('install')
  assert.equal(state, 'changed')
  assert.equal(await read(user), original)
  assert.deepEqual(calls, [])
  await desk.handle('inspect')
  await desk.handle('install')
  assert.equal(state, 'installed')
  await desk.handle('remove')
  assert.equal(state, 'changed')
  ready = false
  await desk.handle('inspect')
  assert.equal(state, 'managed')
  await desk.handle('remove')
  assert.equal(state, 'removed')
  assert.equal(await read(user), original)
  assert.equal(config.claude[config.anchor], 'read')
})

test('closing the review cancels a pending login and prevents a second start', async t => {
  const { root, home, options, user, deps } = await start(t)
  let started, count = 0
  const opened = new Promise(resolve => { started = resolve })
  const messages = []
  const desk = claudeSetup(root, e => messages.push(e), () => true, {
    ...deps, profile: { home, env: {} },
    login: async (open, signal) => {
      count++
      open('consent')
      started()
      return new Promise((ok, reject) => signal.addEventListener('abort', () => reject(Error('private'))))
    }
  })
  desk.pair({ anchor: options.anchor, places: [] })
  await desk.handle('inspect')
  const first = desk.handle('install')
  await opened
  await desk.handle('install')
  desk.cancel()
  await first
  assert.equal(count, 1)
  assert.equal(messages.at(-1).state, 'cancelled')
  assert.equal(messages.some(m => JSON.stringify(m).includes('private')), false)
  assert.equal(await read(user), original)
})

test('opening setup again while a cancelled login exits still displays a fresh review', async t => {
  const { root, home, options, user, deps } = await start(t)
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const opened = new Promise(resolve => { started = resolve })
  const messages = []
  const desk = claudeSetup(root, e => messages.push(e.state), () => true, {
    ...deps, profile: { home, env: {} }, login: async () => {
      started()
      await gate
      throw Error('cancelled')
    }
  })
  desk.pair({ anchor: options.anchor, places: [] })
  await desk.handle('inspect')
  const first = desk.handle('install')
  await opened
  await desk.handle('cancel')
  await desk.handle('inspect')
  release()
  await first
  assert.deepEqual(messages, ['preview', 'preview'])
  assert.equal(await read(user), original)
})

test('missing helper file is an incomplete install and removable without a new grant', async t => {
  const { options, calls, enable, disable, user } = await start(t)
  await enable()
  await rm(join((await inspect(options)).dir, 'pinbase-claude-link.mjs'))
  assert.equal((await inspect(options)).complete, false)
  await assert.rejects(enable(), /partial/)
  assert.equal(await disable(), 'retained')
  assert.equal(await read(user), original)
  assert.equal(calls.filter(c => c === 'login').length, 1)
})

test('revocation errors are visible even when the local access was removed', async t => {
  const { options, deps, enable, user } = await start(t)
  await enable()
  const plan = await inspect(options)
  const result = await remove(options, plan.revision, { ...deps, fetcher: async () => new Response(null, { status: 503 }) })
  assert.equal(result, 'revoke')
  assert.equal(await read(user), original)
  await assert.rejects(read(join(plan.dir, 'access.bin')), { code: 'ENOENT' })
})
