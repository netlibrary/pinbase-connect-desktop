import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { looksSecret } from './hook-compare.mjs'
import { keptHooks } from './hook-kept.mjs'
import { hookView } from './hooks.mjs'

// Own hooks that somebody edited in the app: what Pinbase hears of it, taking the version over, putting the
// recorded one back. Everything goes through the report and the orders as in the running app.

const tools = ['claude', 'codex']
const lower = s => s[0].toLowerCase() + s.slice(1)
function codexList(home) {
  const file = join(home, 'x', 'hooks.json')
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).hooks ?? {} : {}
  const hooks = Object.entries(saved).flatMap(([event, groups]) => groups.flatMap((g, i) => g.hooks.map((h, n) => ({
    key: `${file}:${event.replace(/(?!^)[A-Z]/g, '_$&').toLowerCase()}:${i}:${n}`, eventName: lower(event), handlerType: h.type, command: h.command ?? null,
    matcher: g.matcher ?? null, sourcePath: file, source: 'user', enabled: true, trustStatus: 'trusted'
  }))))
  return [{ cwd: join(home, 'x'), hooks, errors: [], warnings: [] }]
}

const command = { recipe: 'command', moments: ['activity'], filter: 'edit', command: 'node C:\\w\\check.mjs --key=SECRET1', rules: null }
const notify = { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null, rules: null }
const protect = { recipe: 'protect', moments: ['before'], filter: 'edit', command: null, rules: ['.env', '*.key'] }
const block = { recipe: 'block', moments: ['before'], filter: 'command', command: null, rules: ['git push', 'npm publish'] }
const defs = { command: [command, 'PostToolUse'], notify: [notify, 'Stop'], protect: [protect, 'PreToolUse'], block: [block, 'PreToolUse'] }

function desk(t, more = {}) {
  const top = more.top ?? mkdtempSync(join(tmpdir(), 'pinbase-compare-'))
  if (!more.top) t.after(() => rmSync(top, { recursive: true, force: true, maxRetries: 5 }))
  const home = join(top, 'home')
  for (const dir of ['', 'c', 'x', 'd']) mkdirSync(join(home, dir), { recursive: true })
  const files = { claude: join(home, 'c', 'settings.json'), codex: join(home, 'x', 'hooks.json') }
  const p = {
    top, home, files, events: [], reports: [], posts: [], orders: more.orders ?? [], now: more.now ?? Date.parse('2026-09-28T10:00:00Z'), online: true, lose: false, foreign: true,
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
      const kept = keptHooks({ file: join(home, 'd', 'kept-hooks.json'), protect: async v => v, now: () => p.now })
      p.view = hookView({ anchor: 'x', places: [] }, join(home, 'd', 'hooks.json'), 'one', e => p.events.push(e), {
        fetch: p.fetch, kept, home, now: () => p.now, list: async () => codexList(home),
        env: { CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x'), PATH: [dirname(process.execPath), ...(more.path ?? [])].join(';'), SystemRoot: process.env.SystemRoot }
      })
      await p.view.load()
    },
    quiet: () => p.view.answer({ action: 'keptDrop', id: 'nothing' }),
    async beat() {
      p.now += 61_000
      await p.view.ready()
      p.view.offer(structuredClone(p.orders.filter(o => o.state !== 'closed')), p.view.accept, true, p.foreign)
      await p.view.sync()
      await p.quiet()
    },
    order(action, list, { hook = randomUUID(), def, mark } = {}) {
      const o = { id: randomUUID(), hook, action, state: 'waiting', tools: [list].flat(), ...(action === 'set' ? { ...command, ...def } : {}), ...(mark ? { mark } : {}) }
      p.orders.push(o)
      return o
    },
    ask: id => p.events.findLast(e => e.type === 'hook' && e.id === id),
    allow: o => p.view.answer({ action: 'hookAllow', id: o.id, hash: p.ask(o.id).hash }),
    /** An order through to its end, with the yes if it asks. `asked` is the question. */
    async run(action, list, extra) {
      const o = p.order(action, list, extra)
      await p.beat()
      const ask = p.ask(o.id)
      if (ask?.state === 'ask') await p.allow(o)
      await p.beat()
      assert.equal(o.state, 'closed', action)
      return { ...o, asked: ask?.state === 'ask' ? ask : null, ok: o.results.every(r => r.ok), why: o.results.map(r => r.reason ?? null) }
    },
    async managed(list, def) {
      const o = await p.run('set', list, { def })
      assert.ok(o.ok, JSON.stringify(o.results))
      return o.hook
    },
    write: (tool, hooks) => writeFileSync(files[tool], JSON.stringify({ hooks }, null, 2)),
    /** change(first group of the event, its list, all moments) */
    change(tool, event, change) {
      const all = p.read(tool)
      change(all[event][0], all[event], all)
      p.write(tool, all)
    },
    text: tool => readFileSync(files[tool], 'utf8'),
    read: tool => JSON.parse(p.text(tool)).hooks,
    record: () => JSON.parse(readFileSync(join(home, 'd', 'own-hooks.json'), 'utf8')),
    async report() {
      await p.beat()
      return p.reports.at(-1)
    },
    see: async hook => (await p.report()).managed.find(m => m.hook === hook)
  }
  return p
}
async function ready(t, more) {
  const p = desk(t, more)
  await p.start()
  await p.view.set({ show: true, accept: true })
  return p
}
const states = m => m.tools.map(x => x.tool + ' ' + x.state).join()
const add = (h, word) => { if (h.args) h.args.push(word); else h.command += ' ' + word }
const code = (h, f) => { if (h.args) h.args[1] = f(h.args[1]); else h.command = f(h.command) }
const F = { type: 'command', command: 'node C:\\w\\other.mjs' }

