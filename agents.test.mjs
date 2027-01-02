import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { finishRuns, receiver } from './device.mjs'
import { rememberPairing } from './pairing.mjs'

// Die Variable des Rechners, auf dem die Tests laufen, spielt keine Rolle.
delete process.env.PINBASE_MEMORY_KEY_CODEX

const place = name => ({id:randomUUID(), projectId:randomUUID(), folder:join(process.cwd(),name), grant:randomUUID()})
const order = p => ({id:randomUUID(), version:randomUUID(), projectId:p.projectId, roleId:null, free:true, reply:false})
const turn = () => new Promise(resolve => setImmediate(resolve))

/** Agent, der einen Auftrag annimmt und arbeitet, bis finish() kommt. */
function agent(change) {
  let settled
  const client = {
    busy:false, started:[], stopped:[], closed:0,
    onSettled(callback) { settled = callback },
    async dispatch(input) { client.busy = true; client.started.push(input.version) },
    acknowledgeEnd() { client.endedVersion = client.endedFailure = undefined },
    stop(version) {
      if (!client.busy) return
      client.stopped.push(version)
      client.finish('AGENT')
    },
    close() { client.closed++; client.busy = false },
    finish(failure = 'UNCONFIRMED', report) {
      Object.assign(client, {busy:false, endedVersion:client.started.at(-1), endedFailure:failure, endedReport:report})
      settled?.()
    }
  }
  return Object.assign(client, change)
}

/** Server und Arbeitsorte. tasks wartet je Freigabe, knows sagt, ob der Server zwei Agenten kennt. */
function setup(places, {agents = {}, knows = false, desktop, launch, books} = {}) {
  const config = {anchor:places[0].id, tool:'codex', taskApprovals:places.map(p => p.id),
    places:places.map(({id,projectId,folder}) => ({id,projectId,folder}))}
  const io = {enabled:places, tasks:{}, stops:{}, asks:[], heartbeats:[], woken:new Set(), agents, status:200, config}
  const device = receiver(config, launch ?? (async p => agents[p.grant] ??= agent()), async (_, options) => {
    const data = JSON.parse(options.body)
    if (data.device) {
      io.heartbeats.push(data)
      if (io.status !== 200) return new Response(null, {status:io.status})
      return Response.json({enabled:io.enabled.map(p => ({...p, ...(knows ? {claude:randomUUID()} : {})}))})
    }
    io.asks.push(data)
    await io.answer?.(data)
    if (data.busy || data.hold) return Response.json({task:null, stop:io.stops[data.grant]})
    const task = io.tasks[data.grant] ?? null
    delete io.tasks[data.grant]
    return Response.json({task})
  }, desktop, {books, wake:grant => { io.woken.add(grant); io.awake?.() }})
  const next = async () => {
    const batch = new Set(io.woken)
    io.woken.clear()
    await device.pull('test', batch)
  }
  return Object.assign(io, {device, next, asked:() => io.asks.splice(0).map(a => a.grant)})
}

test('ein hängender Agent hält weder das Lebenszeichen noch den anderen auf und wird nicht doppelt geprüft', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const [a, b] = [place('a'), place('b')]
  let checks = 0, release
  const slow = agent({signedIn:() => { checks++; return new Promise(resolve => { release = resolve }) }})
  const io = setup([a, b], {agents:{[a.grant]:slow}})
  for (let round = 1; round <= 2; round++) {
    let over = false
    const poll = io.device.poll('test').then(() => { over = true })
    for (let i = 0; i < 20; i++) await turn()
    assert.deepEqual(io.asked(), [b.grant])
    t.mock.timers.tick(9_999)
    await turn()
    assert.equal(over, false)
    t.mock.timers.tick(1)
    await poll
    assert.deepEqual([io.heartbeats.length, checks], [round, 1])
  }
  // Ein Signal an den anderen Ordner wartet nicht mit.
  io.tasks[b.grant] = order(b)
  void io.device.pull('test', new Set([a.grant, b.grant]))
  for (let i = 0; i < 20; i++) await turn()
  assert.deepEqual([io.asked(), io.agents[b.grant].started.length], [[b.grant], 1])
  // Kommt die Antwort doch noch, geht es weiter, und das Signal von vorhin ist nicht verloren.
  release(true)
  for (let i = 0; i < 20; i++) await turn()
  assert.deepEqual(io.asked(), [a.grant])
  assert.ok(io.woken.has(a.grant))
})

