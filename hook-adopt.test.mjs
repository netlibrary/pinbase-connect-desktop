import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guardCode, runCode } from './hook-guard.mjs'
import { keptHooks } from './hook-kept.mjs'
import { hookOrders } from './hook-orders.mjs'
import { describe, hookView, shorten } from './hooks.mjs'

// Hooks that do not come from Pinbase, from the hook file through the list to the order and back.
// The user's text is the only copy, so every step may end in a crash.

const day = 24 * 3600_000
/** Stands for the encryption of Windows, without its half second */
const fake = async (value, open) => (open ? Buffer.from(value, 'base64').toString() : Buffer.from(value).toString('base64'))
const A = { type: 'command', command: 'node', args: ['C:/w/check.mjs', '--token', 'SECRET1'], timeout: 20 }
const B = { type: 'command', command: 'node C:/w/other.mjs SECRET2' }
const C = { type: 'command', command: 'python C:/w/third.py' }
const H = { type: 'http', url: 'https://x.test/?key=SECRET3', headers: { Authorization: 'Bearer SECRET4' } }
const lower = s => s[0].toLowerCase() + s.slice(1)

/** What the app-server of Codex answers for a hook file. A line for Windows wins. */
function codexList(home) {
  const file = join(home, 'x', 'hooks.json')
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).hooks ?? {} : {}
  const hooks = Object.entries(saved).flatMap(([event, groups]) => groups.flatMap((g, i) => g.hooks.map((h, n) => ({
    key: `${file}:${event.replace(/(?!^)[A-Z]/g, '_$&').toLowerCase()}:${i}:${n}`, eventName: lower(event), handlerType: h.type, command: h.commandWindows ?? h.command ?? null,
    matcher: g.matcher ?? null, sourcePath: file, source: 'user', enabled: true, trustStatus: 'trusted'
  }))))
  return [{ cwd: join(home, 'x'), hooks, errors: [], warnings: [] }]
}