/** name → [what somebody does, diff without `at`, keep] */
const edits = {
  command: {
    'time limit': [g => { g.hooks[0].timeout = 10 }, { timeout: { was: 60, now: 10 }, hidden: [] }, 'free'],
    'time limit is a text': [g => { g.hooks[0].timeout = 'SECRET2' }, { timeout: { was: 60, now: null }, hidden: [] }, 'other'],
    'time limit too long': [g => { g.hooks[0].timeout = 601 }, { timeout: { was: 60, now: 601 }, hidden: [] }, 'other'],
    'no filter': [g => { delete g.matcher }, { filter: { was: 'edit', now: 'any' }, hidden: [] }, 'free'],
    'another filter of Pinbase': [(g, l, all, tool) => { g.matcher = tool === 'claude' ? 'Bash|PowerShell' : 'Bash' }, { filter: { was: 'edit', now: 'command' }, hidden: [] }, 'free'],
    'one tool': [g => { g.matcher = 'Write' }, { filter: { was: 'edit', now: 'Write' }, hidden: [] }, 'other'],
    'a tool with a name of ours': [g => { g.matcher = 'edit' }, { filter: { was: 'edit', now: '…' }, hidden: [] }, 'other'],
    'strange filter': [g => { g.matcher = '^SECRET3.+$' }, { filter: { was: 'edit', now: '…' }, hidden: [] }, 'other'],
    'filter is a number': [g => { g.matcher = 5 }, null, 'other'],
    'argument': [g => { const [h] = g.hooks; if (h.args) h.args[1] = '--key=SECRET4'; else h.command = h.command.replace('SECRET1', 'SECRET4') }, { hidden: ['command'] }, 'ask'],
    'script': [g => { const [h] = g.hooks; if (h.args) h.args[0] = 'C:\\SECRET5\\next.mjs'; else h.command = h.command.replace('C:\\w\\check', 'C:\\SECRET5\\next') },
      { call: { was: { program: 'node', file: 'check.mjs' }, now: { program: 'node', file: 'next.mjs' } }, hidden: ['command'] }, 'ask'],
    'shell characters': [g => { const [h] = g.hooks; if (h.args) h.args.push('$HOME'); else h.command += ' && echo $X' }, { hidden: ['command'] }, 'other'],
    'argument, time limit and filter': [g => { g.hooks[0].timeout = 5; delete g.matcher; add(g.hooks[0], '--more') },
      { filter: { was: 'edit', now: 'any' }, timeout: { was: 60, now: 5 }, hidden: ['command'] }, 'ask'],
    'extra setting': [g => { g.hooks[0].async = true }, { hidden: ['settings'] }, 'other'],
    'extra setting of the group': [g => { g.SECRET6 = true }, { hidden: ['settings'] }, 'other'],
    'no note': [g => { g.hooks.length = 1 }, { hidden: ['history'] }, 'other'],
    'edited note': [g => { g.hooks[1].timeout = 9 }, { hidden: ['history'] }, 'other'],
    'order turned round': [g => { g.hooks.reverse() }, { hidden: ['settings'] }, 'other'],
    'second command': [g => { g.hooks.push({ type: 'command', command: 'node C:\\w\\two.mjs --k=SECRET7' }) }, { hidden: ['more'] }, 'other'],
    'removed': [(g, l) => { l.length = 0 }, { gone: true }, 'gone'],
    'other moment': [(g, l, all) => { all.Stop = [l.pop()] }, { event: { was: 'PostToolUse', now: 'Stop' }, hidden: [] }, 'other'],
    'another one in front': [(g, l) => { g.hooks[0].timeout = 10; l.unshift({ hooks: [F] }) }, { timeout: { was: 60, now: 10 }, hidden: [] }, 'free'],
    'copied, one edited': [(g, l) => { l.push({ ...structuredClone(g), matcher: 'Read' }) }, null, null],
    'copied, both edited': [(g, l) => { g.hooks[0].timeout = 5; l.push({ ...structuredClone(g), matcher: 'Read' }) }, { several: true }, 'several']
  },
  notify: {
    'time limit': [g => { g.hooks[0].timeout = 30 }, { timeout: { was: 5, now: 30 }, hidden: [] }, 'free'],
    'one moment removed': [(g, l, all) => { delete all.Stop }, { gone: true }, 'other'],
    'code': [g => code(g.hooks[0], c => c.replace("on('error'", "once('error'")), { hidden: ['check'] }, 'other'],
    'extra setting': [g => { g.hooks[0].async = true }, { hidden: ['settings'] }, 'other'],
    'second command': [g => { g.hooks.push(F) }, { hidden: ['more'] }, 'other'],
    'filter': [g => { g.matcher = 'x' }, { filter: { was: 'any', now: 'x' }, hidden: [] }, 'other']
  },
  protect: {
    'rule removed': [g => code(g.hooks[0], c => c.replace("'.env',", '')), { rules: { was: ['.env', '*.key'], now: ['*.key'] }, hidden: [] }, 'ask'],
    'rule added': [g => code(g.hooks[0], c => c.replace("'.env',", "'.env','*.pem',")), { rules: { was: ['.env', '*.key'], now: ['.env', '*.pem', '*.key'] }, hidden: [] }, 'ask'],
    'rule written in another way': [g => code(g.hooks[0], c => c.replace("'.env'", "'\\u002eenv'")), { hidden: ['check'] }, 'other'],
    'forbidden rule': [g => code(g.hooks[0], c => c.replace("'.env',", "'SECRET8**x',")), { hidden: ['check'] }, 'other'],
    'key in the list': [g => code(g.hooks[0], c => c.replace("'.env',", "'token=SECRET9',")), { hidden: ['check'] }, 'other'],
    'our own paths out of the list': [g => code(g.hooks[0], c => c.replace('/own-hooks.json', '/SECRET10')), { hidden: ['check'] }, 'check'],
    'longer time limit': [g => { g.hooks[0].timeout = 60 }, { timeout: { was: 10, now: 60 }, hidden: [] }, 'ask'],
    'time limit too short': [g => { g.hooks[0].timeout = 9 }, { timeout: { was: 10, now: 9 }, hidden: [] }, 'time'],
    'filter': [g => { g.matcher = 'Write' }, { filter: { was: 'edit', now: 'Write' }, hidden: [] }, 'other'],
    'check disabled, same list': [g => code(g.hooks[0], c => c.replace('process.exit(code)', 'process.exit(0)')), { hidden: ['check'] }, 'check'],
    'code behind the check': [g => code(g.hooks[0], c => c + ';1'), { hidden: ['check'] }, 'check'],
    'extra setting': [g => { g.hooks[0].async = true }, { hidden: ['settings'] }, null],
    'second command': [g => { g.hooks.push(F) }, { hidden: ['more'] }, 'other'],
    'removed': [(g, l) => { l.length = 0 }, { gone: true }, 'gone']
  },
  block: { 'rule removed': [g => code(g.hooks[0], c => c.replace("'git push',", '')), { rules: { was: ['git push', 'npm publish'], now: ['npm publish'] }, hidden: [] }, 'ask'] }
}
const groupsOf = hooks => Object.values(hooks).flat().filter(g => g.hooks.length)

