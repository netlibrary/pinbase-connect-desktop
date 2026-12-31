import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { chatFiles, nextTitle, titleOf } from './store.mjs'
import { client, workspace } from './test/client.mjs'
import { fakeAgent, puppet } from './test/fake-agent.mjs'

const refused = (promise, code) => assert.rejects(promise, { message: code })
const log = (w, id) => readFileSync(join(w.root, id, 'log.jsonl'), 'utf8')
const json = (...way) => JSON.parse(readFileSync(join(...way), 'utf8'))

/** From now on writing fails for files whose name fits, like on a full disk. Returns how to end that. */
function fullDisk(names, { partly = false } = {}) {
  const real = fs.open
  mock.method(fs, 'open', async (path, flags, ...rest) => {
    const handle = await real(path, flags, ...rest)
    if (flags === 'r' || !names.test(String(path))) return handle
    const fail = async text => {
      if (partly) await fs.appendFile(path, String(text).slice(0, 20))
      throw Object.assign(Error('full'), { code: 'ENOSPC' })
    }
    handle.writeFile = handle.appendFile = fail
    return handle
  })
  syncBuiltinESMExports()
  return () => { mock.restoreAll(); syncBuiltinESMExports() }
}

/** A chat after one finished run, with the core closed again */
async function finished(text = '#lesen') {
  const w = workspace(), c = client(w.root)
  await c.ask('hello')
  const id = await c.start(w.project, text)
  await c.state(id, 'idle')
  const items = c.list()
  await c.core.close()
  return { w, id, items }
}
/** What is on the disk if the core dies in the middle of a run */
async function crashed(t, during = () => {}) {
  const w = workspace(), p = puppet(), c = client(w.root, { agent: p.agent })
  t.after(() => c.core.close())
  await c.ask('hello')
  const id = await c.start(w.project, 'Erste Nachricht')
  await c.until(() => p.said('send').length)
  await during({ w, p, c, id })
  const root = join(w.base, 'danach')
  cpSync(w.root, root, { recursive: true })
  return { w: { ...w, root }, id }
}
async function reopened(t, root, options) {
  const c = client(root, options)
  t.after(() => c.core.close())
  return { c, hello: await c.ask('hello') }
}

test('Nach einem Neustart ist alles wie vorher', async t => {
  const { w, id, items } = await finished()
  const { c, hello } = await reopened(t, w.root)
  assert.equal(hello.chats[0].state, 'idle')
  await c.open(id)
  assert.deepEqual(c.list(), items)
  assert.deepEqual((await c.ask('step.detail', { chat: id, i: c.list('step')[1].i })).detail, { text: 'Inhalt B\n' })
  const lines = log(w, id).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(Object.keys(lines[0]), ['t', 'v', 'id', 'project', 'folder', 'agent', 'created'])
  // A step stands twice in the log, an answer once.
  assert.deepEqual(lines.slice(1).map(line => [line.i, line.t, line.state, !!line.detail]), [[1, 'user', undefined, false], [2, 'step', 'running', false],
    [2, 'step', 'done', true], [3, 'step', 'running', false], [3, 'step', 'done', true], [4, 'text', undefined, false]])
})

