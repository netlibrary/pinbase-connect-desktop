import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { findCodex, sameFolder } from '../../codex-client.mjs'
import { readiness } from '../../connect.mjs'
import { limits } from '../limits.mjs'
import { brief, changeFrom, changeOf, stampOf, textOf } from './changes.mjs'
import { agentNotes } from './notes.mjs'
import { cleanText, shorten, startProgram } from './process.mjs'

const refusal = 'The user did not allow this. Do not try to reach the same in another way.'
const stale = 'The file has changed in the meantime. Read it again, then ask again.'
const tooLong = 'This is too long to show it to the user, so nobody was asked. Do it in smaller steps.'

/**
 * How Codex is started. Without the last argument it would take servers, hooks and rules out of the project folder, and
 * note in the settings of the user that the folder is trusted. It looks a folder up in lower case. The folders above count as
 * well, because one of them can be the project for Codex.
 */
export function codexArguments(folder) {
  const names = new Set()
  for (let at = folder; ; at = dirname(at)) {
    for (const name of [at, at.toLowerCase(), at.replace(/[A-Z]/g, letter => letter.toLowerCase())]) names.add(name)
    if (at === dirname(at)) break
  }
  const projects = [...names].map(name => JSON.stringify(name) + '={trust_level="untrusted"}').join(',')
  return ['app-server', '--listen', 'stdio://', '-c', `projects={${projects}}`]
}
/**
 * Codex asks before every command and every change, and the core answers. Its protection for Windows does not count here: While the
 * user has it set up there, commands delete files anywhere without a question, and no switch turns it off. Any other sandbox would
 * use it, or leave entries in the access rights of the folder.
 */
const careful = { sandbox: 'danger-full-access', approvalPolicy: 'untrusted', approvalsReviewer: 'user' }
/** These only work here. As arguments of the program they get lost as soon as a conversation has settings of its own. */
const features = {
  // What is written into a program that is already running would come without a question, so none of them gets a terminal.
  unified_exec_tty: false,
  // Other agents and goals would go on after the run.
  multi_agent: false, multi_agent_v2: false, goals: false,
  // It would look at pictures anywhere without a question.
  view_image: false
}

/**
 * Starts Codex and signs on. hear(message) gets everything it says or asks on its own. ready resolves with
 * {home, signedIn, account}.
 */
function connect({ program, starter, cwd, hear, failed, ended = () => {} }) {
  const waiting = new Map()
  let count = 0, over = false, late = false
  const server = startProgram({ program, starter, cwd, env: process.env, args: codexArguments(cwd), failed,
    read(message) {
      if (message.method) return hear(message)
      const answer = waiting.get(message.id)
      waiting.delete(message.id)
      answer?.(message)
    },
    ended() {
      over = true
      clearTimeout(patience)
      for (const answer of waiting.values()) answer({ error: { message: 'ended' } })
      ended()
    }
  })
  const call = (method, params) => new Promise((done, fail) => {
    if (over) throw Error('ended')
    waiting.set(++count, ({ result, error }) => error ? fail(Error(error.message)) : done(result))
    server.say({ id: count, method, params })
  })
  const patience = setTimeout(() => {
    late = true
    void server.kill()
  }, 20_000)
  const ready = (async () => {
    const { codexHome: home } = await call('initialize', { clientInfo: { name: 'pinbase_local', title: 'Pinbase', version: '1' },
      capabilities: { experimentalApi: true } }).catch(error => { throw Error(error.message === 'ended' && !late ? 'start' : error.message) })
    server.say({ method: 'initialized' })
    // The answer names the user. Only the kind of the account leaves this function.
    const { account, requiresOpenaiAuth } = await call('account/read', { refreshToken: false })
    clearTimeout(patience)
    return { home, signedIn: !requiresOpenaiAuth || !!account, account: account ? account.type === 'chatgpt' ? 'plan' : 'key' : null }
  })()
  return { ...server, call, ready }
}

