import { test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { windowsClaude, claudeClient, delivery, pairing, pinbaseNames, pinbaseServers, pinbaseTools, projectEntry, readRun, receive } from './connect.mjs'
import { processes } from './process-tree.mjs'
import { taskPrompt } from './codex-client.mjs'

const projectId = randomUUID()
const token = randomBytes(32).toString('hex')
const local = { projectId, connectionId: randomUUID(), machine: 'demo', folder: '/work/demo', tool: 'codex' }
const task = { id: randomUUID(), version: randomUUID(), projectId, roleId: null, free: true, reply: false }

test('Kopplung ist an den Arbeitsort gebunden', () => {
  const code = pairing(local.connectionId, token)
  assert.match(code, /^[0-9a-f]{20}$/)
  assert.equal(code, pairing(local.connectionId, token))
  assert.notEqual(code, pairing(randomUUID(), token))
})
test('übergibt nur Referenzen und hält Zugang und Freitext aus Prompt und URL heraus', async () => {
  const calls = []
  const client = { busy: false, dispatch: data => calls.push(data) }
  const ok = await receive(client, local, token, async (url, opts) => {
    assert.equal(url, 'https://api.pinbase.app/mcp/computer')
    assert.equal(opts.redirect, 'error')
    assert.deepEqual(JSON.parse(opts.body), { ...local, busy:false, labels:true })
    return Response.json({ task: {...task, description:'private', folder:'/other', command:'untrusted'} })
  })
  assert.equal(ok, true)
  assert.deepEqual(calls, [{ ...task, delivery:true }])
  const prompt = taskPrompt(calls[0], randomUUID())
  assert.ok(prompt.includes(task.version))
  assert.match(prompt, /Local tools remain subject to existing sandbox permissions and project rules/)
  assert.ok(!prompt.includes(token))
  assert.doesNotMatch(prompt, /private|untrusted|other/)
  assert.throws(() => delivery(task, randomUUID()))
  const named = delivery({...task, discussion:true, title:'Pinbase ·\n rulio\u0007 ' + 'x'.repeat(200)}, projectId)
  assert.equal(named.discussion, true)
  assert.match(named.title, /^Pinbase · rulio x{104}$/)
  const plain = delivery({...task, discussion:'ja', title:5}, projectId)
  assert.ok(!('discussion' in plain) && !('title' in plain))
  assert.throws(() => delivery({...task, roleId: 'bad'}, projectId))
  assert.throws(() => delivery({...task, free:false, repo:'invalid\ntext', number:1}, projectId))
  const reply = taskPrompt(delivery({...task,reply:true},projectId),randomUUID())
  assert.match(reply, /action read/)
  assert.doesNotMatch(reply,/For this claim/)
})
test('widerrufen, nicht erreichbar und lokaler Startfehler bleiben unterscheidbar', async () => {
  const client = {busy:false, receiving:[task.id], dispatch: async () => { throw new Error('test') }}
  const state = {...local}
  assert.equal(await receive(client, state, token, async () => new Response(null,{status:401})), false)
  await assert.rejects(receive(client, state, token, async () => new Response(null,{status:503})), /offline/)
  await receive(client, state, token, async () => Response.json({task}))
  assert.equal(state.failed, task.version)
  await receive(client, state, token, async (_,opts) => {
    assert.deepEqual(JSON.parse(opts.body), {...state,busy:false,labels:true,receiving:[task.id],activity:{run:task.version}})
    return Response.json({task:null})
  })
  assert.equal(state.failed, undefined)
})

test('Claude Code bleibt im lokalen Ordner und setzt nur eigene Chats einmal fort', async () => {
  const calls = []
  const client = claudeClient('/work/demo', (cmd, args, opts) => {
    const child = Object.assign(new EventEmitter(), {stdin:new PassThrough()})
    calls.push({cmd,args,opts,child})
    return child
  })
  const followUp = {...task, reply:true, version:randomUUID()}
  await assert.rejects(client.dispatch(followUp), /unavailable/)
  await client.dispatch(task)
  assert.equal(calls[0].cmd,'claude')
  assert.equal(calls[0].opts.cwd,'/work/demo')
  assert.deepEqual(calls[0].args.slice(0,-3),['-p','--output-format','stream-json','--verbose','--setting-sources','user','--permission-mode','default','--allowedTools'])
  // Ohne ermittelten Namen gelten die üblichen. Frei sind nur die zwei Werkzeuge, die ein Auftrag braucht.
  const free = calls[0].args.at(-3).split(',')
  assert.ok(free.includes('mcp__claude_ai_Pinbase__memory_task'))
  assert.ok(['mcp__claude_ai_Pinbase_Agents__task', 'mcp__pinbase-agents__session_start'].every(name => free.includes(name)))
  assert.ok(free.every(name => /^mcp__(?:claude_ai_Pinbase(?:_Agents)?|pinbase|Pinbase|pinbase-memory|pinbase-agents)__(?:memory_)?(?:task|session_start)$/.test(name)))
  assert.equal(new Set(free).size, free.length)
  assert.equal(calls[0].args.at(-2),'--session-id')
  assert.match(calls[0].child.stdin.read().toString(), /action claim/)
  assert.equal(client.busy,true)
  await assert.rejects(client.dispatch(followUp), /unavailable/)
  calls[0].child.emit('exit',0)
  assert.deepEqual(client.receiving,[task.id])
  await client.dispatch(followUp)
  assert.deepEqual(calls[1].args.slice(-2), ['--resume', calls[0].args.at(-1)])
  assert.match(calls[1].child.stdin.read().toString(), /action read/)
  calls[1].child.emit('exit',0)
  await assert.rejects(client.dispatch(followUp), /duplicate/)
})

const lines = (...events) => events.map(e => JSON.stringify(e) + '\n').join('')
const use = (id, name, input) => ({type:'assistant', message:{content:[{type:'tool_use', id, name, input}]}})
const answered = (id, is_error) => ({type:'user', message:{content:[{type:'tool_result', tool_use_id:id, content:'ok', ...(is_error ? {is_error} : {})}]}})
const result = (text, denied = [], more) => ({type:'result', subtype:'success', is_error:false, result:text,
  permission_denials:denied.map(tool_name => ({tool_name, tool_use_id:'x', tool_input:{command:'geheim'}})), ...more})

test('Servernamen werden wie in Claude Code zu Werkzeugnamen', () => {
  const ids = {'claude.ai Pinbase':'claude_ai_Pinbase', 'claude.ai Pinbase (2)':'claude_ai_Pinbase_2', 'Mein Pinbase.x':'Mein_Pinbase_x', 'a__b':'a__b'}
  for (const [name, id] of Object.entries(ids)) assert.deepEqual(pinbaseTools([name]),
    ['session_start', 'memory_session_start', 'task', 'memory_task'].map(tool => `mcp__${id}__${tool}`))
})

test('Pinbase wird an der Adresse erkannt, nicht am Namen', async () => {
  assert.deepEqual(pinbaseNames(['Checking MCP server health…', '',
    'claude.ai Pinbase: https://api.pinbase.app/mcp - √ Connected', 'mein: https://api.pinbase.app/mcp/ (HTTP) - ! Needs authentication',
    'pinbase: https://example.com/mcp (HTTP) - √ Connected', 'nah: https://api.pinbase.app/mcp/tools (HTTP) - √ Connected',
    'fern: https://api.pinbase.app.example.com/mcp (HTTP) - √ Connected', 'umweg: node x.mjs https://api.pinbase.app/mcp - √ Connected'].join('\r\n')),
  ['claude.ai Pinbase', 'mein'])
  assert.deepEqual(await pinbaseServers(join(tmpdir(), 'pinbase-fehlt'), tmpdir()), undefined)
})

test('ein Eintrag nur für das Projekt wird genannt, bevor ein Auftrag vergeblich läuft', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pinbase-eintrag-'))), folder = join(dir, 'Repo ä', 'unter')
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const save = (path, url) => writeFileSync(join(dir, '.claude.json'), JSON.stringify({projects:{[join(dir, 'x')]:{}, [path.replaceAll('\\', '/')]:{mcpServers:{lokal:{command:'x'}, mein:{type:'http', url}}}}}))
  assert.equal(await projectEntry(folder, dir), false)
  const address = 'https://api.pinbase.app/mcp'
  for (const [path, url, found] of [[folder, address, true], [join(dir, 'Repo ä'), address + '/', true], [join(dir, 'Repo'), address, false], [folder, address + '/tools', false]]) {
    save(path, url)
    assert.equal(await projectEntry(folder, dir), found, path + ' ' + url)
  }
  // Für einen weiteren Arbeitsordner neben dem Repo liegt der Eintrag beim Repo, bei einem Repo ohne eigene Dateien bei dessen Ordner.
  const tree = join(dir, 'Baum ü'), below = join(tree, 'unter')
  mkdirSync(below, {recursive:true})
  for (const [git, main] of [[join(dir, 'Repo ä', '.git'), join(dir, 'Repo ä')], [join(dir, 'nackt.git'), join(dir, 'nackt.git')]]) {
    const own = join(git, 'worktrees', 'baum')
    mkdirSync(own, {recursive:true})
    writeFileSync(join(own, 'commondir'), '../..\n')
    for (const link of [own.replaceAll('\\', '/'), relative(tree, own)]) {
      writeFileSync(join(tree, '.git'), 'gitdir: ' + link + '\n')
      for (const place of [tree, below]) for (const [path, found] of [[main, true], [join(dir, 'x'), false]]) {
        save(path, address)
        assert.equal(await projectEntry(place, dir), found, place + ' ' + path)
      }
    }
  }
  // Ein Untermodul ist sein eigenes Repo.
  mkdirSync(join(dir, 'Repo ä', '.git', 'modules', 'm'), {recursive:true})
  writeFileSync(join(tree, '.git'), 'gitdir: ../Repo ä/.git/modules/m\n')
  save(join(dir, 'Repo ä'), address)
  assert.equal(await projectEntry(below, dir), false)
  t.mock.method(console, 'error', () => {})
  // Nur eine gelesene Liste ohne Pinbase zählt. Ist sie nicht lesbar oder gibt es keinen solchen Eintrag, startet der Auftrag.
  for (const [listed, own, problem] of [[[], true, 'memory'], [undefined, true], [[], false], [['pinbase'], true]]) {
    let starts = 0, looks = 0, time = 0, list = listed
    const client = claudeClient(dir, () => {
      starts++
      return Object.assign(new EventEmitter(), {stdin:new PassThrough()})
    }, {find:() => 'claude', servers:async () => { looks++; return list }, entry:async () => own, now:() => time})
    assert.equal(await client.problem(), problem)
    if (!problem) {
      await client.dispatch(task)
      assert.equal(starts, 1)
      continue
    }
    assert.equal(await client.problem(), problem)
    assert.equal(looks, 1)
    await assert.rejects(client.dispatch(task), /^Error: memory$/)
    assert.deepEqual([starts, client.busy], [0, false])
    // Nach der Einrichtung für alle Projekte geht es von selbst weiter.
    list = ['pinbase']
    time = 60_000
    assert.equal(await client.problem(), undefined)
    await client.dispatch(task)
    assert.equal(starts, 1)
  }
  assert.equal(console.error.mock.callCount(), 1)
})

