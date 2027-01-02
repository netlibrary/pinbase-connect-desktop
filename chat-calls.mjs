import { execFile, spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { realpath, stat, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chatStates, isChatOpen, isOpen, stateFolders, uuid } from './chat-states.mjs'
import { callArguments, projectRules } from './claude-run.mjs'
import { connectCodex, findCodex, sameFolder, within } from './codex-client.mjs'
import { chatTitle, claudeState, findClaude, pinbaseTools, readRun, usualServers } from './connect.mjs'
import { atomic } from './mcp-bridge.mjs'
import { isIgnored } from './pinbase-claude-link.mjs'
import { callMark, messageTools } from './pinbase.mjs'
import { born, stopTree } from './process-tree.mjs'

// Calls a chat of the user with one short line from Pinbase. The chat reads the messages and answers on its own, with
// its own session and the access of the user. Pinbase names only its own sessions. Which chat that is, where it lies and
// how to reach it comes from the files that the hooks of Pinbase keep on this computer.

const gone = error => { if (error.code !== 'ENOENT') throw error }
/** How the hooks name the program of a chat */
const clients = { codex: ['codex'], claude: ['claude', 'claude-code'] }
/** Nobody in Pinbase can stop a called chat. It ends by itself after this time at the latest. */
const longest = 30 * 60_000

const validCall = ({ sessions, text }) => Array.isArray(sessions) && sessions.length <= 20 && sessions.every(uuid) &&
  typeof text === 'string' && text.startsWith(callMark) && Array.from(text).length <= 400 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)

/**
 * The newest chat with one of these sessions that belongs to this agent and was started in this folder or works there now.
 * Undefined if there is none or the user has excluded its folder since.
 */
export async function findChat(sessions, { tool, folder, folders }) {
  const found = await chatStates(folders, state => sessions.includes(state.id))
  found.sort((a, b) => sessions.indexOf(a.id) - sessions.indexOf(b.id) || b.saved - a.saved)
  const root = await realpath(folder)
  for (const chat of found) {
    if (!clients[tool].includes(chat.client) || !uuid(chat.chat)) continue
    const named = [chat.start, chat.cwd].filter(dir => typeof dir === 'string' && isAbsolute(dir))
    const real = (await Promise.all(named.map(dir => realpath(dir).catch(() => {})))).filter(Boolean)
    if (real.some(dir => within(root, dir)) && !await isIgnored([...named, ...real])) return chat
  }
}

/** Codex with the settings and the access of the user, for one call */
async function userCodex(folder, connect) {
  const args = ['app-server', '--listen', 'stdio://']
  const client = await connect(folder, 'codex', args)
  const problem = process.platform === 'win32' ? await client.checkWorkspace().then(() => {}, error => error.message) : undefined
  if (problem !== 'windows-identity') return client
  // Started from here, commands of the chat need the isolation that Windows itself offers.
  client.close()
  return connect(folder, 'codex', ['-c', 'windows.sandbox=mxc', ...args])
}

/** Leaves the line for a chat that is open in Codex. Codex takes it up by itself. */
async function queueCodex(folder, chat, text, signal) {
  const codex = process.platform === 'win32' ? await findCodex() : 'codex'
  await promisify(execFile)(codex, ['queue', '--thread', chat, '--message', text], { cwd: folder, windowsHide: true, timeout: 30_000, signal })
}

export async function callCodex({ chat, folder, text, signal, sent }, { connect = connectCodex, queue = queueCodex } = {}) {
  const client = await userCodex(folder, connect)
  const close = () => client.close()
  signal.addEventListener('abort', close)
  try {
    signal.throwIfAborted()
    const ended = new Promise(resolve => client.onSettled(resolve))
    try {
      sent(await client.address(chat.chat, text))
    } catch (error) {
      if (error.message !== 'open') throw error
      const name = await client.chatName(chat.chat).catch(() => {})
      await queue(folder, chat.chat, text, signal)
      return sent(name)
    }
    await ended
  } finally {
    signal.removeEventListener('abort', close)
    client.close()
  }
}

/** The name of a chat in Claude Code: the one the user gave it, otherwise the one Claude Code found */
async function claudeTitle({ chat, transcript }) {
  if (typeof transcript !== 'string' || basename(transcript) !== chat + '.jsonl') return
  let own, found
  try {
    for await (const line of createInterface({ input: createReadStream(transcript, 'utf8'), crlfDelay: Infinity })) {
      if (!/"type":\s*"(?:custom|ai)-title"/.test(line.slice(0, 2000))) continue
      const { type, customTitle, aiTitle } = JSON.parse(line)
      if (type === 'custom-title') own = customTitle
      else if (type === 'ai-title') found = aiTitle
    }
  } catch { /* A chat can do without a name. */ }
  return own || found
}

