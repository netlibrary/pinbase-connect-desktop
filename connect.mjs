import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { hostname, homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve, win32 } from 'node:path'
import { accessSync, constants, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { execFile, spawn } from 'node:child_process'
import { runActivity } from './activity.mjs'
import { isChatOpen } from './chat-states.mjs'
import { claudeEnv, claudeNotes, deniedKind, deniedReason, desktopArguments, projectRules, terminalArguments, userOnly } from './claude-run.mjs'
import { connectCodex, sameFolder, taskPrompt } from './codex-client.mjs'
import { computerUrl, isTool, memoryUrl, serverName, serverNames, taskTools, toolNames } from './pinbase.mjs'
import { born, runBook, stopTree } from './process-tree.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
export const pairing = (connectionId, token) =>
  createHash('sha256').update(connectionId + ':' + token).digest('hex').slice(0, 20)

/** Name eines Chats, nur für die Anzeige. Er kann den Projektnamen enthalten und steht deshalb nie im Auftrag. */
export const chatTitle = title => typeof title === 'string' ? title.replace(/[\p{C}\s]+/gu,' ').trim().slice(0,120) : ''

export function delivery(data, projectId) {
  if (!uuid(projectId) || data?.projectId !== projectId || !uuid(data.id) || !uuid(data.version)
    || !(data.roleId === null || uuid(data.roleId)) || typeof data.reply !== 'boolean') throw new Error('invalid')
  const { id, version, roleId, free, repo, number, binding, discussion, title } = data
  if (binding !== undefined && !uuid(binding)) throw Error('invalid')
  if (free !== true && !(free === false && typeof repo === 'string' && /^[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/i.test(repo)
    && Number.isSafeInteger(number) && number > 0)) throw new Error('invalid')
  return { id, projectId, version, roleId, free, reply: data.reply, delivery: true,
    ...(binding ? {binding} : {}), ...(free ? {} : { repo, number }), ...(discussion === true ? {discussion} : {}),
    ...(chatTitle(title) ? {title:chatTitle(title)} : {}) }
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
export function findClaude() {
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

// The oldest version all arguments in claude-run.mjs were tried with
const oldestClaude = [2, 1, 330]

/** Runs a short command of Claude Code. Its output can name the account of the user and stays here. */
const claudeSays = (claude, args) => new Promise(resolve => {
  // In the home folder no project settings apply.
  execFile(claude, args, { cwd: homedir(), windowsHide: true, timeout: 20_000 }, (error, out) =>
    resolve({ code: error ? error.code : 0, out: String(out ?? '') }))
})

/**
 * Whether an agent can work for the Windows app: "missing", "old", "login", "failed" or "ready". Every state counts for a
 * minute. find() returns its program or throws, look(program) returns the state.
 */
export function readiness({ find, look, now = Date.now, absent = () => 'missing' }) {
  let known, pending
  return {
    /** The program the last state is about */
    get program() { return known?.program },
    /** While somebody watches the state, a shorter age makes it follow sooner. */
    async check(age = 60_000) {
      let program
      try { program = await find() } catch (error) {
        known = undefined
        return absent(error)
      }
      if (known?.program === program && now() - known.at < (known.refused ? 60_000 : age)) return known.state
      pending ??= look(program).then(state => known = { program, state, at: now() }).finally(() => { pending = undefined })
      return (await pending).state
    },
    /** A run could not sign in. The agent itself may still take an expired login for a valid one. */
    refused(program) { known = { program, state: 'login', at: now(), refused: true } }
  }
}
export function claudeReadiness({ find = findClaude, say = claudeSays, now } = {}) {
  const state = readiness({ find, now, async look(claude) {
    const version = /^(\d+)\.(\d+)\.(\d+)/.exec((await say(claude, ['--version'])).out)?.slice(1).map(Number)
    if (!version) return 'failed'
    const at = version.findIndex((part, i) => part !== oldestClaude[i])
    if (at >= 0 && version[at] < oldestClaude[at]) return 'old'
    const { code } = await say(claude, ['auth', 'status'])
    return code === 0 ? 'ready' : code === 1 ? 'login' : 'failed'
  } })
  const { refused } = state
  return Object.assign(state, { refused() { try { refused(find()) } catch {} } })
}
export const claudeState = claudeReadiness()
const claudeProblems = { missing: 'claude_missing', old: 'claude_old', login: 'claude_login', failed: 'claude' }

// So heißt Pinbase in Claude Code nach der üblichen Einrichtung: als Connector aus claude.ai oder als eigener Eintrag.
export const usualServers = ['claude.ai Pinbase', 'claude.ai Pinbase Agents', 'Pinbase', ...serverNames]

/** Namen der Server unter der Adresse von Pinbase aus der Ausgabe von „claude mcp list“ */
export const pinbaseNames = (list, address = memoryUrl) => list.split(/\r?\n/).flatMap(line => {
  const at = line.indexOf(': ' + address)
  return at > 0 && /^\/?(?:\?\S*)?(?: \(HTTP\))? - /.test(line.slice(at + 2 + address.length)) ? [line.slice(0, at)] : []
})
/** Namen, unter denen Claude Code Pinbase kennt. undefined, wenn sie sich nicht ermitteln lassen. */
export function pinbaseServers(claude, cwd, { signal } = {}) {
  return new Promise(resolve => {
    // Die Liste kann Zugänge fremder Server enthalten. Sie bleibt im Speicher, weiter geht nur der Name.
    // Zum Prüfen startet Claude Code jeden Server, den es kennt. Die aus dem Projektordner gehören nicht dazu.
    execFile(claude, [...userOnly, 'mcp', 'list'], { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, signal },
      (error, out) => {
        const names = pinbaseNames(String(out ?? ''))
        resolve(error && !names.length ? undefined : names)
      })
  })
}

/** The repository a further working tree belongs to, nothing for any other folder */
async function mainRepository(folder) {
  const read = async file => (await readFile(file, 'utf8')).trim()
  try {
    const own = resolve(folder, (await read(join(folder, '.git'))).replace(/^gitdir:\s*/, ''))
    const shared = resolve(own, await read(join(own, 'commondir')))
    return [basename(shared) === '.git' ? dirname(shared) : shared]
  } catch { return [] }
}

/** Whether Claude Code has an entry for Pinbase that belongs to this project alone. Tasks cannot use it. */
export async function projectEntry(folder, dir = process.env.CLAUDE_CONFIG_DIR || homedir()) {
  try {
    const projects = Object.entries(JSON.parse(await readFile(join(dir, '.claude.json'), 'utf8')).projects)
    // Inside a repository the entry is filed under its root, for a further working tree under the main one.
    for (let at = folder, below; at !== below; below = at, at = dirname(at)) {
      for (const root of [at, ...await mainRepository(at)]) {
        const servers = projects.find(([path]) => sameFolder(path, root))?.[1]?.mcpServers ?? {}
        if (Object.values(servers).some(s => String(s?.url).replace(/\/?(?:\?.*)?$/, '') === memoryUrl)) return true
      }
    }
  } catch { /* Without a readable file nothing is known. */ }
  return false
}

/**
 * Die Werkzeuge von Pinbase unter jedem Namen, den Claude Code für sie kennt. Ohne Angabe sind es die beiden, die ein Auftrag
 * braucht. Alles andere bleibt bei den Regeln des Nutzers.
 */
export function pinbaseTools(servers, tools = taskTools) {
  return servers.flatMap(name => {
    // Dieselbe Umschreibung wie in Claude Code. Bei Connectoren aus claude.ai fasst es Unterstriche zusammen.
    let id = name.replace(/[^a-zA-Z0-9_-]/g, '_')
    if (name.startsWith('claude.ai ')) id = id.replace(/_+/g, '_').replace(/^_|_$/g, '')
    return tools.map(tool => `mcp__${id}__${tool}`)
  })
}

const taskCall = name => /^mcp__.+__/.test(name) && isTool('task', name.split('__').at(-1))
const ownCall = new RegExp('__(?:' + taskTools.join('|') + ')$')
const LONGEST_LINE = 16 * 1024 * 1024
// Pinbase keeps 4000 characters of an answer and shows that the rest is missing.
const LONGEST_ANSWER = 5000
/**
 * Liest die Ausgabe von Claude Code mit. Behalten werden nur die letzte Antwort und die Namen abgelehnter Werkzeuge,
 * nie Befehle, Dateiinhalte oder andere Eingaben. Hat Claude in Pinbase geantwortet oder gefragt, entfällt die letzte Antwort.
 * login heißt, dass die Anmeldung bei Claude nicht mehr gilt. see(event) bekommt jedes Ereignis, siehe activity.mjs.
 */
export function readRun(stream, see) {
  let rest = '', skip = false, answer, denied = [], replied = false, login = false
  const calls = new Set()
  const read = line => {
    let event
    try { event = JSON.parse(line) } catch { return }
    see?.(event)
    const content = Array.isArray(event?.message?.content) ? event.message.content : []
    if (event?.type === 'assistant') {
      if (event.error === 'authentication_failed') login = true
      for (const c of content) {
        if (c?.type === 'tool_use' && taskCall(c.name) && ['finish', 'ask'].includes(c.input?.action)) calls.add(c.id)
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
    get report() { return { denied, ...(answer && !replied ? { answer } : {}), ...(login ? { login } : {}) } },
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

/**
 * runs merkt sich laufende Prozesse, damit sie nach einem Absturz von Pinbase Desktop nicht weiterarbeiten.
 * app is set by the Windows app: {mode, access, grant, starter, names, setups}. mode() returns what the user allows in this folder right
 * now, "read" or "edit". For access and grant see desktopArguments. starter is a program that ends everything Claude Code
 * has started together with it, see windows/Job.cs. names() asks Pinbase what it calls its tools, see toolNames. isOpen(chat) says
 * whether the user has a chat open, see chat-states.mjs.
 */
export function claudeClient(cwd, launch = spawn, { runs, find = findClaude, stop = stopTree, app, state = claudeState,
  servers = launch === spawn ? pinbaseServers : () => [], entry = launch === spawn ? projectEntry : () => false,
  isOpen = launch === spawn ? chat => isChatOpen(chat, app?.setups) : () => false, now = Date.now } = {}) {
  let child, settled, moved, watch, run, current, halt, names, starting, mode, lookedUp = -Infinity, told = false
  const closing = new AbortController()
  const ended = []
  // Das Ende gilt erst, wenn auch alles beendet ist, was der Lauf gestartet hat.
  // Der Starter der Windows-App nimmt beim Beenden sofort alles mit. Sonst müssen die Prozesse erst gesucht werden.
  const end = () => halt ??= app?.starter ? Promise.resolve(child.kill()) : stop(run).catch(() => {}).then(() => { child?.kill() })
  const sessions = new Map()
  async function lookUp(executable) {
    names = await servers(executable, cwd, {signal:closing.signal})
    lookedUp = now()
  }
  // Certain only if Claude Code has named its servers. An access it does not list may still work.
  async function withoutPinbase() {
    if (!names || names.length || !await entry(cwd)) return false
    if (!told) console.error('Claude Code · Pinbase is set up for this project only. Tasks need it for all projects:\n' +
      '  claude mcp add --transport http --scope user ' + serverName + ' ' + memoryUrl + '\nThen open claude, enter /mcp and sign in.')
    told = true
    return true
  }
  return {
    get receiving() { return [...sessions.keys()].slice(-40) },
    get busy() { return !!child || !!starting },
    get endedVersion() { return ended[0]?.version },
    get endedFailure() { return ended[0]?.failure },
    /** Was der laufende Auftrag gerade tut und geändert hat. Ohne Zustellversion gibt es keine Meldung. */
    get activity() { return child && current ? {run:current, now:watch.now, ...watch.changes} : undefined },
    get endedChanges() { return ended[0]?.changes },
    onActivity(callback) { moved = callback },
    /** Was Claude am Ende sagte, falls in Pinbase nichts ankam, und welche Werkzeuge abgelehnt wurden. Was davon hinausgeht, steht bei ending. */
    get endedReport() { return ended[0]?.report },
    acknowledgeEnd(version) { if (ended[0]?.version === version) ended.shift() },
    onSettled(callback) { settled = callback },
    /** Why it cannot start right now. Throws "claude_rules" if the rules of the project cannot be read. */
    async problem() {
      if (app) {
        const problem = claudeProblems[await state.check()]
        if (problem) return problem
      } else {
        let executable
        try { executable = find() } catch { return 'claude' }
        if (!names?.length && now() - lookedUp >= 60_000 && await entry(cwd)) await lookUp(executable)
        if (await withoutPinbase()) return 'memory'
      }
      await projectRules(cwd)
    },
    /** Beendet nur den Lauf dieser Zustellversion, mit allem, was er gestartet hat. */
    stop(version) {
      if (!child || halt || !version || current !== version) return false
      void end()
      return true
    },
    /** Ends a run that may still change files although the user has limited the folder to reading. It reports its end as usual. */
    enforce() { if (child && mode === 'edit' && app.mode() !== 'edit') void end() },
    close() {
      closing.abort()
      if (child) void end()
    },
    async dispatch(input, route) {
      if (sessions.get(input.id)?.version === input.version) throw new Error('duplicate')
      const session = input.reply ? (route ? route.threadId : sessions.get(input.id)?.session) : randomUUID()
      if (!session || child || starting) throw new Error('unavailable')
      const executable = launch === spawn ? find() : 'claude'
      let rules, tools
      starting = true
      try {
        if (!app && !names?.length) {
          await lookUp(executable)
          if (await withoutPinbase()) throw new Error('memory')
        }
        rules = await projectRules(cwd)
        tools = await app?.names?.().catch(() => {})
        // Two programs in one chat lose messages. The user can deliver it again when the chat is closed.
        if (input.reply && await isOpen(session)) throw new Error('open')
      } finally { starting = false }
      if (closing.signal.aborted) throw new Error('unavailable')
      mode = app?.mode()
      const args = ['-p', '--output-format', 'stream-json', '--verbose',
        ...(app ? desktopArguments({...app, mode}, rules) : terminalArguments(rules)),
        '--allowedTools', pinbaseTools(app ? [serverName] : names?.length ? names : usualServers).join(','),
        // The user finds the new chat under this name. Older versions from the terminal may not know the option.
        ...(app && !input.reply && input.title ? ['--name=' + input.title] : []),
        input.reply ? '--resume' : '--session-id', session]
      route?.remember(session)
      const started = born(() => launch(app?.starter ?? executable, app?.starter ? ['--run', executable, ...args] : args,
        {cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
          env: {...process.env, ...claudeEnv, ...(app ? { PINBASE_DESKTOP_TASK: '1' } : {})}}))
      child = started.child
      watch = runActivity(cwd, () => moved?.())
      const output = readRun(child.stdout, watch.claude)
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
          // In der Abstimmung lesen auch andere mit. Dort steht nur, was Claude selbst über Pinbase schreibt.
          if (input.discussion) delete report.answer
          // Heißt Pinbase inzwischen anders, fragt der nächste Lauf neu nach.
          if (report.denied.some(name => ownCall.test(name))) names = undefined
          if (report.login) state.refused()
          if (input.delivery) ended.push({version:input.version, report, changes:watch.changes,
            failure:status ? 'AGENT' : report.denied.length ? deniedReason(mode, report.denied) : 'UNCONFIRMED'})
          if (status) console.error('Claude Code · check the task in Pinbase')
          settled?.()
        }
        child.once('exit', (code, signal) => {
          const status = code ?? signal
          const waits = [halt, child.stdout && output.rest()].filter(Boolean)
          if (waits.length) void Promise.all(waits).then(() => finished(status))
          else finished(status)
        })
        child.stdin.on('error', reject)
        child.stdin.end([taskPrompt(input, session, cwd, tools), ...claudeNotes(mode, tools)].join('\n'), error => {
          if (error) return reject(error)
          sessions.set(input.id, {session,version:input.version})
          resolve()
        })
      })
    }
  }
}

/**
 * What Pinbase gets to know about the end of a run besides its cause: the last words of the agent if it did not answer in
 * Pinbase, and the kind of what was denied. Without this the user would wait for an answer that is there.
 */
function ending({ answer, denied = [] } = {}) {
  return { answer: answer?.slice(0, LONGEST_ANSWER), denied: deniedKind(denied) }
}

/** calls ruft Chats des Nutzers, siehe chat-calls.mjs. Ohne calls erfährt Pinbase, dass das hier nicht geht. */
export async function receive(client, local, token, fetcher = fetch, allowed = () => true, routes, wake, calls) {
  const { projectId, connectionId, machine, folder, tool, anchor, grant } = local
  const failed = local.failed ?? client.endedVersion
  const failure = local.failed ? local.failure : client.endedFailure
  const end = failed ? ending(local.failed ? local.report : client.endedReport) : {}
  // Ein beendeter Lauf nennt noch einmal alle Dateien, aber nicht mehr, was er gerade tut.
  const activity = failed ? {run:failed, ...(local.failed ? local.changes : client.endedChanges)} : client.activity
  const known = activity?.files && JSON.stringify([activity.run, activity.files, activity.total])
  if (!failed && known && known === local.known) {
    delete activity.files
    delete activity.total
  }
  // Nur ein Server, der gerade antwortet und Meldungen kennt, bekommt bei einem Wechsel einen zusätzlichen Abruf.
  delete local.reports
  // Ein beendeter Prozess meldet noch sein letztes Ergebnis, bekommt aber keinen Auftrag mehr.
  const busy = client.busy || (client.offline ?? false) || !!local.occupied || !!calls?.busy
  const called = calls?.called
  const response = await fetcher(computerUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId, connectionId, machine, folder, tool, anchor, grant,
      busy,
      // Free, but another agent works in the same folder right now.
      ...(local.hold ? { hold: true } : {}),
      // labels: Mit einem Auftrag sollen auch seine Art und der Name des Chats kommen.
      receiving: client.receiving, bindings:routes?.bindings, failed, failure, ...end, activity, labels: true,
      ...(calls ? { calls: true, ...(called ? { called } : {}) } : {}) })
  })
  if (response.status === 401) return false
  if (!response.ok) throw new Error('offline')
  const { task, keep, stop, activity:reports, call } = await response.json()
  if (reports === true) local.reports = true
  if (known) local.known = known
  if (failed) client.acknowledgeEnd?.(failed)
  if (called) calls.reported(called.id)
  if (uuid(stop)) client.stop?.(stop)
  delete local.failed
  delete local.failure
  delete local.changes
  delete local.report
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
  } else if (call && calls && !busy && !local.hold && allowed()) calls.start(call)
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
