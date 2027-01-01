import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { limits } from './limits.mjs'
import { client, workspace } from './test/client.mjs'
import { fakeAgent, puppet } from './test/fake-agent.mjs'

const refused = (promise, code) => assert.rejects(promise, { message: code })
const chatDirs = root => readdirSync(root).filter(name => /^[a-f0-9-]{36}$/.test(name))
async function opened(t, options) {
  const w = workspace(), c = client(w.root, options)
  t.after(() => c.core.close())
  return { w, c, hello: await c.ask('hello') }
}
const create = (c, fields) => c.ask('chat.create', { project: null, agent: 'claude', rights: 'ask', text: '#text', files: [], ...fields })

test('Was die Seite schickt, gilt nie als Nachricht des Fensters', async t => {
  const { w, c } = await opened(t)
  const from = c.messages.length
  c.raw('{"host":"quit"}')
  c.raw(JSON.stringify({ host: 'picked', id: 1, kind: 'folder', paths: [w.project] }))
  c.raw('{"id":900,"do":"agents.check"}\n{"host":"quit"}')
  c.raw(JSON.stringify({ host: 'quit', id: 901, do: 'find', text: 'x' }))
  for (const line of ['', 'null', '[]', '7', '{', '{"page":7}', '{"host":"erfunden"}', '{"host":"__proto__"}', JSON.stringify({ page: '{"page":"x"}' })]) c.core.take(line)
  await c.until(() => c.messages.some(m => m.re === 901))
  // Two lines in one message are no message at all.
  assert.deepEqual(c.messages.slice(from).filter(m => 're' in m), [{ re: 1, error: 'invalid' }, { re: 901, ok: { chats: [] } }])
  // A separator that is no line feed belongs to the text.
  const { pick } = await c.pick('folder', w.project)
  const { chat } = await create(c, { pick, text: 'Eins\u2028Zwei' })
  assert.equal(chat.title, 'Eins Zwei')
})

test('Falsche Form ergibt invalid, zu lange Nachrichten auch', async t => {
  const { w, c } = await opened(t)
  const { pick } = await c.pick('folder', w.project)
  const { chat } = await create(c, { pick })
  await c.state(chat.id, 'idle')
  const wrong = [['erfunden'], ['constructor'], ['drawings.open', { chat: chat.id, theme: 7 }], ['agent.setup', { agent: 'local' }], ['agent.signIn', { agent: 'toString' }],
    ['chat.send', { chat: chat.id, text: 7 }], ['chat.send', { chat: chat.id, text: ' \n' }], ['chat.send', { chat: chat.id, text: 'x'.repeat(limits.text + 1) }],
    ['chat.send', { chat: chat.id, text: 'x', files: 'a' }], ['chat.send', { chat: chat.id, text: 'x', files: [{ path: 'C:\\x' }] }],
    ['chat.rights', { chat: chat.id, rights: 'alles' }], ['chat.rename', { chat: chat.id, title: ' ' }], ['chat.rename', { chat: chat.id, title: 'x'.repeat(121) }],
    ['chat.answer', { chat: chat.id, i: null, yes: true }], ['chat.answer', { chat: chat.id, i: 1, yes: 'ja' }], ['chat.answer', { chat: chat.id, i: 1, yes: true, text: 'x' }],
    ['chat.answer', { chat: chat.id, i: 1, yes: false, always: true }], ['chat.before', { chat: chat.id, i: 'x' }], ['project.rename', { project: chat.project, name: '' }],
    ['project.fold', { project: chat.project, open: 1 }], ['find', { text: '' }], ['form.save', { form: { rights: 'alles', text: '' } }],
    ['chat.create', { project: null, agent: 'claude', rights: 'ask', text: 'x', files: [] }], ['chat.create', { project: null, pick: 'p-9', agent: 'gemini', rights: 'ask', text: 'x' }]]
  for (const [action, fields] of wrong) await refused(c.ask(action, fields), 'invalid').catch(error => assert.fail(action + JSON.stringify(fields).slice(0, 90) + ' ' + error.message))
  for (const [action, fields] of [['chat.open', { chat: 'x' }], ['chat.send', { chat: undefined, text: 'x' }], ['project.rename', { project: 'x', name: 'y' }],
    ['project.add', { pick: 'p-99' }], ['chat.create', { project: chat.project, folder: 'C:\\', agent: 'claude', rights: 'ask', text: 'x', files: [] }]]) {
    await refused(c.ask(action, fields), 'unknown')
  }
  c.raw('{"id":950,"do":"find","text":"' + 'x'.repeat(limits.line) + '"}')
  c.raw('{"do":"find","text":"' + 'x'.repeat(limits.line) + '"}')
  assert.equal((await c.until(() => c.messages.find(m => m.re === 950))).error, 'invalid')
})

