import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeOllama } from './fake-ollama.mjs'
import { ollama, openModel, pullModel } from './ollama.mjs'
import { reasons } from './reasons.mjs'

const [big, small] = ['sha256:' + 'a'.repeat(64), 'sha256:' + 'b'.repeat(64)]
const layers = () => ({ [big]: 4000, [small]: 40 })
async function start(t, pull) {
  const fake = await fakeOllama(t, [{ text: 'ok' }], { layers: layers(), pull }), said = []
  return { ...fake, said, load: more => pullModel({ model: 'klein', url: fake.url, every: 0, progress: p => said.push(p), ...more }) }
}

test('Laden zeigt den Fortschritt über alle Schichten, danach ist das Modell da', async t => {
  const a = await start(t)
  await a.load()
  assert.deepEqual(a.pulls, [{ model: 'klein', stream: true }])
  assert.deepEqual(a.said.slice(0, 5), [0, 1000, 2000, 3000, 4000].map(done => ({ state: 'loading', done, total: 4000 })))
  assert.deepEqual(a.said.at(5), { state: 'loading', done: 4000, total: 4040 })
  assert.deepEqual(a.said.at(-1), { state: 'checking', done: 4040, total: 4040 })
  assert.ok(a.said.every((p, i) => p.done <= p.total && (!i || p.done >= a.said[i - 1].done)))
  assert.equal((await openModel({ model: 'klein', url: a.url, size: 8192 })).name, 'klein')
  // Mit Abstand zwischen den Meldungen kommen weniger, die letzte aber immer.
  const b = await start(t)
  await b.load({ every: 60_000 })
  assert.deepEqual(b.said, [{ state: 'loading', done: 0, total: 4000 }, { state: 'checking', done: 4040, total: 4040 }])
})

test('von selbst lädt niemand etwas', async t => {
  const a = await start(t)
  await assert.rejects(openModel({ model: 'klein', url: a.url }), /missing/)
  await assert.rejects(openModel({ model: 'klein', url: a.url, size: 8192 }), /missing/)
  assert.deepEqual([a.pulls, a.loads, a.requests], [[], [], []])
})

test('Fehler beim Laden haben einen Grund, den der Nutzer versteht', async t => {
  const cases = {
    space: ['write /models/blobs/sha256-a: no space left on device', 'max retries exceeded: write C:\\models\\sha256-a-partial-3: There is not enough space on the disk.',
      'max retries exceeded: write D:\\x: Es steht nicht genug Speicherplatz auf dem Datenträger zur Verfügung.'],
    internet: ['pull model manifest: Get "https://registry.ollama.ai/v2/library/x/manifests/y": dial tcp: lookup registry.ollama.ai: no such host', 'max retries exceeded: unexpected EOF', 'net/http: TLS handshake timeout'],
    unknown: ['pull model manifest: file does not exist'],
    old: ['pull model manifest: 412: \n\nThe model you are attempting to pull requires a newer version of Ollama.\n\nPlease download the latest version'],
    failed: ['digest mismatch, file must be downloaded again']
  }
  for (const [reason, errors] of Object.entries(cases)) for (const error of errors) {
    const a = await start(t, done => done >= 2000 && { error })
    await assert.rejects(a.load(), e => e.message === reason && e.cause === error, error)
    assert.ok(reasons.de[reason] && reasons.en[reason])
    assert.equal(a.said.at(-1).done, 2000)
  }
  for (const status of [400, 404, 500]) await assert.rejects(pullModel({ model: 'x', server: ollama('http://127.0.0.1:1', async () => new Response('{"error":"pull model manifest: file does not exist"}', { status })) }), /unknown/)
  // Ollama endet mittendrin oder läuft gar nicht.
  await assert.rejects((await start(t, done => done >= 2000 && { drop: true })).load(), /offline/)
  await assert.rejects(pullModel({ model: 'klein', url: 'http://127.0.0.1:1' }), /offline/)
  await assert.rejects(pullModel({ model: 'x', server: ollama('http://127.0.0.1:1', async () => new Response('{"status":"pulling manifest"}\n')) }), /offline/)
  await assert.rejects(pullModel({ model: 'klein', url: 'http://example.com' }), /address/)
})

test('Abbrechen beendet das Laden auch in Ollama, und danach geht es an derselben Stelle weiter', async t => {
  let hang = true
  const a = await start(t, done => hang && done >= 2000 && { hang: true }), stop = new AbortController()
  const running = a.load({ signal: stop.signal, progress: p => { a.said.push(p); if (p.done === 2000) stop.abort() } })
  await assert.rejects(running, /stopped/)
  for (let i = 0; i < 50 && !a.closed.length; i++) await new Promise(done => setTimeout(done, 20))
  assert.deepEqual([a.closed, a.have[big]], [['pull'], 2000])
  hang = false
  a.said.length = 0
  await a.load()
  assert.deepEqual([a.said[0], a.said.at(-1)], [{ state: 'loading', done: 2000, total: 4000 }, { state: 'checking', done: 4040, total: 4040 }])
  // Schon vorher abgebrochen fängt es gar nicht erst an.
  const b = await start(t)
  await assert.rejects(b.load({ signal: AbortSignal.abort() }), /stopped/)
  assert.deepEqual(b.pulls, [])
})

test('nach voller Platte geht es mit dem Geladenen weiter, und eine Schicht zählt nie zurück', async t => {
  let full = true
  const a = await start(t, done => full && done >= 3000 && { error: 'no space left on device' })
  await assert.rejects(a.load(), /space/)
  full = false
  a.said.length = 0
  await a.load()
  assert.equal(a.said[0].done, 3000)
  const lines = [100, 60, 80, 200].map(completed => JSON.stringify({ status: 'pulling a', digest: big, total: 200, completed })).join('\n') + '\n{"status":"success"}\n', said = []
  await pullModel({ model: 'x', every: 0, progress: p => said.push(p.done), server: ollama('http://127.0.0.1:1', async () => new Response(lines)) })
  assert.deepEqual(said, [100, 100, 100, 200])
})

test('falsche Zahlen von Ollama kommen nicht in die Anzeige', async () => {
  const said = [], parts = [{ total: '100', completed: 5 }, { total: 100, completed: 'x' }, { total: 100, completed: '50' }, { total: 100, completed: -5 }, { total: 100, completed: 40 }]
  const lines = parts.map(part => JSON.stringify({ status: 'pulling a', digest: big, ...part })).join('\n') + '\n{"status":"success"}\n'
  await pullModel({ model: 'x', every: 0, progress: p => said.push([p.done, p.total]), server: ollama('http://127.0.0.1:1', async () => new Response(lines)) })
  assert.deepEqual(said, [[0, 100], [0, 100], [0, 100], [40, 100]])
})