function desk(t, more = {}) {
  const top = more.top ?? mkdtempSync(join(tmpdir(), 'pinbase-adopt-'))
  if (!more.top) t.after(() => rmSync(top, { recursive: true, force: true, maxRetries: 5 }))
  const home = join(top, 'home')
  for (const dir of ['', 'c', 'x', 'd']) mkdirSync(join(home, dir), { recursive: true })
  const files = { claude: join(home, 'c', 'settings.json'), codex: join(home, 'x', 'hooks.json') }
  const data = { own: join(home, 'd', 'own-hooks.json'), kept: join(home, 'd', 'kept-hooks.json') }
  const p = {
    top, home, files, data, events: [], reports: [], posts: [], errors: [], orders: more.orders ?? [], now: more.now ?? Date.parse('2026-09-28T10:00:00Z'), online: true, lose: false,
    foreign: true, token: more.token ?? 'one', protect: more.protect ?? fake,
    async fetch(url, { body }) {
      const { hooksReport, hookOrder: m } = JSON.parse(body)
      const reply = accepted => ({ ok: true, json: async () => ({ accepted }) })
      if (!p.online) throw Error('offline')
      if (hooksReport) {
        p.reports.push(hooksReport)
        return reply(true)
      }
      p.posts.push(m)
      await p.onPost?.(m)
      const o = p.orders.find(x => x.id === m.id)
      if (!o) return reply(false)
      if (m.step === 'begin') {
        if (o.state === 'waiting') o.state = 'running'
        if (p.lose) {
          p.lose = false
          throw Error('offline')
        }
        return reply(o.state === 'running')
      }
      Object.assign(o, { state: 'closed', step: m.step, results: m.results, reason: m.reason })
      return reply(true)
    },
    async start() {
      p.view?.close()
      p.kept = keptHooks({ file: data.kept, protect: (...a) => p.protect(...a), now: () => p.now })
      p.view = hookView({ anchor: 'x', places: [] }, join(home, 'd', 'hooks.json'), p.token, e => p.events.push(e), {
        fetch: p.fetch, kept: p.kept, home, env: { CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x') }, now: () => p.now, list: async () => codexList(home)
      })
      await p.view.load()
    },
    /** Waits until everything that was asked for so far is done */
    quiet: () => p.view.answer({ action: 'keptDrop', id: 'nothing' }),
    async beat() {
      p.now += 61_000
      await p.view.ready()
      p.view.offer(structuredClone(p.orders.filter(o => o.state !== 'closed')), p.view.accept, true, p.foreign)
      await p.view.sync()
      await p.quiet()
    },
    order(action, tool, extra = {}) {
      const o = { id: randomUUID(), hook: extra.hook ?? randomUUID(), action, state: 'waiting', tools: [tool], ...(extra.entry ? { entry: extra.entry } : {}) }
      p.orders.push(o)
      return o
    },
    ask: id => p.events.findLast(e => e.type === 'hook' && e.id === id),
    allow: o => p.view.answer({ action: 'hookAllow', id: o.id, hash: p.ask(o.id).hash }),
    /** An order through to its end, with the yes if it asks */
    async run(action, tool, extra) {
      const o = p.order(action, tool, extra)
      await p.beat()
      const ask = p.ask(o.id)
      if (ask?.state === 'ask') await p.allow(o)
      await p.beat()
      assert.equal(o.state, 'closed', action)
      return { ...o, asked: !!ask, ok: o.results?.[0].ok === true, why: o.results?.[0].reason ?? null }
    },
    write: (tool, hooks, rest = {}) => writeFileSync(files[tool], JSON.stringify({ ...rest, hooks }, null, 2)),
    text: tool => readFileSync(files[tool], 'utf8'),
    read: tool => JSON.parse(p.text(tool)).hooks,
    record: () => JSON.parse(readFileSync(data.own, 'utf8')),
    stored: () => (existsSync(data.kept) ? JSON.parse(readFileSync(data.kept, 'utf8')).items : []),
    async report() {
      await p.beat()
      return p.reports.at(-1)
    },
    entry: async (tool, name) => (await p.report()).hooks.find(h => h.tool === tool && (h.file ?? h.program ?? h.kind) === name),
    /** The user clicks "In Pinbase verwalten" */
    async adopt(tool, name) {
      const o = await p.run('adopt', tool, { entry: (await p.entry(tool, name)).id })
      assert.deepEqual([o.ok, o.asked], [true, false])
      return o.hook
    },
    state: async hook => (await p.report()).managed.find(m => m.hook === hook)?.tools[0].state,
    window: () => p.events.findLast(e => e.type === 'hooksKept')?.items ?? []
  }
  return p
}
async function ready(t, hooks = { Stop: [{ hooks: [B] }, { matcher: 'x', hooks: [A] }, { hooks: [C] }] }, more) {
  const p = desk(t, more)
  for (const tool of ['claude', 'codex']) p.write(tool, hooks, tool === 'claude' ? { env: { K: 'SECRET5' } } : {})
  await p.start()
  await p.view.set({ show: true, accept: true })
  await p.beat()
  return p
}
const tools = ['claude', 'codex']

test('Adopting asks nothing, writes nothing into the hook file and shows what the list already showed', async t => {
  const p = await ready(t)
  const before = tools.map(p.text)
  for (const tool of tools) {
    const hook = await p.adopt(tool, tool === 'claude' ? 'check.mjs' : 'other.mjs')
    const report = await p.report()
    const claude = tool === 'claude'
    assert.deepEqual(report.managed.find(m => m.hook === hook), {
      hook, recipe: 'adopted', moments: [], filter: 'any', rules: null, version: null, event: 'Stop', matcher: claude ? 'x' : null, kind: 'command',
      program: 'node', file: claude ? 'check.mjs' : 'other.mjs', more: true, keep: null, mark: null, tools: [{ tool, state: 'on', records: false, diff: null, limits: [] }]
    })
    assert.deepEqual(report.hooks.filter(h => h.hook === hook).map(h => [h.tool, h.fixed]), [[tool, null]])
    assert.deepEqual([report.foreign, report.kept], [true, []])
  }
  assert.deepEqual(tools.map(p.text), before)
  assert.ok(p.events.every(e => e.type !== 'hook'))
  assert.deepEqual(p.stored(), [])
  await p.start()
  assert.deepEqual((await p.report()).managed.map(m => m.tools[0].state), ['on', 'on'])
})

test('Off after a yes, on without one: the old file, byte for byte', async t => {
  const p = await ready(t)
  for (const tool of tools) {
    const before = p.text(tool)
    const hook = await p.adopt(tool, 'other.mjs')
    const o = p.order('off', tool, { hook })
    await p.beat()
    const ask = p.ask(o.id)
    assert.deepEqual([ask.state, ask.foreign, ask.local, ask.name, ask.targets.length], ['ask', true, false, 'other.mjs', 1])
    // The whole entry, with its arguments. It stays on this computer.
    assert.deepEqual(JSON.parse(ask.targets[0].entry), { Stop: [{ hooks: [B] }] })
    assert.deepEqual([ask.targets[0].on, ask.targets[0].off, ask.targets[0].moved], [true, true, false])
    assert.equal(p.text(tool), before)
    await p.allow(o)
    assert.deepEqual([o.results, p.ask(o.id).state], [[{ tool, ok: true }], 'done'])
    assert.deepEqual(p.read(tool).Stop.map(g => g.hooks.length), tool === 'codex' ? [0, 1, 1] : [1, 1])
    assert.deepEqual([await p.state(hook), p.stored().at(-1).until], ['off', null])
    assert.ok(p.window().some(i => i.id === hook && i.off && i.readable && i.name === 'other.mjs'))
    assert.deepEqual((await p.report()).kept, [])
    await p.start()
    const on = await p.run('on', tool, { hook })
    assert.deepEqual([on.ok, on.asked], [true, false])
    assert.equal(p.text(tool), before)
    assert.deepEqual([await p.state(hook), p.window().some(i => i.id === hook)], ['on', false])
    // From now on it is only a copy.
    assert.ok(Math.abs(Date.parse(p.stored().at(-1).until) - p.now - 30 * day) < 10 * 61_000)
  }
})

test('Deleted, page loaded again, brought back: exactly as it was', async t => {
  const p = await ready(t)
  for (const tool of tools) {
    const before = p.text(tool)
    // One that Pinbase never managed, and an adopted one that is off
    const gone = await p.run('remove', tool, { entry: (await p.entry(tool, 'check.mjs') ?? await p.entry(tool, 'node')).id })
    assert.deepEqual([gone.ok, gone.asked], [true, true])
    let report = await p.report()
    assert.deepEqual(report.kept.map(k => [k.hook, k.tool, k.event, k.matcher, k.kind, k.program]), [[gone.hook, tool, 'Stop', 'x', 'command', 'node']])
    assert.deepEqual(Object.keys(report.kept[0]).sort(), ['event', 'file', 'hook', 'kind', 'matcher', 'program', 'tool', 'until'])
    assert.equal(report.managed.length, 0)
    await p.start()
    const o = p.order('undo', tool, { hook: gone.hook })
    await p.beat()
    assert.equal(p.ask(o.id).targets[0].moved, false)
    assert.ok(!p.text(tool).includes('"x"'))
    await p.allow(o)
    assert.equal(p.text(tool), before)
    report = await p.report()
    assert.deepEqual([report.kept, report.managed], [[], []])

    const hook = await p.adopt(tool, 'third.py')
    await p.run('off', tool, { hook })
    const without = p.text(tool)
    const deleted = await p.run('delete', tool, { hook })
    assert.deepEqual([deleted.ok, deleted.asked, p.text(tool)], [true, true, without])
    report = await p.report()
    assert.deepEqual([report.managed, report.kept.map(k => k.hook)], [[], [hook]])
    assert.ok((await p.run('undo', tool, { hook })).ok)
    assert.equal(p.text(tool), before)
  }
})

test('Deleting one of three commands in a group leaves the others, in Codex only the last one can go', async t => {
  const p = await ready(t, { Stop: [{ hooks: [B, A, C] }] })
  const before = p.text('claude')
  const { hook, ok } = await p.run('remove', 'claude', { entry: (await p.entry('claude', 'check.mjs')).id })
  assert.ok(ok)
  assert.deepEqual(p.read('claude').Stop, [{ hooks: [B, C] }])
  await p.run('undo', 'claude', { hook })
  assert.equal(p.text('claude'), before)
  const list = (await p.report()).hooks.filter(h => h.tool === 'codex')
  assert.deepEqual(list.map(h => h.fixed), ['shared', 'shared', null])
  const refused = await p.run('remove', 'codex', { entry: list[0].id })
  assert.deepEqual([refused.ok, refused.why, refused.asked], [false, 'edited', false])
  assert.ok((await p.run('remove', 'codex', { entry: list[2].id })).ok)
  assert.deepEqual(p.read('codex').Stop, [{ hooks: [B, A] }])
  // Adopted while it was the last one, then somebody added another behind it.
  const last = await p.adopt('codex', 'node')
  p.write('codex', { Stop: [{ hooks: [B, A, C] }] })
  assert.equal((await p.run('off', 'codex', { hook: last })).why, 'edited')
  assert.deepEqual(p.read('codex').Stop, [{ hooks: [B, A, C] }])
})

for (const action of ['remove', 'off', 'delete', 'undo'])
  test(`Without a yes for "${action}" nothing is written, whatever happens instead`, async t => {
    const p = await ready(t)
    for (const tool of tools) {
      const entry = (await p.entry(tool, 'other.mjs')).id
      const hook = action === 'remove' ? undefined : action === 'undo' ? (await p.run('remove', tool, { entry })).hook : await p.adopt(tool, 'other.mjs')
      const start = async () => {
        const o = p.order(action, tool, { hook: hook ?? randomUUID(), entry: action === 'remove' ? entry : undefined })
        await p.beat()
        assert.equal(p.ask(o.id).state, 'ask')
        return o
      }
      const before = p.text(tool)
      const kept = p.stored().length
      const same = () => assert.deepEqual([p.text(tool), p.stored().length], [before, kept])
      let o = await start()
      await p.view.answer({ action: 'hookDeny', id: o.id })
      assert.equal(o.reason, 'declined')
      same()

      o = await start()
      await p.view.answer({ action: 'hookAllow', id: o.id, hash: 'f'.repeat(64) })
      assert.deepEqual([p.ask(o.id).state, p.ask(o.id).stale], ['ask', true])
      same()
      // Something else in the file changed since the question
      writeFileSync(p.files[tool], before + '\n')
      await p.allow(o)
      assert.deepEqual([p.ask(o.id).state, p.ask(o.id).stale, p.text(tool)], ['ask', true, before + '\n'])
      writeFileSync(p.files[tool], before)
      p.online = false
      await p.allow(o)
      await p.allow(o)
      assert.equal(p.ask(o.id).state, 'failed')
      same()
      p.online = true

      // Withdrawn while the question was open
      await p.beat()
      p.orders.splice(p.orders.indexOf(o), 1)
      await p.allow(o)
      assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: o.id })
      same()

      // The answer to the start is lost: it never runs later, although the server took it.
      o = await start()
      p.lose = true
      await p.allow(o)
      assert.equal(o.state, 'running')
      await p.beat()
      await p.beat()
      assert.deepEqual(o.results, [{ tool, ok: false, reason: 'interrupted' }])
      same()

      // A restart asks again
      o = await start()
      await p.start()
      const count = p.events.length
      await p.view.answer({ action: 'hookAllow', id: o.id, hash: p.ask(o.id).hash })
      assert.equal(p.events.length, count)
      await p.beat()
      assert.equal(p.ask(o.id).state, 'ask')
      same()

      await p.view.answer({ action: 'hookNotMe', id: o.id })
      assert.equal(o.reason, 'not_me')
      await p.beat()
      same()
      await p.view.set({ show: true, accept: true })
      await p.beat()
      await p.beat()
      if (hook && action !== 'undo') assert.ok((await p.run('release', tool, { hook })).ok)
    }
  })

