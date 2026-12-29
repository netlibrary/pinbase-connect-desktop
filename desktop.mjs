import { installer } from './mcp-setup.mjs'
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
import { runDevice, sameFolder, validate } from './device.mjs'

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
  return validate({anchor:data.anchor, tool:'codex', taskApprovals:[],
    places:data.places.map(({id,projectId,folder})=>({id,projectId,folder}))})
}

export function saveSetup(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify(validate(data)), {flag:'wx',mode:0o600})
    renameSync(temp,file)
  } finally { try { unlinkSync(temp) } catch {} }
}

export function localDecisions(config, save, notify, now=Date.now, verify=verifyLocal) {
  const denied = new Set()
  const pending = new Map()
  // Only local decisions can advance this counter and wake a busy receiver.
  let decisionVersion = 0
  const prompt = slot => {
    const known = config.places.find(p=>p.id === slot.id)
    if (known && (known.projectId !== slot.projectId || !sameFolder(known.folder,slot.folder))) return null
    const title = String(slot.title ?? '').replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,100)
    return {type:'ask', id:slot.id, projectId:slot.projectId, grant:slot.grant, request:slot.request,
      title, folder:known?.folder ?? slot.folder, pick:!known, expires:Date.parse(slot.expires)}
  }
  function display() {
    notify({type:'grants',items:config.places.filter(p=>config.taskApprovals.includes(p.id))
      .map(({id,folder})=>({id,folder}))})
  }
  function persist(places,taskApprovals) {
    save({...config, places, taskApprovals})
    config.places.splice(0,config.places.length,...places)
    config.taskApprovals=taskApprovals
    decisionVersion++
    display()
  }
  return {
    display,
    declined:()=>[...denied],
    get decisionVersion() { return decisionVersion },
    notify,
    handle(message) {
      if (message?.action === 'revoke' && config.taskApprovals.includes(message.id)) {
        persist([...config.places],config.taskApprovals.filter(id=>id!==message.id))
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
        try {
          if (!safeFolder(folder) || !sameFolder(folder,ask.folder)) throw Error('folder')
          verify(folder)
        } catch {
          pending.delete(ask.request)
          denied.add(ask.request)
          throw Error('folder')
        }
        ask.decision = folder
      }
    },
    sync(enabled,acknowledged) {
      for (const id of acknowledged) denied.delete(id)
      const live = new Set()
      for (const slot of enabled) {
        if (![slot.request,slot.id,slot.projectId,slot.grant].every(uuid) || !safeFolder(slot.folder) ||
          denied.has(slot.request) || config.taskApprovals.includes(slot.id)) continue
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
          try {
            verify(prior.decision)
            const places = [...config.places]
            if (prior.pick) places.push({id:slot.id,projectId:slot.projectId,folder:prior.decision})
            persist(places,[...config.taskApprovals,slot.id])
          } catch {
            denied.add(slot.request)
            decisionVersion++
            notify({type:'saveError'})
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
    config.taskApprovals=config.places.filter(p=>previous.taskApprovals?.includes(p.id) &&
      previous.places.some(old=>p.id===old.id && p.projectId===old.projectId && sameFolder(p.folder,old.folder))
    ).map(p=>p.id)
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
      if(!warned && time-offlineSince>=5*60_000 && config.taskApprovals.length) {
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
  let desktop,wake,request,stopping=false,clicked=false
  const wait=ms=>stopping ? Promise.resolve() : new Promise(resolve=>{
    const timer=setTimeout(resolve,ms)
    wake=()=>{clearTimeout(timer); resolve()}
  })
  const stop=()=>{stopping=true; admin?.authorize(false); if(desktop) desktop.stopping=true; desktop?.hooks?.close(); request?.close(); wake?.()}
  input.on('close',stop)
  input.on('line',line=>{
    try {
      const msg=JSON.parse(line)
      if(msg.action==='stop'){stop();return}
      // Withdrawing an approval still ends running work while the app waits for it.
      if(stopping && msg.action!=='revoke') return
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
    } catch(e){notify({type:e.message==='folder'?'folderError':'saveError'});wake?.()}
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
    desktop=localDecisions(config,data=>saveSetup(file,data),connectionEvents(config,newlyPaired,notify))
    desktop.installer=installer(config,notify)
    const token=await pairingToken(config.anchor)
    desktop.access=agentAccess(join(root,'access'),config.anchor,token)
    desktop.hooks=hookView(config,join(root,'hooks.json'),token,notify,{kept,lang:process.argv[2]==='de'?'de':'en'})
    await desktop.hooks.load()
    desktop.admin=admin
    desktop.wait=wait
    desktop.wake=()=>wake?.()
    desktop.display()
    await runDevice(config,'--remember',desktop)
  } finally {clearInterval(tending);admin?.authorize(false);request?.close();notices.close();input.close();process.stdin.pause()}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{process.exitCode=1})
}
