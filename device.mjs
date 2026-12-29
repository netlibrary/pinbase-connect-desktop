import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile, unlink } from 'node:fs/promises'
import { hostname, homedir } from 'node:os'
import { isAbsolute, join, normalize, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { connectCodex, sameFolder } from './codex-client.mjs'
export { sameFolder } from './codex-client.mjs'
import { claudeClient, receive } from './connect.mjs'
import { computerUrl, memoryUrl, serverName } from './pinbase.mjs'
import { runBook } from './process-tree.mjs'

import { chatBook, taskChannel } from './task-channel.mjs'

const desktopVersion = '1.9.2'
const variableName = 'PINBASE_MEMORY_KEY_CODEX'
// Eine leere Variable zählt nicht. Steht etwas darin, hat sie Vorrang vor dem Zugang von Pinbase Desktop.
const memoryVariable = () => process.env[variableName]?.trim() ? process.env[variableName] : null

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
export function validate(config) {
  if (!uuid(config.anchor) || !['codex', 'claude'].includes(config.tool) || !Array.isArray(config.places)
    || !config.places.some(p => p.id === config.anchor) || new Set(config.places.map(p=>p.id)).size !== config.places.length) throw Error('config')
  for (const p of config.places) {
    if (!uuid(p.id) || !uuid(p.projectId) || !isAbsolute(p.folder) || normalize(p.folder) === parse(p.folder).root ||
      p.folder.split(/[\\/]/).includes('..')) throw Error('folder')
  }
  if (config.taskApprovals !== undefined && (config.tool !== 'codex' ||
      !Array.isArray(config.taskApprovals) || !config.taskApprovals.every(id => config.places.some(p => p.id === id)))) {
    throw Error('taskApprovals')
  }
  return config
}

/** access ist der eigene Zugang von Pinbase Desktop. Er gilt nur ohne Variable und steht nie in den Argumenten. */
export async function readyCodex(folder, connect = connectCodex, platform = process.platform, projectId, access) {
  const args = ['app-server','--listen','stdio://']
  const server = 'mcp_servers.' + serverName + '.'
  let env
  // Nur der Variablenname wird konfiguriert. Codex liest seinen Zugang selbst.
  if (memoryVariable()) {
    args.unshift('-c',server+'url="'+memoryUrl+'"', '-c',server+'bearer_token_env_var="'+variableName+'"')
  } else if (access) {
    // Ein zufälliger Name, damit keine vorbereitete Projektdatei ihn nennen kann. In Befehlen des Agenten ist er leer.
    const name = 'PINBASE_ACCESS_' + randomBytes(8).toString('hex')
    env = {[name]:access}
    args.unshift('-c',server+'url="'+memoryUrl+'"', '-c',server+'bearer_token_env_var="'+name+'"',
      '-c',server+'enabled=true', '-c','shell_environment_policy.set.'+name+'=""')
  } else if (projectId) throw Error('approval')
  let isolation = [], disabled = []
  const start = async () => {
    const launch = () => connect(folder, 'codex', [...isolation, ...disabled, ...args], projectId, undefined, env)
    try { return await launch() } catch (e) {
      if (!disabled.length || e.message === 'memory_conflict') throw e
      // Kennt Codex einen der Einträge nicht, beendet es sich. Dann bleiben sie eingeschaltet.
      disabled = []
      return launch()
    }
  }
  let client = await start()
  try {
    if (env) {
      const others = await client.otherMemory().catch(() => [])
      if (client.conflict) throw Error('memory_conflict')
      if (others.length) {
        // Der Agent soll nur den Server sehen, dessen Aufrufe hier beantwortet werden.
        disabled = others.flatMap(name => ['-c', 'mcp_servers.'+name+'.enabled=false'])
        client.close()
        client = await start()
      }
    }
    if (client.signedIn && !await client.signedIn()) throw Error('login')
    if (platform === 'win32') {
      try {
        await client.checkWorkspace()
      } catch (e) {
        if (e.message !== 'windows-identity') throw Error('workspace')
        client.close()
        // Nur für diesen Prozess die native Windows-Isolation verwenden.
        isolation = ['-c', 'windows.sandbox=mxc']
        client = await start()
        await client.checkWorkspace().catch(() => { throw Error('workspace') })
      }
    }
    // The device heartbeat retries unavailable servers without a burst of new connections.
    if (!await client.memoryReady()) throw Error('memory')
    return client
  } catch (e) {
    client.close()
    throw client.conflict ? Error('memory_conflict') : e
  }
}

/**
 * Fragt Pinbase selbst, ob der Schlüssel aus der Variable gilt. Codex meldet jeden Fehler gleich.
 * Nur 401 heißt ungültig. Alles andere kann eine Störung sein.
 */
async function rejectedKey(key, fetcher) {
  try {
    const response = await fetcher(memoryUrl, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
      headers:{authorization:'Bearer '+key,'content-type':'application/json',accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})
    })
    return response.status === 401
  } catch { return false }
}