for (const [recipe, list] of Object.entries(edits))
  test(`Every edit of "${recipe}": what Pinbase hears, taking it over, putting it back`, { timeout: 300000 }, async t => {
    const [def, event] = defs[recipe]
    for (const [name, [change, diff, keep]] of Object.entries(list))
      for (const tool of tools) {
        const at = [recipe, name, tool].join(' | ')
        const p = await ready(t)
        const hook = await p.managed(tool, def)
        const good = p.read(tool)
        p.change(tool, event, (g, l, all) => change(g, l, all, tool))
        const edited = p.text(tool)
        const report = await p.report()
        const m = report.managed.find(x => x.hook === hook)
        const [use] = m.tools
        if (name === 'copied, one edited') {
          assert.deepEqual([use.state, use.diff, m.keep, m.mark], ['on', null, null, null], at)
          continue
        }
        assert.equal(use.state, 'changed', at)
        if (diff) assert.deepEqual(use.diff, [{ at: event, ...diff }], at)
        else assert.equal(use.diff.length, 1, at)
        if (keep) assert.equal(m.keep, keep, at)
        assert.match(m.mark, /^[a-f0-9]{32}$/, at)
        assert.ok(!/SECRET/.test(JSON.stringify([report, p.posts])), at)
        // It does not appear as an entry of somebody else as well.
        const others = report.hooks.filter(h => h.tool === tool && !h.hook)
        const wanted = { 'second command': 1, 'another one in front': 1, 'copied, both edited': 2 }[name] ?? 0
        assert.equal(others.length, wanted, at + JSON.stringify(others))

        const asked = p.order('restore', tool, { hook })
        await p.beat()
        const question = p.ask(asked.id)
        assert.equal(p.text(tool), edited, at)
        if (keep === 'several') {
          assert.deepEqual([asked.results, question], [[{ tool, ok: false, reason: 'edited' }], undefined], at)
          continue
        }
        assert.equal(question.state, 'ask', at)
        await p.view.answer({ action: 'hookDeny', id: asked.id })
        assert.equal(asked.reason, 'declined', at)

        const taken = await p.run('keep', tool, { hook, mark: m.mark })
        assert.equal(p.text(tool), edited, at)
        assert.deepEqual([taken.ok, !!taken.asked, taken.why[0]], ['free', 'ask'].includes(m.keep) ? [true, m.keep === 'ask', null] : [false, false, 'edited'], at)
        if (taken.ok) {
          const now = await p.see(hook)
          assert.deepEqual([states(now), now.keep, now.mark], [tool + ' on', null, null], at)
          assert.ok((await p.run('off', tool, { hook })).ok)
          assert.ok((await p.run('on', tool, { hook })).ok)
          assert.deepEqual(groupsOf(p.read(tool)).map(g => JSON.stringify(g)).sort(), groupsOf(JSON.parse(edited).hooks).map(g => JSON.stringify(g)).sort(), at)
          continue
        }
        const back = await p.run('restore', tool, { hook })
        assert.ok(back.ok && back.asked, at)
        const now = groupsOf(p.read(tool))
        for (const g of groupsOf(good)) assert.equal(now.filter(x => isDeepStrictEqual(x, g)).length, 1, at)
        assert.equal(now.length, groupsOf(good).length + (name === 'second command' ? 1 : 0), at)
        assert.equal(!!back.asked.targets[0].stays, name === 'second command', at)
        const after = await p.see(hook)
        assert.deepEqual([states(after), after.keep, after.mark, after.tools[0].diff], [tool + ' on', null, null, null], at)
      }
  })

