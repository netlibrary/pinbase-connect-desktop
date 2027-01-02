import { installer } from './mcp-setup.mjs'
import { claudeSetup, claudeSetups } from './claude-setup.mjs'
import { keptHooks } from './hook-kept.mjs'
import { hookOrders, noticeServer } from './hook-orders.mjs'
import { dropRuns, runsDir } from './hook-runs.mjs'
import { describe, hookView, shorten } from './hooks.mjs'
import { adminAccess, adminTarget } from './admin.mjs'
import { agentAccess } from './agent-access.mjs'
import { browserRequest, discover, pairingToken, rememberPairing, restorePairing } from './pairing.mjs'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, normalize, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'
import { agentStates } from './agent-states.mjs'
import { desktopVersion, knowsClaude, runDevice, sameFolder, validate } from './device.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
function safeFolder(folder) {
  return typeof folder === 'string' && folder.length < 1024 && !/[\p{Cc}\p{Cf}]/u.test(folder) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/][^:*?"<>|]+$/i.test(folder)) &&
    normalize(folder) !== parse(folder).root && !folder.split(/[\\/]/).includes('..')
}
function verifyLocal(folder) {
  if (!safeFolder(folder) || !statSync(folder).isDirectory() || !sameFolder(realpathSync(folder),folder)) throw Error('folder')
}

export function importSetup(data) {
  if (data.tool !== 'codex' || !Array.isArray(data.places) || data.places.some(p => !safeFolder(p.folder))) throw Error('config')
  // The server supplies candidates only. Permissions come from the local dialog.
  return validate({anchor:data.anchor, tool:'codex', taskApprovals:[], claude:{},
    places:data.places.map(({id,projectId,folder})=>({id,projectId,folder}))})
}

export function saveSetup(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify(validate(data)), {flag:'wx',mode:0o600})
    renameSync(temp,file)
  } finally { try { unlinkSync(temp) } catch {} }
}

/** Folders in which at least one agent may take tasks */
const anyAllowed = config => config.taskApprovals.length>0 || Object.keys(config.claude ?? {}).length>0

