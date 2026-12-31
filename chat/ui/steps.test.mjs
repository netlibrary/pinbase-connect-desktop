import { test } from 'node:test'
import assert from 'node:assert/strict'

// The modules talk to the window as soon as they are loaded
globalThis.window = { chrome: { webview: { addEventListener() {}, postMessage() {} } } }
const { blocks, summary } = await import('./steps.js')
const { setLanguage } = await import('./texts.js')

const step = (i, kind, target, state = 'done') => ({ i, t: 'step', kind, target, state })
const shape = found => found.map(({ type, steps }) => steps ? steps.map(({ i }) => i) : type)

test('steps add up to one line', () => {
  setLanguage('de')
  const steps = [step(1, 'drawing', 'x'), step(2, 'read', 'a'), step(3, 'read', 'a'), step(4, 'read', 'b'), step(5, 'change', 'a'), step(6, 'other', 'y')]
  assert.equal(summary(steps), 'Zeichnung angesehen, 2 Dateien gelesen, 1 Datei geändert, 1 weiterer Schritt')
  assert.equal(summary([step(1, 'read', 'a'), step(2, 'program', 'x', 'failed')]), '1 Datei gelesen, 1 Schritt fehlgeschlagen')
  assert.equal(summary([step(1, 'read', 'a'), step(2, 'program', 'x', 'stopped')]), '1 Datei gelesen')
  assert.equal(summary([step(1, 'program', 'x', 'stopped')]), 'Angehalten')
  assert.equal(summary([step(1, 'change', 'a', 'declined')]), 'Abgelehnt')
  setLanguage('en')
  assert.equal(summary(steps.slice(1, 5)), 'Read 2 files, changed 1 file')
})

test('steps in a row are one card, texts part them, questions do not', () => {
  const ask = { i: 4, t: 'ask', step: 3, state: 'open' }
  const items = [{ i: 1, t: 'user' }, step(2, 'read', 'a'), step(3, 'change', 'a', 'running'), ask]
  assert.deepEqual(shape(blocks(items, false)), ['user', [2], 'ask'])
  assert.deepEqual(shape(blocks([...items.slice(0, 3), { ...ask, state: 'yes' }, step(5, 'read', 'b')], true)), ['user', [2, 3, 5]])
  assert.deepEqual(shape(blocks([step(1, 'read', 'a'), { i: 2, t: 'text' }, step(3, 'read', 'b')], false)), [[1], 'text', [3]])
})

test('the last card says that the agent works', () => {
  const working = (items, on = true) => blocks(items, on).map(({ working }) => working)
  assert.deepEqual(working([{ i: 1, t: 'user' }]), [undefined, true])
  assert.deepEqual(working([step(1, 'read', 'a')]), [true])
  assert.deepEqual(working([step(1, 'read', 'a')], false), [false])
  assert.deepEqual(working([{ i: 1, t: 'user' }, { i: 2, t: 'end' }]), [undefined, undefined])
})

test('a card that did not change stays the same one', () => {
  const items = [step(1, 'read', 'a'), { i: 2, t: 'text' }, step(3, 'read', 'b')]
  const before = blocks(items, true)
  const after = blocks([...items, step(4, 'read', 'c')], true, before)
  assert.equal(after[0], before[0])
  assert.notEqual(after[2], before[2])
})

test('an end the user has moved on from is hidden', () => {
  assert.deepEqual(shape(blocks([{ i: 1, t: 'user' }, { i: 2, t: 'end', again: true }], false)), ['user'])
})
