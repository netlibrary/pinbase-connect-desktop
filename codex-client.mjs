import { hostname } from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { normalize, win32 } from 'node:path'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'
import { runActivity } from './activity.mjs'
import { inside } from './mcp-bridge.mjs'
import { isTool, memoryUrl, serverName, toolNames } from './pinbase.mjs'
import { born, stopTree } from './process-tree.mjs'

const uuid = value => typeof value === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)

// Die lokale Auswahl gilt nur für den laufenden Turn und die zugestellte Referenz.
// Die Pinbase-API prüft zusätzlich Verbindung, Rolle, Version und Eigentümer.
/** Pinbase nennt Agenten den Rechner „pc:<Name>“; beide Schreibweisen meinen diesen Rechner */
const isThisMachine = (name) => typeof name === 'string' && name.replace(/^pc:/, '') === hostname()

export function permitsTaskCall(params, context) {
  if (!context?.active || !params || !context.turnId || params.turnId !== context.turnId ||
    !context.threadId || params.threadId !== context.threadId || params.serverName !== serverName ||
    params.mode !== 'form' || params.requestedSchema?.type !== 'object' ||
    !params.requestedSchema.properties || Object.keys(params.requestedSchema.properties).length ||
    params.requestedSchema.required?.length) return false
  const meta = params._meta
  if (meta?.codex_approval_kind !== 'mcp_tool_call' || meta.codex_requires_user_input ||
      meta.codex_sensitive_action || meta.codex_strict_auto_review || meta.connector_id) return false
  const a = meta.tool_params
  const { input, projectId, threadId, cwd } = context
  if (!a || typeof a !== 'object' || Array.isArray(a) || !input?.delivery ||
      input.projectId !== projectId || !projectId || !input.id || !input.version) return false
  const only = (...keys) => Object.keys(a).every(k => keys.includes(k) ||
    (k === 'session_id' && context.sessionId && a.session_id === context.sessionId))
  if (isTool('start', meta.tool_name)) {
    return !context.started && only('project','role','client_session','session_id','machine','folder','os','goal','branch','role_chat') &&
      a.project === projectId && (a.role ?? null) === (input.roleId ?? null) &&
      a.client_session === threadId && (a.session_id === undefined || uuid(a.session_id)) &&
      // Mit dem Zugang von Pinbase Desktop sind Rechner und Ordner Pflicht.
      (a.machine === undefined ? !context.ownAccess : isThisMachine(a.machine)) &&
      (a.folder === undefined ? !context.ownAccess : a.folder === cwd) &&
      (a.role_chat === undefined || a.role_chat === false)
  }
  if (!isTool('task', meta.tool_name)) return false
  // Eine Aufgabe für ein anderes System startet erst, wenn der Nutzer sie in Pinbase sendet.
  // Ob ein Vorschlag zu diesem Chat gehört, prüft der Server.
  if (a.action === 'suggest') return only('action','id','question','subject','reason','tool','computer') &&
    (a.id === undefined || (uuid(a.id) && a.id !== input.id)) &&
    [a.tool, a.computer].some(target => typeof target === 'string' && target.trim())
  if (a.action === 'read' && a.id !== input.id) return uuid(a.id) && (a.session_id === undefined || uuid(a.session_id)) &&
    Object.keys(a).every(k => ['action','id','session_id'].includes(k))
  if (a.id !== input.id || (a.delivery !== undefined && a.delivery !== input.version)) return false
  switch (a.action) {
    case 'claim': return !input.reply && only('action','id','version') && a.version === input.version
    case 'read': return only('action','id','delivery')
    case 'continued': return input.reply === true && only('action','id','version') && a.version === input.version
    case 'ask': return only('action','id','delivery','question','options','subject')
    case 'finish': return only('action','id','delivery','result')
    default: return false
  }
}

/** Wie zu antworten ist, wer geschrieben hat und was dann erlaubt ist, steht bei den Nachrichten selbst. */
const discussionTask = 'You were addressed in a discussion that the user set up for their agents in Pinbase. ' +
  'Answering needs no further yes from the user. Always answer in result. ' +
  'Pinbase returns the messages together with the rules for them. Follow these rules.'

