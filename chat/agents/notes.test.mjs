import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentNotes } from './notes.mjs'

test('an agent that may change something also learns where drawings belong', () => {
  const [read, ask] = [true, false].map(read => agentNotes({ read }).split('\n'))
  assert.deepEqual([read.length, ask.length], [2, 3])
  assert.deepEqual(ask.slice(0, 2), read)
  assert.match(read[0], /AGENTS\.md or CLAUDE\.md/)
  assert.match(ask[2], /design\/<topic>\/current\/.*source.*variants\/YYYY-MM-DD-name/)
  assert.match(agentNotes({ read: false, drawings: 'D:\\Entwürfe' }), /"D:\\Entwürfe" .*D:\\Entwürfe\/<topic>\/current\//)
})
