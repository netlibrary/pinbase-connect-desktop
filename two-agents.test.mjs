import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { rememberPairing } from './pairing.mjs'
import { chatBook } from './task-channel.mjs'

/** Beide Agenten. Ein Lauf legt runs/<Nr>.json an und arbeitet, bis dort <Nr>.done entsteht. */
const fakeAgent = runs => `
  import { existsSync, readdirSync, writeFileSync } from 'node:fs'
  import { createInterface } from 'node:readline'
  import { join } from 'node:path'
  const runs = ${JSON.stringify(runs)}
  function work(agent, about, over) {
    const nr = process.pid + '-' + readdirSync(runs).length
    writeFileSync(join(runs, nr + '.json'), JSON.stringify({agent, nr, pid:process.pid, cwd:process.cwd(), ...about}))
    const wait = setInterval(() => { if (existsSync(join(runs, nr + '.done'))) { clearInterval(wait); over() } }, 30)
  }
  const say = value => console.log(JSON.stringify(value))
  if (process.argv.includes('-p')) {
    const args = process.argv.slice(2)
    let prompt = ''
    for await (const part of process.stdin) prompt += part
    work('claude', {args, prompt}, () => { say({type:'result', is_error:false, result:'', permission_denials:args.includes('dontAsk') ? [{tool_name:'Edit'}] : []}); process.exit(0) })
  } else {
    const thread = crypto.randomUUID()
    const answers = {
      initialize:{}, 'config/read':{config:{}}, 'account/read':{account:{}}, 'command/exec':{exitCode:0, stdout:process.cwd()},
      'mcpServerStatus/list':{data:[{name:'pinbase-memory', tools:{task:{}, session_start:{}}}]},
      'thread/start':{thread:{id:thread, status:{type:'idle'}}}
    }
    createInterface({input:process.stdin}).on('line', line => {
      const {id, method} = JSON.parse(line)
      if (method === 'turn/start') {
        const turn = crypto.randomUUID()
        say({id, result:{turn:{id:turn, status:'inProgress'}}})
        work('codex', {thread}, () => say({method:'turn/completed', params:{turn:{id:turn, status:'completed'}}}))
      } else if (answers[method]) say({id, result:answers[method]})
    }).on('close', () => process.exit(0))
  }`

/** Leitet Pinbase auf den gestellten Server um und startet an Stelle der Programme das gestellte. */
const stub = (base, agent) => `
  import childProcess from 'node:child_process'
  import { homedir } from 'node:os'
  import { syncBuiltinESMExports } from 'node:module'
  if (homedir() !== process.env.LOCALAPPDATA) process.exit(5)
  const {spawn, execFile} = childProcess
  const ours = file => /[\\\\/](codex|claude)\\.exe$/.test(file)
  childProcess.spawn = (file, args, options) => ours(file) ? spawn(process.execPath, [${JSON.stringify(agent)}, ...args], options) : spawn(file, args, options)
  childProcess.execFile = (file, args, options, done) => {
    if (!ours(file)) return execFile(file, args, options, done)
    setImmediate(done, null, args[0] === '--version' ? '2.1.330 (Claude Code)' : '{"email":"geheim"}')
  }
  syncBuiltinESMExports()
  const send = fetch
  globalThis.fetch = (url, options) => {
    if (!url.startsWith('https://api.pinbase.app/')) process.exit(6)
    return send(url.replace('https://api.pinbase.app', ${JSON.stringify(base)}), options)
  }
  globalThis.WebSocket = class {
    constructor() { setImmediate(() => this.onopen?.()) }
    async send() {
      this.over = new AbortController()
      try {
        const {body} = await send(${JSON.stringify(base + '/signals')}, {signal:this.over.signal})
        this.onmessage({data:'ready'})
        for await (const part of body.pipeThrough(new TextDecoderStream())) for (const line of part.split('\\n')) if (line) this.onmessage({data:line})
      } catch {}
    }
    close() { this.over?.abort() }
  }`