test('Vor dem hello geht nichts', async t => {
  const w = workspace(), c = client(w.root)
  t.after(() => c.core.close())
  await refused(c.ask('find', { text: 'x' }), 'unknown')
  assert.equal(existsSync(w.root), false)
})

test('Die Erlaubnis-Regel gilt je Stufe', async t => {
  const { base, root, project } = workspace()
  mkdirSync(join(project, '.git'))
  const change = (...paths) => ({ kind: 'file', simple: true, changes: paths.map(path => ({ path, kind: 'edit', added: 1, removed: 0, lines: [], cut: 0 })) })
  const inFolder = join(project, 'a.txt'), secret = join(project, '.env'), out = join(base, 'x.txt')
  // Per question what happens with read, ask and write: no, a card, a card that offers "always", yes
  const cases = [
    [change(inFolder), 'no', 'always', 'yes'],
    [change(inFolder, join(project, 'neu.txt')), 'no', 'always', 'yes'],
    [{ ...change(inFolder), simple: false }, 'no', 'card', 'card'],
    [{ ...change(inFolder), simple: 'ja' }, 'no', 'card', 'card'],
    [change(inFolder, secret), 'no', 'card', 'card'],
    [change(join(project, '.git', 'config')), 'no', 'card', 'card'],
    [change(out), 'no', 'outside', 'outside'],
    [{ kind: 'file', simple: true, changes: [{ path: inFolder, to: out, kind: 'move', added: 0, removed: 0, lines: [], cut: 0 }] }, 'no', 'outside', 'outside'],
    [{ kind: 'file', simple: true, changes: [] }, 'no', 'card', 'card'],
    [{ kind: 'program', simple: true, command: 'del *' }, 'no', 'card', 'card'],
    [{ kind: 'read', simple: true, path: out }, 'no', 'outside', 'outside'],
    [{ kind: 'other', simple: true, detail: '{}' }, 'no', 'card', 'card'],
    [{ kind: 'erfunden', simple: true }, 'no', 'card', 'card']
  ]
  for (const [at, rights] of ['read', 'ask', 'write'].entries()) {
    const p = puppet(), c = client(join(base, 'chats-' + rights), { agent: p.agent })
    t.after(() => c.core.close())
    await c.ask('hello')
    const id = await c.start(project, 'Los', { rights })
    await c.until(() => p.said('send').length)
    for (const [n, [question, ...expected]] of cases.entries()) {
      p.tell('step', { id: 's' + n, kind: 'change', state: 'running' })
      p.tell('ask', { id: 'q' + n, step: 's' + n, ...question })
      const answered = () => p.said('answer').find(call => call[1] === 'q' + n)
      const card = () => c.list('ask').find(ask => ask.state === 'open')
      await c.until(() => answered() || card())
      const got = answered() ? (answered()[2].yes ? 'yes' : 'no') : card().outside ? 'outside' : card().always ? 'always' : 'card'
      assert.equal(got, expected[at], rights + ' ' + JSON.stringify(question))
      if (card()) {
        assert.equal(c.chats.get(id).state, 'asking')
        await c.ask('chat.answer', { chat: id, i: null, yes: false })
      }
    }
    assert.equal(c.list('ask').length, cases.filter(row => ['card', 'always', 'outside'].includes(row[at + 1])).length)
  }
  assert.equal(existsSync(root), false)
})

test('Eine Frage zeigt den ganzen Befehl und keine Umkehrzeichen', async t => {
  const w = workspace(), c = client(w.root)
  t.after(() => c.core.close())
  await c.ask('hello')
  await c.start(w.project, '#boese')
  const question = await c.question()
  assert.equal(question.command, 'echo \uFFFD"<b>harmlos</b>"')
  assert.equal(c.list('step')[0].target, '<img src=x onerror=alert(1)>\uFFFDgnp.txt')
})