test('Orders that do not fit are refused at once, whatever a server sends', async t => {
  const p = await ready(t)
  const hook = await p.adopt('claude', 'other.mjs')
  const entry = (await p.entry('claude', 'check.mjs')).id
  const other = (await p.entry('claude', 'other.mjs')).id
  const files = tools.map(p.text)
  const refused = async (action, tool, extra) => {
    const o = await p.run(action, tool, extra)
    assert.deepEqual([o.ok, o.asked], [false, false], action)
    return o.why
  }
  assert.equal(await refused('adopt', 'claude', { hook, entry }), 'failed')
  assert.equal(await refused('remove', 'claude', { hook, entry }), 'failed')
  // Already managed, of the other app, unknown
  assert.equal(await refused('adopt', 'claude', { entry: other }), 'edited')
  assert.equal(await refused('remove', 'claude', { entry: other }), 'edited')
  assert.equal(await refused('adopt', 'codex', { entry }), 'edited')
  assert.equal(await refused('remove', 'claude', { entry: '0'.repeat(32) }), 'edited')
  assert.equal(await refused('off', 'codex', { hook }), 'failed')
  for (const action of ['undo', 'release', 'on', 'off', 'delete']) assert.ok(await refused(action, 'claude', {}))
  assert.equal(await refused('on', 'claude', { hook }), 'edited')
  assert.equal(await refused('undo', 'claude', { hook }), 'edited')
  // An own hook must not take the id of a foreign one.
  const set = p.order('set', 'claude', { hook })
  Object.assign(set, { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null, rules: null })
  await p.beat()
  assert.equal(set.results[0].ok, false)
  // These do not even have the form of an order.
  for (const extra of [{}, { entry: 'x' }]) p.order('remove', 'claude', extra)
  p.order('drop', 'claude', { hook })
  const count = p.posts.length
  await p.beat()
  assert.equal(p.posts.length, count)
  assert.deepEqual(tools.map(p.text), files)
  assert.equal(await p.state(hook), 'on')
  // The one that is off cannot be let go: its only text is here.
  p.orders.length = 0
  await p.run('off', 'claude', { hook })
  assert.equal(await refused('release', 'claude', { hook }), 'edited')
  assert.equal(await p.state(hook), 'off')
})

test('Every entry says why it cannot be managed, and the computer refuses it as well', async t => {
  const guard = { type: 'command', command: 'node', args: ['-e', guardCode({ tool: 'claude', hook: randomUUID(), recipe: 'block', rules: ['git push'], lang: 'en', also: [] })], timeout: 10 }
  const memory = { type: 'command', command: 'node "C:/Users/x/.pinbase/memory/pinbase-memory-hook.mjs"' }
  const note = { type: 'command', command: 'node', args: ['-e', runCode({ tool: 'claude', hook: randomUUID(), moment: 'done' })], timeout: 5 }
  const p = await ready(t, {})
  p.write('claude', { PreToolUse: [{ hooks: [guard] }], SessionStart: [{ hooks: [memory] }], Stop: [{ hooks: [B] }, { hooks: [B] }, { hooks: [H] }, { hooks: [C, note] }] })
  p.write('codex', { Stop: [{ hooks: [{ ...B, timeout: 5 }] }, { hooks: [B] }, { hooks: [{ type: 'command', command: 'node a.js', commandWindows: 'node win.js' }] }] })
  const { hooks } = await p.report()
  assert.deepEqual(hooks.map(h => [h.tool, h.file ?? h.kind, h.fixed]), [
    ['claude', null, 'own'], ['claude', 'pinbase-memory-hook.mjs', 'own'], ['claude', 'other.mjs', 'twice'], ['claude', 'http', null], ['claude', 'third.py', null],
    // Codex gives two entries the same id if only their time limit differs.
    ['codex', 'other.mjs', 'twice'], ['codex', 'win.js', null]].map(([a, b, c]) => [a, b ?? 'command', c]))
  for (const h of hooks) {
    const o = await p.run('adopt', h.tool, { entry: h.id })
    assert.equal(o.ok, h.fixed === null, h.file)
  }
  const report = await p.report()
  assert.deepEqual(report.managed.map(m => [m.kind, m.program, m.file]), [['http', null, null], ['command', 'python', 'third.py'], ['command', 'node', 'win.js']])
  // The command and our note from before go out together.
  const { hook } = report.managed[1]
  assert.ok((await p.run('off', 'claude', { hook })).ok)
  assert.equal(p.read('claude').Stop.length, 3)
  assert.ok((await p.run('on', 'claude', { hook })).ok)
  assert.deepEqual(p.read('claude').Stop.at(-1), { hooks: [C, note] })
  // A key twice, a file that is not to be written
  writeFileSync(p.files.claude, '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"a","command":"node b.js"}]}]}}')
  assert.deepEqual((await p.report()).hooks.filter(h => h.tool === 'claude').map(h => h.fixed), ['damaged'])
})

test('A project file and config.toml are named as the wrong place', async t => {
  const p = desk(t)
  p.write('codex', { Stop: [{ hooks: [B] }] })
  const project = join(p.home, 'project')
  mkdirSync(join(project, '.claude'), { recursive: true })
  writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [B] }] } }))
  const [answer] = codexList(p.home)
  const [hook] = answer.hooks
  // Codex calls both of them the user's.
  answer.hooks.push({ ...hook, key: join(p.home, 'x', 'config.toml') + ':stop:0:0', sourcePath: join(p.home, 'x', 'config.toml') })
  let listed
  const own = { foreign: true, guarded: true, managed: [], kept: [], list: x => (listed = x), runsIn: () => false, ownerOf: () => null, entryAt: () => ({ fixed: null, content: 'c' }) }
  const { readHooks } = await import('./hooks.mjs')
  const read = entries => readHooks({ places: [{ id: 'p', folder: project }], sign: v => JSON.stringify(v), codex: async () => entries, home: p.home, env: { CLAUDE_CONFIG_DIR: join(p.home, 'c'), CODEX_HOME: join(p.home, 'x') }, own })
  assert.deepEqual((await read([answer])).hooks.map(h => [h.tool, h.source, h.fixed]), [['claude', 'project', 'place'], ['codex', 'user', 'place']])
  // One id for two places
  assert.deepEqual([...listed.values()], [null, null])
  answer.hooks[1].command = 'node C:/w/toml.mjs'
  assert.deepEqual((await read([answer])).hooks.map(h => h.fixed), ['place', null, 'place'])
  assert.deepEqual([...listed.values()], [null, { tool: 'codex', content: 'c' }, null])
})

test('The same entry added a second time between the question and the yes: nothing is written', async t => {
  const p = await ready(t)
  for (const tool of tools) {
    const o = p.order('remove', tool, { entry: (await p.entry(tool, 'other.mjs')).id })
    await p.beat()
    p.write(tool, { Stop: [...p.read(tool).Stop, { hooks: [B] }] })
    const now = p.text(tool)
    await p.allow(o)
    // There is nothing left to ask. The dialog says why, and Pinbase hears it.
    assert.deepEqual([p.ask(o.id).state, p.ask(o.id).targets[0].reason, o.state], ['failed', 'edited', 'closed'])
    assert.deepEqual([o.results?.[0].reason, p.text(tool), p.stored().length], ['edited', now, 0])
  }
})