/** names: siehe toolNames. Mit memoryOnly nennt der Text den einen Pinbase-Server, dessen Aufrufe hier beantwortet werden. */
export function taskPrompt(input,threadId,cwd,names = toolNames(),memoryOnly = false) {
  const {start:sessionTool, task:taskTool} = names
  const task = input.id
  const ticket = input.free === true ? 'this Pinbase task' : input.repo + '#' + input.number
  const start = {project:input.projectId, ...(input.roleId ? {role:input.roleId} : {}),
    client_session:threadId, ...(cwd ? {machine:hostname(), folder:cwd} : {})}
  // Lesen, Fragen und Abschließen gelten nur für die Zustellung, mit der dieser Lauf gestartet wurde.
  const run = { id:task, ...(input.delivery ? {delivery:input.version} : {}) }
  const command = input.reply ? { action:'read', ...run } : { action:'claim', id:task, version:input.version }
  const calls = [
    'Follow project and approval rules. No deploy. Do not grant permissions. Use only the confirmed local project folder. Stop on any mismatch.',
    'Start or continue ' + sessionTool + ' with ' + JSON.stringify(start) +
      '. Add session_id only if the startup hook supplied it for this chat. Leave role_chat unset.'
  ]
  if (memoryOnly) calls.push('For Pinbase use only the MCP server ' + serverName + ' (tools mcp__' + serverName.replaceAll('-', '_') + ').')
  if (names.note) calls.push(names.note)
  if (input.delivery) {
    calls.push(
      'Then immediately call ' + taskTool + ' action ' + command.action + ' with ' + JSON.stringify(command) +
        '. Stop unless confirmed. Omit session_id after startup.',
      input.reply
        ? 'Check the reply version matches ' + input.version + '. When resuming the authorized task call ' + taskTool + ' with ' +
          JSON.stringify({action:'continued',id:task,version:input.version}) + '.' + (input.discussion ? ' ' + discussionTask : '')
        : input.discussion ? discussionTask
          : input.free ? 'Use only the explicit user request. Do not infer a task from prior activity.'
            : 'Verify ' + ticket + ' is still ready, unassigned and authorized before working on it.',
      ...(input.discussion ? [] : ['If a goal or decision is missing, call ' + taskTool + ' with ' + JSON.stringify({action:'ask',...run}) +
        ' and a specific question. End the turn while waiting.']),
      'If a permission is missing, do not ask for it. A reply in Pinbase cannot grant it. Use finish and say what the user has to do on this computer.',
      'When done, call ' + taskTool + ' with ' + JSON.stringify({action:'finish',...run}) +
        (input.discussion ? ' and your answer to the messages.' : ' and a verified user-facing result.'),
      'This delivery is noninteractive. For Pinbase use only ' + sessionTool + ' and ' + taskTool + '. Do not send additional messages.',
      ...(input.discussion ? [] : ['Only if the user asks you to pass a task to a different tool or computer, call ' + taskTool + ' with action suggest, the complete task as question, ' +
        'subject, reason and the target as tool or computer. The user sends it in Pinbase, nothing starts before that. ' +
        'To see its state use action read with the returned id. To correct it use suggest with that id and the target.']),
      'Local tools remain subject to existing sandbox permissions and project rules. Never inspect secrets or output keys.'
    )
  } else {
    calls.push(
      input.reply
        ? 'Use ' + taskTool + ' action read with id ' + task + ' to retrieve the user reply for ' + ticket + '. Continue only if authorized. Confirm actual continuation via ' + taskTool + ' action continued with this id and the reply version from read.'
        : 'Call ' + taskTool + ' action claim with id ' + task + ' to retrieve ' + ticket + '. Stop unless confirmed. Verify ticket status and assignment before starting work.',
      'Report blocking questions via ' + taskTool + ' action ask for this id. End the turn while waiting. Use finish when done. If useful, then offer one concrete follow-up via ' + taskTool + ' action suggest without id. Wait for approval.'
    )
  }
  return calls.join('\n')
}

const canonical = path => {
  const trimmed = normalize(path).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? trimmed.replace(/^\\\\\?\\(?=[a-z]:\\)/i,'').toLowerCase() : trimmed
}
export const sameFolder = (a, b) => canonical(a) === canonical(b)
/** Ob ein Pfad der Ordner selbst ist oder darin liegt */
export const within = (folder, path) => typeof path === 'string' && inside(canonical(folder), canonical(path))

