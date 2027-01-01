import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { limits } from './limits.mjs'
import { client, workspace } from './test/client.mjs'
import { fakeAgent, puppet } from './test/fake-agent.mjs'

/** A chat whose agent does what the test says: {c, w, p, id} */
async function begin(t, { text = 'Los', rights = 'ask', ...options } = {}) {
  const w = workspace(), p = puppet(options), c = client(w.root, { agent: p.agent })
  t.after(() => c.core.close())
  await c.ask('hello')
  const id = await c.start(w.project, text, { rights })
  await c.until(() => p.said('send').length)
  return { w, p, c, id, sends: n => c.until(() => p.said('send').length >= n && p.said('send')[n - 1][1]) }
}
const file = (w, name = 'neu.txt', more = {}) => ({ kind: 'file', simple: true,
  changes: [{ path: join(w.project, name), kind: 'add', added: 1, removed: 0, lines: [['+', 1, 'Hallo']], cut: 0 }], ...more })
async function askFor(run, n = 1) {
  run.p.tell('step', { id: 's' + n, kind: 'change', state: 'running', path: join(run.w.project, n + '.txt') })
  run.p.tell('ask', { id: 'q' + n, step: 's' + n, ...file(run.w, n + '.txt') })
  return run.c.until(() => run.c.list('ask').filter(item => item.state === 'open').length >= n && run.c.list('ask').at(-1))
}
const refused = (promise, code) => assert.rejects(promise, { message: code })
const lines = (w, id) => readFileSync(join(w.root, id, 'log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
const stored = (w, id) => JSON.parse(readFileSync(join(w.root, id, 'chat.json'), 'utf8'))

test('Was nur einmal je Chat gesagt werden soll, steht dort nur einmal, auch nach einem Neustart', async t => {
  const run = await begin(t), codes = c => c.list('note').map(item => item.code)
  const say = p => {
    for (const code of ['askRead', 'askRead', 'ownRules']) p.tell('note', { code, once: true })
    for (let i = 0; i < 2; i++) p.tell('note', { code: 'stale' })
    p.tell('end', { code: 'done' })
  }
  say(run.p)
  await run.c.state(run.id, 'idle')
  assert.deepEqual(codes(run.c), ['askRead', 'ownRules', 'stale', 'stale'])
  await run.c.core.close()
  const p = puppet(), next = client(run.w.root, { agent: p.agent })
  t.after(() => next.core.close())
  await next.ask('hello')
  await next.open(run.id)
  await next.ask('chat.send', { chat: run.id, text: 'Mehr', files: [] })
  await next.until(() => p.said('send').length)
  say(p)
  await next.state(run.id, 'idle')
  assert.deepEqual(codes(next), ['askRead', 'ownRules', 'stale', 'stale', 'stale', 'stale'])
})

test('In jedem Zustand geht nur, was dort erlaubt ist', async t => {
  const reach = {
    idle: run => run.p.tell('end', { code: 'done' }),
    working: () => {},
    asking: run => askFor(run),
    stopping: run => run.c.ask('chat.stop', { chat: run.id }),
    held: run => run.p.tell('end', { code: 'failed' }),
    full: run => run.p.tell('end', { code: 'full', summary: 'Kurz' }),
    lost: run => run.p.tell('end', { code: 'lost' })
  }
  const actions = {
    'chat.send': { text: 'Mehr', files: [] }, 'chat.retry': {}, 'chat.stop': {}, 'chat.unqueue': {},
    'chat.answer': { i: null, yes: false }, 'chat.rights': { rights: 'write' }, 'chat.rename': { title: 'Neu' },
    'chat.draft': { text: 'Halb', files: [] }
  }
  const allowed = {
    idle: ['chat.send', 'chat.rights'], working: ['chat.send', 'chat.stop', 'chat.rights'],
    asking: ['chat.send', 'chat.stop', 'chat.answer', 'chat.rights'], stopping: ['chat.rights'],
    held: ['chat.send', 'chat.retry', 'chat.rights'], full: [], lost: []
  }
  for (const [state, go] of Object.entries(reach)) {
    for (const [action, fields] of Object.entries(actions)) {
      const run = await begin(t)
      await go(run)
      await run.c.state(run.id, state)
      const asked = run.c.ask(action, { chat: run.id, ...fields })
      if ([...allowed[state], 'chat.rename', 'chat.draft'].includes(action)) await asked.catch(error => assert.fail(state + ' ' + action + ' ' + error.message))
      else {
        await refused(asked, 'state')
        assert.equal(run.c.chats.get(run.id).state, state, action)
      }
      await run.c.core.close()
    }
  }
})

test('Jede Art zu enden führt in den richtigen Zustand und hinterlässt genau einen Eintrag', async t => {
  const ends = { done: 'idle', stopped: 'idle', full: 'full', lost: 'lost', login: 'held', limit: 'held', credit: 'held', busy: 'held', offline: 'held',
    input: 'held', model: 'held', old: 'held', folder: 'held', stuck: 'held', failed: 'held', erfunden: 'held' }
  for (const [code, state] of Object.entries(ends)) {
    const { c, p, id, w } = await begin(t)
    p.tell('end', { code, why: 'repeat', until: 5, summary: 'Kurz' })
    for (const other of ['failed', 'done', 'full']) p.tell('end', { code: other })
    const chat = await c.state(id, state)
    await c.ask('chat.rename', { chat: id, title: 'Danach' })
    const end = c.list('end')
    assert.equal(end.length, code === 'done' ? 0 : 1, code)
    assert.equal(lines(w, id).filter(line => line.t === 'end').length, end.length)
    const known = code === 'erfunden' ? 'failed' : code
    if (end[0]) assert.equal(end[0].code, known)
    assert.equal(end[0]?.why, code === 'stuck' ? 'repeat' : undefined)
    assert.equal(end[0]?.summary, code === 'full' ? 'Kurz' : undefined)
    assert.equal(chat.why, state === 'held' ? known : null)
    assert.equal(chat.unread, code !== 'stopped')
    assert.deepEqual(c.messages.filter(m => m.host === 'notice').map(m => m.kind), code === 'done' ? ['done'] : state === 'held' ? ['waits'] : [])
    assert.deepEqual([stored(w, id).state, stored(w, id).since], [state, null])
    await c.core.close()
  }
})

test('Anhalten gilt auch, wenn der Lauf im selben Moment anders endet', async t => {
  for (const [code, state, shown] of [['done', 'idle', 'stopped'], ['failed', 'idle', 'stopped'], ['stopped', 'idle', 'stopped'], ['full', 'full', 'full'], ['lost', 'lost', 'lost']]) {
    const { c, p, id } = await begin(t)
    const stopped = c.ask('chat.stop', { chat: id })
    await delay(0)
    p.tell('end', { code })
    await stopped
    await c.state(id, state)
    assert.deepEqual(c.list('end').map(end => end.code), [shown], code)
    await c.core.close()
  }
  // The end came first, so there is nothing left to stop.
  const { c, p, id } = await begin(t)
  p.tell('end', { code: 'done' })
  await refused(c.ask('chat.stop', { chat: id }), 'state')
  assert.equal(c.list('end').length, 0)
})

test('Fragt der Agent noch während des Anhaltens, ist es ein Nein ohne Karte', async t => {
  const run = await begin(t, { rights: 'write' }), { c, p, id } = run
  await c.ask('chat.stop', { chat: id })
  p.tell('ask', { id: 'q', step: 's', ...file(run.w) })
  await c.until(() => p.said('answer').length)
  assert.deepEqual([p.said('answer')[0].slice(1), c.list('ask')], [['q', { yes: false }], []])
  p.tell('end', { code: 'stopped' })
  await c.state(id, 'idle')
})

test('Ein Schritt, der beim Anhalten noch lief, ist nicht fehlgeschlagen', async t => {
  const { c, p, id } = await begin(t)
  for (const step of ['vorher', 'gemeldet', 'offen']) p.tell('step', { id: step, kind: 'program', target: step, state: 'running' })
  p.tell('step', { id: 'vorher', kind: 'program', state: 'failed' })
  await c.until(() => c.list('step').some(step => step.state === 'failed'))
  await c.ask('chat.stop', { chat: id })
  p.tell('step', { id: 'gemeldet', kind: 'program', state: 'failed' })
  p.tell('end', { code: 'stopped' })
  await c.state(id, 'idle')
  assert.deepEqual(c.list('step').map(step => step.state), ['failed', 'stopped', 'stopped'])
  await c.open(id)
  assert.deepEqual([c.list('step').map(step => step.state), c.list('end')[0].changed], [['failed', 'stopped', 'stopped'], 'maybe'])
})

test('Anhalten geht, während der Agent noch startet', async t => {
  const calls = [], w = workspace(), c = client(w.root, { agent: fakeAgent({ calls }) })
  t.after(() => c.core.close())
  await c.ask('hello')
  const { pick } = await c.pick('folder', w.project)
  const created = c.ask('chat.create', { project: null, pick, agent: 'claude', rights: 'ask', text: '#lang', files: [] })
  const { chat } = await created
  await c.ask('chat.stop', { chat: chat.id })
  await c.state(chat.id, 'idle')
  assert.deepEqual(calls.map(call => call.name).filter(name => name !== 'child'), ['open', 'send', 'stop'])
  await c.open(chat.id)
  assert.deepEqual(c.list('end').map(end => end.code), ['stopped'])
})

test('Antwortet der Agent nicht auf Anhalten, endet der Lauf nach fünf Sekunden trotzdem', async t => {
  const { c, p, id, sends } = await begin(t)
  p.tell('text', { id: 'a', add: 'Halbe Antw' })
  await c.ask('chat.stop', { chat: id })
  const from = Date.now()
  await c.state(id, 'idle')
  assert.ok(Date.now() - from > 4500 && Date.now() - from < 6500)
  assert.equal(p.said('close').length, 1)
  assert.deepEqual(c.list('end').map(end => end.code), ['stopped'])
  assert.equal(c.list('text')[0].text, 'Halbe Antw')
  // What still comes from the ended program does not count.
  p.tell('end', { code: 'failed' })
  await c.ask('chat.send', { chat: id, text: 'Weiter', files: [] })
  await sends(2)
  assert.equal(p.said('open').length, 2)
  p.tell('text', { id: 'b', add: 'alt' }, 1)
  p.tell('end', { code: 'failed' }, 1)
  p.tell('text', { id: 'c', add: 'neu' })
  p.tell('end', { code: 'done' })
  await c.state(id, 'idle')
  assert.deepEqual(c.list('text').map(item => item.text), ['Halbe Antw', 'neu'])
})

test('Offene Schritte und Fragen sind nach dem Ende geschlossen', async t => {
  const run = await begin(t), { c, p, id, w } = run
  p.tell('step', { id: 'x', kind: 'read', state: 'running', path: join(w.project, 'a.txt') })
  await askFor(run)
  p.tell('end', { code: 'failed' })
  await c.state(id, 'held')
  assert.deepEqual(c.list('step').map(step => step.state), ['failed', 'declined'])
  assert.deepEqual(c.list('ask').map(ask => ask.state), ['gone'])
  assert.deepEqual(lines(w, id).filter(line => line.t === 'ask').map(line => line.state), ['open', 'gone'])
})

test('Eine Nachricht während der Arbeit wartet und geht danach von selbst los', async t => {
  const { c, p, id, sends } = await begin(t)
  await c.ask('chat.draft', { chat: id, text: 'Eins', files: [] })
  assert.deepEqual(await c.ask('chat.send', { chat: id, text: 'Eins', files: [] }), { queued: true })
  assert.deepEqual(await c.ask('chat.send', { chat: id, text: 'Zwei', files: [] }), { queued: true })
  assert.deepEqual(c.chats.get(id).queued, { text: 'Eins\n\nZwei', files: [] })
  await c.ask('chat.draft', { chat: id, text: 'Halb getippt', files: [] })
  p.tell('session', { id: 'k', started: true })
  p.tell('end', { code: 'done' })
  assert.equal((await sends(2)).text, 'Eins\n\nZwei')
  assert.equal(c.chats.get(id).state, 'working')
  assert.equal(c.chats.get(id).queued, null)
  assert.ok(!c.messages.some(m => m.on === 'chat' && m.chat.state === 'idle'))
  assert.ok(!c.messages.some(m => m.host === 'notice'))
  assert.deepEqual(c.list('user').map(item => item.text), ['Los', 'Eins\n\nZwei'])
  // The field keeps what was typed after sending.
  assert.equal((await c.ask('chat.open', { chat: id })).draft.text, 'Halb getippt')
})

test('In jedem anderen Fall kommt die wartende Nachricht zurück ins Feld', async t => {
  for (const code of ['stopped', 'failed', 'limit', 'full', 'lost', 'input']) {
    const { c, p, id, w } = await begin(t, { text: 'Erste' })
    await c.ask('chat.send', { chat: id, text: 'Wartet', files: [] })
    await c.ask('chat.draft', { chat: id, text: 'Getippt', files: [] })
    if (code === 'stopped') await c.ask('chat.stop', { chat: id })
    p.tell('end', { code: code === 'stopped' ? 'done' : code })
    await c.until(() => c.chats.get(id).state !== 'working' && c.chats.get(id).state !== 'stopping')
    const text = (code === 'input' ? 'Erste\n\n' : '') + 'Wartet\n\nGetippt'
    assert.equal((await c.ask('chat.open', { chat: id })).draft.text, text, code)
    assert.equal(stored(w, id).queued, null)
    // By then it no longer waits, so the window never shows it twice.
    const at = c.messages.findIndex(m => m.on === 'draft')
    assert.equal(c.messages[at].add.text, 'Wartet')
    assert.equal(c.messages.slice(0, at).findLast(m => m.on === 'chat').chat.queued, null, code)
    assert.equal(p.said('send').length, 1)
    await c.core.close()
  }
})

test('Die wartende Nachricht lässt sich zurückholen, mit Anhang', async t => {
  const { c, id, w } = await begin(t)
  const { files } = await c.pick('files', join(w.project, 'a.txt'), id)
  await c.ask('chat.send', { chat: id, text: 'Sieh nach', files: [{ key: files[0].key }] })
  assert.deepEqual(c.chats.get(id).queued, { text: 'Sieh nach', files: [{ name: 'a.txt', kind: 'text' }] })
  await c.ask('chat.unqueue', { chat: id })
  const { add } = c.messages.find(m => m.on === 'draft')
  assert.equal(add.text, 'Sieh nach')
  assert.deepEqual(await c.ask('chat.send', { chat: id, text: add.text, files: [{ key: add.files[0].key }] }), { queued: true })
  await refused(c.ask('chat.send', { chat: id, text: 'x', files: [{ key: 'erfunden' }] }), 'unknown')
})

test('Ein Entwurf bleibt nach dem Schließen des Fensters, samt Anhang', async t => {
  const w = workspace()
  let c = client(w.root)
  await c.ask('hello')
  const id = await c.start(w.project, '#text')
  await c.state(id, 'idle')
  writeFileSync(join(w.base, 'draussen.txt'), 'Von außen')
  const { files } = await c.pick('files', join(w.base, 'draussen.txt'), id)
  await c.ask('chat.draft', { chat: id, text: 'Halb', files: [{ key: files[0].key }] })
  // Saving again must not copy again.
  await c.ask('chat.draft', { chat: id, text: 'Halb getippt', files: [{ key: files[0].key }] })
  await c.core.close()
  c = client(w.root)
  t.after(() => c.core.close())
  await c.ask('hello')
  const { draft } = await c.open(id)
  assert.equal(draft.text, 'Halb getippt')
  assert.deepEqual(draft.files.map(({ name, kind }) => ({ name, kind })), [{ name: 'draussen.txt', kind: 'text' }])
  assert.equal(stored(w, id).draft.files[0].path, '1-draussen.txt')
  await c.ask('chat.send', { chat: id, text: draft.text, files: [{ key: draft.files[0].key }] })
  await c.state(id, 'idle')
  assert.equal((await c.open(id)).draft, null)
  assert.deepEqual(c.list('user').at(-1).files, [{ name: 'draussen.txt', kind: 'text' }])
})

test('Noch einmal versuchen sendet dieselbe Nachricht ohne zweite Blase', async t => {
  const { c, p, id, w, sends } = await begin(t, { text: 'Bitte' })
  p.tell('session', { id: 'k', started: true })
  p.tell('end', { code: 'busy' })
  await c.state(id, 'held')
  await c.ask('chat.retry', { chat: id })
  assert.equal((await sends(2)).text, 'Bitte')
  assert.equal(c.list('user').length, 1)
  assert.deepEqual(c.list('end').map(end => [end.code, end.again]), [['busy', true]])
  assert.equal(c.chats.get(id).why, null)
  p.tell('end', { code: 'busy' })
  await c.until(() => c.list('end').length === 2)
  assert.deepEqual(c.list('end').map(end => end.again), [true, undefined])
  assert.equal(lines(w, id).filter(line => line.t === 'user').length, 1)
})

test('Was der Agent nie angenommen hat, steht vor der nächsten Nachricht', async t => {
  const { c, p, id, sends } = await begin(t, { text: 'Erstens' })
  p.tell('session', { id: 'k', started: false })
  p.tell('end', { code: 'failed' })
  await c.state(id, 'held')
  await c.ask('chat.send', { chat: id, text: 'Zweitens', files: [] })
  assert.equal((await sends(2)).text, 'Erstens\n\nZweitens')
  p.tell('session', { id: 'k', started: true })
  p.tell('end', { code: 'done' })
  await c.state(id, 'idle')
  await c.ask('chat.send', { chat: id, text: 'Drittens', files: [] })
  assert.equal((await sends(3)).text, 'Drittens')
})

test('Was angehalten wurde, geht nie mit der nächsten Nachricht mit', async t => {
  const { c, p, id, sends } = await begin(t, { text: 'Lösche alles' })
  await c.ask('chat.stop', { chat: id })
  p.tell('end', { code: 'stopped' })
  await c.state(id, 'idle')
  await c.ask('chat.send', { chat: id, text: 'Zeig die Liste', files: [] })
  assert.equal((await sends(2)).text, 'Zeig die Liste')
  p.tell('end', { code: 'failed' })
  await c.state(id, 'held')
  await c.ask('chat.send', { chat: id, text: 'Noch da?', files: [] })
  assert.equal((await sends(3)).text, 'Zeig die Liste\n\nNoch da?')
})

test('Eine niedrigere Stufe hält die Arbeit an, eine höhere gilt ab der nächsten Frage', async t => {
  for (const [from, to] of [['write', 'ask'], ['write', 'read'], ['ask', 'read']]) {
    const { c, p, id } = await begin(t, { rights: from })
    await c.ask('chat.rights', { chat: id, rights: to })
    assert.equal(c.chats.get(id).state, 'stopping')
    assert.equal(p.said('stop').length, 1)
    p.tell('end', { code: 'stopped' })
    await c.state(id, 'idle')
    assert.equal(c.chats.get(id).rights, to)
    await c.core.close()
  }
  const { c, p, id, w } = await begin(t)
  await c.ask('chat.rights', { chat: id, rights: 'write' })
  assert.equal(c.chats.get(id).state, 'working')
  p.tell('step', { id: 's', kind: 'change', state: 'running', path: join(w.project, 'neu.txt') })
  p.tell('ask', { id: 'q', step: 's', ...file(w) })
  await c.until(() => p.said('answer').length)
  assert.deepEqual(p.said('answer')[0].slice(1), ['q', { yes: true }])

  // A run that began with reading only stays that way.
  const other = await begin(t, { rights: 'read' })
  await other.c.ask('chat.rights', { chat: other.id, rights: 'write' })
  other.p.tell('ask', { id: 'q', step: 's', ...file(other.w) })
  await other.c.until(() => other.p.said('answer').length)
  assert.deepEqual(other.p.said('answer')[0].slice(1), ['q', { yes: false }])
  await other.c.ask('chat.rights', { chat: other.id, rights: 'ask' })
  assert.equal(other.c.chats.get(other.id).state, 'working')
})

test('Immer erlauben sagt Ja und stellt die Stufe um', async t => {
  const run = await begin(t), { c, p, id } = run
  const question = await askFor(run)
  assert.equal(question.always, true)
  await c.ask('chat.answer', { chat: id, i: question.i, yes: true, always: true })
  assert.deepEqual(p.said('answer')[0].slice(1), ['q1', { yes: true }])
  assert.equal(c.chats.get(id).rights, 'write')
  assert.equal(c.chats.get(id).state, 'working')
  await refused(c.ask('chat.answer', { chat: id, i: question.i, yes: true }), 'state')

  p.tell('ask', { id: 'p', step: 'sp', kind: 'program', command: 'npm test', simple: false })
  const program = await c.question()
  assert.equal(program.always, false)
  await refused(c.ask('chat.answer', { chat: id, i: program.i, yes: true, always: true }), 'invalid')
  assert.equal(c.chats.get(id).state, 'asking')
})

test('Was für eine Frage zu lang ist, wird mit einem Satz abgelehnt, eine erlaubte Änderung nicht', async t => {
  const long = 'x'.repeat(limits.ask + 1), half = 'x'.repeat(limits.ask / 2), changes = (w, ...lines) => [{ ...file(w).changes[0], lines: lines.map((line, i) => ['+', i + 1, line]) }]
  const { c, p, id, w } = await begin(t, { rights: 'write' })
  p.tell('ask', { id: 'q', step: 's', ...file(w, 'neu.txt', { changes: changes(w, long) }) })
  await c.until(() => p.said('answer').length)
  assert.deepEqual([p.said('answer')[0].slice(1), c.list('note')], [['q', { yes: true }], []])
  const asks = [{ kind: 'program', command: long }, { kind: 'other', detail: long }, { ...file(w), changes: changes(w, long), simple: false }, { ...file(w), changes: changes(w, half, half), simple: false }]
  for (const [n, ask] of asks.entries()) {
    p.tell('ask', { id: 'l' + n, step: 'l' + n, ...ask })
    await c.until(() => p.said('answer').length === n + 2 && c.list('note').length === n + 1)
    assert.deepEqual(p.said('answer').at(-1).slice(1), ['l' + n, { yes: false, long: true }])
  }
  assert.deepEqual([c.list('ask'), c.list('note').map(({ code }) => code), c.chats.get(id).state], [[], Array(4).fill('long'), 'working'])
  p.tell('ask', { id: 'z', step: 'z', kind: 'program', command: 'x'.repeat(limits.ask) })
  assert.equal((await c.question()).command.length, limits.ask)
})

test('Ein Text statt eines Ja lehnt ab und geht gleich mit', async t => {
  const run = await begin(t, { answer: (_, { text }) => !!text }), { c, p, id } = run
  await askFor(run)
  await c.ask('chat.draft', { chat: id, text: 'Lieber anders', files: [] })
  await c.ask('chat.answer', { chat: id, i: null, yes: false, text: 'Lieber anders', files: [] })
  assert.deepEqual(p.said('answer').map(call => call.slice(1)), [['q1', { yes: false, text: 'Lieber anders' }]])
  assert.equal(c.chats.get(id).state, 'working')
  assert.deepEqual(c.list('user').map(item => item.text), ['Los', 'Lieber anders'])
  assert.equal(c.chats.get(id).queued, null)
  assert.equal((await c.ask('chat.open', { chat: id })).draft, null)
  p.tell('step', { id: 's1', kind: 'change', state: 'failed' })
  p.tell('end', { code: 'done' })
  await c.state(id, 'idle')
  assert.equal(c.list('step')[0].state, 'declined')
})

test('Bei zwei Fragen sagt der Text zu beiden Nein, einmal mit Text', async t => {
  const run = await begin(t, { answer: (_, { text }) => !!text }), { c, p, id } = run
  await askFor(run, 1)
  await askFor(run, 2)
  assert.equal(c.messages.filter(m => m.host === 'notice').length, 1)
  await c.ask('chat.answer', { chat: id, i: null, yes: false, text: 'Beides nicht', files: [] })
  assert.deepEqual(p.said('answer').map(call => call.slice(1)), [['q1', { yes: false }], ['q2', { yes: false, text: 'Beides nicht' }]])
  assert.deepEqual(c.list('ask').map(ask => ask.state), ['no', 'no'])
  assert.equal(c.list('user').length, 2)
})

test('Eine von zwei Fragen beantwortet: der Chat wartet weiter', async t => {
  const run = await begin(t), { c, p, id } = run
  await askFor(run, 1)
  const second = await askFor(run, 2)
  await c.ask('chat.answer', { chat: id, i: second.i, yes: true })
  assert.equal(c.chats.get(id).state, 'asking')
  p.tell('asked', { id: 'q1' })
  await c.state(id, 'working')
  assert.deepEqual(c.list('ask').map(ask => ask.state), ['gone', 'yes'])
})

test('Kommt der Text beim Agenten nicht an oder hat er Anhänge, wartet er', async t => {
  const run = await begin(t), { c, p, id, w, sends } = run
  await askFor(run)
  await c.ask('chat.answer', { chat: id, i: null, yes: false, text: 'Später', files: [] })
  assert.equal(c.chats.get(id).queued.text, 'Später')
  assert.equal(c.list('user').length, 1)
  await askFor(run, 2).catch(() => {})
  await c.question()
  const { files } = await c.pick('files', join(w.project, 'a.txt'), id)
  await c.ask('chat.answer', { chat: id, i: null, yes: false, text: 'Mit Datei', files: [{ key: files[0].key }] })
  assert.deepEqual(p.said('answer').at(-1).slice(1), ['q2', { yes: false }])
  assert.deepEqual(c.chats.get(id).queued, { text: 'Später\n\nMit Datei', files: [{ name: 'a.txt', kind: 'text' }] })
  p.tell('end', { code: 'done' })
  const sent = await sends(2)
  assert.match(sent.text, /Später\n\nMit Datei$/)
  assert.equal(readFileSync(sent.files[0].path, 'utf8'), 'Inhalt A\n')
})

test('Erscheint die Frage beim Tippen, lehnt die Nachricht nichts ab', async t => {
  const run = await begin(t), { c, p, id } = run
  await askFor(run)
  await c.ask('chat.send', { chat: id, text: 'Übrigens', files: [] })
  assert.equal(c.chats.get(id).state, 'asking')
  assert.equal(p.said('answer').length, 0)
  assert.equal(c.chats.get(id).queued.text, 'Übrigens')
})

test('Antwortet der Agent auf den Text nicht, geht er nicht verloren und Anhalten bleibt möglich', async t => {
  const run = await begin(t, { answer: () => new Promise(() => {}) }), { c, id } = run
  await askFor(run)
  const answered = c.ask('chat.answer', { chat: id, i: null, yes: false, text: 'Hallo?', files: [] })
  const stopped = c.ask('chat.stop', { chat: id })
  await answered
  await stopped
  run.p.tell('end', { code: 'stopped' })
  await c.state(id, 'idle')
  assert.equal((await c.open(id)).draft.text, 'Hallo?')
})

test('Nimmt der Agent den Text erst spät mit, bekommt er ihn nicht noch einmal', async t => {
  for (const early of [true, false]) {
    let take
    const run = await begin(t, { answer: () => new Promise(resolve => { take = resolve }) }), { c, p, id, sends } = run
    p.tell('session', { id: 'k', started: true })
    await c.ask('chat.send', { chat: id, text: 'Oder Lieber b', files: [] })
    await askFor(run)
    await c.ask('chat.answer', { chat: id, i: null, yes: false, text: 'Lieber b', files: [] })
    assert.equal(c.chats.get(id).queued.text, 'Oder Lieber b\n\nLieber b')
    await c.ask('chat.send', { chat: id, text: 'Danke', files: [] })
    if (early) {
      take(true)
      await c.until(() => c.chats.get(id).queued.text === 'Oder Lieber b\n\nDanke')
      p.tell('end', { code: 'done' })
    } else {
      p.tell('end', { code: 'done' })
      take(true)
    }
    assert.equal((await sends(2)).text, 'Oder Lieber b\n\nDanke')
    assert.deepEqual(c.list('user').map(item => item.text), ['Los', 'Lieber b', 'Oder Lieber b\n\nDanke'])
  }
})

test('Textstücke kommen gebündelt an, ein Abriss beginnt neu', async t => {
  const { c, p, id, w } = await begin(t)
  p.tell('text', { id: 'a', add: 'Hal' })
  for (const add of 'lo Welt') p.tell('text', { id: 'a', add })
  await c.until(() => c.list('text')[0]?.text === 'Hallo Welt')
  assert.ok(c.messages.filter(m => m.on === 'text').length <= 2)
  assert.equal(c.list('text')[0].live, true)
  p.tell('slow', { code: 'offline' })
  await c.until(() => c.chats.get(id).slow === 'offline')
  p.tell('text', { id: 'a', text: '' })
  p.tell('slow', { code: null })
  p.tell('text', { id: 'a', add: 'Neu' })
  p.tell('text', { id: 'a', text: 'Neu begonnen' })
  p.tell('text', { id: 'b', add: 'Danach' })
  p.tell('end', { code: 'done' })
  await c.state(id, 'idle')
  assert.deepEqual(c.list('text').map(({ text, live }) => [text, live]), [['Neu begonnen', undefined], ['Danach', undefined]])
  assert.deepEqual(lines(w, id).filter(line => line.t === 'text').map(line => line.text), ['Neu begonnen', 'Danach'])
  assert.equal(c.chats.get(id).slow, null)
})

test('Ein Chat, der nicht offen ist, meldet nur seinen Zustand', async t => {
  const { c, p, id } = await begin(t)
  await c.ask('chat.close', { chat: id })
  const from = c.messages.length
  p.tell('text', { id: 'a', add: 'Unsichtbar' })
  await delay(80)
  p.tell('step', { id: 's', kind: 'read', state: 'running' })
  p.tell('end', { code: 'done' })
  await c.state(id, 'idle')
  assert.deepEqual([...new Set(c.messages.slice(from).map(m => m.on ?? m.host))].sort(), ['chat', 'notice', 'state'])
  assert.equal(c.chats.get(id).unread, true)
  await c.open(id)
  assert.equal(c.list('text')[0].text, 'Unsichtbar')
  await c.ask('chat.seen', { chat: id })
  assert.equal(c.chats.get(id).unread, false)
})

test('Mitten in einer Antwort geöffnet: der ganze Text bisher, danach nur das Neue', async t => {
  const { c, p, id } = await begin(t)
  p.tell('text', { id: 'a', add: 'Eins ' })
  await c.until(() => c.list('text')[0]?.text === 'Eins ')
  p.tell('text', { id: 'a', add: 'zwei ' })
  await c.open(id)
  assert.deepEqual(c.list('text').map(({ text, live }) => [text, live]), [['Eins zwei ', true]])
  p.tell('text', { id: 'a', add: 'drei' })
  await c.until(() => c.list('text')[0].text === 'Eins zwei drei')
  await delay(80)
  assert.equal(c.list('text')[0].text, 'Eins zwei drei')
})

test('Nach zehn Minuten Ruhe endet das Programm, die nächste Nachricht setzt fort', async t => {
  const real = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (task, ms, ...rest) => real(task, ms === 600_000 ? 20 : ms, ...rest))
  const { c, p, id, sends } = await begin(t)
  p.tell('session', { id: 'k', started: true })
  p.tell('end', { code: 'done' })
  await c.until(() => p.said('close').length === 1)
  await c.ask('chat.send', { chat: id, text: 'Weiter', files: [] })
  await sends(2)
  assert.deepEqual(p.said('open')[1][1].session, { id: 'k', started: true })
  // A run that takes longer is not idle.
  await delay(60)
  assert.equal(p.said('close').length, 1)
})

test('Sehr lange Antworten werden abgeschnitten', async t => {
  const { c, p, id } = await begin(t)
  p.tell('text', { id: 'a', add: 'x'.repeat(199_999) })
  p.tell('text', { id: 'a', add: 'yz' })
  p.tell('text', { id: 'a', add: 'mehr' })
  p.tell('end', { code: 'done' })
  await c.state(id, 'idle')
  assert.equal(c.list('text')[0].text.length, 200_000)
  assert.equal(c.list('text')[0].cut, true)
})

test('Ob etwas geändert wurde, steht am Ende', async t => {
  const cases = {
    none: [['read', 'done'], ['search', 'failed'], ['change', 'declined'], ['web', 'done']],
    some: [['program', 'done'], ['change', 'done']],
    maybe: [['program', 'done']]
  }
  for (const [changed, steps] of Object.entries(cases)) {
    const { c, p, id } = await begin(t)
    steps.forEach(([kind, state], i) => p.tell('step', { id: 's' + i, kind, state }))
    p.tell('end', { code: 'stuck', why: 'loop' })
    await c.state(id, 'held')
    assert.equal(c.list('end')[0].changed, changed)
    await c.core.close()
  }
})

test('Zwei Chats in einem Ordner: „nichts geändert“ steht dann nicht mehr fest', async t => {
  for (const [rights, changed] of [['ask', 'maybe'], ['read', 'none']]) {
    const w = workspace(), p = puppet(), c = client(w.root, { agents: { claude: p.agent, codex: fakeAgent() } })
    await c.ask('hello')
    const id = await c.start(w.project, 'Erster')
    await c.until(() => p.said('send').length)
    const { pick } = await c.pick('folder', w.project)
    const { chat } = await c.ask('chat.create', { project: null, pick, agent: 'codex', rights, text: '#lang', files: [] })
    assert.equal(chat.project, c.chats.get(id).project)
    p.tell('end', { code: 'failed' })
    await c.state(id, 'held')
    assert.equal(c.list('end')[0].changed, changed, rights)
    await c.core.close()
  }
})

test('Der ganze Weg mit dem nachgestellten Agenten: fragen, ändern, ablehnen, Programm', async t => {
  const w = workspace(), calls = [], c = client(w.root, { agent: fakeAgent({ calls }) })
  t.after(() => c.core.close())
  await c.ask('hello')
  const id = await c.start(w.project, '#lesen #aendern')
  let question = await c.question()
  await c.ask('chat.answer', { chat: id, i: question.i, yes: false })
  await c.state(id, 'idle')
  assert.equal(existsSync(join(w.project, 'notizen.txt')), false)
  assert.deepEqual(c.list('step').map(step => [step.kind, step.state]), [['read', 'done'], ['read', 'done'], ['change', 'declined']])

  await c.ask('chat.send', { chat: id, text: '#aendern', files: [] })
  question = await c.question()
  await c.ask('chat.answer', { chat: id, i: question.i, yes: true, always: true })
  await c.state(id, 'idle')
  await c.ask('chat.send', { chat: id, text: '#aendern', files: [] })
  await c.until(() => c.list('text').length === 3 && c.chats.get(id).state === 'idle')
  assert.equal(readFileSync(join(w.project, 'notizen.txt'), 'utf8'), 'Neue Zeile\nNeue Zeile\n')
  assert.equal(c.list('ask').length, 2)

  await c.ask('chat.send', { chat: id, text: '#programm', files: [] })
  question = await c.question()
  assert.deepEqual([question.command, question.always], ['npm test', false])
  await c.ask('chat.answer', { chat: id, i: question.i, yes: true })
  await c.state(id, 'idle')
  const step = c.list('step').at(-1)
  assert.deepEqual((await c.ask('step.detail', { chat: id, i: step.i })).detail, { command: 'npm test', output: 'eins\nzwei\ndrei\nvier\nfünf\n' })
  await refused(c.ask('step.detail', { chat: id, i: question.i }), 'unknown')
})