test('A foreign command before, between and behind an edited one of ours survives the restoring', { timeout: 120000 }, async t => {
  const content = { command: h => add(h, '--more'), notify: h => code(h, c => c.replace("on('error'", "once('error'")) }
  const refused = []
  let runs = 0
  for (const [recipe, [def, event]] of Object.entries(defs))
    for (const [kind, edit] of [['time', h => { h.timeout = 20 }], ['content', content[recipe] ?? (h => code(h, c => c.replace(/rules:\['[^']*',/, "rules:[")))]])
      for (const place of ['before', 'between', 'behind'])
        for (const tool of tools) {
          const p = await ready(t)
          const hook = await p.managed(tool, def)
          const good = p.read(tool)[event][0]
          if (place === 'between' && good.hooks.length < 2) continue
          runs++
          p.change(tool, event, g => {
            edit(g.hooks[0])
            g.hooks.splice({ before: 0, between: 1, behind: g.hooks.length }[place], 0, F)
          })
          const raw = p.text(tool)
          const at = [recipe, kind, place, tool].join(' ')
          const r = await p.run('restore', tool, { hook })
          if (!r.ok) {
            assert.deepEqual([r.why, p.text(tool)], [['edited'], raw], at)
            refused.push(at)
            continue
          }
          const { matcher } = good
          assert.deepEqual(p.read(tool)[event], [good, { ...(matcher === undefined ? {} : { matcher }), hooks: [F] }], at)
          assert.deepEqual([r.asked.targets[0].stays, r.asked.targets[0].staysMoved], [F.command, tool === 'codex'], at)
          assert.equal(r.asked.targets[0].moved, tool === 'codex' && place !== 'behind', at)
        }
  assert.equal(runs, 36)
  // Nobody can tell which of the two is ours.
  assert.deepEqual(refused, ['before', 'between', 'behind'].flatMap(place => tools.map(tool => ['command content', place, tool].join(' '))))
})

test('Edited again after the page was loaded: nothing is taken over', async t => {
  const p = await ready(t)
  const hook = await p.managed(tools)
  p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 10 })
  const { mark } = await p.see(hook)
  p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 20 })
  const k = await p.run('keep', 'claude', { hook, mark })
  assert.deepEqual([k.why, k.asked, states(await p.see(hook))], [['edited'], null, 'claude changed,codex on'])
  // Edited between the question and the yes
  p.change('claude', 'PostToolUse', g => add(g.hooks[0], '--a'))
  const o = p.order('keep', 'claude', { hook, mark: (await p.see(hook)).mark })
  await p.beat()
  p.change('claude', 'PostToolUse', g => add(g.hooks[0], '--b'))
  await p.allow(o)
  assert.deepEqual([o.results, p.ask(o.id).state, p.ask(o.id).targets[0].reason], [[{ tool: 'claude', ok: false, reason: 'edited' }], 'failed', 'edited'])
  // Edited between the start and the last look
  p.change('claude', 'PostToolUse', g => { g.hooks[0].args.length = 2 })
  const { mark: next, keep } = await p.see(hook)
  assert.equal(keep, 'free')
  p.onPost = async m => { if (m.step === 'begin') p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 30 }) }
  const late = await p.run('keep', 'claude', { hook, mark: next })
  assert.deepEqual([late.why, p.record().hooks[0].tools.claude.entries[0].group.hooks[0].timeout], [['edited'], 60])
})

test('A keep that does not name exactly the changed apps is refused', async t => {
  const p = await ready(t)
  const hook = await p.managed(tools)
  p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 10 })
  const { mark } = await p.see(hook)
  for (const extra of [{ list: tools, mark }, { list: 'codex', mark }, { list: 'claude', mark: 'a'.repeat(32) }])
    assert.deepEqual([...new Set((await p.run('keep', extra.list, { hook, mark: extra.mark })).why)], ['edited'])
  for (const wrong of [undefined, 'x', 5, mark.toUpperCase()]) {
    const o = p.order('keep', 'claude', { hook })
    if (wrong !== undefined) o.mark = wrong
    await p.beat()
    assert.equal(o.state, 'waiting')
  }
  assert.ok(p.events.every(e => e.type !== 'hook' || e.action !== 'keep' || e.state === 'failed'))
  assert.equal(states(await p.see(hook)), 'claude changed,codex on')
})

