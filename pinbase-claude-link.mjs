import { createHash } from 'node:crypto'
import { hostname, homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, parse, relative } from 'node:path'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { grantStore, exclusive } from './claude-access.mjs'
import { inside, atomic } from './mcp-bridge.mjs'
import { memoryUrl, serverName, toolNames } from './pinbase.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const hash = value => createHash('sha256').update(value).digest('hex')
const json = async (path, empty) => {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (e) { if (empty !== undefined && e.code === 'ENOENT') return empty; throw e }
}

// A manual exclusion wins even over an allowed parent. An unapproved nested workplace is a boundary too.
export async function workplace(root, cwd, home = homedir()) {
  if (!isAbsolute(cwd)) return
  const dir = await realpath(cwd)
  if (relative(cwd, dir)) return
  // The hooks of Pinbase use the former file until they write the new one.
  const prefs = await json(join(home, '.pinbase', 'agents', 'folders.json'), null) ??
    await json(join(home, '.pinbase', 'memory', 'folders.json'), [])
  if (!Array.isArray(prefs) || prefs.some(p => !isAbsolute(p.path) || !['ignore', 'allow'].includes(p.choice) ||
      (p.choice === 'ignore' && inside(p.path, dir)))) return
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

export async function report(input, place, dir, call, now = Date.now()) {
  const event = input.hook_event_name
  if (!place || input.agent_id || input.agent_type === 'subagent' || typeof input.session_id !== 'string' ||
      !input.session_id.trim() || input.session_id.length > 200 ||
      !['UserPromptSubmit', 'SessionStart', 'PostToolUse'].includes(event)) return
  const session = 'claude-code:' + hash(input.session_id)
  const file = join(dir, 'sessions', hash(place.project + session) + '.json')
  const prompt = event === 'UserPromptSubmit'
  return exclusive(file, async () => {
    const save = async data => {
      await mkdir(dirname(file), { recursive: true })
      await atomic(file, JSON.stringify(data))
    }
    const state = await json(file, {})
    const known = uuid(state.id)
    if (!known && !prompt) return
    // Merely opening Claude is not activity. Reload the context at the next actual prompt.
    if (event === 'SessionStart' && input.source !== 'compact') {
      await save({ ...state, reload: true })
      return
    }
    if (event === 'PostToolUse' && (state.reload || now - state.at < 300000)) return
    const user = prompt ? { user_prompt_at: new Date(now).toISOString() } : {}
    if (known && !state.reload && event !== 'SessionStart') {
      const alive = await call('update', { session_id: state.id, ...user })
      if (!alive.isError) {
        const info = alive._meta?.['pinbase/session']
        const seen = new Set(state.told ?? [])
        const notes = prompt && Array.isArray(info?.inbox)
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
  const key = access(place, input.cwd)
  let once
  const output = await report(input, place, dir, connection(() => once ??= key()).call)
  if (output) process.stdout.write(output + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    if (process.argv[2] === '--stdio') process.exitCode = 1
    else if (process.argv[2] === '--hook') process.stderr.write('Check Claude Code in Pinbase Desktop.\n')
  })
