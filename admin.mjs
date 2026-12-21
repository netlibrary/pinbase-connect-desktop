import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const port = 5100
const host = '127.0.0.1'

// Only a local, opt-in SSH destination. No commands, credentials or URLs from Pinbase.
export function adminTarget(root) {
  try {
    const target = readFileSync(join(root, 'admin-target.txt'), 'utf8').trim()
    return /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}@)?[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/.test(target) ? target : null
  } catch { return null }
}

export function startSsh(target, launch = spawn, windows = process.env.SystemRoot) {
  const executable = join(windows, 'System32', 'OpenSSH', 'ssh.exe')
  return launch(executable, [
    '-N', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=8', '-o', 'ForwardAgent=no',
    '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=2',
    '-L', host + ':' + port + ':127.0.0.1:5100', target
  ], { windowsHide: true, shell: false, stdio: 'ignore' })
}

function available() {
  return new Promise(resolve => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen({host, port, exclusive:true}, () => server.close(() => resolve(true)))
  })
}

export async function dashboardReady(request = fetch) {
  try {
    const response = await request('http://127.0.0.1:5100/', {
      redirect:'error', credentials:'omit', signal:AbortSignal.timeout(900)
    })
    if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel()
      return false
    }
    const reader = response.body.getReader()
    let html = ''
    try {
      while (html.length < 16384) {
        const {done, value} = await reader.read()
        if (done) break
        html += Buffer.from(value).toString('utf8')
        if (html.includes('<title>Pinbase Admin</title>')) return true
      }
    } finally { await reader.cancel() }
  } catch {}
  return false
}

// Only the tray can request open(). A heartbeat can revoke access, never start SSH.
export function adminAccess(target, notify, {free = available, start = startSsh, ready = dashboardReady,
  leaseMs = 90000, timeoutMs = 12000} = {}) {
  let allowed = false, lease, child, pending
  const report = (state, reason) => notify({type:'admin', state, reason})
  function close(reason) {
    pending = null
    const owned = child
    child = null
    if (owned && owned.exitCode === null && !owned.killed) owned.kill()
    report(allowed ? 'idle' : 'hidden', reason)
  }
  function authorize(value) {
    clearTimeout(lease)
    const next = !!target && value === true
    if (next) {
      lease = setTimeout(() => authorize(false), leaseMs)
      lease.unref()
    }
    if (allowed === next) return
    allowed = next
    if (allowed) report('idle')
    else close()
  }
  async function open() {
    if (!allowed || pending) return
    const attempt = pending = {}
    report('checking')
    try {
      if (!child) {
        const unused = await free()
        if (pending !== attempt) return
        if (!unused) return close('busy')
        const proc = child = start(target)
        proc.once('error', error => {
          if (child === proc) close(error.code === 'ENOENT' ? 'missing' : 'ssh')
        })
        proc.once('exit', () => {
          if (child === proc) close('ssh')
        })
      }
      const until = Date.now() + timeoutMs
      while (pending === attempt && Date.now() < until) {
        if (await ready()) {
          if (pending !== attempt || child.exitCode !== null || child.killed) return
          pending = null
          report('open')
          return
        }
        await delay(250)
      }
      if (pending === attempt) close('unreachable')
    } catch {
      if (pending === attempt) close('ssh')
    }
  }
  return { authorize, open, close: () => close() }
}
