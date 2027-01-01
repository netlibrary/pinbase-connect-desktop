import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { claudeAgent, claudeArguments } from './claude.mjs'
import { agents } from './index.mjs'
import { limits } from '../limits.mjs'
import { temporary } from '../test/folders.mjs'

// A real key of this PC has no place in a test.
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete process.env[name]

const fake = fileURLToPath(new URL('../test/fake-claude.mjs', import.meta.url))
const record = name => fileURLToPath(new URL(`../test/records/${name}.jsonl`, import.meta.url))
const root = temporary('chat-claude-')
const chats = []
let home, folder, count = 0

beforeEach(() => {
  home = join(root, 'home-' + ++count)
  folder = join(root, 'projekt-' + count)
  mkdirSync(folder)
  writeFileSync(join(folder, 'notiz.txt'), 'alt\nzweite Zeile\n')
  // The imitation keeps everything in here, like the real one.
  process.env.CLAUDE_CONFIG_DIR = home
})
after(() => Promise.all(chats.map(chat => chat.close())))

const kept = name => readFileSync(join(home, 'fake', name), 'utf8')
const rows = name => kept(name).trim().split('\n').map(line => JSON.parse(line))
const starts = () => rows('starts.jsonl').map(({ args }) => args)
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(test, ms = 15_000) {
  for (const end = Date.now() + ms; ;) {
    const found = test()
    if (found) return found
    if (Date.now() > end) throw Error('nothing came')
    await delay(5)
  }
}