test('Both apps: the same edit goes together, different ones can only be restored', async t => {
  const p = await ready(t)
  const hook = await p.managed(tools)
  p.change('claude', 'PostToolUse', g => { delete g.matcher })
  p.change('codex', 'PostToolUse', g => { g.hooks[0].timeout = 7 })
  let m = await p.see(hook)
  assert.deepEqual([m.keep, m.tools.map(x => x.diff.length)], ['differs', [1, 1]])
  const r = await p.run('restore', tools, { hook })
  assert.ok(r.ok && r.asked)
  assert.equal(states(await p.see(hook)), 'claude on,codex on')
  // Two different time limits are no contradiction: each entry has its own.
  p.change('claude', 'PostToolUse', g => { delete g.matcher; g.hooks[0].timeout = 8 })
  p.change('codex', 'PostToolUse', g => { delete g.matcher; g.hooks[0].timeout = 7 })
  m = await p.see(hook)
  assert.equal(m.keep, 'free')
  const k = await p.run('keep', tools, { hook, mark: m.mark })
  assert.deepEqual([k.ok, k.asked], [true, null])
  m = await p.see(hook)
  assert.deepEqual([states(m), m.filter, m.keep, m.tools.map(x => x.limits)], ['claude on,codex on', 'any', null,
    [[{ at: 'PostToolUse', seconds: 8 }], [{ at: 'PostToolUse', seconds: 7 }]]])
  // One can be taken over, the other one not.
  p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 9 })
  p.change('codex', 'PostToolUse', g => { g.hooks[0].async = true })
  assert.equal((await p.see(hook)).keep, 'differs')
})

test('Taken over in one app: the other one has the old version, and a later change keeps the command and the time limit', async t => {
  const p = await ready(t)
  const hook = await p.managed(tools)
  p.change('claude', 'PostToolUse', g => { delete g.matcher; g.hooks[0].timeout = 7; g.hooks[0].args.push('--more') })
  const k = await p.run('keep', 'claude', { hook, mark: (await p.see(hook)).mark })
  const [target] = k.asked.targets
  assert.ok(target.before.includes('--key=SECRET1') && !target.before.includes('--more') && target.after.includes('--more'))
  const at = 'PostToolUse'
  assert.deepEqual(target.rows, [{ at, name: 'time', was: 60, now: 7 }, { at, name: 'filter', was: 'Edit|Write|NotebookEdit', now: null }])
  await p.start()
  let m = await p.see(hook)
  assert.deepEqual([states(m), m.filter], ['claude on,codex old', 'any'])
  // The old one is edited as well. It cannot become what the hook is now, but it can be put back.
  p.change('codex', 'PostToolUse', g => { g.matcher = 'Bash' })
  m = await p.see(hook)
  assert.deepEqual([states(m), m.keep, m.tools[1].diff], ['claude on,codex changed', 'other', [{ at: 'PostToolUse', filter: { was: 'edit', now: 'command' }, hidden: [] }]])
  assert.ok((await p.run('restore', 'codex', { hook })).ok)
  assert.equal(states(await p.see(hook)), 'claude on,codex old')

  const s = await p.run('set', tools, { hook, def: { command: null, filter: 'any' } })
  assert.ok(s.asked && s.ok)
  assert.deepEqual(s.asked.targets.map(x => x.rows), [[{ at, name: 'time', was: 7, now: 7 }], []])
  assert.equal(states(await p.see(hook)), 'claude on,codex on')
  assert.match(p.read('codex').PostToolUse[0].hooks[0].command, /--more"?$/)
  assert.deepEqual(tools.map(x => p.read(x).PostToolUse[0].hooks[0].timeout), [7, 60])
})

test('Only the time limit was taken over: the other app shows no warning', async t => {
  const p = await ready(t)
  const hook = await p.managed(tools)
  p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 20 })
  await p.run('keep', 'claude', { hook, mark: (await p.see(hook)).mark })
  assert.equal(states(await p.see(hook)), 'claude on,codex on')
  // Another moment, another list of moments: it keeps its limit.
  assert.ok((await p.run('set', tools, { hook, def: { command: null, moments: ['done'], filter: 'any' } })).ok)
  assert.deepEqual(tools.map(x => p.read(x).Stop[0].hooks[0].timeout), [20, 60])
  // From now on it is like every own command.
  const d = await p.run('delete', tools, { hook })
  assert.deepEqual([d.ok, d.asked, groupsOf(p.read('claude')), groupsOf(p.read('codex'))], [true, null, [], []])
})

test('Two time limits on "Let me know" stay with their moments when an app is added', async t => {
  const p = await ready(t)
  const hook = await p.managed('claude', notify)
  p.change('claude', 'Notification', (g, l, all) => { g.hooks[0].timeout = 20; all.Stop[0].hooks[0].timeout = 30 })
  const m = await p.see(hook)
  assert.deepEqual([m.keep, m.tools[0].diff], ['free', [
    { at: 'Notification', timeout: { was: 5, now: 20 }, hidden: [] }, { at: 'Stop', timeout: { was: 5, now: 30 }, hidden: [] }]])
  assert.ok((await p.run('keep', 'claude', { hook, mark: m.mark })).ok)
  const s = await p.run('set', tools, { hook, def: notify })
  assert.deepEqual([s.ok, s.asked.targets.map(x => x.rows)], [true, [[{ at: 'Notification', name: 'time', was: 20, now: 20 }, { at: 'Stop', name: 'time', was: 30, now: 30 }], []]])
  assert.deepEqual([p.read('claude').Notification[0].hooks[0].timeout, p.read('claude').Stop[0].hooks[0].timeout], [20, 30])
  assert.deepEqual((await p.see(hook)).tools.map(x => x.limits), [[{ at: 'Notification', seconds: 20 }, { at: 'Stop', seconds: 30 }], []])
  // Its own filter word
  p.change('claude', 'Notification', g => { delete g.matcher })
  assert.deepEqual((await p.see(hook)).tools[0].diff, [{ at: 'Notification', filter: { was: 'permission_prompt', now: 'any' }, hidden: [] }])
})

