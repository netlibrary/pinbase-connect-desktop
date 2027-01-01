import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { normalize, resolve } from 'node:path'
import { projectRules, userOnly } from '../../claude-run.mjs'
import { claudeReadiness } from '../../connect.mjs'
import { limits } from '../limits.mjs'
import { brief, changeFrom, changeOf, stampOf, textOf } from './changes.mjs'
import { agentNotes } from './notes.mjs'
import { cleanText, outputOf, shorten, startProgram } from './process.mjs'

const reading = ['Read', 'Glob', 'Grep']
const changing = ['Edit', 'Write', 'NotebookEdit']
const running = ['Bash', 'PowerShell']
const kinds = Object.fromEntries([['Read', 'read'], ['Glob', 'search'], ['Grep', 'search'], ['WebFetch', 'web'], ['WebSearch', 'web'],
  ...changing.map(name => [name, 'change']), ...running.map(name => [name, 'program'])])
// The window has no view for the first three. The others would work beyond the run or elsewhere.
const unavailable = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode',
  'CronCreate', 'ScheduleWakeup', 'EnterWorktree', 'Workflow', 'SendMessage', 'ListAgents', 'Monitor']

const refusal = 'The user did not allow this. Do not try to reach the same in another way.'
const stale = 'The file has changed in the meantime. Read it again, then ask again.'
const tooLong = 'This is too long to show it to the user, so nobody was asked. Do it in smaller steps.'

/**
 * How Claude Code is started. Changes and commands are asked about in every case, whatever the user has allowed for the
 * terminal. With read nobody is asked, a question means no there.
 */
export function claudeArguments({ read, rules, drawings, session, resume }) {
  const permissions = { ask: [...rules.ask, ...changing, ...running], deny: rules.deny }
  return ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...userOnly,
    ...(read ? ['--permission-mode', 'dontAsk', '--tools', reading.join(','), '--strict-mcp-config']
      : ['--permission-mode', 'default', '--permission-prompt-tool', 'stdio']),
    '--settings', JSON.stringify({ permissions }), '--append-system-prompt', agentNotes({ read, drawings }),
    '--disallowedTools', unavailable.join(','), resume ? '--resume' : '--session-id', session]
}

const accounts = { 'claude.ai': 'plan', api_key: 'key', api_key_helper: 'key', third_party: 'key' }
/** Whether Claude Code can work without the key of this PC and who pays for it then: "plan", "key" or null if nobody knows */
function claudeAccount(program) {
  let account = null
  const ask = () => claudeReadiness({ ...(program ? { find: () => program } : {}), async say(found, args) {
    const [exe, ...first] = [found].flat()
    const { error, out } = await new Promise(done => execFile(exe, [...first, ...args], { cwd: homedir(), windowsHide: true, timeout: 20_000 },
      (error, out) => done({ error, out: String(out ?? '') })))
    if (args[0] === 'auth') {
      // The answer can name the user. Only the kind of the account leaves this function.
      try { account = accounts[JSON.parse(out).authMethod] ?? null } catch { account = null }
    }
    return { code: error ? error.code : 0, out }
  } })
  let state = ask()
  return {
    get program() { return state.program },
    get account() { return account },
    /** 0 forgets everything before, also that a run was refused: The user has just signed in. */
    check(age) {
      if (age === 0) state = ask()
      return state.check(age)
    },
    refused: () => state.refused(),
    /** A running Claude Code works with a key from its own settings, whatever the status says */
    usesKey() { account = 'key' }
  }
}

/** Type of an image by its content */
function imageType(data) {
  const start = data.toString('latin1', 0, 12)
  return start.startsWith('\x89PNG') ? 'image/png' : start.startsWith('\xFF\xD8') ? 'image/jpeg' : start.startsWith('GIF8') ? 'image/gif'
    : 'image/webp'
}
async function messageOf(folder, text, files) {
  const blocks = [], lines = [text]
  for (const { kind, name, path } of files) {
    const file = resolve(folder, path)
    if (kind === 'image') {
      const data = await readFile(file)
      blocks.push({ type: 'image', source: { type: 'base64', media_type: imageType(data), data: data.toString('base64') } })
    } else if (kind === 'text') {
      blocks.push({ type: 'document', title: name, source: { type: 'text', media_type: 'text/plain', data: await readFile(file, 'utf8') } })
    } else lines.push('Attached file: ' + path)
  }
  const words = lines.filter(Boolean).join('\n')
  return [...blocks, ...(words ? [{ type: 'text', text: words }] : [])]
}