/** Whether Codex can work and who pays for it */
function codexAccount({ program, starter }) {
  let account = null
  const ask = () => readiness({ find: async () => program ?? findCodex(10_000), absent: error => error.message === 'codex_missing' ? 'missing' : 'failed',
    async look(found) {
      let server
      try {
        server = connect({ program: found, starter, cwd: homedir(), hear() {} })
        const now = await server.ready
        account = now.account
        return now.signedIn ? 'ready' : 'login'
      } catch (error) { return error.message === 'start' ? 'old' : 'failed' } finally { void server?.end() }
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
    refused: () => state.refused(state.program)
  }
}

/**
 * Whether the user has rules of his own for commands. What they allow runs without a question, whatever Pinbase sets. Codex
 * writes one when somebody allows a command for good in a terminal.
 */
async function hasOwnRules(home) {
  const folder = join(home, 'rules')
  const names = await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  for (const name of names.filter(name => name.endsWith('.rules'))) {
    if (/^\s*[^\s#]/m.test(await readFile(join(folder, name), 'utf8'))) return true
  }
  return false
}

/** The servers that do not have a permission for good: With "writes" everything asks that does not call itself reading. */
const asking = (servers, mode) => Object.fromEntries(Object.entries(servers).filter(([, server]) => [undefined, null, 'auto'].includes(server.default_tools_approval_mode))
  .map(([name]) => [name, { default_tools_approval_mode: mode }]))
/** Whether the user has allowed tools for good */
const hasOwnTools = servers => Object.values(servers).some(server =>
  [server.default_tools_approval_mode, ...Object.values(server.tools ?? {}).map(tool => tool?.approval_mode)].includes('approve'))

const words = text => ({ type: 'text', text, text_elements: [] })
async function inputOf(folder, text, files) {
  const lines = [text], more = []
  for (const { kind, name, path } of files) {
    const file = resolve(folder, path)
    if (kind === 'image') more.push({ type: 'localImage', path: file })
    else if (kind === 'text') more.push(words(`Attached file "${name}":\n${await readFile(file, 'utf8')}`))
    else lines.push('Attached file: ' + path)
  }
  const own = lines.filter(Boolean).join('\n')
  return [...(own ? [words(own)] : []), ...more]
}

const readable = input => JSON.stringify(input, null, 2)
const toolName = (tool, server) => `${tool} (${server})`

/** A command without the shell Codex puts around it */
function bare(command) {
  const [, rest] = /^(?:"[^"]*[\\/]|\S*[\\/])?(?:pwsh|powershell|bash|sh|zsh|cmd)(?:\.exe)?"?\s+(?:-NoProfile\s+)?(?:-Command|-l?c|\/c)\s+(.+)$/is.exec(command) ?? []
  return rest === undefined ? command : (/^'([^']*)'$/.exec(rest) ?? /^"([^"]*)"$/.exec(rest))?.[1] ?? rest
}
/** What a command does. The actions of Codex can leave something out, so they only count if they are the whole command. */
function commandOf({ command, commandActions, cwd }) {
  const words = bare(String(command)), actions = commandActions ?? []
  let rest = words
  for (const action of actions) rest = rest.replace(action.command, () => '')
  const whole = actions.length > 0 && /^(?:\s|;|&&)*$/.test(rest), only = (...types) => whole && actions.every(({ type }) => types.includes(type))
  if (only('read')) {
    const paths = [...new Set(actions.map(({ path }) => resolve(String(cwd), path)))]
    return paths.length === 1 ? { kind: 'read', words, path: paths[0] } : { kind: 'read', words, target: actions.map(({ name }) => name).join(', ') }
  }
  return { kind: only('search', 'listFiles', 'read') ? 'search' : 'program', words, target: words }
}

/** The passages of a unified diff, see changeFrom() */
function passagesOf(diff) {
  const passages = []
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    const [, oldStart, newStart] = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line) ?? []
    if (oldStart) passages.push({ oldStart: Number(oldStart), newStart: Number(newStart), lines: [] })
    else passages.at(-1)?.lines.push(line || ' ')
  }
  return passages
}
/** One file Codex wants to change or has changed */
function fileChange({ path, kind, diff }) {
  if (kind.type === 'delete') return changeOf(path, diff, null)
  // Codex also calls it "add" when it replaces a file.
  if (kind.type === 'add') return changeOf(path, textOf(path), diff)
  const change = changeFrom(path, passagesOf(diff))
  return kind.move_path ? { ...change, kind: 'move', to: kind.move_path } : change
}

