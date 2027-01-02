import { createHash, randomUUID } from 'node:crypto'
import { hostname, homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, parse, relative } from 'node:path'
import { mkdir, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { grantStore, exclusive } from './claude-access.mjs'
import { inside, atomic } from './mcp-bridge.mjs'
import { callMark, memoryUrl, serverName, toolNames } from './pinbase.mjs'

/** Starts the hook that waits for a call instead of the one that reports */
export const waitOption = '--event=wait'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const hash = value => createHash('sha256').update(value).digest('hex')
const json = async (path, empty) => {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (e) { if (empty !== undefined && e.code === 'ENOENT') return empty; throw e }
}

/** Whether the user has excluded one of these folders in the hooks of Pinbase, by itself or with a parent. Unclear choices count as an exclusion. */
export async function isIgnored(dirs, home = homedir()) {
  // The hooks of Pinbase use the former file until they write the new one.
  const prefs = await json(join(home, '.pinbase', 'agents', 'folders.json'), null) ??
    await json(join(home, '.pinbase', 'memory', 'folders.json'), [])
  return !Array.isArray(prefs) || prefs.some(p => !isAbsolute(p.path) || !['ignore', 'allow'].includes(p.choice) ||
    (p.choice === 'ignore' && dirs.some(dir => inside(p.path, dir))))
}

// A manual exclusion wins even over an allowed parent. An unapproved nested workplace is a boundary too.
export async function workplace(root, cwd, home = homedir()) {
  if (!isAbsolute(cwd)) return
  const dir = await realpath(cwd)
  if (relative(cwd, dir)) return
  if (await isIgnored([dir], home)) return
  const config = await json(join(root, 'machine.json'))
  if (!uuid(config.anchor) || config.tool !== 'codex' || !Array.isArray(config.places) ||
      !config.places.some(p => p.id === config.anchor) || new Set(config.places.map(p => p.id)).size !== config.places.length ||
      config.places.some(p => !uuid(p.id) || !uuid(p.projectId) || typeof p.folder !== 'string' || !isAbsolute(p.folder) ||
        normalize(p.folder) === parse(p.folder).root || p.folder.split(/[\\/]/).includes('..'))) return
  const choices = config.places.filter(p => inside(p.folder, dir))
    .sort((a, b) => b.folder.length - a.folder.length)
  const [place, next] = choices
  if (!place || !['read', 'edit'].includes(config.claude?.[place.id]) ||
      (next && !relative(next.folder, place.folder)) || relative(place.folder, await realpath(place.folder))) return
  return { anchor: config.anchor, project: place.projectId, folder: place.folder }
}

export function connection(key, fetcher = fetch) {
  let session, names, id = 0
  const send = async msg => {
    const reply = await fetcher(memoryUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { authorization: 'Bearer ' + await key(), 'content-type': 'application/json',
        accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify(msg)
    })
    if (!reply.ok) throw Error(reply.status === 401 ? 'expired' : 'network')
    session = reply.headers.get('mcp-session-id') ?? session
    const body = await reply.json()
    if (body.jsonrpc !== '2.0' || body.id !== msg.id) throw Error('reply')
    return body
  }
  const ask = async request => {
    const body = await send({ jsonrpc: '2.0', id: ++id, ...request })
    if (!body.result || body.error) throw Error('reply')
    return body.result
  }
  /** Calls a tool by its kind, see toolNames. Without one it introduces itself. */
  const call = async (kind, args) => {
    if (!kind) return ask({ method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'claude-code', version: '1.0.0' } } })
    names ??= toolNames((await ask({ method: 'tools/list' })).tools.map(tool => tool.name))
    if (!names[kind]) throw Error('reply')
    return ask({ method: 'tools/call', params: { name: names[kind], arguments: args } })
  }
  return { send, call }
}

// Check the selected Pinbase account before sending a computer or folder name.
export async function checkProject(call, project) {
  const result = await call('preview', { project })
  const place = result._meta?.['pinbase/place']
  if (result.isError || !place?.project || place.rejected) throw Error('project')
}

/** Whether this is the main chat of somebody, not a helper the chat has started */
const isChat = input => !input.agent_id && input.agent_type !== 'subagent' && typeof input.session_id === 'string' &&
  !!input.session_id.trim() && input.session_id.length <= 200