test('An edit in the app is followed: argument, filter, time limit, program, and the old text goes', async t => {
  const p = await ready(t)
  for (const tool of tools) {
    const hook = await p.adopt(tool, 'other.mjs')
    await p.run('off', tool, { hook })
    await p.run('on', tool, { hook })
    assert.ok(p.stored().some(i => i.id === hook))
    let entry = B
    let matcher
    const edits = [{ command: 'node C:/w/other.mjs SECRET2 more' }, { timeout: 7 }, { matcher: 'Bash' }, { command: 'python C:/w/new.py' }]
    for (const { matcher: filter, ...change } of edits) {
      entry = { ...entry, ...change }
      matcher = filter ?? matcher
      const group = { ...(matcher ? { matcher } : {}), hooks: [entry] }
      p.write(tool, { Stop: p.read(tool).Stop.with(0, group) })
      const before = p.text(tool)
      const report = await p.report()
      const managed = report.managed.find(m => m.hook === hook)
      assert.deepEqual([managed.tools[0].state, managed.matcher, managed.file], ['on', matcher ?? null, entry.command.includes('new') ? 'new.py' : 'other.mjs'], JSON.stringify(change))
      assert.equal(report.hooks.filter(h => h.hook === hook).length, 1)
      assert.ok(!p.stored().some(i => i.id === hook))
      assert.equal(p.text(tool), before)
      // Off and on again brings back the new text.
      assert.ok((await p.run('off', tool, { hook })).ok)
      assert.ok((await p.run('on', tool, { hook })).ok)
      assert.equal(p.text(tool), before)
    }
    await p.start()
    assert.equal(await p.state(hook), 'on')
    assert.ok((await p.run('release', tool, { hook })).ok)
  }
})

test('An edit is not followed where it is not clear, and nothing is written then', async t => {
  for (const change of [
    Stop => [...Stop.with(1, { hooks: [{ ...A, timeout: 9 }] }), { hooks: [H] }],
    Stop => Stop.with(1, { hooks: [{ ...A, timeout: 9 }] }).with(0, { hooks: [{ ...B, timeout: 9 }] }),
    Stop => Stop.toSpliced(1, 1),
    // It now looks like another entry of the list.
    Stop => Stop.with(1, { hooks: [B] })
  ]) {
    const p = await ready(t, { Stop: [{ hooks: [B] }, { hooks: [A] }, { hooks: [C] }] })
    const hook = await p.adopt('claude', 'check.mjs')
    p.write('claude', { Stop: change(p.read('claude').Stop) })
    const now = p.text('claude')
    const report = await p.report()
    assert.equal(report.managed[0].tools[0].state, 'changed')
    assert.ok(report.hooks.every(h => h.hook === null))
    for (const action of ['off', 'delete', 'on']) assert.deepEqual([(await p.run(action, 'claude', { hook })).why, p.text('claude')], ['edited', now], action)
    // The old one comes back by hand
    p.write('claude', { Stop: [{ hooks: [C] }, { hooks: [B] }, { hooks: [A] }] })
    assert.equal(await p.state(hook), 'on')
    p.write('claude', { Stop: change([{ hooks: [B] }, { hooks: [A] }, { hooks: [C] }]) })
    assert.ok((await p.run('release', 'claude', { hook })).ok)
    assert.equal((await p.report()).managed.length, 0)
  }
})

/** The hook is on, and a copy of its text is kept from switching it off and on */
async function copied(p, tool, name) {
  const hook = await p.adopt(tool, name)
  await p.run('off', tool, { hook })
  await p.run('on', tool, { hook })
  assert.deepEqual(p.stored().map(i => i.id), [hook])
  return hook
}
const inOwn = (...handlers) => handlers.map(h => ({ hooks: [h] }))

test('A hook that is missing does not claim what appears at its old place later', async t => {
  for (const tool of tools) {
    const p = await ready(t, { Stop: inOwn(B, C) })
    const hook = await copied(p, tool, 'third.py')
    p.write(tool, { Stop: inOwn(B) })
    let report = await p.report()
    assert.deepEqual([report.managed[0].tools[0].state, report.kept.map(k => k.hook)], ['changed', [hook]])
    await p.quiet()
    assert.equal(p.record().adopted[0].place, null)
    await p.start()
    p.write(tool, { Stop: inOwn(B, A) })
    await p.beat()
    report = await p.report()
    assert.deepEqual([report.managed.map(m => [m.hook, m.file, m.tools[0].state]), report.kept.map(k => k.hook)], [[[hook, 'third.py', 'changed']], [hook]])
    assert.ok(report.hooks.every(h => h.hook === null))
    // It comes back as the one it was.
    assert.ok((await p.run('undo', tool, { hook })).ok)
    assert.deepEqual([p.read(tool).Stop, await p.state(hook)], [inOwn(B, A, C), 'on'])
  }
})

/** Commands of the same program, and scripts of the same name, that have nothing else in common */
const sameProgram = [
  ['npx', 'npx prettier --write .', 'npx eslint .'],
  ['powershell', 'powershell -Command "Get-Date"', 'powershell -Command "Get-Host"'],
  ['node', 'node -e "one()"', 'node -e "two()"']
].map(([name, ...commands]) => [name, ...commands.map(command => ({ type: 'command', command }))])
const sameFile = ['check.mjs', A, { type: 'command', command: 'node C:/elsewhere/check.mjs' }]

for (const [name, old, other] of [['third.py', C, A], ...sameProgram, sameFile]) for (const together of [false, true])
  test(`${name} switched off, crash, file broken at the restart${together ? ', repaired together with a new hook' : ' and repaired, then a new hook'}: the text stays`, async t => {
    const p = await ready(t, { Stop: inOwn(B, old) })
    const hook = await p.adopt('claude', name)
    const before = p.text('claude')
    const o = p.order('off', 'claude', { hook })
    await p.beat()
    // Everything as it was before the answer of the hook file reached the record
    let saved
    const rename = fs.rename
    fs.rename = async (from, to) => {
      await rename(from, to)
      if (to === p.files.claude) saved = readFileSync(p.data.own, 'utf8')
    }
    syncBuiltinESMExports()
    try {
      await p.allow(o)
    } finally {
      fs.rename = rename
      syncBuiltinESMExports()
    }
    assert.ok(JSON.parse(saved).pending)
    p.view.close()
    writeFileSync(p.data.own, saved)
    Object.assign(o, { state: 'running', results: undefined })
    const text = p.text('claude')
    writeFileSync(p.files.claude, text + ',,')
    await p.start()
    await p.beat()
    assert.equal(o.results[0].ok, false)
    if (!together) {
      writeFileSync(p.files.claude, text)
      assert.deepEqual((await p.report()).kept.map(k => k.hook), [hook])
      await p.quiet()
    }
    p.write('claude', { Stop: inOwn(B, other) })
    await p.beat()
    const { kept, managed } = await p.report()
    assert.deepEqual([managed[0].tools[0].state, p.stored().map(i => i.id), p.window().map(i => i.id)], ['changed', [hook], [hook]])
    // Pinbase does not offer it beside a script of the same name. The window here does.
    assert.deepEqual(kept.map(k => k.hook), name === 'check.mjs' ? [] : [hook])
    assert.ok(Math.abs(Date.parse(p.stored()[0].until) - p.now - 30 * day) < 10 * 61_000)
    assert.ok((await p.run('undo', 'claude', { hook })).ok)
    assert.deepEqual([p.read('claude').Stop, await p.state(hook)], [inOwn(B, other, old), 'on'])
    // With its place it is followed again.
    p.write('claude', JSON.parse(before).hooks)
    assert.equal(await p.state(hook), 'on')
    p.write('claude', { Stop: inOwn(B, { ...old, timeout: 7 }) })
    assert.equal(await p.state(hook), 'on')
  })

