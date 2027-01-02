import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile, unlink } from 'node:fs/promises'
import { hostname, homedir } from 'node:os'
import { isAbsolute, join, normalize, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { connectCodex, sameFolder } from './codex-client.mjs'
export { sameFolder } from './codex-client.mjs'
import { agentSlots, within } from './agents.mjs'
import { chatCalls } from './chat-calls.mjs'
import { claudeClient } from './connect.mjs'
import { askNames, computerUrl, desktopUrl, memoryUrl, serverName } from './pinbase.mjs'
import { runBook } from './process-tree.mjs'

import { chatBook, claudeChats, taskChannel } from './task-channel.mjs'

export const desktopVersion = '1.13.0'
// So heißt die Variable in den Anleitungen von Pinbase, in der neuen zuerst.
const variableNames = ['PINBASE_AGENTS_KEY_CODEX', 'PINBASE_MEMORY_KEY_CODEX']
/** Der Name, unter dem ein Zugang steht. Eine leere Variable zählt nicht, eine andere hat Vorrang vor dem Zugang von Pinbase Desktop. */
const variableName = () => variableNames.find(name => process.env[name]?.trim())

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
  // What Claude Code may do in a folder of the Windows app. Without an entry it may not work there.
  if (config.claude !== undefined && (config.tool !== 'codex' || !config.claude || typeof config.claude !== 'object' || Array.isArray(config.claude) ||
      !Object.entries(config.claude).every(([id, mode]) => config.places.some(p => p.id === id) && ['read', 'edit'].includes(mode)))) {
    throw Error('claude')
  }
  // The grant of each folder the user has confirmed on this computer
  if (config.grants !== undefined && (!config.grants || typeof config.grants !== 'object' || Array.isArray(config.grants) ||
      !Object.entries(config.grants).every(([id, grant]) => config.places.some(p => p.id === id) && uuid(grant)))) {
    throw Error('grants')
  }
  return config
}