/** How Pinbase knows a chat, and the file with what belongs to it */
function chatOf(input, place, dir) {
  const session = 'claude-code:' + hash(input.session_id)
  return { session, file: join(dir, 'sessions', hash(place.project + session) + '.json') }
}

/** Calls of Pinbase and messages between chats come in like an input, but nobody has typed them. */
const isCall = prompt => typeof prompt === 'string' && [callMark, '<task-notification>', '<cross-session-message'].some(mark => prompt.startsWith(mark))

/** program is the process of Claude Code: it starts its hooks without a shell. start is the folder it was started in. */
export async function report(input, place, dir, call, now = Date.now(), { program = process.ppid, start = process.env.CLAUDE_PROJECT_DIR } = {}) {
  const event = input.hook_event_name
  if (!place || !isChat(input) || !['UserPromptSubmit', 'SessionStart', 'PostToolUse'].includes(event)) return
  const { session, file } = chatOf(input, place, dir)
  const prompt = event === 'UserPromptSubmit'
  const typed = prompt && !isCall(input.prompt)
  // How Pinbase Desktop finds the chat again. None of it leaves this computer. cwd is the folder of the moment.
  const local = { client: 'claude', chat: input.session_id, cwd: input.cwd, process: program,
    ...(typeof input.transcript_path === 'string' ? { transcript: input.transcript_path } : {}) }
  return exclusive(file, async () => {
    const save = async data => {
      await mkdir(dirname(file), { recursive: true })
      await atomic(file, JSON.stringify({ ...data, ...local, start: start || state.start || input.cwd }))
    }
    const state = await json(file, {})
    const known = uuid(state.id)
    // Merely opening Claude is not activity. Reload the context at the next actual prompt. Until then only this computer
    // knows that the chat is open.
    if (event === 'SessionStart' && input.source !== 'compact') {
      await save({ ...state, reload: true })
      return
    }
    if (!known && !typed) return
    if (event === 'PostToolUse' && (state.reload || now - state.at < 300000)) return
    const user = typed ? { user_prompt_at: new Date(now).toISOString() } : {}
    if (known && !state.reload && event !== 'SessionStart') {
      const alive = await call('update', { session_id: state.id, ...user })
      if (!alive.isError) {
        const info = alive._meta?.['pinbase/session']
        const seen = new Set(state.told ?? [])
        const notes = typed && Array.isArray(info?.inbox)
          ? info.inbox.filter(n => typeof n.id === 'string' && typeof n.text === 'string' && !seen.has(n.id)) : []
        await save({ ...state, at: now, told: [...seen, ...notes.map(n => n.id)].slice(-50) })
        return notes.map(n => n.text).join('\n')
      }
      if (!prompt) return
    }
    await call()
    await checkProject(call, place.project)
    const result = await call('start', {
      client_session: session, project: place.project, os: 'windows', machine: hostname(), folder: place.folder,
      ...user, ...(known ? { session_id: state.id, resume: true } : {})
    })
    const id = result._meta?.['pinbase/session']?.id
    if (result.isError || !uuid(id)) throw Error('start')
    const text = result.content.map(c => c.text).filter(Boolean).join('\n')
    const told = [...text.matchAll(/\[note ([a-f0-9-]{36})\]/gi)].map(m => m[1])
    await save({ id, at: now, told: [...(state.told ?? []), ...told].slice(-50) })
    return text + '\nUse the MCP server "' + serverName + '" and session_id "' + id +
      '" for this chat. Do not start a second Pinbase session.'
  })
}

/** Whether this program runs. Without the right to look at it, it does. */
function runs(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) { return e.code === 'EPERM' }
}

/** Ends the waiting for the chat this program had open before, for example after /clear */
async function leaveOthers(turn, program) {
  const dir = dirname(turn)
  for (const name of await readdir(dir)) {
    const file = join(dir, name)
    if (!/^[a-f0-9]{64}\.wait$/.test(name) || file === turn) continue
    if ((await json(file, {}).catch(() => ({}))).program === program) await unlink(file).catch(() => {})
  }
}

/**
 * Waits beside an open chat until Pinbase Desktop calls it, and returns the line for the chat. Every open chat has one
 * waiting hook, the newest. Undefined if another one took over, the chat was left or Claude Code has ended.
 */