test('What Pinbase puts back is not taken for an edit of the hook that is missing there', async t => {
  for (const tool of tools) for (const where of ['Pinbase', 'window']) for (const looked of [true, false]) {
    const p = await ready(t, { Stop: inOwn(B, C, A) })
    const { hook: other } = await p.run('remove', tool, { entry: (await p.entry(tool, tool === 'codex' ? 'node' : 'check.mjs') ?? await p.entry(tool, 'check.mjs')).id })
    p.write(tool, { Stop: inOwn(B, C) })
    const hook = await p.adopt(tool, 'third.py')
    const o = where === 'Pinbase' ? p.order('undo', tool, { hook: other }) : null
    await p.beat()
    p.write(tool, { Stop: inOwn(B) })
    if (looked) await p.beat()
    if (!o) await p.view.answer({ action: 'keptBack', id: other })
    const ask = p.events.findLast(e => e.type === 'hook' && e.state === 'ask')
    await p.view.answer({ action: 'hookAllow', id: ask.id, hash: ask.hash })
    // The file changed since the question
    const again = p.events.findLast(e => e.type === 'hook')
    if (again.state === 'ask') await p.view.answer({ action: 'hookAllow', id: again.id, hash: again.hash })
    assert.deepEqual(p.read(tool).Stop, inOwn(B, A))
    const { managed } = await p.report()
    assert.deepEqual(managed.map(m => [m.hook, m.event, m.file, m.tools[0].state]), [[hook, 'Stop', 'third.py', 'changed']], [tool, where, looked].join())
  }
})

test('Changed into another script: followed, and the script from before can still be brought back', async t => {
  const p = await ready(t, { Stop: inOwn(B, C) })
  const hook = await copied(p, 'claude', 'third.py')
  p.write('claude', { Stop: inOwn(B, A) })
  // Not under the id of the hook that is something else now, not even for one report
  assert.deepEqual((await p.report()).kept.filter(k => k.hook === hook), [])
  await p.quiet()
  let report = await p.report()
  assert.deepEqual([report.managed[0].file, report.kept.map(k => k.file), p.stored().length], ['check.mjs', ['third.py'], 1])
  const { hook: old } = report.kept[0]
  // An edit of the new one keeps its hands off the text of the old one.
  p.write('claude', { Stop: inOwn(B, { ...A, timeout: 3 }) })
  await p.report()
  await p.quiet()
  report = await p.report()
  assert.deepEqual([report.managed[0].tools[0].state, report.kept.map(k => k.hook)], ['on', [old]])
  assert.ok((await p.run('undo', 'claude', { hook: old })).ok)
  assert.deepEqual([p.read('claude').Stop.at(-1), await p.state(hook)], [{ hooks: [C] }, 'on'])
})

test('The store is in use while an edit is followed: switching off right after it does not replace the text from before', async t => {
  const p = await ready(t, { Stop: inOwn(B, C) })
  const hook = await copied(p, 'claude', 'third.py')
  p.write('claude', { Stop: inOwn(B, A) })
  const rename = fs.rename
  fs.rename = async (from, to) => {
    if (to === p.data.kept) throw Object.assign(Error('in use'), { code: 'EIO' })
    return rename(from, to)
  }
  syncBuiltinESMExports()
  let o
  try {
    await p.beat()
    o = p.order('off', 'claude', { hook })
    await p.beat()
  } finally {
    fs.rename = rename
    syncBuiltinESMExports()
  }
  assert.deepEqual([p.ask(o.id).state, p.stored().map(i => [i.id, i.short.file])], ['ask', [[hook, 'third.py']]])
  await p.allow(o)
  assert.ok(o.results[0].ok)
  assert.deepEqual(p.stored().map(i => [i.id === hook, i.short.file, i.until === null]), [[false, 'third.py', false], [true, 'check.mjs', true]])
})

test('Hooks without a name do not hide each other', async t => {
  for (const [name, old, other] of [['http', H, { type: 'http', url: 'https://other.test/' }], ...sameProgram]) {
    const p = await ready(t, { Stop: inOwn(B, old) })
    const { hook } = await p.run('remove', 'claude', { entry: (await p.entry('claude', name)).id })
    p.write('claude', { Stop: inOwn(B, other) })
    await p.start()
    assert.deepEqual((await p.report()).kept.map(k => k.hook), [hook], name)
    assert.ok((await p.run('undo', 'claude', { hook })).ok)
    assert.deepEqual(p.read('claude').Stop, inOwn(B, other, old))
    // It stands there again.
    assert.deepEqual((await p.report()).kept, [])
  }
})

test('An own hook that takes the place of an adopted one is not taken for its edit', async t => {
  const p = await ready(t, { Stop: [{ hooks: [B] }, { hooks: [A] }] })
  const hook = await p.adopt('claude', 'check.mjs')
  // Between two looks: the user removes it, and Pinbase writes its own one behind the rest.
  const set = p.order('set', 'claude')
  Object.assign(set, { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null, rules: null })
  await p.beat()
  p.write('claude', { Stop: [{ hooks: [B] }] })
  await p.allow(set)
  await p.allow(set)
  assert.deepEqual([set.results[0].ok, p.read('claude').Stop.length], [true, 2])
  const report = await p.report()
  assert.deepEqual([report.managed.find(m => m.hook === hook).tools[0].state, report.managed.find(m => m.hook === set.hook).tools[0].state], ['changed', 'on'])
  assert.deepEqual(report.hooks.filter(h => h.event === 'Stop' && h.tool === 'claude').map(h => h.hook), [null, set.hook])
})

test('Claude Code saves its settings in its own form: an adopted hook stays on, off and on still work', async t => {
  const p = await ready(t, {})
  writeFileSync(p.files.claude, '{\r\n\t"hooks": {"Stop": [{"note":"x", "hooks": [{"type":"command","command":"node C:/w/\\u0061.mjs","timeout":1.50,"mine":{"a":1}}]}, {"hooks":[{"type":"command","command":"b.exe"}]}]}\r\n}')
  const hook = await p.adopt('claude', 'a.mjs')
  const id = (await p.entry('claude', 'a.mjs')).id
  p.write('claude', { Stop: [{ hooks: [{ type: 'command', command: 'node C:/w/a.mjs', timeout: 1.5 }] }, { hooks: [{ type: 'command', command: 'b.exe' }] }] }, { model: 'm' })
  const entry = await p.entry('claude', 'a.mjs')
  assert.deepEqual([await p.state(hook), entry.hook, entry.id !== id], ['on', hook, true])
  const before = p.text('claude')
  await p.run('off', 'claude', { hook })
  await p.run('on', 'claude', { hook })
  assert.equal(p.text('claude'), before)
})

test('An editor saves its old copy: what Pinbase shows is what is in the file', async t => {
  const p = await ready(t)
  for (const tool of tools) {
    const before = p.text(tool)
    const hook = await p.adopt(tool, 'other.mjs')
    await p.run('off', tool, { hook })
    const without = p.text(tool)
    // The entry is back although it was switched off
    writeFileSync(p.files[tool], before)
    assert.deepEqual([await p.state(hook), p.stored().at(-1).until !== null, p.window().length], ['on', true, 0])
    // It is on, and the copy from before takes it out again
    writeFileSync(p.files[tool], without)
    const report = await p.report()
    assert.deepEqual([report.managed.find(m => m.hook === hook).tools[0].state, report.kept.map(k => k.hook)], ['changed', [hook]])
    assert.ok((await p.run('undo', tool, { hook })).ok)
    assert.deepEqual([p.text(tool), await p.state(hook)], [before, 'on'])
    writeFileSync(p.files[tool], without)
    await p.run('release', tool, { hook })
    assert.deepEqual((await p.report()).kept.map(k => k.hook), [hook])
    writeFileSync(p.files[tool], before)
    assert.deepEqual((await p.report()).kept, [])
  }
})