test('zwei Ordner arbeiten nebeneinander', async () => {
  const [a, b] = [place('a'), place('b')]
  const io = setup([a, b])
  Object.assign(io.tasks, {[a.grant]:order(a), [b.grant]:order(b)})
  await io.device.poll('test')
  assert.deepEqual([a, b].map(p => io.agents[p.grant].started.length), [1, 1])
  assert.ok(io.asks.every(r => !r.busy && !('hold' in r)))
  assert.equal(io.device.busy, true)
})

test('im selben Ordner läuft ein Auftrag nach dem anderen, und wer zuletzt dran war, kommt zuletzt', async () => {
  for (const knows of [true, false]) {
    const a = place('a'), b = {...place('b'), folder:a.folder}
    const io = setup([a, b], {knows})
    const both = () => [a, b].map(p => io.agents[p.grant].started.length)
    Object.assign(io.tasks, {[a.grant]:order(a), [b.grant]:order(b)})
    await io.device.poll('test')
    assert.deepEqual(both(), [1, 0])
    // Ein Server, der das Warten nicht kennt, sieht einen beschäftigten Agenten und gibt deshalb nichts aus.
    assert.deepEqual(io.asks.map(r => [r.grant, r.busy, r.hold]), [[a.grant, false, undefined], [b.grant, !knows, knows || undefined]])
    io.asked()
    io.tasks[a.grant] = order(a)
    io.agents[a.grant].finish()
    assert.deepEqual([...io.woken], [a.grant, b.grant])
    await io.next()
    assert.deepEqual(both(), [1, 1])
    assert.deepEqual(io.asks.map(r => [r.grant, !!r.failed]), [[b.grant, false], [a.grant, true]])
    io.asked()
    io.agents[b.grant].finish()
    await io.next()
    assert.deepEqual([both(), io.asked()], [[2, 1], [a.grant, b.grant]])
    assert.equal(io.device.busy, true)
    // Ist nichts mehr zu tun, fragen beide, und niemand weckt den anderen endlos.
    io.agents[a.grant].finish()
    await io.next()
    assert.deepEqual([io.asks.map(r => [r.grant, r.busy, !!r.hold]), io.woken.size],
      [[[b.grant, false, false], [a.grant, false, false]], 0])
  }
})

test('das Lebenszeichen nennt beide Agenten, und jede Störung gehört zu ihrem', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map(name => ({...place(name), claude:randomUUID()}))
  const config = {anchor:a.id, tool:'codex', taskApprovals:[a.id], claude:{[a.id]:'read', [b.id]:'edit'},
    places:[a, b, c].map(({id,projectId,folder}) => ({id,projectId,folder}))}
  const beats = [], asks = [], started = [], tickets = []
  const channel = {needsTicket:grants => { tickets.push(grants); return false }}
  let enabled = [a, b, c]
  const desktop = {declined:() => [], sync:() => {}, retain:places => { desktop.kept = places.map(p => p.id) }, stopping:false}
  const device = receiver(config, async p => { started.push([p.agent, p.id, p.grant]); if (p.agent === 'claude' && p.id === b.id) throw Error('claude_login'); return agent() }, async (_, options) => {
    const data = JSON.parse(options.body)
    if (data.device) { beats.push(data); return Response.json({enabled, desktop:'windows'}) }
    asks.push([data.tool, data.connectionId, data.grant])
    return Response.json({task:null})
  }, desktop, {channel})
  assert.equal(device.interval, 1100)
  for (let i = 0; i < 3; i++) await device.poll('test')
  assert.deepEqual([beats[0].approved, beats[0].claude], [[], {}])
  assert.deepEqual([beats[2].approved, beats[2].claude], [[a.grant], {[a.claude]:'read', [b.claude]:'edit'}])
  // In c darf niemand arbeiten. In b fehlt Codex nicht, denn dort arbeitet Claude Code.
  assert.deepEqual(beats[2].diagnostics, {[b.claude]:'claude_login', [c.id]:'permission'})
  assert.deepEqual(beats[2].problems.toSorted(), [b.claude, c.id].toSorted())
  assert.deepEqual(tickets[2], [a.grant, a.claude, b.claude])
  assert.deepEqual(started.slice(0, 3), [['codex', a.id, a.grant], ['claude', a.id, a.claude], ['claude', b.id, b.claude]])
  assert.deepEqual(asks.slice(0, 2), [['codex', a.id, a.grant], ['claude', a.id, a.claude]])
  // Sechs Plätze, jeder mit halber Sekunde Abstand
  assert.deepEqual([device.interval, desktop.kept], [3500, [a.id, b.id, c.id]])
  // Eine andere Kennung für das Projekt ist nicht derselbe Ordner.
  enabled = [{...a, projectId:randomUUID()}, b]
  await device.poll('test')
  assert.deepEqual([desktop.kept, device.interval], [[b.id], 1500])
  // Ein älterer Server nennt keine Kennung für Claude Code.
  enabled = [{...a, claude:undefined}]
  await device.poll('test')
  await device.poll('test')
  assert.deepEqual([beats.at(-1).approved, beats.at(-1).claude, beats.at(-1).diagnostics, device.interval], [[a.grant], {}, {}, 2200])
})