const readable = input => JSON.stringify(input, null, 2)
const nameOf = name => name.replace(/^mcp__(.+?)__(.+)$/, '$2 ($1)')

/** A path as Claude Code understands it: ~ is the home folder and on Windows /c/ a drive. */
function placeOf(folder, path) {
  const written = String(path ?? '').replace(/^~(?=$|[\\/])/, () => homedir())
  return resolve(folder, process.platform === 'win32' ? written.replace(/^\/([a-z])(?=$|\/)/i, '$1:/') : written)
}

/** What a call of a tool is for the user */
function stepOf(name, input, folder) {
  const kind = kinds[name] ?? 'other'
  const file = input.file_path ?? input.notebook_path
  if (kind === 'read' || kind === 'change') {
    const path = placeOf(folder, file)
    return { kind, path, ...(kind === 'change' ? { change: name === 'Write' && !existsSync(path) ? 'add' : 'edit' } : {}) }
  }
  if (kind === 'program') return { kind, target: String(input.command ?? ''), ...(input.description ? { label: String(input.description) } : {}) }
  if (kind === 'other') return { kind, label: nameOf(name) }
  return { kind, target: String(input.pattern ?? input.url ?? input.query ?? '') }
}

/** The change a tool asks for, compared with the file as it is now */
function plannedChange(name, input, path) {
  const before = textOf(path)
  if (name === 'Write') return changeOf(path, before, input.content)
  if (name === 'NotebookEdit') {
    let source = ''
    try { source = [JSON.parse(before).cells.find(cell => cell.id === input.cell_id).source].flat().join('') } catch { /* Shown as new. */ }
    return changeOf(path, input.edit_mode === 'insert' ? '' : source, input.edit_mode === 'delete' ? '' : input.new_source)
  }
  const [text, from, to] = [before ?? '', input.old_string, input.new_string].map(part => String(part ?? '').replaceAll('\r\n', '\n'))
  if (!from && before === null) return changeOf(path, null, to)
  if (!text.includes(from)) return changeOf(path, from, to)
  return changeOf(path, text, input.replace_all ? text.split(from).join(to) : text.replace(from, () => to))
}

const wordsOf = block => cleanText([block.content ?? []].flat().map(part => typeof part === 'string' ? part : part?.text ?? '').join('\n'))
  .replace(/<\/?tool_use_error>/g, '')

/** What a command has printed, shortened with short(text). Claude Code keeps long outputs in a file and shows only their start. */
function printed(result, short) {
  const all = result.persistedOutputPath && outputOf(result.persistedOutputPath)
  if (all?.text) {
    const { text, cut } = short(cleanText(all.text))
    return { text, cut: (cut ?? 0) + all.missing }
  }
  // Claude Code itself adds the last line.
  const errors = (result.stderr ?? '').replace(/\n?Shell cwd was reset to .*$/, '')
  return short(cleanText([result.stdout, errors].filter(Boolean).join('\n')))
}

/**
 * What a finished step adds: numbers for its line and the details behind it. hide() takes the keys out, which has to happen before
 * anything is shortened: nobody would recognize a key that was cut.
 */
function outcomeOf(name, step, input, block, result, hide) {
  const failed = !!block.is_error, short = (text, ...most) => shorten(hide(text), ...most)
  if (step.kind === 'program') {
    const { text, cut } = typeof result?.stdout === 'string' ? printed(result, short) : short(wordsOf(block))
    return { detail: { command: input.command, output: text, ...(cut ? { cut } : {}) } }
  }
  if (step.kind === 'change' && !failed) {
    const change = result?.type === 'create' ? changeOf(step.path, null, result.content)
      : name === 'NotebookEdit' ? changeOf(step.path, result?.edit_mode === 'insert' ? '' : result?.old_source ?? '', result?.edit_mode === 'delete' ? '' : result?.new_source ?? '')
        : changeFrom(step.path, result?.structuredPatch ?? [])
    return { change: change.kind, added: change.added, removed: change.removed, detail: { changes: [brief(hide(change))] } }
  }
  if (step.kind === 'read' && !failed) {
    // Images and documents have no text to show.
    if (typeof result?.file?.content !== 'string') return {}
    return { detail: short(cleanText(result.file.content), limits.read, 0) }
  }
  // What a sub agent reports is meant for Claude. Its steps are visible on their own.
  const answer = name === 'Agent' ? '' : wordsOf(block)
  const text = step.kind === 'other' || step.kind === 'web' ? [readable(input), answer].filter(Boolean).join('\n\n') : answer
  return text ? { detail: short(text, limits.outHead + limits.outTail, 0) } : {}
}

