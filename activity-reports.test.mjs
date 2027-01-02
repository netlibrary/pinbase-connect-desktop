import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { agentSlots } from './agents.mjs'
import { connectCodex } from './codex-client.mjs'
import { claudeClient } from './connect.mjs'

const words = ['READING', 'EDITING', 'TESTING', 'TERMINAL', 'WEB', 'THINKING']
const order = slot => ({id:randomUUID(), version:randomUUID(), projectId:slot.projectId, roleId:null, free:true, reply:false})
async function until(test, what, ms = 20_000) {
  for (const end = Date.now() + ms; !test(); await delay(20)) if (Date.now() > end) assert.fail('nicht eingetreten: ' + what)
}

/** Ein Agent, der arbeitet, bis finish() kommt. say(now, files) sagt, was er tut. */
function agent() {
  let settled, moved
  const client = {
    busy:false, receiving:[],
    onSettled(callback) { settled = callback },
    onActivity(callback) { moved = callback },
    async dispatch({version}) { Object.assign(client, {busy:true, activity:{run:version, now:'THINKING'}}) },
    acknowledgeEnd() { client.endedVersion = client.endedChanges = undefined },
    close() { client.busy = false },
    say(now, files) {
      client.activity = {...client.activity, now, ...(files ? {files, total:files.length} : {})}
      moved()
    },
    finish() {
      const {run, files, total} = client.activity
      Object.assign(client, {busy:false, activity:undefined, endedVersion:run, endedChanges:files && {files, total}})
      settled()
    }
  }
  return client
}

/** Pinbase zum Anschauen. Jeder Abruf steht in asks, mit Beginn und Ende. */
function setup(t, slots, clients, {knows = true} = {}) {
  const io = {asks:[], tasks:{}, stops:{}, problems:[], status:200, knows}
  const agents = agentSlots({anchor:randomUUID(), machine:'rechner', launch:async slot => clients[slot.grant], verify() {}, blocked:async () => undefined,
    usable:() => true, permits:() => true, holds:() => true, stopping:() => false, onProblem:code => io.problems.push(code),
    live:{wake:grant => void agents.visit([grant], 'zugang', true)},
    fetcher:async (_, {body}) => {
      const data = JSON.parse(body), ask = {at:performance.now(), grant:data.grant, data, body}
      io.asks.push(ask)
      await delay(5)
      ask.over = performance.now()
      if (io.status !== 200) return new Response(null, {status:io.status})
      const task = data.busy ? undefined : io.tasks[data.grant]
      if (task) delete io.tasks[data.grant]
      return Response.json({task:task ?? null, stop:io.stops[data.grant], ...(io.knows && data.activity ? {activity:true} : {})})
    }})
  t.after(() => agents.close())
  agents.keep(slots)
  io.agents = agents
  io.beat = () => agents.visit(slots.map(s => s.grant), 'zugang')
  /** Wartet, bis dieser Abruf beantwortet und verarbeitet ist */
  io.answered = async count => {
    await until(() => io.asks[count - 1]?.over, 'Abruf ' + count, 3000)
    await delay(20)
  }
  return io
}
const slot = (agent, folder = join(tmpdir(), agent)) => ({id:randomUUID(), projectId:randomUUID(), folder, agent, grant:randomUUID()})
const nowOf = asks => asks.map(a => a.data.activity?.now)

// Was die nachgestellten Programme außer den Aufnahmen noch tun. Nichts davon darf den Rechner verlassen.
const SECRET = 'sk-geheim-4711'
const use = (id, name, input) => ({type:'assistant', message:{content:[{type:'tool_use', id, name, input}]}})
const done = (id, tool_use_result) => ({type:'user', message:{content:[{type:'tool_result', tool_use_id:id, content:SECRET}]}, tool_use_result})
const command = (method, id, line) => ({method, params:{item:{type:'commandExecution', id, command:line, aggregatedOutput:SECRET, status:'completed', exitCode:0}}})

/** Sagt alle 60 ms eines der Ereignisse und wartet dann auf das Ende */
const play = `async function play(events, say) { for (const event of events) { say(event); await new Promise(done => setTimeout(done, event.wait ?? 60)) } }`
const claudeProgram = events => `${play}
  process.stdin.resume()
  play(${JSON.stringify(events)}, event => console.log(JSON.stringify(event))).then(() => process.exit(0))`