export function localDecisions(config, save, notify, now=Date.now, verify=verifyLocal) {
  config.claude ??= {}
  config.grants ??= {}
  const denied = new Set()
  const pending = new Map()
  const titles = new Map()
  // Saved folders whose window still waits to hear whether Pinbase needs one more click
  const saved = new Set()
  // Only local decisions can advance this counter and wake a busy receiver.
  let decisionVersion = 0
  // Whether Pinbase takes an approval for Claude Code. Unknown until it has named a folder.
  let claudeAvailable
  let shown, unsaved = false
  const clean = title => String(title ?? '').replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,100)
  // An older Pinbase does not know Claude Code. Its approvals stay in the file and are not shown.
  const claudeOf = id => claudeAvailable===false ? null : config.claude[id] ?? null
  const allowed = id => config.taskApprovals.includes(id) || !!claudeOf(id)
  const prompt = slot => {
    const known = config.places.find(p=>p.id === slot.id)
    if (known && (known.projectId !== slot.projectId || !sameFolder(known.folder,slot.folder))) return null
    return {type:'ask', id:slot.id, projectId:slot.projectId, grant:slot.grant, request:slot.request,
      title:clean(slot.title), folder:known?.folder ?? slot.folder, pick:!known, expires:Date.parse(slot.expires),
      claudeAvailable:!!claudeAvailable}
  }
  function display() {
    const event = {type:'folders', ...(claudeAvailable===undefined ? {} : {claudeAvailable}),
      items:config.places.filter(p=>allowed(p.id)).map(({id,folder})=>
        ({id, title:titles.get(id) || null, folder, codex:config.taskApprovals.includes(id), claude:claudeOf(id)}))}
    const text = JSON.stringify(event)
    if (text!==shown) notify(event)
    shown = text
  }
  /** What the window has sent, as {codex, claude}. Undefined if it is not a valid choice. */
  function choice({id,codex,claude}) {
    if (typeof codex!=='boolean' || ![null,'read','edit'].includes(claude)) return
    // The window could not show Claude Code. Its approval only ends together with the whole folder.
    if (claudeAvailable===false) claude = codex ? config.claude[id] ?? null : null
    return {codex,claude}
  }
  function persist(id,places,{codex,claude},grant=config.grants[id]) {
    const taskApprovals = [...config.taskApprovals.filter(other=>other!==id), ...(codex ? [id] : [])]
    const modes = {...config.claude}
    delete modes[id]
    if (claude) modes[id] = claude
    const grants = {...config.grants}
    delete grants[id]
    if (grant && (codex || claude)) grants[id] = grant
    save({...config, places, taskApprovals, claude:modes, grants})
    config.places.splice(0,config.places.length,...places)
    config.taskApprovals=taskApprovals
    config.claude=modes
    config.grants=grants
    unsaved = false
    decisionVersion++
    display()
  }
  return {
    display,
    get claudeAvailable() { return claudeAvailable },
    allows:tool=>tool==='claude' ? Object.keys(config.claude).length>0 : config.taskApprovals.length>0,
    titleOf:id=>titles.get(id) || null,
    declined:()=>[...denied],
    get decisionVersion() { return decisionVersion },
    notify,
    handle(message) {
      if (message?.action === 'folderSave') {
        const {id} = message, next = choice(message)
        // A folder that is not allowed yet needs a request from Pinbase.
        if (!next || !allowed(id)) throw Error('save')
        const more = next.codex && !config.taskApprovals.includes(id) || next.claude && !config.claude[id]
        persist(id,[...config.places],next)
        if (more) saved.add(id)
        else notify({type:'folderSaved',id,activate:false})
        return
      }
      const ask = pending.get(message?.request)
      if (!ask || ask.expires<=now() || ask.id!==message.id || ask.decision) return
      if (message.action==='deny' || message.action==='allow') decisionVersion++
      if (message.action==='deny') {
        pending.delete(ask.request)
        denied.add(ask.request)
      } else if (message.action==='allow') {
        // For new workspaces the local folder picker is authoritative.
        const folder = ask.pick ? message.folder : ask.folder
        const next = choice(message)
        try {
          if (!next?.codex && !next?.claude) throw Error('save')
          if (!safeFolder(folder) || !sameFolder(folder,ask.folder)) throw Error('folder')
          verify(folder)
        } catch (e) {
          pending.delete(ask.request)
          denied.add(ask.request)
          throw Error(e.message==='save' ? 'save' : 'folder')
        }
        ask.decision = {...next,folder}
      }
    },
    /**
     * Pinbase lists these folders as {id, grant}. Any other was turned off there, and one with another grant was turned off
     * and on again. Both need a new yes on this computer.
     */
    retain(listed) {
      const current = new Map(listed.map(p=>[p.id,p.grant]))
      const approved = config.places.map(p=>p.id).filter(id=>config.taskApprovals.includes(id) || config.claude[id])
      const gone = approved.filter(id=>!current.has(id) || config.grants[id] && config.grants[id]!==current.get(id))
      // A file of an older version names no grant. The first one counts.
      for (const id of approved) if (!config.grants[id] && current.has(id)) {
        config.grants = {...config.grants,[id]:current.get(id)}
        unsaved = true
      }
      if (gone.length) {
        config.taskApprovals = config.taskApprovals.filter(id=>!gone.includes(id))
        config.claude = Object.fromEntries(Object.entries(config.claude).filter(([id])=>!gone.includes(id)))
        config.grants = Object.fromEntries(Object.entries(config.grants).filter(([id])=>!gone.includes(id)))
        unsaved = true
        display()
      }
      // It counts right away, even if the file cannot be written until later.
      if (unsaved) try { save(config); unsaved = false } catch {}
    },
    /** Pinbase knows of every saved folder. expired(tool) says whether the agent needs a new access, which only a click there allows. */
    reported(expired) {
      for (const id of saved) notify({type:'folderSaved', id,
        activate:config.taskApprovals.includes(id) && expired('codex') || !!claudeOf(id) && expired('claude')})
      saved.clear()
    },
    sync(enabled,acknowledged) {
      for (const id of acknowledged) denied.delete(id)
      if (enabled.length) claudeAvailable = knowsClaude(enabled)
      for (const {id,title} of enabled) if (uuid(id) && title) titles.set(id,clean(title))
      display()
      const live = new Set()
      for (const slot of enabled) {
        if (![slot.request,slot.id,slot.projectId,slot.grant].every(uuid) || !safeFolder(slot.folder) ||
          denied.has(slot.request) || allowed(slot.id)) continue
        const current = prompt(slot)
        if (!current || !(current.expires>now() && current.expires<=now()+180000)) continue
        const prior = pending.get(current.request)
        if (!prior) {
          pending.set(slot.request,current)
          notify({...current})
        } else if (prior.id!==slot.id || prior.grant!==slot.grant || prior.projectId!==slot.projectId ||
          prior.folder!==current.folder || prior.expires!==current.expires || prior.title!==current.title) {
          denied.add(slot.request)
          continue
        } else if (prior.decision) {
          // Recheck the request and its exact grant on a fresh heartbeat before persisting.
          pending.delete(slot.request)
          try {
            const {folder} = prior.decision
            verify(folder)
            const places = [...config.places]
            if (prior.pick) places.push({id:slot.id,projectId:slot.projectId,folder})
            persist(slot.id,places,prior.decision,slot.grant)
            saved.add(slot.id)
          } catch {
            denied.add(slot.request)
            decisionVersion++
            notify({type:'saveError',id:slot.id})
          }
          continue
        }
        live.add(slot.request)
      }
      for (const request of pending.keys()) if (!live.has(request)) {
        pending.delete(request)
        notify({type:'cancel',request})
      }
      notify({type:'online'})
    }
  }
}

