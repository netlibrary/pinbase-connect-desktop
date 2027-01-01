import { test } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import assert from 'node:assert/strict'
import { runActivity } from './activity.mjs'

function project(t) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-activity-'))), folder = join(base, 'projekt')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  mkdirSync(folder)
  return folder
}
/** Was der Agent in einer Aufnahme gesagt hat */
const said = (name, folder) => readFileSync(new URL('./chat/test/records/' + name, import.meta.url), 'utf8')
  .replaceAll('{folder}', JSON.stringify(folder).slice(1, -1)).split('\n').filter(Boolean).map(line => JSON.parse(line).out).filter(Boolean)

/** Ein Lauf von Claude Code, dessen Wörter mitgeschrieben werden */
function claude(folder) {
  const words = [], run = runActivity(folder, () => words.push(run.now))
  let count = 0
  const use = (name, input) => {
    const id = 'call-' + ++count
    run.claude({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
    return (details, more) => run.claude({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', ...more }] }, tool_use_result: details })
  }
  const write = (file_path, isNew, more) => use('Write', { file_path, content: 'geheim' })({ originalFile: isNew ? null : 'alt' }, more)
  return { run, words, use, write }
}
function codex(folder) {
  const words = [], run = runActivity(folder, () => words.push(run.now))
  const change = (changes, status = 'completed') => {
    const item = { id: 'a', type: 'fileChange', status, changes }
    run.codex('item/started', { item })
    run.codex('item/completed', { item })
  }
  return { run, words, change }
}

test('aufgezeichnete Läufe von Claude Code ergeben Wörter und nur erfolgreiche Änderungen', t => {
  const folder = project(t)
  const play = name => {
    const { run, words } = claude(folder)
    for (const event of said(name, folder)) run.claude(event)
    return { words, now: run.now, changes: run.changes }
  }
  const results = play('results.jsonl')
  assert.deepEqual(results.changes, { files: [{ path: 'neu.txt', change: 'ADDED' }, { path: 'notiz.txt', change: 'CHANGED' }], total: 2 })
  assert.ok(results.words.includes('EDITING') && results.words.includes('TERMINAL') && results.words.includes('READING'))
  const tools = play('tools.jsonl')
  assert.deepEqual(tools.words.filter(word => word !== 'THINKING'), ['READING', 'READING', 'READING', 'READING', 'EDITING', 'TERMINAL', 'WEB'])
  assert.deepEqual(tools.changes, { files: [{ path: 'heft.ipynb', change: 'CHANGED' }], total: 1 })
  for (const name of ['read-only.jsonl', 'failures.jsonl']) assert.equal(play(name).changes, undefined, name)
  for (const { now } of [results, tools]) assert.equal(now, 'THINKING')
})

test('aufgezeichnete Läufe von Codex ergeben dieselben Wörter und die Dateien', t => {
  const folder = project(t)
  const play = name => {
    const { run, words } = codex(folder)
    for (const { method, params } of said(name, folder)) run.codex(method, params)
    return { words, now: run.now, changes: run.changes }
  }
  // b.md entsteht und verschwindet wieder, notiz.txt heißt danach um.txt.
  const dialog = play('codex-dialog.jsonl')
  assert.deepEqual(dialog.changes, { files: [{ path: 'notiz.txt', change: 'DELETED' }, { path: 'um.txt', change: 'ADDED' }], total: 2 })
  assert.deepEqual(dialog.words.filter(word => word !== 'THINKING'), ['READING', 'EDITING', 'EDITING', 'EDITING', 'TERMINAL', 'TERMINAL'])
  assert.equal(dialog.now, 'THINKING')
  const refused = play('codex-refused.jsonl')
  assert.deepEqual([refused.changes, refused.words[0]], [undefined, 'EDITING'])
  // Aufrufe anderer Server haben kein eigenes Wort.
  assert.deepEqual(play('codex-tools.jsonl').words, [])
})

test('es gilt der neueste noch laufende Schritt, Unbekanntes heißt überlegen', t => {
  const { run, words, use } = claude(project(t))
  assert.equal(run.now, 'THINKING')
  const agent = use('Agent', { prompt: 'x' }), tests = use('Bash', { command: 'npm test' }), read = use('Read', { file_path: 'a' })
  use('mcp__pinbase-memory__task', { action: 'read' })()
  assert.equal(run.now, 'READING')
  read()
  assert.equal(run.now, 'TESTING')
  tests()
  agent()
  use('PowerShell', { command: 'git status' })
  use('constructor', {})
  assert.deepEqual(words, ['TESTING', 'READING', 'TESTING', 'THINKING', 'TERMINAL'])
  // Mit dem Ergebnis ist nichts mehr offen.
  run.claude({ type: 'result' })
  assert.equal(run.now, 'THINKING')
})

test('mehrere Änderungen einer Datei werden zu einer', t => {
  const folder = project(t), file = name => join(folder, name)
  const { run, change } = codex(folder)
  const add = path => ({ path: file(path), kind: { type: 'add' } }), update = path => ({ path: file(path), kind: { type: 'update' } })
  const remove = path => ({ path: file(path), kind: { type: 'delete' } })
  for (const step of [add('neu'), update('neu'), add('kurz'), remove('kurz'), remove('wieder'), add('wieder'), update('weg'), remove('weg')]) change([step])
  assert.deepEqual(run.changes, { total: 3, files: [{ path: 'neu', change: 'ADDED' }, { path: 'wieder', change: 'CHANGED' }, { path: 'weg', change: 'DELETED' }] })
  // Codex nennt auch das Ersetzen „add“. Eine ältere Datei war vorher schon da.
  writeFileSync(file('alt'), 'x')
  utimesSync(file('alt'), 1, 1)
  const later = codex(folder)
  later.change([add('alt')], 'declined')
  assert.equal(later.run.changes, undefined)
  // Bleibt von allem nichts übrig, sagt die Liste das, statt zu fehlen.
  const nothing = codex(folder)
  nothing.change([add('x')])
  nothing.change([remove('x')])
  assert.deepEqual(nothing.run.changes, { files: [], total: 0 })
})

test('eine von Codex ersetzte ältere Datei gilt als geändert', async t => {
  const folder = project(t), path = join(folder, 'alt.txt')
  writeFileSync(path, 'x')
  await new Promise(done => setTimeout(done, 2100))
  const { run, change } = codex(folder)
  writeFileSync(path, 'y')
  writeFileSync(join(folder, 'neu.txt'), 'y')
  change(['alt.txt', 'neu.txt'].map(name => ({ path: join(folder, name), kind: { type: 'add' } })))
  assert.deepEqual(run.changes.files, [{ path: 'alt.txt', change: 'CHANGED' }, { path: 'neu.txt', change: 'ADDED' }])
})

test('kein Pfad führt aus dem Projektordner, und nichts Unsichtbares steht darin', t => {
  const folder = project(t), outside = join(dirname(folder), 'fremd')
  mkdirSync(outside)
  symlinkSync(outside, join(folder, 'link'), 'junction')
  const { run, write } = claude(folder)
  for (const path of [join(outside, 'a.txt'), join(folder, 'link', 'b.txt'), join(folder, '..', 'c.txt'), '../d.txt', join(homedir(), 'e.txt'), '~/f.txt', folder, '', undefined, 7,
    join(folder, 'g\u202Ename.txt'), join(folder, 'h\u200B.txt'), join(folder, 'i\u0007.txt'), folder + '2/j.txt']) write(path, true)
  assert.equal(run.changes, undefined)
  write('unter/k.txt', true)
  write(join(folder, 'unter', '..', 'l.txt'), false)
  if (process.platform === 'win32') {
    write(folder.toUpperCase() + '\\M.txt', true)
    write('/' + folder[0].toLowerCase() + folder.slice(2).replaceAll('\\', '/') + '/m.txt', false)
  }
  assert.deepEqual(run.changes.files, [{ path: 'unter/k.txt', change: 'ADDED' }, { path: 'l.txt', change: 'CHANGED' },
    ...(process.platform === 'win32' ? [{ path: 'M.txt', change: 'ADDED' }] : [])])
})

test('ein ganzes Laufwerk, der Ordner der Benutzer und der eigene bekommen keine Liste', () => {
  for (const folder of [parse(homedir()).root, dirname(homedir()), homedir(), homedir() + '/', ...(process.platform === 'win32' ? ['C:\\Users\\', 'd:/users'] : ['/home'])]) {
    const { run, write } = claude(folder)
    write(join(homedir(), 'projekt', 'a.txt'), true)
    assert.deepEqual([run.changes, run.now], [undefined, 'THINKING'], folder)
  }
})

test('nach dem Benutzerordner benannte Ordner von Claude Code fehlen in der Liste', t => {
  const { run, write } = claude(project(t)), home = homedir().replace(/[^a-z\d]/gi, '-')
  for (const name of [home, home + '-projekt', home.toUpperCase() + '-projekt']) write(`projects/${name}/memory/notiz.md`, true)
  assert.equal(run.changes, undefined)
  write(`src/x${home}-projekt.md`, true)
  write(`src/${home}er.md`, true)
  assert.equal(run.changes.total, 2)
})

test('höchstens 200 Einträge und 300 Zeichen, gezählt wird alles', t => {
  const { run, write } = claude(project(t))
  write('🙂'.repeat(100) + '/' + 'a'.repeat(199), true)
  write('a'.repeat(200) + '/' + 'b'.repeat(200), true)
  for (let i = 0; i < 210; i++) write('datei' + i, true)
  const { files, total } = run.changes
  assert.deepEqual([files.length, total, [...files[0].path].length, files[1].path], [200, 212, 300, 'datei0'])
})

test('ohne nähere Angaben entscheidet der Text, abgelehnt oder gescheitert zählt nicht', t => {
  const { run, use, write } = claude(project(t))
  use('Write', { file_path: 'a' })(undefined, { content: 'File created successfully at: a' })
  use('Write', { file_path: 'b' })(undefined, { content: [{ type: 'text', text: 'The file b has been updated.' }] })
  use('NotebookEdit', { notebook_path: 'c.ipynb' })({ error: 'nicht gefunden' })
  write('d', true, { is_error: true })
  use('Read', { file_path: 'e' })({ originalFile: null })
  assert.deepEqual(run.changes.files, [{ path: 'a', change: 'ADDED' }, { path: 'b', change: 'CHANGED' }])
})

test('Unsinn stört nicht', t => {
  const broken = runActivity(project(t), () => { throw Error('moved') })
  for (const event of [undefined, null, 5, {}, { type: 'assistant', message: { content: [null] } }, { type: 'assistant', message: { content: 'x' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 1, name: 'Read' }] } }, { type: 'user', message: { content: [{ type: 'tool_result' }] } }]) broken.claude(event)
  for (const params of [undefined, null, {}, { item: {} }, { item: { type: 'fileChange', status: 'completed', changes: [{}] } }, { item: { type: 'commandExecution', id: 1 } }]) {
    broken.codex('item/started', params)
    broken.codex('item/completed', params)
  }
  broken.codex(undefined)
  assert.equal(broken.changes, undefined)
  const gone = runActivity(join(project(t), 'fehlt'))
  assert.equal(gone.now, 'THINKING')
})