test('Die Antwort auf hello ist nie älter als eine Meldung davor', async t => {
  const w = workspace(), c = client(w.root, { agents: { claude: { check: async () => ({ state: 'ready' }) } } })
  t.after(() => c.core.close())
  const answer = c.ask('hello')
  await c.until(() => c.messages.some(m => m.on === 'agents'))
  await answer
  const last = c.messages.findLast(m => m.on === 'agents' || m.ok?.agents)
  assert.equal((last.ok ?? last).agents[0].state, 'ready')
})

test('Ein Fehler vor dem Speichern hinterlässt nichts, Wahl und Anhang gelten weiter', async t => {
  let state = 'login'
  const { w, c } = await opened(t, { agents: { claude: fakeAgent({ state: () => state }), codex: fakeAgent({ reads: false }) } })
  const { pick, path, name } = await c.pick('folder', w.project)
  assert.deepEqual([path, name], [w.project, 'rezeptbuch'])
  const outside = join(w.base, 'notiz.txt')
  writeFileSync(outside, 'Notiz')
  const { files: [file] } = await c.pick('files', outside, pick)
  const files = [{ key: file.key }]
  await refused(create(c, { pick, files }), 'agent')
  await refused(create(c, { pick, files, agent: 'codex', rights: 'read' }), 'rights')
  state = 'ready'
  await refused(create(c, { pick, files: [...files, { key: 'f-x' }] }), 'unknown')
  await refused(create(c, { pick, files: Array(11).fill(files[0]) }), 'file.many')
  renameSync(w.project, w.project + '-weg')
  await refused(create(c, { pick, files }), 'folder')
  renameSync(w.project + '-weg', w.project)
  assert.deepEqual(chatDirs(w.root), [])
  assert.deepEqual(readdirSync(w.root), ['.paste'])
  assert.equal((await c.ask('hello')).projects.length, 0)
  assert.equal(existsSync(outside), true)

  const { chat } = await create(c, { pick, files, name: 'Rezepte' })
  assert.equal(chat.state, 'working')
  const hello = await c.ask('hello')
  assert.deepEqual(hello.projects.map(p => [p.name, p.folders]), [['Rezepte', [{ path: w.project, missing: false }]]])
  await refused(create(c, { pick }), 'unknown')
})

test('Gewählte Ordner werden geprüft und verfallen nach 30 Minuten', async t => {
  let at = 1_000_000
  const { w, c } = await opened(t, { now: () => at })
  const link = join(w.base, 'verknuepft')
  symlinkSync(parse(w.base).root, link, 'junction')
  for (const path of [parse(w.base).root, link, w.root, w.base]) await refused(c.pick('folder', path), 'wide')
  await refused(c.pick('folder', join(w.base, 'fehlt')), 'folder')
  assert.equal(await c.pick('folder', []), null)
  const { pick } = await c.pick('folder', w.project)
  at += 31 * 60_000
  await refused(c.ask('project.add', { pick }), 'unknown')
})