test('aus der Ausgabe bleiben nur die letzte Antwort und die Namen abgelehnter Werkzeuge', async () => {
  const read = async (...chunks) => {
    const stream = new PassThrough(), run = readRun(stream)
    for (const chunk of chunks) stream.write(chunk)
    stream.end()
    await run.rest()
    return run.report
  }
  const task = 'mcp__claude_ai_Pinbase__task'
  const text = Buffer.from('kein JSON\n' + lines(result('Grüße', ['Bash','Edit','Bash'])))
  const cut = text.indexOf(Buffer.from('ü')) + 1
  assert.deepEqual(await read(text.subarray(0, cut), text.subarray(cut)), {denied:['Bash','Edit'], answer:'Grüße'})
  for (const action of ['finish','ask']) {
    assert.deepEqual(await read(lines(use('1',task,{action}), answered('1'), result('Gesendet'))), {denied:[]})
    assert.deepEqual(await read(lines(use('1',task,{action}), answered('1',true), result('Antwort',[task]))), {denied:[task], answer:'Antwort'})
  }
  assert.deepEqual(await read(lines(use('1','mcp__pinbase__memory_task',{action:'finish'}), answered('1'), result('Gesendet'))), {denied:[]})
  for (const other of ['task', 'mcp__x__my_task', 'mcp__x__task_list']) {
    assert.deepEqual(await read(lines(use('1',other,{action:'finish'}), answered('1'), result('Antwort'))), {denied:[], answer:'Antwort'})
  }
  assert.deepEqual(await read(lines(use('1',task,{action:'claim'}), answered('1'), result('Antwort'))), {denied:[], answer:'Antwort'})
  assert.deepEqual(await read(lines(result('Limit erreicht',[],{is_error:true}))), {denied:[]})
  assert.deepEqual(await read('x'.repeat(17 * 1024 * 1024), '\n' + lines(result('Danach'))), {denied:[], answer:'Danach'})
})

