import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { born, processes, runBook, stopTree } from './process-tree.mjs'

const run = { pid: 10, from: 100_000, to: 100_010, parent: 5 }
const p = (pid, parent, start) => ({ pid, parent, start })
/** Gestellte Prozessliste: Was beendet wurde, fehlt beim nächsten Mal. */
function system(...all) {
  const killed = []
  return { killed, list: async () => all.filter(x => !killed.includes(x.pid)), kill: pid => { killed.push(pid) } }
}

test('beendet den Prozess und alles darunter, sonst nichts', async () => {
  const s = system(p(5, 1, 1000), p(10, 5, 100_005), p(11, 10, 101_000), p(12, 11, 102_000), p(20, 5, 103_000), p(21, 20, 104_000))
  assert.equal(await stopTree(run, s), true)
  assert.deepEqual(s.killed, [10, 11, 12])
})

test('eine neu vergebene Prozessnummer trifft kein fremdes Programm', async () => {
  // Unter der Nummer läuft inzwischen etwas anderes.
  const later = system(p(10, 5, 900_000), p(11, 10, 901_000))
  assert.equal(await stopTree(run, later), false)
  assert.deepEqual(later.killed, [])
  // Ein älteres Programm nennt die Nummer noch als seinen Ursprung.
  const older = system(p(10, 5, 100_005), p(30, 10, 50_000), p(31, 30, 60_000), p(11, 10, 101_000))
  await stopTree(run, older)
  assert.deepEqual(older.killed, [10, 11])
})

test('was während des Beendens noch startet, wird auch beendet', async () => {
  let round = 0
  const killed = []
  const list = async () => [[p(10, 5, 100_005)], [p(11, 10, 100_900)], []][Math.min(round++, 2)]
  await stopTree(run, { list, kill: pid => killed.push(pid) })
  assert.deepEqual(killed, [10, 11])
})

test('nach einem Absturz endet nur, wessen Pinbase Desktop nicht mehr läuft', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-runs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'sub', 'x.runs')
  const book = runBook(file)
  book.add(run)
  book.add({ ...run, pid: 40 })
  book.add({ ...run, pid: undefined })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).map(r => r.pid), [10, 40])
  const alive = system(p(5, 1, 1000), p(10, 5, 100_005))
  const sweep = s => runBook(file, (row, options) => stopTree(row, { ...options, ...s })).sweep()
  await sweep(alive)
  assert.deepEqual(alive.killed, [])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).map(r => r.pid), [10, 40])
  // Lässt sich die Liste nicht lesen, bleibt der Eintrag für den nächsten Start.
  await sweep({ list: async () => { throw Error('private') } })
  assert.ok(existsSync(file))
  const crashed = system(p(10, 1, 100_005), p(11, 10, 101_000))
  await sweep(crashed)
  assert.deepEqual(crashed.killed, [10, 11])
  assert.ok(!existsSync(file))
  for (const damaged of ['', '{}', '[null,{"pid":"10"},{"pid":10}]']) {
    writeFileSync(file, damaged)
    await runBook(file, () => assert.fail('nichts zu beenden')).sweep()
  }
  book.drop(run)
})

test('ist Claude Code nach dem Absturz selbst schon weg, enden nur Befehle, die sicher von ihm sind', async () => {
  const row = {...run, seen: 160_000}
  const all = [p(11, 10, 101_000), p(12, 11, 170_000), p(30, 10, 160_001), p(31, 30, 161_000), p(32, 10, 99_999)]
  const s = system(...all)
  assert.equal(await stopTree(row, {...s, stray:true}), true)
  assert.deepEqual(s.killed, [11, 12])
  // Die Nummer gehört inzwischen einem anderen Programm. Dessen Befehle bleiben.
  const reused = system(p(10, 1, 165_000), ...all)
  await stopTree(row, {...reused, stray:true})
  assert.deepEqual(reused.killed, [11, 12])
  // Ohne diese Angabe, beim gewöhnlichen Stoppen und bei laufendem Pinbase Desktop endet nichts.
  const none = system(...all)
  assert.equal(await stopTree(run, {...none, stray:true}), false)
  assert.equal(await stopTree(row, none), false)
  await assert.rejects(stopTree(row, {...system(p(5, 1, 1000), ...all), kill:() => assert.fail('beendet'), stray:true}), /parent/)
  assert.deepEqual(none.killed, [])
})

test('die Liste nennt, wann ein Lauf zuletzt sicher lief, nur für eigene Läufe', async t => {
  t.mock.timers.enable({apis:['setInterval','Date'], now:200_000})
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-runs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'x.runs'), old = {...run, pid:40, seen:150_000}, mine = {...run}
  const seen = () => JSON.parse(readFileSync(file, 'utf8')).map(r => [r.pid, r.seen])
  writeFileSync(file, JSON.stringify([old]))
  const book = runBook(file, async () => { throw Error('parent') })
  await book.sweep()
  book.add(mine)
  assert.deepEqual(seen(), [[40, 150_000], [10, run.to]])
  t.mock.timers.tick(2000)
  assert.deepEqual(seen(), [[40, 150_000], [10, 202_000]])
  book.drop(mine)
  t.mock.timers.tick(2000)
  assert.deepEqual(seen(), [[40, 150_000]])
})

test('ein beendeter Lauf steht nicht mehr in der Liste', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pinbase-runs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'x.runs'), book = runBook(file)
  book.add(run)
  book.drop({ ...run })
  assert.ok(existsSync(file))
  book.drop(run)
  assert.ok(!existsSync(file))
  // Nicht beschreibbarer Ort: Der Auftrag startet trotzdem.
  writeFileSync(join(dir, 'datei'), '')
  runBook(join(dir, 'datei', 'x.runs')).add(run)
})

test('echte Prozesse: der Enkel endet mit, der Nachbar bleibt', { timeout: 60_000 }, async t => {
  const idle = 'setTimeout(()=>{},50000)'
  const start = code => born(() => spawn(process.execPath, ['-e', code], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))
  const { child, run } = start(`const c=require('child_process').spawn(process.execPath,['-e','${idle}'],{windowsHide:true});console.log(c.pid);${idle}`)
  const other = start(idle)
  t.after(() => { child.kill(); other.child.kill() })
  const kid = Number(String((await new Promise(ok => child.stdout.once('data', ok)))))
  const running = async () => (await processes()).map(x => x.pid).filter(pid => [child.pid, kid, other.child.pid].includes(pid)).length
  assert.equal(await running(), 3)
  assert.equal(await stopTree(run), true)
  assert.equal(await running(), 1)
  assert.equal(other.child.exitCode, null)
})