test('Anhänge: Anzahl, Summe, Größe, Ort und eingefügte Bilder', async t => {
  const { w, c } = await opened(t)
  const id = await c.start(w.project, '#text')
  await c.state(id, 'idle')
  const put = (name, body, dir = w.base) => { const path = join(dir, name); writeFileSync(path, body); return path }
  const texts = [1, 2, 3].map(n => put(n + '.txt', 'x'.repeat(limits.textFile)))
  await refused(c.pick('files', [put('falsch.png', 'Text')], id), 'file.type')
  await refused(c.pick('files', [put('x.pdf', '%PDF\0')], id), 'file.outside')
  await refused(c.pick('files', [put('lang.txt', 'x'.repeat(limits.textFile + 1))], id), 'file.size')
  await refused(c.pick('files', Array(11).fill(texts[0]), id), 'file.many')
  await refused(c.pick('files', texts, 'erfunden'), 'unknown')
  const { files } = await c.pick('files', texts, w.project)
  const keys = files.map(({ key }) => ({ key }))
  await refused(c.ask('chat.send', { chat: id, text: 'x', files: keys }), 'file.total')
  assert.deepEqual(readdirSync(join(w.root, id, 'files')), [])
  assert.deepEqual(await c.ask('chat.send', { chat: id, text: '', files: keys.slice(1) }), { queued: false })
  await c.state(id, 'idle')
  assert.deepEqual(readdirSync(join(w.root, id, 'files')).sort(), ['1-2.txt', '1-3.txt'])
  // It has changed since it was picked and does not fit any more.
  writeFileSync(texts[0], 'x'.repeat(limits.textFile + 1))
  await refused(c.ask('chat.send', { chat: id, text: 'x', files: [keys[0]] }), 'file.size')

  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)])
  const pasted = put('Bild.png', png, join(w.root, '.paste'))
  const { files: [image] } = await c.pick('files', pasted, id)
  assert.deepEqual([image.name, image.kind], ['Bild.png', 'image'])
  await c.ask('chat.send', { chat: id, text: 'Sieh', files: [{ key: image.key }] })
  await c.until(() => !existsSync(pasted))
  assert.deepEqual(readFileSync(join(w.root, id, 'files', '1-Bild.png')), png)
  await c.state(id, 'idle')
})

test('Anmelden öffnet das Fenster des Programms, Abbrechen schließt es', async t => {
  let state = 'login'
  const ages = [], { c } = await opened(t, { agent: fakeAgent({ state: age => { ages.push(age); return state } }) })
  const shown = () => c.messages.filter(m => m.on === 'agents').at(-1)?.agents[0]
  await c.until(() => shown()?.state === 'login')
  await c.ask('agent.signIn', { agent: 'claude' })
  assert.equal(shown().state, 'signing')
  assert.deepEqual(c.messages.findLast(m => m.host === 'console'), { host: 'console', agent: 'claude', exe: process.execPath, args: ['auth', 'login'] })
  await c.ask('agents.check')
  assert.equal(shown().state, 'signing')
  await c.ask('agent.cancel', { agent: 'claude' })
  assert.deepEqual(c.messages.findLast(m => m.host === 'console'), { host: 'console', agent: 'claude' })
  assert.equal(shown().state, 'login')
  await c.ask('agent.signIn', { agent: 'claude' })
  await c.host({ host: 'consoleEnd', agent: 'claude' })
  assert.equal(shown().state, 'login')
  await c.ask('agent.signIn', { agent: 'claude' })
  state = 'ready'
  await c.host({ host: 'consoleEnd', agent: 'claude' })
  assert.deepEqual([shown().state, shown().account], ['ready', 'plan'])
  assert.deepEqual(ages.filter(age => !(age >= 2000)), [0, 0])
  await refused(c.ask('agent.signIn', { agent: 'claude' }), 'state')
})

test('Ein Lauf ohne Anmeldung zeigt danach den richtigen Zustand', async t => {
  let state = 'ready'
  const p = puppet({ state: () => state }), { w, c } = await opened(t, { agent: p.agent })
  const id = await c.start(w.project, 'Los')
  await c.until(() => p.said('send').length)
  state = 'login'
  p.tell('end', { code: 'login' })
  await c.state(id, 'held')
  assert.equal(c.messages.findLast(m => m.on === 'agents')?.agents[0].state, 'login')
  await refused(c.ask('chat.retry', { chat: id }), 'agent')
  assert.equal(c.chats.get(id).state, 'held')
  assert.equal(c.list('end')[0].again, undefined)
})