test('Not offered while the user has set up the same script again, but the text stays', async t => {
  const twin = { ...B, command: 'node C:/w/other.mjs twin' }
  const p = await ready(t, { Stop: [{ hooks: [B] }, { hooks: [twin] }] })
  const list = (await p.report()).hooks.filter(h => h.tool === 'claude')
  const { hook } = await p.run('remove', 'claude', { entry: list[0].id })
  // The other one was there before.
  assert.deepEqual((await p.report()).kept.map(k => k.hook), [hook])
  p.write('claude', { Stop: [{ hooks: [twin] }, { hooks: [{ ...B, timeout: 3 }] }] })
  assert.deepEqual([(await p.report()).kept, p.window().map(i => i.id)], [[], [hook]])
  p.write('claude', { Stop: [] })
  assert.deepEqual((await p.report()).kept.map(k => k.hook), [hook])
})

test('Codex: the last command of a group that changed comes back as its own group, and the question says so', async t => {
  const p = await ready(t, { Stop: [{ hooks: [B, C] }] })
  const { hook } = await p.run('remove', 'codex', { entry: (await p.entry('codex', 'third.py')).id })
  p.write('codex', { Stop: [{ hooks: [{ ...B, timeout: 3 }] }] })
  const o = p.order('undo', 'codex', { hook })
  await p.beat()
  assert.equal(p.ask(o.id).targets[0].moved, true)
  await p.allow(o)
  assert.deepEqual(p.read('codex').Stop, [{ hooks: [{ ...B, timeout: 3 }] }, { hooks: [C] }])
})

test('A list that was read while a hook was being switched off does not count', { timeout: 20000 }, async t => {
  const p = await ready(t)
  const hook = await p.adopt('claude', 'other.mjs')
  const o = p.order('off', 'claude', { hook })
  await p.beat()
  const { readFile } = fs
  t.after(() => {
    fs.readFile = readFile
    syncBuiltinESMExports()
  })
  let release, reached
  const held = new Promise(done => (release = done))
  const isHeld = new Promise(done => (reached = done))
  // The first reading gets the old file, but only after the writing is over.
  fs.readFile = async (file, ...rest) => {
    const bytes = await readFile(file, ...rest)
    if (file === p.files.claude && fs.readFile !== readFile) {
      fs.readFile = readFile
      syncBuiltinESMExports()
      reached()
      await held
    }
    return bytes
  }
  syncBuiltinESMExports()
  p.now += 61_000
  const reading = p.view.sync()
  await isHeld
  const writing = p.allow(o)
  while (p.record().adopted[0].on) await new Promise(done => setTimeout(done, 5))
  release()
  await Promise.all([reading, writing])
  await p.quiet()
  assert.deepEqual([o.results, p.record().adopted[0].on, p.stored()[0].until], [[{ tool: 'claude', ok: true }], false, null])
  assert.equal(await p.state(hook), 'off')
})

// ---- Nothing gets lost

/** Copies the computer before and after every file that takes its place, and before every message */
function recorder(t, p) {
  const shots = []
  const { rename } = fs
  const shot = name => {
    const top = mkdtempSync(join(tmpdir(), 'pinbase-crash-'))
    t.after(() => rmSync(top, { recursive: true, force: true, maxRetries: 5 }))
    cpSync(p.top, top, { recursive: true })
    shots.push({ name, top, orders: structuredClone(p.orders), now: p.now })
  }
  t.after(() => {
    fs.rename = rename
    syncBuiltinESMExports()
  })
  return {
    shots,
    begin() {
      fs.rename = async (from, to) => {
        if (!String(to).startsWith(p.home)) return rename(from, to)
        shot('before ' + to.split(/[\\/]/).at(-1))
        await rename(from, to)
        shot('after ' + to.split(/[\\/]/).at(-1))
      }
      syncBuiltinESMExports()
      p.onPost = async m => shot('post ' + m.step)
    },
    end() {
      fs.rename = rename
      syncBuiltinESMExports()
      p.onPost = undefined
    }
  }
}

for (const action of ['remove', 'off', 'delete', 'delete-off', 'on', 'undo'])
  test(`A crash at any moment of "${action}": the entry is in the file or can be brought back`, { timeout: 240000 }, async t => {
    for (const tool of tools) {
      const p = await ready(t)
      const whole = p.text(tool)
      const [step] = action.split('-')
      const entry = (await p.entry(tool, 'other.mjs')).id
      let hook
      if (['off', 'delete', 'on'].includes(step)) hook = await p.adopt(tool, 'other.mjs')
      if (action === 'on' || action === 'delete-off') await p.run('off', tool, { hook })
      if (action === 'undo') ({ hook } = await p.run('remove', tool, { entry }))
      const film = recorder(t, p)
      const o = p.order(step, tool, { hook, entry: step === 'remove' ? entry : undefined })
      hook = o.hook
      await p.beat()
      film.begin()
      if (p.ask(o.id)) await p.allow(o)
      else {
        p.orders[p.orders.indexOf(o)].state = 'waiting'
        await p.beat()
      }
      film.end()
      if (action !== 'on') {
        assert.ok(film.shots.length > 6, String(film.shots.length))
        assert.ok(film.shots.some(s => s.name === 'before kept-hooks.json') || action === 'undo')
      }
      for (const { name, top, orders, now } of film.shots)
        for (const then of ['restart', 'broken file', 'no app', 'new pairing']) {
          const where = `${tool} ${name}, ${then}`
          const copy = mkdtempSync(join(tmpdir(), 'pinbase-crash-'))
          t.after(() => rmSync(copy, { recursive: true, force: true, maxRetries: 5 }))
          cpSync(top, copy, { recursive: true })
          const q = desk(t, { top: copy, orders: structuredClone(orders), now, token: then === 'new pairing' ? 'two' : 'one' })
          const text = existsSync(q.files[tool]) ? q.text(tool) : null
          const dir = join(copy, 'home', tool === 'claude' ? 'c' : 'x')
          if (then === 'broken file') writeFileSync(q.files[tool], '{"hooks":')
          if (then === 'no app') rmSync(dir, { recursive: true })
          await q.start()
          if (then === 'new pairing') await q.view.set({ show: true, accept: true })
          for (const x of q.orders) assert.ok(['waiting', 'running', 'closed'].includes(x.state))
          await q.beat()
          await q.beat()
          if (then === 'broken file' || then === 'no app') {
            mkdirSync(dir, { recursive: true })
            writeFileSync(q.files[tool], text)
          }
          const report = await q.report()
          await q.quiet()
          const inFile = q.text(tool).includes('other.mjs')
          const mine = report.managed.find(m => m.hook === hook)
          const item = q.window().find(i => i.id === hook)
          assert.ok(inFile || item, where + ': lost')
          // What the page and the window say fits the file.
          if (inFile) assert.ok(!item && mine?.tools[0].state !== 'off' && !report.kept.length, where)
          else if (then === 'new pairing') assert.deepEqual([report.kept, report.managed], [[], []], where)
          else assert.ok(mine?.tools[0].state === 'off' ? item.off && !report.kept.length : report.kept.some(k => k.hook === hook), where)
          assert.ok(q.stored().every(i => i.id !== hook || (i.until === null) === (!inFile && item.off)), where)
          // It really comes back, in the window here, whoever is connected.
          if (!inFile) {
            await q.view.answer({ action: 'keptBack', id: hook })
            const ask = q.events.findLast(e => e.type === 'hook')
            assert.deepEqual([ask.action, ask.local, ask.state], ['undo', true, 'ask'], where)
            await q.view.answer({ action: 'hookAllow', id: ask.id, hash: ask.hash })
          }
          assert.equal(q.text(tool), whole, where)
          q.view.close()
        }
    }
  })