// The registered app can move on update. Never search the task's working directory.
async function registeredCodex() {
  const system = win32.join(process.env.SystemRoot, 'System32')
  const powershell = win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Import-Module "$PSHOME\\Modules\\Appx\\Appx.psd1" -ErrorAction Stop',
    "Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Select-Object -First 1 -ExpandProperty InstallLocation"
  ].join('; ')
  const { stdout } = await promisify(execFile)(powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, cwd: system, timeout: 8000, maxBuffer: 8192 })
  return stdout.trim()
}

async function isFile(path) {
  try { return (await stat(path)).isFile() }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
    throw error
  }
}

export async function windowsCodex(path, lookup = registeredCodex, exists = isFile) {
  const local = dir => /^[a-z]:[\\/]/i.test(dir)
  let blocked = false
  for (const entry of path.split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1')
    if (!local(dir)) continue
    const exe = win32.join(dir, 'codex.exe')
    try { if (await exists(exe)) return exe }
    catch { blocked = true }
  }
  try {
    const root = await lookup()
    if (local(root)) {
      const exe = win32.join(root, 'app', 'resources', 'codex.exe')
      if (await exists(exe)) return exe
    }
  } catch { blocked = true }
  throw Error(blocked ? 'codex_start' : 'codex_missing')
}

let discovery
/** Program for Codex on Windows. The result counts for a minute, but only for the same PATH. */
export function findCodex(age = 60_000) {
  const path = process.env.PATH || ''
  if (discovery?.path !== path || Date.now() - discovery.at >= age) {
    discovery = { path, at: Date.now(), result: windowsCodex(path) }
  }
  return discovery.result
}

// One status request opens a separate MCP connection. Only reuse a successful
// tool inventory within this app-server. Authentication and grants stay live.
export function toolInventory(probe, now = () => performance.now()) {
  let validUntil = 0, pending
  return {
    clear() { validUntil = 0; pending = undefined },
    async ready() {
      if (now() < validUntil) return true
      if (pending) return pending
      const current = pending = Promise.resolve().then(probe)
      try {
        const available = await current
        if (available && pending === current) validUntil = now() + 180_000
        return available
      } finally {
        if (pending === current) pending = undefined
      }
    }
  }
}