test('Nach einem Absturz: Karte, geschlossene Schritte, wartende Nachricht im Feld, nichts wird von selbst gesendet', async t => {
  const { w, id } = await crashed(t, async ({ w, p, c, id }) => {
    p.tell('session', { id: 'k', started: false })
    p.tell('step', { id: 's', kind: 'change', state: 'running', path: join(w.project, 'neu.txt') })
    p.tell('ask', { id: 'q', step: 's', kind: 'program', command: 'dir' })
    await c.question()
    const { files } = await c.pick('files', join(w.project, 'a.txt'), id)
    await c.ask('chat.draft', { chat: id, text: 'Getippt', files: [] })
    await c.ask('chat.send', { chat: id, text: 'Wartet', files: [{ key: files[0].key }] })
    await c.ask('chat.draft', { chat: id, text: 'Neu getippt', files: [] })
  })
  const calls = [], { c, hello } = await reopened(t, w.root, { agent: fakeAgent({ calls }) })
  assert.deepEqual([hello.chats[0].state, hello.chats[0].why, hello.chats[0].queued, hello.chats[0].since], ['held', 'broken', null, null])
  const { draft } = await c.open(id)
  assert.equal(draft.text, 'Wartet\n\nNeu getippt')
  assert.deepEqual(c.list().map(item => [item.t, item.state ?? item.code]), [['user', undefined], ['step', 'failed'], ['ask', 'gone'], ['end', 'broken']])
  assert.equal(calls.length, 0)
  // The very first message is not lost: the agent never took it.
  await c.ask('chat.send', { chat: id, text: 'Weiter', files: [{ key: draft.files[0].key }] })
  await c.state(id, 'idle')
  const sent = calls.find(call => call.name === 'send')
  assert.equal(sent.text, 'Erste Nachricht\n\nWeiter')
  assert.equal(readFileSync(sent.files[0].path, 'utf8'), 'Inhalt A\n')
  assert.deepEqual(calls[0].session, { id: 'k', started: false })
})

test('Ein Absturz beim Anhalten zählt genauso, ein zweiter Start ändert nichts mehr', async t => {
  const { w, id } = await crashed(t, ({ c, id }) => c.ask('chat.stop', { chat: id }))
  for (let n = 0; n < 2; n++) {
    const c = client(w.root)
    await c.ask('hello')
    await c.open(id)
    assert.deepEqual(c.list('end').map(end => end.code), ['broken'])
    assert.equal(c.chats.get(id).state, 'held')
    await c.core.close()
  }
})

test('Ein Absturz zwischen zwei Schreibvorgängen verliert nichts und verdoppelt nichts', async t => {
  const user = { i: 5, t: 'user', at: 5, text: 'Neu', files: [] }, stopped = { i: 6, t: 'end', at: 6, code: 'stopped', changed: 'none' }
  const waiting = { text: 'Neu', files: [] }
  // What chat.json says, what the log has on top, and what the window then shows
  const cases = [
    ['nur chat.json weiß von der Nachricht', { state: 'working', next: 5, queued: waiting }, [], ['held', 'Neu', ['#lesen', 'broken']]],
    ['der Verlauf hat sie, chat.json hält sie noch', { state: 'working', next: 5, queued: waiting }, [user], ['held', undefined, ['#lesen', 'Neu', 'broken']]],
    ['eine andere Nachricht wartet', { state: 'working', next: 5, queued: { text: 'Andere', files: [] } }, [user], ['held', 'Andere', ['#lesen', 'Neu', 'broken']]],
    ['das Ende steht nur im Verlauf', { state: 'stopping', next: 6 }, [user, stopped], ['idle', undefined, ['#lesen', 'Neu', 'stopped']]]
  ]
  for (const [name, values, lines, [state, draft, shown]] of cases) {
    const { w, id } = await finished(), file = join(w.root, id, 'chat.json')
    writeFileSync(file, JSON.stringify({ ...json(file), ...values }))
    appendFileSync(join(w.root, id, 'log.jsonl'), lines.map(line => JSON.stringify(line) + '\n').join(''))
    const { c, hello } = await reopened(t, w.root)
    assert.equal(hello.chats[0].state, state, name)
    assert.equal((await c.open(id)).draft?.text, draft, name)
    assert.deepEqual(c.list().filter(item => ['user', 'end'].includes(item.t)).map(item => item.text ?? item.code), shown, name)
    await c.core.close()
  }
})

