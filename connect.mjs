import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { hostname, homedir } from 'node:os'
import { delimiter, isAbsolute, join, win32 } from 'node:path'
import { accessSync, constants, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { connectCodex, taskPrompt } from './codex-client.mjs'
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

/** runs merkt sich laufende Prozesse, damit sie nach einem Absturz von Pinbase Desktop nicht weiterarbeiten. */
export function claudeClient(cwd, launch = spawn, { runs, find = findClaude, stop = stopTree } = {}) {
  let child, settled, run, current, halt
  const ended = []
  // Das Ende gilt erst, wenn auch alles beendet ist, was der Lauf gestartet hat.
  const end = () => halt ??= stop(run).catch(() => {}).then(() => { child?.kill() })
  const sessions = new Map()
  return {
    get receiving() { return [...sessions.keys()].slice(-40) },
    get busy() { return !!child },
    get endedVersion() { return ended[0]?.version },
    get endedFailure() { return ended[0]?.failure },
    acknowledgeEnd(version) { if (ended[0]?.version === version) ended.shift() },
    onSettled(callback) { settled = callback },
    available() { try { return !!find() } catch { return false } },
    /** Beendet nur den Lauf dieser Zustellversion, mit allem, was er gestartet hat. */
    stop(version) {
      if (!child || halt || !version || current !== version) return false
      void end()
      return true
    },
    close() { if (child) void end() },
    async dispatch(input, route) {
      if (sessions.get(input.id)?.version === input.version) throw new Error('duplicate')
      const session = input.reply ? (route ? route.threadId : sessions.get(input.id)?.session) : randomUUID()
      if (!session || child) throw new Error('unavailable')
      route?.remember(session)
      const args = ['-p', '--permission-mode', 'default', input.reply ? '--resume' : '--session-id', session]
      const executable = launch === spawn ? find() : 'claude'
      const started = born(() => launch(executable, args, {cwd, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore']}))
      child = started.child
      run = started.run
      current = input.delivery ? input.version : undefined
      halt = undefined
      runs?.add(run)
      await new Promise((resolve, reject) => {
        child.once('error', () => { child = null; runs?.drop(run); reject(new Error('claude')) })
        const finished = status => {
          child = null
          runs?.drop(run)
          if (input.delivery) ended.push({version:input.version, failure:status ? 'AGENT' : 'UNCONFIRMED'})
          if (status) console.error('Claude Code · check the task in Pinbase')
          settled?.()
        }
        child.once('exit', status => halt ? halt.then(() => finished(status)) : finished(status))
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
  const response = await fetcher('https://api.pinbase.app/mcp/computer', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId, connectionId, machine, folder, tool, anchor, grant,
      // Ein beendeter Prozess meldet noch sein letztes Ergebnis, bekommt aber keinen Auftrag mehr.
      busy: client.busy || (client.offline ?? false),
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
