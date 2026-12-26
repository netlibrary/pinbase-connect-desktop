import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addRun, dropRuns, openRuns, readRuns, runsDir } from './hook-runs.mjs'

const day = 864e5
/** Noon on the clock of this computer, so that a test stays within one day */
const noon = new Date(2026, 11, 25, 12).getTime()
const hook = randomUUID()
const schedule = 'c'.repeat(32)

function journal(t) {
  const home = mkdtempSync(join(tmpdir(), 'pinbase-runs-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = runsDir(home)
  const file = at => join(dir, Math.floor(at / day) % 9 + '.log')
  return {
    dir, file,
    note: (at, result, more = {}) => appendFileSync(file(at), [at, more.id ?? hook, more.tool ?? 'claude', more.moment ?? 'before', result].join(' ') + '\n'),
    read: (now = noon, hooks = [hook], schedules = []) => readRuns(dir, hooks, schedules, now)
  }
}
const rows = ({ runs }) => runs.map(r => [r.result, Date.parse(r.from), Date.parse(r.to), r.count])

test('Opening creates what is missing and empties only the file of tomorrow', async t => {
  const j = journal(t)
  assert.deepEqual(await j.read(), { runs: [], cut: false })
  await addRun(j.dir, { id: hook, tool: 'claude', moment: 'done', result: 'done', at: noon })
  assert.ok(!existsSync(j.dir))
  await openRuns(j.dir, noon)
  assert.deepEqual(readdirSync(j.dir).sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8].map(n => n + '.log'))
  for (let n = 0; n < 9; n++) writeFileSync(join(j.dir, n + '.log'), 'x')
  await openRuns(j.dir, noon)
  assert.deepEqual(readdirSync(j.dir).filter(f => statSync(join(j.dir, f)).size === 0).map(f => join(j.dir, f)), [j.file(noon + day)])
  await dropRuns(j.dir)
  assert.ok(!existsSync(j.dir))
  await dropRuns(j.dir)
})

test('Seven full days stay, at every hour', async t => {
  const j = journal(t)
  const midnight = Date.UTC(2026, 11, 25)
  for (const now of [midnight, midnight + 36e5, midnight + day - 1]) {
    await openRuns(j.dir, now - 7 * day + 1)
    j.note(now - 7 * day + 1, 'error')
    for (let at = now - 7 * day + 1; at <= now; at += 36e5) await openRuns(j.dir, at)
    await openRuns(j.dir, now)
    assert.deepEqual(rows(await j.read(now)), [['error', now - 7 * day + 1, now - 7 * day + 1, 1]])
    await dropRuns(j.dir)
  }
})

test('Only complete lines of known hooks from the last seven days count', async t => {
  const j = journal(t)
  mkdirSync(j.dir, { recursive: true })
  j.note(noon - 1000, 'stopped')
  j.note(noon - 7 * day + 1000, 'stopped')
  j.note(noon - 7 * day - 1000, 'stopped')
  j.note(noon + 1000, 'stopped')
  j.note(noon - 1000, 'stopped', { id: randomUUID() })
  j.note(noon - 1000, 'stopped', { id: schedule })
  j.note(noon - 1000, 'started', { moment: 'time' })
  j.note(noon - 1000, 'allowed')
  j.note(noon - 1000, 'stopped', { tool: 'other' })
  appendFileSync(j.file(noon), `${noon} ${hook} claude before stopped C:\\geheim\n ${noon} ${hook} claude before stopped\n${noon} ${hook} claude before stop`)
  const { runs, cut } = await j.read(noon, [hook], [{ id: schedule, tool: 'claude', last: null }])
  assert.deepEqual([runs.map(r => Date.parse(r.to)), cut], [[noon - 1000, noon - 7 * day + 1000], false])
  assert.deepEqual(runs[0], { hook, schedule: null, tool: 'claude', moment: 'before', result: 'stopped',
    from: new Date(noon - 1000).toISOString(), to: new Date(noon - 1000).toISOString(), count: 1 })
  // The half line was finished in the meantime.
  appendFileSync(j.file(noon), 'ped\n')
  assert.equal((await j.read()).runs[0].count, 2)
  // Not from Pinbase: far more than any day of checks can write
  writeFileSync(j.file(noon), `${noon} ${hook} claude before stopped\n`.repeat(70_000))
  assert.deepEqual((await j.read()).runs.map(r => Date.parse(r.to)), [noon - 7 * day + 1000])
})

test('A day of passes is one row, a stop and an error stay single', async t => {
  const j = journal(t)
  await openRuns(j.dir, noon)
  const h = 36e5
  for (let i = 0; i < 5; i++) j.note(noon - 5 * h + i * h, 'passed')
  j.note(noon - 3 * h, 'passed', { tool: 'codex' })
  j.note(noon - 2 * h, 'stopped')
  j.note(noon - 2 * h + 50_000, 'stopped')
  j.note(noon - 2 * h + 100_000, 'stopped')
  j.note(noon - 2 * h + 170_000, 'stopped')
  j.note(noon - 2 * h + 170_000, 'error')
  assert.deepEqual(rows(await j.read()), [
    ['passed', noon - 5 * h, noon - h, 5],
    ['stopped', noon - 2 * h + 170_000, noon - 2 * h + 170_000, 1],
    ['error', noon - 2 * h + 170_000, noon - 2 * h + 170_000, 1],
    ['stopped', noon - 2 * h, noon - 2 * h + 100_000, 3],
    ['passed', noon - 3 * h, noon - 3 * h, 1]
  ])
})

test('Midnight on the clock starts a new row', async t => {
  const j = journal(t)
  await openRuns(j.dir, noon)
  const midnight = new Date(2026, 11, 25).getTime()
  for (const result of ['passed', 'stopped']) for (const at of [midnight - 2, midnight - 1, midnight]) j.note(at, result)
  assert.deepEqual(rows(await j.read()).sort(), [
    ['passed', midnight - 2, midnight - 1, 2], ['passed', midnight, midnight, 1], ['stopped', midnight - 2, midnight - 1, 2], ['stopped', midnight, midnight, 1]].sort())
})

test('Of too many rows errors and the last run of each hook stay, then stops', async t => {
  const j = journal(t)
  await openRuns(j.dir, noon)
  const hooks = Array.from({ length: 30 }, () => randomUUID())
  const count = (runs, result) => runs.filter(r => r.result === result).length
  j.note(noon - 6 * day, 'error')
  for (const id of hooks) for (const back of [0, 1, 2]) j.note(noon - 1000 - back * day, 'passed', { id })
  for (let i = 0; i < 20; i++) j.note(noon - 5000 - i * 120_000, 'stopped')
  // The oldest quiet rows go first.
  const some = await j.read(noon, [hook, ...hooks])
  assert.deepEqual([some.runs.length, some.cut, count(some.runs, 'error'), count(some.runs, 'stopped'), count(some.runs, 'passed')], [100, true, 1, 20, 79])
  assert.equal(some.runs.filter(r => r.to === new Date(noon - 1000 - 2 * day).toISOString()).length, 19)
  for (let i = 20; i < 120; i++) j.note(noon - 5000 - i * 120_000, 'stopped')
  const { runs, cut } = await j.read(noon, [hook, ...hooks])
  assert.deepEqual([runs.length, cut, count(runs, 'error'), count(runs, 'stopped')], [100, true, 1, 69])
  assert.deepEqual(new Set(runs.filter(r => r.result === 'passed').map(r => r.hook)), new Set(hooks))
  assert.deepEqual(runs.map(r => r.to), runs.map(r => r.to).sort().reverse())
  assert.equal(Date.parse(runs.findLast(r => r.result === 'stopped').to), noon - 5000 - 68 * 120_000)
})

test('Many errors are counted per day beyond the newest ones and leave room for the rest', async t => {
  const j = journal(t)
  await openRuns(j.dir, noon)
  const other = randomUUID()
  // Two hours of failed checks on each of three days
  for (let back = 0; back < 3; back++) for (let i = 0; i < 60; i++) j.note(noon - back * day - i * 120_000, 'error')
  j.note(noon - 2 * day - 1000, 'done', { id: other, moment: 'done' })
  const { runs, cut } = await j.read(noon, [hook, other])
  assert.deepEqual([runs.length, cut], [44, false])
  assert.deepEqual(rows({ runs }).slice(39), [
    ['error', noon - 39 * 120_000, noon - 39 * 120_000, 1],
    ['error', noon - 59 * 120_000, noon - 40 * 120_000, 20],
    ['error', noon - day - 59 * 120_000, noon - day, 60],
    ['error', noon - 2 * day - 59 * 120_000, noon - 2 * day, 60],
    ['done', noon - 2 * day - 1000, noon - 2 * day - 1000, 1]])
})

test('A start of a set time is noted once', async t => {
  const j = journal(t)
  await openRuns(j.dir, noon)
  const of = last => [{ id: schedule, tool: 'codex', last }]
  const first = new Date(noon - 2 * day).toISOString(), second = new Date(noon - 5000).toISOString()
  for (let i = 0; i < 2; i++) assert.deepEqual((await j.read(noon, [], of(first))).runs, [
    { hook: null, schedule, tool: 'codex', moment: 'time', result: 'started', from: first, to: first, count: 1 }])
  assert.equal(readFileSync(j.file(noon - 2 * day), 'utf8').split('\n').length, 2)
  assert.deepEqual((await j.read(noon, [], of(second))).runs.map(r => [r.to, r.count]), [[second, 1], [first, 1]])
  for (const last of [null, new Date(noon - 8 * day).toISOString(), new Date(noon + 5000).toISOString(), 'x']) assert.equal((await j.read(noon, [], of(last))).runs.length, 2)
  // Noted twice all the same
  j.note(noon - 5000, 'started', { id: schedule, tool: 'codex', moment: 'time' })
  assert.deepEqual((await j.read(noon, [], of(second))).runs.map(r => r.count), [1, 1])
  // Its folder is gone
  await dropRuns(j.dir)
  assert.deepEqual(await j.read(noon, [], of(second)), { runs: [], cut: false })
  assert.ok(!existsSync(j.dir))
})