export async function waitForCall(input, place, dir, { program = process.ppid, pause = 1000 } = {}) {
  const event = input.hook_event_name
  if (!place || !isChat(input) || !['UserPromptSubmit', 'SessionStart'].includes(event)) return
  const { file } = chatOf(input, place, dir)
  const wake = file.replace(/\.json$/, '.wake'), turn = file.replace(/\.json$/, '.wait')
  const token = randomUUID()
  await mkdir(dirname(turn), { recursive: true })
  await leaveOthers(turn, program)
  // Pinbase can only call a chat it knows. A new one is known from its first input on.
  if (event === 'SessionStart' && !uuid((await json(file, {})).id)) return
  await atomic(turn, JSON.stringify({ pid: process.pid, token, program }))
  for (;;) {
    const call = await json(wake, null).catch(() => null)
    // Whoever removes the file has the line. Pinbase Desktop takes it back if nobody was there in time.
    if (call && await unlink(wake).then(() => true, () => false) && typeof call.text === 'string' && isCall(call.text)) return call.text
    // A file in use says nothing. It is read again the next time.
    const newest = await json(turn, {}).catch(() => ({ token }))
    if (newest.token !== token || !runs(program)) return
    await delay(pause)
  }
}

// Claude also starts user MCP servers in unrelated folders. Do not connect or offer tools there.
export async function serve(lines, output, open) {
  let channel
  for await (const line of lines) {
    let msg
    try {
      msg = JSON.parse(line)
      if (msg.id == null) continue
      if (msg.jsonrpc !== '2.0' || !['number', 'string'].includes(typeof msg.id)) throw Error('request')
      if (msg.method === 'initialize') channel = await open()
      if (channel) {
        output(await channel.send(msg))
        continue
      }
      const result = msg.method === 'initialize' ? { protocolVersion: msg.params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: serverName, version: '1.0.0' } }
        : msg.method === 'tools/list' ? { tools: [] } : null
      if (!result) throw Error('folder')
      output({ jsonrpc: '2.0', id: msg.id, result })
    } catch (e) {
      output({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: e.message === 'expired'
        ? 'Reconnect Claude Code in Pinbase Desktop.' : 'Check your connection and folder in Pinbase Desktop.' } })
    }
  }
}

async function main() {
  const dir = dirname(fileURLToPath(import.meta.url))
  const root = dirname(dirname(dir))
  const id = basename(dir)
  if (!uuid(id) || process.env.PINBASE_DESKTOP_TASK || (process.env.CLAUDE_CODE_REMOTE && process.env.CLAUDE_CODE_REMOTE !== 'false')) return
  const store = grantStore(dir)
  const access = (place, cwd) => async () => {
    const current = await workplace(root, cwd)
    if (!current || current.anchor !== place.anchor || current.project !== place.project || current.folder !== place.folder)
      throw Error('folder')
    return store.access(id, place.anchor)
  }
  if (process.argv[2] === '--stdio') {
    const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd()
    return serve(createInterface({ input: process.stdin, crlfDelay: Infinity }),
      result => process.stdout.write(JSON.stringify(result) + '\n'), async () => {
        const place = await workplace(root, cwd)
        if (!place) return
        const key = access(place, cwd)
        await checkProject(connection(key).call, place.project)
        return connection(key)
      })
  }
  if (process.argv[2] !== '--hook') return
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    if (raw.length + chunk.length > 2 ** 20) return
    raw += chunk
  }
  const input = JSON.parse(raw)
  if (!isAbsolute(input.cwd)) return
  const place = await workplace(root, input.cwd)
  if (!place) return
  if (process.env.CLAUDE_PROJECT_DIR) {
    const start = await workplace(root, process.env.CLAUDE_PROJECT_DIR)
    if (start?.project !== place.project || start.folder !== place.folder) return
  }
  if (process.argv[3] === waitOption) {
    // Without a person in front of it, a chat ends after its answer. Waiting would only hold up its end.
    if (process.env.PINBASE_REMOTE || process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith('sdk')) return
    const text = await waitForCall(input, place, dir)
    // With this code Claude Code gives the text to the chat and wakes it.
    if (text) process.stderr.write(text + '\n', () => process.exit(2))
    return
  }
  const key = access(place, input.cwd)
  let once
  const output = await report(input, place, dir, connection(() => once ??= key()).call)
  if (output) process.stdout.write(output + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    if (process.argv[2] === '--stdio') process.exitCode = 1
    else if (process.argv[2] === '--hook' && process.argv[3] !== waitOption) process.stderr.write('Check Claude Code in Pinbase Desktop.\n')
  })
