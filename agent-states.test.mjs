import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentStates, codexReadiness } from './agent-states.mjs'

const failing = message => { throw Error(message) }

test('Codex meldet dieselben Zustände wie Claude Code und lässt keinen Prozess zurück', async () => {
  let find, connect, closed = 0, time = 0
  const state = codexReadiness({now:() => time, find:async () => find(), connect:async (folder, exe) => { assert.equal(exe, 'C:/x/codex.exe'); return connect() }})
  const client = signedIn => ({signedIn, close() { closed++ }})
  for (const [expected, found, started, open] of [
    ['missing', () => failing('codex_missing')],
    ['failed', () => failing('codex_start')],
    ['old', () => 'C:/x/codex.exe', () => failing('codex_start')],
    ['missing', () => 'C:/x/codex.exe', () => failing('codex_missing')],
    ['failed', () => 'C:/x/codex.exe', () => failing('codex_timeout')],
    ['failed', () => 'C:/x/codex.exe', () => client(async () => failing('codex')), 1],
    ['login', () => 'C:/x/codex.exe', () => client(async () => false), 1],
    ['ready', () => 'C:/x/codex.exe', () => client(async () => true), 1]
  ]) {
    [find, connect, closed] = [found, started, 0]
    time += 60_000
    assert.equal(await state.check(), expected)
    assert.equal(closed, open ?? 0)
  }
  assert.equal(state.program, 'C:/x/codex.exe')
})

test('das Fenster erfährt jede Änderung einmal, den Weg zur Anmeldung und nichts über Unbekanntes', async () => {
  const events = [], ages = [], waiting = new Set(), hidden = new Set()
  const source = (state, program) => ({state, program, async check(age) { ages.push(age); return this.state instanceof Error ? Promise.reject(this.state) : this.state }})
  const codex = source('ready', 'C:/x/codex.exe'), claude = source('login', 'C:/y/claude.exe')
  const states = agentStates(e => events.push(e), {waits:tool => waiting.has(tool), hidden:tool => hidden.has(tool)}, {codex, claude})
  const last = () => events.at(-1).items
  assert.equal(states.ready('claude'), false)
  // Vor der ersten Frage des Fensters gibt es nichts zu melden.
  states.update()
  assert.equal(events.length, 0)
  await states.check()
  assert.deepEqual(events[0], {type:'agents', items:['codex', 'claude'].map(tool => ({tool, state:'checking', waiting:false}))})
  assert.deepEqual(last(), [{tool:'codex', state:'ready', waiting:false},
    {tool:'claude', state:'login', waiting:false, login:{exe:'C:/y/claude.exe', args:['auth', 'login']}}])
  const count = events.length
  await states.check()
  assert.equal(events.length, count)
  assert.deepEqual(ages, [2000, 2000, 10_000, 2000])
  // Ist ein Ordner freigegeben, warten dort Aufträge. Wer bereit ist, lässt nichts warten.
  waiting.add('claude').add('codex')
  states.update()
  assert.deepEqual(last().map(i => i.waiting), [false, true])
  codex.state = 'login'
  claude.state = Error('kaputt')
  await states.check()
  assert.deepEqual(last(), [{tool:'codex', state:'login', waiting:true, login:{exe:'C:/x/codex.exe', args:['login']}}, {tool:'claude', state:'failed', waiting:true}])
  hidden.add('claude')
  states.update()
  assert.deepEqual(last().map(i => i.tool), ['codex'])
  ages.length = 0
  await states.check()
  assert.equal(ages.length, 1)
  hidden.delete('claude')
  claude.state = 'ready'
  await states.check()
  assert.equal(states.ready('claude'), true)
  hidden.add('claude')
  assert.equal(states.ready('claude'), false)
})
