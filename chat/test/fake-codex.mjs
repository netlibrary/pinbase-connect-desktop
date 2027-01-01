import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * A program that speaks the protocol of "codex app-server", but only does what words in the message ask for, see PLAN.md.
 * What it asks before depends on the level, like with the real one. Commands that the rules of the user allow never ask.
 * It keeps everything in the folder fake-codex in CODEX_HOME:
 *   <thread>.json   a conversation it can resume, with the words that have already failed once
 *   starts.jsonl    every start with its arguments and its process
 *   heard.jsonl     everything it was told
 *   child.pid       the process #lang has started
 *   signed-out      exists while nobody is signed in, "login" removes it
 *   servers.json    the settings of other servers, instead of its own
 *   no-writes       exists if it is too old to know the mode "writes" for tools
 * With --replay <file> as its first arguments it plays back a recording from chat/test/records instead.
 */
const args = process.argv.slice(2)
const recording = args[0] === '--replay' ? args.splice(0, 2)[1] : undefined
if (!process.env.CODEX_HOME) {
  console.error('CODEX_HOME is missing')
  process.exit(2)
}
const home = join(process.env.CODEX_HOME, 'fake-codex'), folder = process.cwd()
mkdirSync(home, { recursive: true })
const signedOut = join(home, 'signed-out')
const say = message => process.stdout.write(JSON.stringify(message) + '\n')
const textIn = path => existsSync(path) ? readFileSync(path, 'utf8') : ''
const note = (file, value) => appendFileSync(join(home, file), JSON.stringify(value) + '\n')
const hear = (take, over) => createInterface({ input: process.stdin }).on('close', over).on('line', line => {
  const message = JSON.parse(line)
  note('heard.jsonl', message)
  take(message)
})

if (args[0] === '--version') console.log('codex-cli 0.180.0')
else if (args[0] === 'login') rmSync(signedOut, { force: true })
else {
  note('starts.jsonl', { args, folder, pid: process.pid })
  if (recording) replay(recording)
  else converse()
}

/** Plays the recorded lines and waits where the recording waited for a message. */
function replay(file) {
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)), escaped = text => JSON.stringify(text).slice(1, -1)
  const play = () => {
    while (rows.length && !rows[0].in) {
      const { out, exit } = rows.shift()
      if (exit !== undefined) process.exit(exit)
      say(JSON.parse(JSON.stringify(out).split('{folder}').join(escaped(folder)).split('{home}').join(escaped(process.env.CODEX_HOME))))
    }
  }
  play()
  hear(({ id, method }) => {
    // Requests are numbered like in the recording. An answer has no method.
    if (!rows.length || id !== rows[0].in.id || method !== rows[0].in.method) return
    rows.shift()
    play()
  }, () => process.exit(0))
}

/** A unified diff with everything from the first to the last line that differs, and up to three lines around it */
function passage(old, content) {
  const rows = text => text.split('\n').slice(0, text.endsWith('\n') ? -1 : undefined), before = rows(old), after = rows(content)
  let start = 0, end = 0
  while (start < before.length && before[start] === after[start]) start++
  while (end < Math.min(before.length, after.length) - start && before.at(-1 - end) === after.at(-1 - end)) end++
  const first = Math.max(0, start - 3), last = Math.max(0, end - 3)
  const lines = (sign, list) => list.map(line => sign + line + '\n').join('')
  return `@@ -${first + 1},${before.length - last - first} +${first + 1},${after.length - last - first} @@\n` + lines(' ', before.slice(first, start)) +
    lines('-', before.slice(start, before.length - end)) + lines('+', after.slice(start, after.length - end)) + lines(' ', before.slice(before.length - end, before.length - last))
}

