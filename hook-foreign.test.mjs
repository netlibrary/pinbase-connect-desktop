import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDeepStrictEqual as eq } from 'node:util'
import { edit, hooksOf } from './hook-file.mjs'
import { aroundOf, commandOf, entriesOf, fits, giveBack, proofOf, take } from './hook-foreign.mjs'
import { guardCode, runCode } from './hook-guard.mjs'

const A = { type: 'command', command: 'a' }
const B = { type: 'command', command: 'b' }
const C = { type: 'command', command: 'c' }
const D = { type: 'command', command: 'd' }
const hook = '00000000-0000-4000-8000-000000000001'
const note = { type: 'command', command: 'node', args: ['-e', runCode({ tool: 'claude', hook, moment: 'done' })], timeout: 5 }
const pretty = (hooks, rest) => JSON.stringify({ ...rest, hooks }, null, 2)
const entries = (text, tool) => entriesOf({ text, hooks: hooksOf(text, tool).hooks }, tool)
const fixed = (text, tool) => entries(text, tool).map(e => e.fixed)

/** Files as people write them: line ends, tabs, spaces in odd places, escapes and numbers like 1.0 */
function documents(seed) {
  const next = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
  const pick = list => list[next(list.length)]
  let count = 0
  const handler = () => {
    const h = { ...pick([{ type: 'command', command: 'node C:/w/a.mjs --token X' }, { type: 'command', command: 'C:\\Program Files\\x.exe', args: ['-a', 'b "c"', 'ü/ß'] },
      { type: 'http', url: 'https://x.test/h' }]), statusMessage: 'n' + ++count }
    if (next(2)) h.timeout = 1 + next(600)
    if (next(4) === 0) h.own = { a: [1, { b: null }] }
    return h
  }
  const group = () => ({ ...(next(2) ? { matcher: pick(['Bash', 'Edit|Write', '']) } : {}), hooks: Array.from({ length: 1 + next(3) }, handler), ...(next(5) === 0 ? { more: 'x' } : {}) })
  const string = (v, hand) => (hand && next(3) === 0 ? JSON.stringify(v).replace(/[a-z]/, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) : JSON.stringify(v))
  function print(v, style, depth = 0) {
    const { mode, end, tab } = style
    const hand = mode === 'hand'
    const gap = hand ? pick(['', ' ', '  ']) : ''
    const line = d => (mode === 'compact' ? '' : mode === 'pretty' ? end + tab.repeat(d) : pick(['', ' ', end + tab.repeat(d)]))
    if (typeof v === 'string') return string(v, hand)
    if (typeof v === 'number' && hand) return pick([String(v), v + '.0', v + 'e0'])
    if (v === null || typeof v !== 'object') return JSON.stringify(v)
    const isList = Array.isArray(v)
    const items = isList ? v.map(x => print(x, style, depth + 1))
      : Object.entries(v).map(([k, x]) => string(k, hand) + gap + ':' + (mode === 'pretty' ? ' ' : gap) + print(x, style, depth + 1))
    const [open, close] = isList ? '[]' : '{}'
    return items.length ? open + line(depth + 1) + items.join(gap + ',' + line(depth + 1)) + line(depth) + close : open + close
  }
  return {
    next,
    make(tool) {
      const data = { ...(tool === 'claude' ? { env: { K: 'x' } } : {}), hooks: { Stop: Array.from({ length: 1 + next(4) }, group) } }
      return { data, text: print(data, { end: pick(['\n', '\r\n']), tab: pick(['  ', '    ', '\t']), mode: pick(['pretty', 'compact', 'hand']) }) }
    }
  }
}

