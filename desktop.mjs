import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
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
  // An imported setup describes candidates only. Permissions come from the local dialog.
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
    display()
  }
  return {
    display,
    declined:()=>[...denied],
    notify,
    handle(message) {
      if (message?.action === 'revoke' && config.taskApprovals.includes(message.id)) {
        persist([...config.places],config.taskApprovals.filter(id=>id!==message.id))
        return
      }
      const ask = pending.get(message?.request)
      if (!ask || ask.expires<=now() || ask.id!==message.id || ask.decision) return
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

async function main() {
  const root = join(process.env.LOCALAPPDATA,'Pinbase','Connect Desktop')
  mkdirSync(root,{recursive:true})
  const file=join(root,'machine.json')
  const read = path => JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''))
  const config=process.argv[2] ? importSetup(read(process.argv[2])) : validate(read(file))
  if (process.argv[2]) saveSetup(file,config)
  const notify = event => process.stdout.write('PBC '+JSON.stringify(event)+'\n')
  const desktop=localDecisions(config,data=>saveSetup(file,data),notify)
  let wake
  desktop.wait = ms=>desktop.stopping ? Promise.resolve() : new Promise(resolve=>{
    const timer=setTimeout(resolve,ms)
    wake=()=>{clearTimeout(timer); resolve()}
  })
  const input=createInterface({input:process.stdin})
  const stop=()=>{ desktop.stopping=true; wake?.() }
  input.on('close',stop)
  input.on('line',line=>{
    try {
      const msg=JSON.parse(line)
      if (msg.action==='stop') { stop(); return }
      desktop.handle(msg)
      wake?.()
    } catch (e) {notify({type:e.message==='folder'?'folderError':'saveError'});wake?.()}
  })
  desktop.display()
  try { await runDevice(config,'--remember',desktop) }
  finally { input.close(); process.stdin.pause() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{process.exitCode=1})
}