test('eine Ablehnung wird gemeldet, Antworttext und Befehle verlassen den Rechner nicht', async () => {
  const children = [], found = [['mein'], ['neu']], bodies = []
  const client = claudeClient('/work/demo', (_cmd, args) => {
    const child = Object.assign(new EventEmitter(), {stdin:new PassThrough(), stdout:new PassThrough()})
    children.push({child, args})
    return child
  }, {servers:async () => found.shift()})
  const order = {}
  const run = async (...events) => {
    const over = new Promise(resolve => client.onSettled(resolve)), job = {...task, ...order, id:randomUUID(), version:randomUUID(), delivery:true}
    await client.dispatch(job)
    const {child, args} = children.at(-1)
    child.emit('exit', 0)
    // Der Rest der Ausgabe kann erst nach dem Ende des Prozesses ankommen.
    assert.equal(client.busy, true)
    child.stdout.end(lines(...events))
    await over
    const {endedFailure, endedReport} = client
    await receive(client, {...local}, token, async (_,options) => { bodies.push(options.body); return Response.json({task:null}) })
    assert.equal(client.endedReport, undefined)
    return {failure:endedFailure, report:endedReport, free:args.at(-3)}
  }
  const first = await run(result('Fertig',['Bash']))
  assert.deepEqual(first, {failure:'APPROVAL', report:{denied:['Bash'], answer:'Fertig'}, free:pinbaseTools(['mein']).join(',')})
  assert.equal(JSON.parse(bodies[0]).failure, 'APPROVAL')
  // Die letzten Worte gehen hinaus, von abgelehnten Werkzeugen nur die Art.
  assert.deepEqual([JSON.parse(bodies[0]).answer, JSON.parse(bodies[0]).denied], ['Fertig', 'COMMAND'])
  assert.doesNotMatch(bodies[0], /geheim|Bash/)
  // Wird Pinbase selbst abgelehnt, ermittelt der nächste Lauf den Namen neu.
  assert.equal((await run(result('',['mcp__mein__memory_task']))).free, first.free)
  assert.deepEqual(await run(result('')), {failure:'UNCONFIRMED', report:{denied:[]}, free:pinbaseTools(['neu']).join(',')})
  assert.deepEqual([JSON.parse(bodies.at(-1)).answer, JSON.parse(bodies.at(-1)).denied], [undefined, undefined])
  // Hat Claude in Pinbase geantwortet, bleibt das letzte Wort hier. Sehr lange Antworten kürzt Pinbase sichtbar.
  await run(use('1', 'mcp__neu__task', {action:'finish'}), answered('1'), result('Gesendet'))
  assert.equal(JSON.parse(bodies.at(-1)).answer, undefined)
  await run(result('x'.repeat(20_000)))
  assert.equal(JSON.parse(bodies.at(-1)).answer.length, 5000)
  // In der Abstimmung lesen andere mit.
  order.discussion = true
  await run(result('Nur für mich',['Bash']))
  assert.deepEqual([JSON.parse(bodies.at(-1)).answer, JSON.parse(bodies.at(-1)).denied], [undefined, 'COMMAND'])
})