/**
 * Takes the keys out of what goes to the window and into the history, because a command can print them. hide(event) returns the event
 * without them. piece(text) is for a text that grows: [what can be shown, the end that could be the beginning of a key].
 */
function keyFilter(key) {
  const values = Object.values(key).map(value => value.trim()).filter(value => value.length >= 8)
  const clean = text => values.reduce((text, value) => text.replaceAll(value, '•••'), text)
  const hide = value => typeof value === 'string' ? clean(value) : Array.isArray(value) ? value.map(hide)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([name, own]) => [name, hide(own)])) : value
  return {
    hide: event => values.length ? hide(event) : event,
    piece(text) {
      const shown = clean(text)
      let end = 0
      for (const value of values) for (let n = Math.min(value.length - 1, shown.length); n > end; n--) if (shown.endsWith(value.slice(0, n))) end = n
      return [shown.slice(0, shown.length - end), shown.slice(shown.length - end)]
    }
  }
}

// Claude Code reports these with different codes.
const keyProblem = /ANTHROPIC_(?:API_KEY|AUTH_TOKEN)|Invalid API key|disabled API key/
/** Why a run has ended, as {code, until?} */
function reasonOf(result, turn) {
  // A hook of the user can refuse the message. Then there is no reason and no answer.
  if (!result.is_error) return { code: result.num_turns === 0 && !result.terminal_reason ? 'failed' : 'done' }
  const words = [result.result, ...(result.errors ?? [])].join(' ')
  const { error, key } = turn, status = result.api_error_status
  if (/^aborted/.test(result.terminal_reason)) return { code: 'stopped' }
  if (words.includes('No conversation found')) return { code: 'lost' }
  if (turn.until) return { code: 'limit', until: turn.until }
  if (error === 'authentication_failed' || status === 401 || words.includes('Not logged in')) return { code: key ? 'key' : 'login' }
  if (key && keyProblem.test(words)) return { code: 'key' }
  if (error === 'billing_error' || /credit balance/i.test(words)) return { code: 'credit' }
  if (result.terminal_reason === 'prompt_too_long') return { code: 'input' }
  if (error === 'model_not_found') return { code: 'model' }
  if (status === 529 || status === 429 || error === 'overloaded') return { code: 'busy' }
  if (result.terminal_reason === 'api_error' && !status) return { code: 'offline' }
  return { code: 'failed' }
}

/**
 * Claude Code as an agent for chats. program and state replace the installed one, lang chooses the page with the installation.
 * key holds the variables with a key of this PC. Claude Code always uses one it is given, so it only gets it for a message with key: true.
 */
export function claudeAgent({ program, state = claudeAccount(program), starter, lang = 'en', key = {} } = {}) {
  const installed = () => program ?? state.program
  return {
    hasKey: Object.keys(key).length > 0,
    /** Says nothing about the key: With it nobody has to be signed in. */
    async check(age) {
      const now = await state.check(age)
      const [exe, ...first] = [installed() ?? []].flat()
      return { state: now, account: now === 'ready' ? state.account : null, guide: `https://code.claude.com/docs/${lang === 'de' ? 'de' : 'en'}/setup`,
        ...(now === 'login' ? { login: { exe, args: [...first, 'auth', 'login'] } } : {}) }
    },
    open: options => openChat({ ...options, state, installed, starter, key })
  }
}