/** Wakes an open chat through its waiting hook. False if nobody took the line in time. */
async function wakeClaude({ file }, { id, text }, signal, limit) {
  const wake = file.replace(/\.json$/, '.wake')
  await atomic(wake, JSON.stringify({ id, text }))
  for (const end = Date.now() + limit; Date.now() < end && !signal.aborted;) {
    if (!await stat(wake).catch(gone)) break
    await delay(250)
  }
  // Whoever removes the file has the line.
  return !await unlink(wake).then(() => true, gone)
}

/**
 * The folder a chat was started in. Claude Code finds it only from there. If the hook has not noted it, the folder of the
 * transcript tells: Claude Code names it after that one.
 */
function startFolder({ start, cwd, transcript }, folder) {
  if (typeof start === 'string') return start
  const name = typeof transcript === 'string' ? basename(dirname(transcript)).toLowerCase() : ''
  for (let dir = cwd; within(folder, dir); dir = dirname(dir)) {
    if (dir.replace(/[^a-z0-9]/gi, '-').toLowerCase() === name) return dir
    if (sameFolder(dir, folder)) break
  }
  return cwd
}

export async function callClaude({ chat, folder, setups, id, text, signal, sent, starter, runs },
  { list, find = findClaude, launch = spawn, stop = stopTree, limit = 15_000 } = {}) {
  const title = await claudeTitle(chat)
  if (await isOpen(chat, list)) {
    if (await wakeClaude(chat, { id, text }, signal, limit)) sent(title)
    return
  }
  // Such a chat could be open again without its hook having noted it. Two programs in one chat lose messages.
  if (chat.expired) return
  // Another hook may have noted the same chat. Opened again without an input, it is known only there and cannot be woken.
  if (await isChatOpen(chat.chat, setups, list)) return
  const cwd = startFolder(chat, folder)
  // An open chat may have come here from elsewhere. Only this folder is approved for starting Claude Code.
  if (!within(await realpath(folder), await realpath(cwd))) return
  // Claude Code is told not to read the settings of its folder, so what they forbid is passed on.
  const rules = await projectRules(folder, ...(sameFolder(folder, cwd) ? [] : [cwd]))
  const args = ['-p', '--output-format', 'stream-json', '--verbose', ...callArguments(rules, usualServers),
    '--allowedTools', pinbaseTools(usualServers, messageTools).join(','), '--resume', chat.chat]
  const claude = find()
  signal.throwIfAborted()
  const { child, run } = born(() => launch(starter ?? claude, starter ? ['--run', claude, ...args] : args,
    // The variable keeps the hooks of Pinbase from waiting here for the next call.
    { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PINBASE_REMOTE: '1' } }))
  // The starter of the Windows app takes along everything Claude Code has started.
  let stopped
  const end = () => stopped ??= starter ? Promise.resolve(child.kill()) : stop(run).catch(() => {}).then(() => { child.kill() })
  signal.addEventListener('abort', end)
  const slow = setTimeout(end, 60_000)
  runs?.add(run)
  try {
    const output = readRun(child.stdout, event => {
      if (event?.type !== 'system' || event.subtype !== 'init') return
      clearTimeout(slow)
      sent(title)
    })
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', resolve)
      child.stdin.on('error', () => {})
      child.stdin.end(text)
    })
    await output.rest()
    if (output.report.login) claudeState.refused()
  } finally {
    clearTimeout(slow)
    signal.removeEventListener('abort', end)
    await stopped
    runs?.drop(run)
  }
}

/**
 * The calls for one agent in one folder, one after another. busy lasts until a chat that was continued here has answered.
 * called is what Pinbase has to hear: {id, state, title}. It stays until reported(id). changed() tells of both.
 */
export function chatCalls({ tool, folder, setups, starter, runs, changed, call = tool === 'codex' ? callCodex : callClaude }) {
  // Pinbase repeats a call until it has heard the result.
  const done = new Map()
  let running, called
  async function run({ id, sessions, text }, signal) {
    const answer = (state, title) => {
      if (done.has(id) || signal.aborted) return
      const name = chatTitle(title)
      called = { id, state, ...(name ? { title: name } : {}) }
      done.set(id, called)
      changed()
    }
    const limit = setTimeout(() => running?.abort(), longest)
    try {
      const chat = await findChat(sessions, { tool, folder, folders: await stateFolders(setups) })
      if (chat) await call({ chat, folder, setups, id, text, signal, sent: title => answer('SENT', title), starter, runs })
    } catch { /* Whatever went wrong, the chat was not reached. */ } finally { clearTimeout(limit) }
    answer('MISSING')
  }
  return {
    get busy() { return !!running },
    get called() { return called },
    reported(id) { if (called?.id === id) called = undefined },
    start(input) {
      if (running || called || !uuid(input?.id)) return
      const known = done.get(input.id) ?? (validCall(input) ? undefined : { id: input.id, state: 'MISSING' })
      if (known) {
        called = known
        return
      }
      const own = running = new AbortController()
      void run(input, own.signal).finally(() => {
        running = undefined
        changed()
      })
    },
    /** Ends at once what runs, with everything it has started. Nothing is reported any more. */
    stop() {
      running?.abort()
      called = undefined
    }
  }
}