test('Beenden speichert „angehalten“ zuerst, danach ist nichts kaputt', async t => {
  const w = workspace(), p = puppet({ stop: () => new Promise(() => {}) }), c = client(w.root, { agent: p.agent })
  await c.ask('hello')
  const id = await c.start(w.project, 'Los')
  await c.until(() => p.said('send').length)
  p.tell('text', { id: 'a', add: 'Halbe Antwort' })
  await c.ask('chat.send', { chat: id, text: 'Wartet', files: [] })
  const from = Date.now(), quit = c.host({ host: 'quit' })
  await c.until(() => p.said('stop').length)
  assert.equal(json(w.root, id, 'chat.json').state, 'idle')
  await quit
  await c.core.closed
  // An agent that does not stop gets three seconds.
  assert.ok(Date.now() - from > 2900 && Date.now() - from < 4500)
  assert.equal(p.said('close').length, 1)
  const { c: next } = await reopened(t, w.root)
  assert.equal((await next.open(id)).draft.text, 'Wartet')
  assert.deepEqual(next.list().map(item => item.text ?? item.code), ['Los', 'Halbe Antwort', 'stopped'])
})

test('Eine halbe letzte Zeile und kaputte Zeilen stören nicht', async t => {
  const { w, id, items } = await finished()
  const file = join(w.root, id, 'log.jsonl'), all = log(w, id).split('\n')
  all.splice(3, 0, '{"kaputt', 'null', '[]', '{"i":"x","t":"user"}')
  writeFileSync(file, all.join('\n') + '{"i":9,"t":"text","te')
  const { c } = await reopened(t, w.root)
  await c.open(id)
  assert.deepEqual(c.list(), items)
  await c.ask('chat.send', { chat: id, text: 'Weiter', files: [] })
  await c.state(id, 'idle')
  await c.core.close()
  const { c: next } = await reopened(t, w.root)
  await next.open(id)
  assert.deepEqual(next.list('user').map(item => item.text), ['#lesen', 'Weiter'])
})

test('Ein kaputtes chat.json wird aus dem Verlauf neu gebaut', async t => {
  for (const broken of ['{"v":1', '{"v":1,"id":"falsch"}', '', '[]', null]) {
    const { w, id, items } = await finished()
    const file = join(w.root, id, 'chat.json')
    if (broken === null) rmSync(file)
    else writeFileSync(file, broken)
    const { c, hello } = await reopened(t, w.root)
    const [chat] = hello.chats
    assert.deepEqual([chat.id, chat.title, chat.state, chat.rights, chat.folder, chat.agent], [id, '#lesen', 'lost', 'ask', w.project, 'claude'])
    assert.equal(existsSync(file + '.broken'), broken !== null)
    await c.open(id)
    assert.deepEqual(c.list().slice(0, -1), items)
    assert.equal(c.list().at(-1).code, 'lost')
    await refused(c.ask('chat.send', { chat: id, text: 'x', files: [] }), 'state')
    await c.core.close()
    assert.equal((await reopened(t, w.root)).c.messages.find(m => m.ok).ok.chats[0].state, 'lost')
  }
})

test('Ein kaputtes index.json wird aus den Chats neu gebaut', async t => {
  for (const broken of ['kaputt', '{"v":1,"projects":7}', null]) {
    const { w, id } = await finished()
    const file = join(w.root, 'index.json'), before = json(file).projects[0]
    if (broken === null) rmSync(file)
    else writeFileSync(file, broken)
    const { hello } = await reopened(t, w.root)
    assert.deepEqual(hello.projects, [{ id: before.id, name: 'rezeptbuch', folders: [{ path: w.project, missing: false }], open: true, drawings: null }])
    assert.equal(hello.chats[0].id, id)
    assert.equal(existsSync(file + '.broken'), broken !== null)
  }
})

test('Was nicht zu lesen ist oder zu einer neueren Fassung gehört, bleibt liegen', async t => {
  const { w, id } = await finished()
  const other = '11111111-1111-4111-8111-111111111111', newer = '22222222-2222-4222-8222-222222222222'
  mkdirSync(join(w.root, other))
  writeFileSync(join(w.root, other, 'log.jsonl'), 'nichts')
  mkdirSync(join(w.root, newer))
  const future = JSON.stringify({ v: 2, id: newer })
  writeFileSync(join(w.root, newer, 'chat.json'), future)
  mkdirSync(join(w.root, '.weg-' + id))
  mkdirSync(join(w.root, '.paste'), { recursive: true })
  writeFileSync(join(w.root, '.paste', 'alt.png'), 'x')
  const { hello } = await reopened(t, w.root)
  assert.deepEqual(hello.chats.map(chat => chat.id), [id])
  assert.equal(readFileSync(join(w.root, newer, 'chat.json'), 'utf8'), future)
  assert.equal(readFileSync(join(w.root, other, 'log.jsonl'), 'utf8'), 'nichts')
  assert.equal(existsSync(join(w.root, '.weg-' + id)), false)
  assert.deepEqual(readdirSync(join(w.root, '.paste')), [])
})