export function syncedSetup(remote,previous) {
  const config=importSetup(remote)
  if(previous?.anchor===config.anchor && previous.tool==='codex'){
    const same=config.places.filter(p=>
      previous.places.some(old=>p.id===old.id && p.projectId===old.projectId && sameFolder(p.folder,old.folder))
    ).map(p=>p.id)
    config.taskApprovals=same.filter(id=>previous.taskApprovals?.includes(id))
    config.claude=Object.fromEntries(same.filter(id=>previous.claude?.[id]).map(id=>[id,previous.claude[id]]))
    if(previous.grants) config.grants=Object.fromEntries(same.filter(id=>previous.grants[id]).map(id=>[id,previous.grants[id]]))
  }
  return config
}

// Keep every status change in the tray. Only explicit pairing and sustained outages need a balloon.
export function connectionEvents(config, newlyPaired, send, now=()=>performance.now()) {
  let offlineSince=null, warned=false
  return event=>{
    if(event.type==='online') {
      offlineSince=null
      warned=false
      if(newlyPaired) event={...event,notice:'paired'}
      newlyPaired=false
    } else if(event.type==='offline') {
      const time=now()
      offlineSince??=time
      if(!warned && time-offlineSince>=5*60_000 && anyAllowed(config)) {
        event={...event,notice:'unavailable'}
        warned=true
      }
    }
    send(event)
  }
}