async function until(test, what) {
  const end = Date.now() + 20_000
  for (;;) {
    const found = test()
    if (found) return found
    if (Date.now() > end) assert.fail('nicht eingetreten: ' + (typeof what === 'function' ? what() : what))
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

/** Die ganze App mit gestelltem Server. places nennt den Zustand in Pinbase, saved die Datei vom letzten Mal. */
async function app(t, {knows = true, setup}) {
  const dir = mkdtempSync(join(tmpdir(), 'connect-both-'))
  const [bin, later, runs, root] = ['bin', 'later', 'runs', join('Pinbase', 'Connect Desktop')].map(name => join(dir, name))
  for (const folder of [bin, later, runs, root, join(dir, 'a'), join(dir, 'b')]) mkdirSync(folder, {recursive:true})
  writeFileSync(join(bin, 'codex.exe'), '')
  writeFileSync(join(later, 'claude.exe'), '')
  const [a, b] = ['a', 'b'].map(name => ({id:randomUUID(), projectId:randomUUID(), folder:join(dir, name), title:'Projekt ' + name, grant:randomUUID(), claude:randomUUID()}))
  const token = 'a'.repeat(64), pairing = join(dir, '.pinbase', 'connect')
  await rememberPairing({anchor:a.id, token}, pairing)
  const io = {a, b, dir, pairing, token, bin, later, places:[a, b], tasks:{}, stops:{}, asks:[], beats:[], events:[], access:'active', knows}
  io.machine = () => JSON.parse(readFileSync(join(root, 'machine.json'), 'utf8'))
  io.save = data => writeFileSync(join(root, 'machine.json'), JSON.stringify({anchor:a.id, tool:'codex', places:[a, b].map(({id,projectId,folder}) => ({id,projectId,folder})), taskApprovals:[], ...data}))
  io.runs = () => readdirSync(runs).filter(f => f.endsWith('.json')).map(f => { try { return JSON.parse(readFileSync(join(runs, f), 'utf8')) } catch {} }).filter(Boolean)
  io.finish = run => writeFileSync(join(runs, run.nr + '.done'), '')
  let signals
  const free = {}
  const server = createServer(async (request, response) => {
    if (request.url === '/signals') { signals = response; response.flushHeaders(); return }
    let text = ''
    for await (const part of request) text += part
    const data = JSON.parse(text)
    const reply = value => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value)) }
    // Vor einem Auftrag für Claude Code fragt die App mit dem eigenen Zugang, wie die Werkzeuge heißen.
    if (request.url === '/mcp/desktop') {
      assert.match(request.headers.authorization, /^Bearer pbd_/)
      assert.deepEqual([data.method, [a.claude, b.claude].includes(request.headers['pinbase-grant'])], ['tools/list', true])
      return reply({jsonrpc:'2.0', id:data.id, result:{tools:['session_start', 'task'].map(name => ({name}))}})
    }
    assert.equal(request.headers.authorization, 'Bearer ' + token)
    assert.ok(!text.includes('pbd_'))
    const place = p => ({id:p.id, projectId:p.projectId, folder:p.folder})
    if (data.discover) return reply({places:[a, b].map(place)})
    if (data.device) {
      io.beats.push(data)
      const both = io.knows && 'claude' in data
      for (const p of [a, b]) {
        free[p.grant] = data.approved.includes(p.grant)
        free[p.claude] = both && data.claude[p.claude]
        if (free[p.grant] || free[p.claude]) delete p.request
      }
      return reply({desktop:'windows', ticket:'t'.repeat(43), agentAccess:io.access, enabled:io.places.map(p => ({id:p.id, projectId:p.projectId, grant:p.grant,
        ...(both ? {claude:p.claude, title:p.title} : {}), ...(p.request ? {...place(p), request:p.request, expires:p.expires, title:p.title} : {})}))})
    }
    const p = [a, b].find(p => p.id === data.connectionId)
    // Pinbase nimmt nur an, was es vorher als frei erfahren hat, und nur vom passenden Agenten.
    if (!io.places.includes(p) || !free[data.grant] || data.grant !== (data.tool === 'claude' ? p.claude : p.grant)) {
      response.statusCode = 401
      return response.end()
    }
    io.asks.push(data)
    const task = data.busy || data.hold ? null : io.tasks[data.grant]
    if (task) delete io.tasks[data.grant]
    reply({task:task ?? null, keep:[...data.bindings, ...(task ? [task.binding] : [])], stop:data.busy ? io.stops[data.grant] : undefined})
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  writeFileSync(join(dir, 'agent.mjs'), fakeAgent(runs))
  writeFileSync(join(dir, 'stub.mjs'), stub('http://127.0.0.1:' + server.address().port, join(dir, 'agent.mjs')))
  setup(io)
  const child = spawn(process.execPath, ['--import', pathToFileURL(join(dir, 'stub.mjs')).href, 'desktop.mjs'], {
    env:{HOME:dir, USERPROFILE:dir, APPDATA:dir, LOCALAPPDATA:dir, PATH:bin, SystemRoot:process.env.SystemRoot ?? ''},
    stdio:['pipe', 'pipe', 'inherit'], windowsHide:true
  })
  t.after(async () => {
    child.kill()
    for (const run of io.runs()) try { process.kill(run.pid) } catch {}
    server.close()
    server.closeAllConnections()
    rmSync(dir, {recursive:true, force:true, maxRetries:10, retryDelay:200})
  })
  io.over = once(child, 'exit')
  createInterface({input:child.stdout}).on('line', line => { if (line.startsWith('PBC ')) io.events.push(JSON.parse(line.slice(4))) })
  io.send = message => child.stdin.write(JSON.stringify(message) + '\n')
  /** Holt das nächste Lebenszeichen vor. Jede Nachricht des Fensters weckt die App. */
  io.beat = () => io.send({action:'wecken'})
  io.event = (type, test = () => true) => until(() => io.events.find(e => e.type === type && test(e)), () => type + ' ' + JSON.stringify(io.events.filter(e => e.type === type)))
  io.last = type => io.events.findLast(e => e.type === type)
  io.signal = grant => signals.write('wake:' + grant + '\n')
  io.order = (p, agent, more) => {
    const task = {id:randomUUID(), version:randomUUID(), projectId:p.projectId, roleId:null, free:true, reply:false, binding:randomUUID(), ...more}
    io.tasks[agent === 'claude' ? p.claude : p.grant] = task
    io.signal(agent === 'claude' ? p.claude : p.grant)
    return task
  }
  io.started = (p, agent, nr = 1) => until(() => { const list = io.runs().filter(r => r.agent === agent && r.cwd === p.folder); return list.length >= nr && list }, () => agent + ' ' + JSON.stringify(io.runs()))
  io.ended = task => until(() => io.asks.find(r => r.failed === task.version), 'Ende von ' + task.version)
  return io
}
const alive = run => { try { process.kill(run.pid, 0); return true } catch { return false } }
const windows = {timeout:90_000, skip:process.platform !== 'win32'}

test('beide Agenten arbeiten an einem PC: in zwei Ordnern gleichzeitig, im selben nacheinander', windows, async t => {
  const io = await app(t, {setup(io) {
    // Eine Datei von 1.9.2: Codex darf in a arbeiten, von Claude Code weiß sie nichts.
    io.save({taskApprovals:[io.a.id]})
    Object.assign(io.b, {request:randomUUID(), expires:new Date(Date.now() + 110_000).toISOString()})
  }})
  const {a, b} = io
  const ask = await io.event('ask')
  assert.deepEqual([ask.id, ask.request, ask.title, ask.folder, ask.pick, ask.claudeAvailable], [b.id, b.request, 'Projekt b', b.folder, false, true])
  assert.deepEqual(io.last('folders'), {type:'folders', claudeAvailable:true, items:[{id:a.id, title:'Projekt a', folder:a.folder, codex:true, claude:null}]})

  // Claude Code kommt erst dazu, als die App schon läuft. Der neue PATH genügt.
  io.send({action:'agentsCheck', path:io.bin})
  await io.event('agents', e => e.items.every(i => i.state !== 'checking'))
  assert.deepEqual(io.last('agents').items.map(i => [i.tool, i.state, i.waiting]), [['codex', 'ready', false], ['claude', 'missing', false]])
  io.send({action:'agentsCheck', path:io.bin + ';' + io.later})
  await io.event('agents', e => e.items.every(i => i.state === 'ready'))

  io.send({action:'allow', id:b.id, request:b.request, folder:null, codex:true, claude:'edit'})
  io.send({action:'folderSave', id:a.id, codex:true, claude:'read'})
  for (const p of [a, b]) assert.equal((await io.event('folderSaved', e => e.id === p.id)).activate, false)
  assert.ok(!io.events.some(e => ['cancel', 'saveError', 'folderError'].includes(e.type)))
  assert.deepEqual([io.machine().taskApprovals.toSorted(), io.machine().claude], [[a.id, b.id].toSorted(), {[a.id]:'read', [b.id]:'edit'}])
  await until(() => io.beats.at(-1).claude[a.claude] && io.beats.at(-1).claude[b.claude], 'Lebenszeichen mit beiden')
  const beat = io.beats.at(-1)
  assert.deepEqual([beat.tool, beat.approved.toSorted(), beat.claude, beat.agentAccess.tools], ['codex', [a.grant, b.grant].toSorted(), {[a.claude]:'read', [b.claude]:'edit'}, ['codex', 'claude']])
  await until(() => [a, b].every(p => [p.grant, p.claude].every(g => io.asks.some(r => r.grant === g))), 'alle vier fragen')

  // Zwei Ordner, gleichzeitig
  const first = io.order(a, 'codex'), second = io.order(b, 'claude')
  const [codexA] = await io.started(a, 'codex'), [claudeB] = await io.started(b, 'claude')
  assert.ok(alive(codexA) && alive(claudeB))
  assert.ok(claudeB.args.includes('acceptEdits'))
  assert.match(claudeB.prompt, /call task action claim .*[^]*mcp__pinbase-memory__session_start and mcp__pinbase-memory__task\)/)
  assert.doesNotMatch(claudeB.prompt, /memory_task/)
  assert.match(claudeB.args[claudeB.args.indexOf('--mcp-config') + 1], new RegExp(a.id + '\\.bin.*' + b.claude))

  // Derselbe Ordner, nacheinander
  const third = io.order(a, 'claude')
  await until(() => io.asks.some(r => r.grant === a.claude && r.hold), 'warten')
  assert.equal(io.runs().length, 2)
  io.finish(codexA)
  const [claudeA] = await io.started(a, 'claude')
  assert.ok(claudeA.args.includes('dontAsk'))
  assert.deepEqual([(await io.ended(first)).grant, (await io.ended(first)).failure], [a.grant, 'UNCONFIRMED'])
  assert.ok(alive(claudeB))

  // Ein Stopp trifft nur den einen Agenten.
  io.stops[b.claude] = second.version
  io.signal(b.claude)
  assert.equal((await io.ended(second)).grant, b.claude)
  assert.deepEqual([alive(claudeB), alive(claudeA)], [false, true])
  io.finish(claudeA)
  assert.deepEqual([(await io.ended(third)).grant, (await io.ended(third)).failure], [a.claude, 'READ_ONLY'])

  // Die Antwort kommt im selben Chat an, jetzt mit mehr Rechten.
  io.send({action:'folderSave', id:a.id, codex:true, claude:'edit'})
  await until(() => io.beats.at(-1).claude[a.claude] === 'edit', 'neues Recht')
  const reply = io.order(a, 'claude', {id:third.id, binding:third.binding, reply:true})
  const again = (await io.started(a, 'claude', 2)).find(r => r.nr !== claudeA.nr)
  const chat = (run, name) => run.args[run.args.indexOf(name) + 1]
  assert.equal(chat(again, '--resume'), chat(claudeA, '--session-id'))
  assert.ok(again.args.includes('acceptEdits'))
  assert.deepEqual(['.chats', '.claude.chats'].map(end => existsSync(join(io.pairing, a.id + end))), [true, true])

  // Weniger Rechte beenden den laufenden Auftrag, die Freigabe bleibt.
  io.send({action:'folderSave', id:a.id, codex:true, claude:'read'})
  assert.equal((await io.ended(reply)).grant, a.claude)
  assert.equal(alive(again), false)

  // In Pinbase deaktiviert: Beide Freigaben sind weg, beide Läufe enden, der andere Ordner arbeitet weiter.
  io.order(a, 'claude')
  io.order(b, 'codex')
  const lastA = (await io.started(a, 'claude', 3)).find(r => ![claudeA.nr, again.nr].includes(r.nr)), [codexB] = await io.started(b, 'codex')
  io.places = [b]
  io.beat()
  await until(() => !alive(lastA), 'Ende nach dem Deaktivieren')
  assert.ok(alive(codexB))
  await io.event('folders', e => !e.items.some(i => i.id === a.id))
  assert.deepEqual([io.machine().taskApprovals, io.machine().claude], [[b.id], {[b.id]:'edit'}])
  // Kommt der Ordner wieder, fragt das Fenster neu.
  Object.assign(a, {request:randomUUID(), expires:new Date(Date.now() + 110_000).toISOString()})
  io.places = [a, b]
  io.beat()
  await io.event('ask', e => e.id === a.id)

  // „Beenden“ nennt, worauf es wartet.
  io.send({action:'stop'})
  assert.deepEqual((await io.event('finishing')).items, [{tool:'codex', title:'Projekt b'}])
  io.finish(codexB)
  assert.equal((await io.over)[0], 0)
  assert.deepEqual(io.last('finishing').items, [])
})

