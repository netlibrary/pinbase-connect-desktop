import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { agentAccess } from './agent-access.mjs'
import { claudeEnv, deniedKind, desktopArguments, projectRules, terminalArguments } from './claude-run.mjs'
import { claudeClient, claudeReadiness, pinbaseTools } from './connect.mjs'
import { toolNames } from './pinbase.mjs'

test('von abgelehnten Werkzeugen zählt nur die Art, und nur wenn es eine war', () => {
  for (const [denied, kind] of [[['Bash'], 'COMMAND'], [['PowerShell', 'Bash'], 'COMMAND'], [['Edit', 'Write'], 'FILES'], [['WebFetch'], 'WEB'],
    [['Bash', 'Edit'], undefined], [['mcp__x__y'], undefined], [[], undefined]]) assert.equal(deniedKind(denied), kind, String(denied))
})

const none = {deny:[], ask:[]}
const helper = fileURLToPath(new URL('./access-helper.mjs', import.meta.url))
function project(t, files = {}, name = 'projekt') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pinbase-claude-'))), folder = join(base, name)
  t.after(() => rmSync(base, {recursive:true, force:true}))
  mkdirSync(join(folder, '.claude'), {recursive:true})
  for (const [file, data] of Object.entries(files)) {
    writeFileSync(join(folder, '.claude', file), typeof data === 'string' ? data : JSON.stringify(data))
  }
  return folder
}
const task = () => ({id:randomUUID(), version:randomUUID(), projectId:randomUUID(), roleId:null, free:true, reply:false, delivery:true})
const line = event => JSON.stringify(event) + '\n'
/** Claude Code zum Anschauen: merkt sich jeden Start. end() beendet den Lauf mit den abgelehnten Werkzeugen. */
function fake(folder, options) {
  const starts = []
  const client = claudeClient(folder, (cmd, args, {env}) => {
    const child = Object.assign(new EventEmitter(), {stdin:new PassThrough(), stdout:new PassThrough(), kill() {}})
    starts.push({cmd, args, env, child, get prompt() { return this.text ??= String(child.stdin.read()) }})
    return child
  }, options)
  const end = async (denied = [], status = 0, events = '') => {
    const over = new Promise(resolve => client.onSettled(resolve)), {child} = starts.at(-1)
    child.emit('exit', status)
    child.stdout.end(events + line({type:'result', permission_denials:denied.map(tool_name => ({tool_name}))}))
    await over
    const failure = client.endedFailure
    client.acknowledgeEnd(client.endedVersion)
    return failure
  }
  return {client, starts, end}
}

