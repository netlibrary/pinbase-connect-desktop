import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { isChatOpen } from './chat-states.mjs'
import { claudeClient, receive } from './connect.mjs'
import { chatBook } from './task-channel.mjs'

// The hooks of whoever runs these tests are none of their business.
const home = mkdtempSync(join(tmpdir(), 'pinbase-home-'))
process.env.USERPROFILE = process.env.HOME = home
after(() => rmSync(home, { recursive: true, force: true }))

/** Both places hooks write to. note() is what a hook has noted of a chat, waiting() a hook that waits beside it. */
function places(t) {
  const setups = mkdtempSync(join(tmpdir(), 'pinbase-setups-'))
  const dirs = [join(home, '.pinbase', 'agents', 'sessions'), join(setups, randomUUID(), 'sessions')]
  for (const dir of dirs) mkdirSync(dir, { recursive: true })
  t.after(() => { for (const dir of [setups, dirs[0]]) rmSync(dir, { recursive: true, force: true }) })
  const write = (place, nr, end, data) => writeFileSync(join(dirs[place], String(nr).padStart(64, '0') + end), JSON.stringify(data))
  return { setups, dirs, note: (place, nr, state) => write(place, nr, '.json', state), waiting: (place, nr, program) => write(place, nr, '.wait', { pid: 1, token: 'x', program }) }
}

test('a chat is open as long as the program a hook has noted runs and has not gone on to another chat', async t => {
  const { setups, dirs, note, waiting } = places(t), chat = randomUUID()
  const open = (...running) => isChatOpen(chat, setups, async () => running.map(([pid, start = 1000]) => ({ pid, start })))
  assert.equal(await open([4711]), false)
  for (const place of [0, 1]) {
    note(place, 1, { chat, process: 4711 })
    writeFileSync(join(dirs[place], 'f'.repeat(64) + '.json'), '{')
    assert.equal(await open([4711]), true)
    assert.equal(await open([1]), false)
    // The number belongs to a later program by now.
    assert.equal(await open([4711, Date.now() + 60_000]), false)
    waiting(place, 2, 1)
    assert.equal(await open([4711]), true)
    waiting(place, 2, 4711)
    assert.equal(await open([4711]), false)
    waiting(place, 1, 4711)
    assert.equal(await open([4711]), true)
    // Opened in two programs: one of them is enough.
    note(1 - place, 3, { chat, process: 4712 })
    assert.equal(await open([4712]), true)
    for (const dir of dirs) { rmSync(dir, { recursive: true }); mkdirSync(dir) }
  }
  note(0, 1, { chat })
  assert.equal(await open([4711]), false)
})

test('a chat Pinbase leads is not continued while the user has it open, and can be delivered again afterwards', async t => {
  const starts = [], asked = []
  let open = false
  const client = claudeClient(tmpdir(), (_, args) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough() })
    starts.push({ args, child })
    return child
  }, { isOpen: async chat => { asked.push(chat); return open } })
  const place = { anchor: randomUUID(), tool: 'claude', projectId: randomUUID(), connectionId: randomUUID(), folder: tmpdir() }
  const routes = chatBook(undefined, place.anchor, 'token').forPlace(place)
  const first = { id: randomUUID(), projectId: place.projectId, roleId: null, free: true, binding: randomUUID(), title: 'Pinbase · demo · Abstimmung' }
  const deliver = reply => receive(client, place, 'token', async () => Response.json({ task: { ...first, reply, version: randomUUID() }, keep: [first.binding] }), () => true, routes)
  await deliver(false)
  const chat = starts[0].args.at(-1)
  starts[0].child.emit('exit', 0)
  assert.deepEqual(asked, [])
  open = true
  await deliver(true)
  assert.deepEqual([asked, starts.length, client.busy, place.failure], [[chat], 1, false, 'CHAT'])
  open = false
  await deliver(true)
  assert.deepEqual([starts.length, starts[1].args.slice(-2), place.failure], [2, ['--resume', chat], undefined])
  starts[1].child.emit('exit', 0)
})

test('a new chat of the Windows app gets its name, a continued one keeps the one it has', async () => {
  const starts = []
  const client = claudeClient(tmpdir(), (_, args) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough() })
    starts.push({ args, child })
    return child
  }, { app: { mode: () => 'read', access: 'access', grant: randomUUID() }, stop: async () => {} })
  const task = { id: randomUUID(), projectId: randomUUID(), version: randomUUID(), roleId: null, free: true, reply: false, delivery: true }
  const names = []
  for (const input of [{ ...task, title: 'Pinbase · demo · Abstimmung' }, { ...task, reply: true, title: 'Pinbase · demo · Abstimmung', version: randomUUID() }, { ...task, id: randomUUID() }]) {
    await client.dispatch(input)
    names.push(starts.at(-1).args.filter(arg => arg.startsWith('--name')))
    starts.at(-1).child.emit('exit', 0)
  }
  assert.deepEqual(names, [['--name=Pinbase · demo · Abstimmung'], [], []])
})
