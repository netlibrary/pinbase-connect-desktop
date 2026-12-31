import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brief, changeFrom, changeOf, stampOf, textOf } from './changes.mjs'
import { limits } from '../limits.mjs'

const lines = (count, word = 'Zeile') => Array.from({ length: count }, (_, i) => word + ' ' + (i + 1))

test('a change at the start, in the middle and at the end keeps three lines around it', () => {
  const before = lines(20), after = ['Neu', ...before.slice(0, 9), 'Anders', ...before.slice(10, 19)]
  const change = changeOf('a.txt', before.join('\n') + '\n', after.join('\n') + '\n')
  assert.deepEqual({ ...change, lines: undefined }, { path: 'a.txt', kind: 'edit', added: 2, removed: 2, lines: undefined, cut: 0 })
  assert.deepEqual(change.lines, [['+', 1, 'Neu'], [' ', 2, 'Zeile 1'], [' ', 3, 'Zeile 2'], [' ', 4, 'Zeile 3'],
    [' ', 8, 'Zeile 7'], [' ', 9, 'Zeile 8'], [' ', 10, 'Zeile 9'], ['-', 10, 'Zeile 10'], ['+', 11, 'Anders'], [' ', 12, 'Zeile 11'], [' ', 13, 'Zeile 12'], [' ', 14, 'Zeile 13'],
    [' ', 18, 'Zeile 17'], [' ', 19, 'Zeile 18'], [' ', 20, 'Zeile 19'], ['-', 20, 'Zeile 20']])
})
test('new, deleted and empty files', () => {
  assert.deepEqual(changeOf('a', null, 'eins\nzwei'), { path: 'a', kind: 'add', added: 2, removed: 0, lines: [['+', 1, 'eins'], ['+', 2, 'zwei']], cut: 0 })
  assert.deepEqual(changeOf('a', 'eins\n', null), { path: 'a', kind: 'remove', added: 0, removed: 1, lines: [['-', 1, 'eins']], cut: 0 })
  assert.deepEqual(changeOf('a', null, ''), { path: 'a', kind: 'add', added: 0, removed: 0, lines: [], cut: 0 })
})
test('Windows line ends do not make every line a change', () => {
  assert.deepEqual(changeOf('a', 'eins\r\nzwei\r\n', 'eins\nZWEI\n').lines, [[' ', 1, 'eins'], ['-', 2, 'zwei'], ['+', 2, 'ZWEI']])
})
test('finds single changes in 10 000 lines quickly and cuts a change of all lines', () => {
  const before = lines(10_000), after = before.with(5000, 'neu')
  const start = performance.now(), change = changeOf('a', before.join('\n'), after.join('\n'))
  assert.deepEqual([change.added, change.removed, change.lines.length], [1, 1, 8])
  const whole = changeOf('a', before.join('\n'), lines(10_000, 'Anders').join('\n'))
  assert.deepEqual([whole.added, whole.removed, whole.lines.length, whole.cut], [10_000, 10_000, limits.diffLines, 20_000 - limits.diffLines])
  assert.ok(performance.now() - start < 2000)
})
test('the shown lines always belong to the texts', () => {
  let seed = 7
  const any = max => (seed = seed * 16807 % 2147483647) % max
  for (let round = 0; round < 500; round++) {
    const [a, b] = [0, 1].map(() => Array.from({ length: any(12) }, () => 'abc'[any(3)]))
    const change = changeOf('x', a.map(l => l + '\n').join(''), b.map(l => l + '\n').join(''))
    assert.equal(change.added - change.removed, b.length - a.length)
    for (const [sign, number, text] of change.lines) assert.equal((sign === '-' ? a : b)[number - 1], text)
  }
})
test('only a finished step cuts long lines, and control characters stay visible', () => {
  const change = changeOf('a', null, 'x'.repeat(600) + '\na\u001B[8mb\tc'), [[, , long], [, , odd]] = change.lines
  assert.equal(long, 'x'.repeat(600))
  assert.equal(brief(change).lines[0][2], 'x'.repeat(limits.diffWidth) + '…')
  assert.equal(odd, 'a\uFFFD[8mb\tc')
})
test('reads the passages an agent reports', () => {
  assert.deepEqual(changeFrom('a', [{ oldStart: 4, newStart: 5, lines: [' vor', '-alt', '+neu', '+dazu', '\\ No newline at end of file'] }]),
    { path: 'a', kind: 'edit', added: 2, removed: 1, lines: [[' ', 5, 'vor'], ['-', 5, 'alt'], ['+', 6, 'neu'], ['+', 7, 'dazu']], cut: 0 })
})
test('a stamp changes with the content, also when a file appears', () => {
  const folder = mkdtempSync(join(tmpdir(), 'chat-changes-')), file = join(folder, 'a.txt')
  try {
    const missing = stampOf(file)
    assert.equal(textOf(file), null)
    writeFileSync(file, 'eins')
    const first = stampOf(file)
    assert.notEqual(first, missing)
    assert.equal(stampOf(file), first)
    writeFileSync(file, 'zwei')
    assert.notEqual(stampOf(file), first)
    // The same missing file, but its folder leads somewhere else now
    const inner = join(folder, 'neu', 'b.txt'), before = stampOf(inner)
    assert.equal(stampOf(inner), before)
    mkdirSync(join(folder, 'fremd'))
    symlinkSync(join(folder, 'fremd'), join(folder, 'neu'), 'junction')
    assert.notEqual(stampOf(inner), before)
  } finally { rmSync(folder, { recursive: true }) }
})