test('Projekte: hinzufügen, umbenennen, klappen, entfernen', async t => {
  const { w, c } = await opened(t)
  const again = async () => (await c.pick('folder', w.project)).pick
  const { project } = await c.ask('project.add', { pick: await again() })
  assert.deepEqual({ ...project, id: '' }, { id: '', name: 'rezeptbuch', folders: [{ path: w.project, missing: false }], open: true, drawings: null })
  assert.equal((await c.ask('project.add', { pick: await again() })).project.id, project.id)
  await c.ask('project.rename', { project: project.id, name: ' Meine\nRezepte ' })
  await c.ask('project.fold', { project: project.id, open: false })
  assert.deepEqual(c.messages.findLast(m => m.on === 'project').project, { ...project, name: 'Meine Rezepte', open: false })
  mkdirSync(join(w.base, 'zweiter'))
  const { pick } = await c.pick('folder', join(w.base, 'zweiter'))
  const { chat } = await create(c, { project: project.id, pick, text: '#lang' })
  assert.equal(c.messages.findLast(m => m.on === 'project').project.folders.length, 2)
  await refused(c.ask('project.remove', { project: project.id }), 'state')
  await c.ask('chat.stop', { chat: chat.id })
  await c.state(chat.id, 'idle')
  await c.ask('project.remove', { project: project.id })
  assert.deepEqual(c.messages.filter(m => m.on?.endsWith('.gone')), [{ on: 'chat.gone', id: chat.id }, { on: 'project.gone', id: project.id }])
  assert.deepEqual(chatDirs(w.root), [])
  assert.deepEqual(readdirSync(w.project), ['a.txt', 'b.txt'])
})

test('Ist der Ordner weg, bleibt der Chat lesbar und zieht mit um', async t => {
  const { w, c } = await opened(t)
  const id = await c.start(w.project, '#text'), { project } = c.chats.get(id)
  await c.state(id, 'idle')
  const other = w.project + '-neu'
  renameSync(w.project, other)
  await refused(c.ask('chat.send', { chat: id, text: '#text', files: [] }), 'folder')
  assert.equal(c.messages.findLast(m => m.on === 'project').project.folders[0].missing, true)
  assert.equal((await c.open(id)).items.length, 2)
  assert.equal((await c.ask('project.check', { project })).project.folders[0].missing, true)
  const { pick } = await c.pick('folder', other)
  await refused(c.ask('project.move', { project, folder: other, pick }), 'unknown')
  assert.deepEqual((await c.ask('project.move', { project, folder: w.project, pick })).project.folders, [{ path: other, missing: false }])
  assert.equal(c.chats.get(id).folder, other)
  await c.ask('chat.send', { chat: id, text: '#lang', files: [] })
  const next = await c.pick('folder', other)
  await refused(c.ask('project.move', { project, folder: other, pick: next.pick }), 'state')
  // Somebody put another folder at the same place.
  await c.ask('chat.stop', { chat: id })
  await c.state(id, 'idle')
  renameSync(other, w.project)
  symlinkSync(w.project, other, 'junction')
  await refused(c.ask('chat.send', { chat: id, text: '#text', files: [] }), 'folder')
})

test('Fehlt der Ordner erst nach dem Lauf, endet die wartende Nachricht mit einer Karte', async t => {
  const p = puppet(), { w, c } = await opened(t, { agent: p.agent })
  const id = await c.start(w.project, 'Los')
  await c.until(() => p.said('send').length)
  await c.ask('chat.send', { chat: id, text: 'Danach', files: [] })
  renameSync(w.project, w.project + '-weg')
  p.tell('end', { code: 'done' })
  assert.equal((await c.state(id, 'held')).why, 'folder')
  assert.deepEqual(c.list('user').map(item => item.text), ['Los', 'Danach'])
  assert.deepEqual(c.list('end').map(end => [end.code, end.changed]), [['folder', 'none']])
})

test('Die Suche findet Titel, Projekt und eigene Nachrichten, aber keine Antworten', async t => {
  const w = workspace(), now = () => 1_800_000_000_000 + ++at * 1000
  let at = 0, c = client(w.root, { now })
  await c.ask('hello')
  const first = await c.start(w.project, 'Kuchen backen #text')
  await c.state(first, 'idle')
  const second = await c.start(w.project, 'Etwas anderes')
  await c.state(second, 'idle')
  await c.ask('chat.send', { chat: second, text: 'Mit SAHNE', files: [] })
  await c.state(second, 'idle')
  await c.ask('chat.rename', { chat: first, title: 'Tortenboden' })
  const look = async () => Object.fromEntries(await Promise.all(['kuchen', 'torten', 'sahne', 'REZEPTBUCH', 'Fertig', 'nirgends'].map(async text =>
    [text, (await c.ask('find', { text })).chats])))
  const expected = { kuchen: [first], torten: [first], sahne: [second], REZEPTBUCH: [second, first], Fertig: [], nirgends: [] }
  assert.deepEqual(await look(), expected)
  await c.core.close()
  c = client(w.root, { now })
  t.after(() => c.core.close())
  await c.ask('hello')
  assert.deepEqual(await look(), expected)
})

