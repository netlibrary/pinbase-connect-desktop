import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { codexAgent, codexArguments } from './codex.mjs'
import { agents } from './index.mjs'
import { limits } from '../limits.mjs'
import { client } from '../test/client.mjs'
import { temporary } from '../test/folders.mjs'

const fake = fileURLToPath(new URL('../test/fake-codex.mjs', import.meta.url))
const record = name => fileURLToPath(new URL(`../test/records/codex-${name}.jsonl`, import.meta.url))
const root = temporary('chat-codex-')
const chats = []
let home, folder, count = 0

beforeEach(() => {
  home = join(root, 'home-' + ++count)
  folder = join(root, 'ordner-' + count, 'Projekt')
  mkdirSync(folder, { recursive: true })
  mkdirSync(join(home, 'fake-codex'), { recursive: true })
  writeFileSync(join(folder, 'notiz.txt'), 'alt\nzweite Zeile\n')
  // The imitation keeps everything in here, like the real one.
  process.env.CODEX_HOME = home
})
after(() => Promise.all(chats.map(chat => chat.close())))

const mark = name => writeFileSync(join(home, 'fake-codex', name), '')
const kept = name => readFileSync(join(home, 'fake-codex', name), 'utf8')
const rows = name => kept(name).trim().split('\n').map(line => JSON.parse(line))
const heard = method => rows('heard.jsonl').filter(m => m.method === method)
const answers = () => rows('heard.jsonl').filter(m => !m.method).map(m => m.result ?? m.error.code)
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(test, ms = 15_000) {
  for (const end = Date.now() + ms; ;) {
    const found = test()
    if (found) return found
    if (Date.now() > end) throw Error('nothing came')
    await delay(5)
  }
}
const childPid = async () => Number(await until(() => existsSync(join(home, 'fake-codex', 'child.pid')) && kept('child.pid')))

/** A chat with the imitation, or with a recording it plays back. on(event) answers questions. */
function chat({ replay, session = null, on = () => {}, state } = {}) {
  const events = []
  let run = 0
  const agent = codexAgent({ program: [process.execPath, fake, ...(replay ? ['--replay', replay] : [])], state })
  const open = agent.open({ folder, session, lang: 'de', dir: home, emit: event => { events.push(event); on(event, own) } })
  const own = {
    ...open, agent, events,
    say(text, { rights = 'ask', files = [], drawings } = {}) { open.send({ run: ++run, text, rights, files, drawings }) },
    find: (type, more = {}, n = run) => events.find(e => e.type === type && e.run === n && Object.entries(more).every(([key, value]) => e[key] === value)),
    all: (type, n = run) => events.filter(e => e.type === type && e.run === n),
    /** The end of the current run */
    async end() {
      const n = run, end = await until(() => own.find('end', {}, n))
      await delay(20)
      assert.equal(own.all('end', n).length, 1)
      assert.equal(events.filter(e => e.run === n).at(-1), end)
      return end
    },
    async ask(text, options) {
      own.say(text, options)
      return own.end()
    }
  }
  chats.push(own)
  return own
}
const yes = (event, chat) => { if (event.type === 'ask') chat.answer(event.id, { yes: true }) }
const no = (event, chat) => { if (event.type === 'ask') chat.answer(event.id, { yes: false }) }
const plain = ({ run, ms, ...event }) => event
const shell = command => `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command '${command}'`

// ---- Start