test('hält ein Agent den Ordner nur kurz auf, meldet sich der andere danach', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const a = place('a'), b = {...place('b'), folder:a.folder}
  const io = setup([a, b], {knows:true})
  let answer
  io.answer = data => data.grant === a.grant && new Promise(resolve => { answer = resolve })
  void io.device.poll('test')
  for (let i = 0; i < 20; i++) await turn()
  t.mock.timers.tick(10_000)
  for (let i = 0; i < 20; i++) await turn()
  assert.deepEqual(io.asks.map(r => [r.grant, !!r.hold]), [[a.grant, false], [b.grant, true]])
  io.asked()
  answer()
  for (let i = 0; i < 20; i++) await turn()
  assert.deepEqual([...io.woken], [b.grant])
  await io.next()
  assert.deepEqual(io.asked(), [b.grant])
})

test('das Ende eines Laufs erreicht Pinbase auch, während der andere im Ordner arbeitet', async () => {
  const a = place('a'), b = {...place('b'), folder:a.folder}
  const io = setup([a, b], {knows:true})
  await io.device.poll('test')
  io.tasks[b.grant] = order(b)
  await io.device.pull('test', new Set([b.grant]))
  io.asked()
  const version = randomUUID()
  Object.assign(io.agents[a.grant], {endedVersion:version, endedFailure:'AGENT'})
  await io.device.pull('test', new Set([a.grant]))
  const [report] = io.asks
  assert.deepEqual([report.busy, report.hold, report.failed, report.failure], [false, true, version, 'AGENT'])
  assert.equal(io.agents[a.grant].endedVersion, undefined)
})

test('Codex gibt den Chat eines Auftrags frei, sobald Pinbase das Ende kennt', async () => {
  const routes = {bindings:[], keep() {}, reconcile() {}, prepare:() => ({remember() {}})}
  for (const [books, closed] of [[{codex:{...routes, forPlace:() => routes}}, 1], [undefined, 0]]) {
    const a = place('a'), made = []
    const io = setup([a], {books, launch:async () => {
      const client = agent()
      Object.defineProperty(client, 'holdsChat', {get:() => client.started.length > 0})
      made.push(client)
      return client
    }})
    await io.device.poll('test')
    await io.device.poll('test')
    assert.equal(made.length, 1)
    io.tasks[a.grant] = {...order(a), binding:randomUUID()}
    if (!books) delete io.tasks[a.grant].binding
    await io.device.poll('test')
    const [first] = made, [version] = first.started
    await io.device.poll('test')
    assert.equal(first.closed, 0)
    first.finish()
    // Ein Ende, das nicht ankam, geht noch von derselben Stelle hinaus.
    io.answer = () => { io.answer = undefined; throw Error('offline') }
    await io.device.poll('test')
    assert.equal(first.closed, 0)
    await io.device.poll('test')
    assert.equal(io.asks.at(-1).failed, version)
    await io.device.poll('test')
    assert.deepEqual([first.closed, made.length], [closed, 1 + closed])
  }
})

test('das Ende eines Laufs kommt auch an, wenn der Agent danach nicht bereit ist', async () => {
  const code = (problem = 'claude_rules') => { throw Error(problem) }
  for (const [name, broken] of [['problem', {problem:async () => code()}], ['signedIn', {signedIn:async () => false}]]) {
    const a = place('a')
    const io = setup([a])
    io.tasks[a.grant] = order(a)
    await io.device.poll('test')
    const [version] = io.agents[a.grant].started
    Object.assign(io.agents[a.grant], broken)
    io.agents[a.grant].finish('AGENT')
    io.tasks[a.grant] = order(a)
    io.asks.length = 0
    // Ein Ende, das nicht ankam, geht noch einmal hinaus.
    io.answer = () => { io.answer = undefined; throw Error('offline') }
    for (let i = 0; i < 4; i++) await io.device.poll('test')
    assert.deepEqual(io.asks.map(r => [r.failed, r.failure, r.busy]), Array(2).fill([version, 'AGENT', true]), name)
    // Die Störung bleibt sichtbar, und Neues bleibt liegen.
    assert.equal(io.heartbeats.at(-1).diagnostics[a.id], name === 'problem' ? 'claude_rules' : 'login')
    assert.deepEqual([io.agents[a.grant].started.length, io.device.unfinished], [1, false])
  }
})