test('Deleted by hand in one app: restoring brings it back once, a set without that app leaves it out', async t => {
  for (const tool of tools) {
    const p = await ready(t)
    const hook = await p.managed(tools)
    const good = p.text(tool)
    p.change(tool, 'PostToolUse', (g, l) => { l.length = 0 })
    const m = await p.see(hook)
    assert.deepEqual([m.keep, m.tools.map(x => x.diff)], ['part', tools.map(x => (x === tool ? [{ at: 'PostToolUse', gone: true }] : null))])
    const r = await p.run('restore', tool, { hook })
    assert.deepEqual([r.ok, r.asked.targets[0].before, r.asked.targets[0].entry, p.read(tool)], [true, null, null, JSON.parse(good).hooks])
    assert.deepEqual((await p.run('restore', tool, { hook })).why, ['edited'])
    p.change(tool, 'PostToolUse', (g, l) => { l.length = 0 })
    const other = tools.find(x => x !== tool)
    const s = p.order('set', other, { hook, def: { ...command, command: null } })
    await p.beat()
    assert.deepEqual(p.ask(s.id).targets.filter(x => x.tool === tool).map(x => [x.forget, x.gone]), [[true, true]])
    await p.allow(s)
    assert.ok(s.results.every(x => x.ok))
    assert.equal(states(await p.see(hook)), other + ' on')
    // Edited, not gone: the entry stays, and the question does not say that nothing is there.
    p.change(other, 'PostToolUse', g => { g.hooks[0].async = true })
    const d = await p.run('delete', other, { hook })
    assert.deepEqual([d.ok, p.read(other).PostToolUse.length], [true, 1])
  }
})

test('An exact copy of our entry stays when ours is switched off or deleted', async t => {
  for (const tool of tools) {
    const p = await ready(t)
    const hook = await p.managed(tool)
    const [ours] = p.read(tool).PostToolUse
    p.change(tool, 'PostToolUse', (g, l) => l.push(structuredClone(g)))
    assert.equal(states(await p.see(hook)), tool + ' on')
    for (const action of ['off', 'on', 'delete']) {
      if (action === 'on') p.change(tool, 'PostToolUse', (g, l, all) => { all.PostToolUse = l.filter(x => !x.hooks.length) })
      if (action === 'delete') p.change(tool, 'PostToolUse', (g, l) => l.push(structuredClone(ours)))
      const o = await p.run(action, tool, { hook })
      assert.ok(o.ok, [tool, action, o.why].join(' '))
      if (action !== 'on') assert.equal(groupsOf(p.read(tool)).length, 1, tool + ' ' + action)
    }
  }
})

test('Restoring says what goes: the whole entry, settings, rules, time limit and filter', async t => {
  const p = await ready(t)
  const hook = await p.managed('claude', protect)
  p.change('claude', 'PreToolUse', g => {
    code(g.hooks[0], c => c.replace("'.env',", "'*.pem',"))
    Object.assign(g.hooks[0], { timeout: 99, async: true })
    g.matcher = 'Write'
  })
  const r = await p.run('restore', 'claude', { hook })
  const [target] = r.asked.targets
  const at = 'PreToolUse'
  assert.deepEqual([target.rows, target.loses], [[{ at, name: 'time', was: 99, now: 10 }, { at, name: 'filter', was: 'Write', now: 'Edit|Write|NotebookEdit' }], ['async']])
  assert.deepEqual([r.asked.before.rules, r.asked.rules, r.asked.replaces, r.asked.unread], [['*.pem', '*.key'], ['.env', '*.key'], false, false])
  assert.deepEqual(JSON.parse(target.entry).PreToolUse[0].hooks[0].async, true)
  // For a list that is taken over it is the other way round.
  p.change('claude', 'PreToolUse', g => code(g.hooks[0], c => c.replace("'.env',", "'*.pem',")))
  const k = await p.run('keep', 'claude', { hook, mark: (await p.see(hook)).mark })
  assert.deepEqual([k.ok, k.asked.before.rules, k.asked.rules], [true, ['.env', '*.key'], ['*.pem', '*.key']])
  const m = await p.see(hook)
  assert.deepEqual([m.rules, m.version, states(m)], [['*.pem', '*.key'], 1, 'claude on'])
  // A check with other code cannot be compared.
  p.change('claude', 'PreToolUse', g => code(g.hooks[0], c => c + ';1'))
  const o = p.order('restore', 'claude', { hook })
  await p.beat()
  assert.deepEqual([p.ask(o.id).before.rules, p.ask(o.id).rules, p.ask(o.id).unread], [null, ['*.pem', '*.key'], true])
})