test('ein älterer Server: Claude Code ist ausgeblendet, seine Freigaben und Chats bleiben, Codex arbeitet', windows, async t => {
  const place = p => ({tool:'claude', projectId:p.projectId, connectionId:p.id, folder:p.folder, grant:p.claude, anchor:null})
  let chats
  const io = await app(t, {knows:false, setup(io) {
    io.save({taskApprovals:[io.a.id], claude:{[io.a.id]:'edit', [io.b.id]:'read'}})
    chatBook(io.pairing, io.a.id, io.token, '.claude.chats').forPlace({...place(io.a), anchor:io.a.id})
      .prepare({id:randomUUID(), binding:randomUUID(), roleId:null, version:'x'}).remember(randomUUID())
    chats = readFileSync(join(io.pairing, io.a.id + '.claude.chats'), 'utf8')
  }})
  const {a, b} = io
  await io.event('folders', e => e.claudeAvailable === false)
  io.send({action:'agentsCheck', path:io.bin + ';' + io.later})
  await io.event('agents', e => e.items[0].state === 'ready')
  assert.deepEqual(io.last('agents').items.map(i => i.tool), ['codex'])
  assert.deepEqual(io.last('folders').items, [{id:a.id, title:null, folder:a.folder, codex:true, claude:null}])
  await until(() => io.asks.length, 'Abruf')
  const task = io.order(a, 'codex')
  const [run] = await io.started(a, 'codex')
  io.finish(run)
  await io.ended(task)
  assert.ok(io.asks.every(r => r.grant === a.grant && !('hold' in r)))
  assert.deepEqual([io.machine().claude, readFileSync(join(io.pairing, a.id + '.claude.chats'), 'utf8')], [{[a.id]:'edit', [b.id]:'read'}, chats])
  // Kennt Pinbase nach seinem Update beide, gilt die alte Freigabe wieder.
  io.knows = true
  io.beat()
  await io.event('folders', e => e.claudeAvailable && e.items.length === 2)
  io.send({action:'agentsCheck'})
  await io.event('agents', e => e.items.length === 2 && e.items[1].state === 'ready')
  await until(() => io.asks.some(r => r.grant === b.claude), 'Claude Code in b')
  assert.equal(readFileSync(join(io.pairing, a.id + '.claude.chats'), 'utf8'), chats)
  io.send({action:'stop'})
  assert.equal((await io.over)[0], 0)
})