test('Entziehen am PC, Deaktivieren und Trennen beenden den Lauf sofort und nur diesen', async () => {
  for (const [way, act] of Object.entries({
    async revoked(io, a) { io.config.taskApprovals = io.config.taskApprovals.filter(id => id !== a.id); io.device.enforce() },
    async disabled(io, a) { io.enabled = io.enabled.filter(p => p !== a); await io.device.poll('test') },
    async replaced(io, a) { io.enabled = io.enabled.map(p => p === a ? {...a, grant:randomUUID()} : p); await io.device.poll('test') },
    async disconnected(io) { io.status = 401; assert.equal(await io.device.poll('test'), false) }
  })) {
    const [a, b] = [place('a'), place('b')]
    const io = setup([a, b])
    Object.assign(io.tasks, {[a.grant]:order(a), [b.grant]:order(b)})
    await io.device.poll('test')
    await act(io, a)
    const all = way === 'disconnected'
    assert.deepEqual([a, b].map(p => io.agents[p.grant].closed), [1, all ? 1 : 0], way)
    assert.deepEqual([io.device.busy, io.device.unfinished], [!all, !all], way)
    // Ohne Netz endet der Lauf genauso, und bei einer Störung arbeitet der andere weiter.
    io.status = 503
    await assert.rejects(io.device.poll('test'), /offline/)
    assert.equal(io.agents[b.grant].closed, all ? 1 : 0, way)
  }
})

test('was beim Entziehen gerade startet oder ankommt, arbeitet nicht mehr', async () => {
  const a = place('a')
  let ready
  const late = agent()
  const io = setup([a], {launch:() => new Promise(resolve => { ready = () => resolve(late) })})
  const poll = io.device.poll('test')
  while (!ready) await turn()
  io.config.taskApprovals = []
  io.device.enforce()
  ready()
  await poll
  assert.deepEqual([late.closed, io.asks.length], [1, 0])

  const second = setup([a])
  second.tasks[a.grant] = order(a)
  second.answer = () => { second.config.taskApprovals = []; second.device.enforce() }
  await second.device.poll('test')
  assert.deepEqual([second.agents[a.grant].started, second.agents[a.grant].closed], [[], 1])
  assert.equal(second.device.unfinished, false)
})

/** App, die gerade beendet wird, während a arbeitet und b frei ist. */
async function quitting() {
  const [a, b] = [place('a'), place('b')]
  const desktop = {declined:() => [], sync:() => {}, stopping:false}
  const io = setup([a, b], {desktop})
  const task = io.tasks[a.grant] = order(a)
  await io.device.poll('test')
  io.asked()
  desktop.stopping = true
  Object.assign(io.tasks, {[a.grant]:order(a), [b.grant]:order(b)})
  const wait = ms => new Promise(resolve => { io.awake = resolve; io.paused?.(ms) })
  return {io, a, b, task, desktop, finish:() => finishRuns(io.device, 'test', io.woken, wait)}
}

test('beim Beenden wirkt Stoppen weiter, das letzte Ergebnis kommt an, und Neues bleibt liegen', async () => {
  const {io, a, b, task, finish} = await quitting()
  io.paused = () => {
    // Ein Signal aus Pinbase, nachdem der Nutzer dort „Stoppen“ gewählt hat
    io.stops[a.grant] = task.version
    io.woken.add(a.grant)
    io.awake()
  }
  assert.equal(await finish(), true)
  assert.deepEqual(io.agents[a.grant].stopped, [task.version])
  assert.ok(io.asks.length >= 3 && io.asks.every(r => r.grant === a.grant && r.busy))
  assert.deepEqual([io.asks.at(-1).failed, io.asks.at(-1).failure], [task.version, 'AGENT'])
  assert.deepEqual([a, b].map(p => io.agents[p.grant].started.length), [1, 0])
  assert.ok(io.heartbeats.length >= 2)
  assert.equal(io.device.unfinished, false)
})