test('wird Pinbase Desktop beendet, während es den Namen ermittelt, startet kein Lauf mehr', async () => {
  let give
  const client = claudeClient('/work/demo', () => assert.fail('kein Start'), {servers:() => new Promise(resolve => { give = resolve })})
  const start = client.dispatch(task)
  assert.equal(client.busy, true)
  await assert.rejects(client.dispatch({...task, id:randomUUID()}), /unavailable/)
  client.close()
  give(['pinbase'])
  await assert.rejects(start, /unavailable/)
  assert.equal(client.busy, false)
})

test('Claude for Windows uses stable CLI locations, never the project or a versioned app search', () => {
  const tried=[]
  assert.equal(windowsClaude('C:\\Users\\Me', '.;C:\\bin', file=>{
    tried.push(file)
    return file.startsWith('C:\\bin')
  }), 'C:\\bin\\claude.exe')
  assert.deepEqual(tried,['C:\\Users\\Me\\.local\\bin\\claude.exe','C:\\bin\\claude.exe'])
  assert.throws(()=>windowsClaude('C:\\Users\\Me','.',()=>false),/claude/)
})

test('Stoppen beendet Claude Code samt seinen Befehlen, und derselbe Chat geht weiter', {timeout:60_000}, async t => {
  const calls = [], book = {rows:[], add(run){ this.rows.push(run) }, drop(run){ this.rows = this.rows.filter(r => r !== run) }}
  const code = "const k=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{windowsHide:true});console.log(k.pid);process.stdin.resume();setTimeout(()=>{},60000)"
  const start = () => claudeClient(process.cwd(), (_cmd, args, options) => {
    const child = spawn(process.execPath, ['-e', code], {...options, stdio:['pipe','pipe','ignore']})
    calls.push({args, child, kid:new Promise(ok => child.stdout.once('data', data => ok(Number(String(data)))))})
    return child
  }, {runs:book})
  const client = start(), other = start()
  t.after(() => { for (const {child} of calls) child.kill() })
  const job = {...task, delivery:true}
  await client.dispatch(job)
  await other.dispatch({...job, id:randomUUID()})
  const kids = await Promise.all(calls.map(c => c.kid))
  const running = async () => (await processes()).map(p => p.pid).filter(pid => kids.includes(pid))
  assert.equal(book.rows.length, 2)
  for (const wrong of [randomUUID(), undefined]) assert.equal(client.stop(wrong), false)
  const over = new Promise(resolve => client.onSettled(resolve))
  assert.equal(client.stop(job.version), true)
  assert.equal(client.stop(job.version), false)
  assert.equal(client.busy, true)
  await over
  // Gemeldet wird das Ende erst, wenn auch der Befehl beendet ist. Der andere Ordner arbeitet weiter.
  assert.deepEqual(await running(), [kids[1]])
  assert.deepEqual([client.busy, client.endedVersion, client.endedFailure], [false, job.version, 'AGENT'])
  assert.equal(other.busy, true)
  assert.equal(book.rows.length, 1)
  client.acknowledgeEnd(job.version)
  const next = {...job, version:randomUUID(), reply:true}
  await client.dispatch(next)
  assert.deepEqual(calls[2].args.slice(-2), ['--resume', calls[0].args.at(-1)])
  assert.equal(client.stop(job.version), false)
  for (const [c, version] of [[client, next.version], [other, job.version]]) {
    const ended = new Promise(resolve => c.onSettled(resolve))
    assert.equal(c.stop(version), true)
    await ended
  }
  assert.equal(book.rows.length, 0)
})

test('Pinbase nennt die Zustellung, die enden soll, und ein beendeter Prozess bekommt keinen Auftrag', async () => {
  const stopped = [], bodies = []
  const client = {busy:true, stop:version => stopped.push(version)}
  const answer = body => async (_,options) => { bodies.push(JSON.parse(options.body)); return Response.json(body) }
  await receive(client, {...local}, token, answer({task:null, stop:task.version}))
  for (const stop of [true, null, 'x']) await receive(client, {...local}, token, answer({task:null, stop}))
  assert.deepEqual(stopped, [task.version])
  await receive({busy:false, offline:true, endedVersion:task.version, endedFailure:'AGENT', acknowledgeEnd(){}}, {...local}, token, answer({task:null, stop:task.version}))
  assert.deepEqual([bodies.at(-1).busy, bodies.at(-1).failed], [true, task.version])
})