// Zustand des eigenen Zugangs laut Pinbase und der Code dazu. null heißt warten, das ist kein Fehler.
const accessCodes = {waiting:null, expired:'approval', locked:'access_locked', mismatch:'access_changed',
  unknown:'approval', store:'access_store'}

// Der Dienst wählt ausschließlich Kennungen aus der lokal bestätigten Liste.
// Werkzeug, Prozessargumente und Arbeitsverzeichnis kommen nie aus der Antwort.
export function receiver(config, launch, fetcher = fetch, desktop, live = {}) {
  validate(config)
  const {anchor,tool,places} = config
  const machine = hostname()
  const active = new Map()
  const problems = new Map()
  // Only these codes leave the device, never local exception text or CLI output.
  const reason = error => {
    if (['EACCES','EPERM','ENOENT','ENOTDIR'].includes(error?.code)) return 'folder'
    if (['folder','memory','workspace','approval','login','offline','claude','memory_conflict',
      'codex_missing','codex_start','codex_timeout'].includes(error?.message)) {
      return error.message
    }
    if (tool === 'codex' && error?.message === 'timeout') return 'codex_timeout'
    if (tool === 'codex' && error?.message === 'codex') return 'codex_start'
    return 'unknown'
  }
  const interrupted = new Map()
  const variable = tool === 'codex' ? memoryVariable() : null
  const access = tool === 'codex' && !variable ? desktop?.access : undefined
  // Der Zugang und sein Zustand gelten bis zur nächsten Antwort auf ein Lebenszeichen.
  let credential, accessState
  const now = live.now ?? Date.now
  let checked = false, pausedUntil = 0, probe
  // Eine Abfrage für alle Ordner. Jeder abgelehnte Schlüssel zählt bei Pinbase gegen die Adresse dieses Rechners.
  async function variableProblem() {
    if (!checked && now() >= pausedUntil) {
      await (probe ??= rejectedKey(variable, fetcher).then(rejected => {
        probe = undefined
        if (rejected) pausedUntil = now() + 30 * 60_000
        else checked = true
      }))
    }
    return now() < pausedUntil ? 'access_env' : undefined
  }
  // undefined: Codex darf arbeiten. null: warten.
  const blocked = async () => variable ? variableProblem() : access && accessState !== 'active' ? accessCodes[accessState ?? 'waiting'] : undefined
  const setProblem = (id, code) => {
    problems.set(id, code)
    if (code === 'memory') checked = false
  }
  // Das Ende eines Laufs und sein Grund überstehen den Prozess, bis Pinbase davon weiß.
  function retire(id, current) {
    const {client,local} = active.get(id)
    const version = local.failed ?? client.endedVersion
    if (version && current) interrupted.set(local.grant,{version,failure:local.failed ? local.failure : client.endedFailure})
    client.close()
    active.delete(id)
  }
  let grants = []
  let newGrants = false
  let reportedVersion = desktop?.decisionVersion
  const permits = p => tool !== 'codex' || config.taskApprovals?.includes(p.id)
  const report = () => grants.filter(permits).map(p=>p.grant)
  const checkFolder = async p => {
    const folder = await realpath(p.folder)
    if (!sameFolder(folder,p.folder) || !(await stat(folder)).isDirectory()) throw Error('folder')
    return folder
  }
  async function start(p) {
    const folder = p.folder
    const projectId = config.taskApprovals?.includes(p.id) ? p.projectId : undefined
    return tool==='codex' ? readyCodex(folder, connectCodex, process.platform, projectId, credential?.key)
      : claudeClient(folder, undefined, {runs:live.runs})
  }
  async function check(p, token, approved, protocol) {
    try {
      if (!permits(p)) {
        problems.set(p.id,'permission')
        return
      }
      if (protocol && !approved.includes(p.grant)) return
      if (!launch) await checkFolder(p)
      // Wer noch arbeitet, meldet sich weiter und bekommt nichts Neues. Bis zur Meldung liegt dann kein await mehr.
      if (!active.get(p.id)?.client.busy) {
        const problem = await blocked()
        if (problem !== undefined) {
          if (active.has(p.id)) retire(p.id, true)
          if (problem) setProblem(p.id, problem)
          return
        }
      }
      if (!active.has(p.id)) {
        const client = await (launch || start)(p)
        const local = {grant:p.grant,connectionId:p.id,projectId:p.projectId,folder:p.folder,machine,tool,anchor}
        client.onSettled?.(() => live.wake?.(p.grant))
        active.set(p.id,{client,local,routes:live.book?.forPlace(local)})
      }
      const {client,local,routes} = active.get(p.id)
      const idle = !client.busy && !client.offline
      if (idle && client.available && !client.available()) {
        setProblem(p.id,'claude')
        return
      }
      if (idle && client.signedIn && !await client.signedIn()) {
        setProblem(p.id,tool==='codex'?'login':'claude')
        return
      }
      if (interrupted.has(p.grant)) {
        const {version, failure} = interrupted.get(p.grant)
        local.failed = version
        local.failure = failure
        interrupted.delete(p.grant)
      }
      if (idle && client.memoryReady && !await client.memoryReady()) {
        setProblem(p.id,'memory')
        return
      }
      // Finish a request already sent to Pinbase, but don't claim more work during an update.
      if (desktop?.stopping) return
      if (local.grant!==p.grant || !permits(p) || !await receive(client, local, token, fetcher,
        () => permits(p) && !desktop?.stopping, routes, () => live.wake?.(p.grant))) problems.set(p.id,'access')
    } catch (error) { setProblem(p.id,reason(error)) }
  }
  return {
    get interval() { return (grants.length+1)*1100 },
    get reportDue() { return newGrants || desktop?.decisionVersion !== reportedVersion },
    get busy() { return !!desktop?.installer?.busy || !!desktop?.hooks?.busy || [...active.values()].some(s=>s.client.busy && !s.client.offline) },
    close() { for (const {client} of active.values()) client.close() },
    async pull(token, targets) {
      // A wakeup is a hint, never permission to start a system or select a workspace.
      // A process that has ended may still have one result to report.
      const current = grants.filter(p => {
        const {client,local} = active.get(p.id) ?? {}
        return targets.has(p.grant) && permits(p) && local?.grant === p.grant &&
          (!client.offline || client.endedVersion || local.failed)
      })
      await Promise.all(current.map(p => check(p, token, report(), true)))
    },
    async poll(token) {
      reportedVersion = desktop?.decisionVersion
      const approved = report()
      const declined = desktop?.declined() ?? []
      const watch = live.channel?.needsTicket(approved)
      await desktop?.hooks?.ready?.()
      const showHooks = desktop?.hooks?.show
      const takeOrders = desktop?.hooks?.accept === true
      // Gemeldet wird nur der Fingerabdruck eines Zugangs, der schon sicher gespeichert ist.
      credential = access ? await access.read().catch(() => undefined) : undefined
      const response = await fetcher(computerUrl, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify({device:anchor,machine,tool,...(watch ? {watch:true} : {}),desktop:desktop?'windows':'console',desktopVersion,approved,declined,
          ...(desktop?.installer ? {mcpSetup:true} : {}),
          ...(desktop?.admin ? {adminMenu:true} : {}),
          // Switches that cannot be read right now are not reported as off: Pinbase would drop the list
          // and end waiting orders. Without hookOrders it leaves both as they are.
          ...(desktop?.hooks ? showHooks === undefined ? {hooks:true} : {hooks:showHooks,hookOrders:takeOrders,hookGuards:true,hookForeign:true} : {}),
          ...(credential ? {agentAccess:{hash:credential.hash}} : {}),
          problems:[...problems.keys()],diagnostics:Object.fromEntries(problems)})
      })
      if (response.status===401) {
        desktop?.admin?.authorize(false)
        return false
      }
      if (!response.ok) throw Error('offline')
      const {enabled,desktop:protocol,adminMenu,mcpSetup,ticket,hooks,hookOrders,hookGuards,hookForeign,agentAccess} = await response.json()
      if (!Array.isArray(enabled)) throw Error('invalid')
      if (access) accessState = !credential ? 'store' : ['active','waiting','expired','locked','mismatch'].includes(agentAccess) ? agentAccess : 'unknown'
      if (desktop?.stopping) return true
      desktop?.admin?.authorize(protocol==='windows' && !desktop.stopping && adminMenu===true)
      desktop?.sync(enabled,declined)
      await desktop?.installer?.sync(mcpSetup,token)
      // Orders wait in a queue of their own. Only a server that knows them sends this array.
      desktop?.hooks?.offer?.(hookOrders,takeOrders,hookGuards===true,hookForeign===true)
      // Only a server that knows hook lists offers this, and it takes them only after a heartbeat
      // that said yes. Reading never delays the heartbeat.
      if (hooks === true && showHooks) void desktop?.hooks?.sync()
      grants = places.flatMap(p => {
        const match = enabled.find(x => x.id===p.id && x.projectId===p.projectId && uuid(x.grant))
        return match ? [{...p,grant:match.grant}] : []
      })
      const current = grants.filter(permits)
      newGrants = !!live.channel && !!protocol && current.some(p => !approved.includes(p.grant))
      live.book?.reconcile(current.map(p => ({...p,connectionId:p.id,anchor,tool})))
      if (watch) live.channel.connect(ticket,approved.filter(grant => current.some(p => p.grant === grant)))
      for (const [id,{client,local}] of active) {
        const granted = current.some(p => p.id === id && p.grant === local.grant)
        if (client.offline || (!client.busy && (!granted || (access && accessState !== 'active')))) retire(id, granted)
      }
      // Report a freshly confirmed grant before waiting for other Codex processes.
      // No work starts until the server has received the exact grant.
      if (desktop?.decisionVersion !== reportedVersion) {
        for (const p of current) {
          if (!approved.includes(p.grant)) problems.delete(p.id)
        }
        return true
      }
      problems.clear()
      for (const slot of enabled) if (uuid(slot.id) && !grants.some(p=>p.id===slot.id)) problems.set(slot.id,'manifest')
      await Promise.all(grants.map(p => check(p, token, approved, protocol)))
      return true
    }
  }
}