/** A chat with the imitation, or with a recording it plays back. on(event) answers questions. */
function chat({ replay, session = null, on = () => {}, state, key } = {}) {
  const events = []
  let run = 0
  const agent = claudeAgent({ program: [process.execPath, fake, ...(replay ? ['--replay', replay] : [])], state, key })
  const open = agent.open({ folder, session, lang: 'de', dir: home, emit: event => { events.push(event); on(event, own) } })
  const own = {
    ...open, agent, events,
    say(text, { rights = 'ask', files = [], key } = {}) { open.send({ run: ++run, text, rights, files, ...(key ? { key } : {}) }) },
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

// ---- Start

test('every level has its exact arguments', () => {
  const rules = { deny: ['Read(//c/x/.env)'], ask: ['Bash(git push:*)'] }
  const common = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--setting-sources', 'user']
  const settings = JSON.stringify({ permissions: { ask: ['Bash(git push:*)', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell'], deny: ['Read(//c/x/.env)'] } })
  const off = 'AskUserQuestion,EnterPlanMode,ExitPlanMode,CronCreate,ScheduleWakeup,EnterWorktree,Workflow,SendMessage,ListAgents,Monitor'
  const ask = claudeArguments({ read: false, rules, session: 'id', resume: false }), read = claudeArguments({ read: true, rules, session: 'id', resume: true })
  const notes = list => list[list.indexOf('--append-system-prompt') + 1]
  assert.deepEqual(ask, [...common, '--permission-mode', 'default', '--permission-prompt-tool', 'stdio', '--settings', settings,
    '--append-system-prompt', notes(ask), '--disallowedTools', off, '--session-id', 'id'])
  assert.deepEqual(read, [...common, '--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep', '--strict-mcp-config', '--settings', settings,
    '--append-system-prompt', notes(read), '--disallowedTools', off, '--resume', 'id'])
  assert.match(notes(ask), /AGENTS\.md or CLAUDE\.md[^]*chat window[^]*design\/<topic>\/current/)
  assert.doesNotMatch(notes(read), /design/)
})
test('says whether Claude Code is ready and who pays, but never who it is', async () => {
  const program = [process.execPath, fake]
  const ready = await agents({ lang: 'de', programs: { claude: program } }).claude.check(0)
  assert.deepEqual(ready, { state: 'ready', account: 'plan', guide: 'https://code.claude.com/docs/de/setup' })
  writeFileSync(join(home, 'fake', 'signed-out'), '')
  assert.deepEqual(await claudeAgent({ program }).check(0), { state: 'login', account: null, guide: 'https://code.claude.com/docs/en/setup',
    login: { exe: process.execPath, args: [fake, 'auth', 'login'] } })
})
test('starts with a new conversation, stays for the next message and never lets a command outlive the run', async () => {
  const own = chat()
  assert.equal((await own.ask('#text')).code, 'done')
  assert.equal((await own.ask('#erinnern', { rights: 'write' })).code, 'done')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #text #erinnern')
  const [args] = starts(), { id } = own.find('session', {}, 1)
  assert.equal(starts().length, 1)
  assert.deepEqual(args.slice(-2), ['--session-id', id])
  assert.equal(rows('starts.jsonl')[0].background, '1')
  assert.deepEqual(own.events.filter(e => e.type === 'session'), [{ type: 'session', id, started: true, run: 1 }])
})
test('another level and other rules of the project start it again with the same conversation', async () => {
  const own = chat({ on: yes })
  await own.ask('#text')
  const { id } = own.find('session')
  await own.ask('#aendern', { rights: 'read' })
  assert.equal(own.all('ask').length, 0)
  await own.ask('#aendern', { rights: 'ask' })
  assert.equal(own.all('ask').length, 1)
  mkdirSync(join(folder, '.claude'))
  writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Read(/geheim/**)'] } }))
  await own.ask('#erinnern', { rights: 'ask' })
  assert.equal(own.all('text').at(-1).text, 'Bisher: #text #aendern #aendern #erinnern')
  assert.deepEqual(starts().map(args => [args[args.indexOf('--permission-mode') + 1], ...args.slice(-2)]),
    [['default', '--session-id', id], ['dontAsk', '--resume', id], ['default', '--resume', id], ['default', '--resume', id]])
  assert.match(starts()[3].join(' '), /geheim/)
})
test('a conversation Claude Code never took begins with another id', async () => {
  const id = randomUUID(), own = chat({ session: { id, started: false } })
  await own.ask('#text')
  assert.notEqual(own.find('session').id, id)
})

// ---- The key of this PC

const key = { ANTHROPIC_API_KEY: 'sk-erfunden-' + 'a1b2c3d4'.repeat(6) }
test('the key only goes along when the chat uses it, and a change starts it again with the same conversation', async () => {
  const own = chat({ key })
  await own.ask('#text')
  await own.ask('#text', { key: true })
  await own.ask('#erinnern', { key: true })
  await own.ask('#erinnern')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #text #text #erinnern #erinnern')
  const { id } = own.find('session', {}, 1)
  assert.deepEqual(rows('starts.jsonl').map(({ args, keys }) => [args.at(-2), args.at(-1) === id, keys]),
    [['--session-id', true, []], ['--resume', true, ['ANTHROPIC_API_KEY']], ['--resume', true, []]])
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined)
})
test('says that there is a key, but never which one, and the account stays the one without it', async () => {
  const program = [process.execPath, fake], own = agents({ programs: { claude: program }, key }), none = agents({ programs: { claude: program } })
  assert.deepEqual([own.claude.hasKey, none.claude.hasKey, own.codex.hasKey, own.local.hasKey], [true, false, undefined, undefined])
  const used = chat({ key })
  await used.ask('#text', { key: true })
  assert.deepEqual(await used.agent.check(0), { state: 'ready', account: 'plan', guide: 'https://code.claude.com/docs/en/setup' })
  assert.equal(JSON.stringify([own, await own.claude.check(0)]).includes('sk-erfunden'), false)
})
test('a short value does not garble what the window gets', async () => {
  for (const value of ['text', 'x']) {
    const own = chat({ key: { ANTHROPIC_API_KEY: value } })
    assert.equal((await own.ask('#text', { key: true })).code, 'done')
    assert.ok(own.all('text').length > 0)
    assert.equal(JSON.stringify(own.events).includes('•••'), false)
  }
})
test('works with the key while nobody is signed in, and never falls back to the other way', async () => {
  const own = chat({ key })
  await own.ask('#text')
  await own.close()
  writeFileSync(join(home, 'fake', 'signed-out'), '')
  assert.equal((await own.ask('#text')).code, 'login')
  assert.equal((await own.ask('#text', { key: true })).code, 'done')
  const before = starts().length, none = chat()
  assert.equal((await none.ask('#text', { key: true })).code, 'key')
  assert.equal(starts().length, before)
})
test('a refused key is no missing sign-in', async () => {
  const own = chat({ key })
  for (const word of ['#abgelehnt', '#gesperrt']) assert.equal((await own.ask(word, { key: true })).code, 'key', word)
  assert.equal((await own.agent.check(60_000)).state, 'ready')
  assert.equal((await own.ask('#text')).code, 'done')
})
test('a key that is printed never reaches the window or the history, not even in pieces', async () => {
  for (const mine of [key, { ANTHROPIC_AUTH_TOKEN: 'sk-erfunden-' + '9z8y7x'.repeat(8) }]) {
    const own = chat({ key: mine, on: yes }), [value] = Object.values(mine)
    await own.ask('#umgebung', { key: true })
    assert.equal(JSON.stringify(own.events).includes(value), false)
    assert.match(JSON.stringify(own.all('step')), /KEY=•••/)
    assert.equal(own.all('text').at(-1).text, 'Fertig.')
    assert.ok(own.all('text').some(e => e.text === 'In der Umgebung steht ••• und sonst nichts.'))
    // What the window puts together from the pieces
    let shown = ''
    for (const { add, text } of own.all('text')) {
      shown = text ?? shown + add
      assert.equal(shown.includes(value.slice(0, 12)), false, 'not even its beginning')
    }
    // Claude gets its command back as it was.
    const { response } = rows('heard.jsonl').findLast(m => m.type === 'control_response').response
    assert.equal(response.updatedInput.command, 'set ' + value)
  }
})
test('a key where a long text is shortened does not leave a part behind, whoever pays for the chat', async () => {
  const value = key.ANTHROPIC_API_KEY, half = value.length / 2
  const upTo = count => 'x'.repeat(count - half)
  for (const [word, content, on, count] of [
    ['#lesen', upTo(limits.read) + value + 'y'.repeat(100), yes, 1],
    ['#ausgeben', upTo(limits.outHead) + value + 'y'.repeat(1000) + value + upTo(limits.outTail), yes, 2],
    ['#aendern', upTo(limits.diffWidth) + value + 'y'.repeat(100), yes, 1],
    ['#aendern', upTo(limits.diffWidth) + value + 'y'.repeat(100), no, 1]
  ]) for (const withKey of [true, false]) {
    writeFileSync(join(folder, 'notiz.txt'), content)
    const own = chat({ key, on })
    assert.equal((await own.ask(word, { key: withKey })).code, 'done')
    const shown = JSON.stringify(own.events), details = own.all('step').filter(e => e.detail)
    assert.equal(details.length, count, word)
    assert.ok(details.every(e => JSON.stringify(e.detail).includes('•')), word)
    for (const part of [value.slice(0, 12), value.slice(-12)]) assert.equal(shown.includes(part), false, word)
  }
})

// ---- Recordings of the real program

test('recording: text, reading, a new file and a refused command', async () => {
  const own = chat({ replay: record('dialog') })
  await own.ask('#hallo')
  const text = own.all('text')
  assert.equal(new Set(text.map(e => e.id)).size, 1)
  assert.equal(text.slice(0, -1).map(e => e.add).join(''), text.at(-1).text)
  await own.ask('#lesen')
  const [begin, end] = own.all('step')
  assert.deepEqual(plain(begin), { type: 'step', id: begin.id, kind: 'read', path: join(folder, 'notiz.txt'), state: 'running' })
  assert.deepEqual(plain(end), { type: 'step', id: begin.id, kind: 'read', path: join(folder, 'notiz.txt'), state: 'done', detail: { text: 'alt\nzweite Zeile\n' } })
  assert.ok(end.ms >= 0)
  // Text before and after a step are different entries.
  assert.equal(new Set(own.all('text').map(e => e.id)).size, 2)
  own.say('#schreiben')
  const ask = await until(() => own.find('ask'))
  const lines = [['+', 1, 'Neuer Text'], ['+', 2, 'zweite Zeile']], change = { path: join(folder, 'neu.txt'), kind: 'add', added: 2, removed: 0, lines, cut: 0 }
  // This recording comes from a start without our own rules, so nobody knows why it asks.
  assert.deepEqual(plain(ask), { type: 'ask', id: ask.id, step: own.find('step').id, simple: false, kind: 'file', changes: [change] })
  assert.equal(own.answer(ask.id, { yes: true }), false)
  await own.end()
  assert.deepEqual(plain(own.find('step', { state: 'done' })), { type: 'step', id: ask.step, kind: 'change', path: change.path, change: 'add', state: 'done',
    added: 2, removed: 0, detail: { changes: [change] } })
  own.say('#befehl')
  const program = await until(() => own.find('ask')), command = 'npm --version && echo ausgabe && echo fehlertext >&2'
  assert.deepEqual(plain(program), { type: 'ask', id: program.id, step: program.step, simple: false, kind: 'program', command, label: 'Zeigt die Version' })
  own.answer(program.id, { yes: false })
  await own.end()
  assert.deepEqual(plain(own.all('step').at(-1)), { type: 'step', id: program.step, kind: 'program', label: 'Zeigt die Version', target: command, state: 'declined', detail: { command } })
})
test('recording: what steps leave behind', async () => {
  const own = chat({ replay: record('results'), on: yes })
  const last = async word => { await own.ask(word); return plain(own.all('step').at(-1)) }
  assert.deepEqual((await last('#befehl')).detail, { command: 'npm --version && echo ausgabe && echo fehlertext >&2', output: '10.9.2\nausgabe\nfehlertext' })
  const failed = await last('#fehlbefehl')
  assert.deepEqual([failed.state, failed.detail.output], ['failed', 'Exit code 3\n7'])
  assert.equal((await last('#schreiben')).change, 'add')
  assert.equal((await last('#lesen')).detail.text, 'alt\nzweite Zeile\n')
  const change = await last('#aendern')
  assert.deepEqual([change.change, change.added, change.removed, change.detail.changes[0].lines],
    ['edit', 1, 1, [['-', 1, 'alt'], ['+', 1, 'neu'], [' ', 2, 'zweite Zeile']]])
})
test('recording: other tools, a sub agent and a notebook', async () => {
  writeFileSync(join(folder, 'heft.ipynb'), JSON.stringify({ cells: [{ cell_type: 'code', id: 'eins', source: ['print(1)'] }] }))
  const own = chat({ replay: record('tools'), on: yes })
  await own.ask('#agent')
  assert.deepEqual(own.all('step').map(e => [e.kind, e.label ?? e.path, e.state]),
    [['other', 'Agent', 'running'], ['read', join(folder, 'notiz.txt'), 'running'], ['read', join(folder, 'notiz.txt'), 'done'], ['other', 'Agent', 'done']])
  assert.doesNotMatch(JSON.stringify(own.events), /Report of the sub agent/)
  await own.ask('#suche')
  assert.deepEqual(plain(own.all('step').at(-1)).detail, { text: 'notiz.txt:2:zweite Zeile' })
  await own.ask('#finde')
  assert.deepEqual([own.all('step').at(-1).target, own.all('step').at(-1).detail.text], ['**/*.txt', 'notiz.txt\nprod\\a.txt'])
  await own.ask('#werkzeug')
  const input = '{\n  "text": "Hallo",\n  "to": "alle"\n}'
  assert.deepEqual(plain(own.find('ask')), { type: 'ask', id: own.find('ask').id, step: own.find('step').id, simple: false, kind: 'other', label: 'say (probe)', detail: input })
  assert.deepEqual(own.all('step').at(-1).detail, { text: input + '\n\ngesagt: Hallo' })
  await own.ask('#heftlesen')
  assert.deepEqual([own.all('step').at(-1).state, own.all('step').at(-1).detail], ['done', undefined])
  await own.ask('#heft')
  const lines = [['-', 1, 'print(1)'], ['+', 1, 'print(2)']]
  assert.deepEqual([own.find('ask').simple, own.find('ask').changes[0].lines, own.all('step').at(-1).detail.changes[0].lines], [true, lines, lines])
  await own.ask('#viel')
  await own.ask('#netz')
  assert.deepEqual([own.find('ask').kind, own.find('ask').label, own.all('step').at(-1).kind, own.all('step').at(-1).target], ['other', 'WebFetch', 'web', 'https://example.com/'])
})
test('recording: what a question is about and whether it is harmless', async () => {
  const own = chat({ replay: record('questions'), on: no })
  const seen = {}
  for (const word of ['lesen', 'aussenlesen', 'harmlos', 'befehl', 'powershell', 'schreiben', 'aendern', 'aussen', 'einstellung']) {
    await own.ask('#' + word)
    const ask = own.find('ask')
    if (ask) seen[word] = [ask.kind, ask.simple, own.all('step').at(-1).state]
  }
  assert.deepEqual(seen, { aussenlesen: ['read', false, 'declined'], harmlos: ['program', false, 'declined'], befehl: ['program', false, 'declined'],
    schreiben: ['file', true, 'declined'], aendern: ['file', true, 'declined'], aussen: ['file', false, 'declined'], einstellung: ['file', false, 'declined'] })
})
test('recording: a rule of the user makes a question more than ours', async () => {
  const own = chat({ replay: record('user-rules'), on: no }), seen = {}
  for (const word of ['lesen', 'aendern', 'prodlesen', 'prod', 'schreiben']) {
    await own.ask('#' + word)
    if (own.find('ask')) seen[word] = own.find('ask').simple
  }
  assert.deepEqual(seen, { aendern: true, prod: false, schreiben: false })
})
test('recording: with reading only a denied step is declined, without a question', async () => {
  const own = chat({ replay: record('read-only') })
  for (const word of ['#lesen', '#suche', '#finde', '#aussenlesen']) await own.ask(word, { rights: 'read' })
  assert.deepEqual([own.all('ask').length, own.all('step').at(-1).state], [0, 'declined'])
})
test('recording: an answer that breaks off starts over in the same place', async () => {
  const own = chat({ replay: record('broken-answer') })
  await own.ask('#abriss')
  const texts = own.all('text')
  assert.equal(new Set(texts.map(e => e.id)).size, 1)
  assert.equal(texts.filter(e => e.text === '').length, 1)
  assert.equal(texts.at(-1).text, 'Hallo, ich bin das nachgestellte Modell.')
  assert.deepEqual(own.all('slow').map(e => e.code), ['offline', null])
})
test('recording: every way to fail has its code', async () => {
  const code = async (name, words = ['#x']) => {
    const own = chat({ replay: record(name) }), codes = []
    for (const word of words) codes.push((await own.ask(word)).code)
    // Notes of Claude Code itself are not an answer.
    if (words.length === 1) assert.deepEqual(own.all('text'), [])
    return codes.join(' ')
  }
  assert.equal(await code('signed-out'), 'login')
  assert.equal(await code('login-expired'), 'login')
  assert.equal(await code('credit', ['#x', '#y']), 'credit done')
  assert.equal(await code('busy-key', ['#x', '#y']), 'busy done')
  assert.equal(await code('too-long', ['#x', '#y']), 'input done')
  assert.equal(await code('overloaded'), 'busy')
  assert.equal(await code('failures', ['#a', '#b', '#c', '#d']), 'model login failed offline')
  assert.equal(await code('unknown-session'), 'lost')
  const own = chat({ replay: record('limit') }), end = await own.ask('#x')
  assert.deepEqual(plain(end), { type: 'end', code: 'limit', until: 1798749946000 })
})
test('recording: stopping during an answer, a command and a question', async () => {
  const text = chat({ replay: record('stop-text') })
  text.say('#langsam')
  await until(() => text.find('text'))
  await text.stop()
  assert.equal((await text.end()).code, 'stopped')
  assert.equal((await text.ask('#erinnern')).code, 'done')

  const program = chat({ replay: record('stop-program'), on: yes })
  program.say('#lang')
  await until(() => program.find('ask'))
  await program.stop()
  assert.deepEqual([(await program.end()).code, program.all('step').at(-1).state], ['stopped', 'failed'])

  const question = chat({ replay: record('stop-question') })
  question.say('#schreiben')
  const { id } = await until(() => question.find('ask'))
  await question.stop()
  await question.end()
  assert.deepEqual([plain(question.find('asked')), question.all('step').at(-1).state], [{ type: 'asked', id }, 'declined'])
  assert.equal(question.answer(id, { yes: true }), false)
})

// ---- Questions

test('yes changes the file, no does not, and no with text reaches Claude Code', async () => {
  const own = chat(), before = readFileSync(join(folder, 'notiz.txt'), 'utf8')
  own.say('#aendern')
  const first = await until(() => own.find('ask'))
  assert.deepEqual(first.changes[0].lines, [['-', 1, 'alt'], ['+', 1, 'alt (neu)'], [' ', 2, 'zweite Zeile']])
  assert.equal(own.answer('unknown', { yes: true }), false)
  assert.equal(own.answer(first.id, { yes: false }), false)
  await own.end()
  own.say('#aendern')
  assert.equal(own.answer((await until(() => own.find('ask'))).id, { yes: false, text: 'Lieber unten' }), true)
  await own.end()
  assert.equal(readFileSync(join(folder, 'notiz.txt'), 'utf8'), before)
  own.say('#aendern')
  const { id } = await until(() => own.find('ask'))
  own.answer(id, { yes: true })
  assert.equal(own.answer(id, { yes: true }), false)
  await own.end()
  assert.equal(readFileSync(join(folder, 'notiz.txt'), 'utf8'), 'alt (neu)\nzweite Zeile\n')
  const answers = rows('heard.jsonl').filter(m => m.type === 'control_response').map(m => m.response.response)
  assert.deepEqual(answers.map(a => a.behavior), ['deny', 'deny', 'allow'])
  assert.match(answers[1].message, /says: Lieber unten$/)
})
test('a yes counts only for the file the question has shown', async () => {
  const own = chat(), file = join(folder, 'notiz.txt')
  own.say('#aendern')
  const { id } = await until(() => own.find('ask'))
  writeFileSync(file, 'alt\nvon jemand anderem\n')
  own.answer(id, { yes: true })
  await own.end()
  assert.equal(readFileSync(file, 'utf8'), 'alt\nvon jemand anderem\n')
  assert.deepEqual([own.all('note').map(plain), own.all('step').at(-1).state], [[{ type: 'note', code: 'stale' }], 'declined'])
})
test('a yes does not reach another place that a link has put there since', async () => {
  const own = chat({ replay: script('link', request('a', 'Write', { file_path: join(folder, 'src', 'neu.txt'), content: 'x' }), { in: { type: 'control_response' } }, result) })
  own.say('#x')
  const { id } = await until(() => own.find('ask'))
  mkdirSync(home + '-fremd')
  symlinkSync(home + '-fremd', join(folder, 'src'), 'junction')
  own.answer(id, { yes: true })
  await own.end()
  assert.deepEqual([own.all('note').map(plain), own.all('step').at(-1).state], [[{ type: 'note', code: 'stale' }], 'declined'])
  assert.equal(rows('heard.jsonl').at(-1).response.response.behavior, 'deny')
})
test('the question counts for the path, not what Claude has written before', async () => {
  const own = chat(), outside = join(root, 'persoenlich.txt')
  own.say('#persoenlich')
  const ask = await until(() => own.find('ask'))
  assert.deepEqual([ask.changes[0].path, own.all('step').at(-1).path], [outside, outside])
  writeFileSync(outside, 'von jemand anderem')
  own.answer(ask.id, { yes: true })
  await own.end()
  assert.equal(readFileSync(outside, 'utf8'), 'von jemand anderem')
  assert.equal(own.find('note').code, 'stale')
})
test('a path of Git Bash is the same file, a path without a drive is never harmless', { skip: process.platform !== 'win32' }, async () => {
  const own = chat({ on: yes })
  await own.ask('#laufwerk')
  const paths = own.all('step').map(e => e.path)
  assert.ok(paths.every(path => path.toLowerCase() === join(folder, 'laufwerk.txt').toLowerCase()), paths.join())
  assert.equal(own.find('ask').simple, true)
  for (const [i, file_path] of ['neu.txt', '~/neu.txt', '/neu.txt', folder.slice(0, 2) + 'neu.txt'].entries()) {
    const own = chat({ on: no, replay: script('path-' + i, request('a', 'Write', { file_path, content: 'x' }), { in: { type: 'control_response' } }, result) })
    await own.ask('#x')
    assert.equal(own.find('ask').simple, false, file_path)
  }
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
test('rules Claude Code suggests never go back to it', async () => {
  const own = chat({ on: yes })
  await own.ask('#werkzeug #aendern #programm #aussen')
  assert.equal(own.all('ask').length, 4)
  assert.deepEqual(own.all('ask').map(e => e.simple), [false, true, false, false])
  assert.doesNotMatch(kept('heard.jsonl'), /permission_suggestions|updatedPermissions|localSettings/)
})
test('a rule of the project about changes makes no change harmless, in both levels', async () => {
  mkdirSync(join(folder, '.claude'))
  for (const [i, rule] of ['Edit(prod/**)', 'Write', 'MultiEdit(x)', '*'].entries()) {
    writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: [rule] } }))
    const own = chat({ on: no })
    await own.ask('#aendern', { rights: i % 2 ? 'write' : 'ask' })
    assert.equal(own.find('ask').simple, false, rule)
  }
  writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: ['Read(plan.md)'] } }))
  const own = chat({ on: no })
  await own.ask('#aendern')
  assert.equal(own.find('ask').simple, true)
  await own.ask('#lesen', { rights: 'read' })
  assert.match(starts().at(-1).join(' '), /dontAsk.*"ask":\["Read\(plan\.md\)"/)
})
test('rules nobody can read stop the run before it starts', async () => {
  mkdirSync(join(folder, '.claude'))
  writeFileSync(join(folder, '.claude', 'settings.json'), '{ kaputt')
  assert.equal((await chat().ask('#text')).code, 'failed')
  assert.ok(!existsSync(join(home, 'fake', 'starts.jsonl')))
})
/** Plays rows that no recording has. */
function script(name, ...lines) {
  const file = join(root, name + '.jsonl'), begin = [{ in: { type: 'control_request', request_id: 'i' } },
    { out: { type: 'control_response', response: { subtype: 'success', request_id: 'i', response: {} } } }, { in: { type: 'user', uuid: 'u' } }]
  writeFileSync(file, [...begin, ...lines].map(line => JSON.stringify(line)).join('\n'))
  return file
}
const result = { out: { type: 'result', is_error: false, terminal_reason: 'completed', num_turns: 1, user_message_uuids: ['u'] } }
const request = (id, tool_name, input) => ({ out: { type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name, input, tool_use_id: 't-' + id,
  matched_ask_rule: { source: 'flagSettings', tool_name } } } })

test('Claude Code hears if a question is too long for the user', async () => {
  const own = chat({ on: (e, chat) => { if (e.type === 'ask') assert.equal(chat.answer(e.id, { yes: false, long: true }), false) },
    replay: script('long', request('a', 'Bash', { command: 'x' }), { in: { type: 'control_response' } }, result) })
  await own.ask('#x')
  assert.equal(own.all('step').at(-1).state, 'declined')
  assert.match(kept('heard.jsonl'), /too long.*smaller steps/)
})
test('a question shows a long line to its end, the step after it only the start', async () => {
  const line = '// ok' + ' '.repeat(limits.diffWidth) + 'gefaehrlich()'
  const own = chat({ on: no, replay: script('wide', request('a', 'Write', { file_path: join(folder, 'a.js'), content: line }), { in: { type: 'control_response' } }, result) })
  await own.ask('#x')
  assert.equal(own.find('ask').changes[0].lines[0][2], line)
  assert.equal(own.all('step').at(-1).detail.changes[0].lines[0][2].length, limits.diffWidth + 1)
})
test('a message of another shape ends nothing, and a question among them gets a no', async () => {
  const own = chat({ replay: script('shape', { out: { type: 'assistant', message: { content: [null] } } }, request('a', 'Write', null), { in: { type: 'control_response' } },
    request('b', 'Write', { file_path: join(folder, 'package.json'), content: { a: 1 } }), { in: { type: 'control_response' } }, result) })
  assert.equal((await own.ask('#x')).code, 'done')
  assert.deepEqual([own.all('ask').length, own.all('step').at(-1).state], [0, 'declined'])
  assert.deepEqual(rows('heard.jsonl').filter(m => m.type === 'control_response').map(m => m.response.response.behavior), ['deny', 'deny'])
})
test('a question without a number ends only this run', async () => {
  const own = chat({ replay: script('nobody', { out: { type: 'control_request', request: { subtype: 'can_use_tool', tool_name: 'Write', input: null } } },
    { in: { type: 'control_request', request_id: 's' } }, { out: { type: 'result', is_error: true, terminal_reason: 'aborted_tools', user_message_uuids: ['u'] } },
    { in: { type: 'user', uuid: 'u' } }, result) })
  assert.equal((await own.ask('#x')).code, 'failed')
  assert.equal((await own.ask('#y')).code, 'done')
})
test('unknown requests are turned down and unknown events ignored', async () => {
  const own = chat({ replay: script('unknown', { out: { type: 'control_request', request_id: 'a', request: { subtype: 'elicitation' } } }, { in: { type: 'control_response' } },
    { out: { type: 'something_new', message: null } }, { out: { type: 'assistant' } }, { out: { type: 'user' } }, { out: { type: 'stream_event' } },
    // The end of another message
    { out: { type: 'result', is_error: true, user_message_uuids: ['x'] } }, result) })
  assert.equal((await own.ask('#x')).code, 'done')
  assert.equal(rows('heard.jsonl').at(-1).response.subtype, 'error')
})
test('a message a hook of the user refuses is no answer', async () => {
  const own = chat({ replay: script('hook', { out: { type: 'result', is_error: false, num_turns: 0, result: 'blocked', user_message_uuids: ['u'] } }) })
  assert.equal((await own.ask('#x')).code, 'failed')
})

// ---- Attachments and long outputs

test('attachments go along as image, document and path, and a slash is only text', async () => {
  writeFileSync(join(home + '.png'), Buffer.from('\x89PNG\r\n\x1A\nrest', 'latin1'))
  writeFileSync(join(home + '.txt'), 'Inhalt')
  const own = chat()
  await own.ask('/compact #anhang', { files: [{ kind: 'image', name: 'bild.png', path: home + '.png' }, { kind: 'text', name: 'a.txt', path: home + '.txt' }, { kind: 'path', name: 'notiz.txt', path: 'notiz.txt' }] })
  const { message, client_composed } = rows('heard.jsonl').find(m => m.type === 'user')
  assert.equal(client_composed, true)
  assert.deepEqual(message.content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('\x89PNG\r\n\x1A\nrest', 'latin1').toString('base64') } },
    { type: 'document', title: 'a.txt', source: { type: 'text', media_type: 'text/plain', data: 'Inhalt' } },
    { type: 'text', text: '/compact #anhang\nAttached file: notiz.txt' }])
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

// ---- Ends

test('the first attempt fails, the next one goes on in the same conversation', async () => {
  for (const [word, code] of [['#kontingent', 'limit'], ['#guthaben', 'credit'], ['#modell', 'model'], ['#ueberlast', 'busy'], ['#offline', 'offline'], ['#zulang', 'input']]) {
    const own = chat()
    const end = await own.ask(word)
    assert.equal(end.code, code)
    if (code === 'limit') assert.ok(end.until > Date.now())
    assert.equal((await own.ask(word)).code, 'done', word)
  }
})
test('without a login it ends with "login" and tells the next check', async () => {
  const own = chat()
  assert.equal((await own.ask('#anmeldung')).code, 'login')
  assert.deepEqual([(await own.agent.check()).state, (await own.agent.check()).account], ['login', null])
  rmSync(join(home, 'fake', 'signed-out'))
  // Only somebody who has just signed in makes it look again at once.
  assert.equal((await own.agent.check(2000)).state, 'login')
  assert.equal((await own.agent.check(0)).state, 'ready')
  assert.equal((await own.ask('#text')).code, 'done')
})
test('does not wait for minutes when the login is refused again and again', { timeout: 20_000 }, async () => {
  const retry = { out: { type: 'system', subtype: 'api_retry', error_status: 401, error: 'authentication_failed' } }
  const own = chat({ replay: script('login', retry, retry, { in: { type: 'control_request', request_id: 'stop' } },
    { out: { type: 'result', is_error: true, terminal_reason: 'aborted_streaming', user_message_uuids: ['u'] } }) })
  const start = Date.now()
  assert.equal((await own.ask('#x')).code, 'login')
  assert.ok(Date.now() - start < 8000)
  assert.deepEqual(own.all('slow'), [])
})
test('a crash in the middle and a conversation that is gone', async () => {
  const own = chat({ on: yes })
  assert.equal((await own.ask('#absturz')).code, 'failed')
  assert.equal((await own.ask('#erinnern')).code, 'done')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #absturz #erinnern')
  assert.equal((await chat({ session: { id: randomUUID(), started: true } }).ask('#text')).code, 'lost')
  assert.equal((await own.ask('#verloren')).code, 'lost')
})
test('a missing program, an old one and a missing folder', async () => {
  const state = value => ({ check: async () => value, refused() {}, program: 'nichts' })
  assert.equal((await chat({ state: state('login') }).ask('#x')).code, 'login')
  assert.equal((await chat({ state: state('old') }).ask('#x')).code, 'old')
  assert.equal((await chat({ state: state('missing') }).ask('#x')).code, 'failed')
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
  assert.equal(starts().length, 1)
  own.say('#lang')
  const pid = Number(await until(() => existsSync(join(home, 'fake', 'child.pid')) && kept('child.pid')))
  assert.ok(alive(pid))
  await own.stop()
  assert.ok(!alive(pid))
  assert.deepEqual([(await own.end()).code, own.all('step').at(-1).state], ['stopped', 'failed'])
  await own.ask('#erinnern')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #langsam #text #lang #erinnern')
  assert.equal(starts().at(-1).at(-2), '--resume')
})
test('stopping while it starts, twice and without a run', { timeout: 60_000 }, async () => {
  const own = chat()
  await own.stop()
  own.say('#text')
  await Promise.all([own.stop(), own.stop()])
  assert.equal((await own.end()).code, 'stopped')
  own.say('#text')
  await until(() => existsSync(join(home, 'fake', 'starts.jsonl')))
  await own.stop()
  assert.equal((await own.end()).code, 'stopped')
  assert.equal((await own.ask('#text')).code, 'done')
})
test('a program that does not answer to stopping is ended', { timeout: 60_000 }, async () => {
  const own = chat({ replay: script('deaf', { out: { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } } } }, { in: { type: 'never' } }) })
  own.say('#x')
  await until(() => own.find('text'))
  const start = Date.now()
  await own.stop()
  assert.equal((await own.end()).code, 'stopped')
  assert.ok(Date.now() - start < 6000)
})
test('closing in the middle ends everything without a word, and the chat can go on', { timeout: 60_000 }, async () => {
  const own = chat()
  own.say('#lang')
  const pid = Number(await until(() => existsSync(join(home, 'fake', 'child.pid')) && kept('child.pid')))
  await own.close()
  assert.ok(!alive(pid))
  assert.equal(own.all('end').length, 0)
  assert.equal((await own.ask('#erinnern')).code, 'done')
  assert.equal(own.all('text').at(-1).text, 'Bisher: #lang #erinnern')
})

test('recordings carry no trace of a computer or a person', () => {
  const place = fileURLToPath(new URL('../test/records/', import.meta.url))
  for (const name of readdirSync(place)) {
    const text = readFileSync(join(place, name), 'utf8')
    assert.doesNotMatch(text, /[A-Z]:\\\\Users|\/Users\/|AppData|sk-ant|@[a-z]+\.[a-z]|[0-9a-f]{8}-[0-9a-f]{4}-/i, name)
  }
})