test('nothing in the project folder and in those above it is trusted, however their names are written', () => {
  const folder = join(parse(root).root, 'Repo', 'Ä b'), args = codexArguments(folder)
  assert.deepEqual(args.slice(0, -1), ['app-server', '--listen', 'stdio://', '-c'])
  const names = [folder, dirname(folder), parse(root).root].flatMap(path => [path, path.toLowerCase(), path.replace(/[A-Z]/g, letter => letter.toLowerCase())])
  assert.equal(args.at(-1), 'projects={' + [...new Set(names)].map(name => JSON.stringify(name) + '={trust_level="untrusted"}').join(',') + '}')
})
test('says whether Codex is ready and who pays, but never who it is', async () => {
  const program = [process.execPath, fake], guide = 'https://learn.chatgpt.com/docs/codex/cli', check = () => agents({ lang: 'de', programs: { codex: program } }).codex.check(0)
  assert.deepEqual(await check(), { state: 'ready', account: 'plan', guide })
  mark('signed-out')
  assert.deepEqual(await check(), { state: 'login', account: null, guide, login: { exe: process.execPath, args: [fake, 'login'] } })
  assert.equal((await codexAgent({ program: [process.execPath, '-e', 'process.exit(1)'] }).check(0)).state, 'old')
  assert.equal((await codexAgent({ program: fake }).check(0)).state, 'failed')
})
test('one that is slow to answer is not called too old', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now
  codexAgent({ program: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] }).check(0).then(found => { now = found })
  while (!now) {
    t.mock.timers.tick(20_000)
    await new Promise(setImmediate)
  }
  assert.equal(now.state, 'failed')
})
test('both levels have the same exact settings, and other drawings go on with the same conversation', async () => {
  const own = chat({ on: yes })
  await own.ask('#text')
  await own.ask('#text', { rights: 'write' })
  assert.equal(heard('thread/resume').length, 0)
  await own.ask('#erinnern', { rights: 'write', drawings: 'D:\\Bilder' })
  assert.equal(own.all('text').at(-1).text, 'Bisher: #text #text #erinnern')
  const [{ params: { developerInstructions, ...start } }] = heard('thread/start'), [{ params: { developerInstructions: next, ...resumed } }] = heard('thread/resume'), { id } = own.find('session', {}, 1)
  // Codex cannot switch off a protection the user has set up there, and that one lets programs delete without a question.
  const exact = { cwd: folder, sandbox: 'danger-full-access', approvalPolicy: 'untrusted', approvalsReviewer: 'user', config: {
    // All of them in here: As arguments of the program they would get lost.
    features: { unified_exec_tty: false, multi_agent: false, multi_agent_v2: false, goals: false, view_image: false },
    mcp_servers: { kalender: { default_tools_approval_mode: 'writes' } } } }
  assert.deepEqual([start, resumed], [exact, { threadId: id, excludeTurns: true, ...exact }])
  assert.match(developerInstructions, /AGENTS\.md or CLAUDE\.md[^]*chat window[^]*design\/<topic>\/current/)
  assert.match(next, /D:\\Bilder/)
  assert.deepEqual(own.events.filter(e => e.type === 'session'), [{ type: 'session', id, started: true, run: 1 }])
})
test('whatever Codex wants to do, it asks first, also before it reads', async () => {
  const own = chat({ on: no }), before = readFileSync(join(folder, 'notiz.txt'), 'utf8')
  for (const rights of ['ask', 'write']) {
    await own.ask('#lesen #aendern #programm #aussen #werkzeug', { rights })
    assert.deepEqual(own.all('ask').map(e => [e.kind, e.simple, e.command]), [['program', false, shell('Get-Content notiz.txt')], ['file', true, undefined],
      ['program', false, shell('npm test')], ['file', true, undefined], ['other', false, undefined]])
  }
  assert.deepEqual([readFileSync(join(folder, 'notiz.txt'), 'utf8'), existsSync(join(folder, '..', 'aussen.txt'))], [before, false])
})
test('reading only does not begin', async () => {
  assert.equal(codexAgent().reads, false)
  assert.equal((await chat().ask('#text', { rights: 'read' })).code, 'failed')
  assert.ok(!existsSync(join(home, 'fake-codex', 'starts.jsonl')))
})
test('it says why it asks before reading, and that the rules of the user count', async () => {
  const notes = async () => { const own = chat({ on: no }); await own.ask('#programm'); return [own.all('note').map(plain), own.all('ask').length] }
  const why = { type: 'note', code: 'askRead', once: true }
  assert.deepEqual(await notes(), [[why], 1])
  mkdirSync(join(home, 'rules'))
  for (const [text, rules] of [['# prefix_rule(pattern=["npm"])\n\n  # more', false], ['', false], ['# mine\n\n  prefix_rule(pattern=["npm"], decision="allow")\n', true]]) {
    writeFileSync(join(home, 'rules', 'default.rules'), text)
    assert.deepEqual(await notes(), rules ? [[why, { type: 'note', code: 'ownRules', once: true }], 0] : [[why], 1], text)
  }
})

test('tools ask before they write, unless the user has allowed them for good, and the chat says that', async () => {
  const first = async servers => {
    writeFileSync(join(home, 'fake-codex', 'servers.json'), JSON.stringify(servers))
    const own = chat()
    assert.equal((await own.ask('#text')).code, 'done')
    return [heard('thread/start').at(-1).params.config.mcp_servers, own.all('note').some(({ code }) => code === 'ownRules')]
  }
  const writes = { default_tools_approval_mode: 'writes' }, mode = value => ({ default_tools_approval_mode: value })
  assert.deepEqual(await first({ a: {}, b: mode(null), c: mode('auto'), d: mode('prompt'), e: { tools: { x: { approval_mode: 'prompt' } } } }), [{ a: writes, b: writes, c: writes, e: writes }, false])
  assert.deepEqual(await first({ a: {}, b: mode('approve') }), [{ a: writes }, true])
  assert.deepEqual(await first({ a: { tools: { x: { approval_mode: 'approve' } } } }), [{ a: writes }, true])
  mark('no-writes')
  assert.deepEqual(await first({ a: {} }), [{ a: mode('prompt') }, false])
})
test('whatever runs without a question is explained once, also a program that does not end', async () => {
  const done = (item, more) => ({ out: { method: 'item/completed', params: { item: { type: 'commandExecution', command: 'x', cwd: '{folder}', commandActions: [], ...item, ...more } } } })
  const notes = async (name, rows) => {
    const own = chat({ on: yes, replay: scripted(name, { turns: [rows] }) })
    await own.ask('#x')
    return own.all('note').filter(({ code }) => code === 'ownRules').map(plain)
  }
  const note = [{ type: 'note', code: 'ownRules', once: true }], ask = asks(0, forCommand, { itemId: 'a', kind: 'command', command: 'x' })
  assert.deepEqual(await notes('free', [command('a'), done({ id: 'a' }, { status: 'completed', exitCode: 0 })]), note)
  assert.deepEqual(await notes('free-failed', [command('a'), done({ id: 'a' }, { status: 'failed', exitCode: 1 })]), note)
  assert.deepEqual(await notes('free-running', [command('a'), { out: { method: 'item/commandExecution/outputDelta', params: { itemId: 'a', delta: 'x' } } }]), note)
  assert.deepEqual(await notes('free-file', [files('a', add('{folder}\\neu.txt')), { out: { method: 'item/completed', params: { item: { type: 'fileChange', id: 'a', status: 'completed', changes: [] } } } }]), note)
  assert.deepEqual(await notes('asked', [command('a'), ...ask, done({ id: 'a' }, { status: 'completed', exitCode: 0 })]), [])
  assert.deepEqual(await notes('not-run', [command('a'), done({ id: 'a' }, { status: 'declined', exitCode: -1 })]), [])
})