// Nur eigene, lokal zugeordnete Chats dieses Arbeitsorts. env enthält den Zugang von Pinbase Desktop und geht
// ausschließlich an diesen Prozess.
export async function connectCodex(cwd, executable = 'codex', args = ['app-server', '--listen', 'stdio://'], approvedProject, signal, env) {
  if (process.platform === 'win32' && executable === 'codex') executable = await findCodex()
  let child, run
  try {
    // Every request for approval is answered here. The variable keeps the hook "Let me know" from asking the user for a yes.
    ({ child, run } = born(() => spawn(executable, args, { cwd, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, ...env, PINBASE_REMOTE: '1' } })))
  } catch { throw Error('codex_start') }
  const pending = new Map()
  const turns = new Map()
  // Die letzten Worte je Turn. Hat Codex in Pinbase geantwortet oder gefragt, zählen sie nicht.
  const words = new Map()
  const permissions = new Map()
  const ended = []
  // Nur eine unverändert unbestätigte Zustellung kann der Server als fehlgeschlagen markieren.
  let settled
  // Verfolgt den laufenden Auftrag, siehe activity.mjs. moved hört, wenn er etwas anderes tut.
  let watch, moved
  // Zustellversion, die gerade startet, und der angeforderte Stopp. Danach nimmt dieser Prozess nichts mehr an.
  let starting, halt
  // Solange turn/start läuft: Anfragen des neuen Turns. Codex schickt sie oft zusammen mit der Antwort, also bevor seine Rechte feststehen.
  let held
  // So nennt der Server seine Werkzeuge.
  let names
  const finish = (id, status) => {
    // Gemeldet wird das Ende erst, wenn auch alles beendet ist, was der Lauf gestartet hat.
    if (halt && !halt.over && !offline && turns.get(id)?.version === halt.version) {
      endProcess()
      return true
    }
    const denied = permissions.get(id)?.denied
    if (denied || status !== 'completed') inventory.clear()
    permissions.delete(id)
    const version = turns.get(id)?.version
    const {text, replied} = words.get(id) ?? {}
    // Kommt das Ende vor der Antwort auf den Start, folgt es gleich noch einmal.
    if (turns.has(id)) words.delete(id)
    if (version) ended.push({version, changes:watch?.changes, ...(text && !replied && status === 'completed' && !turns.get(id).discussion ? {report:{answer:text}} : {}), failure:denied ? 'APPROVAL' : status === 'completed' ? 'UNCONFIRMED' : 'AGENT'})
    if (!turns.delete(id)) return false
    settled?.()
    return true
  }
  const completed = new Map()
  const sessions = new Map()
  let counter = 0
  let offline = false
  let busy = false
  const send = data => child.stdin.write(JSON.stringify(data) + '\n')
  const call = (method, params) => new Promise((resolve, reject) => {
    if (offline) return reject(new Error('offline'))
    const id = ++counter
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error('timeout'))
    }, 20_000)
    pending.set(id, msg => {
      clearTimeout(timeout)
      if (msg.error) {
        const message = msg.error.message ?? ''
        if (method === 'thread/resume' && /(?:thread|rollout) (?:not found|does not exist)|no rollout found|unknown thread/i.test(message))
          reject(Error('missing'))
        else if (method === 'thread/resume' && /active writer/i.test(message)) reject(Error('open'))
        else reject(Error(method === 'command/exec' && message.includes('registered Core process has no package identity')
          ? 'windows-identity' : 'codex'))
      }
      else resolve(msg.result)
    })
    send({ id, method, params })
  })
  const inventory = toolInventory(async () => {
    const status = await call('mcpServerStatus/list', { limit: 100 })
    const found = status.data?.filter(s => !approvedProject || s.name === serverName)
      .map(s => toolNames(Object.keys(s.tools ?? {}))).find(s => s.start && s.task)
    names = found ?? names
    return !!found
  })
  function endProcess() {
    if (halt.over) return
    clearTimeout(halt.timer)
    halt.over = stopTree(run).catch(() => {}).then(() => { child.kill() })
  }
  // Ein Chat des Nutzers, den Pinbase nur anspricht, hat keinen Auftrag.
  let addressed = false
  const interrupt = () => {
    const [turnId, turn] = [...turns].find(([, t]) => t.version === halt.version) ?? []
    if (turnId) call('turn/interrupt', { threadId: turn.threadId, turnId }).catch(() => {})
  }
  const disconnected = () => {
    offline = true
    clearTimeout(halt?.timer)
    inventory.clear()
    for (const id of turns.keys()) finish(id)
    for (const handle of pending.values()) handle({ error: true })
    pending.clear()
  }
  let startFailure, conflict = false
  child.once('error', error => {
    startFailure = error.code === 'ENOENT' ? 'codex_missing' : 'codex_start'
    disconnected()
  })
  child.once('exit', () => halt?.over ? halt.over.then(disconnected) : disconnected())
  child.stdin.on('error', disconnected)
  createInterface({ input: child.stdout }).on('line', line => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    watch?.codex(msg.method, msg.params)
    if (msg.method === 'item/completed' && msg.params?.turnId) said(msg.params)
    if (msg.method === 'turn/completed') {
      if (!finish(msg.params.turn.id,msg.params.turn.status) && busy) completed.set(msg.params.turn.id,msg.params.turn.status)
      console.log('Codex · ' + msg.params.turn.status)
    }
    // Ein anderer Server trägt denselben Namen. Codex meldet das nur hier, danach scheitert jeder Aufruf.
    if (msg.method === 'configWarning' && JSON.stringify(msg.params ?? '').includes('mcp_servers.' + serverName)) conflict = true
    if (msg.id === undefined) return
    if (msg.method) {
      if (held && msg.params?.turnId && !permissions.has(msg.params.turnId)) held.push(msg)
      else answer(msg)
    } else {
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    }
  })
  function said({ turnId, item }) {
    const last = words.get(turnId) ?? {}
    if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) last.text = item.text.trim()
    else if (item?.type === 'mcpToolCall' && isTool('task', item.tool)) {
      if (item.status === 'completed' && ['finish', 'ask'].includes(item.arguments?.action)) last.replied = true
    // Kommt danach noch Arbeit, war es eine Zwischenmeldung.
    } else if (['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'].includes(item?.type)) delete last.text
    else return
    words.set(turnId, last)
  }
  /** Beantwortet eine Anfrage von Codex. */
  function answer(msg) {
    const scope = permissions.get(msg.params?.turnId)
    if (msg.method === 'mcpServer/elicitation/request' && permitsTaskCall(msg.params,scope)) {
      if (isTool('start', msg.params._meta.tool_name)) {
        scope.started = true
        scope.sessionId = msg.params._meta.tool_params.session_id
      }
      send({ id:msg.id, result:{action:'accept',content:{},_meta:null} })
      return
    }
    // Einen abgelehnten Aufruf von Pinbase kann der Nutzer am Rechner nicht freigeben. Er gilt nicht als fehlendes Recht.
    const own = msg.method === 'mcpServer/elicitation/request' && msg.params?.serverName === serverName
    if (scope && !own) scope.denied = true
    console.error('Codex · ' + (own ? 'Pinbase call declined' : msg.method === 'mcpServer/elicitation/request' ? 'MCP approval required' : 'Interactive request declined'))
    send({ id: msg.id, error: { code: -32601, message: addressed
      ? 'This permission can only be given on the computer. Do not ask for it. Go on without it.'
      : own
      ? 'This call is not available in this delivery. Use only the calls named in the task.'
      : 'This permission can only be given on the computer. Do not ask for it. If you cannot continue without it, use ' + (names ?? toolNames()).task + ' action finish and say what the user has to do there.' } })
  }
  function release() {
    const waiting = held ?? []
    held = undefined
    waiting.forEach(answer)
  }
  try {
    await call('initialize', { clientInfo: { name: 'pinbase_local', title: 'Pinbase', version: '1' } })
    send({ method: 'initialized' })
  } catch (e) {
    child.kill()
    throw Error(conflict ? 'memory_conflict' : startFailure ?? (e.message === 'timeout' ? 'codex_timeout' : 'codex_start'))
  }
  return {
    async signedIn() {
      const status = await call('account/read', { refreshToken: false })
      const signedIn = !status.requiresOpenaiAuth || !!status.account
      if (!signedIn) inventory.clear()
      return signedIn
    },
    async checkWorkspace() {
      const result = await call('command/exec', {
        command: [process.execPath, '-p', 'process.cwd()'], cwd, timeoutMs: 5000,
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false,
          excludeTmpdirEnvVar: true, excludeSlashTmp: true }
      })
      if (result.exitCode !== 0 || !result.stdout || !sameFolder(result.stdout.trim(),cwd)) throw new Error('workspace')
    },
    get endedVersion() { return ended[0]?.version },
    get endedFailure() { return ended[0]?.failure },
    get endedChanges() { return ended[0]?.changes },
    /** Was Codex am Ende sagte, falls in Pinbase nichts ankam */
    get endedReport() { return ended[0]?.report },
    /** Was der laufende Auftrag gerade tut und geändert hat. Ohne Zustellversion gibt es keine Meldung. */
    get activity() {
      const version = starting ?? [...turns.values()][0]?.version
      return version && watch ? {run:version, now:watch.now, ...watch.changes} : undefined
    },
    onActivity(callback) { moved = callback },
    acknowledgeEnd(version) { if (ended[0]?.version === version) ended.shift() },
    onSettled(callback) { settled = callback },
    memoryReady: () => inventory.ready(),
    get conflict() { return conflict },
    /** Andere eingeschaltete Einträge des Nutzers für dieselbe Adresse */
    async otherMemory() {
      const { config } = await call('config/read', { cwd, includeLayers: false })
      return Object.entries(config?.mcp_servers ?? {}).filter(([name, server]) => name !== serverName &&
        /^[A-Za-z0-9_-]{1,64}$/.test(name) && server?.enabled !== false &&
        typeof server?.url === 'string' && server.url.replace(/\/$/, '') === memoryUrl).map(([name]) => name)
    },
    /** Beendet nur den Lauf dieser Zustellversion, mit allem, was er gestartet hat. */
    stop(version) {
      if (offline || halt || !version || ![starting, ...[...turns.values()].map(t => t.version)].includes(version)) return false
      halt = { version, timer: setTimeout(endProcess, 10_000) }
      interrupt()
      return true
    },
    hooks: async cwds => (await call('hooks/list', { cwds })).data,
    /** Beendet den Prozess. Mitten in einem Lauf sofort und mit allem, was er gestartet hat. */
    close() {
      if (offline || !(busy || turns.size)) return child.kill()
      halt ??= {}
      endProcess()
    },
    /** Name eines Chats, auch wenn ihn gerade ein anderes Programm offen hat. Ohne vergebenen Namen null. */
    chatName: async threadId => (await call('thread/read', { threadId })).thread.name,
    /**
     * Setzt einen Chat des Nutzers mit dessen eigenen Rechten fort und liefert seinen Namen. Wirft „open“, solange ihn ein
     * anderes Programm offen hat, und „missing“, wenn es ihn hier nicht gibt.
     */
    async address(threadId, text) {
      if (offline) throw new Error('offline')
      if (busy || turns.size || halt) throw new Error('busy')
      busy = addressed = true
      try {
        const { thread } = await call('thread/resume', { threadId, excludeTurns: true })
        if (thread.id !== threadId || !within(cwd, thread.cwd)) throw new Error('missing')
        if (thread.status.type !== 'idle') throw new Error('open')
        const { turn } = await call('turn/start', { threadId, input: [{ type: 'text', text }] })
        turns.set(turn.id, {version:null, threadId})
        const early = completed.get(turn.id)
        if (completed.delete(turn.id) || ['completed','failed','interrupted'].includes(turn.status)) finish(turn.id,early || turn.status)
        return thread.name
      } finally { busy = false }
    },
    get busy() { return busy || turns.size > 0 || (!!halt && !offline) },
    get offline() { return offline },
    /** Ob der Prozess einen Chat offen hält, den so lange kein anderes Programm öffnen kann */
    get holdsChat() { return sessions.size > 0 },
    get receiving() { return [...sessions.keys()].slice(-40) },
    async dispatch(input, route) {
      if (offline) throw new Error('offline')
      if (busy || turns.size || halt) throw new Error('busy')
      const previous = sessions.get(input.id)
      if (previous?.versions.has(input.version) || (!input.reply && previous && !input.delivery)) throw new Error('duplicate')
      const threadId = route ? route.threadId : previous?.threadId
      if (input.reply && !threadId) throw new Error('unknown')
      busy = true
      starting = input.delivery ? input.version : undefined
      watch = starting && runActivity(cwd, () => moved?.())
      try {
        const { thread } = input.reply
          ? await call('thread/resume', { threadId, excludeTurns: true, cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write' })
          : await call('thread/start', { cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write' })
        if ((thread.cwd && !sameFolder(thread.cwd,cwd)) || (input.reply && thread.id !== threadId)) throw new Error('unknown')
        if (thread.status.type !== 'idle') throw new Error('busy')
        route?.remember(thread.id)
        // Ohne Namen zeigt Codex den Anfang des Auftrags als Titel. Ein Name, den der Nutzer später vergibt, bleibt.
        if (!input.reply && input.title) void call('thread/name/set', { threadId: thread.id, name: input.title }).catch(() => {})
        const session = { threadId: thread.id, versions: previous?.versions ?? new Set() }
        sessions.set(input.id, session)
        // Auch bei verlorener Antwort keinen zweiten Start auslösen.
        session.versions.add(input.version)
        if (halt) throw new Error('stopped')
        await inventory.ready().catch(() => {})
        if (halt) throw new Error('stopped')
        const text = taskPrompt(input,thread.id,cwd,names,!!approvedProject)
        held = []
        const { turn } = await call('turn/start', { threadId: thread.id, input: [{ type: 'text', text }] })
        if (approvedProject && input.delivery) {
          permissions.set(turn.id, {active:true, threadId:thread.id, turnId:turn.id, input, cwd, projectId:approvedProject, ownAccess:!!env})
        }
        turns.set(turn.id, {version:input.delivery ? input.version : null, threadId:thread.id, discussion:input.discussion})
        release()
        if (halt) interrupt()
        const early = completed.get(turn.id)
        if (completed.delete(turn.id) || ['completed','failed','interrupted'].includes(turn.status)) finish(turn.id,early || turn.status)
        return thread.id
      } finally {
        release()
        busy = false
        starting = undefined
        if (halt && !turns.size) endProcess()
      }
    }
  }
}
