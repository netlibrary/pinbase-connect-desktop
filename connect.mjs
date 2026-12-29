import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { hostname, homedir } from 'node:os'
import { delimiter, isAbsolute, join, win32 } from 'node:path'
import { accessSync, constants, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { execFile, spawn } from 'node:child_process'
import { connectCodex, taskPrompt } from './codex-client.mjs'
import { computerUrl, memoryUrl, serverName, taskTool, taskTools } from './pinbase.mjs'
import { born, runBook, stopTree } from './process-tree.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
export const pairing = (connectionId, token) =>
  createHash('sha256').update(connectionId + ':' + token).digest('hex').slice(0, 20)

export function delivery(data, projectId) {
  if (!uuid(projectId) || data?.projectId !== projectId || !uuid(data.id) || !uuid(data.version)
    || !(data.roleId === null || uuid(data.roleId)) || typeof data.reply !== 'boolean') throw new Error('invalid')
  const { id, version, roleId, free, repo, number, binding } = data
  if (binding !== undefined && !uuid(binding)) throw Error('invalid')
  if (free !== true && !(free === false && typeof repo === 'string' && /^[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/i.test(repo)
    && Number.isSafeInteger(number) && number > 0)) throw new Error('invalid')
  return { id, projectId, version, roleId, free, reply: data.reply, delivery: true,
    ...(binding ? {binding} : {}), ...(free ? {} : { repo, number }) }
}

// Der lokale Prozess legt Werkzeug und Ordner fest. Vom Dienst kommen ausschließlich Auftragsreferenzen.
export function windowsClaude(home, path, isFile = file => statSync(file, { throwIfNoEntry:false })?.isFile()) {
  for (const dir of [win32.join(home,'.local','bin'), ...path.split(';')]) {
    if (!/^[a-z]:[\\/]/i.test(dir)) continue
    const file = win32.join(dir,'claude.exe')
    try { if (isFile(file)) return file } catch { /* Try the next absolute directory. */ }
  }
  throw Error('claude')
}

/** Programm für Claude Code. Wirft „claude“, solange es fehlt. */
function findClaude() {
  const path = process.env.PATH || ''
  if (process.platform === 'win32') return windowsClaude(homedir(), path)
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir)) continue
    try {
      accessSync(join(dir,'claude'), constants.X_OK)
      if (statSync(join(dir,'claude')).isFile()) return 'claude'
    } catch { /* Try the next absolute directory. */ }
  }
  throw Error('claude')
}

// So heißt Pinbase in Claude Code nach der üblichen Einrichtung: als Connector aus claude.ai oder als eigener Eintrag.
const usualServers = ['claude.ai Pinbase', 'pinbase', 'Pinbase', serverName]

/** Namen der Server, die Claude Code in diesem Ordner unter der Adresse von Pinbase kennt. Leer, wenn sie sich nicht ermitteln lassen. */
export function pinbaseServers(claude, cwd, { address = memoryUrl, signal } = {}) {
  return new Promise(resolve => {
    // Die Liste kann Zugänge fremder Server enthalten. Sie bleibt im Speicher, weiter geht nur der Name.
    execFile(claude, ['mcp', 'list'], { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, signal }, (_error, out) => {
      resolve(String(out ?? '').split(/\r?\n/).flatMap(line => {
        const at = line.indexOf(': ' + address)
        return at > 0 && /^\/?(?:\?\S*)?(?: \(HTTP\))? - /.test(line.slice(at + 2 + address.length)) ? [line.slice(0, at)] : []
      }))
    })
  })
}

/** Nur diese beiden Werkzeuge braucht ein Auftrag für Pinbase. Alles andere bleibt bei den Regeln des Nutzers. */
export function pinbaseTools(servers) {
  return servers.flatMap(name => {
    // Dieselbe Umschreibung wie in Claude Code. Bei Connectoren aus claude.ai fasst es Unterstriche zusammen.
    let id = name.replace(/[^a-zA-Z0-9_-]/g, '_')
    if (name.startsWith('claude.ai ')) id = id.replace(/_+/g, '_').replace(/^_|_$/g, '')
    return taskTools.map(tool => `mcp__${id}__${tool}`)
  })
}

const taskCall = new RegExp('^mcp__.+__' + taskTool + '$')
const ownCall = new RegExp('__(?:' + taskTools.join('|') + ')$')
const LONGEST_LINE = 16 * 1024 * 1024
/**
 * Liest die Ausgabe von Claude Code mit. Behalten werden nur die letzte Antwort und die Namen abgelehnter Werkzeuge,
 * nie Befehle, Dateiinhalte oder andere Eingaben. Hat Claude in Pinbase geantwortet oder gefragt, entfällt die Antwort.
 */