test('Encrypting fails, or the copy cannot be stored: nothing is taken out', async t => {
  const p = await ready(t)
  const before = tools.map(p.text)
  const hook = await p.adopt('claude', 'other.mjs')
  p.protect = async () => { throw Error('storage') }
  assert.deepEqual([(await p.run('off', 'claude', { hook })).why, await p.state(hook)], ['failed', 'on'])
  assert.equal((await p.run('remove', 'codex', { entry: (await p.entry('codex', 'third.py')).id })).why, 'failed')
  p.protect = fake
  // A newer version of Pinbase Desktop was here
  writeFileSync(p.data.kept, '{"format":2}')
  await p.start()
  assert.equal((await p.run('delete', 'claude', { hook })).why, 'failed')
  assert.equal(await p.state(hook), 'on')
  assert.deepEqual([tools.map(p.text), readFileSync(p.data.kept, 'utf8')], [before, '{"format":2}'])
  // The file cannot be written
  rmSync(p.data.kept)
  mkdirSync(join(p.data.kept, 'x'), { recursive: true })
  await p.start()
  assert.equal((await p.run('delete', 'claude', { hook })).ok, false)
  rmSync(p.data.kept, { recursive: true })
  assert.deepEqual(tools.map(p.text), before)
  await p.start()
  assert.ok((await p.run('off', 'claude', { hook })).ok)
})

test('A text that Windows does not open any more: failed, and only deleting is left', async t => {
  const p = await ready(t)
  const hook = await p.adopt('claude', 'other.mjs')
  await p.run('off', 'claude', { hook })
  const before = p.text('claude')
  p.protect = async (value, open) => { if (open) throw Error('storage'); return fake(value) }
  await p.start()
  assert.equal(p.window()[0].readable, true)
  assert.equal((await p.run('on', 'claude', { hook })).why, 'failed')
  await p.beat()
  assert.deepEqual([p.window()[0].readable, p.text('claude'), await p.state(hook)], [false, before, 'off'])
  await p.view.answer({ action: 'keptBack', id: hook })
  assert.deepEqual([p.events.findLast(e => e.type === 'hook').state, p.events.findLast(e => e.type === 'hook').targets[0].reason], ['failed', 'unreadable'])
  await p.view.answer({ action: 'keptDrop', id: hook })
  const ask = p.events.findLast(e => e.type === 'hook')
  assert.deepEqual([ask.action, ask.state, ask.local, ask.targets[0].entry], ['drop', 'ask', true, null])
  await p.view.answer({ action: 'hookDeny', id: ask.id })
  assert.equal(p.stored().length, 1)
  assert.equal(p.posts.filter(m => m.step === 'declined').length, 0)
  await p.view.answer({ action: 'keptDrop', id: hook })
  await p.view.answer({ action: 'hookAllow', id: p.events.findLast(e => e.type === 'hook').id, hash: ask.hash })
  const last = p.events.findLast(e => e.type === 'hook')
  await p.view.answer({ action: 'hookAllow', id: last.id, hash: last.hash })
  assert.deepEqual([p.stored(), p.window(), (await p.report()).managed], [[], [], []])
})

test('A switched-off hook whose text is gone can still be deleted in Pinbase', async t => {
  const p = await ready(t)
  const hook = await p.adopt('claude', 'other.mjs')
  await p.run('off', 'claude', { hook })
  rmSync(p.data.kept)
  await p.start()
  assert.deepEqual([await p.state(hook), (await p.run('on', 'claude', { hook })).why], ['off', 'failed'])
  const { ok, asked } = await p.run('delete', 'claude', { hook })
  assert.deepEqual([ok, asked, (await p.report()).managed], [true, true, []])
})

test('Over 40 deleted hooks: the report never has more, and those switched off all stay', async t => {
  const many = Array.from({ length: 50 }, (_, i) => ({ hooks: [{ type: 'command', command: `node C:/w/n${i}.mjs` }] }))
  const p = await ready(t, { Stop: many })
  const off = []
  for (let i = 0; i < 5; i++) {
    off.push(await p.adopt('claude', `n${i}.mjs`))
    await p.run('off', 'claude', { hook: off[i] })
  }
  let last
  for (let i = 5; i < 50; i++) {
    last = await p.run('remove', 'claude', { entry: (await p.entry('claude', `n${i}.mjs`)).id })
    assert.ok(last.ok)
  }
  const { kept, managed } = await p.report()
  assert.deepEqual([kept.length, kept[0].hook, kept.some(k => k.file === 'n9.mjs'), kept.some(k => k.file === 'n10.mjs')], [40, last.hook, false, true])
  assert.deepEqual([managed.map(m => m.tools[0].state), p.stored().filter(i => i.until === null).map(i => i.id)], [Array(5).fill('off'), off])
  assert.equal(p.window().length, 45)
  assert.deepEqual(p.window().slice(0, 5).map(i => i.off), Array(5).fill(true))
})

test('After 30 days the text is gone, one of a hook that is off never', async t => {
  const p = await ready(t)
  const hook = await p.adopt('claude', 'other.mjs')
  await p.run('off', 'claude', { hook })
  const gone = await p.run('remove', 'claude', { entry: (await p.entry('claude', 'third.py')).id })
  p.now += 29 * day
  await p.start()
  assert.deepEqual((await p.report()).kept.map(k => k.hook), [gone.hook])
  p.now += 2 * day
  assert.equal((await p.run('undo', 'claude', { hook: gone.hook })).why, 'edited')
  assert.deepEqual([(await p.report()).kept, p.stored().map(i => i.id)], [[], [hook]])
  p.now += 1000 * day
  await p.beat()
  assert.ok((await p.run('on', 'claude', { hook })).ok)
})

test('Another pairing never hears of the hooks of the last one, the window here still has them', async t => {
  const p = await ready(t)
  const before = p.text('claude')
  const hook = await p.adopt('claude', 'other.mjs')
  const gone = await p.run('remove', 'claude', { entry: (await p.entry('claude', 'third.py')).id })
  await p.run('off', 'claude', { hook })
  p.token = 'two'
  p.reports.length = 0
  p.orders.length = 0
  await p.start()
  await p.view.set({ show: true, accept: true })
  await p.beat()
  assert.deepEqual([p.window().map(i => [i.id, i.off]), p.stored().length], [[[hook, true], [gone.hook, false]], 2])
  assert.equal((await p.run('undo', 'claude', { hook: gone.hook })).why, 'edited')
  assert.equal((await p.run('on', 'claude', { hook })).why, 'edited')
  assert.ok(p.reports.every(r => !r.kept.length && !r.managed.length && !JSON.stringify(r).includes(hook)))
  for (const id of [gone.hook, hook]) {
    await p.view.answer({ action: 'keptBack', id })
    const ask = p.events.findLast(e => e.type === 'hook')
    await p.view.answer({ action: 'hookAllow', id: ask.id, hash: ask.hash })
    assert.equal(p.events.findLast(e => e.type === 'hook').state, 'done')
  }
  // Both stand there again. In Claude Code the last one is put at the end.
  assert.deepEqual(p.read('claude').Stop.map(g => g.hooks[0].command).sort(), JSON.parse(before).hooks.Stop.map(g => g.hooks[0].command).sort())
  assert.deepEqual([p.window(), p.stored().every(i => i.until)], [[], true])
})