test('Ein Chat macht weiter, wo ein anderer aufgehört hat', async t => {
  const { w, c } = await opened(t)
  const id = await c.start(w.project, '**Aufgabe:** Baue mir bitte eine wirklich sehr lange Rezeptverwaltung mit Listen'), old = c.chats.get(id)
  assert.equal(old.title, 'Baue mir bitte eine wirklich sehr lange Rezeptverwaltung…')
  let from = id
  for (const n of [2, 3]) {
    const { chat } = await create(c, { project: old.project, folder: w.project, from })
    assert.equal(chat.title, old.title + ' (' + n + ')')
    from = chat.id
  }
})

test('Das Formular bleibt gespeichert, bis es leer ist', async t => {
  const w = workspace(), form = { project: null, folder: w.project, agent: 'claude', rights: 'ask', text: 'Halb' }
  let c = client(w.root)
  await c.ask('hello')
  await c.ask('form.save', { form })
  await c.core.close()
  c = client(w.root)
  t.after(() => c.core.close())
  assert.deepEqual((await c.ask('hello')).form, form)
  await c.ask('form.save', { form: null })
  assert.equal((await c.ask('hello')).form, null)
})

// ---- The account or the key of this PC

const keyIn = agents => { const { key, choice } = agents.find(({ agent }) => agent === 'claude'); return [key, choice] }
const sends = calls => calls.filter(({ name }) => name === 'send').map(({ key = false }) => key)

test('Ohne Schlüssel bleibt alles wie bisher', async t => {
  const agent = fakeAgent({ hasKey: false })
  const { w, c, hello } = await opened(t, { agent })
  assert.deepEqual(keyIn(hello.agents), [undefined, undefined])
  const chat = await c.start(w.project, '#text')
  assert.equal((await c.state(chat, 'idle')).key, false)
  assert.deepEqual(sends(agent.calls), [false])
  await refused(c.ask('agent.choose', { agent: 'claude', choice: 'key' }), 'account')
})

test('Mit Schlüssel fragt der erste neue Chat, und die Wahl gilt für neue Chats', async t => {
  const agent = fakeAgent({ hasKey: true }), codex = fakeAgent()
  const { w, c, hello } = await opened(t, { agents: { claude: agent, codex } })
  assert.deepEqual(keyIn(hello.agents), [true, null])
  const { pick } = await c.pick('folder', w.project)
  await refused(create(c, { pick }), 'account')
  assert.deepEqual([chatDirs(w.root), agent.calls], [[], []])
  // Codex has nothing to do with it.
  await create(c, { pick, agent: 'codex' })
  for (const fields of [{ agent: 'claude' }, { agent: 'claude', choice: 'beides' }, { agent: 'codex', choice: 'plan' }]) await refused(c.ask('agent.choose', fields), 'invalid')

  await c.ask('agent.choose', { agent: 'claude', choice: 'plan' })
  const plan = await c.start(w.project, '#text')
  await c.ask('agent.choose', { agent: 'claude', choice: 'key' })
  assert.deepEqual(keyIn(c.messages.findLast(m => m.on === 'agents').agents), [true, 'key'])
  await c.state(plan, 'idle')
  const own = await c.start(w.project, '#text')
  await c.state(own, 'idle')
  // A chat that has begun stays with what it began with.
  await c.ask('chat.send', { chat: plan, text: '#text', files: [] })
  await c.state(plan, 'idle')
  await c.ask('agent.choose', { agent: 'claude', choice: 'plan' })
  await c.ask('chat.send', { chat: own, text: '#text', files: [] })
  await c.state(own, 'idle')
  assert.deepEqual(sends(agent.calls), [false, true, false, true])
  assert.deepEqual(sends(codex.calls), [false])
  assert.deepEqual([c.chats.get(plan).key, c.chats.get(own).key], [false, true])
})