// ---- Recordings of the real program

test('recording: text, reading, changes and programs', async () => {
  let answer = no
  const own = chat({ replay: record('dialog'), on: (...all) => answer(...all) }), file = join(folder, 'notiz.txt')
  await own.ask('#x')
  assert.deepEqual(own.all('text').map(e => e.add ?? e.text), ['Fertig.', 'Fertig.'])
  assert.match(heard('thread/start')[0].params.developerInstructions, /^EIGENES\n\nBefore you work/)
  await own.ask('#x')
  const [begin, end] = own.all('step')
  assert.deepEqual(plain(begin), { type: 'step', id: begin.id, kind: 'read', path: file, state: 'running' })
  assert.deepEqual(plain(end), { ...plain(begin), state: 'done', detail: { text: 'alt\nzweite Zeile\n' } })
  await own.ask('#x')
  const change = { path: file, kind: 'edit', added: 1, removed: 1, lines: [['-', 1, 'alt'], ['+', 1, 'neu'], [' ', 2, 'zweite Zeile']], cut: 0 }
  const ask = own.find('ask')
  assert.deepEqual(plain(ask), { type: 'ask', id: ask.id, step: own.find('step').id, simple: true, kind: 'file', changes: [change] })
  assert.deepEqual(plain(own.all('step').at(-1)), { type: 'step', id: ask.step, kind: 'change', path: file, change: 'edit', state: 'declined', detail: { changes: [change] } })
  answer = yes
  await own.ask('#x')
  assert.deepEqual(own.find('ask').changes.map(c => [c.path, c.kind]), [[join(folder, 'b.md'), 'add'], [file, 'edit']])
  assert.deepEqual(own.all('step').slice(2).map(e => [e.path, e.state, e.added, e.removed]), [[join(folder, 'b.md'), 'done', 1, 0], [file, 'done', 1, 1]])
  await own.ask('#x')
  const [removed, moved] = own.find('ask').changes
  assert.deepEqual([removed.kind, removed.removed, moved.kind, moved.path, moved.to, own.find('ask').simple], ['remove', 1, 'move', file, join(folder, 'um.txt'), false])
  await own.ask('#x')
  assert.deepEqual(plain(own.find('ask')), { type: 'ask', id: own.find('ask').id, step: own.find('step').id, simple: false, kind: 'program', command: shell('node -p 6*7'), label: 'Darf ich rechnen?' })
  assert.deepEqual([own.all('step').at(-1).target, own.all('step').at(-1).detail], ['node -p 6*7', { command: shell('node -p 6*7'), output: '42\n' }])
  await own.ask('#x')
  assert.equal(own.all('step').at(-1).state, 'failed')
})
test('recording: a command that only reads asks as well', async () => {
  const own = chat({ replay: record('reading'), on: no })
  await own.ask('#x')
  await own.ask('#x')
  assert.deepEqual([own.find('ask').kind, own.all('step').at(-1).kind, own.all('step').at(-1).target, own.all('step').at(-1).state], ['program', 'program', 'Get-Content notiz.txt', 'declined'])
})
test('recording: other tools ask with their input', async () => {
  let answer = no
  const own = chat({ replay: record('tools'), on: (...all) => answer(...all) }), input = '{\n  "tag": "Montag"\n}'
  await own.ask('#x')
  const ask = own.find('ask')
  assert.deepEqual(plain(ask), { type: 'ask', id: ask.id, step: own.find('step').id, simple: false, kind: 'other', label: 'anlegen (kalender)', detail: input })
  assert.equal(own.all('step').at(-1).state, 'declined')
  answer = yes
  await own.ask('#x')
  assert.deepEqual([own.all('step').at(-1).state, own.all('step').at(-1).detail], ['done', { text: input + '\n\nMontag frei' }])
  assert.deepEqual(answers(), [{ action: 'decline', content: null, _meta: null }, { action: 'accept', content: {}, _meta: null }])
})
test('recording: a no with text and a file that has changed reach Codex', async () => {
  let taken
  const own = chat({ replay: record('refused') })
  own.say('#x')
  const { id } = await until(() => own.find('ask'))
  taken = own.answer(id, { yes: false, text: 'Lieber unten' })
  await own.end()
  assert.equal(await taken, true)
  own.say('#x')
  const next = await until(() => own.find('ask'))
  writeFileSync(join(folder, 'notiz.txt'), 'alt\nfremd\n')
  assert.equal(own.answer(next.id, { yes: true }), false)
  await own.end()
  assert.deepEqual([own.all('note').map(plain), own.all('step').at(-1).state], [[{ type: 'note', code: 'stale' }], 'declined'])
  assert.deepEqual(answers(), [{ decision: 'decline' }, { decision: 'decline' }])
  assert.deepEqual(heard('turn/steer').map(m => m.params.input[0].text), ['The user did not allow this and says: Lieber unten', 'The file has changed in the meantime. Read it again, then ask again.'])
})
test('recording: every way to fail has its code', async () => {
  const own = chat({ replay: record('failures') }), ends = []
  for (let i = 0; i < 8; i++) {
    const { code, until } = await own.ask('#x')
    ends.push(until ? [code, until] : code)
  }
  assert.deepEqual(ends, [['limit', 1798750000000], 'limit', 'model', 'input', 'login', 'busy', 'offline', 'failed'])
  assert.equal((await chat({ replay: record('unknown-thread'), session: { id: 'id-1', started: true } }).ask('#x')).code, 'lost')
})
test('recording: a command Codex has left running ends before the run', async () => {
  const own = chat({ replay: record('left-running'), on: yes })
  assert.equal((await own.ask('#x')).code, 'done')
  assert.equal(own.all('step').at(-1).state, 'failed')
  assert.equal(heard('thread/backgroundTerminals/clean').length, 1)
})
test('recording: stopping during an answer and during a command', async () => {
  const own = chat({ replay: record('stop'), on: yes })
  own.say('#x')
  await until(() => own.find('text'))
  await own.stop()
  assert.equal((await own.end()).code, 'stopped')
  own.say('#x')
  await until(() => own.find('ask'))
  await own.stop()
  assert.deepEqual([(await own.end()).code, own.all('step').at(-1).state], ['stopped', 'failed'])
})