for (const tool of ['claude', 'codex'])
  test(`Random files of ${tool}: out and back again leaves every byte, also after somebody else changed the file`, () => {
    const { next, make } = documents(12345)
    for (let i = 0; i < 1500; i++) {
      const { data, text } = make(tool)
      const index = next(data.hooks.Stop.length)
      const group = data.hooks.Stop[index]
      const at = tool === 'codex' ? group.hooks.length - 1 : next(group.hooks.length)
      const { text: without, gone } = take(text, { event: 'Stop', index, at }, tool)
      const left = JSON.parse(without).hooks.Stop
      assert.ok(!left.some(g => g.hooks.some(h => eq(h, group.hooks[at]))))
      if (tool === 'codex') assert.equal(left.length, data.hooks.Stop.length)
      const back = giveBack(without, gone, tool)
      assert.deepEqual(back, { text, index, at, moved: false })
      // A copy for the disk does not lose anything either.
      assert.equal(giveBack(without, JSON.parse(JSON.stringify(gone)), tool).text, text)

      // Another list was changed
      const elsewhere = giveBack(edit(without, 'SessionStart', null, { hooks: [] }, tool), gone, tool)
      const all = JSON.parse(elsewhere.text).hooks.Stop
      assert.ok(elsewhere.text.includes(gone.entry))
      assert.equal(all.flatMap(g => g.hooks).filter(h => eq(h, group.hooks[at])).length, 1)
      if (tool === 'codex' || group.hooks.length > 1) assert.deepEqual([all, elsewhere.moved], [data.hooks.Stop, false])
      assert.deepEqual(all[elsewhere.index].hooks[elsewhere.at], group.hooks[at])
      assert.throws(() => giveBack(elsewhere.text, gone, tool), /^Error: exists$/)

      // Its own group was changed
      if (group.hooks.length === 1) continue
      const apart = giveBack(edit(without, 'Stop', index, { ...left[index], matcher: 'other' }, tool), gone, tool)
      assert.deepEqual(JSON.parse(apart.text).hooks.Stop.at(-1), { ...group, hooks: [group.hooks[at]] })
      assert.ok(apart.moved && apart.text.includes(gone.entry))
    }
  })

test('Numbers, escapes and unknown fields keep their exact text, the neighbours are not kept', () => {
  const text = '{"hooks":{"Stop":[{"n":1.0,"hooks":[{"type":"command","command":"\\u0061","n":12345678901234567890,"timeout":1.0},{"type":"command","command":"bbb"}]}]}}'
  const { text: without, gone } = take(text, { event: 'Stop', index: 0, at: 0 }, 'claude')
  assert.ok(!JSON.stringify(gone).includes('bbb'))
  const back = giveBack(without.replace('bbb', 'ccc'), gone, 'claude').text
  assert.ok(back.endsWith(',{"n":1.0,"hooks":[{"type":"command","command":"\\u0061","n":12345678901234567890,"timeout":1.0}]}]}}'), back)
})

test('An entry that stands there again is not added a second time, wherever it is', () => {
  const text = pretty({ Stop: [{ hooks: [A, B] }] })
  const { text: without, gone } = take(text, { event: 'Stop', index: 0, at: 0 }, 'claude')
  // An editor saved its old copy
  assert.throws(() => giveBack(text + '\n', gone, 'claude'), /exists/)
  // It stands alone, beside others, and without the fields that Claude Code drops
  const now = JSON.parse(without)
  for (const Stop of [[...now.hooks.Stop, { hooks: [A] }], [{ matcher: '', hooks: [C, A] }], [{ hooks: [{ ...A, extra: 1 }] }]])
    assert.throws(() => giveBack(pretty({ Stop }), gone, 'claude'), /exists/)
  // Another filter makes it another one. Codex reads every field.
  assert.equal(JSON.parse(giveBack(pretty({ Stop: [{ matcher: 'x', hooks: [A] }] }), gone, 'claude').text).hooks.Stop.length, 2)
  assert.equal(JSON.parse(giveBack(pretty({ Stop: [{ hooks: [{ ...A, extra: 1 }] }] }), take(text, { event: 'Stop', index: 0, at: 1 }, 'codex').gone, 'codex').text).hooks.Stop.length, 2)
})

