import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { hostname, homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { mkdir, lstat, readFile, realpath, stat } from 'node:fs/promises'
import { windowsCodex } from './codex-client.mjs'
import { atomic, profiles, profile, storeProfile, rpc, run } from './mcp-bridge.mjs'
import { computerUrl } from './pinbase.mjs'

const sha = (value) => createHash('sha256').update(value).digest('hex')
const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const safe = (s) => typeof s === 'string' && s.length > 0 && s.length < 1024 && !/[\p{Cc}\p{Cf}]/u.test(s)
const ensure = (value, reason = 'invalid') => {
  if (!value) throw Error(reason)
}
const absent = (e) => {
  if (e.code !== 'ENOENT') throw e
  return undefined
}
const ignore = () => undefined
const slug = 'pinbase-tools'
const bridge = () => join(profiles(), 'bridge.mjs')
const cliPath = async (agent) => {
  if (agent === 'codex') return windowsCodex(process.env.PATH || '')
  const dirs = [join(homedir(), '.local', 'bin'), ...(process.env.PATH || '').split(';')]
  for (const dir of dirs) {
    if (!/^[a-z]:[\\/]/i.test(dir)) continue
    const exe = join(dir, 'claude.exe')
    if (
      await stat(exe)
        .then((s) => s.isFile())
        .catch(ignore)
    )
      return exe
  }
  throw Error('missing')
}

export function review(job, places) {
  ensure(
    job &&
      uuid(job.id) &&
      uuid(job.project) &&
      uuid(job.place) &&
      safe(job.title) &&
      safe(job.folder) &&
      Number.isSafeInteger(job.expires) &&
      job.expires > Date.now() &&
      job.expires <= Date.now() + 32 * 60000
  )
  const p = places.find(
    (x) => x.id === job.place && x.projectId === job.project && relative(x.folder, job.folder) === ''
  )
  ensure(
    p &&
      resolve(p.folder) === resolve(job.folder) &&
      Array.isArray(job.targets) &&
      job.targets.length >= 1 &&
      job.targets.length <= 2
  )
  const tools = new Set()
  for (const target of job.targets) {
    ensure(['codex', 'claude'].includes(target.tool) && !tools.has(target.tool))
    tools.add(target.tool)
    ensure(
      Array.isArray(target.permissions) && target.permissions.length >= 1 && target.permissions.length <= 100
    )
    for (const entry of target.permissions)
      ensure(safe(entry.server) && safe(entry.host) && safe(entry.name) && typeof entry.read === 'boolean')
  }
  return p
}

async function folderCheck(folder) {
  ensure(relative(await realpath(folder), folder) === '' && (await stat(folder)).isDirectory(), 'folder')
}

/** `dead`: command of an own entry whose Node.js is gone. The new entry takes its place. */
export async function registerCodex(folder, name, config, dead) {
  ensure(/^pinbase-tools(?:-2)?$/.test(name))
  const dir = join(folder, '.codex')
  await mkdir(dir, { recursive: true })
  await folderCheck(dir)
  const file = join(dir, 'config.toml')
  const info = await lstat(file).catch(absent)
  ensure(!info || (info.isFile() && info.nlink === 1 && info.size < 2 ** 20), 'file')
  const old = info ? await readFile(file) : Buffer.alloc(0)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(old)
  const table = new RegExp(
    '^\\s*\\[\\s*["\\x27]?mcp_servers["\\x27]?\\s*\\.\\s*["\\x27]?' + name + '["\\x27]?\\s*[.\\]]',
    'm'
  )
  const blockOf = (command) =>
    '[mcp_servers.' +
    name +
    ']\ncommand = ' +
    JSON.stringify(command) +
    '\nargs = ' +
    JSON.stringify(config.args) +
    '\n'
  const block = blockOf(config.command)
  let data
  if (table.test(text)) {
    if (text.replace(/\r/g, '').includes(block)) return
    const former = dead && [blockOf(dead), blockOf(dead).replace(/\n/g, '\r\n')].find((part) => text.split(part).length === 2)
    ensure(former, 'conflict')
    data = Buffer.from(text.split(former).join(former.includes('\r') ? block.replace(/\n/g, '\r\n') : block))
    // The decoder drops a byte order mark.
    if (old[0] === 0xef) data = Buffer.concat([old.subarray(0, 3), data])
  } else {
    ensure(!/^\s*mcp_servers\s*=/m.test(text), 'conflict')
    data = Buffer.concat([old, Buffer.from('\n' + block)])
  }
  if (!info) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, data, { flag: 'wx' })
  } else {
    ensure((await readFile(file)).equals(old), 'changed')
    await atomic(file, data)
  }
  return async () => {
    if (!(await readFile(file)).equals(data)) return
    if (info) await atomic(file, old)
    else await (await import('node:fs/promises')).unlink(file)
  }
}