test('Codex: the place of an entry before and after the restoring', async t => {
  for (const [name, change, moved] of [
    ['time limit', g => { g.hooks[0].timeout = 9 }, false],
    ['another one in front', (g, l) => { g.hooks[0].timeout = 9; l.unshift({ hooks: [F] }) }, false],
    ['gone, last', (g, l) => { l.length = 0 }, false],
    ['gone, empty place left', (g, l) => { l[0] = { hooks: [] }; l.push({ hooks: [F] }) }, false],
    ['gone, others there', (g, l) => { l[0] = { hooks: [F] }; l.push({ hooks: [{ ...F, timeout: 3 }] }) }, true],
    ['other moment', (g, l, all) => { all.Stop = [l.pop()] }, true],
    ['handlers turned round', g => { g.hooks.reverse() }, true]
  ]) {
    const p = await ready(t)
    const hook = await p.managed('codex')
    p.change('codex', 'PostToolUse', change)
    await p.beat()
    const r = await p.run('restore', 'codex', { hook })
    assert.deepEqual([r.ok, r.asked.targets[0].moved, r.asked.targets[0].staysMoved], [true, moved, false], name)
  }
})

test('A batch file with another argument can be taken over, also in the form for Codex', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-batch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  writeFileSync(join(dir, 'lint.cmd'), '@exit /b 0')
  for (const tool of tools) {
    const p = await ready(t, { path: [dir] })
    const hook = await p.managed(tool, { command: 'lint a "b c"' })
    p.change(tool, 'PostToolUse', g => { g.hooks[0].command = g.hooks[0].command.replace(/ "?a"? /, x => x.replace('a', 'zz')) })
    const m = await p.see(hook)
    assert.equal(m.keep, 'ask', tool)
    const edited = p.read(tool)
    assert.ok((await p.run('keep', tool, { hook, mark: m.mark })).ok)
    assert.match(p.record().hooks[0].command, /^lint .*zz/)
    assert.ok((await p.run('off', tool, { hook })).ok && (await p.run('on', tool, { hook })).ok)
    assert.deepEqual(groupsOf(p.read(tool)), groupsOf(edited))
  }
})

test('Nothing is written without a yes, and an order whose start got lost never runs later', { timeout: 120000 }, async t => {
  for (const [action, edit] of [['restore', g => { g.hooks[0].timeout = 10 }], ['keep', g => add(g.hooks[0], '--more')]])
    for (const [name, act] of Object.entries({
      declined: (p, o) => p.view.answer({ action: 'hookDeny', id: o.id }),
      'not me': (p, o) => p.view.answer({ action: 'hookNotMe', id: o.id }),
      'wrong hash': (p, o) => p.view.answer({ action: 'hookAllow', id: o.id, hash: 'x' }),
      withdrawn: async (p, o) => {
        p.orders.length = 0
        await p.allow(o)
      },
      restart: async p => { await p.start(); await p.beat() },
      offline: async (p, o) => {
        p.online = false
        await p.allow(o)
        p.online = true
      },
      'lost start': async (p, o) => {
        p.lose = true
        await p.allow(o)
        assert.equal(o.state, 'running')
        for (let i = 0; i < 2; i++) await p.beat()
        assert.equal(o.results[0].reason, 'interrupted')
      }
    }))
      for (const tool of tools) {
        const at = [action, name, tool].join(' ')
        const p = await ready(t)
        const hook = await p.managed(tool)
        p.change(tool, 'PostToolUse', edit)
        const text = p.text(tool)
        const { mark } = await p.see(hook)
        const known = JSON.stringify(p.record().hooks)
        const o = p.order(action, tool, { hook, mark: action === 'keep' ? mark : undefined })
        await p.beat()
        assert.equal(p.ask(o.id).state, 'ask', at)
        await act(p, o)
        assert.deepEqual([p.text(tool), JSON.stringify(p.record().hooks)], [text, known], at)
      }
})

test('A lost start of a keep without a question: it runs if it still fits, and never without the yes it now needs', async t => {
  for (const later of [null, g => add(g.hooks[0], '--more')]) {
    const p = await ready(t)
    const hook = await p.managed('claude')
    p.change('claude', 'PostToolUse', g => { g.hooks[0].timeout = 10 })
    const o = p.order('keep', 'claude', { hook, mark: (await p.see(hook)).mark })
    p.lose = true
    await p.beat()
    assert.equal(o.state, 'running')
    if (later) p.change('claude', 'PostToolUse', later)
    await p.beat()
    assert.equal(o.results[0].ok, !later)
    assert.equal(p.record().hooks[0].tools.claude.entries[0].group.hooks[0].timeout, later ? 60 : 10)
  }
})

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
  const end = () => {
    fs.rename = rename
    syncBuiltinESMExports()
    p.onPost = undefined
  }
  t.after(end)
  fs.rename = async (from, to) => {
    if (!String(to).startsWith(p.home)) return rename(from, to)
    shot('before ' + to.split(/[\\/]/).at(-1))
    await rename(from, to)
    shot('after ' + to.split(/[\\/]/).at(-1))
  }
  syncBuiltinESMExports()
  p.onPost = async m => shot('post ' + m.step)
  return { shots, end }
}