export function readRun(stream) {
  let rest = '', skip = false, answer, denied = [], replied = false
  const calls = new Set()
  const read = line => {
    let event
    try { event = JSON.parse(line) } catch { return }
    const content = Array.isArray(event?.message?.content) ? event.message.content : []
    if (event?.type === 'assistant') {
      for (const c of content) {
        if (c?.type === 'tool_use' && taskCall.test(c.name) && ['finish', 'ask'].includes(c.input?.action)) calls.add(c.id)
      }
    } else if (event?.type === 'user') {
      if (content.some(c => c?.type === 'tool_result' && !c.is_error && calls.has(c.tool_use_id))) replied = true
    } else if (event?.type === 'result') {
      answer = !event.is_error && typeof event.result === 'string' ? event.result.trim() : undefined
      const names = Array.isArray(event.permission_denials) ? event.permission_denials.map(d => d?.tool_name) : []
      denied = [...new Set([...denied, ...names.filter(name => typeof name === 'string')])]
    }
  }
  stream?.setEncoding('utf8')
  stream?.on('data', chunk => {
    const lines = chunk.split('\n')
    for (const [i, part] of lines.entries()) {
      if (!skip) rest += part
      if (rest.length > LONGEST_LINE) { skip = true; rest = '' }
      if (i === lines.length - 1) break
      if (!skip) read(rest)
      rest = ''
      skip = false
    }
  })
  stream?.on('error', () => {})
  return {
    get report() { return { denied, ...(answer && !replied ? { answer } : {}) } },
    /** Wartet auf den Rest der Ausgabe. Ein Programm, das der Lauf offen lässt, hält das Ende nicht auf. */
    async rest() {
      if (!stream.readableEnded && !stream.destroyed) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 2000)
          for (const event of ['end', 'close']) stream.once(event, () => { clearTimeout(timer); resolve() })
        })
      }
      stream.destroy()
    }
  }
}

/** runs merkt sich laufende Prozesse, damit sie nach einem Absturz von Pinbase Desktop nicht weiterarbeiten. */
export function claudeClient(cwd, launch = spawn, { runs, find = findClaude, stop = stopTree,
  servers = launch === spawn ? pinbaseServers : () => [] } = {}) {
  let child, settled, run, current, halt, names, starting
  const closing = new AbortController()
  const ended = []
  // Das Ende gilt erst, wenn auch alles beendet ist, was der Lauf gestartet hat.
  const end = () => halt ??= stop(run).catch(() => {}).then(() => { child?.kill() })
  const sessions = new Map()
  return {
    get receiving() { return [...sessions.keys()].slice(-40) },
    get busy() { return !!child || !!starting },
    get endedVersion() { return ended[0]?.version },
    get endedFailure() { return ended[0]?.failure },
    /** Was Claude am Ende sagte, falls in Pinbase nichts ankam, und welche Werkzeuge abgelehnt wurden. Verlässt den Rechner nicht. */
    get endedReport() { return ended[0]?.report },
    acknowledgeEnd(version) { if (ended[0]?.version === version) ended.shift() },
    onSettled(callback) { settled = callback },
    available() { try { return !!find() } catch { return false } },
    /** Beendet nur den Lauf dieser Zustellversion, mit allem, was er gestartet hat. */
    stop(version) {
      if (!child || halt || !version || current !== version) return false
      void end()
      return true
    },
    close() {
      closing.abort()
      if (child) void end()
    },
    async dispatch(input, route) {
      if (sessions.get(input.id)?.version === input.version) throw new Error('duplicate')
      const session = input.reply ? (route ? route.threadId : sessions.get(input.id)?.session) : randomUUID()
      if (!session || child || starting) throw new Error('unavailable')
      route?.remember(session)
      const executable = launch === spawn ? find() : 'claude'
      if (!names?.length) {
        starting = true
        try { names = await servers(executable, cwd, {signal:closing.signal}) } finally { starting = false }
        if (closing.signal.aborted) throw new Error('unavailable')
      }
      const args = ['-p', '--permission-mode', 'default', '--output-format', 'stream-json', '--verbose',
        '--allowedTools', pinbaseTools(names.length ? names : usualServers).join(','),
        input.reply ? '--resume' : '--session-id', session]
      const started = born(() => launch(executable, args, {cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']}))
      child = started.child
      const output = readRun(child.stdout)
      run = started.run
      current = input.delivery ? input.version : undefined
      halt = undefined
      runs?.add(run)
      await new Promise((resolve, reject) => {
        child.once('error', () => { child = null; runs?.drop(run); reject(new Error('claude')) })
        const finished = status => {
          child = null
          runs?.drop(run)
          const {report} = output
          // Heißt Pinbase inzwischen anders, fragt der nächste Lauf neu nach.
          if (report.denied.some(name => ownCall.test(name))) names = undefined
          if (input.delivery) ended.push({version:input.version, report,
            failure:status ? 'AGENT' : report.denied.length ? 'APPROVAL' : 'UNCONFIRMED'})
          if (status) console.error('Claude Code · check the task in Pinbase')
          settled?.()
        }
        child.once('exit', status => {
          const waits = [halt, child.stdout && output.rest()].filter(Boolean)
          if (waits.length) void Promise.all(waits).then(() => finished(status))
          else finished(status)
        })
        child.stdin.on('error', reject)
        child.stdin.end(taskPrompt(input, session, cwd), error => {
          if (error) return reject(error)
          sessions.set(input.id, {session,version:input.version})
          resolve()
        })
      })
    }
  }
}

export async function receive(client, local, token, fetcher = fetch, allowed = () => true, routes, wake) {
  const { projectId, connectionId, machine, folder, tool, anchor, grant } = local
  const failed = local.failed ?? client.endedVersion
  const failure = local.failed ? local.failure : client.endedFailure
  const response = await fetcher(computerUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId, connectionId, machine, folder, tool, anchor, grant,
      // Ein beendeter Prozess meldet noch sein letztes Ergebnis, bekommt aber keinen Auftrag mehr.
      busy: client.busy || (client.offline ?? false) || !!local.occupied,
      // Free, but another agent works in the same folder right now.
      ...(local.hold ? { hold: true } : {}),
      receiving: client.receiving, bindings:routes?.bindings, failed, failure })
  })
  if (response.status === 401) return false
  if (!response.ok) throw new Error('offline')
  const { task, keep, stop } = await response.json()
  if (failed) client.acknowledgeEnd?.(failed)
  if (uuid(stop)) client.stop?.(stop)
  delete local.failed
  delete local.failure
  if (!task && routes && keep !== undefined) routes.keep(keep)
  if (task) {
    const input = delivery(task, projectId)
    try {
      if (!allowed()) throw Error('revoked')
      if (routes && keep !== undefined) routes.keep(keep)
      const route = input.binding && routes ? routes.prepare(input) : undefined
      if (input.binding && !route) throw Error('unknown')
      await client.dispatch(input,route)
    }
    catch (error) {
      local.failed = input.version
      local.failure = error.message === 'storage' ? 'STORAGE' : input.reply ? 'CHAT' : 'AGENT'
      if (input.reply && input.binding && ['unknown','missing'].includes(error.message)) {
        try { routes?.forget(input.binding) } catch { local.failure = 'STORAGE' }
      }
      console.error('Pinbase Agent Connector · start failed. Check your agent and task.')
    }
    wake?.()
  }
  return true
}