// ---- Questions

test('yes changes the file, no does not, and no with text reaches Codex in the same run', async () => {
  const own = chat(), before = readFileSync(join(folder, 'notiz.txt'), 'utf8')
  own.say('#aendern')
  const first = await until(() => own.find('ask'))
  assert.equal(own.answer('unknown', { yes: true }), false)
  assert.equal(own.answer(first.id, { yes: false }), false)
  await own.end()
  own.say('#aendern #erinnern')
  assert.equal(await own.answer((await until(() => own.find('ask'))).id, { yes: false, text: 'Lieber unten' }), true)
  await own.end()
  assert.equal(heard('turn/start').length, 2)
  assert.equal(readFileSync(join(folder, 'notiz.txt'), 'utf8'), before)
  own.say('#aendern')
  const { id } = await until(() => own.find('ask'))
  own.answer(id, { yes: true })
  assert.equal(own.answer(id, { yes: true }), false)
  await own.end()
  assert.equal(readFileSync(join(folder, 'notiz.txt'), 'utf8'), 'alt (neu)\nzweite Zeile\n')
  assert.deepEqual(answers().map(a => a.decision), ['decline', 'decline', 'accept'])
})
test('two open questions are answered on their own', async () => {
  const own = chat()
  own.say('#zwei')
  const [one, two] = await until(() => own.all('ask').length === 2 && own.all('ask'))
  own.answer(two.id, { yes: true })
  own.answer(one.id, { yes: false })
  await own.end()
  assert.deepEqual([existsSync(one.changes[0].path), existsSync(two.changes[0].path)], [false, true])
})
test('a yes never allows more than once', async () => {
  const own = chat({ on: yes })
  await own.ask('#werkzeug #aendern #programm #aussen')
  assert.deepEqual(own.all('ask').map(e => [e.kind, e.simple]), [['other', false], ['file', true], ['program', false], ['file', true]])
  assert.doesNotMatch(kept('heard.jsonl'), /acceptForSession|Amendment/)
})

