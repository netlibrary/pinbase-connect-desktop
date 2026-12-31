import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callReader, readsHere, toolText } from './calls.mjs'
import { tools } from './tools.mjs'

const wrap = text => `<tool_call>\n${text}\n</tool_call>`
/** Liest einen Text Zeichen für Zeichen, wie er schlimmstenfalls ankommt */
function read(text) {
  const reader = callReader()
  let shown = ''
  for (const c of text) shown += reader.add(c)
  shown += reader.end()
  return { shown, calls: reader.calls.map(c => c.function), broken: reader.broken }
}

test('Text und Aufrufe werden getrennt, auch Zeichen für Zeichen', () => {
  const call = { name: 'read_file', arguments: { path: 'a.mjs' } }
  assert.deepEqual(read('Ich lese. ' + wrap(JSON.stringify(call)) + ' Gut.'), { shown: 'Ich lese.  Gut.', calls: [call], broken: [] })
  assert.deepEqual(read('a < b, <tool, <tool_cal und <b>fett</b> <'), { shown: 'a < b, <tool, <tool_cal und <b>fett</b> <', calls: [], broken: [] })
  assert.deepEqual(read(wrap(JSON.stringify(call) + '\n' + JSON.stringify(call))).calls, [call, call])
  assert.deepEqual(read('<tool_call>' + JSON.stringify(call)).calls, [call])
})

test('Klammern im Text eines Aufrufs stören nicht', () => {
  for (const old_text of ['export function within(promise, ms = 10_000) {', '})', 'if (a) { "x{" }}', "'\\\\{'", 'sagt "}"']) {
    const call = { name: 'edit_file', arguments: { path: 'a.mjs', old_text, new_text: '}' + old_text } }
    assert.deepEqual(read(wrap(JSON.stringify(call))), { shown: '', calls: [call], broken: [] }, old_text)
  }
})

test('kleine Fehler im JSON werden verziehen, große gemeldet', () => {
  assert.deepEqual(read(wrap('{"name": "edit_file", "arguments": {"new_text": "a\n\tb \\d \\"c\\""}}')).calls[0].arguments, { new_text: 'a\n\tb \\d "c"' })
  assert.deepEqual(read(wrap('{"name": "read_file", "arguments": {"path": "a"}')).calls, [{ name: 'read_file', arguments: { path: 'a' } }])
  assert.deepEqual(read(wrap('{"name": "find_files", "parameters": {}}')).calls, [{ name: 'find_files', arguments: {} }])
  for (const bad of ['{"name": read_file}', 'read_file(a)', '{"path": "a"}', '{"name": "x", "arguments": {"a": "offen}}']) {
    const { calls, broken } = read(wrap(bad))
    assert.deepEqual([calls.length, broken.length], [0, 1], bad)
  }
})

test('steht bei einer Änderung etwas daneben, wird nichts geändert', () => {
  const edit = '{"name": "edit_file", "arguments": {"path": "a", "old_text": "", "new_text": "f() {\\n"}}'
  assert.equal(read(wrap(edit)).calls.length, 1)
  assert.deepEqual([read(wrap(edit + '}')).calls.length, read(wrap(edit + '}')).broken.length], [0, 1])
  assert.equal(read(wrap('{"name": "find_files", "arguments": {}}}')).calls.length, 1)
})

test('nur Vorlagen mit diesen Marken werden hier gelesen', () => {
  assert.equal(readsHere('<tools> {{ .Tools }} </tools> <tool_call>'), true)
  assert.equal(readsHere('[AVAILABLE_TOOLS] [TOOL_CALLS]'), false)
  assert.equal(readsHere(undefined), false)
  assert.match(toolText(tools), /<tools>\n\{"type":"function","function":\{"name":"find_files"/)
})
