import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { channelUrl } from './pinbase.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
/** Claude Code in the Windows app keeps its chats in a file of its own. Older versions never touch it. */
export const claudeChats = '.claude.chats'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const scope = ({anchor, tool, projectId, connectionId, folder, grant}) =>
  digest([anchor, tool, projectId, connectionId, folder, grant])

// Never take a thread ID from the network. The file is bound to this pairing
// and contains only IDs, version digests and a fingerprint of the local grant.
export function chatBook(home, anchor, token, end = '.chats') {
  if (!uuid(anchor)) throw Error('config')
  const file = home && join(home, anchor + end)
  const sign = entries => createHmac('sha256', token).update('pinbase-chats-v1:' + anchor + ':' + JSON.stringify(entries)).digest()
  let rows = []
  if (file) {
    try {
      const { entries, signature } = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(entries) && entries.length <= 5000 && typeof signature === 'string' &&
        timingSafeEqual(sign(entries), Buffer.from(signature, 'hex')) &&
        entries.every(e => [e.id, e.binding, e.threadId].every(uuid) && (e.roleId === null || uuid(e.roleId))
          && /^[a-f0-9]{64}$/.test(e.scope) && /^[a-f0-9]{64}$/.test(e.version))) rows = entries
    } catch (e) {
      // A damaged or foreign file can never provide a valid destination.
      if (e.code && e.code !== 'ENOENT' && e.code !== 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH') throw Error('storage')
    }
  }
  function save(entries) {
    if (file) {
      const temp = file + '.' + randomUUID() + '.tmp'
      try {
        if (entries.length) {
          mkdirSync(home, {recursive:true, mode:0o700})
          writeFileSync(temp, JSON.stringify({entries, signature:sign(entries).toString('hex')}), {flag:'wx',mode:0o600})
          renameSync(temp, file)
        } else unlinkSync(file)
      } catch (e) {
        if (entries.length || e.code !== 'ENOENT') throw Error('storage')
      } finally { try { unlinkSync(temp) } catch {} }
    }
    rows = entries
  }
  function prune(test) {
    const next = rows.filter(test)
    if (next.length !== rows.length) save(next)
  }
  return {
    reconcile(places) {
      const current = new Set(places.map(scope))
      prune(e => current.has(e.scope))
    },
    forPlace(place) {
      const key = scope(place)
      return {
        get bindings() { return rows.filter(e => e.scope === key).map(e => e.binding) },
        keep(ids) {
          if (!Array.isArray(ids) || !ids.every(uuid)) throw Error('invalid')
          const live = new Set(ids)
          prune(e => e.scope !== key || live.has(e.binding))
        },
        forget(binding) { prune(e => e.scope !== key || e.binding !== binding) },
        prepare(input) {
          const { id, binding, roleId, reply } = input
          if (![id, binding].every(uuid) || !(roleId === null || uuid(roleId))) throw Error('invalid')
          const row = rows.find(e => e.scope === key && e.id === id)
          if (reply && (!row || row.binding !== binding || row.roleId !== roleId)) throw Error('unknown')
          const version = digest(input.version)
          if (row && (row.version === version || (!reply && row.binding === binding))) throw Error('duplicate')
          return {
            threadId: reply ? row.threadId : undefined,
            remember(threadId) {
              if (!uuid(threadId) || (reply && row.threadId !== threadId)) throw Error('unknown')
              const next = rows.filter(e => e.scope !== key || e.id !== id)
              save([...next, { scope:key, id, binding, roleId, threadId, version }])
            }
          }
        }
      }
    }
  }
}

// The socket can only wake an already approved receiver. Polling remains
// responsible for credentials, workspace validation and claiming work.
export function taskChannel(wake, create = () => new WebSocket(channelUrl, 'pinbase.tasks.v1')) {
  let socket, timeout, scope = '', online = false, retryAt = 0, backoff = 1000
  function close() {
    clearTimeout(timeout)
    const previous = socket
    socket = undefined
    online = false
    previous?.close()
  }
  return {
    close,
    get ready() { return online },
    needsTicket(grants) {
      const next = [...grants].sort().join(',')
      if (next !== scope) { close(); scope = next; retryAt = 0 }
      return !!next && !socket && Date.now() >= retryAt
    },
    connect(ticket, grants) {
      if (socket || !grants.length || typeof ticket !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(ticket)) return
      const allowed = new Set(grants)
      let ws
      const lost = () => {
        if (socket !== ws) return
        close()
        retryAt = Date.now() + backoff
        backoff = Math.min(60_000, backoff * 2)
      }
      try {
        ws = socket = create()
        timeout = setTimeout(lost, 8000)
        ws.onopen = () => { if (socket === ws) ws.send(ticket) }
        ws.onclose = ws.onerror = lost
        ws.onmessage = ({data}) => {
          if (socket !== ws) return
          if (!online && data === 'ready') {
            clearTimeout(timeout)
            online = true
            backoff = 1000
            // Check the gap between the last request and the handshake.
            for (const grant of allowed) wake(grant)
          } else if (online && typeof data === 'string' && data.startsWith('wake:') && allowed.has(data.slice(5))) {
            wake(data.slice(5))
          } else lost()
        }
      } catch { lost() }
    }
  }
}