test('The way back also works where the list, the moment or all hooks are gone', () => {
  for (const tool of ['claude', 'codex']) {
    const { gone } = take(pretty({ Stop: [{ matcher: 'x', hooks: [A] }] }), { event: 'Stop', index: 0, at: 0 }, tool)
    for (const text of ['{}', '{\r\n}\r\n', '{"hooks":{}}', '{"hooks":{"Stop":[]}}', '{"hooks":{"SessionEnd":[{"hooks":[]}]}}', ...(tool === 'claude' ? ['{"env":{}}'] : [])]) {
      const back = giveBack(text, gone, tool)
      assert.deepEqual(JSON.parse(back.text).hooks.Stop, [{ matcher: 'x', hooks: [A] }])
      assert.deepEqual([back.index, back.at, back.moved], [0, 0, false])
    }
    for (const text of ['', '[]', '{"hooks":[]}', '{"hooks":{"Stop":{}}}', '{"hooks":{"Stop":[1]}}']) assert.throws(() => giveBack(text, gone, tool), /damaged/)
  }
})

test('Codex keeps the place of an entry, and says when it gets another one', () => {
  const text = pretty({ Stop: [{ hooks: [A] }, { hooks: [B] }, { hooks: [C, D] }] })
  const { text: without, gone } = take(text, { event: 'Stop', index: 1, at: 0 }, 'codex')
  assert.deepEqual(JSON.parse(without).hooks.Stop, [{ hooks: [A] }, { hooks: [] }, { hooks: [C, D] }])
  assert.deepEqual(giveBack(without + '\n', gone, 'codex').moved, false)
  const used = edit(without, 'Stop', 1, { hooks: [{ type: 'command', command: 'new' }] }, 'codex')
  const back = giveBack(used, gone, 'codex')
  assert.deepEqual([back.index, back.at, back.moved], [3, 0, true])
  // The entries behind it would lose their permission.
  assert.throws(() => take(text, { event: 'Stop', index: 2, at: 0 }, 'codex'), /shared/)
  assert.deepEqual(fixed(text, 'codex'), [null, null, 'shared', null])
  assert.deepEqual(fixed(pretty({ Stop: [{ hooks: [A, B, C] }] }), 'claude'), [null, null, null])
})

test('An entry and our note beside it are one: listed, taken out and put back together', () => {
  for (const tool of ['claude', 'codex']) {
    const text = pretty({ Stop: [{ hooks: [A] }, { matcher: 'x', hooks: [B, note] }] })
    assert.deepEqual(entries(text, tool).map(e => [e.note, e.fixed]), [[false, null], [false, null], [true, null]])
    const { text: without, gone } = take(text, { event: 'Stop', index: 1, at: 0 }, tool)
    assert.deepEqual(JSON.parse(without).hooks.Stop, [{ hooks: [A] }, ...(tool === 'codex' ? [{ hooks: [] }] : [])])
    assert.equal(giveBack(without, gone, tool).text, text)
    assert.deepEqual(JSON.parse(giveBack(without + ' ', gone, tool).text).hooks.Stop, JSON.parse(text).hooks.Stop)
    // With a third one it is an entry like any other.
    assert.deepEqual(entries(pretty({ Stop: [{ hooks: [A, B, note] }] }), tool).map(e => e.note), [false, false, false])
    // Left alone as well: somebody removed its command.
    assert.deepEqual(entries(pretty({ Stop: [{ hooks: [note] }] }), tool).map(e => e.note), [false])
  }
})