/** access ist der eigene Zugang von Pinbase Desktop. Er gilt nur ohne Variable und steht nie in den Argumenten. */
export async function readyCodex(folder, connect = connectCodex, platform = process.platform, projectId, access) {
  const args = ['app-server','--listen','stdio://']
  const server = 'mcp_servers.' + serverName + '.'
  let env
  // Nur der Variablenname wird konfiguriert. Codex liest seinen Zugang selbst.
  const variable = variableName()
  if (variable) {
    args.unshift('-c',server+'url="'+memoryUrl+'"', '-c',server+'bearer_token_env_var="'+variable+'"')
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

/** Only a server that knows two agents names a grant for Claude Code. */
export const knowsClaude = enabled => enabled.some(p => uuid(p.claude))

// Der Dienst wählt ausschließlich Kennungen aus der lokal bestätigten Liste.
// Werkzeug, Prozessargumente und Arbeitsverzeichnis kommen nie aus der Antwort.
export function receiver(config, launch, fetcher = fetch, desktop, live = {}) {
  validate(config)
  const {anchor,tool,places} = config
  const machine = hostname()
  const variable = tool === 'codex' ? process.env[variableName()] : undefined
  // The Windows app is paired as "codex" and serves both agents.
  const access = tool === 'codex' ? desktop?.access : undefined
  // The key in the variable is for Codex only.
  const ownAccess = agent => !!access && !(agent === 'codex' && variable)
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
  const usable = ({agent}) => !ownAccess(agent) || accessState === 'active'
  // undefined: Der Agent darf arbeiten. null: warten.
  const blocked = async slot => slot.agent === 'codex' && variable ? variableProblem()
    : usable(slot) ? undefined : accessCodes[accessState ?? 'waiting']
  let grants = [], strays = []
  // twoAgents: Pinbase knows both agents. Unknown until it has named a folder.
  let newGrants = false, twoAgents
  let reportedVersion = desktop?.decisionVersion
  const permits = p => tool !== 'codex' || (p.agent === 'claude' ? !!config.claude?.[p.id] : !!config.taskApprovals?.includes(p.id))
  const report = () => grants.filter(permits).map(p=>p.grant)
  const checkFolder = async path => {
    const folder = await realpath(path)
    if (!sameFolder(folder,path) || !(await stat(folder)).isDirectory()) throw Error('folder')
  }
  async function start(slot) {
    const {folder} = slot
    if (slot.agent === 'claude') return claudeClient(folder, undefined, tool === 'claude' ? {runs:live.runs}
      : {app:{grant:slot.grant, access:access.file, setups:desktop.setups, mode:() => config.claude?.[slot.id], starter:desktop.starter,
        names:async () => askNames(desktopUrl, {authorization:'Bearer '+(await access.read()).key,'pinbase-grant':slot.grant}, fetcher)}})
    const projectId = config.taskApprovals?.includes(slot.id) ? slot.projectId : undefined
    return readyCodex(folder, connectCodex, process.platform, projectId, credential?.key)
  }
  // Chats of the user are called with the access of the user, never with the one of this computer.
  const calls = live.calls ?? (launch ? undefined : (slot, changed) => chatCalls({tool:slot.agent, folder:slot.folder, changed,
    setups:desktop?.setups, starter:desktop?.starter, runs:live.runs}))
  const agents = agentSlots({anchor, machine, permits, blocked, fetcher, live, calls,
    launch:launch || start, verify:launch ? () => {} : checkFolder,
    usable, holds:() => !!twoAgents, stopping:() => !!desktop?.stopping,
    onProblem:code => { if (code === 'memory') checked = false }})
  function problems() {
    // The folder stands for the agent of the pairing, Claude Code in the Windows app for its own grant.
    // One agent is enough. The other one is not missing.
    const free = new Set(grants.filter(permits).map(p => p.id))
    const codes = grants.map(p => [p.agent === tool ? p.id : p.grant,
      permits(p) ? agents.problem(p.grant) : free.has(p.id) ? undefined : p.agent === tool && 'permission']).filter(([,code]) => code)
    return new Map([...strays.map(id => [id,'manifest']), ...codes])
  }
  return {
    get interval() { return (grants.length+1)*(twoAgents ? 500 : 1100) },
    get reportDue() { return newGrants || desktop?.decisionVersion !== reportedVersion },
    get busy() { return !!desktop?.installer?.busy || !!desktop?.hooks?.busy || agents.busy },
    get running() { return agents.busy },
    /** Running work, or a result Pinbase does not know yet */
    get unfinished() { return agents.unfinished },
    /** The folders and agents it waits for */
    get work() { return agents.work },
    /** Ends at once what is no longer approved on this computer */
    enforce:agents.enforce,
    close:agents.close,
    /** Without targets it reports everything that has not finished yet. */
    async pull(token, targets) {
      // A wakeup is a hint, never permission to start a system or select a workspace.
      const current = report().filter(grant => (!targets || targets.has(grant)) &&
        (targets && !desktop?.stopping ? agents.reachable(grant) : agents.pending(grant)))
      await within(agents.visit(current, token, true))
    },
    async poll(token) {
      agents.enforce()
      reportedVersion = desktop?.decisionVersion
      const reported = report()
      const free = grants.filter(permits)
      const declined = desktop?.declined() ?? []
      const watch = live.channel?.needsTicket(reported)
      if (!desktop?.stopping) await desktop?.hooks?.ready?.()
      const showHooks = desktop?.hooks?.show
      const takeOrders = desktop?.hooks?.accept === true
      // Gemeldet wird nur der Fingerabdruck eines Zugangs, der schon sicher gespeichert ist.
      const reads = !!access && (!variable || !!twoAgents)
      credential = reads ? await access.read().catch(() => undefined) : undefined
      const found = problems()
      const response = await fetcher(computerUrl, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify({device:anchor,machine,tool,...(watch ? {watch:true} : {}),desktop:desktop?'windows':'console',desktopVersion,approved:free.filter(p => p.agent === tool).map(p => p.grant),declined,
          // Without this field Claude Code counts as allowed nowhere. An empty one says that this app serves two agents.
          ...(desktop && tool === 'codex' ? {claude:Object.fromEntries(free.filter(p => p.agent === 'claude').map(p => [p.grant, config.claude[p.id]]))} : {}),
          ...(desktop?.installer ? {mcpSetup:true} : {}),
          ...(desktop?.admin ? {adminMenu:true} : {}),
          // Switches that cannot be read right now are not reported as off: Pinbase would drop the list
          // and end waiting orders. Without hookOrders it leaves both as they are.
          ...(desktop?.hooks ? showHooks === undefined ? {hooks:true} : {hooks:showHooks,hookOrders:takeOrders,hookGuards:true,hookForeign:true} : {}),
          ...(credential ? {agentAccess:{hash:credential.hash, tools:variable ? ['claude'] : ['codex','claude']}} : {}),
          problems:[...found.keys()],diagnostics:Object.fromEntries(found)})
      })
      if (response.status===401) {
        desktop?.admin?.authorize(false)
        agents.keep([])
        return false
      }
      if (!response.ok) throw Error('offline')
      const {enabled,desktop:protocol,adminMenu,mcpSetup,ticket,hooks,hookOrders,hookGuards,hookForeign,agentAccess} = await response.json()
      if (!Array.isArray(enabled)) throw Error('invalid')
      if (reads) accessState = !credential ? 'store' : ['active','waiting','expired','locked','mismatch'].includes(agentAccess) ? agentAccess : 'unknown'
      if (enabled.length) twoAgents = knowsClaude(enabled)
      const match = p => enabled.find(x => x.id===p.id && x.projectId===p.projectId && uuid(x.grant))
      desktop?.retain?.(places.flatMap(p => match(p) ?? []))
      // While the app is quitting, only running work still counts.
      if (!desktop?.stopping) {
        desktop?.admin?.authorize(protocol==='windows' && adminMenu===true)
        desktop?.sync(enabled,declined)
        await desktop?.installer?.sync(mcpSetup,token)
        // Orders wait in a queue of their own. Only a server that knows them sends this array.
        desktop?.hooks?.offer?.(hookOrders,takeOrders,hookGuards===true,hookForeign===true)
        // Only a server that knows hook lists offers this, and it takes them only after a heartbeat
        // that said yes. Reading never delays the heartbeat.
        if (hooks === true && showHooks) void desktop?.hooks?.sync()
      }
      // Pinbase has heard of every change on this computer and answered for it.
      if (desktop?.decisionVersion === reportedVersion) desktop?.reported?.(agent => ownAccess(agent) && accessState === 'expired')
      grants = places.flatMap(p => {
        const {grant, claude} = match(p) ?? {}
        return [...(grant ? [{...p,agent:tool,grant}] : []),
          ...(desktop && tool === 'codex' && uuid(claude) && claude !== grant ? [{...p,agent:'claude',grant:claude}] : [])]
      })
      strays = enabled.filter(x => uuid(x.id) && !grants.some(p => p.id === x.id)).map(x => x.id)
      agents.keep(grants)
      const current = grants.filter(permits)
      newGrants = !!live.channel && !!protocol && current.some(p => !reported.includes(p.grant))
      // A server that does not know Claude Code says nothing about its chats.
      for (const [agent, book] of Object.entries(live.books ?? {})) if (agent === tool || twoAgents) {
        book.reconcile(current.filter(p => p.agent === agent).map(p => ({...p,connectionId:p.id,anchor,tool:agent})))
      }
      if (watch) live.channel.connect(ticket,reported.filter(grant => current.some(p => p.grant === grant)))
      // Report a freshly confirmed grant before waiting for other agents.
      // No work starts until the server has received the exact grant.
      if (desktop?.stopping || desktop?.decisionVersion !== reportedVersion) return true
      await within(agents.visit(current.filter(p => !protocol || reported.includes(p.grant)).map(p => p.grant), token))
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
    if (config.taskApprovals?.length && !variableName()) {
      console.error('Codex task approval requires ' + variableNames[0] + ' in the agent environment.')
      process.exitCode = 1
    }
    return
  }
  await runDevice(config, process.argv[3])
}

export async function finishTasks(device, wait = delay) {
  while (device.busy) await wait(1000)
}

/**
 * After "Quit" nothing new starts. Pinbase still hears of running work, can stop it and gets the last results.
 * False if the computer was disconnected in the meantime.
 */
export async function finishRuns(device, token, targets, wait) {
  // A result Pinbase does not take must not keep the app open.
  for (let tries = 0; device.unfinished && (device.running || tries++ < 3);) {
    try {
      targets.clear()
      if (!await device.poll(token)) return false
      await device.pull(token)
    } catch { if (!device.running) return true }
    const next = Date.now() + (device.running ? Math.max(7000, device.interval) : 1000)
    while (device.unfinished && Date.now() < next) {
      if (!targets.size) await wait(next - Date.now())
      const batch = new Set(targets)
      targets.clear()
      if (batch.size) await device.pull(token, batch)
    }
  }
  return true
}

export async function runDevice(config, option, desktop) {
  const home = join(homedir(),'.pinbase','connect')
  const file = join(home,config.anchor+'.machine')
  if (option==='--forget') {
    await unlink(file).catch(e=>{ if(e.code!=='ENOENT') throw e })
    for (const end of ['.chats',claudeChats,'.runs']) await unlink(join(home,config.anchor+end)).catch(e=>{ if(e.code!=='ENOENT') throw e })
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
    desktop?.wake?.()
    resume?.()
  }
  const channel = taskChannel(wake)
  const kept = saved || option === '--remember' ? home : null
  const books = {[config.tool]:chatBook(kept, config.anchor, token)}
  if (desktop) books.claude = chatBook(kept, config.anchor, token, claudeChats)
  const runs = config.tool === 'claude' ? runBook(join(home,config.anchor+'.runs')) : undefined
  await runs?.sweep()
  const device = receiver(config, undefined, fetch, desktop, {books, channel, wake, runs})
  // A withdrawn approval ends running work without waiting for Pinbase.
  if (desktop) desktop.enforce = () => { device.enforce(); resume?.() }
  // After "Quit" the menu names what the app still waits for.
  let told = '[]'
  function finishing() {
    const items = device.work.map(({agent,id}) => ({tool:agent, title:desktop.titleOf(id)}))
    if (JSON.stringify(items) !== told) desktop.notify({type:'finishing',items})
    told = JSON.stringify(items)
  }
  if (desktop) desktop.finishing = finishing
  async function wait(ms) {
    if (desktop && !desktop.stopping) return desktop.wait(ms)
    if (desktop) finishing()
    return new Promise(resolve => {
      const timer = setTimeout(resolve, ms)
      resume = () => { clearTimeout(timer); resolve() }
    })
  }
  async function disconnected() {
    for (const book of Object.values(books)) book.reconcile([])
    console.error('Pinbase Desktop · disconnected.')
    await desktop?.hooks?.disconnected()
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
        desktop?.reported(() => false)
        desktop?.notify({type:'offline'})
        if (!errors++) console.error('Pinbase Desktop · offline. Retrying…')
        const backoff=Math.min(60000,errors*5000)
        if (desktop) await desktop.wait(backoff)
        else await delay(backoff)
        continue
      }
      if (paired && !ok) {
        await disconnected()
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
        // A slow agent holds up neither the next signal nor the heartbeat.
        void device.pull(token, batch)
      }
    }
    if (desktop?.stopping && !await finishRuns(device, token, targets, wait)) await disconnected()
    if (desktop) finishing()
    await finishTasks(device)
  } finally { channel.close(); desktop?.admin?.authorize(false); desktop?.hooks?.close(); device.close() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{console.error('Check Node 22+, the local device configuration and folder permissions.');process.exitCode=1})
}
