import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, closeSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commit, edit, locate, readTarget, reasonOf } from './hook-file.mjs'
import { atomic } from './mcp-bridge.mjs'

const group = (command, matcher) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: 60 }] })
const mine = group('node "C:\\a b\\ü.mjs"', 'Bash')

function profile(t) {
  const home = mkdtempSync(join(tmpdir(), 'pinbase-hook-file-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'c'))
  mkdirSync(join(home, 'x'))
  const env = { CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x') }
  const files = { claude: join(home, 'c', 'settings.json'), codex: join(home, 'x', 'hooks.json') }
  return { home, env, files, read: tool => readTarget(tool, env, home), list: () => readdirSync(home, { recursive: true }).sort() }
}

/** Small reproducible random numbers */
const random = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647

test('Random documents: every other byte stays, adding and removing restores the file', () => {
  const next = random(4711)
  const pick = list => list[Math.floor(next() * list.length)]
  const word = () => pick(['a', 'ü "x"', '\\', '{[', '],}', 'node x.mjs', '\u2028', '😀', ''])
  const value = depth => pick([() => word(), () => 1.5e3, () => null, () => true,
    () => depth ? Array.from({ length: Math.floor(next() * 3) }, () => value(depth - 1)) : [],
    () => depth ? Object.fromEntries([0, 1].map(i => [word() + i, value(depth - 1)])) : {}])()
  for (let i = 0; i < 1500; i++) {
    const tool = pick(['claude', 'codex'])
    const events = pick([[], ['Stop'], ['PreToolUse', 'Stop'], ['Stop', 'SessionStart']])
    const hooks = Object.fromEntries(events.map(e => [e, Array.from({ length: 1 + Math.floor(next() * 3) }, () => group(word() + i))]))
    const data = tool === 'claude' ? { [word() + 'k']: value(3), hooks, z: value(3) } : { description: word(), hooks }
    if (next() < 0.1) delete data.hooks
    let text = JSON.stringify(data, null, pick([0, 2, 4, '\t']))
    if (next() < 0.3) text = text.replaceAll('\n', '\r\n')
    if (next() < 0.5) text += '\n'
    const old = data.hooks?.Stop ?? []
    const added = edit(text, 'Stop', null, mine, tool)
    let from = 0
    while (text[from] === added[from]) from++
    const rest = added.length - text.length
    assert.ok(added.endsWith(text.slice(from)) && rest > 0, 'one insertion')
    assert.deepEqual(JSON.parse(added).hooks.Stop, [...old, mine])
    const back = edit(added, 'Stop', old.length, null, tool, true)
    if (old.length) assert.equal(back, text)
    else assert.deepEqual(JSON.parse(back).hooks.Stop, [])
    if (!old.length) continue
    const at = Math.floor(next() * old.length)
    const changed = edit(text, 'Stop', at, mine, tool)
    assert.deepEqual(JSON.parse(changed), { ...data, hooks: { ...hooks, Stop: old.with(at, mine) } })
    const off = edit(changed, 'Stop', at, null, tool)
    assert.deepEqual(JSON.parse(off).hooks.Stop, tool === 'codex' ? old.with(at, { hooks: [] }) : old.toSpliced(at, 1))
    // Without its layout the text is the one of the parsed result, so numbers and escapes elsewhere did not move.
    if (!text.includes('\n')) assert.equal(changed, JSON.stringify(JSON.parse(changed)))
  }
})

test('New entries follow the layout of the file', () => {
  assert.equal(edit('{}\n', 'Stop', null, { hooks: [] }, 'codex'), '{\n  "hooks": {\n    "Stop": [\n      {\n        "hooks": []\n      }\n    ]\n  }\n}\n')
  assert.equal(edit('{"hooks":{"Stop":[]}}', 'Stop', null, { hooks: [] }, 'codex'), '{"hooks":{"Stop":[{"hooks":[]}]}}')
  assert.equal(edit('{\r\n\t"hooks": {\r\n\t\t"Stop": []\r\n\t}\r\n}', 'Stop', null, { hooks: [] }, 'claude'),
    '{\r\n\t"hooks": {\r\n\t\t"Stop": [\r\n\t\t\t{\r\n\t\t\t\t"hooks": []\r\n\t\t\t}\r\n\t\t]\r\n\t}\r\n}')
  assert.equal(edit('{\n  "n": 1.0,\n  "u": "\\u00fc",\n  "hooks": { "Stop": [ {"hooks": []} ] }\n}', 'Stop', null, { hooks: [] }, 'claude'),
    '{\n  "n": 1.0,\n  "u": "\\u00fc",\n  "hooks": { "Stop": [ {"hooks": []}, {"hooks":[]} ] }\n}')
})

test('Codex keeps the place of a removed hook, only a delete shortens the end', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(x => group(x))
  const text = JSON.stringify({ hooks: { Stop: [a, b, c] } })
  const stop = (...args) => JSON.parse(edit(text, 'Stop', ...args)).hooks.Stop
  assert.deepEqual(stop(1, null, 'codex'), [a, { hooks: [] }, c])
  assert.deepEqual(stop(1, null, 'codex', true), [a, { hooks: [] }, c])
  assert.deepEqual(stop(2, null, 'codex'), [a, b, { hooks: [] }])
  assert.deepEqual(stop(2, null, 'codex', true), [a, b])
  assert.deepEqual(stop(1, null, 'claude'), [a, c])
})

test('Files that are not clearly understood are damaged and stay untouched', async t => {
  const p = profile(t)
  const bad = async (tool, body, event = 'Stop') => {
    writeFileSync(p.files[tool], body)
    const failed = await p.read(tool).then(({ text }) => { edit(text, event, null, mine, tool) }).catch(e => e)
    assert.equal(reasonOf(failed), 'damaged', tool + String(body))
    assert.deepEqual(readFileSync(p.files[tool]), Buffer.from(body))
  }
  for (const tool of ['claude', 'codex']) {
    for (const body of ['', '{', '[]', '1', '{"hooks":[]}', '{"hooks":{"Stop":{}}}', '{"hooks":{"Stop":[1]}}', '{"hooks":{"Stop":[{}]}}',
      '{"hooks":{},"hooks":{}}', '{"hooks":{"Stop":[],"Stop":[]}}', '{"hooks":{"Stop":[],"St\\u006fp":[]}}', '{"hooks":{} // x\n}', Buffer.from([0x7b, 0xff, 0x7d]),
      '{"x":"' + 'a'.repeat(2 ** 20) + '"}']) await bad(tool, body)
  }
  await bad('codex', '\uFEFF{}')
  await bad('codex', '{"hooks":{},"model":"x"}')
  // Claude Code keeps other settings and a byte order mark in this file.
  writeFileSync(p.files.claude, '\uFEFF{"model":"x"}')
  const target = await p.read('claude')
  await commit(target, edit(target.text, 'Stop', null, mine, 'claude'))
  assert.equal(readFileSync(p.files.claude, 'utf8'), '\uFEFF' + JSON.stringify({ model: 'x', hooks: { Stop: [mine] } }))
  // One wrong entry before a tool runs, and Claude Code leaves out the whole file.
  const c = { type: 'command', command: 'x' }
  for (const event of ['PreToolUse', 'PermissionRequest'])
    for (const wrong of ['x', { hooks: 'x' }, { matcher: 'x' }, { matcher: 5, hooks: [c] }, { hooks: [null] }, { hooks: [{ command: 'x' }] }, { hooks: [{ type: 'command' }] },
      { hooks: [{ ...c, timeout: 0 }] }, { hooks: [{ ...c, timeout: '5' }] }, { hooks: [{ ...c, onFailure: 'x' }] }]) await bad('claude', JSON.stringify({ hooks: { [event]: [wrong] } }))
  for (const fine of [{ hooks: [] }, { matcher: '', hooks: [{ ...c, timeout: 0.5, onFailure: 'block', other: 1 }] }, { hooks: [{ type: 'http', url: 'x' }] }]) {
    writeFileSync(p.files.claude, JSON.stringify({ hooks: { PreToolUse: [fine], Stop: [] } }))
    edit((await p.read('claude')).text, 'Stop', null, mine, 'claude')
  }
  // A broken part this change does not touch is not our business.
  writeFileSync(p.files.claude, '{"hooks":{"Other":5}}')
  edit((await p.read('claude')).text, 'Stop', null, mine, 'claude')
})

test('A missing file is created, a missing app folder is not', async t => {
  const p = profile(t)
  const target = await p.read('codex')
  assert.equal(target.bytes, null)
  await commit(target, edit(target.text, 'Stop', null, mine, 'codex'))
  assert.deepEqual(JSON.parse(readFileSync(p.files.codex, 'utf8')), { hooks: { Stop: [mine] } })
  await assert.rejects(commit(target, '{}'), /changed/)
  const failed = await readTarget('codex', {}, p.home).catch(e => e)
  assert.equal(reasonOf(failed), 'missing')
  assert.equal(failed.file, join(p.home, '.codex', 'hooks.json'))
  assert.deepEqual(p.list(), ['c', 'x', join('x', 'hooks.json')])
})

test('A change between preview and yes, a link and a protected file write nothing', async t => {
  const p = profile(t)
  writeFileSync(p.files.claude, '{}')
  const target = await p.read('claude')
  writeFileSync(p.files.claude, '{ }')
  await assert.rejects(commit(target, '{"a":1}'), /changed/)
  rmSync(p.files.claude)
  await assert.rejects(commit(target, '{"a":1}'), /changed/)
  assert.deepEqual(p.list(), ['c', 'x'])
  const other = join(p.home, 'other.json')
  writeFileSync(other, '{}')
  linkSync(other, p.files.claude)
  assert.equal(reasonOf(await p.read('claude').catch(e => e)), 'damaged')
  rmSync(p.files.claude)
  // Links to files need a right that not every Windows account has.
  let linked = true
  try { symlinkSync(other, p.files.claude, 'file') } catch { linked = false }
  if (linked) assert.equal(reasonOf(await p.read('claude').catch(e => e)), 'damaged')
  else t.diagnostic('no right to create a symbolic link here')
  if (process.platform !== 'win32') return
  rmSync(p.files.claude, { force: true })
  writeFileSync(p.files.claude, '{}')
  chmodSync(p.files.claude, 0o444)
  const failed = await commit(await p.read('claude'), '{"a":1}').catch(e => e)
  chmodSync(p.files.claude, 0o666)
  // Newer Node versions replace a read-only file, older ones refuse.
  if (failed) assert.equal(reasonOf(failed), 'locked')
  assert.deepEqual(p.list(), ['c', join('c', 'settings.json'), 'other.json', 'x'])
})

test('An own group is found where it moved to, but not when it is there twice or edited', () => {
  const entry = { event: 'Stop', index: 1, group: mine }
  const x = group('x')
  assert.equal(locate({ Stop: [x, mine] }, entry), 1)
  assert.equal(locate({ Stop: [mine, x] }, entry), 0)
  assert.equal(locate({ Stop: [mine, mine] }, entry), 1)
  assert.equal(locate({ Stop: [mine, x, mine] }, entry), -1)
  assert.equal(locate({ Stop: [{ ...mine, extra: 1 }] }, entry), -1)
  assert.equal(locate({}, entry), -1)
})

test('The new text is on the disk before the last look, and a change until then stops the writing', async t => {
  const p = profile(t)
  writeFileSync(p.files.claude, '{"old":1}')
  const seen = []
  await assert.rejects(atomic(p.files.claude, '{"new":1}', async () => {
    const [temp] = readdirSync(join(p.home, 'c')).filter(n => n.endsWith('.tmp'))
    seen.push(readFileSync(join(p.home, 'c', temp), 'utf8'), readFileSync(p.files.claude, 'utf8'))
    throw Error('changed')
  }), /changed/)
  assert.deepEqual(seen, ['{"new":1}', '{"old":1}'])
  const target = await p.read('claude')
  writeFileSync(p.files.claude, '{"other":1}')
  await assert.rejects(commit(target, '{"new":1}'), e => e.message === 'changed' && !e.written)
  assert.equal(readFileSync(p.files.claude, 'utf8'), '{"other":1}')
  assert.deepEqual(readdirSync(join(p.home, 'c')), ['settings.json'])
})

test('A file that somebody reads for a moment is replaced all the same, and the last look comes before every try', { skip: process.platform !== 'win32' }, async t => {
  const p = profile(t), file = p.files.claude
  writeFileSync(file, 'old')
  const read = openSync(file)
  let looks = 0
  await atomic(file, 'new', () => { if (++looks === 2) closeSync(read) })
  assert.deepEqual([readFileSync(file, 'utf8'), looks], ['new', 2])
  // What changed in the meantime stays.
  const again = openSync(file)
  let first = true
  await assert.rejects(atomic(file, 'newer', () => {
    if (!first) throw Error('changed')
    first = false
  }), /changed/)
  closeSync(again)
  assert.equal(readFileSync(file, 'utf8'), 'new')
  assert.deepEqual(readdirSync(join(p.home, 'c')), ['settings.json'])
})