test('Chats von früher bleiben beim Konto, ohne Frage', async t => {
  const w = workspace(), before = client(w.root, { agent: fakeAgent() })
  await before.ask('hello')
  const chat = await before.start(w.project, '#text')
  await before.state(chat, 'idle')
  await before.core.close()
  const file = join(w.root, chat, 'chat.json'), { key, ...old } = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(key, false)
  writeFileSync(file, JSON.stringify(old))
  const agent = fakeAgent({ hasKey: true }), c = client(w.root, { agent })
  t.after(() => c.core.close())
  assert.deepEqual((await c.ask('hello')).chats.map(({ key }) => key), [false])
  await c.ask('chat.send', { chat, text: '#text', files: [] })
  await c.state(chat, 'idle')
  assert.deepEqual(sends(agent.calls), [false])
})

test('Ohne Anmeldung geht es mit dem Schlüssel, mit dem Konto nicht', async t => {
  const agent = fakeAgent({ hasKey: true, state: 'login' })
  const { w, c } = await opened(t, { agent })
  const { pick } = await c.pick('folder', w.project)
  await refused(create(c, { pick }), 'account')
  await c.ask('agent.choose', { agent: 'claude', choice: 'plan' })
  await refused(create(c, { pick }), 'agent')
  await c.ask('agent.choose', { agent: 'claude', choice: 'key' })
  const { chat } = await create(c, { pick })
  await c.state(chat.id, 'idle')
  await c.ask('chat.plan', { chat: chat.id })
  await refused(c.ask('chat.send', { chat: chat.id, text: '#text', files: [] }), 'agent')
  assert.deepEqual(sends(agent.calls), [true])
})

test('Ist der Schlüssel weg, sagt es der Chat und wechselt nur auf Wunsch', async t => {
  const w = workspace(), before = client(w.root, { agent: fakeAgent({ hasKey: true }) })
  await before.ask('hello')
  await before.ask('agent.choose', { agent: 'claude', choice: 'key' })
  const done = await before.start(w.project, '#text'), held = await before.start(w.project, '#abgelehnt')
  await before.state(done, 'idle')
  assert.equal((await before.state(held, 'held')).why, 'key')
  await before.core.close()

  const agent = fakeAgent({ hasKey: false }), c = client(w.root, { agent })
  t.after(() => c.core.close())
  const hello = await c.ask('hello')
  assert.deepEqual(keyIn(hello.agents), [false, 'key'])
  assert.deepEqual(hello.chats.map(({ key }) => key), [true, true])
  await refused(c.ask('chat.send', { chat: done, text: '#text', files: [] }), 'account')
  await refused(c.ask('chat.retry', { chat: held }), 'account')
  const { pick } = await c.pick('folder', w.project)
  await refused(create(c, { pick }), 'account')
  assert.deepEqual(agent.calls, [])

  for (const chat of [done, held]) await c.ask('chat.plan', { chat })
  await c.ask('chat.send', { chat: done, text: '#text', files: [] })
  await c.ask('chat.retry', { chat: held })
  await c.ask('agent.choose', { agent: 'claude', choice: 'plan' })
  assert.deepEqual(keyIn(c.messages.findLast(m => m.on === 'agents').agents), [undefined, undefined])
  await create(c, { pick })
  assert.deepEqual(sends(agent.calls), [false, false, false])
})

test('Mitten in der Arbeit wechselt kein Chat', async t => {
  const agent = fakeAgent({ hasKey: true })
  const { w, c } = await opened(t, { agent })
  await c.ask('agent.choose', { agent: 'claude', choice: 'key' })
  const chat = await c.start(w.project, '#langsam')
  await refused(c.ask('chat.plan', { chat }), 'state')
  await c.ask('chat.stop', { chat })
  await c.state(chat, 'idle')
  await c.ask('chat.plan', { chat })
  assert.equal(c.chats.get(chat).key, false)
  assert.equal(JSON.parse(readFileSync(join(w.root, chat, 'chat.json'), 'utf8')).key, false)
})

test('Eine Wahl, die sich nicht speichern lässt, gilt nicht', async t => {
  const { w, c } = await opened(t, { agent: fakeAgent({ hasKey: true }) })
  mkdirSync(join(w.root, 'index.json.tmp'))
  await refused(c.ask('agent.choose', { agent: 'claude', choice: 'key' }), 'store')
  const { pick } = await c.pick('folder', w.project)
  await refused(create(c, { pick }), 'account')
})