test('Without a pairing: looking after the time, bringing back, deleting for good', async t => {
  const p = await ready(t)
  const before = p.text('claude')
  const hook = await p.adopt('claude', 'other.mjs')
  await p.run('off', 'claude', { hook })
  const gone = await p.run('remove', 'codex', { entry: (await p.entry('codex', 'third.py')).id })
  const old = await p.run('remove', 'codex', { entry: (await p.entry('codex', 'other.mjs')).id })
  p.view.close()
  const record = readFileSync(p.data.own, 'utf8')
  p.events.length = 0
  const kept = keptHooks({ file: p.data.kept, protect: fake, now: () => p.now })
  const alone = hookOrders(e => p.events.push(e), { env: { CLAUDE_CONFIG_DIR: join(p.home, 'c'), CODEX_HOME: join(p.home, 'x') }, home: p.home, pairing: null, kept, describe, shorten,
    places: () => [], accept: () => false, refuse: async () => {}, post: async () => { throw Error('no server') }, refresh: async () => {}, now: () => p.now })
  await alone.tend()
  assert.deepEqual(p.window().map(i => [i.id, i.tool, i.off]).sort(), [[hook, 'claude', true], [gone.hook, 'codex', false], [old.hook, 'codex', false]].sort())
  const answer = async (action, id, reply = 'hookAllow') => {
    await alone.handle({ action, id })
    const ask = p.events.findLast(e => e.type === 'hook')
    assert.deepEqual([ask.local, ask.foreign, ask.state], [true, true, 'ask'])
    await alone.handle({ action: reply, id: ask.id, hash: ask.hash })
    return p.events.at(-1).type === 'hooksKept' ? p.events.findLast(e => e.type === 'hook').state : p.events.at(-1).state ?? p.events.at(-1).type
  }
  assert.equal(await answer('keptBack', hook, 'hookDeny'), 'hookEnd')
  assert.equal(await answer('keptBack', hook), 'done')
  assert.equal(p.text('claude'), before)
  assert.equal(await answer('keptDrop', gone.hook), 'done')
  assert.deepEqual(p.window().map(i => i.id), [old.hook])
  p.now += 31 * day
  await alone.tend()
  assert.deepEqual([p.window(), p.stored()], [[], []])
  // The record of the pairing is not touched. It finds its hook on again.
  assert.equal(readFileSync(p.data.own, 'utf8'), record)
  await alone.leave()
  await p.start()
  assert.equal(await p.state(hook), 'on')
})

test('In the window here while Pinbase is connected: no server, no switch, never two at once', async t => {
  const p = await ready(t)
  const before = p.text('claude')
  const hook = await p.adopt('claude', 'other.mjs')
  await p.run('off', 'claude', { hook })
  await p.view.set({ show: true, accept: false })
  await p.view.answer({ action: 'keptBack', id: hook })
  const ask = p.events.findLast(e => e.type === 'hook')
  const posts = p.posts.length
  // The heartbeat closes questions of orders only.
  await p.beat()
  assert.notEqual(p.events.at(-1).type, 'hookEnd')
  p.online = false
  await p.view.answer({ action: 'hookAllow', id: ask.id, hash: ask.hash })
  assert.deepEqual([p.events.findLast(e => e.type === 'hook').state, p.posts.length, p.text('claude')], ['done', posts, before])
  p.online = true
  assert.equal(await p.state(hook), 'on')
  // Two open questions about the same entry: the answer to one ends the other.
  await p.view.set({ show: true, accept: true })
  await p.beat()
  const first = p.order('delete', 'claude', { hook })
  const second = p.order('off', 'claude', { hook })
  await p.beat()
  await p.allow(first)
  assert.deepEqual([p.ask(first.id).state, p.ask(second.id).state, p.ask(second.id).targets[0].reason, second.state], ['done', 'failed', 'edited', 'closed'])
  await p.view.answer({ action: 'keptBack', id: hook })
  const back = p.events.findLast(e => e.type === 'hook')
  p.write('claude', { Stop: [{ hooks: [B] }] })
  await p.view.answer({ action: 'hookAllow', id: back.id, hash: back.hash })
  assert.deepEqual([p.ask(back.id).state, p.ask(back.id).targets[0].reason], ['failed', 'exists'])
  writeFileSync(p.files.claude, before)
  await p.beat()
  await p.run('adopt', 'claude', { hook, entry: (await p.entry('claude', 'other.mjs')).id })
  // Clicked twice: one question
  await p.view.set({ show: true, accept: true })
  await p.beat()
  await p.run('off', 'claude', { hook })
  for (let i = 0; i < 2; i++) await p.view.answer({ action: 'keptDrop', id: hook })
  const ids = new Set(p.events.filter(e => e.type === 'hook' && e.action === 'drop').map(e => e.id))
  assert.equal(ids.size, 1)
  // "That wasn't me" is about orders. It ends the order and leaves the click of the user alone.
  const o = p.order('on', 'claude', { hook })
  await p.view.answer({ action: 'hookNotMe', id: o.id })
  const drop = p.events.findLast(e => e.type === 'hook' && e.action === 'drop')
  await p.view.answer({ action: 'hookAllow', id: drop.id, hash: drop.hash })
  assert.deepEqual([p.stored(), p.window()], [[], []])
})

test('An older server gets the list of before: adopted hooks are foreign ones there', async t => {
  const p = await ready(t)
  const hook = await p.adopt('claude', 'other.mjs')
  const gone = await p.run('remove', 'claude', { entry: (await p.entry('claude', 'third.py')).id })
  p.foreign = false
  await p.beat()
  const report = await p.report()
  assert.ok(!('foreign' in report) && !('kept' in report) && report.managed.length === 0)
  assert.ok(report.hooks.every(h => !('fixed' in h) && h.hook === null))
  p.foreign = true
  await p.beat()
  assert.deepEqual([await p.state(hook), (await p.report()).kept.map(k => k.hook)], ['on', [gone.hook]])
})

test('No argument, address, header or foreign setting in a report, a message to Pinbase or an unencrypted file', async t => {
  const reversed = async (value, open) => (open ? Buffer.from(value, 'hex').toString() : Buffer.from(value).toString('hex'))
  const p = await ready(t, { Stop: [{ hooks: [B] }, { matcher: 'SECRET6!', hooks: [A] }], SessionEnd: [{ hooks: [H] }], PreCompact: [{ hooks: [{ type: 'prompt', prompt: 'SECRET7' }] }] }, { protect: reversed })
  for (const name of ['other.mjs', 'check.mjs', 'http', 'prompt']) {
    const hook = await p.adopt('claude', name)
    await p.run('off', 'claude', { hook })
    if (name !== 'http') await p.run('delete', 'claude', { hook })
  }
  const report = await p.report()
  assert.deepEqual(report.kept.map(k => [k.event, k.matcher, k.kind, k.file]).sort(), [['PreCompact', null, 'prompt', null], ['Stop', null, 'command', 'other.mjs'], ['Stop', '…', 'command', 'check.mjs']])
  assert.deepEqual(report.managed.map(m => [m.event, m.kind, m.program, m.tools[0].state]), [['SessionEnd', 'http', null, 'off']])
  assert.ok(!/SECRET/.test(JSON.stringify([p.reports, p.posts])))
  for (const name of readdirSync(join(p.home, 'd'))) if (name.endsWith('.json')) assert.ok(!/SECRET/.test(readFileSync(join(p.home, 'd', name), 'utf8')), name)
})
