import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keptHooks } from './hook-kept.mjs'

const day = 24 * 3600_000
const gone = { entry: '{"type":"command","command":"node a.mjs --token SECRET"}' }
/** Stands for Windows: reversible, and nobody reads the content in the file */
const fake = async (value, open) => (open ? Buffer.from(value, 'base64').toString() : Buffer.from(value).toString('base64'))

function store(t, more = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-kept-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'kept-hooks.json')
  const s = {
    dir, file, now: Date.parse('2026-09-28T10:00:00Z'),
    open: () => (s.kept = keptHooks({ file, protect: fake, now: () => s.now, ...more })),
    saved: () => JSON.parse(readFileSync(file, 'utf8')),
    item: (id, days = 30, extra = {}) => ({ id, pairing: 'p', tool: 'claude', short: { event: 'Stop' }, known: 'k', beside: 0, text: 'dGV4dA==', until: days === null ? null : new Date(s.now + days * day).toISOString(), ...extra })
  }
  s.open()
  return s
}

test('A text is encrypted, survives a restart and is opened again', async t => {
  const s = store(t)
  const text = await s.kept.seal(gone)
  await s.kept.put(s.item('a', 30, { text }))
  assert.ok(!readFileSync(s.file, 'utf8').includes('SECRET'))
  assert.deepEqual([s.saved().format, s.saved().items.length], [1, 1])
  s.open()
  assert.deepEqual(s.kept.items, [])
  assert.equal(await s.kept.ready(), true)
  assert.deepEqual(await s.kept.open('a'), gone)
  assert.equal(s.kept.isOpen('a'), true)
  // Only the copy that is out of date goes, never a newer one with the same id.
  await s.kept.drop('a', 'another text')
  assert.equal(s.saved().items.length, 1)
  await s.kept.drop('a', text)
  assert.deepEqual(s.saved().items, [])
  await assert.rejects(s.kept.open('a'), /failed/)
  assert.deepEqual(readdirSync(s.dir), ['kept-hooks.json'])
})

test('Windows itself encrypts, and nobody but this user opens it', { skip: process.platform !== 'win32' }, async t => {
  const s = store(t, { protect: undefined })
  const text = await s.kept.seal(gone)
  assert.ok(text.length > 100 && !Buffer.from(text, 'base64').includes('SECRET'))
  await s.kept.put(s.item('a', 30, { text }))
  await s.kept.put(s.item('b', 30, { text: Buffer.from('nothing').toString('base64') }))
  s.open()
  await s.kept.ready()
  assert.deepEqual(await s.kept.open('a'), gone)
  await assert.rejects(s.kept.open('b'), /failed/)
  assert.deepEqual([s.kept.isOpen('a'), s.kept.isOpen('b')], [true, false])
  // Still there: the user decides.
  assert.equal(s.saved().items.length, 2)
})

test('Only the date, a click or a newer copy removes a text', async t => {
  const s = store(t)
  await s.kept.put(s.item('off', null))
  await s.kept.put(s.item('late', 30))
  await s.kept.put(s.item('soon', 2))
  s.now += 3 * day
  s.open()
  await s.kept.clean()
  assert.deepEqual(s.kept.items.map(i => i.id), ['off', 'late'])
  await s.kept.date('off', true)
  assert.equal(s.kept.get('off').until, new Date(s.now + 30 * day).toISOString())
  await s.kept.date('off', false)
  s.now += 400 * day
  await s.kept.clean()
  assert.deepEqual(s.saved().items.map(i => i.id), ['off'])
  // An older copy of the same entry goes, one of a hook that is off in this pairing does not.
  for (const [id, days, pairing] of [['old', 5, 'p'], ['before', null, 'other'], ['else', 5, 'p'], ['new', 30, 'p']]) await s.kept.put(s.item(id, days, { pairing, known: id === 'else' ? 'x' : 'k' }))
  await s.kept.trim('new', i => i.known === 'k')
  assert.deepEqual(s.kept.items.map(i => i.id), ['off', 'else', 'new'])
})