const codexProgram = events => `${play}
  const say = x => console.log(JSON.stringify(x))
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {id, method} = JSON.parse(line)
    if (method === 'initialize') say({id, result:{}})
    if (method === 'mcpServerStatus/list') say({id, result:{data:[{name:'pinbase-agents', tools:{session_start:{}, task:{}}}]}})
    if (method === 'account/read') say({id, result:{account:{}}})
    if (method === 'thread/start') say({id, result:{thread:{id:'thread', status:{type:'idle'}}}})
    if (method === 'turn/interrupt') say({method:'turn/completed', params:{turn:{id:'turn', status:'interrupted'}}})
    if (method === 'turn/start') {
      const turn = {id:'turn', status:'inProgress'}
      say({id, result:{turn}})
      play(${JSON.stringify(events)}, say).then(() => say({method:'turn/completed', params:{turn:{...turn, status:'completed'}}}))
    }
  })`

test('beide Agenten melden im selben Takt nur das Wort und die Dateien, am Ende ihre letzte Antwort, nie Befehl, Inhalt oder ganzen Pfad', {timeout:60_000}, async t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-reports-')))
  const [claude, codex] = ['claude', 'codex'].map(name => slot(name, join(base, 'ordner-' + name)))
  for (const {folder} of [claude, codex]) mkdirSync(folder)
  const recorded = (file, {folder}) => readFileSync(new URL('./chat/test/records/' + file, import.meta.url), 'utf8')
    .replaceAll('{folder}', JSON.stringify(folder).slice(1, -1)).split('\n').filter(Boolean).map(line => JSON.parse(line).out)
  const claudeSays = [...['results.jsonl', 'tools.jsonl'].flatMap(file => recorded(file, claude)).filter(e => ['assistant', 'user'].includes(e?.type)),
    use('a', 'Edit', {file_path:join(base, SECRET + '.txt'), old_string:SECRET, new_string:SECRET}), done('a', {originalFile:SECRET}),
    use('b', 'WebSearch', {query:SECRET}), done('b'),
    {...use('c', 'Bash', {command:`TOKEN=${SECRET} npm test`}), wait:2500}, done('c', {stdout:SECRET}),
    {type:'result', is_error:false, result:'Fertig', permission_denials:[{tool_name:'mcp__x__' + SECRET}]}]
  const codexSays = [...recorded('codex-dialog.jsonl', codex).filter(e => /^item\//.test(e?.method)),
    {...command('item/started', 'x', `curl -H "Authorization: ${SECRET}" https://example.com/${SECRET}`), wait:2500}, command('item/completed', 'x', SECRET)]
  const clients = {
    [claude.grant]:claudeClient(claude.folder, (_, args, options) => spawn(process.execPath, ['-e', claudeProgram(claudeSays)], options), {stop:async () => {}}),
    [codex.grant]:await connectCodex(codex.folder, process.execPath, ['-e', codexProgram(codexSays)], claude.projectId)
  }
  const io = setup(t, [claude, codex], clients), runs = {}
  // Erst sind die Programme beendet, denn sie halten ihren Ordner fest.
  t.after(() => rm(base, {recursive:true, force:true, maxRetries:10, retryDelay:50}))
  for (const s of [claude, codex]) runs[s.grant] = (io.tasks[s.grant] = order(s)).version
  const log = t.mock.method(console, 'log', () => {})
  await io.beat()
  await until(() => [claude, codex].every(s => io.asks.some(a => a.grant === s.grant && a.data.failed)), 'Ende beider Läufe')
  await until(() => !io.agents.unfinished, 'Ende angenommen')
  log.mock.restore()

  for (const s of [claude, codex]) {
    const asks = io.asks.filter(a => a.grant === s.grant), during = asks.filter(a => a.data.busy), last = asks.find(a => a.data.failed)
    for (const {data} of during) {
      assert.equal(data.activity.run, runs[s.grant])
      assert.ok(words.includes(data.activity.now), data.activity.now)
      // Ein zusätzlicher Abruf ist ein vollständiger.
      assert.deepEqual(Object.keys(data).filter(key => key !== 'activity').sort(),
        ['anchor', 'busy', 'connectionId', 'folder', 'grant', 'labels', 'machine', 'projectId', 'receiving', 'tool'])
    }
    // Je Lauf höchstens alle zwei Sekunden, nie zwei gleichzeitig, und die Folge ist gebremst statt verloren.
    during.slice(1).forEach((ask, i) => {
      assert.ok(ask.at - during[i].at >= 1990, `${ask.at - during[i].at} ms`)
      assert.notEqual(ask.data.activity.now, during[i].data.activity.now)
    })
    asks.slice(1).forEach((ask, i) => assert.ok(ask.at >= asks[i].over))
    assert.ok(during.length >= 2 && during.length <= 8, String(during.length))
    assert.ok(nowOf(during.slice(-2)).includes(s === claude ? 'TESTING' : 'TERMINAL'))
    // Codex sagt in der Aufnahme nach seinem letzten Befehl nichts mehr.
    assert.deepEqual([last.data.answer, last.data.denied], [s === claude ? 'Fertig' : undefined, undefined])
    assert.deepEqual([last.data.failed, last.data.activity.run, 'now' in last.data.activity], [runs[s.grant], runs[s.grant], false])
  }
  const files = s => io.asks.find(a => a.grant === s.grant && a.data.failed).data.activity
  assert.deepEqual(files(claude), {run:runs[claude.grant], total:3, files:[{path:'neu.txt', change:'ADDED'}, {path:'notiz.txt', change:'CHANGED'}, {path:'heft.ipynb', change:'CHANGED'}]})
  assert.deepEqual(files(codex), {run:runs[codex.grant], total:2, files:[{path:'notiz.txt', change:'DELETED'}, {path:'um.txt', change:'ADDED'}]})
  // Für den ganzen Rechner höchstens ein zusätzlicher Abruf je Sekunde
  const extras = [claude, codex].flatMap(s => io.asks.filter(a => a.grant === s.grant && a.data.busy).slice(1)).sort((a, b) => a.at - b.at)
  extras.slice(1).forEach((ask, i) => assert.ok(ask.at - extras[i].at >= 990, `${ask.at - extras[i].at} ms`))

  // Im ganzen Abruf steht außer den bisherigen Feldern nur das Wort und die Liste.
  for (const {data} of io.asks) {
    const {activity = {}, folder, ...rest} = data
    assert.deepEqual(Object.keys(activity).filter(key => !['run', 'now', 'files', 'total'].includes(key)), [])
    for (const file of activity.files ?? []) {
      assert.deepEqual(Object.keys(file), ['path', 'change'])
      assert.match(file.path, /^[\w.]+$/)
    }
    const sent = JSON.stringify({activity, ...rest})
    for (const secret of [SECRET, 'geheim', base, JSON.stringify(base).slice(1, -1), 'ordner-', 'npm', 'curl', 'TOKEN', 'Get-Content', 'example.com', 'zweite', 'Bash', 'Write', 'pwsh', 'http']) {
      assert.ok(!sent.includes(secret), secret)
    }
  }
})