function converse() {
  const questions = new Map()
  let thread, memory, careful, run, count = 0
  const fileOf = id => join(home, id + '.json')
  const save = () => writeFileSync(fileOf(thread), JSON.stringify(memory))

  const tell = (method, params) => say({ method, params: { threadId: thread, turnId: run.id, ...params } })
  const begin = item => tell('item/started', { item })
  const finish = item => tell('item/completed', { item })
  const over = (own, status, error) => {
    if (own.over) return
    own.over = true
    say({ method: 'turn/completed', params: { threadId: thread, turn: { id: own.id, status, error: error ?? null } } })
  }
  const failure = (message, codexErrorInfo, more = {}) => {
    if (run.over) return
    tell('error', { willRetry: false, error: { message, codexErrorInfo, ...more } })
    over(run, 'failed', { message, codexErrorInfo })
  }
  const retry = async (httpStatusCode = null) => {
    for (let attempt = 1; attempt <= 2 && !run.over; attempt++) {
      tell('error', { willRetry: true, error: { message: `Reconnecting... ${attempt}/2`, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode } } } })
      await delay(300)
    }
  }
  const asked = (method, params) => new Promise(done => {
    const id = count++
    questions.set(id, done)
    say({ id, method, params: { threadId: thread, turnId: run.id, ...params } })
  })

  async function answer(text, pause = 0) {
    const id = 'msg_' + randomUUID()
    begin({ type: 'agentMessage', id, text: '' })
    for (const delta of text.match(/[\s\S]{1,16}/g)) {
      if (run.over) return
      tell('item/agentMessage/delta', { itemId: id, delta })
      if (pause) await delay(pause)
    }
    finish({ type: 'agentMessage', id, text })
  }

  const inFolder = () => readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => entry.name)
  const allowed = line => textIn(join(process.env.CODEX_HOME, 'rules', 'default.rules')).split('\n').some(rule => rule.trim().startsWith(`prefix_rule(pattern=["${line.split(' ')[0]}"]`))
  /** Runs a command */
  async function command(line, { action = { type: 'unknown', command: line }, output = '', reason, exitCode = 0 }) {
    const item = { type: 'commandExecution', id: 'call_' + randomUUID(), command: `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command '${line}'`, cwd: folder,
      status: 'inProgress', commandActions: [action], aggregatedOutput: null, exitCode: null }
    begin(item)
    if (careful && !allowed(line)) {
      const { decision } = await asked('item/commandExecution/requestApproval', { itemId: item.id, kind: 'command', command: item.command, cwd: folder, reason: reason ?? null, commandActions: item.commandActions })
      if (run.over) return
      if (decision !== 'accept') return finish({ ...item, status: 'declined', exitCode: -1 })
    }
    await delay(20)
    finish({ ...item, status: exitCode ? 'failed' : 'completed', aggregatedOutput: output, exitCode })
  }
  /** Writes files as [name, content] */
  async function patch(...files) {
    const changes = files.map(([name, content]) => {
      const path = resolve(folder, name), old = existsSync(path) ? readFileSync(path, 'utf8') : null
      return old === null ? { path, kind: { type: 'add' }, diff: content }
        : { path, kind: { type: 'update', move_path: null }, diff: passage(old, content) }
    })
    const item = { type: 'fileChange', id: 'call_' + randomUUID(), status: 'inProgress', changes }
    begin(item)
    if (careful) {
      const { decision } = await asked('item/fileChange/requestApproval', { itemId: item.id, reason: null, grantRoot: null })
      if (run.over) return
      if (decision !== 'accept') return finish({ ...item, status: 'declined' })
    }
    changes.forEach(({ path }, i) => writeFileSync(path, files[i][1]))
    finish({ ...item, status: 'completed' })
  }

  const actions = {
    async '#lesen'() {
      for (const name of inFolder().slice(0, 2)) {
        await command('Get-Content ' + name, { action: { type: 'read', command: 'Get-Content ' + name, name, path: join(folder, name) }, output: readFileSync(join(folder, name), 'utf8') })
      }
    },
    /** Gives the first line of the first text file a new end. */
    async '#aendern'() {
      const name = inFolder().find(name => /\.(?:txt|md)$/.test(name))
      if (!name) return patch(['neu.txt', 'Neue Zeile\n'])
      const old = readFileSync(join(folder, name), 'utf8'), end = old.indexOf('\n')
      return patch([name, old.slice(0, end) + ' (neu)' + old.slice(end)])
    },
    '#zwei': () => Promise.all([patch(['eins.txt', 'Eins\n']), patch(['zwei.txt', 'Zwei\n'])]),
    '#aussen': () => patch(['../aussen.txt', 'Draußen\n']),
    '#schluessel': () => patch(['.env', 'GEHEIM=1\n']),
    '#programm': () => command('npm test', { reason: 'Tests ausführen', output: 'eins\nzwei\ndrei\nvier\nfünf\n' }),
    '#fehlprogramm': () => command('npm run kaputt', { reason: 'Bricht ab', output: 'kaputt\n', exitCode: 3 }),
    '#viel': () => command('npm run viel', { reason: 'Schreibt viele Zeilen', output: Array.from({ length: 100_000 }, (_, i) => 'Zeile ' + (i + 1)).join('\n') }),
    async '#werkzeug'() {
      const item = { type: 'mcpToolCall', id: 'call_' + randomUUID(), server: 'kalender', tool: 'termine', status: 'inProgress', arguments: { tag: 'Montag' }, result: null }
      begin(item)
      const { action } = await asked('mcpServer/elicitation/request', { serverName: 'kalender', mode: 'form', message: 'Allow?',
        _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'termine', tool_params: item.arguments } })
      if (run.over) return
      finish(action === 'accept' ? { ...item, status: 'completed', result: { content: [{ type: 'text', text: 'Montag frei' }] } } : { ...item, status: 'failed' })
    },
    async '#lang'() {
      const line = 'npm run watch'
      begin({ type: 'commandExecution', id: 'call_lang', command: `pwsh.exe -Command '${line}'`, cwd: folder, status: 'inProgress', commandActions: [{ type: 'unknown', command: line }] })
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
      writeFileSync(join(home, 'child.pid'), String(child.pid))
      await new Promise(done => { run.stop = done })
    },
    '#langsam': () => answer('Ein Wort folgt. '.repeat(20), 100),
    async '#abriss'() {
      begin({ type: 'agentMessage', id: 'msg_1', text: '' })
      tell('item/agentMessage/delta', { itemId: 'msg_1', delta: 'Halber Anf' })
      await retry()
    },
    async '#boese'() {
      await answer('<script>alert(1)</script> **fett** \u202Etxt.exe [Link](javascript:alert(2)) <img src=x onerror=alert(3)>')
      await patch(['bild\u202Etxt.html', '<script>alert(4)</script>\n'])
      await command('echo \u202E"<b>harmlos</b>"', { reason: '<img src=x onerror=alert(5)>', output: '<script>alert(6)</script>\n\u001B[31mrot\u001B[0m\n' })
    },
    async '#absturz'() {
      begin({ type: 'agentMessage', id: 'msg_1', text: '' })
      tell('item/agentMessage/delta', { itemId: 'msg_1', delta: 'Gleich ist Schl' })
      await delay(20)
      process.exit(1)
    }
  }
  /** Each of these fails only the first time in a conversation, so another attempt succeeds. */
  const failures = {
    async '#anmeldung'() {
      await retry(401)
      writeFileSync(signedOut, '')
      failure('unexpected status 401 Unauthorized', { httpConnectionFailed: { httpStatusCode: 401 } })
    },
    '#kontingent'() {
      say({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 7200 }, secondary: { usedPercent: 40, resetsAt: 9_999_999_999 } } } })
      failure('You’ve hit your usage limit.', 'usageLimitExceeded')
    },
    '#guthaben': () => failure('Spend limit reached', 'apiKeySpendLimitExceeded'),
    '#modell': () => failure('No such model', 'modelNotFound'),
    async '#ueberlast'() {
      await retry()
      failure('We’re currently experiencing high demand.', 'internalServerError')
    },
    async '#offline'() {
      await retry()
      failure('stream disconnected before completion: error sending request', 'other')
    },
    '#zulang': () => failure('Codex ran out of room in the model\'s context window.', 'contextWindowExceeded')
  }

  const wordsOf = input => [...input.filter(part => part.type === 'text').map(part => part.text).join('\n').matchAll(/#[a-z]+/g)].map(match => match[0])
  async function turn(input) {
    const own = run, words = wordsOf(input)
    say({ method: 'turn/started', params: { threadId: thread, turn: { id: own.id, status: 'inProgress' } } })
    begin({ type: 'userMessage', id: 'user_' + own.id })
    memory.said.push(...words)
    const bad = words.find(word => failures[word] && !memory.failed.includes(word))
    if (bad) memory.failed.push(bad)
    save()
    finish({ type: 'userMessage', id: 'user_' + own.id })
    if (bad) return failures[bad]()
    for (const word of words) {
      if (own.over) return
      await actions[word]?.()
    }
    if (own.over) return
    if (words.includes('#anhang')) await answer('Bekommen: ' + input.map(part => part.type).join(', '))
    else if (words.includes('#erinnern')) await answer('Bisher: ' + memory.said.join(' '))
    else if (!words.includes('#langsam')) await answer('Fertig.')
    over(own, 'completed')
  }

  /** What the program answers to a request, or {error} */
  const requests = {
    initialize: () => ({ codexHome: process.env.CODEX_HOME }),
    'account/read': () => ({ requiresOpenaiAuth: true, account: existsSync(signedOut) ? null : { type: 'chatgpt', email: 'nobody@example.com', planType: 'plus' } }),
    'config/read': () => ({ config: { mcp_servers: JSON.parse(textIn(join(home, 'servers.json')) || '{"kalender":{"command":"kalender"}}'), developer_instructions: null } }),
    'thread/start': params => open(randomUUID(), { said: [], failed: [] }, params),
    'thread/resume': params => existsSync(fileOf(params.threadId)) ? open(params.threadId, JSON.parse(readFileSync(fileOf(params.threadId), 'utf8')), params)
      : { error: { code: -32600, message: 'no rollout found for thread id ' + params.threadId } },
    'turn/start'({ input }) {
      if (wordsOf(input).includes('#verloren')) {
        rmSync(fileOf(thread), { force: true })
        return { error: { code: -32600, message: 'thread not found: ' + thread } }
      }
      run = { id: randomUUID() }
      setImmediate(turn, input)
      return { turn: { id: run.id, status: 'inProgress' } }
    },
    'turn/steer'({ expectedTurnId, input }) {
      if (run?.id !== expectedTurnId || run.over) return { error: { code: -32600, message: 'no active turn to steer' } }
      memory.said.push(...input.map(part => part.text))
      save()
      return { turnId: run.id }
    },
    'turn/interrupt'() {
      for (const id of questions.keys()) say({ method: 'serverRequest/resolved', params: { threadId: thread, requestId: id } })
      over(run, 'interrupted')
      // Whoever waits for an answer goes on and finds the run over.
      for (const done of questions.values()) done({})
      questions.clear()
      run.stop?.()
      return {}
    },
    'thread/backgroundTerminals/clean': () => ({})
  }
  function open(id, known, { cwd, approvalPolicy, config }) {
    if (existsSync(join(home, 'no-writes')) && JSON.stringify(config).includes('"writes"')) {
      return { error: { code: -32600, message: 'failed to load configuration: unknown variant `writes`, expected one of `auto`, `prompt`, `approve`' } }
    }
    ;[thread, memory, careful] = [id, known, approvalPolicy === 'untrusted']
    return { thread: { id }, cwd }
  }
  hear(({ id, method, params, result }) => {
    if (!method) {
      const done = questions.get(id)
      questions.delete(id)
      say({ method: 'serverRequest/resolved', params: { threadId: thread, requestId: id } })
      // The model takes a moment for what comes next.
      return setTimeout(() => done?.(result ?? {}), 20)
    }
    if (id === undefined) return
    const answer = requests[method]?.(params) ?? { error: { code: -32600, message: 'unknown: ' + method } }
    say(answer.error ? { id, error: answer.error } : { id, result: answer })
  }, () => process.exit(0))
}