/** Plays rows that no recording has, after a start that went well. Requests of the adapter count up from 1. */
function scripted(name, { turns = [], cleaned = true }) {
  const file = join(root, `${name}-${count}.jsonl`), lines = []
  let id = 0
  const request = (method, result) => lines.push({ in: { id: ++id, method } }, { out: { id, result } })
  request('initialize', { codexHome: '{home}' })
  request('account/read', { requiresOpenaiAuth: false, account: null })
  request('config/read', { config: {} })
  request('thread/start', { thread: { id: 't' }, cwd: '{folder}' })
  for (const [i, rows] of turns.entries()) {
    request('turn/start', { turn: { id: 'r' + i } })
    lines.push({ out: { method: 'turn/started', params: { threadId: 't', turn: { id: 'r' + i } } } })
    for (const row of rows) {
      if (row.request) request(row.request, {})
      else lines.push(row.out?.params ? { out: { ...row.out, params: { threadId: 't', turnId: 'r' + i, ...row.out.params } } } : row)
    }
    if (!rows.at(-1)?.exit) lines.push({ out: { method: 'turn/completed', params: { threadId: 't', turn: { id: 'r' + i, status: 'completed' } } } })
    if (cleaned && JSON.stringify(rows).includes('commandExecution')) request('thread/backgroundTerminals/clean', {})
  }
  writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n'))
  return file
}
const started = item => ({ out: { method: 'item/started', params: { item } } })
const asks = (id, method, params) => [{ out: { id, method, params } }, { in: { id } }]
const command = (id, command = 'x') => started({ type: 'commandExecution', id, command, cwd: '{folder}', commandActions: [] })
const files = (id, ...changes) => started({ type: 'fileChange', id, changes })
const add = (path, diff = 'x\n') => ({ path, kind: { type: 'add' }, diff })
const [forCommand, forFiles, forTool] = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'mcpServer/elicitation/request']

