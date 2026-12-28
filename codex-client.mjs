import { hostname } from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { normalize, win32 } from 'node:path'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'

// Die lokale Auswahl gilt nur für den laufenden Turn und die zugestellte Referenz.
// Die Pinbase-API prüft zusätzlich Verbindung, Rolle, Version und Eigentümer.
/** Pinbase nennt Agenten den Rechner „pc:<Name>“; beide Schreibweisen meinen diesen Rechner */
const isThisMachine = (name) => typeof name === 'string' && name.replace(/^pc:/, '') === hostname()

export function permitsTaskCall(params, context) {
  if (!context?.active || !params || !context.turnId || params.turnId !== context.turnId ||
    !context.threadId || params.threadId !== context.threadId || params.serverName !== 'pinbase-memory' ||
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
  if (meta.tool_name === 'memory_session_start') {
    return !context.started && only('project','role','client_session','session_id','machine','folder','os','goal','branch','role_chat') &&
      a.project === projectId && (a.role ?? null) === (input.roleId ?? null) &&
      a.client_session === threadId && (a.session_id === undefined || /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(a.session_id)) &&
      (a.machine === undefined || isThisMachine(a.machine)) && (a.folder === undefined || a.folder === cwd) &&
      (a.role_chat === undefined || a.role_chat === false)
  }
  if (meta.tool_name !== 'memory_task' || a.id !== input.id) return false
  switch (a.action) {
    case 'claim': return !input.reply && only('action','id','version') && a.version === input.version
    case 'read': return only('action','id')
    case 'continued': return input.reply === true && only('action','id','version') && a.version === input.version
    case 'ask': return only('action','id','question','options','subject')
    case 'finish': return only('action','id','result')
    default: return false
  }
}

export function taskPrompt(input,threadId,cwd) {
  const task = input.id
  const ticket = input.free === true ? 'this Pinbase task' : input.repo + '#' + input.number
  const start = {project:input.projectId, ...(input.roleId ? {role:input.roleId} : {}),
    client_session:threadId, ...(cwd ? {machine:hostname(), folder:cwd} : {})}
  const command = { action:input.reply ? 'read' : 'claim', id:task, ...(!input.reply ? {version:input.version} : {}) }
  const calls = [
    'Follow project and approval rules. No deploy. Do not grant permissions. Use only the confirmed local project folder. Stop on any mismatch.',
    'Start or continue memory_session_start with ' + JSON.stringify(start) +
      '. Add session_id only if the startup hook supplied it for this chat. Leave role_chat unset.'
  ]
  if (input.delivery) {
    calls.push(
      'Then immediately call memory_task action ' + command.action + ' with ' + JSON.stringify(command) +
        '. Stop unless confirmed. Omit session_id after startup.',
      input.reply
        ? 'Check the reply version matches ' + input.version + '. When resuming the authorized task call memory_task with ' +
          JSON.stringify({action:'continued',id:task,version:input.version}) + '.'
        : input.free ? 'Use only the explicit user request. Do not infer a task from prior activity.'
          : 'Verify ' + ticket + ' is still ready, unassigned and authorized before working on it.',
      'If a goal, permission or decision is missing, call memory_task with action ask, this id and a specific question. End the turn while waiting.',
      'When done, call memory_task with action finish, this id and a short verified user-facing result.',
      'This delivery is noninteractive. For Pinbase use only memory_session_start and memory_task. Do not send suggestions or additional messages.',
      'Local tools remain subject to existing sandbox permissions and project rules. Never inspect secrets or output keys.'
    )
  } else {
    calls.push(
      input.reply
        ? 'Use memory_task action read with id ' + task + ' to retrieve the user reply for ' + ticket + '. Continue only if authorized. Confirm actual continuation via memory_task action continued with this id and the reply version from read.'
        : 'Call memory_task action claim with id ' + task + ' to retrieve ' + ticket + '. Stop unless confirmed. Verify ticket status and assignment before starting work.',
      'Report blocking questions via memory_task action ask for this id. End the turn while waiting. Use finish when done. If useful, then offer one concrete follow-up via memory_task action suggest without id. Wait for approval.'
    )
  }
  return calls.join('\n')
}

export function sameFolder(a, b) {
  const canonical = path => {
    const trimmed = normalize(path).replace(/[\\/]+$/, '')
    return process.platform === 'win32' ? trimmed.replace(/^\\\\\?\\(?=[a-z]:\\)/i,'').toLowerCase() : trimmed
  }
  return canonical(a) === canonical(b)
}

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
function resolveCodex() {
  if (!discovery || Date.now() >= discovery.until) {
    discovery = { until: Date.now() + 60_000, result: windowsCodex(process.env.PATH || '') }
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

// Nur eigene, lokal zugeordnete Chats dieses Arbeitsorts.
export async function connectCodex(cwd, executable = 'codex', args = ['app-server', '--listen', 'stdio://'], approvedProject, signal) {
  if (process.platform === 'win32' && executable === 'codex') executable = await resolveCodex()
  let child
  try {
    // Every request for approval is answered here. The variable keeps the hook "Let me know" from asking the user for a yes.
    child = spawn(executable, args, { cwd, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, PINBASE_REMOTE: '1' } })
  } catch { throw Error('codex_start') }
  const pending = new Map()
  const turns = new Map()
  const permissions = new Map()
  const ended = []
  // Nur eine unverändert unbestätigte Zustellung kann der Server als fehlgeschlagen markieren.
  let settled
  const finish = (id, status) => {
    const denied = permissions.get(id)?.denied
    if (denied || status !== 'completed') inventory.clear()
    permissions.delete(id)
    const version = turns.get(id)
    if (version) ended.push({version, failure:denied ? 'APPROVAL' : status === 'completed' ? 'UNCONFIRMED' : 'AGENT'})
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
        else reject(Error(method === 'command/exec' && message.includes('registered Core process has no package identity')
          ? 'windows-identity' : 'codex'))
      }
      else resolve(msg.result)
    })
    send({ id, method, params })
  })
  const inventory = toolInventory(async () => {
    const status = await call('mcpServerStatus/list', { limit: 100 })
    return !!status.data?.some(s => (!approvedProject || s.name === 'pinbase-memory') &&
      ['memory_session_start', 'memory_task'].every(k => Object.hasOwn(s.tools || {}, k)))
  })
  const disconnected = () => {
    offline = true
    inventory.clear()
    for (const id of turns.keys()) finish(id)
    for (const handle of pending.values()) handle({ error: true })
    pending.clear()
  }
  let startFailure
  child.once('error', error => {
    startFailure = error.code === 'ENOENT' ? 'codex_missing' : 'codex_start'
    disconnected()
  })
  child.once('exit', disconnected)
  child.stdin.on('error', disconnected)
  createInterface({ input: child.stdout }).on('line', line => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.method === 'turn/completed') {
      if (!finish(msg.params.turn.id,msg.params.turn.status) && busy) completed.set(msg.params.turn.id,msg.params.turn.status)
      console.log('Codex · ' + msg.params.turn.status)
    }
    if (msg.id === undefined) return
    if (msg.method) {
      const scope = permissions.get(msg.params?.turnId)
      if (msg.method === 'mcpServer/elicitation/request' && permitsTaskCall(msg.params,scope)) {
        if (msg.params._meta.tool_name === 'memory_session_start') {
          scope.started = true
          scope.sessionId = msg.params._meta.tool_params.session_id
        }
        send({ id:msg.id, result:{action:'accept',content:{},_meta:null} })
        return
      }
      // Für sonstige Rückfragen ist eine eigene Entscheidung erforderlich.
      if (scope) scope.denied = true
      console.error('Codex · ' + (msg.method === 'mcpServer/elicitation/request' ? 'MCP approval required' : 'Interactive request declined'))
      send({ id: msg.id, error: { code: -32601, message: 'Interactive approval required. Ask the user in Pinbase.' } })
    } else {
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    }
  })
  try {
    await call('initialize', { clientInfo: { name: 'pinbase_local', title: 'Pinbase', version: '1' } })
    send({ method: 'initialized' })
  } catch (e) {
    child.kill()
    throw Error(startFailure ?? (e.message === 'timeout' ? 'codex_timeout' : 'codex_start'))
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
    acknowledgeEnd(version) { if (ended[0]?.version === version) ended.shift() },
    onSettled(callback) { settled = callback },
    memoryReady: () => inventory.ready(),
    hooks: async cwds => (await call('hooks/list', { cwds })).data,
    close: () => child.kill(),
    get busy() { return busy || turns.size > 0 },
    get offline() { return offline },
    get receiving() { return [...sessions.keys()].slice(-40) },
    async dispatch(input, route) {
      if (offline) throw new Error('offline')
      if (busy || turns.size) throw new Error('busy')
      const previous = sessions.get(input.id)
      if (previous?.versions.has(input.version) || (!input.reply && previous && !input.delivery)) throw new Error('duplicate')
      const threadId = route ? route.threadId : previous?.threadId
      if (input.reply && !threadId) throw new Error('unknown')
      busy = true
      try {
        const { thread } = input.reply
          ? await call('thread/resume', { threadId, excludeTurns: true, cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write' })
          : await call('thread/start', { cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write' })
        if ((thread.cwd && !sameFolder(thread.cwd,cwd)) || (input.reply && thread.id !== threadId)) throw new Error('unknown')
        if (thread.status.type !== 'idle') throw new Error('busy')
        route?.remember(thread.id)
        const session = { threadId: thread.id, versions: previous?.versions ?? new Set() }
        sessions.set(input.id, session)
        // Auch bei verlorener Antwort keinen zweiten Start auslösen.
        session.versions.add(input.version)
        const text = taskPrompt(input,thread.id,cwd)
        const { turn } = await call('turn/start', { threadId: thread.id, input: [{ type: 'text', text }] })
        if (approvedProject && input.delivery) {
          permissions.set(turn.id, {active:true, threadId:thread.id, turnId:turn.id, input, cwd, projectId:approvedProject})
        }
        turns.set(turn.id, input.delivery ? input.version : null)
        const early = completed.get(turn.id)
        if (completed.delete(turn.id) || ['completed','failed','interrupted'].includes(turn.status)) finish(turn.id,early || turn.status)
        return thread.id
      } finally {
        busy = false
      }
    }
  }
}