async function main() {
  const [projectId, connectionId, tool = 'codex', option] = process.argv.slice(2)
  if (!uuid(projectId) || !uuid(connectionId) || !['codex','claude'].includes(tool)
    || ![undefined,'--remember','--forget'].includes(option)) {
    throw new Error('usage')
  }
  const folder = await realpath(process.cwd())
  const local = { projectId, connectionId, machine: hostname(), folder, tool }
  const home = join(homedir(), '.pinbase', 'connect')
  const file = join(home, connectionId + '.device')
  const runsFile = join(home, connectionId + '.runs')
  if (option === '--forget') {
    for (const path of [file, runsFile]) await unlink(path).catch(e => { if (e.code !== 'ENOENT') throw e })
    console.log('Local pairing removed. Disconnect this folder in Pinbase Agents too.')
    return
  }
  const stored = await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e })
  const token = stored || randomBytes(32).toString('hex')
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('device')
  const runs = tool === 'claude' ? runBook(runsFile) : undefined
  await runs?.sweep()
  const client = tool === 'codex' ? await connectCodex(folder) : claudeClient(folder, undefined, {runs})
  const deadline = Date.now() + 600000
  let paired = !!stored
  console.log('Pinbase Agent Connector ·', local.machine, '·', folder, '·', tool)
  if (!paired) console.log('Confirm only in your own Pinbase Agents tab within 10 minutes:',
    pairing(connectionId, token).match(/.{4}/g).join('-'))
  try {
    let failures = 0
    while (!client.offline) {
      if (!paired && Date.now() >= deadline) { console.error('Pairing expired.'); break }
      let accepted
      try {
        accepted = await receive(client, local, token)
        failures = 0
      } catch {
        if (!failures++) console.error('Pinbase Agent Connector · offline. Retrying…')
        await delay(Math.min(60000, 5000 * failures))
        continue
      }
      if (!accepted && paired) {
        console.error('Access denied. Check the workspace or pair again after --forget.')
        break
      }
      if (accepted && !paired) {
        if (option === '--remember') {
          await mkdir(home, {recursive:true, mode:0o700})
          await writeFile(file, token, {mode:0o600, flag:'wx'})
        }
        paired = true
        console.log('Connected. Stop with Ctrl+C.')
      }
      await delay(paired ? 12000 : 4000)
    }
    while (client.busy && !client.offline) await delay(1000)
  } finally { client.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    if (process.argv.includes('claude')) console.error('Install the standalone Claude Code CLI, sign in and check claude --version. The desktop app alone is not sufficient.')
    console.error('Check Node 22+, the agent CLI, and your setup. Usage: node connect.mjs PROJECT_ID CONNECTION_ID codex|claude [--remember|--forget]')
    process.exitCode = 1
  })
}