test('nach dem Stoppen kommt an, was bis dahin geändert war', {timeout:60_000}, async t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-reports-')))
  const [claude, codex] = ['claude', 'codex'].map(name => slot(name, join(base, 'ordner-' + name)))
  for (const {folder} of [claude, codex]) mkdirSync(folder)
  const item = {type:'fileChange', id:'a', status:'completed', changes:[{path:join(codex.folder, 'a.txt'), kind:{type:'update'}, diff:SECRET}]}
  const long = {...command('item/started', 'b', 'npm test'), wait:30_000}
  const clients = {
    [claude.grant]:claudeClient(claude.folder, (_, args, options) => spawn(process.execPath, ['-e', claudeProgram([
      use('a', 'Edit', {file_path:join(claude.folder, 'a.txt')}), done('a', {originalFile:SECRET}), {...use('b', 'Bash', {command:'npm test'}), wait:30_000}])], options), {stop:async () => {}}),
    [codex.grant]:await connectCodex(codex.folder, process.execPath, ['-e', codexProgram([{method:'item/started', params:{item}}, {method:'item/completed', params:{item}}, long])], claude.projectId)
  }
  const io = setup(t, [claude, codex], clients), log = t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  t.after(() => rm(base, {recursive:true, force:true, maxRetries:10, retryDelay:50}))
  for (const s of [claude, codex]) io.tasks[s.grant] = order(s)
  const versions = {...io.tasks}
  await io.beat()
  await until(() => [claude, codex].every(s => nowOf(io.asks.filter(a => a.grant === s.grant)).includes('TESTING')), 'Testlauf')
  for (const s of [claude, codex]) io.stops[s.grant] = versions[s.grant].version
  await io.beat()
  await until(() => [claude, codex].every(s => io.asks.some(a => a.grant === s.grant && a.data.failed)), 'Ende beider Läufe')
  log.mock.restore()
  for (const s of [claude, codex]) {
    const {version} = versions[s.grant], {data} = io.asks.find(a => a.grant === s.grant && a.data.failed)
    assert.deepEqual([data.failed, data.activity], [version, {run:version, files:[{path:'a.txt', change:'CHANGED'}], total:1}])
  }
})

