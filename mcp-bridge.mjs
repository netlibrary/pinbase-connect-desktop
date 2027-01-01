import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve, dirname, relative, isAbsolute } from 'node:path'
import { readFile, realpath, mkdir, rename, writeFile, unlink } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export const profiles = () => join(process.env.LOCALAPPDATA || homedir(), 'Pinbase', 'Connect Desktop', 'mcp')
export function run(command, args, cwd, input = '', timeout = 15000) {
  return new Promise((ok, fail) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout })
    let text = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s) => {
      text += s
      if (text.length > 1024 * 1024) child.kill()
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', () => fail(Error('missing')))
    child.on('close', (code) => (code === 0 ? ok(text.trim()) : fail(Error('client'))))
  })
}

// Windows DPAPI binds the credential to the current user. Input is never a command-line argument.
export async function protect(value, open = false) {
  if (process.platform !== 'win32') throw Error('platform')
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const cmd =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
    '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' +
    (open ? 'Unprotect' : 'Protect') +
    '($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))'
  const result = await run(
    exe,
    ['-NoProfile', '-NonInteractive', '-Command', cmd],
    dirname(exe),
    open ? value : Buffer.from(value, 'utf8').toString('base64')
  )
  if (!result) throw Error('storage')
  return open ? Buffer.from(result, 'base64').toString('utf8') : result
}
/**
 * `check` runs right before the new file takes the place of the old one. If it throws, the old one stays.
 * Windows refuses while any program has the old one open, even for reading. That is mostly over in a moment.
 */
export async function atomic(file, body, check) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, body, { mode: 0o600, flag: 'wx', flush: true })
    for (let pause = 10; ; pause *= 2) {
      await check?.()
      try {
        await rename(temp, file)
        break
      } catch (e) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || pause > 320) throw e
      }
      await wait(pause)
    }
  } finally {
    await unlink(temp).catch(() => {})
  }
}
function pathFor(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('profile')
  return join(profiles(), id + '.bin')
}
export async function storeProfile(id, data) {
  await mkdir(profiles(), { recursive: true })
  await atomic(pathFor(id), await protect(JSON.stringify(data)))
}
export async function profile(id) {
  const p = JSON.parse(await protect(await readFile(pathFor(id), 'utf8'), true))
  if (!/^pbmt_[\w-]{43}$/.test(p.key) || !isAbsolute(p.folder)) throw Error('profile')
  return p
}
export function inside(root, dir) {
  const rel = relative(root, dir)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'))
}
export async function rpc(key, msg, fetcher = fetch) {
  const res = await fetcher('https://api.pinbase.app/connect/v1/mcp', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
    headers: {
      authorization: 'Bearer ' + key,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream'
    },
    body: JSON.stringify(msg)
  })
  if (!res.ok) throw Error('access')
  if (res.status === 202) return
  const body = await res.json()
  if (body.jsonrpc !== '2.0' || body.id !== msg.id) throw Error('response')
  return body
}

async function serve() {
  const p = await profile(process.argv[2])
  const folder = await realpath(p.folder)
  if (relative(p.folder, folder) !== '' || !inside(folder, await realpath(process.cwd())))
    throw Error('folder')
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    let msg
    try {
      msg = JSON.parse(line)
      if (msg?.id == null) continue
      const result = await rpc(p.key, msg)
      if (result) process.stdout.write(JSON.stringify(result) + '\n')
    } catch {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg?.id ?? null,
          error: { code: -32000, message: 'Check access in Pinbase Agents.' }
        }) + '\n'
      )
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  serve().catch(() => {
    process.exitCode = 1
  })
