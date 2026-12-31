import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as mutex } from 'node:net'
import { once } from 'node:events'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { atomic, protect } from './mcp-bridge.mjs'
import { memoryUrl } from './pinbase.mjs'

const issuer = new URL(memoryUrl).origin
const endpoint = memoryUrl + '/oauth/'
const nonce = () => randomBytes(32).toString('base64url')
const clientId = /^pbmc_[a-f0-9-]{36}$/
const options = (body, signal) => ({
  method: 'POST', redirect: 'error', body,
  signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
})

async function exchange(parameters, fetcher, signal = new AbortController().signal) {
  const body = new URLSearchParams({ ...parameters, resource: memoryUrl })
  const reply = await fetcher(endpoint + 'token', options(body, signal))
  if (!reply.ok) throw Error(reply.status === 400 ? 'expired' : 'network')
  const data = await reply.json()
  if (data.token_type !== 'Bearer' || !/^pbo_[\w-]{43}$/.test(data.access_token) ||
      !/^pbr_[\w-]{43}$/.test(data.refresh_token) || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1)
    throw Error('login')
  return { client: parameters.client_id, access: data.access_token, refresh: data.refresh_token,
    until: Date.now() + data.expires_in * 1000 }
}

// The temporary browser callback accepts only the current sign-in. Never echo parameters into a page or a log.
export async function signIn(open, cancel, fetcher = fetch) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(3 * 60_000)])
  const state = nonce(), verifier = nonce()
  const path = '/callback/' + nonce()
  const server = createServer({ headersTimeout: 5000, requestTimeout: 5000 })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening', { signal })
    const origin = 'http://127.0.0.1:' + server.address().port
    const redirect = origin + path
    const registration = await fetcher(endpoint + 'register', {
      ...options(JSON.stringify({ client_name: 'Pinbase Desktop · Claude Code', redirect_uris: [redirect],
        token_endpoint_auth_method: 'none', response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'] }), signal),
      headers: { 'content-type': 'application/json' }
    })
    if (!registration.ok) throw Error('network')
    const { client_id: client } = await registration.json()
    if (!clientId.test(client)) throw Error('login')
    const query = new URLSearchParams({
      response_type: 'code', client_id: client, redirect_uri: redirect, state,
      resource: memoryUrl, scope: 'memory offline_access', code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url')
    })
    const code = await new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const abort = () => reject(Error(cancel.aborted ? 'cancelled' : 'timeout'))
      signal.addEventListener('abort', abort, { once: true })
      let done = false
      server.on('request', (req, res) => {
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.setHeader('referrer-policy', 'no-referrer')
        res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
        res.setHeader('connection', 'close')
        let url
        try { url = new URL(req.url, origin) } catch { /* reject below */ }
        const one = key => url?.searchParams.getAll(key).length === 1 ? url.searchParams.get(key) : null
        if (done || signal.aborted || req.method !== 'GET' || 'http://' + req.headers.host !== origin ||
            url?.origin !== origin || url.pathname !== path || one('state') !== state || one('iss') !== issuer ||
            (url.searchParams.has('error') ? one('error') !== 'access_denied' || url.searchParams.has('code')
              : !/^pbc_[\w-]{43}$/.test(one('code')))) {
          res.writeHead(400).end('Invalid response.')
          return
        }
        done = true
        signal.removeEventListener('abort', abort)
        res.end('Zurück zu Pinbase Desktop. / Return to Pinbase Desktop.')
        if (one('error')) reject(Error('denied'))
        else resolve(one('code'))
      })
      Promise.resolve(open(endpoint + 'authorize?' + query)).catch(reject)
    })
    signal.throwIfAborted()
    return await exchange({ grant_type: 'authorization_code', client_id: client, redirect_uri: redirect,
      code, code_verifier: verifier }, fetcher)
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

export async function revoke(grant, fetcher = fetch) {
  const reply = await fetcher(endpoint + 'revoke', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ client_id: grant.client, token: grant.refresh }) })
  if (!reply.ok) throw Error('revoke')
}

// The MCP process and short-lived hooks share one rotating grant. A named pipe is a Windows
// process lock only. It carries no data and the OS releases it on exit, even after a crash.
export async function exclusive(path, fn) {
  const name = '\\\\.\\pipe\\pinbase-claude-' + createHash('sha256').update(path.toLowerCase()).digest('hex')
  const start = Date.now()
  for (;;) {
    const lock = mutex(socket => socket.destroy())
    try {
      lock.listen(name)
      await once(lock, 'listening')
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || Date.now() - start > 10000) throw Error('busy')
      await wait(100)
      continue
    }
    try { return await fn() } finally { lock.close() }
  }
}

export function grantStore(dir, { seal = protect, fetcher = fetch, lock = exclusive } = {}) {
  const file = join(dir, 'access.bin')
  const read = async () => JSON.parse(await seal(await readFile(file, 'ascii'), true))
  const write = async data => atomic(file, await seal(JSON.stringify(data)))
  return {
    async install(data) {
      await lock(file, async () => {
        try { await readFile(file, 'ascii'); throw Error('conflict') }
        catch (e) { if (e.code !== 'ENOENT') throw e }
        await write(data)
      })
    },
    async access(id, anchor) {
      const current = async () => {
        const data = await read()
        if (data.id !== id || data.anchor !== anchor || !clientId.test(data.grant?.client)) throw Error('expired')
        return data
      }
      const { grant } = await current()
      if (grant.until > Date.now() + 60000) return grant.access
      return lock(file, async () => {
        const data = await current()
        if (data.grant.until <= Date.now() + 60000) {
          const next = await exchange({ client_id: data.grant.client, grant_type: 'refresh_token',
            refresh_token: data.grant.refresh }, fetcher)
          try { await write({ ...data, grant: next }) }
          catch (e) { await revoke(next, fetcher).catch(() => {}); throw e }
          return next.access
        }
        return data.grant.access
      })
    },
    async remove(id) {
      return lock(file, async () => {
        const data = await read()
        if (data.id !== id) throw Error('changed')
        const revoked = await revoke(data.grant, fetcher).then(() => true, () => false)
        await unlink(file)
        return revoked
      })
    }
  }
}