/** codexErrorInfo is a word, or {word: {httpStatusCode}}. */
const httpOf = error => Object.values(Object(error?.codexErrorInfo))[0]?.httpStatusCode
/** Why a run has ended, as {code, until?} */
function reasonOf({ status, error }, until) {
  if (status === 'completed') return { code: 'done' }
  if (status === 'interrupted') return { code: 'stopped' }
  const info = error?.codexErrorInfo, reason = typeof info === 'string' ? info : Object.keys(info ?? {})[0] ?? 'other', http = httpOf(error)
  if (reason === 'usageLimitExceeded') return { code: 'limit', ...(until ? { until } : {}) }
  if (reason.endsWith('SpendLimitExceeded')) return { code: 'credit' }
  if (reason === 'contextWindowExceeded') return { code: 'input' }
  if (reason === 'modelNotFound') return { code: 'model' }
  if (reason === 'unauthorized' || http === 401) return { code: 'login' }
  if (['internalServerError', 'serverOverloaded', 'rateLimitExceeded', 'flexUnavailable'].includes(reason) || http === 429 || http >= 500) return { code: 'busy' }
  // After its last attempt Codex tells only in the text that it was the connection.
  if (/^(httpConnection|responseStream|responseTooMany)/.test(reason) ? !http : /^stream disconnected/.test(error?.message)) return { code: 'offline' }
  return { code: 'failed' }
}

const decision = yes => ({ decision: yes ? 'accept' : 'decline' })
const replies = {
  'item/commandExecution/requestApproval': decision,
  'item/fileChange/requestApproval': decision,
  'mcpServer/elicitation/request': yes => ({ action: yes ? 'accept' : 'decline', content: yes ? {} : null, _meta: null })
}

/** Codex as an agent for chats. program and state replace the installed one. */
export function codexAgent({ program, starter, state = codexAccount({ program, starter }) } = {}) {
  return {
    // It reads with commands, and nothing tells for sure that one of them only reads.
    reads: false,
    async check(age) {
      const now = await state.check(age)
      const [exe, ...first] = [state.program ?? []].flat()
      return { state: now, account: now === 'ready' ? state.account : null,
        guide: 'https://learn.chatgpt.com/docs/codex/cli', ...(now === 'login' ? { login: { exe, args: [...first, 'login'] } } : {}) }
    },
    open: options => openChat({ ...options, state, starter })
  }
}

