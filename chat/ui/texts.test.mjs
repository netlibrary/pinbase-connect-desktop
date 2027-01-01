import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day, moment, setLanguage, t, texts } from './texts.js'

const names = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))].sort()

test('every text has German and English with the same values', () => {
  for (const [key, both] of Object.entries(texts)) {
    assert.equal(both.length, 2, key)
    assert.ok(both.every(text => text.trim()), key)
    assert.deepEqual(names(both[0]), names(both[1]), key)
  }
})

test('every count has a form for one and one for many', () => {
  for (const [key, both] of Object.entries(texts)) {
    for (const text of both) assert.equal(text.split(' | ').length, text.includes('{n}') ? 2 : 1, `${key}: ${text}`)
  }
})

test('counts, numbers and times are written like in the language', () => {
  const at = new Date(2026, 2, 4, 15, 0).getTime()
  setLanguage('de')
  assert.equal(t('step.filesRead', { n: 1 }), '1 Datei gelesen')
  assert.equal(t('cut.lines', { n: 97_000 }), '97.000 Zeilen ausgelassen')
  assert.equal(moment(at, at), 'um 15:00 Uhr')
  assert.equal(moment(at, at - 86_400_000), 'am Mittwoch um 15:00 Uhr')
  setLanguage('en')
  assert.equal(t('step.filesRead', { n: 1 }), 'Read 1 file')
  assert.equal(t('cut.lines', { n: 97_000 }), '97,000 lines left out')
  assert.match(moment(at, at), /^at 3:00\sPM$/)
  setLanguage('de')
  assert.deepEqual([0, 1, 3, 90].map(days => day(at - days * 86_400_000, at)), ['Heute', 'Gestern', '1. März', '4. Dezember 2025'])
  setLanguage('en')
  assert.deepEqual([0, 1, 3].map(days => day(at - days * 86_400_000, at)), ['Today', 'Yesterday', 'March 1'])
  setLanguage('fr')
  assert.equal(t('step.filesRead', { n: 0 }), '0 Dateien gelesen')
})