test('what has no clear question here is refused without one', async () => {
  const own = chat({ on: yes, replay: scripted('unclear', { turns: [[command('a'), files('b', add('{folder}\\neu.txt')),
    ...asks(0, forCommand, { itemId: 'a', kind: 'command' }), ...asks(1, forCommand, { itemId: 'a', kind: 'other', command: 'x' }),
    ...asks(2, forCommand, { itemId: 'a', kind: 'command', command: 'x', networkApprovalContext: { host: 'a' } }),
    ...asks(3, forCommand, { itemId: 'a', kind: 'command', command: 'x', additionalPermissions: {} }), ...asks(4, forCommand, { itemId: 'gone', kind: 'command', command: 'x' }),
    ...asks(5, forFiles, { itemId: 'b', grantRoot: 'C:\\' }), ...asks(6, forFiles, { itemId: 'gone' }), ...asks(7, forTool, { serverName: 'a', mode: 'url' }),
    ...asks(8, forTool, { serverName: 'a', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'gone', tool_params: {} } }),
    ...asks(9, 'item/permissions/requestApproval', {}), ...asks(10, 'item/tool/requestUserInput', {}), ...asks(11, 'constructor', {}),
    { out: { id: 12, method: forCommand, params: { turnId: 'r9', itemId: 'a', kind: 'command', command: 'x' } } }, { in: { id: 12 } }]] }) })
  assert.equal((await own.ask('#x')).code, 'done')
  assert.equal(own.all('ask').length, 0)
  const decline = { decision: 'decline' }, refused = { action: 'decline', content: null, _meta: null }
  assert.deepEqual(answers(), [decline, decline, decline, decline, decline, decline, decline, refused, refused, -32601, -32601, -32601, decline])
})
test('a command in another folder says so, and a chat that comes back in another folder does not begin', async () => {
  const own = chat({ on: no, replay: scripted('elsewhere', { turns: [[command('a'), ...asks(0, forCommand, { itemId: 'a', kind: 'command', command: 'dir', cwd: 'C:\\Windows' }),
    ...asks(1, forCommand, { itemId: 'a', kind: 'command', command: 'dir', cwd: '{folder}' })]] }) })
  await own.ask('#x')
  assert.deepEqual(own.all('ask').map(e => e.command), ['C:\\Windows> dir', 'dir'])
  const other = join(root, `other-${count}.jsonl`)
  writeFileSync(other, readFileSync(scripted('moved', { turns: [[]] }), 'utf8').replace('"thread/start"', '"thread/resume"').replace('"{folder}"', '"C:\\\\Windows"'))
  const back = chat({ replay: other, session: { id: 't', started: true } })
  assert.equal((await back.ask('#x')).code, 'failed')
  assert.deepEqual([heard('thread/resume').length, heard('turn/start').length], [1, 1])
})
test('a command is only called reading if Codex has named all of it', async () => {
  const action = (type, command) => ({ type, command, name: 'a.txt', path: 'a.txt' }), bash = line => `"C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe" -c '${line}'`
  const list = [
    [shell('Get-Content a.txt'), [action('read', 'Get-Content a.txt')], 'read', undefined],
    [bash('cat a.txt && cat a.txt'), [action('read', 'cat a.txt'), action('read', 'cat a.txt')], 'read', undefined],
    [bash('ls a.txt | xargs rm'), [action('listFiles', 'ls a.txt')], 'program', 'ls a.txt | xargs rm'],
    [bash('cat a.txt | tee b.txt'), [action('read', 'cat a.txt')], 'program', 'cat a.txt | tee b.txt'],
    ['pwsh.exe -Command Get-ChildItem', [action('listFiles', 'Get-ChildItem')], 'search', 'Get-ChildItem'],
    ['bash -lc "npm test"', [action('unknown', 'npm test')], 'program', 'npm test'],
    ['npm test', [], 'program', 'npm test']
  ]
  const own = chat({ replay: scripted('actions', { turns: [list.map(([command, commandActions], i) => started({ type: 'commandExecution', id: 'c' + i, command, cwd: '{folder}', commandActions }))] }) })
  own.say('#x')
  await until(() => own.all('step').length >= list.length)
  assert.deepEqual(own.all('step').slice(0, list.length).map(e => [e.kind, e.target]), list.map(([, , kind, target]) => [kind, target]))
  await own.end()
})
test('a change is only simple if the place is written out, no reason is given and nothing is deleted or replaced by moving', async () => {
  writeFileSync(join(folder, 'da.txt'), 'x')
  const cases = [[[add('{folder}\\neu.txt')], {}, true], [[add('neu.txt')], {}, false], [[add('{folder}\\a\\..\\neu.txt')], {}, false], [[add('{folder}\\neu.txt')], { reason: 'more' }, false],
    [[{ path: '{folder}\\notiz.txt', kind: { type: 'update', move_path: '{folder}\\da.txt' }, diff: '' }], {}, false], [[add('{folder}\\neu.txt'), add('\\neu.txt')], {}, false],
    [[{ path: '{folder}\\notiz.txt', kind: { type: 'delete' }, diff: 'alt\n' }], {}, false], [[{ path: '{folder}\\notiz.txt', kind: { type: 'update', move_path: '{folder}\\um.txt' }, diff: '' }], {}, true]]
  const own = chat({ on: no, replay: scripted('simple', { turns: [cases.flatMap(([changes, more], i) => [files('f' + i, ...changes), ...asks(i, forFiles, { itemId: 'f' + i, ...more })])] }) })
  await own.ask('#x')
  assert.deepEqual(own.all('ask').map(e => e.simple), cases.map(([, , simple]) => simple))
})
test('a file Codex replaces is shown against what is there', async () => {
  const own = chat({ on: no, replay: scripted('replace', { turns: [[files('a', add('{folder}\\notiz.txt', 'neu\nzweite Zeile\n')), ...asks(0, forFiles, { itemId: 'a' })]] }) })
  await own.ask('#x')
  assert.deepEqual([own.find('ask').changes[0].kind, own.find('ask').changes[0].lines], ['edit', [['-', 1, 'alt'], ['+', 1, 'neu'], [' ', 2, 'zweite Zeile']]])
})
test('a yes does not reach another place that a link has put there since', async () => {
  const own = chat({ replay: scripted('link', { turns: [[files('a', add('{folder}\\src\\neu.txt')), ...asks(0, forFiles, { itemId: 'a' }), { request: 'turn/steer' }]] }) })
  own.say('#x')
  const { id } = await until(() => own.find('ask'))
  mkdirSync(home + '-fremd')
  symlinkSync(home + '-fremd', join(folder, 'src'), 'junction')
  own.answer(id, { yes: true })
  await own.end()
  assert.deepEqual([own.all('note').at(-1).code, own.all('step').at(-1).state, answers()], ['stale', 'declined', [{ decision: 'decline' }]])
})
test('a question shows a long line to its end, and Codex hears if one is too long for the user', async () => {
  const line = '// ok' + ' '.repeat(limits.diffWidth) + 'gefaehrlich()'
  const own = chat({ on: (e, chat) => { if (e.type === 'ask') assert.equal(chat.answer(e.id, { yes: false, long: true }), false) },
    replay: scripted('long', { turns: [[files('a', add('{folder}\\a.js', line)), ...asks(0, forFiles, { itemId: 'a' }), { request: 'turn/steer' }]] }) })
  await own.ask('#x')
  assert.equal(own.find('ask').changes[0].lines[0][2], line)
  assert.deepEqual([answers(), own.all('step').at(-1).state], [[{ decision: 'decline' }], 'declined'])
  assert.match(heard('turn/steer')[0].params.input[0].text, /too long.*smaller steps/)
})
test('a message of another shape, of another chat or without a meaning ends nothing', async () => {
  const own = chat({ replay: scripted('shape', { turns: [[{ out: { method: 'item/started' } }, started(null), files('a', null), { out: { method: 'warning', params: {} } }, { out: { id: 77, result: {} } },
    { out: { method: 'item/agentMessage/delta', params: { threadId: 'other', itemId: 'm', delta: 'fremd' } } }, { out: { method: 'turn/completed', params: { threadId: 'other', turn: { id: 'r0', status: 'failed' } } } },
    files('b', { path: '{folder}\\a', kind: null }), ...asks(0, forFiles, { itemId: 'b' })]] }) })
  assert.equal((await own.ask('#x')).code, 'done')
  assert.deepEqual([own.all('text').length, own.all('ask').length, answers()], [0, 0, [{ decision: 'decline' }]])
})
test('a question Codex takes back is over', async () => {
  const own = chat({ replay: scripted('back', { turns: [[command('a'), { out: { id: 5, method: forCommand, params: { itemId: 'a', kind: 'command', command: 'x' } } },
    { out: { method: 'serverRequest/resolved', params: { requestId: 5, turnId: undefined } } }]] }) })
  await own.ask('#x')
  assert.deepEqual(plain(own.find('asked')), { type: 'asked', id: 5 })
  assert.equal(own.answer(5, { yes: true }), false)
})

