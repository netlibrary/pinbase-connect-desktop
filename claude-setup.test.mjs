import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { closeSync, linkSync, openSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { claudeSetup, install, inspect, refresh, remove, setMessages } from './claude-setup.mjs'
import { entriesOf } from './hook-foreign.mjs'
import { describe } from './hooks.mjs'
import { formerName, memoryUrl, serverName } from './pinbase.mjs'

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

/** The entry that waits for a call, for this installation. It stands at the opening of a chat and at every input. */
const waitingHook = ({ command, args }) => ({ hooks: [{ type: 'command', command, args: [args[0], '--hook', '--event=wait'],
  asyncRewake: true, timeout: 604800 }] })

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
  assert.equal(changed.hooks.SessionStart.length, 3)
  for (const event of ['SessionStart', 'UserPromptSubmit']) assert.deepEqual(changed.hooks[event].at(-1), waitingHook(mcp))
  assert.equal(changed.hooks.UserPromptSubmit.length, 2)
  // Pinbase shows it as its own one and does not offer to manage it.
  const { command, args } = changed.hooks.UserPromptSubmit[1].hooks[0]
  assert.equal(describe('UserPromptSubmit', null, 'command', command, args).own, 'memory')
  assert.ok(entriesOf({ text: JSON.stringify(changed), hooks: changed.hooks }, 'claude').every(entry => entry.fixed === null))
  for (const [event, at] of [['SessionStart', 1], ['UserPromptSubmit', 0], ['PostToolUse', 0]]) {
    const handler = changed.hooks[event][at].hooks[0]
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

const rules = ['messages_read', 'message_send'].map(tool => `mcp__${serverName}__${tool}`)

test('a setup with the choice allows exactly reading and writing messages, and takes only its own rules along', async t => {
  const { options, hooks, calls, deps } = await start(t)
  const own = { ...settings, permissions: { allow: ['Bash(git status)', rules[0]], deny: ['Read(work)'] } }
  const before = '\uFEFF' + JSON.stringify(own, null, 2).replaceAll('\n', '\r\n')
  await writeFile(hooks, before)
  const chosen = { ...options, messages: true }
  const plan = await inspect(options)
  assert.equal(plan.messages, false)
  await install(chosen, plan.revision, () => {}, new AbortController().signal, deps)
  assert.deepEqual((await json(hooks)).permissions, { allow: ['Bash(git status)', ...rules], deny: ['Read(work)'] })
  assert.match(await read(hooks), /"mcp__pinbase-agents__messages_read",\r\n {6}"mcp__pinbase-agents__message_send"\r\n {4}\]/)
  const active = await inspect(options)
  assert.ok(active.complete && active.messages)
  assert.deepEqual(active.info.rules, [rules[1]])
  assert.equal(await remove(options, active.revision, deps), 'removed')
  assert.deepEqual((await json(hooks)).permissions, own.permissions)
  assert.equal(calls.filter(c => c === 'login').length, 1)
})

test('the choice can be changed later, without a new sign-in and without touching other rules', async t => {
  const { options, hooks, calls, enable, disable } = await start(t)
  await enable()
  const signs = calls.length
  const turn = async on => setMessages(options, (await inspect(options)).seen, on)
  const plain = await read(hooks)
  await turn(true)
  assert.deepEqual((await json(hooks)).permissions, { ...settings.permissions, allow: rules })
  assert.ok((await inspect(options)).messages)
  const full = await read(hooks)
  await turn(true)
  assert.equal(await read(hooks), full)
  await turn(false)
  assert.deepEqual((await json(hooks)).permissions, { ...settings.permissions, allow: [] })
  const off = await inspect(options)
  assert.equal(off.messages, false)
  assert.equal('rules' in off.info, false)
  assert.ok(off.complete)
  // What the user allowed is taken away only if he turns it off here, never with the setup.
  const data = JSON.parse(plain.replace(/^\uFEFF/, ''))
  await save(hooks, { ...data, permissions: { allow: [rules[0], 'Edit', rules[1], rules[0]] } })
  await turn(true)
  assert.equal('rules' in (await inspect(options)).info, false)
  await turn(false)
  assert.deepEqual((await json(hooks)).permissions, { allow: ['Edit'] })
  await save(hooks, { ...data, permissions: { allow: rules } })
  await turn(true)
  await assert.rejects(setMessages(options, 'old', false), /changed/)
  assert.equal(await disable(), 'removed')
  assert.deepEqual((await json(hooks)).permissions, { allow: rules })
  assert.equal(calls.slice(signs).includes('login'), false)
})

test('Claude Code may write its own file while the choice is changed', async t => {
  const { options, hooks, user, enable } = await start(t)
  await enable()
  const before = await inspect(options)
  await save(user, { ...await json(user), numStartups: 2 })
  await setMessages(options, before.seen, true)
  assert.ok((await inspect(options)).messages)
  await setMessages(options, (await inspect(options)).seen, false)
})

test('a change that cannot be written leaves no note behind', { skip: process.platform !== 'win32' }, async t => {
  const { options, hooks, enable } = await start(t)
  await enable()
  const plan = await inspect(options), plain = await read(hooks)
  await chmod(hooks, 0o444)
  await assert.rejects(setMessages(options, plan.seen, true), /EPERM/)
  await chmod(hooks, 0o666)
  assert.equal(await read(hooks), plain)
  assert.equal(await read(plan.manifest.file), plan.manifest.text)
  assert.equal((await inspect(options)).messages, false)
})

test('a rule of the user for the whole server counts as allowed', async t => {
  const { options, hooks } = await start(t)
  for (const [allow, messages] of [[['mcp__' + serverName], true], [[`mcp__${serverName}__*`], true], [['mcp__' + serverName + '-two'], false], [[rules[0]], false]]) {
    await save(hooks, { permissions: { allow } })
    assert.equal((await inspect(options)).messages, messages)
  }
})

test('permissions in an unknown shape are never written, and a setup can still be removed', async t => {
  const { options, hooks, enable, disable, user } = await start(t)
  for (const permissions of ['all', { allow: 'all' }, { allow: null }]) {
    const body = JSON.stringify({ permissions })
    await writeFile(hooks, body)
    await assert.rejects(inspect({ ...options, messages: true }), /damaged/)
    assert.equal(await read(hooks), body)
  }
  await writeFile(hooks, '{"permissions":{"allow":[],"allow":[]}}')
  await assert.rejects(inspect({ ...options, messages: true }), /damaged/)
  await writeFile(hooks, '{"permissions":{"allow":"all"}}')
  await enable()
  await assert.rejects(setMessages(options, (await inspect(options)).seen, true), /damaged/)
  assert.equal((await json(hooks)).permissions.allow, 'all')
  assert.equal(await disable(), 'removed')
  assert.equal(await read(user), original)
})

test('an update never adds the rules on its own', async t => {
  const { root, home, options, hooks, enable } = await start(t)
  await enable()
  const { manifest, info } = await inspect(options)
  await save(manifest.file, { ...info, version: '1.12.1', waiting: undefined })
  await refresh(root, '1.13.0', { home, env: {} })
  assert.deepEqual((await json(hooks)).permissions, settings.permissions)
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

test('the window learns the choice, and only the open review can change it', async t => {
  const { root, home, options, hooks, deps } = await start(t)
  let last
  const desk = claudeSetup(root, e => { last = e }, () => true, { ...deps, profile: { home, env: {} } })
  desk.pair({ anchor: options.anchor, places: [{ id: options.anchor, projectId: options.projects[0] }], claude: { [options.anchor]: 'read' } })
  const turn = async (...step) => { await desk.handle(...step); return [last.state, last.messages] }
  assert.deepEqual(await turn('messages', true), ['changed', undefined])
  assert.deepEqual(await turn('inspect'), ['preview', false])
  assert.deepEqual(await turn('messages', true), ['changed', undefined])
  await turn('inspect')
  assert.deepEqual(await turn('install', true), ['installed', undefined])
  assert.deepEqual((await json(hooks)).permissions.allow, rules)
  assert.deepEqual(await turn('inspect'), ['managed', true])
  assert.deepEqual(await turn('messages', false), ['managed', false])
  assert.deepEqual((await json(hooks)).permissions.allow, [])
  assert.deepEqual(await turn('messages', true), ['managed', true])
  assert.deepEqual(await turn('remove'), ['removed', undefined])
  await turn('inspect')
  // Only a clear yes counts.
  await turn('install', 'true')
  assert.deepEqual((await json(hooks)).permissions.allow, [])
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

const copies = ['mcp-bridge.mjs', 'pinbase.mjs', 'claude-access.mjs', 'pinbase-claude-link.mjs']
const hash = text => createHash('sha256').update(text).digest('hex')
const shipped = async () => Object.fromEntries(await Promise.all(copies.map(async name => [name, await read(new URL(name, import.meta.url))])))
/** An installation whose copies are those of an earlier version. */
const outdated = async t => {
  const env = await start(t)
  await env.enable(undefined, { version: '1.11.0' })
  const { dir, manifest } = await inspect(env.options)
  const old = Object.fromEntries(copies.map(name => [name, '// 1.11.0 ' + name + '\n']))
  for (const name of copies) await writeFile(join(dir, name), old[name])
  const note = await json(manifest.file)
  assert.equal(note.version, '1.11.0')
  note.files = Object.fromEntries(copies.map(name => [name, [hash(old[name])]]))
  await save(manifest.file, note)
  const now = async () => Object.fromEntries(await Promise.all(copies.map(async name => [name, await read(join(dir, name)).catch(() => null)])))
  const profile = async () => [await read(env.user), await read(env.hooks), await read(join(dir, 'access.bin'))]
  return { ...env, dir, file: manifest.file, note, old, now, profile }
}

test('a newer version replaces its own outdated copies and nothing else', async t => {
  const { root, dir, file, note, now, profile, options, calls, disable, user } = await outdated(t)
  const before = await profile(), asked = calls.length, entries = (await readdir(dir)).sort()
  await writeFile(join(dir, 'mine.txt'), 'kept')
  assert.equal(await refresh(root, '1.12.0'), 'updated')
  assert.deepEqual(await now(), await shipped())
  assert.deepEqual(await profile(), before)
  assert.equal(calls.length, asked)
  assert.deepEqual((await readdir(dir)).sort(), [...entries, 'mine.txt'].sort())
  const { version, files, ...rest } = await json(file)
  const { version: _, files: __, ...was } = note
  assert.equal(version, '1.12.0')
  assert.deepEqual(rest, was)
  assert.ok((await inspect(options)).complete)
  // Nothing to do, and an older version that is still around does not bring its copies back.
  assert.equal(await refresh(root, '1.12.0'), undefined)
  const settled = await read(file)
  assert.equal(await refresh(root, '1.9.0'), undefined)
  await writeFile(join(dir, copies[0]), '// from 1.12.0')
  assert.equal(await refresh(root, '1.11.0'), undefined)
  assert.equal(await read(join(dir, copies[0])), '// from 1.12.0')
  assert.equal(await read(file), settled)
  assert.equal(await disable(), 'removed')
  assert.equal(await read(user), original)
})

test('an update gives the entry of an earlier version its present name and leaves everything else as it is', async t => {
  const { root, home, user, hooks, options, disable } = await outdated(t)
  const where = { home, env: {} }
  const now = await read(user), before = now.replace('"' + serverName + '"', '"' + formerName + '"'), other = await read(hooks)
  assert.notEqual(before, now)
  // An earlier setup is still complete and can be removed.
  await writeFile(user, before)
  assert.ok((await inspect(options)).complete)
  // Another profile, an entry the user changed and a second entry with the present name stay.
  assert.equal(await refresh(root, '1.13.0', { home, env: { CLAUDE_CONFIG_DIR: join(home, '.claude') } }), 'updated')
  assert.equal(await read(user), before)
  for (const change of [s => { s[formerName].env = { A: '1' } }, s => { s[serverName] = { command: 'mine' } }]) {
    const data = JSON.parse(before)
    change(data.mcpServers)
    await save(user, data)
    assert.equal(await refresh(root, '1.13.0', where), undefined)
    assert.deepEqual(await json(user), data)
  }
  await writeFile(user, before)
  assert.equal(await refresh(root, '1.13.0', where), 'updated')
  assert.equal(await read(user), now)
  assert.equal(await read(hooks), other)
  assert.equal(await refresh(root, '1.13.0', where), undefined)
  await writeFile(user, before)
  assert.equal(await disable(), 'removed')
  assert.equal(await read(user), original)
})

/** A setup of a version whose hooks did not wait for calls */
const withoutWaiting = async t => {
  const env = await outdated(t)
  const { waiting, ...note } = env.note
  assert.equal(waiting, true)
  await save(env.file, note)
  const all = await json(env.hooks)
  const wait = all.hooks.UserPromptSubmit.pop()
  assert.deepEqual(all.hooks.SessionStart.pop(), wait)
  await save(env.hooks, all)
  return { ...env, where: { home: env.home, env: {} }, all, wait }
}

test('an earlier setup gets the waiting hooks once, together with the copies that know it', async t => {
  const { root, hooks, file, options, where, all, wait, now, disable, user } = await withoutWaiting(t)
  assert.ok((await inspect(options)).complete)
  assert.equal(await refresh(root, '1.13.0', where), 'updated')
  assert.deepEqual(await now(), await shipped())
  const next = structuredClone(all)
  for (const event of ['SessionStart', 'UserPromptSubmit']) next.hooks[event].push(wait)
  assert.deepEqual(await json(hooks), next)
  assert.equal((await json(file)).waiting, true)
  assert.ok((await inspect(options)).complete)
  assert.equal(await refresh(root, '1.13.0', where), undefined)
  // Who removes them does not get them back.
  await save(hooks, all)
  assert.equal(await refresh(root, '1.14.0', where), undefined)
  assert.deepEqual(await json(hooks), all)
  assert.equal(await disable(), 'retained')
  assert.deepEqual((await json(hooks)).hooks, { ...settings.hooks, UserPromptSubmit: [], PostToolUse: [] })
  assert.equal(await read(user), original)
})

test('an earlier setup can be removed as it is, and changed or missing hooks get no waiting one', async t => {
  const { root, hooks, file, where, all, now, disable } = await withoutWaiting(t)
  const changed = structuredClone(all)
  changed.hooks.PostToolUse[0].hooks[0].timeout = 99
  await save(hooks, changed)
  assert.equal(await refresh(root, '1.13.0', where), 'updated')
  assert.deepEqual(await now(), await shipped())
  assert.deepEqual(await json(hooks), changed)
  assert.equal((await json(file)).waiting, undefined)
  await writeFile(hooks, '{')
  assert.equal(await refresh(root, '1.14.0', where), undefined)
  assert.equal(await read(hooks), '{')
  await save(hooks, all)
  assert.equal(await disable(), 'removed')
  assert.deepEqual((await json(hooks)).hooks, { ...settings.hooks, UserPromptSubmit: [], PostToolUse: [] })
})

test('a crash after the waiting hooks were added does not add them again', async t => {
  const { root, hooks, file, where, all, wait } = await withoutWaiting(t)
  for (const event of ['SessionStart', 'UserPromptSubmit']) all.hooks[event].push(wait)
  await save(hooks, all)
  await refresh(root, '1.13.0', where)
  assert.deepEqual(await json(hooks), all)
  assert.equal((await json(file)).waiting, true)
})

test('removing takes along what the hooks have left behind', async t => {
  const { options, enable, disable } = await start(t)
  await enable()
  const { dir } = await inspect(options)
  await mkdir(join(dir, 'sessions'))
  for (const end of ['json', 'wait', 'wake']) await writeFile(join(dir, 'sessions', 'a'.repeat(64) + '.' + end), '{}')
  assert.equal(await disable(), 'removed')
  await assert.rejects(readdir(dir), { code: 'ENOENT' })
})

test('an entry or hook that the user removed does not come back with an update', async t => {
  const { root, user, hooks, now } = await outdated(t)
  await writeFile(user, original)
  await save(hooks, settings)
  assert.equal(await refresh(root, '1.12.0'), 'updated')
  assert.deepEqual(await now(), await shipped())
  assert.equal(await read(user), original)
  assert.deepEqual(await json(hooks), settings)
})

test('the copies of 1.11.0 are known although it did not note them down', async t => {
  const { root, dir, file, note, now } = await outdated(t)
  const released = name => execFileSync('git', ['show', 'v1.11.0:' + name], { cwd: import.meta.dirname, stdio: 'pipe' })
  try { released(copies[0]) } catch { return t.skip('needs the tag v1.11.0') }
  for (const name of copies) await writeFile(join(dir, name), released(name))
  delete note.version
  delete note.files
  await save(file, note)
  assert.equal(await refresh(root, '1.12.0'), 'updated')
  assert.deepEqual(await now(), await shipped())
})

test('one copy that was changed by hand keeps all of them, and the hint comes once for each version', async t => {
  const { root, home, dir, now, old, options, profile, deps, calls } = await outdated(t)
  const before = await profile(), asked = calls.length
  await writeFile(join(dir, 'pinbase.mjs'), '// my own')
  const messages = []
  const desk = version => {
    const setup = claudeSetup(root, e => messages.push(e), () => true, { ...deps, version, profile: { home, env: {} } })
    setup.pair({ anchor: options.anchor, places: [] })
    return setup
  }
  await desk('1.12.0').update()
  assert.deepEqual(messages.splice(0), [{ type: 'claudeEdited' }])
  const again = desk('1.12.0')
  await again.update()
  assert.deepEqual(messages, [])
  await again.handle('inspect')
  assert.equal(messages.splice(0).at(-1).state, 'outdated')
  await desk('1.13.0').update()
  assert.deepEqual(messages.splice(0), [{ type: 'claudeEdited' }])
  assert.deepEqual(await now(), { ...old, 'pinbase.mjs': '// my own' })
  assert.deepEqual(await profile(), before)
  assert.equal(calls.length, asked)
  // Removing still works, and a new setup brings the current copies.
  await again.handle('inspect')
  await again.handle('remove')
  assert.equal(messages.at(-1).state, 'removed')
})

test('missing copies and links are left alone, and a file that is new in this version is added', async t => {
  const { root, dir, file, note, now, old } = await outdated(t)
  await rm(join(dir, 'claude-access.mjs'))
  assert.equal(await refresh(root, '1.12.0'), 'edited')
  assert.deepEqual(await now(), { ...old, 'claude-access.mjs': null })
  const elsewhere = join(root, 'elsewhere.mjs')
  await writeFile(elsewhere, old['claude-access.mjs'])
  linkSync(elsewhere, join(dir, 'claude-access.mjs'))
  assert.equal(await refresh(root, '1.13.0'), 'edited')
  assert.deepEqual(await now(), old)
  await rm(join(dir, 'claude-access.mjs'))
  // The earlier version did not have this file yet.
  note.files['claude-access.mjs'] = []
  await save(file, note)
  assert.equal(await refresh(root, '1.12.0'), 'updated')
  assert.deepEqual(await now(), await shipped())
})

test('without a setup there is nothing to update', async t => {
  const { root, user, hooks } = await start(t)
  assert.equal(await refresh(root, '1.12.0'), undefined)
  assert.deepEqual(await readdir(root), [])
  assert.equal(await read(user), original)
  assert.deepEqual(await json(hooks), settings)
})

test('a copy in use leaves the old ones together, and the next start goes on', { skip: process.platform !== 'win32' }, async t => {
  const { root, dir, now, old } = await outdated(t)
  const open = openSync(join(dir, 'pinbase-claude-link.mjs'), 'r')
  await assert.rejects(refresh(root, '1.12.0'), e => ['EPERM', 'EACCES', 'EBUSY'].includes(e.code))
  closeSync(open)
  assert.deepEqual(await now(), old)
  // The same after a crash in between, even if the next start is already the version after that.
  await writeFile(join(dir, 'mcp-bridge.mjs'), (await shipped())['mcp-bridge.mjs'])
  assert.equal(await refresh(root, '1.13.0'), 'updated')
  assert.deepEqual(await now(), await shipped())
})