test('beim Beenden geht ein Ende noch einmal hinaus, auch wenn der Agent schon weg ist', async t => {
  t.mock.timers.enable({apis:['Date']})
  const {io, a, task, finish} = await quitting()
  let lost = 0
  io.answer = data => { if (data.failed && !lost++) throw Error('offline') }
  io.agents[a.grant].finish('AGENT')
  io.agents[a.grant].offline = true
  io.paused = ms => { t.mock.timers.tick(ms); io.awake() }
  assert.equal(await finish(), true)
  assert.deepEqual(io.asks.map(r => [r.failed, r.failure, r.busy]), Array(2).fill([task.version, 'AGENT', true]))
  assert.equal(io.device.unfinished, false)
})

test('die letzten Worte gehen auch dann hinaus, wenn der Agent schon weg ist oder das Netz fehlte', async t => {
  t.mock.timers.enable({apis:['Date']})
  const {io, a, finish} = await quitting()
  let lost = 0
  io.answer = data => { if (data.failed && !lost++) throw Error('offline') }
  io.agents[a.grant].finish('APPROVAL', {answer:'Fertig', denied:['Bash']})
  io.agents[a.grant].offline = true
  io.paused = ms => { t.mock.timers.tick(ms); io.awake() }
  assert.equal(await finish(), true)
  assert.deepEqual(io.asks.map(r => [r.failure, r.answer, r.denied]), Array(2).fill(['APPROVAL', 'Fertig', 'COMMAND']))
})

test('beim Beenden zählt auch Trennen, und ein Ergebnis, das niemand annimmt, hält nicht auf', async t => {
  t.mock.timers.enable({apis:['Date']})
  const gone = await quitting()
  gone.io.paused = () => assert.fail('keine Pause')
  gone.io.status = 401
  assert.equal(await gone.finish(), false)
  assert.equal(gone.io.agents[gone.a.grant].closed, 1)

  const refused = await quitting()
  refused.io.answer = () => { throw Error('offline') }
  refused.io.agents[refused.a.grant].finish()
  refused.io.paused = ms => { t.mock.timers.tick(ms); refused.io.awake() }
  assert.equal(await refused.finish(), true)
  assert.equal(refused.io.device.unfinished, true)

  // Ohne Netz endet die App, sobald nichts mehr läuft.
  const offline = await quitting()
  offline.io.status = 503
  offline.io.answer = () => { throw Error('offline') }
  offline.io.paused = ms => { t.mock.timers.tick(ms); offline.io.agents[offline.a.grant].finish() }
  assert.equal(await offline.finish(), true)
  assert.ok(offline.io.agents[offline.a.grant].endedVersion)
})

/** Codex für die ganze App: arbeitet mit einem Kindprozess, bis done.txt entsteht. */
const fakeCodex = dir => `
  import { spawn } from 'node:child_process'
  import { existsSync, writeFileSync } from 'node:fs'
  import { createInterface } from 'node:readline'
  import { join } from 'node:path'
  const dir = ${JSON.stringify(dir)}
  const answers = {
    initialize:{}, 'config/read':{config:{}}, 'account/read':{account:{}}, 'command/exec':{exitCode:0, stdout:process.cwd()},
    'mcpServerStatus/list':{data:[{name:'pinbase-agents', tools:{memory_task:{}, memory_session_start:{}}}]},
    'thread/start':{thread:{id:'${randomUUID()}', status:{type:'idle'}}}, 'turn/start':{turn:{id:'turn', status:'inProgress'}}
  }
  createInterface({input:process.stdin}).on('line', line => {
    const {id, method} = JSON.parse(line)
    if (method === 'turn/start') {
      const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},50000)'], {stdio:'ignore', windowsHide:true})
      writeFileSync(join(dir, 'kid.txt'), String(child.pid))
      const wait = setInterval(() => {
        if (!existsSync(join(dir, 'done.txt'))) return
        clearInterval(wait)
        child.kill()
        console.log(JSON.stringify({method:'turn/completed', params:{turn:{id:'turn', status:'completed'}}}))
      }, 50)
    }
    if (answers[method]) console.log(JSON.stringify({id, result:answers[method]}))
  })`

