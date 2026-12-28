import { test } from 'node:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { agentAccess } from './agent-access.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')
/** Verschlüsselung für den Test: umkehrbar und ohne Klartext in der Datei */
const seal = async (value, open = false) => open ? Buffer.from(value, 'hex').reverse().toString() : Buffer.from(value).reverse().toString('hex')

function setup(t) {
  const folder = join(mkdtempSync(join(tmpdir(), 'pinbase-access-')), 'access')
  t.after(() => rmSync(join(folder, '..'), { recursive: true, force: true }))
  const anchor = randomUUID(), token = randomBytes(32).toString('hex')
  return { folder, anchor, token, file: join(folder, anchor + '.bin'), access: (options, own = token) => agentAccess(folder, anchor, own, { seal, ...options }) }
}

test('der Zugang ist gespeichert, bevor ihn jemand erfährt, und bleibt nach einem Neustart derselbe', async t => {
  const { file, access, token } = setup(t)
  const { key, hash } = await access().read()
  assert.match(key, /^pbd_[\w-]{43}$/)
  assert.equal(hash, sha(key))
  const text = readFileSync(file, 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(text)), ['v', 'device', 'blob'])
  assert.equal(JSON.parse(text).device, sha('access:' + token))
  assert.ok(![key, hash, token].some(secret => text.includes(secret)))
  // Absturz vor dem Melden: Der nächste Start meldet denselben Fingerabdruck.
  assert.deepEqual(await access().read(), { key, hash })
  assert.equal(readFileSync(file, 'utf8'), text)
  assert.deepEqual(readdirSync(join(file, '..')), [file.slice(-40)])
})

test('mehrere Leser gleichzeitig erzeugen nur einen Zugang', async t => {
  const { access } = setup(t)
  let written = 0
  const own = access({ write: async (file, body) => { written++; writeFileSync(file, body) } })
  const all = await Promise.all([own.read(), own.read(), own.read()])
  assert.equal(new Set(all.map(a => a.hash)).size, 1)
  assert.equal(written, 1)
})

test('eine neue Kopplung ersetzt den Zugang, auch bei beschädigter Datei', async t => {
  const { folder, file, access } = setup(t)
  const first = await access().read()
  const next = randomBytes(32).toString('hex')
  const second = await access({}, next).read()
  assert.notEqual(second.hash, first.hash)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).device, sha('access:' + next))
  for (const damaged of ['', '{', 'null', '{"v":2}']) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(file, damaged)
    assert.match((await access().read()).key, /^pbd_/)
  }
})

test('ein unlesbarer Zugang dieser Kopplung bleibt liegen und wird erst nach einer Minute wieder versucht', async t => {
  const { file, access } = setup(t)
  const { hash } = await access().read()
  const before = readFileSync(file, 'utf8')
  let time = 0, tries = 0, broken = true
  const own = access({ now: () => time, seal: async (...a) => { tries++; if (broken) throw Error('private'); return seal(...a) } })
  await assert.rejects(own.read(), { message: 'access_store' })
  await assert.rejects(own.read(), { message: 'access_store' })
  assert.equal(tries, 1)
  assert.equal(readFileSync(file, 'utf8'), before)
  await assert.rejects(access({ seal: async () => 'etwas anderes' }).read(), { message: 'access_store' })
  time = 60_000
  broken = false
  assert.equal((await own.read()).hash, hash)
})

test('scheitert das Speichern oder das Zurücklesen, erfährt niemand einen Zugang', async t => {
  const { file, access } = setup(t)
  await assert.rejects(access({ write: async () => { throw Error('voll') } }).read(), { message: 'access_store' })
  assert.ok(!existsSync(file))
  await assert.rejects(access({ write: async () => {} }).read(), { message: 'access_store' })
  const other = 'pbd_' + randomBytes(32).toString('base64url')
  await assert.rejects(access({ seal: async (value, open) => open ? other : seal(value) }).read(), { message: 'access_store' })
})

test('Windows verschlüsselt den Zugang für diesen Benutzer', { skip: process.platform !== 'win32' }, async t => {
  const { folder, anchor, token, file } = setup(t)
  const { key, hash } = await agentAccess(folder, anchor, token).read()
  assert.ok(!Buffer.from(JSON.parse(readFileSync(file, 'utf8')).blob, 'base64').includes(key))
  assert.equal((await agentAccess(folder, anchor, token).read()).hash, hash)
})