test('Ein index.json einer neueren Fassung wird nicht überschrieben', async t => {
  const { w } = await finished()
  const file = join(w.root, 'index.json'), text = JSON.stringify({ ...json(file), v: 2 })
  writeFileSync(file, text)
  const { c, hello } = await reopened(t, w.root)
  assert.equal(hello.projects.length, 1)
  await refused(c.ask('project.rename', { project: hello.projects[0].id, name: 'Neu' }), 'store')
  assert.equal(readFileSync(file, 'utf8'), text)
})

test('Volle Platte beim Senden: nichts ist geschehen, der Chat geht danach weiter', async t => {
  for (const [names, options] of [[/log\.jsonl$/, {}], [/log\.jsonl$/, { partly: true }], [/chat\.json\.tmp$/, {}]]) {
    const w = workspace(), calls = [], c = client(w.root, { agent: fakeAgent({ calls }) })
    await c.ask('hello')
    const id = await c.start(w.project, '#text')
    await c.state(id, 'idle')
    const { files } = await c.pick('files', join(w.project, 'a.txt'), id)
    const before = log(w, id), chat = json(w.root, id, 'chat.json'), message = { chat: id, text: 'Geht nicht', files: [{ key: files[0].key }] }
    const end = fullDisk(names, options)
    try { await refused(c.ask('chat.send', message), 'store') } finally { end() }
    assert.equal(c.chats.get(id).state, 'idle')
    assert.equal(log(w, id), before)
    assert.deepEqual(json(w.root, id, 'chat.json'), chat)
    assert.deepEqual(readdirSync(join(w.root, id, 'files')), [])
    assert.equal(calls.filter(call => call.name === 'send').length, 1)
    await c.ask('chat.send', message)
    await c.state(id, 'idle')
    await c.open(id)
    assert.deepEqual(c.list('user').map(item => item.text), ['#text', 'Geht nicht'])
    assert.deepEqual(c.list().map(item => item.i), [1, 2, 3, 4])
    await c.core.close()
  }
})

test('Volle Platte bei einem neuen Chat: kein Chat, kein Projekt', async t => {
  for (const names of [/log\.jsonl$/, /chat\.json\.tmp$/, /index\.json\.tmp$/]) {
    const w = workspace(), c = client(w.root)
    await c.ask('hello')
    const { pick } = await c.pick('folder', w.project)
    const wanted = { project: null, pick, agent: 'claude', rights: 'ask', text: '#text', files: [] }
    const end = fullDisk(names)
    try { await refused(c.ask('chat.create', wanted), 'store') } finally { end() }
    const hello = await c.ask('hello')
    assert.deepEqual([hello.projects, hello.chats], [[], []], String(names))
    assert.deepEqual(readdirSync(w.root).filter(name => !['.paste', 'index.json'].includes(name)), [])
    await c.ask('chat.create', wanted)
    await c.core.close()
  }
})

test('Volle Platte mitten im Lauf: die Arbeit geht weiter, das Fehlende kommt nach', async t => {
  const w = workspace(), p = puppet(), c = client(w.root, { agent: p.agent })
  await c.ask('hello')
  const id = await c.start(w.project, 'Los')
  await c.until(() => p.said('send').length)
  const end = fullDisk(/log\.jsonl$/, { partly: true })
  try {
    p.tell('step', { id: 's', kind: 'program', state: 'running', target: 'dir' })
    p.tell('step', { id: 's', kind: 'program', state: 'done', detail: { output: 'Ausgabe' } })
    p.tell('text', { id: 'a', text: 'Antwort' })
    await c.until(() => c.messages.filter(m => m.on === 'trouble').length >= 2)
  } finally { end() }
  p.tell('end', { code: 'failed' })
  await c.state(id, 'held')
  await c.core.close()
  const { c: next } = await reopened(t, w.root)
  await next.open(id)
  assert.deepEqual(next.list().map(item => item.text ?? item.state ?? item.code), ['Los', 'done', 'Antwort', 'failed'])
  assert.equal((await next.ask('step.detail', { chat: id, i: 2 })).detail.output, 'Ausgabe')
})