for (const way of ['quit', 'revoke']) test('die ganze App: ' + (way === 'quit' ? '„Beenden“ wartet auf das Ergebnis von Codex'
  : 'Entziehen beendet Codex auch nach „Beenden“ sofort, samt allem, was es gestartet hat'), {timeout:60_000, skip:process.platform !== 'win32'}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'connect-quit-'))
  const slot = {id:randomUUID(), projectId:randomUUID(), folder:dir}, grant = randomUUID()
  const task = {...order(slot), binding:randomUUID()}
  const root = join(dir, 'Pinbase', 'Connect Desktop')
  mkdirSync(root, {recursive:true})
  writeFileSync(join(root, 'machine.json'), JSON.stringify({anchor:slot.id, tool:'codex', places:[slot], taskApprovals:[slot.id]}))
  await rememberPairing({anchor:slot.id, token:'a'.repeat(64)}, join(dir, '.pinbase', 'connect'))
  // Die App findet diese Datei. Gestartet wird an ihrer Stelle das gestellte Codex.
  writeFileSync(join(dir, 'codex.exe'), '')
  writeFileSync(join(dir, 'codex.mjs'), fakeCodex(dir))
  writeFileSync(join(dir, 'stub.mjs'), `
    import childProcess from 'node:child_process'
    import { homedir } from 'node:os'
    import { syncBuiltinESMExports } from 'node:module'
    if (homedir() !== process.env.LOCALAPPDATA) process.exit(5)
    const start = childProcess.spawn
    childProcess.spawn = (file, args, options) => file.endsWith('codex.exe')
      ? start(process.execPath, [${JSON.stringify(join(dir, 'codex.mjs'))}], options) : start(file, args, options)
    syncBuiltinESMExports()
    const say = event => console.log('PBC ' + JSON.stringify(event))
    let given = false
    globalThis.WebSocket = class { close() {} }
    globalThis.fetch = async (_, options) => {
      const data = JSON.parse(options.body)
      if (data.discover) return Response.json({places:[${JSON.stringify(slot)}]})
      if (data.device) {
        say({type:'heartbeat'})
        return Response.json({desktop:'windows', enabled:[${JSON.stringify({id:slot.id, projectId:slot.projectId, grant})}], agentAccess:'active'})
      }
      say({type:'asked', busy:data.busy, failed:data.failed, failure:data.failure})
      if (given) return Response.json({task:null, keep:data.bindings})
      given = true
      return Response.json({task:${JSON.stringify(task)}, keep:[${JSON.stringify(task.binding)}]})
    }`)
  const child = spawn(process.execPath, ['--import', pathToFileURL(join(dir, 'stub.mjs')).href, 'desktop.mjs'], {
    env:{HOME:dir, USERPROFILE:dir, APPDATA:dir, LOCALAPPDATA:dir, PATH:dir, SystemRoot:process.env.SystemRoot ?? ''},
    stdio:['pipe', 'pipe', 'ignore'], windowsHide:true
  })
  t.after(() => { child.kill(); rmSync(dir, {recursive:true, force:true, maxRetries:10, retryDelay:200}) })
  const over = once(child, 'exit')
  const send = message => child.stdin.write(JSON.stringify(message) + '\n')
  const asked = []
  let stopped = false, beats = 0
  for await (const line of createInterface({input:child.stdout})) {
    if (!line.startsWith('PBC ')) continue
    const event = JSON.parse(line.slice(4))
    // Erst das Lebenszeichen nach „Beenden“ lässt Codex fertig werden.
    if (event.type === 'heartbeat' && stopped && !beats++ && way === 'quit') writeFileSync(join(dir, 'done.txt'), '')
    if (event.type !== 'asked') continue
    asked.push(event)
    if (stopped || !event.busy) continue
    assert.ok(existsSync(join(dir, 'kid.txt')))
    stopped = true
    send({action:'stop'})
    if (way === 'revoke') send({action:'folderSave', id:slot.id, codex:false, claude:null})
  }
  assert.equal((await over)[0], 0)
  assert.throws(() => process.kill(Number(readFileSync(join(dir, 'kid.txt'), 'utf8')), 0), {code:'ESRCH'})
  assert.ok(asked.length > 1 && !asked[0].busy && asked.slice(1).every(event => event.busy))
  if (way === 'quit') assert.deepEqual([beats > 0, asked.at(-1).failed, asked.at(-1).failure], [true, task.version, 'UNCONFIRMED'])
  else assert.deepEqual(JSON.parse(readFileSync(join(root, 'machine.json'), 'utf8')).taskApprovals, [])
})