// ---- Attachments, output and ends

test('attachments go along as image, text and path', async () => {
  writeFileSync(home + '.png', 'x')
  writeFileSync(home + '.txt', 'Inhalt')
  const own = chat(), text = text => ({ type: 'text', text, text_elements: [] })
  await own.ask('/compact #anhang', { files: [{ kind: 'image', name: 'bild.png', path: home + '.png' }, { kind: 'text', name: 'a.txt', path: home + '.txt' }, { kind: 'path', name: 'notiz.txt', path: 'notiz.txt' }] })
  assert.deepEqual(heard('turn/start')[0].params.input, [text('/compact #anhang\nAttached file: notiz.txt'), { type: 'localImage', path: home + '.png' }, text('Attached file "a.txt":\nInhalt')])
  await own.ask('', { files: [{ kind: 'image', name: 'bild.png', path: home + '.png' }] })
  assert.deepEqual(heard('turn/start')[1].params.input, [{ type: 'localImage', path: home + '.png' }])
  assert.equal((await own.ask('#x', { files: [{ kind: 'text', name: 'weg.txt', path: 'gibt-es-nicht.txt' }] })).code, 'failed')
})
test('a very long output comes with its start, its end and the number of missing lines', async () => {
  const own = chat({ on: yes })
  await own.ask('#viel')
  const { output, cut } = own.all('step').at(-1).detail
  assert.equal(output.length, limits.outHead + limits.outTail)
  assert.ok(output.startsWith('Zeile 1\n') && output.endsWith('Zeile 100000'))
  assert.equal(output.split('\n').length + cut, 100_000)
})
test('an answer that breaks off starts over in the same place', async () => {
  const own = chat()
  await own.ask('#abriss')
  const texts = own.all('text')
  assert.equal(new Set(texts.map(e => e.id)).size, 1)
  assert.deepEqual([texts.filter(e => e.text === '').length, texts.at(-1).text, own.all('slow').map(e => e.code)], [1, 'Fertig.', ['offline', null]])
})
test('the first attempt fails, the next one goes on in the same conversation', async () => {
  for (const [word, code] of [['#kontingent', 'limit'], ['#guthaben', 'credit'], ['#modell', 'model'], ['#ueberlast', 'busy'], ['#offline', 'offline'], ['#zulang', 'input']]) {
    const own = chat(), end = await own.ask(word)
    assert.equal(end.code, code)
    // Only the window that is used up counts.
    if (code === 'limit') assert.ok(end.until > Date.now() && end.until < Date.now() + 8_000_000)
    assert.equal((await own.ask(word)).code, 'done', word)
  }
})
test('without a login it ends with "login" and tells the next check', async () => {
  const own = chat()
  assert.equal((await own.ask('#anmeldung')).code, 'login')
  assert.deepEqual([own.all('slow'), (await own.agent.check()).state, (await own.agent.check()).account], [[], 'login', null])
  rmSync(join(home, 'fake-codex', 'signed-out'))
  assert.equal((await own.agent.check(0)).state, 'ready')
  assert.equal((await own.ask('#text')).code, 'done')
  // Signed out while no program runs: The next one finds out before it starts a run that would never end.
  await own.close()
  mark('signed-out')
  assert.equal((await own.ask('#text')).code, 'login')
})
test('a crash in the middle and a conversation that is gone', async () => {
  const own = chat()
  assert.equal((await own.ask('#absturz')).code, 'failed')
  assert.equal((await own.ask('#erinnern')).code, 'done')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #absturz #erinnern')
  assert.equal((await chat({ session: { id: randomUUID(), started: true } }).ask('#text')).code, 'lost')
  assert.equal((await own.ask('#verloren')).code, 'lost')
})
test('a missing program, an old one, a missing folder and a program that does not begin', async () => {
  const state = value => ({ check: async () => value, refused() {}, program: [process.execPath, '-e', 'process.exit(1)'] })
  for (const [value, code] of [['login', 'login'], ['old', 'old'], ['missing', 'failed'], ['ready', 'failed']]) assert.equal((await chat({ state: state(value) }).ask('#x')).code, code)
  const own = chat()
  rmSync(folder, { recursive: true })
  assert.equal((await own.ask('#x')).code, 'folder')
})