test('Lässt sich die wartende Nachricht nicht speichern, steht sie wieder im Feld', async t => {
  const w = workspace(), p = puppet(), c = client(w.root, { agent: p.agent })
  t.after(() => c.core.close())
  await c.ask('hello')
  const id = await c.start(w.project, 'Los')
  await c.until(() => p.said('send').length)
  await c.ask('chat.send', { chat: id, text: 'Wartet', files: [] })
  const end = fullDisk(/log\.jsonl$/)
  try {
    p.tell('end', { code: 'done' })
    await c.state(id, 'idle')
  } finally { end() }
  assert.equal(p.said('send').length, 1)
  assert.equal(c.messages.find(m => m.on === 'draft').add.text, 'Wartet')
  assert.equal((await c.open(id)).draft.text, 'Wartet')
})

test('Zwei Kerne auf einem Ordner: der zweite wartet kurz und gibt dann auf', async t => {
  const w = workspace(), first = client(w.root), second = client(w.root)
  t.after(() => second.core.close())
  await first.ask('hello')
  const from = Date.now()
  await refused(second.ask('hello'), 'taken')
  assert.ok(Date.now() - from >= 5000)
  await refused(second.ask('find', { text: 'x' }), 'unknown')
  const waiting = second.ask('hello')
  await first.core.close()
  assert.equal((await waiting).v, 1)
})

test('Der Verlauf kommt in Seiten zu 200', async t => {
  const { w, id } = await finished()
  const items = Array.from({ length: 450 }, (_, n) => JSON.stringify({ i: n + 5, t: 'text', at: 1, text: 'Nr. ' + (n + 5) }))
  appendFileSync(join(w.root, id, 'log.jsonl'), items.toReversed().join('\n') + '\n')
  const { c } = await reopened(t, w.root)
  const last = await c.open(id)
  assert.deepEqual([last.items.length, last.items[0].i, last.items.at(-1).i, last.more], [200, 255, 454, true])
  const middle = await c.ask('chat.before', { chat: id, i: 255 })
  assert.deepEqual([middle.items.length, middle.items[0].i, middle.items.at(-1).i, middle.more], [200, 55, 254, true])
  const first = await c.ask('chat.before', { chat: id, i: 55 })
  assert.deepEqual([first.items.length, first.items[0].i, first.more], [54, 1, false])
  // New entries continue after the highest one, whatever chat.json says.
  await c.ask('chat.send', { chat: id, text: 'Weiter', files: [] })
  await c.state(id, 'idle')
  assert.equal(c.list('user').at(-1).i, 455)
})

test('Löschen hält erst an und nimmt nur den Chatordner weg', async t => {
  const w = workspace(), calls = [], c = client(w.root, { agent: fakeAgent({ calls }) })
  t.after(() => c.core.close())
  await c.ask('hello')
  const id = await c.start(w.project, '#lang')
  const { pid } = await c.until(() => calls.find(call => call.name === 'child'))
  await c.ask('chat.remove', { chat: id })
  assert.deepEqual(c.messages.findLast(m => m.on === 'chat.gone'), { on: 'chat.gone', id })
  assert.equal(existsSync(join(w.root, id)), false)
  assert.deepEqual(calls.map(call => call.name).slice(-2), ['stop', 'close'])
  await c.until(() => { try { process.kill(pid, 0) } catch { return true } })
  assert.deepEqual(readdirSync(w.project), ['a.txt', 'b.txt'])
  await refused(c.ask('chat.open', { chat: id }), 'unknown')
  assert.deepEqual(readdirSync(w.root).sort(), ['.paste', 'index.json'])
})