function openChat({ folder, session, emit, state, installed, starter, key }) {
  const keys = keyFilter(key)
  let known = session?.started ? session.id : undefined
  // live is the running program, turn the current run, gone the end of the program before.
  let live, turn, gone = Promise.resolve(), texts = 0

  const tell = (now, event) => emit({ ...keys.hide(event), run: now.run })

  function finish(now, code, more) {
    if (now.done) return
    settle(now)
    for (const id of now.asks.keys()) withdraw(now, id)
    for (const [id, step] of now.steps) report(now, id, step, step.refused ? 'declined' : 'failed')
    if (now.slow) tell(now, { type: 'slow', code: null })
    tell(now, { type: 'end', code, ...more })
    now.over()
  }
  /** Claude Code no longer waits for the answer. Its step did not take place. */
  function withdraw(now, id) {
    const step = now.steps.get(now.asks.get(id)?.step)
    if (step) step.refused = true
    if (now.asks.delete(id)) tell(now, { type: 'asked', id })
  }
  /** From here on nothing belongs to this run any more */
  function settle(now) {
    now.done = true
    if (turn === now) turn = undefined
    clearTimeout(now.patience)
    clearTimeout(now.signIn)
  }

  /** Ends the program and everything it has started */
  function drop() {
    const old = live
    live = undefined
    return gone = old ? old.kill() : gone
  }
  /**
   * Stops the current run. Claude Code ends its command itself and stays, so the next message starts at once. If the run
   * has started programs, everything goes: one of them may have left something running that Claude Code does not know.
   */
  function halt(now, code) {
    if (now.halt) return now.ended
    now.halt = code
    if (!now.sent) finish(now, code)
    else {
      live.ask({ subtype: 'interrupt', cancel_queued: true })
      now.patience = setTimeout(() => halted(now, true), 3000)
    }
    return now.ended
  }
  async function halted(now, late) {
    clearTimeout(now.patience)
    if (late || now.programs) await drop()
    finish(now, now.halt)
  }

  function launch({ read, rules, drawings, setup, withKey }) {
    const replies = new Map()
    const self = { setup, strict: rules.ask.some(rule => /^(\*|Edit|Write|MultiEdit|NotebookEdit)/.test(rule)), session: known ?? randomUUID() }
    const program = startProgram({
      program: installed(), starter, cwd: folder,
      args: claudeArguments({ read, rules, drawings, session: self.session, resume: !!known }),
      // Without it a command could go on after the run.
      env: { ...process.env, ...(withKey ? key : {}), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' },
      read(message) {
        if (message.type === 'control_response') replies.get(message.response?.request_id)?.()
        else if (live === self) hear(message)
      },
      failed(message) { if (live === self && message.type === 'control_request') misunderstood(message) },
      ended() {
        clearTimeout(patience)
        if (live !== self) return
        live = undefined
        if (turn?.live === self) finish(turn, turn.halt ?? 'failed')
      }
    })
    self.say = program.say
    self.kill = program.kill
    self.end = program.end
    self.ask = request => new Promise(done => {
      const id = randomUUID()
      replies.set(id, () => { replies.delete(id); done() })
      program.say({ type: 'control_request', request_id: id, request })
    })
    self.answer = (request_id, response) => program.say({ type: 'control_response', response: { subtype: 'success', request_id, response } })
    const patience = setTimeout(program.kill, 20_000)
    self.ready = self.ask({ subtype: 'initialize' }).then(() => clearTimeout(patience))
    return self
  }

  async function begin(now, { text, files = [], rights, drawings, key: withKey = false }) {
    if (!await stat(folder).then(found => found.isDirectory(), () => false)) return finish(now, 'folder')
    const read = rights === 'read', rules = await projectRules(folder), content = await messageOf(folder, text, files)
    if (now.done) return
    now.key = withKey
    if (withKey && !Object.keys(key).length) return finish(now, 'key')
    const setup = JSON.stringify([read, rules, drawings, withKey])
    if (live && live.setup !== setup) {
      gone = live.end()
      live = undefined
    }
    if (!live) {
      await gone
      if (now.done) return
      const ready = await state.check()
      if (now.done) return
      if (ready !== 'ready' && !(withKey && ready === 'login')) return finish(now, ['login', 'old'].includes(ready) ? ready : 'failed')
      live = launch({ read, rules, drawings, setup, withKey })
    }
    now.live = live
    await live.ready
    if (now.done) return
    now.sent = randomUUID()
    // client_composed: a message that starts with a slash is text here, not a command.
    live.say({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: now.sent, client_composed: true })
  }

  function hear(message) {
    if (message.type === 'control_request') return question(message)
    if (!turn) return
    const own = !message.parent_tool_use_id
    switch (message.type) {
      case 'system': return system(message)
      case 'control_cancel_request': return withdraw(turn, message.request_id)
      case 'rate_limit_event':
        if (message.rate_limit_info?.status === 'rejected') turn.until = message.rate_limit_info.resetsAt * 1000 || undefined
        return
      case 'stream_event': return own && piece(message.event)
      case 'assistant': return said(message, own)
      case 'user': return heard(message)
      case 'result': {
        const { user_message_uuids: about } = message
        if (about && turn.sent && !about.includes(turn.sent)) return
        if (turn.halt) return void halted(turn)
        const { code, ...more } = reasonOf(message, turn)
        if (code === 'login') state.refused()
        return finish(turn, code, more)
      }
    }
  }
  function system(message) {
    if (message.subtype === 'init') {
      if (!turn.key && message.apiKeySource && message.apiKeySource !== 'none') state.usesKey?.()
      if (known) return
      known = live.session
      tell(turn, { type: 'session', id: known, started: true })
    } else if (message.subtype === 'permission_denied') {
      const step = turn.steps.get(message.tool_use_id)
      if (step) step.refused = true
    } else if (message.subtype === 'api_retry') {
      startOver()
      if (message.error === 'authentication_failed') {
        // Claude Code would try for minutes. It gets the time to renew its login once.
        const now = turn
        now.signIn ??= setTimeout(() => {
          if (!now.key) state.refused()
          void halt(now, now.key ? 'key' : 'login')
        }, 5000)
      } else pace(message.error_status ? 'busy' : 'offline')
    }
  }
  function pace(code) {
    if (turn.slow === code) return
    turn.slow = code
    tell(turn, { type: 'slow', code })
  }
  /** The answer breaks off and begins again */
  function startOver() {
    if (!turn.text?.filled) return
    Object.assign(turn.text, { filled: false, rest: '' })
    tell(turn, { type: 'text', id: turn.text.id, text: '' })
  }
  const openText = () => turn.text ??= { id: 'text-' + ++texts, filled: false, rest: '' }

  function piece(event) {
    if (event?.type === 'message_start') {
      startOver()
      if (turn.slow) pace(null)
      clearTimeout(turn.signIn)
      turn.signIn = undefined
    } else if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      const text = openText()
      text.filled = true
      const [add, rest] = keys.piece(text.rest + event.delta.text)
      text.rest = rest
      if (add) tell(turn, { type: 'text', id: text.id, add })
    }
  }
  function said({ message, error }, own) {
    // Claude Code writes its own notes in the place of an answer. Only their reason counts.
    if (message?.model === '<synthetic>') {
      if (error) turn.error = error
      return
    }
    for (const block of message?.content ?? []) {
      if (block.type === 'tool_use') beginStep(block.id, block.name, block.input ?? {})
      else if (own && block.type === 'text' && (block.text || turn.text)) {
        tell(turn, { type: 'text', id: openText().id, text: block.text })
        turn.text = undefined
      }
    }
  }

  function beginStep(id, name, input) {
    if (turn.steps.has(id)) return turn.steps.get(id)
    const step = { ...stepOf(name, input, folder), name, input, at: Date.now() }
    turn.steps.set(id, step)
    if (step.kind === 'program') turn.programs = true
    report(turn, id, step, 'running')
    return step
  }
  function report(now, id, { kind, label, path, target, change, at }, state, more) {
    if (state !== 'running') now.steps.delete(id)
    tell(now, { type: 'step', id, kind, ...(label ? { label } : {}), ...(path ? { path } : {}), ...(target ? { target } : {}), ...(change ? { change } : {}),
      state, ...(state === 'running' ? {} : { ms: Date.now() - at }), ...more })
  }
  function heard(message) {
    const blocks = [message.message?.content ?? []].flat().filter(block => block?.type === 'tool_result')
    for (const block of blocks) {
      const step = turn.steps.get(block.tool_use_id)
      if (!step) continue
      report(turn, block.tool_use_id, step, !block.is_error ? 'done' : step.refused ? 'declined' : 'failed',
        outcomeOf(step.name, step, step.input, block, blocks.length === 1 ? message.tool_use_result : undefined, keys.hide))
    }
  }

  /** A question nobody could read gets a No, because Claude Code waits for an answer. */
  function misunderstood({ request_id: id, request }) {
    const step = turn?.steps.get(request?.tool_use_id)
    if (step) step.refused = true
    if (id) live.answer(id, { behavior: 'deny', message: refusal })
    else if (turn) void halt(turn, 'failed')
  }
  function question({ request_id: id, request = {} }) {
    if (request.subtype !== 'can_use_tool') {
      return live.say({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'not supported' } })
    }
    const now = turn, { tool_name: name, input = {} } = request
    if (!now || now.halt) return live.answer(id, { behavior: 'deny', message: refusal })
    const stepId = request.tool_use_id ?? id
    const step = beginStep(stepId, name, input), asked = stepOf(name, input, folder)
    // The step began with the words of Claude. What the question names is what really happens.
    const other = asked.path !== step.path || asked.target !== step.target
    Object.assign(step, asked, { input })
    if (other) report(now, stepId, step, 'running')
    const ask = { step: stepId, input }
    const event = { type: 'ask', id, step: stepId, simple: false }
    if (step.kind === 'change') {
      const change = plannedChange(name, input, step.path), file = String(input.file_path ?? input.notebook_path ?? '')
      ask.path = step.path
      ask.stamp = stampOf(step.path)
      ask.detail = { changes: [brief(keys.hide(change))] }
      Object.assign(event, { kind: 'file', changes: [change],
        // Only a question that comes from our own rule is harmless. See the measurements for what else can stand here.
        simple: request.decision_reason_type === undefined && request.matched_ask_rule?.source === 'flagSettings' && !live.strict
          && resolve(file) === normalize(file) })
    } else if (step.kind === 'program') {
      ask.detail = { command: input.command }
      Object.assign(event, { kind: 'program', command: input.command, ...(step.label ? { label: step.label } : {}) })
    } else if (reading.includes(name)) {
      Object.assign(event, { kind: 'read', path: placeOf(folder, input.file_path ?? input.path ?? request.blocked_path) })
    } else {
      ask.detail = { text: readable(input) }
      Object.assign(event, { kind: 'other', label: step.label ?? name, detail: ask.detail.text })
    }
    now.asks.set(id, ask)
    tell(now, event)
  }
  function refuse(now, id, ask, message) {
    live.answer(id, { behavior: 'deny', message })
    const step = now.steps.get(ask.step)
    if (step) report(now, ask.step, step, 'declined', ask.detail && { detail: ask.detail })
  }

  return {
    send(message) {
      const now = turn = { run: message.run, steps: new Map(), asks: new Map() }
      now.ended = new Promise(resolve => { now.over = resolve })
      begin(now, message).catch(() => finish(now, 'failed'))
    },
    answer(id, { yes, text, long }) {
      const now = turn, ask = now?.asks.get(id)
      if (!ask || now.halt) return false
      now.asks.delete(id)
      if (!yes) {
        refuse(now, id, ask, long ? tooLong : text ? 'The user did not allow this and says: ' + text : refusal)
        return !!text
      }
      if (ask.path && stampOf(ask.path) !== ask.stamp) {
        refuse(now, id, ask, stale)
        tell(now, { type: 'note', code: 'stale' })
        return false
      }
      const step = now.steps.get(ask.step)
      if (step) step.at = Date.now()
      // The rules Claude Code suggests along with a question would outlast this chat and stay in the project folder.
      live.answer(id, { behavior: 'allow', updatedInput: ask.input })
      return false
    },
    async stop() { if (turn) await halt(turn, 'stopped') },
    async close() {
      const now = turn
      if (now) {
        settle(now)
        now.over()
        if (now.programs) return drop()
        if (now.sent) live?.ask({ subtype: 'interrupt', cancel_queued: true })
      }
      if (live) gone = live.end()
      live = undefined
      await gone
    }
  }
}