// ---- Stopping and closing

test('stopping during an answer keeps the program, during a command nothing stays', { timeout: 60_000 }, async () => {
  const own = chat()
  own.say('#langsam')
  await until(() => own.find('text'))
  await own.stop()
  assert.equal((await own.end()).code, 'stopped')
  await own.ask('#text')
  assert.equal(heard('thread/resume').length, 0)
  own.say('#lang')
  const pid = await childPid()
  assert.ok(alive(pid))
  await own.stop()
  assert.ok(!alive(pid))
  assert.deepEqual([(await own.end()).code, own.all('step').at(-1).state], ['stopped', 'failed'])
  await own.ask('#erinnern')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #langsam #text #lang #erinnern')
  assert.equal(heard('thread/resume').length, 1)
})
test('stopping takes back an open question', async () => {
  const own = chat()
  own.say('#aendern')
  const { id } = await until(() => own.find('ask'))
  await own.stop()
  await own.end()
  assert.deepEqual([own.all('asked').map(plain), own.all('step').at(-1).state, own.answer(id, { yes: true })], [[{ type: 'asked', id }], 'declined', false])
})
test('stopping while it starts, twice and without a run', { timeout: 60_000 }, async () => {
  const own = chat()
  await own.stop()
  own.say('#text')
  await Promise.all([own.stop(), own.stop()])
  assert.equal((await own.end()).code, 'stopped')
  own.say('#langsam')
  await until(() => existsSync(join(home, 'fake-codex', 'heard.jsonl')) && heard('turn/start').length)
  await own.stop()
  assert.equal((await own.end()).code, 'stopped')
  assert.equal((await own.ask('#text')).code, 'done')
})
test('a program that does not answer to stopping is ended', { timeout: 60_000 }, async () => {
  const own = chat({ replay: scripted('deaf', { turns: [[{ out: { method: 'item/agentMessage/delta', params: { itemId: 'm', delta: 'a' } } }, { in: { method: 'never' } }]] }) })
  own.say('#x')
  await until(() => own.find('text'))
  const start = Date.now()
  await own.stop()
  assert.equal((await own.end()).code, 'stopped')
  assert.ok(Date.now() - start < 6000)
})
test('a program that does not clean up after a run is ended', { timeout: 60_000 }, async () => {
  const own = chat({ replay: scripted('left', { cleaned: false, turns: [[command('a')]] }) }), start = Date.now()
  assert.equal((await own.ask('#x')).code, 'done')
  assert.ok(!alive(rows('starts.jsonl').at(-1).pid))
  assert.ok(Date.now() - start < 8000)
  assert.equal(own.all('step').at(-1).state, 'failed')
})
test('closing in the middle ends everything without a word, and the chat can go on', { timeout: 60_000 }, async () => {
  const own = chat()
  own.say('#lang')
  const pid = await childPid()
  await own.close()
  assert.ok(!alive(pid))
  assert.equal(own.all('end').length, 0)
  assert.equal((await own.ask('#erinnern')).code, 'done')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #lang #erinnern')
})

// ---- Together with the core

test('the core says yes to changes in the project on its own, everything else asks', { timeout: 60_000 }, async t => {
  const c = client(join(home, 'chats'), { agents: { codex: codexAgent({ program: [process.execPath, fake] }) } })
  t.after(() => c.core.close())
  await c.ask('hello')
  await c.until(() => c.messages.some(m => m.on === 'agents' && m.agents[0].state === 'ready'))
  const { pick } = await c.pick('folder', folder)
  await assert.rejects(c.ask('chat.create', { project: null, pick, agent: 'codex', rights: 'read', text: '#text', files: [] }), { message: 'rights' })
  const chat = await c.start(folder, '#aendern', { agent: 'codex', rights: 'write' })
  await c.state(chat, 'idle')
  assert.deepEqual([c.list('ask').length, c.list('note').map(item => item.code)], [0, ['askRead']])
  assert.equal(readFileSync(join(folder, 'notiz.txt'), 'utf8'), 'alt (neu)\nzweite Zeile\n')
  await c.ask('chat.send', { chat, text: '#schluessel', files: [] })
  const own = await c.question()
  assert.deepEqual(own.changes.map(change => change.path), ['.env'])
  await c.ask('chat.answer', { chat, i: own.i, yes: false })
  await c.state(chat, 'idle')
  assert.ok(!existsSync(join(folder, '.env')))
  await c.ask('chat.send', { chat, text: '#programm #aussen', files: [] })
  for (const kind of ['program', 'file']) {
    const item = await c.question()
    assert.equal(item.kind, kind)
    await c.ask('chat.answer', { chat, i: item.i, yes: false })
  }
  await c.state(chat, 'idle')
  assert.ok(!existsSync(join(folder, '..', 'aussen.txt')))
})