async function clientRead(agent, exe, folder, name) {
  try {
    const text = await run(
      exe,
      ['mcp', 'get', name, ...(agent === 'codex' ? ['--json'] : [])],
      folder,
      '',
      30000
    )
    if (agent === 'codex') {
      const value = JSON.parse(text)
      return value.enabled !== false && value.transport ? value.transport : {}
    }
    return { text }
  } catch (e) {
    if (e.message === 'client') return null
    throw e
  }
}
/**
 * Where Node.js can lie for Pinbase Desktop. An entry with the other one still works, so it is not somebody else's:
 * which of them the app runs with changes when Node.js is installed or removed.
 */
const nodes = () =>
  [
    process.execPath,
    join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
    join(process.env.LOCALAPPDATA || homedir(), 'Pinbase', 'Node', 'node.exe')
  ]
export const ownNode = (row, config, commands = nodes()) => commands.find((command) => same(row, { ...config, command }))
function same(row, config) {
  return (
    row &&
    (row.text
      ? row.text.includes(config.args[1]) &&
        row.text.includes(config.args[0]) &&
        row.text.includes(config.command)
      : row.command === config.command && JSON.stringify(row.args) === JSON.stringify(config.args))
  )
}
export async function configure(agent, folder, name, id) {
  const exe = await cliPath(agent)
  const config = { command: process.execPath, args: [bridge(), id] }
  const check = () => clientRead(agent, exe, folder, name)
  let known = await check()
  const node = known && ownNode(known, config)
  if (known) ensure(node, 'conflict')
  const dead = node && !existsSync(node) ? node : undefined
  if (dead) known = null
  let undo
  if (!known) {
    if (agent === 'codex') undo = await registerCodex(folder, name, config, dead)
    else {
      if (dead) await run(exe, ['mcp', 'remove', '-s', 'local', name], folder, '', 30000)
      await run(
        exe,
        ['mcp', 'add-json', '-s', 'local', name, '-'],
        folder,
        JSON.stringify({ type: 'stdio', ...config }),
        30000
      )
    }
  }
  try {
    ensure(ownNode(known ?? (await check()), config), 'restart')
  } catch (e) {
    if (undo && e.message !== 'restart') await undo()
    throw e
  }
}

export async function verify(key, permissions, request = rpc) {
  let seq = 0
  async function call(method, params) {
    const body = await request(key, { jsonrpc: '2.0', id: ++seq, method, params })
    ensure(body?.result && !body.result.isError, 'failed')
    return body.result
  }
  await call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'Pinbase Desktop', version: '1.7.0' }
  })
  const { tools } = await call('tools/list', {})
  ensure(Array.isArray(tools) && permissions.every((p) => tools.some((t) => t.name === p.name)), 'failed')
  const docs = permissions.filter(
    (p) => p.host === 'mcp.context7.com' && p.read && ['query-docs', 'resolve-library-id'].includes(p.probe)
  )
  for (const p of docs) {
    const args =
      p.probe === 'query-docs'
        ? { libraryId: '/vuejs/docs', query: 'Vue 3 ref example' }
        : { libraryName: 'vue', query: 'Vue 3 ref example' }
    const r = await call('tools/call', { name: p.name, arguments: args })
    ensure(
      r.content?.some(
        (item) =>
          item.type === 'text' &&
          /\bvue(?:js)?\b/i.test(item.text) &&
          !/rate limit|quota exceeded|invalid api/i.test(item.text)
      ),
      'failed'
    )
  }
  return docs.length ? 'verified' : 'listed'
}

// Probe the very same stdio bridge, profile and working directory used by the configured client.
export async function verifyInstalled(id, folder, permissions) {
  const child = spawn(process.execPath, [bridge(), id], {
    cwd: folder,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 120000
  })
  child.on('error', ignore)
  child.stdin.on('error', ignore)
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  try {
    return await verify(null, permissions, async (_, msg) => {
      child.stdin.write(JSON.stringify(msg) + '\n')
      const line = await lines.next()
      ensure(!line.done && line.value.length < 4000000, 'failed')
      const result = JSON.parse(line.value)
      ensure(result.id === msg.id, 'failed')
      return result
    })
  } finally {
    child.stdin.end()
    child.kill()
  }
}