test('45 deleted hooks: 40 stay, the new ones always, and none that is switched off goes', async t => {
  const s = store(t)
  for (let i = 0; i < 6; i++) await s.kept.put(s.item('off' + i, null))
  for (let i = 0; i < 45; i++) {
    s.now += 1000
    await s.kept.put(s.item('d' + i))
    // Nothing goes before the entry really left its file.
    assert.ok(s.kept.items.length <= 47)
    await s.kept.trim('d' + i, () => false)
    assert.equal(s.kept.items.at(-1).id, 'd' + i)
  }
  const ids = s.saved().items.map(i => i.id)
  assert.deepEqual([ids.filter(i => i.startsWith('off')).length, ids.filter(i => i.startsWith('d')).length, ids.includes('d4'), ids.includes('d5')], [6, 40, false, true])
})

test('Many changes at once lose nothing', async t => {
  const s = store(t)
  await Promise.all(Array.from({ length: 30 }, (_, i) => s.kept.put(s.item('i' + i)).then(() => i % 3 ? null : s.kept.drop('i' + i))))
  assert.equal(s.saved().items.length, 20)
  assert.deepEqual(s.kept.items, s.saved().items)
})

test('A damaged file is set aside with all it had, what can be read goes on', async t => {
  const s = store(t)
  await s.kept.put(s.item('a'))
  const whole = readFileSync(s.file, 'utf8')
  const broken = [whole.slice(0, -9), '', 'null', '[]', '{"format":1}', '{"items":[]}']
  for (const text of broken) {
    writeFileSync(s.file, text)
    s.open()
    s.now += 1
    assert.equal(await s.kept.ready(), true)
    assert.deepEqual(s.kept.items, [])
    assert.equal(readFileSync(join(s.dir, `kept-hooks.${s.now}.damaged.json`), 'utf8'), text)
    await s.kept.put(s.item('b'))
    assert.deepEqual(s.saved().items.map(i => i.id), ['b'])
  }
  writeFileSync(s.file, JSON.stringify({ format: 1, items: [{ id: 'x' }, s.item('c')] }))
  s.now += 1
  s.open()
  await s.kept.ready()
  assert.deepEqual([s.kept.items.map(i => i.id), s.saved().items.map(i => i.id)], [['c'], ['c']])
  assert.equal(readdirSync(s.dir).length, broken.length + 2)
  await s.kept.clean()
  assert.equal(readdirSync(s.dir).length, broken.length + 2)
  writeFileSync(join(s.dir, 'kept-hooks.other.json'), '')
  s.now += 31 * day
  await s.kept.clean()
  assert.deepEqual(readdirSync(s.dir), ['kept-hooks.json', 'kept-hooks.other.json'])
})

test('A file of a newer version is neither used nor changed', async t => {
  const s = store(t)
  const text = JSON.stringify({ format: 2, items: [{ other: true }] })
  writeFileSync(s.file, text)
  assert.equal(await s.kept.ready(), false)
  await assert.rejects(s.kept.put(s.item('a')), /failed/)
  await assert.rejects(s.kept.clean(), /failed/)
  assert.equal(readFileSync(s.file, 'utf8'), text)
  assert.deepEqual([s.kept.items, readdirSync(s.dir)], [[], ['kept-hooks.json']])
})

test('What cannot be written is not there: no other step may count on it', async t => {
  const s = store(t)
  await s.kept.put(s.item('a'))
  rmSync(s.dir, { recursive: true })
  await assert.rejects(s.kept.put(s.item('b')))
  await assert.rejects(s.kept.drop('a'))
  assert.deepEqual(s.kept.items.map(i => i.id), ['a'])
})

test('A file in use at the start is read later and never replaced by an empty one', { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
  const s = store(t)
  await s.kept.put(s.item('a'))
  s.open()
  const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const holder = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', `$f=[IO.File]::Open('${s.file}','Open','Read','None');'held';[Console]::In.ReadLine()`], { windowsHide: true })
  t.after(() => holder.kill())
  await new Promise(done => holder.stdout.once('data', done))
  assert.equal(await s.kept.ready(), false)
  await assert.rejects(s.kept.put(s.item('b')), /locked/)
  const ended = new Promise(done => holder.once('exit', done))
  holder.stdin.end('\n')
  await ended
  await s.kept.put(s.item('b'))
  assert.deepEqual(s.saved().items.map(i => i.id), ['a', 'b'])
})
