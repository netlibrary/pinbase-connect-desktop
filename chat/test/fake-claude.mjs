import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * A program that speaks the protocol of Claude Code, but only does what words in the message ask for, see PLAN.md.
 * It keeps everything in CLAUDE_CONFIG_DIR, like the real one:
 *   fake/<session>.json  a conversation it can resume, with the words that have already failed once
 *   fake/starts.jsonl    every start with its arguments and the names of the keys it was given
 *   fake/heard.jsonl     everything it was told
 *   fake/child.pid       the process #lang has started
 *   fake/signed-out      exists while nobody is signed in, "auth login" removes it
 * With a key in the environment it works without a sign-in, like the real one. It only ever says a key that starts with "sk-erfunden-".
 * With --replay <file> as its first arguments it plays back a recording from chat/test/records instead.
 */
const args = process.argv.slice(2)
const recording = args[0] === '--replay' ? args.splice(0, 2)[1] : undefined
if (!process.env.CLAUDE_CONFIG_DIR) {
  console.error('CLAUDE_CONFIG_DIR is missing')
  process.exit(2)
}
const home = join(process.env.CLAUDE_CONFIG_DIR, 'fake'), folder = process.cwd()
mkdirSync(home, { recursive: true })
const signedOut = join(home, 'signed-out')
const say = message => process.stdout.write(JSON.stringify(message) + '\n')
const note = (file, value) => appendFileSync(join(home, file), JSON.stringify(value) + '\n')
const keys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].filter(name => process.env[name])
const after = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined

if (args[0] === '--version') console.log('2.1.330 (Claude Code)')
else if (args[0] === 'auth') {
  if (args[1] === 'login') rmSync(signedOut, { force: true })
  else {
    const loggedIn = !existsSync(signedOut)
    console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', email: 'nobody@example.com' }))
    process.exitCode = loggedIn ? 0 : 1
  }
} else {
  note('starts.jsonl', { args, folder, keys, background: process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS })
  if (recording) replay(recording)
  else converse()
}

/** Plays the recorded lines and waits where the recording waited for a message. */
function replay(file) {
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  const session = after('--session-id') ?? after('--resume')
  // Values of the recording that are different this time
  const now = new Map([['{session}', session], ['{folder}', JSON.stringify(folder).slice(1, -1)]])
  const play = () => {
    while (rows.length && !rows[0].in) {
      const { out, exit } = rows.shift()
      if (exit !== undefined) process.exit(exit)
      say(JSON.parse([...now].reduce((text, [from, to]) => text.split(from).join(to), JSON.stringify(out))))
    }
  }
  play()
  createInterface({ input: process.stdin }).on('line', line => {
    const message = JSON.parse(line), expected = rows[0]?.in
    note('heard.jsonl', message)
    if (message.type !== expected?.type) return
    const id = message => message.request_id ?? message.uuid
    // Only as a whole value, an id can be as short as one letter.
    if (id(expected)) now.set(JSON.stringify(id(expected)), JSON.stringify(id(message)))
    rows.shift()
    play()
  }).on('close', () => process.exit(0))
}