test('ein Server, der keine Meldungen kennt, bekommt keinen zusätzlichen Abruf', async t => {
  const s = slot('claude'), client = agent(), io = setup(t, [s], {[s.grant]:client}, {knows:false})
  io.tasks[s.grant] = order(s)
  await io.beat()
  await io.answered(2)
  client.say('EDITING')
  await delay(2300)
  assert.equal(io.asks.length, 2)
  await io.beat()
  assert.deepEqual(nowOf(io.asks), [undefined, 'THINKING', 'EDITING'])
})

test('scheitert ein zusätzlicher Abruf, gibt es weder eine Störung noch einen neuen Versuch, und der nächste trägt den Stand', async t => {
  const s = slot('claude'), client = agent(), io = setup(t, [s], {[s.grant]:client})
  io.tasks[s.grant] = order(s)
  await io.beat()
  await io.answered(2)
  io.status = 503
  client.say('TESTING')
  await io.answered(3)
  client.say('WEB')
  client.say('EDITING', [{path:'a', change:'ADDED'}])
  await delay(2300)
  assert.deepEqual([io.asks.length, io.problems, io.agents.problem(s.grant), client.busy], [3, [], undefined, true])
  io.status = 200
  await io.beat()
  assert.deepEqual(io.asks.at(-1).data.activity, {run:client.activity.run, now:'EDITING', files:[{path:'a', change:'ADDED'}], total:1})
  // Danach geht es wie vorher weiter. Eine unveränderte Liste geht nicht noch einmal mit, und wer wieder dasselbe tut, meldet nichts.
  client.say('READING')
  client.say('EDITING')
  await delay(2300)
  assert.equal(io.asks.length, 4)
  client.say('READING')
  await io.answered(5)
  assert.deepEqual(io.asks.at(-1).data.activity, {run:client.activity.run, now:'READING'})
  // Nur eine gewachsene Liste ist kein Grund für einen Abruf.
  client.say('READING', [{path:'a', change:'ADDED'}, {path:'b', change:'CHANGED'}])
  await delay(2300)
  assert.equal(io.asks.length, 5)
  // Kennt Pinbase den Zugang nicht mehr, gilt das wie bisher.
  io.status = 401
  client.say('WEB')
  await until(() => io.agents.problem(s.grant) === 'access', 'Ablehnung', 3000)
})

test('das Ende nennt die ganze Liste ohne Wort, auch wenn der Prozess schon weg ist und Pinbase erst später antwortet', async t => {
  const s = slot('claude'), client = agent(), io = setup(t, [s], {[s.grant]:client}), files = [{path:'a', change:'CHANGED'}]
  const {version} = io.tasks[s.grant] = order(s)
  await io.beat()
  await io.answered(2)
  client.say('EDITING', files)
  await io.beat()
  io.status = 503
  client.finish()
  await io.answered(4)
  client.offline = true
  io.agents.keep([s])
  io.status = 200
  await io.beat()
  for (const {data} of io.asks.slice(3)) assert.deepEqual([data.failed, data.activity], [version, {run:version, files, total:1}])
  assert.equal(io.asks.length, 5)
  assert.equal(io.agents.unfinished, false)
})