test('Every reason not to touch an entry', () => {
  const guard = { type: 'command', command: 'node', args: ['-e', guardCode({ tool: 'claude', hook, recipe: 'block', rules: ['git push'], lang: 'en', also: [] })] }
  assert.deepEqual(fixed(pretty({ PreToolUse: [{ hooks: [guard] }, { hooks: [A] }] }), 'claude'), ['own', null])
  // The same entry, also with another form, another moment or another filter
  assert.deepEqual(fixed(pretty({ Stop: [{ hooks: [A] }, { matcher: '', hooks: [{ command: 'a', type: 'command' }, B] }, { matcher: 'x', hooks: [A] }], SessionEnd: [{ hooks: [A] }] }), 'claude'),
    ['twice', 'twice', null, null, null])
  assert.deepEqual(fixed(pretty({ Stop: [{ hooks: [A, B] }, { hooks: [A] }] }), 'codex'), ['twice', null, 'twice'])
  // A key twice: in the entry, in its group, in the list of moments, and in the whole file
  const twice = '"command":"a","command":"b"'
  assert.deepEqual(fixed(`{"hooks":{"Stop":[{"hooks":[{"type":"command",${twice}},{"type":"command","command":"c"}]},{"hooks":[{"type":"command","command":"d"}]}]}}`, 'claude'), ['damaged', 'damaged', null])
  assert.deepEqual(fixed('{"hooks":{"Stop":[{"matcher":"a","matcher":"b","hooks":[{"type":"command","command":"d"}]}]}}', 'claude'), ['damaged'])
  assert.deepEqual(fixed('{"hooks":{"Stop":[],"Stop":[{"hooks":[{"type":"command","command":"d"}]}]}}', 'claude'), ['damaged'])
  assert.deepEqual(fixed('{"hooks":{},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"d"}]}]}}', 'claude'), ['damaged'])
  assert.throws(() => take(`{"hooks":{"Stop":[{"hooks":[{"type":"command",${twice}}]}]}}`, { event: 'Stop', index: 0, at: 0 }, 'claude'), /damaged/)
  // Too large
  assert.deepEqual(fixed(pretty({ Stop: [{ hooks: [{ ...A, command: 'x'.repeat(40000) }] }, { hooks: [B] }] }), 'claude'), ['damaged', null])
  // A list of another shape has no entries here.
  assert.deepEqual(fixed(pretty({ Stop: { hooks: [A] }, SessionEnd: [{ hooks: [A] }] }), 'claude'), [null])
})

test('A proof fits its content only, whatever Claude Code does to the form of the file', () => {
  const [entry] = entries('{"hooks":{"Stop":[{"matcher":"","hooks":[{"timeout":1.50,"command":"\\u0061","type":"command","mine":1}]}]}}', 'claude')
  const proof = proofOf(entry.content)
  assert.notEqual(proof, proofOf(entry.content))
  assert.match(proof, /^[a-f0-9]{32}:[a-f0-9]{64}$/)
  const same = entries(pretty({ Stop: [{ hooks: [{ type: 'command', command: 'a', timeout: 1.5 }] }] }), 'claude')[0]
  assert.ok(fits(proof, entry.content) && fits(proof, same.content))
  for (const [hooks, tool] of [[{ Stop: [{ hooks: [{ ...A, timeout: 2 }] }] }, 'claude'], [{ SessionEnd: [{ hooks: [{ ...A, timeout: 1.5 }] }] }, 'claude'],
    [{ Stop: [{ matcher: 'x', hooks: [{ ...A, timeout: 1.5 }] }] }, 'claude']])
    assert.ok(!fits(proof, entries(pretty(hooks), tool)[0].content))
  for (const nothing of [undefined, null, '', 'x', ':']) assert.ok(!fits(nothing, entry.content))
})

test('What stands around an entry stays the same while only that entry is edited', () => {
  const around = (Stop, index, at, tool = 'claude') => aroundOf({ Stop }, tool, { event: 'Stop', index, at })
  const alone = around([{ hooks: [A] }, { matcher: 'x', hooks: [B] }], 1, 0)
  assert.equal(around([{ hooks: [A] }, { matcher: 'y', hooks: [{ ...C, timeout: 3 }] }], 1, 0), alone)
  for (const Stop of [[{ hooks: [C] }, { matcher: 'x', hooks: [B] }], [{ hooks: [A] }, { hooks: [B] }, { hooks: [C] }], [{ hooks: [A] }, { hooks: [B, C] }], [{ matcher: 'z', hooks: [A] }, { hooks: [B] }]])
    assert.notEqual(around(Stop, 1, 0), alone)
  const shared = around([{ matcher: 'x', hooks: [A, B] }], 0, 1)
  assert.equal(around([{ matcher: 'x', hooks: [A, C] }], 0, 1), shared)
  // The filter belongs to both of them.
  assert.notEqual(around([{ matcher: 'y', hooks: [A, B] }], 0, 1), shared)
})

test('Codex runs its own line on Windows', () => {
  assert.equal(commandOf({ command: 'a', commandWindows: 'b' }), 'b')
  assert.equal(commandOf({ command: 'a', command_windows: 'b' }), 'b')
  assert.equal(commandOf({ command: 'a' }), 'a')
  assert.equal(commandOf({ type: 'http' }), undefined)
})