async function main() {
  const root=join(process.env.LOCALAPPDATA,'Pinbase','Connect Desktop')
  mkdirSync(root,{recursive:true})
  const file=join(root,'machine.json')
  let previous
  try {previous=validate(JSON.parse(readFileSync(file,'utf8')))} catch(e) {if(e.code!=='ENOENT') throw e}
  const notify=event=>process.stdout.write('PBC '+JSON.stringify(event)+'\n')
  const target=adminTarget(root)
  const admin=target ? adminAccess(target,notify) : null
  const input=createInterface({input:process.stdin})
  const notices=noticeServer(notify)
  // Kept hooks do not belong to a pairing: they can be brought back and deleted without one, and their
  // time runs out then as well.
  const kept=keptHooks({file:join(root,'kept-hooks.json')})
  const alone=hookOrders(notify,{env:process.env,home:homedir(),pairing:null,kept,describe,shorten,places:()=>[],
    accept:()=>false,refuse:async()=>{},post:async()=>false,refresh:async()=>{}})
  void alone.tend()
  const tending=setInterval(()=>{if(!desktop?.hooks)void alone.tend()},60000)
  let desktop,states,wake,request,stopping=false,clicked=false
  const claude=claudeSetup(root,notify,()=>states?.ready('claude'),{version:desktopVersion})
  void claude.update()
  const wait=ms=>stopping ? Promise.resolve() : new Promise(resolve=>{
    const timer=setTimeout(resolve,ms)
    wake=()=>{clearTimeout(timer); resolve()}
  })
  const stop=()=>{stopping=true; claude.cancel(); admin?.authorize(false); if(desktop) desktop.stopping=true; desktop?.finishing?.(); desktop?.hooks?.close(); request?.close(); wake?.()}
  input.on('close',stop)
  input.on('line',line=>{
    let msg
    try {
      msg=JSON.parse(line)
      if(msg.action==='stop'){stop();return}
      // Withdrawing an approval still ends running work while the app waits for it.
      if(stopping && msg.action!=='folderSave') return
      if(msg.action==='claudeSetup'){void claude.handle(msg.step,msg.allow);return}
      if(msg.action==='agentsCheck'){
        // A running app keeps the PATH it was started with. This one names what was installed since then as well.
        if(typeof msg.path==='string' && msg.path && msg.path.length<32768 && !/\p{Cc}/u.test(msg.path)) process.env.PATH=msg.path
        void states?.check()
        return
      }
      if(msg.action==='mcpInstall'||msg.action==='mcpSeparate'){void desktop?.installer?.handle(msg);return}
      if(msg.action==='hooksSave'){
        void desktop?.hooks?.set(msg).then(()=>wake?.(),()=>notify({type:'saveError'}))
        return
      }
      if(['hookAllow','hookDeny','hookNotMe','keptBack','keptDrop'].includes(msg.action)){
        void (desktop?.hooks ? desktop.hooks.answer(msg) : alone.handle(msg))
        // Pinbase hears at once that this computer takes no more orders.
        if(msg.action==='hookNotMe')wake?.()
        return
      }
      if(msg.action==='noticed'){desktop?.hooks?.noticed(msg);return}
      if(msg.action==='adminOpen'){void admin?.open();return}
      if(msg.action==='adminClose'){admin?.close();return}
      if(msg.action==='connect' && !desktop){clicked=true;request?.close()}
      else {desktop?.handle(msg);desktop?.enforce?.()}
      wake?.()
    } catch(e){notify({type:e.message==='folder'?'folderError':'saveError',id:msg?.id});wake?.()}
  })
  try {
    let config, retry=false, newlyPaired=false, unreachable=false
    while(!stopping && !config){
      let saved
      try {saved=await restorePairing(previous?.anchor)} catch {
        if(stopping) return
        // Windows can start the app before the network is there. A saved connection must come back without a click.
        if(!unreachable || clicked) notify({type:'retry'})
        unreachable=true
        clicked=false
        const next=performance.now()+15000
        while(!clicked && !stopping && performance.now()<next) await wait(Math.max(1,next-performance.now()))
        continue
      }
      unreachable=false
      try {
        if(saved){config=syncedSetup(saved,previous);break}
        // Nobody sees the runs of hooks that stayed behind.
        await dropRuns(runsDir(homedir())).catch(()=>{})
        if(stopping) return
        notify({type:retry?'expired':'welcome'})
        while(!clicked && !stopping)await wait(60000)
        if(stopping) return
        clicked=false
        request=await browserRequest()
        if(stopping)return
        notify({type:'browser',url:request.url})
        const auth=await request.result
        retry=true
        while(auth && !stopping && !clicked && Date.now()<auth.expires){
          const remote=await discover(auth)
          if(remote){
            const fresh=syncedSetup(remote)
            if(stopping) return
            await rememberPairing(auth)
            newlyPaired=true
            config=fresh
            break
          }
          await wait(1800)
        }
      } catch {
        if(stopping)return
        clicked=false
        notify({type:'retry'})
        while(!clicked && !stopping)await wait(60000)
      } finally {request?.close()}
    }
    if(!config || stopping) return
    saveSetup(file,config)
    await alone.leave()
    if(stopping) return
    const tell=connectionEvents(config,newlyPaired,notify)
    desktop=localDecisions(config,data=>saveSetup(file,data),event=>{
      tell(event)
      if(event.type==='folders') states?.update()
    })
    states=agentStates(notify,{waits:desktop.allows,hidden:tool=>tool==='claude' && desktop.claudeAvailable===false})
    claude.pair(config)
    desktop.installer=installer(config,notify)
    const token=await pairingToken(config.anchor)
    desktop.access=agentAccess(join(root,'access'),config.anchor,token)
    desktop.hooks=hookView(config,join(root,'hooks.json'),token,notify,{kept,lang:process.argv[2]==='de'?'de':'en'})
    await desktop.hooks.load()
    desktop.admin=admin
    desktop.starter=process.argv[3]
    desktop.setups=claudeSetups(root)
    desktop.wait=wait
    desktop.wake=()=>wake?.()
    desktop.display()
    await runDevice(config,'--remember',desktop)
  } finally {claude.cancel();clearInterval(tending);admin?.authorize(false);request?.close();notices.close();input.close();process.stdin.pause()}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{process.exitCode=1})
}