for (const action of ['keep', 'restore'])
  test(`A crash at any moment of "${action}": file, record and answer fit together afterwards`, { timeout: 240000 }, async t => {
    for (const tool of tools) {
      const p = await ready(t)
      const hook = await p.managed(tool)
      p.change(tool, 'PostToolUse', g => {
        if (action === 'keep') return add(g.hooks[0], '--more')
        g.hooks[0].timeout = 10
        g.hooks.push(F)
      })
      const before = p.text(tool)
      const { mark } = await p.see(hook)
      const o = p.order(action, tool, { hook, mark: action === 'keep' ? mark : undefined })
      await p.beat()
      const film = recorder(t, p)
      await p.allow(o)
      await p.beat()
      film.end()
      assert.ok(o.results[0].ok)
      const done = p.text(tool)
      assert.ok(film.shots.length > 4)
      for (const shot of film.shots) {
        const at = [action, tool, shot.name].join(' ')
        const q = desk(t, shot)
        await q.start()
        for (let i = 0; i < 2; i++) await q.beat()
        const m = await q.see(hook)
        const order = q.orders.find(x => x.id === o.id)
        const text = q.text(tool)
        assert.ok([before, done].includes(text), at)
        // Taken over or put back means on, everything else is still an edited entry.
        const through = m.tools[0].state === 'on'
        if (action === 'restore') assert.equal(through, text === done, at)
        else assert.equal(text, before, at)
        // Without a start the question comes again.
        if (order.state === 'closed') assert.equal(order.results[0].ok, through, at)
        else assert.deepEqual([order.state, through, q.ask(order.id).state], ['waiting', false, 'ask'], at)
      }
    }
  })

test('A comparison that cannot be made is not reported', async t => {
  const p = await ready(t)
  const hook = await p.managed(tools)
  for (const tool of tools) p.change(tool, 'PostToolUse', g => { g.hooks[0].timeout = 10 })
  // Off: nothing is in the file. Broken or gone: nobody knows.
  writeFileSync(p.files.codex, '{')
  let m = await p.see(hook)
  assert.deepEqual([m.keep, m.tools.map(x => !!x.diff)], ['free', [true, false]])
  rmSync(join(p.home, 'x'), { recursive: true })
  m = await p.see(hook)
  assert.deepEqual([states(m), m.tools.map(x => !!x.diff)], ['claude changed,codex missing', [true, false]])
  mkdirSync(join(p.home, 'x'))
  assert.ok((await p.run('restore', 'claude', { hook })).ok)
  assert.ok((await p.run('off', 'claude', { hook })).ok)
  m = await p.see(hook)
  assert.deepEqual([m.tools[0].state, m.tools[0].diff], ['off', null])
  assert.deepEqual((await p.run('restore', 'claude', { hook })).why, ['edited'])
})

test('An older server gets no new field, and an edited note is an entry of its own there', async t => {
  const p = await ready(t)
  p.foreign = false
  const hook = await p.managed('claude')
  p.change('claude', 'PostToolUse', g => { g.hooks[1].timeout = 9 })
  const report = await p.report()
  assert.deepEqual(Object.keys(report.managed[0]).sort(), ['file', 'filter', 'hook', 'moments', 'more', 'program', 'recipe', 'rules', 'tools', 'version'])
  assert.deepEqual(report.managed[0].tools, [{ tool: 'claude', state: 'changed', records: true }])
  assert.deepEqual(report.hooks.map(h => h.hook), [hook, null])
})

test('Whatever somebody typed, the report has none of it and never fails', { timeout: 120000 }, async t => {
  let seed = 7
  const random = n => (seed = (seed * 48271) % 2147483647) % n
  const pick = list => list[random(list.length)]
  for (let round = 0; round < 150; round++) {
    const p = await ready(t)
    const tool = pick(tools)
    const [def] = defs[pick(Object.keys(defs))]
    const hook = await p.managed(tool, def)
    const all = p.read(tool)
    const dirty = () => pick(['SECRET && x', '--key=SECRET', 'C:\\SECRET\\a.mjs', '$SECRET', '"SECRET', '/SECRET/', '#SECRET', 'SECRET\n', null, 5, {}, ['SECRET']])
    for (let i = 1 + random(3); i--;) {
      const event = pick(Object.keys(all).filter(e => all[e].length))
      const [group] = all[event]
      const h = group.hooks[0]
      if (!h || typeof h !== 'object') continue
      pick([() => { group.matcher = '^' + dirty() }, () => { if (h.args?.push) h.args.push(dirty()); else h.command += ' ' + dirty() }, () => { h.timeout = dirty() }, () => { h.statusMessage = dirty() },
        () => { h['kSECRET'] = dirty() }, () => { group.kSECRET = 1 }, () => { group.hooks.push({ type: 'command', command: dirty() }) }, () => { h.args = ['-e', dirty()] },
        () => { h.command = dirty(); delete h.args }, () => { group.hooks[0] = dirty() }, () => { all[event + '-SECRET'] = all[event]; delete all[event] }])()
    }
    const edited = JSON.stringify(all)
    p.write(tool, all)
    const count = p.reports.length
    const report = await p.report()
    assert.ok(p.reports.length > count, edited)
    // The names of a program and of a file are the short form of every hook.
    const text = JSON.stringify(report, (key, value) => (['program', 'file'].includes(key) ? undefined : value))
    assert.ok(!text.includes('SECRET'), edited + '\n' + text)
    const m = report.managed.find(x => x.hook === hook)
    assert.equal(!!m?.tools[0].diff, m?.tools[0].state === 'changed', edited)
  }
})

test('What counts as a key or a password is the same as in Pinbase', () => {
  const { secret, clean } = JSON.parse(readFileSync(new URL('hook-secrets.vectors.json', import.meta.url), 'utf8'))
  for (const text of secret) assert.ok(looksSecret(text), text)
  for (const text of clean) assert.ok(!looksSecret(text), text)
})