export function installer(config, notify, overrides = {}) {
  const io = {
    client: cliPath,
    configure,
    load: profile,
    store: storeProfile,
    verify: verifyInstalled,
    fetch,
    folderCheck,
    copy: async () => {
      await mkdir(profiles(), { recursive: true })
      const content = await readFile(new URL('./mcp-bridge.mjs', import.meta.url))
      if (!(await readFile(bridge()).catch(absent))?.equals(content)) await atomic(bridge(), content)
    },
    ...overrides
  }
  let current,
    credential,
    running = false
  const send = (job) => {
    if (current !== job) return
    notify({
      type: 'mcp',
      id: job.id,
      project: job.project,
      title: job.title,
      folder: job.folder,
      expires: job.expires,
      targets: job.targets.map((t) => ({ tool: t.tool, state: t.state, permissions: t.permissions }))
    })
  }
  async function report(job, t, key, state) {
    ensure(job === current && credential && job.expires > Date.now(), 'expired')
    const response = await io.fetch(computerUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
      body: JSON.stringify({
        device: config.anchor,
        desktop: 'windows',
        tool: 'codex',
        machine: hostname(),
        mcpReport: {
          id: job.id,
          place: job.place,
          project: job.project,
          folder: job.folder,
          agent: t.tool,
          state,
          hash: sha(key)
        }
      })
    })
    ensure(response.ok && (await response.json()).accepted === true, 'expired')
  }
  async function install(job, t, rename) {
    if (['verified', 'listed'].includes(t.state)) return
    const id = sha(JSON.stringify([config.anchor, job.project, job.place, t.tool]))
    let key,
      active = false
    const useAlt = rename && t.state === 'conflict'
    t.state = 'installing'
    send(job)
    try {
      ensure(current === job && job.expires > Date.now(), 'expired')
      await io.folderCheck(job.folder)
      await io.client(t.tool).catch(() => {
        throw Error('missing')
      })
      ensure(current === job && job.expires > Date.now(), 'expired')
      const saved = await io.load(id).catch(absent)
      ensure(!t.issued || saved, 'lost')
      key =
        t.issued || saved?.request === job.id ? saved.key : 'pbmt_' + randomBytes(32).toString('base64url')
      const name = useAlt ? slug + '-2' : (saved?.name ?? slug)
      ensure([slug, slug + '-2'].includes(name))
      ensure(!saved || relative(saved.folder, job.folder) === '', 'folder')
      await io.copy()
      ensure(current === job && job.expires > Date.now(), 'expired')
      await io.store(id, { folder: job.folder, key, name, request: job.id })
      await io.configure(t.tool, job.folder, name, id)
      await report(job, t, key, 'installing')
      active = true
      t.issued = true
      t.state = 'testing'
      send(job)
      const result = await io.verify(id, job.folder, t.permissions)
      await report(job, t, key, result)
      t.state = result
    } catch (e) {
      t.state = ['folder', 'conflict', 'missing', 'restart', 'expired', 'lost'].includes(e.message)
        ? e.message
        : 'failed'
      if (active) await report(job, t, key, 'failed').catch(ignore)
    }
    send(job)
  }
  return {
    get busy() {
      return running
    },
    async sync(job, token) {
      credential = token
      if (current?.id === job?.id) return
      if (running) return
      if (current) {
        if (!job && current.targets.every((t) => ['verified', 'listed'].includes(t.state))) return
        notify({ type: 'mcpEnd', id: current.id })
        current = undefined
      }
      if (!job) return
      try {
        const place = review(job, config.places)
        await io.folderCheck(place.folder)
        for (const t of job.targets) {
          t.state = t.finished
            ? 'listed'
            : await io.client(t.tool).then(
                () => 'ready',
                () => 'missing'
              )
        }
        current = job
        send(job)
      } catch {}
    },
    async handle(msg) {
      const job = current
      if (!job || job.id !== msg.id || running || !['mcpInstall', 'mcpSeparate'].includes(msg.action)) return
      if (msg.action === 'mcpSeparate' && !job.targets.some((t) => t.state === 'conflict')) return
      running = true
      try {
        for (const t of job.targets) {
          if (current !== job) break
          await install(job, t, msg.action === 'mcpSeparate')
        }
      } finally {
        running = false
      }
    }
  }
}