async function main() {
  if (process.argv[2] === '--version') {
    console.log('Pinbase Desktop ' + desktopVersion)
    return
  }
  if (!process.argv[2] || process.argv[2] === '--help') {
    console.log('node device.mjs machine.json [--check | --remember | --forget]')
    return
  }
  if (process.argv.length > 4 || (process.argv[3] && !['--remember','--forget','--check'].includes(process.argv[3]))) throw Error('usage')
  const config = validate(JSON.parse((await readFile(process.argv[2],'utf8')).replace(/^\uFEFF/,'')))
  if (process.argv[3] === '--check') {
    console.log('Pinbase Desktop ·', hostname(), '·', config.tool)
    for (const p of config.places) {
      console.log(config.taskApprovals?.includes(p.id) ? '[Pinbase task approval]' : '[workspace]', JSON.stringify(p.folder))
    }
    console.log('Configuration format checked. No connection or task started.')
    if (config.taskApprovals?.length && !memoryVariable()) {
      console.error('Codex task approval requires PINBASE_MEMORY_KEY_CODEX in the agent environment.')
      process.exitCode = 1
    }
    return
  }
  await runDevice(config, process.argv[3])
}

export async function finishTasks(device, wait = delay) {
  while (device.busy) await wait(1000)
}

export async function runDevice(config, option, desktop) {
  const home = join(homedir(),'.pinbase','connect')
  const file = join(home,config.anchor+'.machine')
  if (option==='--forget') {
    await unlink(file).catch(e=>{ if(e.code!=='ENOENT') throw e })
    for (const end of ['.chats','.runs']) await unlink(join(home,config.anchor+end)).catch(e=>{ if(e.code!=='ENOENT') throw e })
    console.log('Local pairing removed. Disconnect the computer in Pinbase too.')
    return
  }
  const saved = await readFile(file,'utf8').catch(e=>{ if(e.code!=='ENOENT') throw e })
  if (desktop && !saved) throw Error('pairing')
  const token = saved || randomBytes(32).toString('hex')
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('invalid')
  let paired = !!saved
  const expiry = Date.now()+600000
  console.log('Pinbase Desktop ·', hostname(), '·', config.tool)
  function showCode() {
    const code = createHash('sha256').update('device:'+config.anchor+':'+token).digest('hex').slice(0,20).match(/.{4}/g).join('-')
    console.log('Confirm only in your own Pinbase Agents tab within 10 minutes:',code)
  }
  if (!paired) showCode()
  let resume
  const targets = new Set()
  const wake = grant => {
    targets.add(grant)
    if (desktop) desktop.wake?.()
    else resume?.()
  }
  const channel = taskChannel(wake)
  const book = chatBook(saved || option === '--remember' ? home : null, config.anchor, token)
  const runs = config.tool === 'claude' ? runBook(join(home,config.anchor+'.runs')) : undefined
  await runs?.sweep()
  const device = receiver(config, undefined, fetch, desktop, {book, channel, wake, runs})
  async function wait(ms) {
    if (desktop) return desktop.wait(ms)
    return new Promise(resolve => {
      const timer = setTimeout(resolve, ms)
      resume = () => { clearTimeout(timer); resolve() }
    })
  }
  let errors=0
  try {
    while (!desktop?.stopping && (paired || Date.now()<expiry)) {
      let ok
      try {
        targets.clear()
        ok=await device.poll(token)
        errors=0
      } catch {
        desktop?.admin?.authorize(false)
        desktop?.notify({type:'offline'})
        if (!errors++) console.error('Pinbase Desktop · offline. Retrying…')
        const backoff=Math.min(60000,errors*5000)
        if (desktop) await desktop.wait(backoff)
        else await delay(backoff)
        continue
      }
      if (paired && !ok) {
        book.reconcile([])
        console.error('Pinbase Desktop · disconnected.')
        await desktop?.hooks?.disconnected()
        break
      }
      if (!paired && ok) {
        if (option==='--remember') {
          await mkdir(home,{recursive:true,mode:0o700})
          await writeFile(file,token,{flag:'wx',mode:0o600})
        }
        paired=true
        console.log('Connected. Stop with Ctrl+C.')
      }
      if (device.reportDue) continue
      const interval = paired ? Math.max(channel.ready ? 12000 : 7000,device.interval) : 4000
      const nextHeartbeat = Date.now() + interval
      while (!desktop?.stopping && !device.reportDue && Date.now() < nextHeartbeat) {
        if (!targets.size) {
          await wait(nextHeartbeat - Date.now())
          if (!targets.size) break
        }
        if (desktop?.stopping || device.reportDue) break
        const batch = new Set(targets)
        targets.clear()
        await device.pull(token, batch)
      }
    }
    await finishTasks(device)
  } finally { channel.close(); desktop?.admin?.authorize(false); desktop?.hooks?.close(); device.close() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{console.error('Check Node 22+, the local device configuration and folder permissions.');process.exitCode=1})
}