test('Hält ein anderes Programm eine Datei offen, verschwindet der Chat trotzdem und der Ordner beim nächsten Start', async t => {
  const { w, id } = await finished()
  const { c } = await reopened(t, w.root)
  const held = openSync(join(w.root, id, 'log.jsonl'), 'r')
  try { await c.ask('chat.remove', { chat: id }) } finally { closeSync(held) }
  assert.deepEqual((await c.ask('hello')).chats, [])
  await c.core.close()
  const { hello } = await reopened(t, w.root)
  assert.deepEqual(hello.chats, [])
  assert.deepEqual(readdirSync(w.root).sort(), ['.paste', 'index.json'])
})

test('Kopien, die niemand mehr braucht, räumt der nächste Start weg', async t => {
  const { w, id } = await finished()
  let { c } = await reopened(t, w.root)
  await c.open(id)
  const { files } = await c.pick('files', [join(w.project, 'a.txt'), join(w.project, 'b.txt')], id)
  await c.ask('chat.draft', { chat: id, text: '', files: files.map(({ key }) => ({ key })) })
  await c.ask('chat.draft', { chat: id, text: '', files: [{ key: files[1].key }] })
  assert.equal(readdirSync(join(w.root, id, 'files')).length, 2)
  await c.core.close()
  ;({ c } = await reopened(t, w.root))
  assert.deepEqual((await c.open(id)).draft.files.map(file => file.name), ['b.txt'])
  assert.deepEqual(readdirSync(join(w.root, id, 'files')), ['1-b.txt'])
})

test('Keine Umgebungsvariable und kein Kontoname steht in irgendeiner Datei', async t => {
  process.env.CHAT_TEST_GEHEIM = 'umgebung-7d1f'
  const agent = fakeAgent(), { check } = agent
  agent.check = async age => ({ ...await check(age), email: 'konto-7d1f@example.org', login: { exe: 'C:\\konto-7d1f\\claude.exe', args: [] } })
  const w = workspace(), c = client(w.root, { agent })
  t.after(() => c.core.close())
  await c.ask('hello')
  const id = await c.start(w.project, '#lesen #programm')
  await c.ask('chat.answer', { chat: id, i: (await c.question()).i, yes: true })
  await c.state(id, 'idle')
  await c.core.close()
  const files = readdirSync(w.root, { recursive: true }).map(name => join(w.root, name)).filter(file => statSync(file).isFile())
  assert.ok(files.length >= 3)
  for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /7d1f|USERPROFILE|PATH=/i, file)
  assert.doesNotMatch(JSON.stringify(c.messages), /7d1f/)
})

test('Titel aus der ersten Nachricht', () => {
  for (const [text, title] of [['Kurz', 'Kurz'], ['\n\n## **Fett** und `Code`\nmehr', 'Fett und Code'], ['- [Seite](https://x.y) lesen', 'Seite lesen'],
    ['Task: Sort it', 'Sort it'], ['Aufgabe:\n\n1. Los', 'Los'], ['#lesen', '#lesen'], ['datei_mit_strich.txt', 'datei_mit_strich.txt'], [' \n', ''],
    ['x'.repeat(80), 'x'.repeat(59) + '…']]) assert.equal(titleOf(text), title)
  const start = performance.now()
  titleOf('['.repeat(1_000_000))
  assert.ok(performance.now() - start < 1000)
  assert.equal(nextTitle('Wort (abc)'), 'Wort (abc) (2)')
  assert.equal(nextTitle('Wort (9)'), 'Wort (10)')
})

test('Der Dateiverlauf einer Kopie: gleicher Name zweimal, Fehler lässt nichts zurück', async () => {
  const { base } = workspace(), files = chatFiles(join(base, 'chat'))
  mkdirSync(files.dir)
  assert.deepEqual([await files.copy('a.txt', '1'), await files.copy('a.txt', '2')], ['1-a.txt', '2-a.txt'])
  assert.equal(readFileSync(files.place('2-a.txt'), 'utf8'), '2')
})