test('der Aufruf der Windows-App steht für beide Rechte genau fest', () => {
  const place = {access:'C:\\Pin base\\a.bin', grant:randomUUID()}
  const rules = {deny:['Read(./geheim)'], ask:['Bash(git push *)']}
  const servers = JSON.stringify({mcpServers:{'pinbase-agents':{type:'http', url:'https://api.pinbase.app/mcp/desktop',
    headersHelper:[process.execPath, helper, place.access, place.grant].map(p => `"${p.replaceAll('\\', '/')}"`).join(' ')}}})
  assert.deepEqual(desktopArguments({...place, mode:'read'}, rules), ['--setting-sources', 'user', '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--tools', 'Read,Glob,Grep,Edit,Write,NotebookEdit', '--mcp-config', servers, '--settings',
    JSON.stringify({permissions:{deny:['Read(./geheim)'], ask:['Bash(git push *)', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell']}})])
  assert.deepEqual(desktopArguments({...place, mode:'edit'}, rules), ['--setting-sources', 'user', '--permission-mode', 'acceptEdits',
    '--mcp-config', servers, '--settings',
    JSON.stringify({permissions:{ask:['Bash(git push *)'], deny:['Read(./geheim)', 'CronCreate', 'Edit(**/.codex/**)', 'Write(**/.codex/**)',
      'Bash(*.codex*)', 'PowerShell(*.codex*)']}, deniedMcpServers:[{serverUrl:'https://api.pinbase.app/mcp'}, {serverName:'pinbase-memory'}, {serverName:'pinbase'}]})])
  // Ohne bekanntes Recht startet nichts.
  for (const mode of [undefined, null, 'write', '']) assert.throws(() => desktopArguments({...place, mode}, rules), /approval/)
  assert.deepEqual(terminalArguments(none), ['--setting-sources', 'user', '--permission-mode', 'default'])
  assert.deepEqual(terminalArguments(rules).slice(-2), ['--settings', JSON.stringify({permissions:rules})])
})

test('Verbote aus dem Projekt gelten weiter, alles andere daraus nicht', async t => {
  const deny = ['Read(./a)', 'Read(b)', 'Read(//c/d)', 'Read(~/e)', 'Bash(/usr/bin/x *)', 'mcp__x', 'Read(/f/**)', 'Edit(/g)']
  const folder = project(t, {
    'settings.json':'\uFEFF' + JSON.stringify({env:{A:'1'}, hooks:{}, permissions:{allow:['Bash'], defaultMode:'bypassPermissions', deny}}),
    'settings.local.json':{permissions:{ask:['Write(/h)'], deny:['WebFetch']}}
  }, 'pro [x] (y) & z')
  const root = '/' + folder.replaceAll('\\', '/').replace(/^([A-Z]):/i, (_, d) => '/' + d.toLowerCase()).replace(/[[\]()&]/g, '?').replace(/~/g, '?') + '/'
  assert.ok(root.startsWith('//') && root.endsWith('/pro ?x? ?y? ? z/'))
  assert.deepEqual(await projectRules(folder), {
    deny:[...deny.slice(0, 6), `Read(${root}f/**)`, `Edit(${root}g)`, 'WebFetch'], ask:[`Write(${root}h)`]})
  assert.deepEqual(await projectRules(join(folder, 'fehlt')), none)
  const other = project(t, {'settings.json':{permissions:{deny:['Read(/b)'], ask:['Bash']}}})
  const [one, two, both] = await Promise.all([projectRules(folder), projectRules(other), projectRules(folder, other)])
  assert.deepEqual(both, {deny:[...one.deny, ...two.deny], ask:[...one.ask, 'Bash']})
  assert.deepEqual(await projectRules(project(t, {'settings.json':' \n', 'settings.local.json':{model:'x'}})), none)
})

test('sind die Verbote nicht lesbar, startet nichts', async t => {
  const bad = ['// Kommentar\n{}', '{"permissions":{"deny":["Read(a)",]}}', {permissions:{deny:'Read(a)'}}, {permissions:{ask:[5]}},
    {permissions:{deny:Array(2000).fill('Read(./datei)')}}]
  for (const data of bad) for (const file of ['settings.json', 'settings.local.json']) {
    const folder = project(t, {[file]:data})
    await assert.rejects(projectRules(folder), /^Error: claude_rules$/)
    for (const app of [undefined, {mode:() => 'edit', access:'a', grant:randomUUID()}]) {
      const {client, starts} = fake(folder, {app, find:() => 'claude', state:{check:async () => 'ready'}})
      await assert.rejects(client.problem(), /claude_rules/)
      await assert.rejects(client.dispatch(task(), {remember:() => assert.fail('kein Chat')}), /claude_rules/)
      assert.deepEqual([starts.length, client.busy], [0, false])
    }
  }
  // Ein Ordner anstelle der Datei
  const folder = project(t)
  mkdirSync(join(folder, '.claude', 'settings.json'))
  await assert.rejects(projectRules(folder), /claude_rules/)
})

test('ein anderes Recht gilt ab dem nächsten Auftrag im selben Chat, und nur beim Lesen heißt ein Versuch READ_ONLY', async t => {
  let mode = 'read', stops = 0
  const {client, starts, end} = fake(project(t), {app:{mode:() => mode, access:'C:\\a.bin', grant:randomUUID(),
    names:async () => toolNames(['memory_session_start', 'memory_task'])}})
  const first = task()
  await client.dispatch(first)
  const {args, env, prompt} = starts[0]
  assert.equal(args[args.indexOf('--allowedTools') + 1], ['session_start', 'memory_session_start', 'task', 'memory_task'].map(name => 'mcp__pinbase-agents__' + name).join(','))
  assert.ok(Object.entries(claudeEnv).every(([name, value]) => value === '1' && env[name] === value))
  assert.equal(env.PATH ?? env.Path, process.env.PATH)
  assert.equal(env.PINBASE_DESKTOP_TASK, '1')
  assert.match(prompt, /read AGENTS\.md in the project folder if it exists/)
  assert.match(prompt, /only the MCP server pinbase-agents \(tools mcp__pinbase-agents__memory_session_start and mcp__pinbase-agents__memory_task\)/)
  assert.match(prompt, /Commands cannot run here/)
  assert.equal(await end(['Read', 'Edit']), 'READ_ONLY')
  mode = 'edit'
  await client.dispatch({...first, version:randomUUID(), reply:true})
  assert.deepEqual(starts[1].args.slice(-2), ['--resume', args.at(-1)])
  assert.ok(starts[1].args.includes('acceptEdits'))
  assert.doesNotMatch(starts[1].prompt, /Commands cannot run here/)
  assert.equal(await end(['Edit']), 'APPROVAL')
  mode = 'read'
  for (const [denied, status, failure] of [[['Read'], 0, 'APPROVAL'], [[], 0, 'UNCONFIRMED'], [['Edit'], 1, 'AGENT']]) {
    await client.dispatch({...first, version:randomUUID(), reply:true})
    assert.equal(await end(denied, status), failure)
  }
  // Ist der Ordner nicht mehr frei, startet nichts.
  mode = undefined
  await assert.rejects(client.dispatch({...first, version:randomUUID(), reply:true}), /approval/)
  assert.deepEqual([starts.length, client.busy], [5, false])
})

test('der Auftrag nennt die Werkzeuge, wie dieser Server sie nennt, und gibt alte wie neue Namen frei', async t => {
  let names
  const {client, starts, end} = fake(project(t), {app:{mode:() => 'edit', access:'a', grant:randomUUID(), names:async () => names()}})
  const old = ['memory_session_start', 'memory_task'], now = ['session_start', 'task']
  const spoken = text => [...new Set(text.match(/\b(?:memory_)?(?:session_start|task)\b(?= (?:action|with|and)|[).])/g))].sort()
  for (const [answer, expected] of [[() => toolNames(old), old], [() => toolNames([...now, 'rules_load']), now], [() => toolNames([...old, ...now]), now]]) {
    names = answer
    await client.dispatch(task())
    const {prompt, args} = starts.at(-1)
    assert.deepEqual(spoken(prompt), expected)
    assert.doesNotMatch(prompt, /does not offer/)
    assert.equal(args[args.indexOf('--allowedTools') + 1], pinbaseTools(['pinbase-agents']).join(','))
    await end()
  }
  // Ist die Frage gescheitert, startet der Auftrag trotzdem und nennt beides.
  names = () => { throw Error('offline') }
  await client.dispatch(task())
  assert.match(starts.at(-1).prompt, /If Pinbase does not offer session_start and task, use memory_session_start and memory_task instead\./)
  await end()
})

test('in der Windows-App startet Claude Code über das Programm, das alles Gestartete mit beendet', async t => {
  const app = {mode:() => 'edit', access:'a', grant:randomUUID()}
  const [direct, held] = [app, {...app, starter:'C:\\Pin base\\app.exe'}].map(app => fake(project(t), {app}))
  for (const {client} of [direct, held]) await client.dispatch(task())
  assert.equal(direct.starts[0].cmd, 'claude')
  assert.equal(held.starts[0].cmd, 'C:\\Pin base\\app.exe')
  assert.deepEqual(held.starts[0].args.slice(0, -1), ['--run', 'claude', ...direct.starts[0].args.slice(0, -1)])
})

test('mit diesem Programm endet ein Lauf beim Stoppen, Entziehen und Schließen sofort, ohne erst Prozesse zu suchen', async t => {
  let mode = 'edit'
  const app = {mode:() => mode, access:'a', grant:randomUUID(), starter:'C:\\Pin base\\app.exe'}
  for (const act of [(client, version) => client.stop(version), client => { mode = 'read'; client.enforce() }, client => client.close()]) {
    mode = 'edit'
    const {client, starts} = fake(project(t), {app, stop:() => assert.fail('Suche')}), input = task()
    await client.dispatch(input)
    const {child} = starts[0], over = new Promise(resolve => client.onSettled(resolve))
    let kills = 0
    child.kill = () => { kills++ }
    act(client, input.version)
    act(client, input.version)
    assert.equal(kills, 1)
    // So meldet Node.js einen Prozess, den es selbst beendet hat.
    child.emit('exit', null, 'SIGTERM')
    child.stdout.end()
    await over
    assert.deepEqual([client.endedVersion, client.endedFailure, client.busy], [input.version, 'AGENT', false])
  }
})

test('das Terminal behält die Rechte des Nutzers und bekommt dieselben Regeln', async t => {
  const {client, starts, end} = fake(project(t, {'settings.json':{permissions:{deny:['Read(./x)']}}}))
  await client.dispatch(task())
  const {args, env, prompt} = starts[0]
  assert.deepEqual(args.slice(4, 10), ['--setting-sources', 'user', '--permission-mode', 'default', '--settings', '{"permissions":{"deny":["Read(./x)"],"ask":[]}}'])
  assert.ok(Object.keys(claudeEnv).every(name => env[name] === '1'))
  assert.match(prompt, /AGENTS\.md/)
  assert.doesNotMatch(prompt, /mcp__pinbase|Commands cannot run/)
  assert.equal(await end(['Edit']), 'APPROVAL')
})

test('die Bereitschaft nennt, was fehlt, und fragt höchstens jede Minute neu', async () => {
  let claude, version, auth, time = 0
  const calls = []
  const state = claudeReadiness({now:() => time, find() { if (!claude) throw Error('claude'); return claude },
    async say(exe, args) { calls.push(args.join(' ')); return args[0] === '--version' ? {code:0, out:version} : {code:auth, out:'{"email":"geheim"}'} }})
  const next = () => { time += 60_000; return state.check() }
  assert.equal(await state.check(), 'missing')
  claude = 'claude'
  for (const [v, code, expected] of [['', 0, 'failed'], ['2.1.329 (Claude Code)', 0, 'old'], ['1.9.999', 0, 'old'], ['2.1.330 (Claude Code)', 1, 'login'],
    ['2.2.0', 'ETIMEDOUT', 'failed'], ['3.0.0', 0, 'ready']]) {
    [version, auth] = [v, code]
    assert.equal(await next(), expected, v)
  }
  calls.length = 0
  auth = 1
  time += 59_999
  assert.equal(await state.check(), 'ready')
  assert.deepEqual(calls, [])
  assert.deepEqual(await Promise.all([state.check(2000), state.check(2000)]), ['login', 'login'])
  assert.deepEqual(calls, ['--version', 'auth status'])
  auth = 0
  assert.equal(await state.check(0), 'ready')
  // Nach einer abgelehnten Anmeldung zählt eine Minute lang nur sie.
  state.refused()
  assert.equal(await state.check(0), 'login')
  assert.equal(await next(), 'ready')
})

test('ein Anmeldefehler im Lauf und die Bereitschaft kommen als bekannte Codes an', async t => {
  let current = 'ready', refused = 0
  const app = {mode:() => 'edit', access:'a', grant:randomUUID()}
  const {client, end} = fake(project(t), {app, state:{check:async () => current, refused:() => refused++}})
  assert.equal(await client.problem(), undefined)
  for (const [value, code] of [['missing','claude_missing'], ['old','claude_old'], ['login','claude_login'], ['failed','claude']]) {
    current = value
    assert.equal(await client.problem(), code)
  }
  await client.dispatch(task())
  assert.equal(await end([], 1, line({type:'assistant', error:'authentication_failed', message:{content:[]}})), 'AGENT')
  assert.equal(refused, 1)
  await client.dispatch(task())
  assert.equal(await end([], 1, line({type:'assistant', error:'overloaded', message:{content:[]}})), 'AGENT')
  assert.equal(refused, 1)
})

test('weniger Rechte beenden den laufenden Auftrag, mehr Rechte gelten ab dem nächsten', async t => {
  let mode = 'read', stops = 0
  const {client, starts, end} = fake(project(t), {stop:async () => { stops++ }, app:{mode:() => mode, access:'a', grant:randomUUID()}})
  await client.dispatch(task())
  mode = 'edit'
  client.enforce()
  assert.equal(stops, 0)
  await end([])
  await client.dispatch(task())
  assert.ok(!starts[0].args.includes('acceptEdits') && starts[1].args.includes('acceptEdits'))
  client.enforce()
  assert.equal(stops, 0)
  mode = 'read'
  client.enforce()
  client.enforce()
  assert.equal(stops, 1)
  assert.equal(await end([], 1), 'AGENT')
})

test('der Helfer gibt den Zugang nur mit gültiger Datei und Freigabe aus', {skip:process.platform !== 'win32'}, async t => {
  const folder = project(t), anchor = randomUUID(), grant = randomUUID(), file = join(folder, anchor + '.bin')
  const {key} = await agentAccess(folder, anchor, 'a').read()
  const run = (...args) => promisify(execFile)(process.execPath, [helper, ...args], {windowsHide:true, cwd:folder})
  assert.deepEqual(JSON.parse((await run(file, grant)).stdout), {Authorization:'Bearer ' + key, 'Pinbase-Grant':grant})
  writeFileSync(join(folder, 'kaputt.bin'), '{"blob":"AAAA"}')
  for (const args of [[file], [file, 'x'], [join(folder, 'fehlt.bin'), grant], [join(folder, 'kaputt.bin'), grant]]) {
    await assert.rejects(run(...args), e => e.code === 1 && !e.stdout && !e.stderr)
  }
})