function converse() {
  const session = after('--resume') ?? after('--session-id'), file = join(home, session + '.json')
  const known = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  if (after('--resume') && !known) {
    say({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: session, errors: ['No conversation found with session ID: ' + session] })
    process.exitCode = 1
    return
  }
  if (after('--session-id') && known) {
    console.error('Session ID is already in use')
    process.exitCode = 1
    return
  }
  const memory = known ?? { said: [], failed: [] }
  const save = () => writeFileSync(file, JSON.stringify(memory))
  const readOnly = args.includes('dontAsk')
  const questions = new Map()
  let run

  const event = value => say({ type: 'stream_event', event: value, parent_tool_use_id: null, session_id: session })
  const started = id => event({ type: 'message_start', message: { id, role: 'assistant', content: [] } })
  const piece = text => event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  const assistant = (block, more = {}) => say({ type: 'assistant', message: { role: 'assistant', model: 'claude-fake', content: [block] }, parent_tool_use_id: null, session_id: session, ...more })
  const result = values => say({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, terminal_reason: 'completed', api_error_status: null,
    session_id: session, permission_denials: [], user_message_uuids: [run.uuid], ...values })
  const retry = async (error, error_status) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (run.stopped) return
      say({ type: 'system', subtype: 'api_retry', attempt, max_retries: 2, retry_delay_ms: 300, error_status, error, session_id: session })
      await delay(300)
    }
  }
  const failure = (error, words, values) => {
    if (run.stopped) return
    say({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: words }] }, parent_tool_use_id: null, error, session_id: session })
    result({ is_error: true, terminal_reason: 'api_error', result: words, ...values })
  }

  async function answer(text, pause = 0) {
    started('msg_' + randomUUID())
    for (const part of text.match(/[\s\S]{1,16}/g)) {
      if (run.stopped) return
      piece(part)
      if (pause) await delay(pause)
    }
    assistant({ type: 'text', text })
  }
  const call = (name, input, parent) => {
    const id = 'toolu_' + randomUUID()
    assistant({ type: 'tool_use', id, name, input }, parent ? { parent_tool_use_id: parent } : {})
    return id
  }
  const returned = (id, content, value, { failed = false, parent = null } = {}) => say({ type: 'user', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content, is_error: failed }] }, parent_tool_use_id: parent, session_id: session, tool_use_result: value })
  const allowed = (id, tool_name, input, more) => new Promise(done => {
    const request_id = randomUUID()
    questions.set(request_id, response => {
      const yes = response?.behavior === 'allow'
      if (!yes) returned(id, response?.message ?? 'No', 'Error: ' + response?.message, { failed: true })
      done(yes)
    })
    say({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name, display_name: tool_name.split('__').at(-1), input, tool_use_id: id, ...more } })
  })
  const ownRule = tool_name => ({ matched_ask_rule: { source: 'flagSettings', tool_name } })
  const forProgram = { decision_reason_type: 'rule', decision_reason_rule_source: 'flagSettings' }

  const inFolder = () => readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => entry.name)
  async function read(name, parent) {
    const file_path = resolve(folder, name), id = call('Read', { file_path }, parent)
    const content = readFileSync(file_path, 'utf8')
    await delay(20)
    returned(id, content, { type: 'text', file: { filePath: file_path, content, numLines: content.split('\n').length, startLine: 1 } }, { parent })
  }
  /** written is the path as Claude writes it, the question names the resolved one like the real program. */
  async function write(path, content, more = ownRule('Write'), written) {
    const file_path = resolve(folder, path), input = { file_path, content }, id = call('Write', { ...input, file_path: written ?? file_path })
    if (!await allowed(id, 'Write', input, more)) return
    const before = existsSync(file_path) ? readFileSync(file_path, 'utf8') : null
    writeFileSync(file_path, content)
    returned(id, 'File created', { type: before === null ? 'create' : 'update', filePath: file_path, content, originalFile: before,
      structuredPatch: before === null ? [] : [{ oldStart: 1, newStart: 1, lines: [...before.trimEnd().split('\n').map(l => '-' + l), ...content.trimEnd().split('\n').map(l => '+' + l)] }] })
  }
  /** Gives the first line of the first text file a new end. */
  async function edit() {
    const name = inFolder().find(name => /\.(?:txt|md)$/.test(name))
    if (!name) return write('neu.txt', 'Neue Zeile\n')
    const file_path = resolve(folder, name), old = readFileSync(file_path, 'utf8'), line = old.split('\n')[0]
    const input = { file_path, old_string: line, new_string: line + ' (neu)', replace_all: false }, id = call('Edit', input)
    if (!await allowed(id, 'Edit', input, ownRule('Edit'))) return
    writeFileSync(file_path, old.replace(line, () => input.new_string))
    returned(id, 'The file has been updated.', { filePath: file_path, structuredPatch: [{ oldStart: 1, newStart: 1,
      lines: ['-' + line, '+' + input.new_string, ...old.split('\n').slice(1, 4).filter(Boolean).map(l => ' ' + l)] }] })
  }
  async function program(command, description, stdout, more = {}) {
    const input = { command, description }, id = call('Bash', input)
    if (!await allowed(id, 'Bash', input, forProgram)) return
    await delay(50)
    returned(id, stdout, { stdout, stderr: '', interrupted: false, ...more })
  }

  const actions = {
    '#lesen': async () => { for (const name of inFolder().slice(0, 2)) await read(name) },
    '#aendern': edit,
    '#zwei': () => Promise.all([write('eins.txt', 'Eins\n'), write('zwei.txt', 'Zwei\n')]),
    '#aussen': () => write('../aussen.txt', 'Draußen\n', { ...ownRule('Write'), decision_reason_type: 'workingDir', decision_reason: 'Path is outside allowed working directories' }),
    '#persoenlich': () => write('../persoenlich.txt', 'x\n', ownRule('Write'), '~/persoenlich.txt'),
    '#laufwerk': () => write('laufwerk.txt', 'x\n', ownRule('Write'), '/' + folder[0].toLowerCase() + folder.slice(2).replaceAll('\\', '/') + '/laufwerk.txt'),
    '#programm': () => program('npm test', 'Tests ausführen', 'eins\nzwei\ndrei\nvier\nfünf\n'),
    async '#umgebung'() {
      const key = [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_AUTH_TOKEN].find(value => value?.startsWith('sk-erfunden-')) ?? 'nichts'
      await program('set ' + key, 'Zeigt die Umgebung', 'KEY=' + key + '\n')
      await answer('In der Umgebung steht ' + key + ' und sonst nichts.', 20)
    },
    /** Prints the first file, once as it is and once from a file with the whole output. */
    async '#ausgeben'() {
      const persistedOutputPath = join(folder, inFolder()[0]), all = readFileSync(persistedOutputPath, 'utf8')
      await program('type datei', 'Gibt eine Datei aus', all)
      await program('type datei', 'Gibt eine Datei aus', all.slice(0, 100), { persistedOutputPath })
    },
    '#viel': () => {
      const all = Array.from({ length: 100_000 }, (_, i) => 'Zeile ' + (i + 1)).join('\n'), persistedOutputPath = join(home, 'output.txt')
      writeFileSync(persistedOutputPath, all)
      return program('npm run viel', 'Schreibt viele Zeilen', all.slice(0, 30_000), { persistedOutputPath })
    },
    async '#werkzeug'() {
      const input = { tag: 'Montag' }, id = call('mcp__kalender__termine', input)
      const yes = await allowed(id, 'mcp__kalender__termine', input, { permission_suggestions: [{ type: 'addRules',
        rules: [{ toolName: 'mcp__kalender__termine' }], behavior: 'allow', destination: 'localSettings' }] })
      if (yes) returned(id, [{ type: 'text', text: 'Montag frei' }], [{ type: 'text', text: 'Montag frei' }])
    },
    async '#unteragent'() {
      const id = call('Agent', { description: 'Sieht nach', prompt: 'Lies die Dateien.' })
      for (const name of inFolder().slice(0, 1)) await read(name, id)
      returned(id, [{ type: 'text', text: 'Bericht für Claude' }], {})
    },
    async '#lang'() {
      const id = call('Bash', { command: 'npm run watch', description: 'Läuft bis zum Anhalten' })
      run.child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
      writeFileSync(join(home, 'child.pid'), String(run.child.pid))
      await new Promise(done => { run.stop = done })
      returned(id, 'This call was stopped while running.', 'Error: stopped', { failed: true })
    },
    '#langsam': () => answer('Ein Wort folgt. '.repeat(20), 100),
    async '#abriss'() {
      started('msg_1')
      piece('Halber Anf')
      await retry('unknown', null)
    },
    async '#boese'() {
      await answer('<script>alert(1)</script> **fett** \u202Etxt.exe [Link](javascript:alert(2)) <img src=x onerror=alert(3)>')
      await write('bild\u202Etxt.html', '<script>alert(4)</script>\n')
      await program('echo \u202E"<b>harmlos</b>"', '<img src=x onerror=alert(5)>', '<script>alert(6)</script>\n\u001B[31mrot\u001B[0m\n')
    },
    async '#absturz'() {
      started('msg_1')
      piece('Gleich ist Schl')
      await delay(20)
      process.exit(1)
    }
  }
  /** Each of these fails only the first time in a conversation, so another attempt succeeds. */
  const failures = {
    async '#anmeldung'() {
      await retry('authentication_failed', 401)
      writeFileSync(signedOut, '')
      failure('authentication_failed', 'Failed to authenticate. API Error: 401', { api_error_status: 401 })
    },
    async '#abgelehnt'() {
      await retry('authentication_failed', 401)
      failure('authentication_failed', 'Invalid API key · Fix external API key', { api_error_status: 401 })
    },
    '#gesperrt': () => failure('invalid_request', 'Your ANTHROPIC_API_KEY belongs to a disabled organization · Update or unset the environment variable', { api_error_status: 400 }),
    '#kontingent'() {
      say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 7200, rateLimitType: 'five_hour' } })
      failure('rate_limit', "You've hit your 5-hour limit", { api_error_status: 429 })
    },
    '#guthaben': () => failure('billing_error', 'Credit balance is too low', { api_error_status: 400 }),
    '#modell': () => failure('model_not_found', "There's an issue with the selected model", { api_error_status: 404 }),
    async '#ueberlast'() {
      await retry('overloaded', 529)
      failure('server_error', 'API Error: 529 Overloaded', { api_error_status: 529 })
    },
    async '#offline'() {
      await retry('unknown', null)
      failure('server_error', 'API Error: Connection dropped', { api_error_status: null })
    },
    '#zulang': () => failure('invalid_request', 'Prompt is too long', { api_error_status: 400, terminal_reason: 'prompt_too_long' }),
    '#verloren'() {
      rmSync(file, { force: true })
      say({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: session, errors: ['No conversation found with session ID: ' + session] })
      process.exit(1)
    }
  }

  async function turn(message) {
    const own = run = { uuid: message.uuid }
    const blocks = [message.message.content].flat().map(block => typeof block === 'string' ? { type: 'text', text: block } : block)
    const words = [...blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').matchAll(/#[a-z]+/g)].map(match => match[0])
    say({ type: 'system', subtype: 'init', cwd: folder, session_id: session, tools: [], mcp_servers: [], model: 'claude-fake',
      apiKeySource: keys.includes('ANTHROPIC_API_KEY') ? 'ANTHROPIC_API_KEY' : 'none' })
    memory.said.push(...words)
    const bad = words.find(word => failures[word] && !memory.failed.includes(word))
    if (bad) memory.failed.push(bad)
    save()
    if (existsSync(signedOut) && !keys.length) {
      return failure('authentication_failed', 'Not logged in · Please run /login', {})
    }
    if (bad) return failures[bad]()
    for (const word of words) {
      if (own.stopped) return
      const reads = ['#lesen', '#langsam', '#abriss', '#absturz', '#unteragent'].includes(word)
      if (actions[word] && (!readOnly || reads)) await actions[word]()
    }
    if (own.stopped) return
    if (words.includes('#anhang')) await answer('Bekommen: ' + blocks.map(block => block.type).join(', '))
    else if (words.includes('#erinnern')) await answer('Bisher: ' + memory.said.join(' '))
    else if (!words.includes('#langsam')) await answer(readOnly ? 'Fertig, nur gelesen.' : 'Fertig.')
    if (!own.stopped) result({})
  }
  function interrupt() {
    const own = run
    if (!own || own.stopped) return
    own.stopped = true
    own.child?.kill()
    own.stop?.()
    for (const id of questions.keys()) say({ type: 'control_cancel_request', request_id: id })
    questions.clear()
    result({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', result: undefined, errors: [] })
  }

  let last = Promise.resolve()
  createInterface({ input: process.stdin }).on('line', line => {
    const message = JSON.parse(line)
    note('heard.jsonl', message)
    if (message.type === 'control_request') {
      say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } })
      if (message.request.subtype === 'interrupt') interrupt()
    } else if (message.type === 'control_response') {
      const { request_id, response } = message.response, done = questions.get(request_id)
      questions.delete(request_id)
      done?.(response)
    } else if (message.type === 'user') last = last.then(() => turn(message))
  }).on('close', () => { interrupt(); process.exit(0) })
}
