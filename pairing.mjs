import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { hostname, homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { computerUrl, site } from './pinbase.mjs'

const id = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const fileName = new RegExp('^('+id+')\\.machine$')
const connect = site+'/app/connect'
const hex = () => randomBytes(32).toString('hex')
const home = () => join(homedir(),'.pinbase','connect')

// Only the initiating browser tab knows the return state. Only the local process
// holds the device credential. Neither is included in the initial Connect link.
export async function browserRequest({machine=hostname(), now=Date.now}={}) {
  const challenge=hex()
  const token=hex()
  const expires=now()+600000
  const path=new RegExp('^/pinbase/'+challenge+'/('+id+')/([a-f0-9]{64})$')
  let resolve
  const result=new Promise(done=>{resolve=done})
  let host, timer, closed=false
  const close=()=>{
    if(closed)return
    closed=true
    clearTimeout(timer)
    server.close()
    resolve(null)
  }
  const server=createServer({requestTimeout:5000,headersTimeout:5000},(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Connection','close')
    const match=path.exec(req.url)
    if(closed || now()>=expires || req.method!=='GET' || req.headers.host!==host || !match ||
      req.headers['sec-fetch-mode']!=='navigate' || req.headers['sec-fetch-dest']!=='document'){
      res.writeHead(404).end()
      return
    }
    const [,anchor,state]=match
    const code=createHash('sha256').update('device:'+anchor+':'+token).digest('hex').slice(0,20)
    res.writeHead(303,{Location:connect+'#desktop-return/'+state+'/'+code}).end()
    resolve({anchor,token,expires})
    close()
  })
  server.maxConnections=8
  await new Promise((ok,fail)=>{
    server.once('error',fail)
    server.listen(0,'127.0.0.1',ok)
  })
  const port=server.address().port
  host='127.0.0.1:'+port
  timer=setTimeout(close,600000)
  return {url:connect+'#desktop/'+port+'/'+challenge+'/'+encodeURIComponent(machine),result,close}
}

export async function discover({anchor,token},fetcher=fetch) {
  const response=await fetcher(computerUrl,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({device:anchor,machine:hostname(),tool:'codex',desktop:'windows',discover:true})
  })
  if(response.status===401) return null
  if(!response.ok) throw Error('offline')
  const {places}=await response.json()
  if(!Array.isArray(places) || !places.some(p=>p.id===anchor)) throw Error('configuration')
  return {anchor,tool:'codex',places}
}

export async function restorePairing(preferred,fetcher=fetch,root=home()) {
  const files=await readdir(root,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT') return []; throw e})
  const anchors=files.filter(f=>f.isFile()).map(f=>fileName.exec(f.name)?.[1]).filter(Boolean)
  const valid=[]
  for(const anchor of anchors.sort((a,b)=>Number(b===preferred)-Number(a===preferred))) {
    const token=await readFile(join(root,anchor+'.machine'),'utf8')
    if(!/^[a-f0-9]{64}$/.test(token)) continue
    const config=await discover({anchor,token},fetcher)
    if(!config)continue
    if(anchor===preferred) return config
    valid.push(config)
  }
  // Several accounts can share this Windows profile. Never guess which account to use.
  return valid.length===1 ? valid[0] : null
}

export const pairingToken=(anchor,root=home())=>readFile(join(root,anchor+'.machine'),'utf8')

export async function rememberPairing({anchor,token},root=home()) {
  await mkdir(root,{recursive:true,mode:0o700})
  const file=join(root,anchor+'.machine')
  const tmp=file+'.'+hex()+'.tmp'
  try {
    await writeFile(tmp,token,{flag:'wx',mode:0o600})
    await rename(tmp,file)
  } finally {await unlink(tmp).catch(()=>{})}
}
