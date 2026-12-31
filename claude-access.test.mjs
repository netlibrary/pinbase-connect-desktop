import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signIn, grantStore } from './claude-access.mjs'
import { memoryUrl } from './pinbase.mjs'

const client_id = 'pbmc_' + randomUUID()
const code = 'pbc_' + 'c'.repeat(43)
const access = 'pbo_' + 'a'.repeat(43)
const refresh = 'pbr_' + 'r'.repeat(43)
const grant = () => Response.json({
  access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer'
})
const registration = () => Response.json({ client_id })
const redirect = link => {
  const query = new URL(link).searchParams
  const callback = new URL(query.get('redirect_uri'))
  callback.searchParams.set('iss', new URL(memoryUrl).origin)
  callback.searchParams.set('state', query.get('state'))
  callback.searchParams.set('code', code)
  return callback
}

test('only the current loopback response finishes the browser grant, then the listener closes', async () => {
  let url, callback, registered, count = 0
  const requester = async (target, options) => {
    assert.equal(options.redirect, 'error')
    if (target === memoryUrl + '/oauth/register') {
      registered = JSON.parse(options.body).redirect_uris[0]
      return registration()
    }
    count++
    assert.equal(target, memoryUrl + '/oauth/token')
    assert.equal(options.body.get('code'), code)
    assert.equal(options.body.get('redirect_uri'), registered)
    assert.equal(options.body.get('resource'), memoryUrl)
    assert.equal(options.body.get('client_id'), client_id)
    assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),
      url.searchParams.get('code_challenge'))
    return grant()
  }
  const consent = async link => {
    url = new URL(link)
    assert.equal(url.origin + url.pathname, memoryUrl + '/oauth/authorize')
    assert.equal(url.searchParams.get('redirect_uri'), registered)
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(url.searchParams.has('code_verifier'), false)
    assert.match(registered, /^http:\/\/127\.0\.0\.1:\d+\/callback\//)
    callback = redirect(link)
    for (const change of [u => u.searchParams.append('state', 'bad'), u => u.searchParams.set('iss', 'other'),
      u => u.searchParams.set('code', 'bad'), u => u.searchParams.set('state', 'wrong'), u => { u.pathname = '/' }]) {
      const bad = new URL(callback)
      change(bad)
      assert.equal((await fetch(bad)).status, 400)
    }
    assert.equal(count, 0)
    const reply = await fetch(callback)
    assert.equal(reply.status, 200)
    assert.equal((await reply.text()).includes(code), false)
  }
  const data = await signIn(consent, new AbortController().signal, requester)
  assert.equal(data.access, access)
  assert.equal(count, 1)
  await assert.rejects(fetch(callback))
})

test('denial and local cancellation never exchange a code', async () => {
  for (const choice of ['denied', 'cancelled']) {
    const stop = new AbortController()
    let callback
    const open = async link => {
      callback = redirect(link)
      if (choice === 'cancelled') return stop.abort()
      callback.searchParams.delete('code')
      callback.searchParams.set('error', 'access_denied')
      await fetch(callback)
    }
    await assert.rejects(signIn(open, stop.signal, async url => {
      assert.equal(url, memoryUrl + '/oauth/register')
      return registration()
    }), new RegExp(choice))
    await assert.rejects(fetch(callback))
  }
})

test('a hook and MCP rotate a sealed test grant only once and revoke the current one', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pb-grant-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const id = randomUUID(), anchor = randomUUID()
  let rotated = 0, revoked = 0
  const fetcher = async (url, opts) => {
    if (url.endsWith('/revoke')) {
      assert.equal(opts.body.get('token'), refresh)
      revoked++
      return new Response()
    }
    assert.equal(opts.body.get('grant_type'), 'refresh_token')
    assert.equal(opts.body.get('refresh_token'), 'test-refresh')
    rotated++
    return grant()
  }
  const vault = grantStore(dir, { fetcher, seal: async (s, back) =>
    back ? Buffer.from(s, 'base64').toString() : Buffer.from(s).toString('base64') })
  const data = { id, anchor, grant: { client: client_id, until: 0, refresh: 'test-refresh' } }
  await vault.install(data)
  await assert.rejects(vault.install(data), /conflict/)
  await assert.rejects(vault.access(id, randomUUID()), /expired/)
  await assert.rejects(vault.remove(randomUUID()), /changed/)
  assert.equal(rotated, 0)
  assert.deepEqual(await Promise.all([vault.access(id, anchor), vault.access(id, anchor)]), [access, access])
  assert.equal(rotated, 1)
  assert.equal((await readFile(join(dir, 'access.bin'), 'utf8')).includes(access), false)
  assert.equal(await vault.remove(id), true)
  assert.equal(revoked, 1)
  await assert.rejects(vault.access(id, anchor), { code: 'ENOENT' })
})