function openChat({ folder, session, emit, state, starter }) {
  let known = session?.started ? session.id : undefined
  // live is the running program, turn the current run, gone the end of the program before.
  let live, turn, gone = Promise.resolve(), texts = 0

  const tell = (now, event) => emit({ ...event, run: now.run })

  function finish(now, code, more) {
    if (now.done) return
    settle(now)
    for (const id of now.asks.keys()) withdraw(now, id)
    for (const step of now.steps.values()) report(now, step, step.refused ? 'declined' : 'failed')
    if (now.slow) tell(now, { type: 'slow', code: null })
    tell(now, { type: 'end', code, ...more })
    now.over()
  }
  /** Codex no longer waits for the answer. */
  function withdraw(now, id) {
    const ask = now.asks.get(id)
    if (!now.asks.delete(id)) return
    refuse(ask.steps)
    tell(now, { type: 'asked', id })
  }
  const refuse = steps => { for (const step of steps) step.refused = true }
  /** From here on nothing belongs to this run any more */
  function settle(now) {
    now.done = true
    if (turn === now) turn = undefined
    clearTimeout(now.patience)
  }

  /** Ends the program and everything it has started */
  function drop() {
    const old = live
    live = undefined
    return gone = old ? old.kill() : gone
  }
  /**
   * Stops the current run. Codex stays for the next message. If the run has started programs, everything goes: Codex leaves
   * them running, and one of them may have started something Codex does not know.
   */
  function halt(now, code) {
    if (now.halt) return now.ended
    now.halt = code
    if (!now.sent) finish(now, code)
    else {
      interrupt(now)
      now.patience = setTimeout(() => halted(now, true), 3000)
    }
    return now.ended
  }
  /** Before Codex has begun there is nothing to interrupt. It says so with turn/started. */
  function interrupt(now) { if (now.id) live?.call('turn/interrupt', { threadId: live.thread, turnId: now.id }).catch(() => {}) }
  async function halted(now, late) {
    clearTimeout(now.patience)
    if (late || now.programs) await drop()
    finish(now, now.halt)
  }

  async function launch(now, drawings) {
    const self = { drawings }
    live = Object.assign(self, connect({
      program: state.program, starter, cwd: folder,
      hear(message) { if (live === self) hear(message) },
      // A question nobody could read gets a No, because Codex waits for an answer.
      failed({ id, method }) { if (live === self && method && id !== undefined) self.say(no(id, method)) },
      ended() {
        if (live !== self) return
        live = undefined
        if (turn?.live === self) finish(turn, turn.halt ?? 'failed')
      }
    }))
    now.live = self
    const { home, signedIn } = await self.ready
    // Without a login a run would never end.
    if (!signedIn) throw Error('login')
    const rules = await hasOwnRules(home)
    const { config } = await self.call('config/read', { cwd: folder })
    const params = { cwd: folder, ...careful, developerInstructions: [config.developer_instructions, agentNotes({ drawings })].filter(Boolean).join('\n\n') }
    const servers = config.mcp_servers ?? {}
    const open = mode => {
      const all = { ...params, config: { features, mcp_servers: asking(servers, mode) } }
      return known ? self.call('thread/resume', { threadId: known, excludeTurns: true, ...all }) : self.call('thread/start', all)
    }
    // An older Codex does not know "writes". With "prompt" every tool asks.
    const { thread, cwd } = await open('writes').catch(error => {
      if (!error.message.includes('`writes`')) throw error
      return open('prompt')
    })
    if (!sameFolder(cwd, folder)) throw Error('folder of the thread')
    self.thread = thread.id
    tell(now, { type: 'note', code: 'askRead', once: true })
    if (rules || hasOwnTools(servers)) tellRules(now)
  }

  async function begin(now, { text, files = [], rights, drawings }) {
    if (rights === 'read') return finish(now, 'failed')
    if (!await stat(folder).then(found => found.isDirectory(), () => false)) return finish(now, 'folder')
    const input = await inputOf(folder, text, files)
    if (now.done) return
    if (live && (live.drawings !== drawings || !live.thread)) {
      gone = live.end()
      live = undefined
    }
    now.live = live
    if (!live) {
      await gone
      if (now.done) return
      const ready = await state.check()
      if (now.done) return
      if (ready !== 'ready') return finish(now, ['login', 'old'].includes(ready) ? ready : 'failed')
      await launch(now, drawings)
      if (now.done) return
    }
    now.sent = true
    await live.call('turn/start', { threadId: live.thread, input })
  }
  /** A run that could not begin. What is left of the program is of no use. */
  function broken(now, { message }) {
    if (now.done) return
    if (!live?.thread) void drop()
    if (message === 'login') state.refused()
    finish(now, now.halt ?? (message === 'login' ? 'login' : /^no rollout found|^thread not found/.test(message) ? 'lost' : 'failed'))
  }

  function hear({ id, method, params }) {
    if (id !== undefined) return question(id, method, params)
    const now = turn
    if (!now) return
    if (method === 'account/rateLimits/updated') {
      const { primary, secondary } = params.rateLimits, full = [primary, secondary].filter(window => window?.usedPercent >= 100 && window.resetsAt)
      if (full.length) now.until = Math.max(...full.map(window => window.resetsAt)) * 1000
      return
    }
    if (!live.thread || params?.threadId !== live.thread) return
    if (method === 'turn/started') {
      now.id = params.turn.id
      if (now.halt) interrupt(now)
      return
    }
    if (!now.id || now.id !== (params.turnId ?? params.turn?.id)) return method === 'serverRequest/resolved' && withdraw(now, params.requestId)
    switch (method) {
      case 'item/started': return begun(now, params.item)
      case 'item/commandExecution/outputDelta': return ran(now, now.steps.get(params.itemId))
      case 'item/agentMessage/delta': return piece(now, params)
      case 'item/completed': return completed(now, params.item)
      case 'error':
        if (!params.willRetry) return
        startOver(now)
        return httpOf(params.error) === 401 ? undefined : pace(now, 'offline')
      case 'turn/completed': return void ending(now, params.turn)
    }
  }
  function pace(now, code) {
    if ((now.slow ?? null) === code) return
    now.slow = code
    tell(now, { type: 'slow', code })
  }

  /** Commands Codex has left running end before the run does. What they still report belongs to it. */
  async function ending(now, result) {
    now.ending = true
    if (now.halt) return halted(now)
    const { code, ...more } = reasonOf(result, now.until)
    if (now.programs) {
      let late
      const clean = live.call('thread/backgroundTerminals/clean', { threadId: live.thread }).then(() => new Promise(done => {
        now.quiet = done
        quiet(now)
      })).then(() => true, () => false)
      const cleaned = await Promise.race([clean, new Promise(done => { late = setTimeout(done, 3000, false) })])
      clearTimeout(late)
      if (now.done) return
      if (!cleaned) await drop()
    }
    if (code === 'login') state.refused()
    finish(now, now.halt ?? code, more)
  }
  function quiet(now) { if (![...now.steps.values()].some(step => step.command !== undefined)) now.quiet?.() }

  /** The answer breaks off and begins again in the same place */
  function startOver(now) {
    if (!now.text?.filled) return
    now.text.filled = false
    tell(now, { type: 'text', id: now.text.id, text: '' })
  }
  function piece(now, { itemId, delta }) {
    pace(now, null)
    if (now.text && now.text.item !== itemId) startOver(now)
    now.text ??= { id: 'text-' + ++texts }
    Object.assign(now.text, { item: itemId, filled: true })
    tell(now, { type: 'text', id: now.text.id, add: delta })
  }
  function said(now, text) {
    if (!text && !now.text) return
    tell(now, { type: 'text', id: now.text?.id ?? 'text-' + ++texts, text })
    now.text = undefined
  }

  function add(now, id, values) {
    const step = { id, at: Date.now(), ...values }
    now.steps.set(id, step)
    report(now, step, 'running')
    return step
  }
  function report(now, { id, kind, label, path, target, change, at }, state, more) {
    if (state !== 'running') now.steps.delete(id)
    tell(now, { type: 'step', id, kind, ...(label ? { label } : {}), ...(path ? { path } : {}), ...(target ? { target } : {}), ...(change ? { change } : {}),
      state, ...(state === 'running' ? {} : { ms: Date.now() - at }), ...more })
    if (now.quiet) quiet(now)
  }
  const fileSteps = (now, id) => [...now.steps.values()].filter(step => step.item === id && step.file)

  function begun(now, item) {
    pace(now, null)
    switch (item.type) {
      case 'commandExecution':
        now.programs = true
        return add(now, item.id, { ...commandOf(item), command: item.command })
      case 'fileChange':
        item.changes.forEach((file, i) => {
          const planned = fileChange(file), { path, kind } = planned
          // The state of the file belongs to what is shown, so both are taken at once.
          add(now, `${item.id}-${i}`, { kind: 'change', path, change: kind, item: item.id, file: planned,
            stamps: [path, planned.to].filter(Boolean).map(path => [path, stampOf(path)]) })
        })
        return
      case 'mcpToolCall': return add(now, item.id, { kind: 'other', label: toolName(item.tool, item.server), tool: item })
      case 'webSearch': return add(now, item.id, { kind: 'web', target: item.query })
      case 'imageView': return add(now, item.id, { kind: 'read', path: resolve(folder, item.path) })
    }
  }
  /** Something has happened. Without a question only the user can have allowed it, for example with a hook of his own. */
  function ran(now, step) { if (step && !step.asked) tellRules(now) }
  function tellRules(now) {
    if (!now.rules) tell(now, { type: 'note', code: 'ownRules', once: true })
    now.rules = true
  }
  function completed(now, item) {
    if (item.type === 'agentMessage') return said(now, item.text)
    if (item.type === 'userMessage') {
      // Only now the conversation is on the disk and can be resumed.
      if (known) return
      known = live.thread
      return tell(now, { type: 'session', id: known, started: true })
    }
    const outcome = step => item.status === 'declined' || (step.refused && item.status !== 'completed') ? 'declined'
      : item.status === 'failed' || item.exitCode ? 'failed' : 'done'
    if (item.type === 'fileChange') {
      for (const step of fileSteps(now, item.id)) {
        if (item.status === 'completed') ran(now, step)
        const { added, removed } = step.file, state = outcome(step)
        report(now, step, state, { ...(state === 'done' ? { added, removed } : {}), detail: { changes: [brief(step.file)] } })
      }
      return
    }
    const step = now.steps.get(item.id)
    if (!step) return
    if (item.type === 'commandExecution' && (item.status === 'completed' || item.exitCode > 0)) ran(now, step)
    if (item.type === 'webSearch') step.target = item.query || item.action?.url || step.target
    report(now, step, outcome(step), outcomeOf(step, item))
  }
  function outcomeOf(step, item) {
    if (item.type === 'commandExecution') {
      const output = cleanText(item.aggregatedOutput ?? '')
      if (step.kind === 'read') return { detail: shorten(output, limits.read, 0) }
      const { text, cut } = shorten(output)
      return { detail: step.kind === 'search' ? { text, ...(cut ? { cut } : {}) } : { command: item.command, output: text, ...(cut ? { cut } : {}) } }
    }
    if (item.type !== 'mcpToolCall') return {}
    const answer = (item.result?.content ?? []).map(part => part?.text ?? '').join('\n')
    return { detail: shorten([readable(item.arguments), cleanText(answer)].filter(Boolean).join('\n\n'), limits.outHead + limits.outTail, 0) }
  }

  /** The No to a question. For most of them there is no form, so Codex only hears that they do not work here. */
  const no = (id, method) => Object.hasOwn(replies, method) ? { id, result: replies[method](false) } : { id, error: { code: -32601, message: refusal } }

  function question(id, method, params) {
    const now = turn
    const mine = Object.hasOwn(replies, method) && now && !now.halt && !now.ending && now.id && params?.threadId === live.thread && params.turnId === now.id
    const ask = mine ? { 'item/commandExecution/requestApproval': aboutCommand, 'item/fileChange/requestApproval': aboutFiles,
      'mcpServer/elicitation/request': aboutTool }[method](now, params) : undefined
    if (!ask) return live.say(no(id, method))
    const { steps, ...event } = ask
    for (const step of steps) step.asked = true
    now.asks.set(id, { method, steps })
    tell(now, { type: 'ask', id, step: steps[0].id, simple: false, ...event })
  }
  /** What only the command itself tells can be allowed. Access to the network or to other folders has no question here. */
  function aboutCommand(now, { itemId, kind = 'command', command, cwd, reason, networkApprovalContext, additionalPermissions }) {
    const step = now.steps.get(itemId)
    if (kind !== 'command' || !command || networkApprovalContext || additionalPermissions || !step) {
      if (step) step.refused = true
      return
    }
    // Whatever the command seems to do, it does it as a program.
    if (step.kind !== 'program') {
      Object.assign(step, { kind: 'program', path: undefined, target: step.words })
      report(now, step, 'running')
    }
    return { kind: 'program', steps: [step], command: !cwd || sameFolder(cwd, folder) ? command : `${cwd}> ${command}`, ...(reason ? { label: reason } : {}) }
  }
  function aboutFiles(now, { itemId, reason, grantRoot }) {
    const steps = fileSteps(now, itemId)
    // grantRoot would allow more than the files that are shown.
    if (!steps.length || grantRoot) return void refuse(steps)
    const paths = steps.flatMap(step => step.stamps.map(([path]) => path))
    return { kind: 'file', steps, changes: steps.map(step => step.file),
      // What is simple may happen without a question. Nothing gets lost that way.
      simple: !reason && paths.every(path => path === resolve(path)) && steps.every(({ file }) => file.kind !== 'remove' && (!file.to || !existsSync(file.to))) }
  }
  function aboutTool(now, { serverName, _meta }) {
    if (_meta?.codex_approval_kind !== 'mcp_tool_call') return
    const { tool_name: tool, tool_params: input } = _meta
    const asked = new Set([...now.asks.values()].flatMap(ask => ask.steps))
    const same = [...now.steps.values()].filter(step => step.tool?.server === serverName && step.tool.tool === tool && !asked.has(step))
    const step = same.find(step => readable(step.tool.arguments) === readable(input)) ?? same[0]
    return step && { kind: 'other', steps: [step], label: step.label, detail: readable(input ?? {}) }
  }

  /** Adds a text to the current run. Resolves with whether Codex took it. */
  const steer = (now, text) => live.call('turn/steer', { threadId: live.thread, expectedTurnId: now.id, input: [words(text)] }).then(() => true, () => false)

  return {
    send(message) {
      const now = turn = { run: message.run, steps: new Map(), asks: new Map() }
      now.ended = new Promise(resolve => { now.over = resolve })
      begin(now, message).catch(error => broken(now, error))
    },
    answer(id, { yes, text, long }) {
      const now = turn, ask = now?.asks.get(id)
      if (!ask || now.halt) return false
      now.asks.delete(id)
      const changed = yes && ask.steps.some(step => step.stamps?.some(([path, stamp]) => stampOf(path) !== stamp))
      if (yes && !changed) {
        for (const step of ask.steps) step.at = Date.now()
        live.say({ id, result: replies[ask.method](true) })
        return false
      }
      refuse(ask.steps)
      live.say(no(id, ask.method))
      if (changed) tell(now, { type: 'note', code: 'stale' })
      if (changed || long) {
        void steer(now, changed ? stale : tooLong)
        return false
      }
      return text ? steer(now, 'The user did not allow this and says: ' + text) : false
    },
    async stop() { if (turn) await halt(turn, 'stopped') },
    async close() {
      const now = turn
      if (now) {
        settle(now)
        now.over()
        if (now.programs) return drop()
        if (now.sent) interrupt(now)
      }
      if (live) gone = live.end()
      live = undefined
      await gone
    }
  }
}
