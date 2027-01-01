import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import disk, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { listOf, partsOf } from './hook-guard.mjs'
import { commandAllowed, groupsFor, hookOrders, noticeServer, pipeName, programPath } from './hook-orders.mjs'
import { keptHooks } from './hook-kept.mjs'
import { describe, hookView, shorten } from './hooks.mjs'

const windows = { skip: process.platform !== 'win32' && 'Windows only' }
const node = process.execPath

function folder(t) {
  const home = mkdtempSync(join(tmpdir(), 'pinbase-orders-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  return home
}

const root = process.env.SystemRoot ?? ''

test('Only commands that no shell can read in another way are allowed', () => {
  for (const command of ['node C:\\werkzeuge\\check.mjs', 'node "C:\\a b\\c.mjs" --x', '"C:\\Program Files (x86)\\x\\y.exe" a', 'node a.mjs ü ß', 'node Ä.mjs é ñ', 'node 検査.mjs 한글', 'node a.mjs 😀', 'x'.repeat(1000)])
    assert.ok(commandAllowed(command), command)
  for (const command of ['', '  ', 'x'.repeat(1001), 'a\nb', 'a\tb', 'a\u200bb', 'a\u2028b', 'a $b', 'a %B%', 'a !b', 'a ^b', 'a {b}', 'a `b', 'a | b', 'a & b', 'a ; b', 'a < b',
    'a > b', "a 'b'", 'a ~b', 'a "b', 'a ""', 'a "b\\" c', 'a (b)', 'a "|"', 'a "b;c"', null, 5,
    't.cmd "a\u201d ; echo INJECTED ; echo \u201cb"', 't.cmd "a&whoami"',
    ...['\u0009', '\u00a0', '\u2003', '\u3000', '\u3164', '\u115f', '\u2800', '\ufe0f', '\u034f', '\ufeff'].flatMap(c => [`node a${c}b`, `node "a${c}b"`, `node a.mjs${c}`])])
    assert.ok(!commandAllowed(command), JSON.stringify(command))
})

const definition = (more = {}) => ({ recipe: 'command', moments: ['activity'], filter: 'any', command: 'node C:\\w\\check.mjs', ...more })

test('Both apps get their own events, filters and forms', windows, async t => {
  const home = folder(t)
  mkdirSync(join(home, 'a b'))
  writeFileSync(join(home, 'a b', 'lint.cmd'), '')
  const env = { ...process.env, SystemRoot: root, PATH: 'relative;' + join(home, 'a b') + ';' + join(node, '..') }
  const io = { env, home, short: async () => '' }
  const of = async (tool, more) => (await groupsFor(tool, definition(more), io)).map(({ event, group: { matcher, hooks: [h] } }) => [event, matcher, h])
  assert.deepEqual(await of('claude'), [['PostToolUse', undefined, { type: 'command', command: node, args: ['C:\\w\\check.mjs'], timeout: 60 }]])
  assert.deepEqual(await of('claude', { moments: ['before'], filter: 'command', command: 'lint "a b" -x.y' }),
    [['PreToolUse', 'Bash|PowerShell', { type: 'command', shell: 'powershell', timeout: 60,
      command: `${root}\\System32\\cmd.exe --% /d /c "set NoDefaultCurrentDirectoryInExePath=1&"${join(home, 'a b', 'lint.cmd')}" "a b" "-x.y""` }]])
  // cmd itself looks for programs in the open project as well.
  for (const tool of ['claude', 'codex'])
    assert.equal((await groupsFor(tool, definition({ command: 'cmd /c lint' }), { ...io, env: { ...env, PATH: join(root, 'System32') } }))[0].group.hooks[0].command,
      `${root}\\System32\\cmd.exe --% /d /c "set NoDefaultCurrentDirectoryInExePath=1&"${root}\\System32\\cmd.exe" /c lint"`)
  // A path that a shell reads in another way cannot be started safely.
  for (const name of ['a&b', 'a%b', 'a^b', 'a!b']) {
    mkdirSync(join(home, name))
    writeFileSync(join(home, name, 'x.cmd'), '')
    for (const tool of ['claude', 'codex']) await assert.rejects(groupsFor(tool, definition({ command: 'x' }), { ...io, env: { ...env, PATH: join(home, name) } }), /program/, name)
  }
  assert.deepEqual((await of('codex', { moments: ['before'], filter: 'edit' }))[0].slice(0, 2), ['PreToolUse', 'apply_patch'])
  assert.deepEqual((await of('claude', { moments: ['activity'], filter: 'edit' }))[0].slice(0, 2), ['PostToolUse', 'Edit|Write|NotebookEdit'])
  assert.deepEqual((await of('codex', { moments: ['permission'] }))[0].slice(0, 2), ['PermissionRequest', undefined])
  for (const [moment, event] of [['start', 'SessionStart'], ['prompt', 'UserPromptSubmit'], ['done', 'Stop']])
    for (const tool of ['claude', 'codex']) assert.deepEqual((await of(tool, { moments: [moment] }))[0].slice(0, 2), [event, undefined])
  const notify = { recipe: 'notify', moments: ['permission', 'done'], command: null }
  const js = (tool, moment, remote = '') => `process.env.PINBASE_CHAT||${remote}require('net').connect('//./pipe/${pipeName(home)}').on('error',()=>{}).end('${tool} ${moment}')`
  assert.deepEqual(await of('claude', notify), [
    ['Notification', 'permission_prompt', { type: 'command', command: node, args: ['-e', js('claude', 'permission')], timeout: 5 }],
    ['Stop', undefined, { type: 'command', command: node, args: ['-e', js('claude', 'done')], timeout: 5 }]])
  const codex = await of('codex', notify)
  assert.deepEqual(codex.map(c => c.slice(0, 2)), [['PermissionRequest', undefined], ['Stop', undefined]])
  assert.ok(codex[0][2].command.endsWith(` -e "${js('codex', 'permission', 'process.env.PINBASE_REMOTE||')}"`))
  assert.ok(codex[1][2].command.endsWith(` -e "${js('codex', 'done')}"`))
  assert.match(codex[1][2].command, /^[A-Z]:\\/i)
  for (const word of ['gibt-es-nicht', '.\\lint.cmd', 'sub\\lint', 'check.mjs', '\\\\srv\\x\\a.exe', 'C:lint.cmd', join(home, 'a b')])
    await assert.rejects(programPath(word, env), /program/, word)
  assert.equal(await programPath(join(home, 'a b', 'lint').replaceAll('\\', '/'), env), join(home, 'a b', 'lint.cmd'))
})

test('Pinbase names the program and the script of its own line with a short path', windows, async t => {
  const home = folder(t)
  // Windows may add the short name on its own. Not every drive does.
  for (const name of ['Program Files', 'PROGRA~1']) {
    mkdirSync(join(home, name), { recursive: true })
    writeFileSync(join(home, name, 'node.exe'), '')
  }
  const long = join(home, 'Program Files', 'node.exe'), short = join(home, 'PROGRA~1', 'node.exe')
  const io = { env: { ...process.env, PATH: join(home, 'Program Files') }, home, node: long, short: async () => short }
  const line = async more => (await groupsFor('codex', definition(more), io))[0].group.hooks[0].command
  const own = await line({ command: 'node C:\\werkzeuge\\neu.mjs' })
  assert.equal(own, short + ' C:\\werkzeuge\\neu.mjs')
  assert.deepEqual(shorten(own), { program: 'node', file: 'neu.mjs', more: false })
  const [{ group: { hooks: [claude] } }] = await groupsFor('claude', definition({ command: 'node C:\\werkzeuge\\neu.mjs' }), io)
  assert.deepEqual(shorten(claude.command, claude.args), shorten(own))
  // Only the Node.js that comes with Pinbase Desktop lies where every program can change it. Its check protects it as well.
  const included = join(home, 'Pinbase', 'Node', 'node.exe')
  for (const [node, more] of [[long, 0], [included, 1]]) for (const tool of ['claude', 'codex']) {
    const [{ group: { hooks: [check] } }] = await groupsFor(tool, { recipe: 'protect', moments: ['before'], filter: 'edit', command: null, rules: ['.env'] }, { ...io, node, file: join(home, 'own-hooks.json'), lang: 'de' }, randomUUID())
    const { rules, also } = partsOf(check)
    assert.deepEqual([rules, also.length], [['.env'], 2 + more])
    if (more) assert.ok(also[2].endsWith('/pinbase/node/node.exe'), also[2])
    assert.deepEqual(listOf(check), ['.env'])
  }
  const notify = await line({ recipe: 'notify', moments: ['permission', 'done'], command: null })
  assert.ok(notify.startsWith(short + ' -e "'))
  assert.deepEqual(shorten(notify), { program: 'node', file: null, more: true })
})

const shells = [
  ['cmd', join(root, 'System32', 'cmd.exe'), line => ['/d', '/c', line], true],
  ['PowerShell 5', join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), line => ['-NoProfile', '-NonInteractive', '-Command', line]],
  ['pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', line => ['-NoProfile', '-NonInteractive', '-Command', line]],
]

/** What npm writes for a tool. It calls node without a path. */
const shim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.mjs" %*
`.replaceAll('\n', '\r\n')

test('A batch file never finds a program that lies in the open project', { ...windows, timeout: 120000 }, async t => {
  const home = folder(t)
  const project = join(home, 'projekt'), dir = join(home, "a b (x86) o'x")
  mkdirSync(project)
  mkdirSync(join(dir, 'node_modules', 'tool'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'tool', 'cli.mjs'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify([...process.argv.slice(2),s]));process.exitCode=2})")
  writeFileSync(join(dir, 'tool.cmd'), shim)
  writeFileSync(join(dir, 'plain.bat'), '@echo off\r\nnode "%~dp0node_modules\\tool\\cli.mjs" %*\r\nexit /b %errorlevel%\r\n')
  // Claude Code sets the variable for its own processes. Here nothing but the written line may help.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:NoDefaultCurrentDirectoryInExePath|PATH)$/i.test(k)))
  env.PATH = dir + ';' + process.env.PATH
  const words = '"a b" "(x86)" -foo.bar --x=y "a,b" @x #x /? C:\\x\\ "C:\\a b"\\ ü'
  const expected = ['a b', '(x86)', '-foo.bar', '--x=y', 'a,b', '@x', '#x', '/?', 'C:\\x\\', 'C:\\a b\\', 'ü', 'input']
  const plant = [
    () => { for (const name of ['node.cmd', 'node.bat', 'tool.cmd', 'plain.bat', 'cmd.bat']) writeFileSync(join(project, name), '@echo PLANTED\r\n@exit /b 9\r\n') },
    () => { for (const name of ['node.exe', 'node.com', 'tool.exe']) copyFileSync(join(root, 'System32', 'whoami.exe'), join(project, name)) }
  ]
  for (const put of plant) {
    put()
    for (const [name, exe, args, raw] of shells) {
      if (!existsSync(exe)) continue
      for (const tool of ['claude', 'codex'])
        for (const program of ['tool', 'plain', 'cmd /c tool']) {
          const [{ group: { hooks: [h] } }] = await groupsFor(tool, definition({ command: program + ' ' + words }), { env, home })
          // Both apps add their own lines behind the command in PowerShell, so that a 2 stays a 2.
          const result = spawnSync(exe, args(raw ? `"${h.command}"` : h.command + '\n; if (-not $?) { if ($LASTEXITCODE -eq 2) { exit 2 } }'),
            { cwd: project, env, input: 'input', windowsHide: true, windowsVerbatimArguments: raw, encoding: 'utf8', timeout: 30000 })
          const at = [name, tool, program, h.command, result.stdout, result.stderr].join(' | ')
          assert.deepEqual(result.stdout.trim().split(/\r?\n/).map(line => { try { return JSON.parse(line) } catch { return line } }), [expected], at)
          assert.equal(result.status, 2, at)
        }
    }
  }
})

test('Written lines run the real program in every shell, also beside a planted node', { ...windows, timeout: 120000 }, async t => {
  const home = folder(t)
  const project = join(home, 'projekt'), out = join(home, 'out.txt'), planted = join(home, 'planted.txt'), dir = join(home, 'a b (x86)')
  mkdirSync(project)
  mkdirSync(dir)
  for (const name of ['node.cmd', 'node.bat', 'cmd.cmd', 'cmd.bat', 'lint.cmd']) writeFileSync(join(project, name), `@echo ${name}>>"${planted}"\r\n`)
  const script = join(home, 'args.mjs')
  writeFileSync(script, "import{appendFileSync as a}from'node:fs';a(process.argv[2],JSON.stringify(process.argv.slice(3))+'\\n')")
  writeFileSync(join(dir, 'lint.cmd'), `@echo off\r\nnode "${script}" "${out}" %*\r\n`)
  const env = { ...process.env, PATH: dir + ';' + process.env.PATH }
  delete env.NoDefaultCurrentDirectoryInExePath
  delete env.PINBASE_REMOTE
  delete env.PINBASE_CHAT
  const words = '"a b" "(x86)" -foo.bar --x=y a,b @x #x C:\\x\\ "C:\\a b"\\ ü'
  const expected = ['a b', '(x86)', '-foo.bar', '--x=y', 'a,b', '@x', '#x', 'C:\\x\\', 'C:\\a b\\', 'ü']
  const run = async (name, line) => {
    const [, exe, args, raw] = shells.find(s => s[0] === name)
    const options = { cwd: project, env, windowsHide: true, windowsVerbatimArguments: raw, encoding: 'utf8', timeout: 30000 }
    // Codex starts cmd with the whole line in quotes.
    const result = spawnSync(exe, args(raw ? `"${line}"` : line), options)
    assert.equal(result.status, 0, name + ' ' + line + ' ' + result.stderr)
  }
  const said = () => {
    const text = existsSync(out) ? readFileSync(out, 'utf8').trim() : ''
    rmSync(out, { force: true })
    return text
  }
  const heard = []
  const server = noticeServer(e => heard.push(e.tool + ' ' + e.moment), { name: pipeName(home), now: () => heard.length * 1e6 })
  t.after(() => server.close())
  await once(server, 'listening')
  for (const [name, exe] of shells) {
    if (!existsSync(exe)) {
      t.diagnostic(name + ' is not installed')
      continue
    }
    // With and without a short name for paths with spaces
    for (const short of [undefined, async () => '']) {
      const io = { env, home, ...(short ? { short } : {}) }
      const line = async (command, tool = 'codex') => (await groupsFor(tool, definition({ command }), io))[0].group.hooks[0].command
      await run(name, await line(`node ${script} ${out} ${words}`))
      assert.deepEqual(JSON.parse(said()), name === 'pwsh' ? expected.with(8, 'C:\\a b\\\\') : expected, name)
      for (const tool of name === 'cmd' ? ['codex'] : ['codex', 'claude']) {
        await run(name, await line('lint "a b" x', tool))
        assert.deepEqual(JSON.parse(said()), ['a b', 'x'], name)
      }
      const [asks, done] = await groupsFor('codex', { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null }, io)
      const before = heard.length
      const [, , args, raw] = shells.find(s => s[0] === name)
      const tell = async ({ group }, more = {}) => {
        const text = group.hooks[0].command
        const child = spawn(exe, args(raw ? `"${text}"` : text), { cwd: project, env: { ...env, ...more }, windowsHide: true, windowsVerbatimArguments: raw, stdio: 'ignore' })
        assert.equal((await once(child, 'exit'))[0], 0)
      }
      // The chat window tells the user itself.
      await tell(asks, { PINBASE_CHAT: '1' })
      await tell(done, { PINBASE_CHAT: '1' })
      // In Pinbase Remote nobody waits for a yes. The answer is still told.
      await tell(asks, { PINBASE_REMOTE: '1' })
      await tell(done, { PINBASE_REMOTE: '1' })
      await tell(asks)
      for (let i = 0; heard.length < before + 2 && i < 50; i++) await delay(20)
      assert.deepEqual(heard.slice(before), ['codex done', 'codex permission'], name)
    }
  }
  assert.ok(!existsSync(planted), existsSync(planted) ? readFileSync(planted, 'utf8') : '')
  // Claude Code starts a program without any shell.
  const [{ group: { hooks: [h] } }] = await groupsFor('claude', definition({ command: `node ${script} ${out} ${words}` }), { env, home })
  spawnSync(h.command, h.args, { cwd: project, windowsHide: true })
  assert.deepEqual(JSON.parse(said()), expected)
})

test('The pipe takes two words and nothing else', windows, async t => {
  const name = 'pinbase-test-' + randomUUID()
  const events = []
  let now = 0
  const server = noticeServer(e => events.push(e), { name, now: () => now })
  t.after(() => server.close())
  await once(server, 'listening')
  const send = async (text, end = true) => {
    const socket = connect('\\\\.\\pipe\\' + name)
    socket.on('error', () => {})
    const closed = once(socket, 'close')
    socket.resume()
    if (end) socket.end(text)
    else socket.write(text)
    await closed
    await delay(20)
  }
  for (const text of ['', 'claude', 'claude done\n', 'claude start', 'x claude done', 'Claude done', 'claude done'.repeat(9), 'x'.repeat(100000)]) await send(text)
  assert.deepEqual(events, [])
  const start = Date.now()
  await send('claude done', false)
  assert.ok(Date.now() - start >= 900 && Date.now() - start < 5000)
  assert.deepEqual(events, [])
  await send('claude done')
  await send('claude done')
  await send('codex permission')
  now = 2000
  await send('claude done')
  assert.deepEqual(events, [['claude', 'done'], ['codex', 'permission'], ['claude', 'done']].map(([tool, moment]) => ({ type: 'notice', tool, moment })))
  // A second instance finds the name taken and goes on without it.
  noticeServer(() => {}, { name })
  await delay(50)
})

test('Without a listener the message ends silently', windows, async t => {
  const home = folder(t)
  for (const { group: { hooks: [h] } } of await groupsFor('claude', { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null }, { env: process.env, home })) {
    const { status, stderr, stdout } = spawnSync(h.command, h.args, { input: 'x'.repeat(1e6), encoding: 'utf8', windowsHide: true })
    assert.deepEqual([status, stderr, stdout], [0, '', ''])
  }
})

// ---- Orders against a small server with the rules of Pinbase

/** Stands for the encryption of Windows, without its half second */
const seal = async (value, open) => (open ? Buffer.from(value, 'base64').toString() : Buffer.from(value).toString('base64'))
function desk(t, more = {}) {
  const home = folder(t)
  const files = { claude: join(home, 'c', 'settings.json'), codex: join(home, 'x', 'hooks.json') }
  mkdirSync(join(home, 'c'))
  mkdirSync(join(home, 'x'))
  const env = { CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x'), PATH: join(node, '..'), SystemRoot: root }
  const events = [], posts = []
  const server = { orders: [], online: true, status: 0 }
  const state = { accept: true, lists: 0, log: [] }
  const io = {
    env, home, file: join(home, 'own-hooks.json'), pairing: 'a', shorten, describe,
    kept: keptHooks({ file: join(home, 'kept-hooks.json'), protect: seal, now: () => state.now ?? Date.now() }), now: () => state.now ?? Date.now(),
    places: () => [],
    accept: () => state.accept,
    refuse: async () => { state.accept = false },
    refresh: async () => { state.lists++; state.log.push('list') },
    async post(m) {
      posts.push(m)
      state.log.push(m.step)
      await more.onPost?.(m, server)
      if (!server.online) throw Error('offline')
      if (server.status) throw Object.assign(Error('offline'), { status: server.status })
      const o = server.orders.find(x => x?.id === m.id)
      if (!o) return false
      if (m.step === 'begin') {
        if (o.state === 'waiting') Object.assign(o, { state: 'running', command: null })
        const ok = o.state === 'running'
        if (server.lose) { server.lose = false; throw Error('offline') }
        return ok
      }
      Object.assign(o, { state: 'closed', step: m.step, results: m.results, reason: m.reason })
      return true
    },
    ...more.io
  }
  let orders = hookOrders(e => events.push(e), io)
  const p = {
    home, files, env, events, posts, server, state, io,
    order(action, tools, extra = {}) {
      const o = { id: randomUUID(), hook: extra.hook ?? randomUUID(), action, state: 'waiting', tools, ...(action === 'set' ? { ...definition(), ...extra.def } : {}) }
      server.orders.push(o)
      return o
    },
    beat: (said = true) => orders.sync(structuredClone(server.orders.filter(o => o?.state !== 'closed')), said),
    ask: id => events.findLast(e => e.type === 'hook' && e.id === id),
    allow: (o, hash) => orders.handle({ action: 'hookAllow', id: o.id, hash: hash ?? p.ask(o.id).hash }),
    handle: m => orders.handle(m),
    read: tool => (existsSync(files[tool]) ? JSON.parse(readFileSync(files[tool], 'utf8')).hooks : null),
    write: (tool, hooks) => writeFileSync(files[tool], JSON.stringify({ hooks }, null, 2)),
    view: guarded => orders.view(guarded),
    record: () => JSON.parse(readFileSync(io.file, 'utf8')),
    async restart(changes = {}) {
      orders.close()
      Object.assign(io, changes)
      orders = hookOrders(e => events.push(e), io)
      await orders.load()
    },
    /** A confirmed hook in both apps */
    async managed(tools = ['claude', 'codex'], extra = {}) {
      const o = p.order('set', tools, extra)
      await p.beat()
      await p.allow(o)
      assert.equal(o.state, 'closed')
      assert.ok(o.results.every(r => r.ok), JSON.stringify(o.results))
      return o.hook
    },
    get busy() { return orders.busy }
  }
  return p
}
const states = async p => (await p.view()).managed.map(m => m.tools.map(t => t.tool + ' ' + t.state).join())
const foreign = command => ({ hooks: [{ type: 'command', command }] })

test('Nothing is written before a yes with the shown content', async t => {
  const p = desk(t)
  p.write('claude', { PostToolUse: [foreign('a')] })
  const before = readFileSync(p.files.claude, 'utf8')
  const o = p.order('set', ['claude', 'codex'])
  await p.beat()
  const ask = p.ask(o.id)
  assert.deepEqual([ask.state, ask.change, ask.stale, ask.name, ask.moments, ask.filter, ask.before], ['ask', false, false, 'check.mjs', ['activity'], 'any', null])
  assert.deepEqual(Object.keys(ask).sort(), ['action', 'always', 'before', 'change', 'dropped', 'everywhere', 'filter', 'foreign', 'forget', 'hash', 'id', 'local', 'moments', 'name', 'recipe', 'renews',
    'replaces', 'rules', 'stale', 'state', 'targets', 'type', 'unread'])
  assert.deepEqual([ask.foreign, ask.local], [false, false])
  assert.deepEqual(ask.targets.map(x => [x.tool, x.file, x.before, x.ok, x.reason]), [['claude', p.files.claude, null, null, null], ['codex', p.files.codex, null, null, null]])
  // The command, and the entry that only notes its start
  assert.ok(ask.targets.every(x => /^"?[A-Z]:\\[^\n]*node[^\n]* C:\\w\\check\.mjs\n"?[A-Z]:\\[^\n]*'pinbase run 1';[^\n]*$/i.test(x.after)))
  // Shown once, however many heartbeats follow
  await p.beat()
  assert.equal(p.events.length, 1)
  await p.allow(o, 'f'.repeat(64))
  assert.equal(p.ask(o.id).stale, true)
  assert.equal(readFileSync(p.files.claude, 'utf8'), before)
  // The file changed while the dialog was open
  p.write('claude', { PostToolUse: [foreign('a')], Stop: [] })
  const between = readFileSync(p.files.claude, 'utf8')
  await p.allow(o)
  assert.deepEqual([p.ask(o.id).state, p.ask(o.id).stale], ['ask', true])
  assert.equal(readFileSync(p.files.claude, 'utf8'), between)
  assert.equal(p.posts.length, 0)
  assert.ok(!existsSync(p.files.codex))
  await p.allow(o)
  assert.deepEqual(p.events.slice(-2).map(e => e.state), ['writing', 'done'])
  assert.deepEqual(p.ask(o.id).targets.map(x => x.ok), [true, true])
  assert.deepEqual(p.state.log, ['begin', 'list', 'done'])
  assert.deepEqual(o.results, [{ tool: 'claude', ok: true }, { tool: 'codex', ok: true }])
  assert.equal(p.read('claude').PostToolUse.length, 2)
  assert.deepEqual(p.read('claude').PostToolUse[0], foreign('a'))
  assert.equal(p.read('codex').PostToolUse.length, 1)
  assert.deepEqual(await states(p), ['claude on,codex on'])
  // A late answer of the server still names the order as waiting
  const count = p.events.length
  await p.handle({ action: 'hookAllow', id: o.id, hash: p.ask(o.id).hash })
  o.state = 'waiting'
  await p.beat()
  assert.equal(p.events.length, count)
  assert.deepEqual(readdirSync(p.home).sort(), ['c', 'own-hooks.json', 'x'])
})

test('Offline, withdrawn or switched off: nothing is written', async t => {
  const p = desk(t)
  const o = p.order('set', ['codex'])
  await p.beat()
  p.server.online = false
  await p.allow(o)
  assert.deepEqual([p.ask(o.id).state, p.ask(o.id).targets[0].reason], ['failed', 'failed'])
  assert.ok(!existsSync(p.files.codex))
  // It still waits in Pinbase, so it is asked again.
  p.server.online = true
  await p.beat()
  assert.equal(p.ask(o.id).state, 'ask')
  p.server.orders = []
  await p.allow(o)
  assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: o.id })
  const other = p.order('set', ['codex'])
  await p.beat()
  p.server.orders = []
  await p.beat()
  assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: other.id })
  const third = p.order('set', ['codex'])
  await p.beat()
  p.state.accept = false
  await p.allow(third)
  await p.beat(false)
  assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: third.id })
  assert.ok(!existsSync(p.files.codex) && !existsSync(p.io.file))
})

test('The start was taken but its answer was lost: reported, never written later', async t => {
  const p = desk(t)
  const o = p.order('set', ['codex'])
  await p.beat()
  p.server.lose = true
  await p.allow(o)
  assert.equal(o.state, 'running')
  await p.beat()
  assert.deepEqual(o.results, [{ tool: 'codex', ok: false, reason: 'interrupted' }])
  assert.ok(!existsSync(p.files.codex))
  // Without a dialog the same step is simply repeated.
  const hook = await p.managed(['codex'])
  const off = p.order('off', ['codex'], { hook })
  p.server.lose = true
  await p.beat()
  assert.equal(p.read('codex').PostToolUse[0].hooks.length, 2)
  await p.beat()
  assert.deepEqual(off.results, [{ tool: 'codex', ok: true }])
  assert.deepEqual(p.read('codex').PostToolUse, [{ hooks: [] }])
})

test('Off and on need no yes and keep the place in Codex', async t => {
  const p = desk(t)
  p.write('claude', { PostToolUse: [foreign('a')] })
  p.write('codex', { PostToolUse: [foreign('a')] })
  const hook = await p.managed()
  for (const tool of ['claude', 'codex']) p.write(tool, { PostToolUse: [...p.read(tool).PostToolUse, foreign('b')] })
  const on = { claude: p.read('claude'), codex: p.read('codex') }
  const asked = p.events.length
  p.order('off', ['claude', 'codex'], { hook })
  await p.beat()
  assert.deepEqual(p.read('claude').PostToolUse, [foreign('a'), foreign('b')])
  assert.deepEqual(p.read('codex').PostToolUse, [foreign('a'), { hooks: [] }, foreign('b')])
  assert.deepEqual(await states(p), ['claude off,codex off'])
  await p.restart()
  p.order('on', ['claude', 'codex'], { hook })
  await p.beat()
  assert.deepEqual(p.read('codex'), on.codex)
  assert.deepEqual(p.read('claude').PostToolUse, [foreign('a'), foreign('b'), on.claude.PostToolUse[1]])
  assert.deepEqual(await states(p), ['claude on,codex on'])
  assert.equal(p.events.length, asked)
  // Somebody else used the empty place
  p.order('off', ['codex'], { hook })
  await p.beat()
  p.write('codex', { PostToolUse: [foreign('a'), foreign('c'), foreign('b')] })
  const last = p.order('on', ['codex'], { hook })
  await p.beat()
  assert.ok(last.results[0].ok)
  assert.deepEqual(p.read('codex').PostToolUse.slice(0, 3), [foreign('a'), foreign('c'), foreign('b')])
  assert.equal(p.read('codex').PostToolUse.length, 4)
})

test('A change replaces only the own entry, a switched-off app stays off', async t => {
  const p = desk(t)
  p.write('codex', { PostToolUse: [foreign('a')], Stop: [foreign('s')] })
  const hook = await p.managed()
  p.order('off', ['claude'], { hook })
  await p.beat()
  // A null command keeps the one on this computer
  const move = p.order('set', ['claude', 'codex'], { hook, def: { moments: ['done'], command: null } })
  await p.beat()
  const ask = p.ask(move.id)
  assert.equal(ask.change, true)
  assert.deepEqual(ask.before, { moments: ['activity'], filter: 'any', rules: null })
  // Only the note names the moment.
  assert.ok(ask.targets.every(x => x.before.split('\n')[0] === x.after.split('\n')[0] && x.before !== x.after))
  assert.deepEqual(ask.targets.map(x => x.off), [true, false])
  await p.allow(move)
  assert.ok(move.results.every(r => r.ok))
  assert.deepEqual(p.read('codex').PostToolUse, [foreign('a')])
  assert.equal(p.read('codex').Stop.length, 2)
  assert.deepEqual(p.read('claude').PostToolUse, [])
  assert.equal(p.read('claude').Stop, undefined)
  const text = p.order('set', ['claude', 'codex'], { hook, def: { moments: ['done'], command: 'node C:\\w\\neu.mjs' } })
  await p.beat()
  await p.allow(text)
  assert.ok(p.read('codex').Stop[1].hooks[0].command.endsWith('neu.mjs'))
  p.order('on', ['claude'], { hook })
  await p.beat()
  assert.deepEqual(p.read('claude').Stop[0].hooks[0].args, ['C:\\w\\neu.mjs'])
  // The complete wanted set: Codex is no longer in it
  const less = p.order('set', ['claude'], { hook, def: { moments: ['done'], command: null } })
  await p.beat()
  assert.deepEqual(p.ask(less.id).targets.map(x => [x.tool, x.after === null]), [['claude', false], ['codex', true]])
  await p.allow(less)
  assert.deepEqual(p.read('codex').Stop, [foreign('s')])
  assert.deepEqual(await states(p), ['claude on'])
  // Unknown here: a kept command needs a hook that is already ours.
  const unknown = p.order('set', ['claude'], { def: { command: null } })
  await p.beat()
  assert.deepEqual(unknown.results, [{ tool: 'claude', ok: false, reason: 'failed' }])
})

test('Delete removes own entries and the empty place at the end', async t => {
  const p = desk(t)
  p.write('codex', { Stop: [foreign('s')] })
  const first = await p.managed(['claude', 'codex'], { def: { recipe: 'notify', moments: ['permission', 'done'], command: null } })
  assert.equal((await p.view()).managed[0].program, 'node')
  const second = await p.managed(['codex'], { def: { moments: ['done'] } })
  p.order('delete', ['claude', 'codex'], { hook: first })
  await p.beat()
  assert.deepEqual(p.read('claude'), { Notification: [], Stop: [] })
  assert.deepEqual(p.read('codex').PermissionRequest, [])
  assert.deepEqual(p.read('codex').Stop.map(g => g.hooks.length), [1, 0, 2])
  p.order('off', ['codex'], { hook: second })
  await p.beat()
  p.order('delete', ['codex'], { hook: second })
  await p.beat()
  assert.deepEqual(p.read('codex').Stop, [foreign('s'), { hooks: [] }])
  assert.deepEqual((await p.view()).managed, [])
  // The app is gone: there is nothing left to remove.
  const third = await p.managed(['codex'])
  rmSync(join(p.home, 'x'), { recursive: true })
  assert.deepEqual(await states(p), ['codex missing'])
  const gone = p.order('delete', ['codex'], { hook: third })
  await p.beat()
  assert.deepEqual(gone.results, [{ tool: 'codex', ok: true }])
  assert.ok(!existsSync(join(p.home, 'x')))
})

test('An entry changed by hand is never written, only forgotten', async t => {
  const p = desk(t)
  const hook = await p.managed()
  const hooks = p.read('codex')
  hooks.PostToolUse[0].hooks[0].timeout = 5
  p.write('codex', hooks)
  const text = readFileSync(p.files.codex, 'utf8')
  assert.deepEqual(await states(p), ['claude on,codex changed'])
  for (const action of ['off', 'on', 'set']) {
    const o = p.order(action, ['codex', ...(action === 'set' ? ['claude'] : [])], { hook })
    await p.beat()
    if (action === 'set') await p.allow(o)
    assert.deepEqual(o.results.find(r => r.tool === 'codex'), { tool: 'codex', ok: false, reason: 'edited' })
  }
  const o = p.order('delete', ['claude', 'codex'], { hook })
  await p.beat()
  assert.ok(o.results.every(r => r.ok))
  assert.equal(readFileSync(p.files.codex, 'utf8'), text)
  assert.deepEqual(p.read('claude').PostToolUse, [])
  assert.deepEqual((await p.view()).managed, [])
})

/** Own hook behind the handlers of a list in a file, as { hook, file } or null. The note of an own command is left out. */
const owners = async (p, tool, event = 'PostToolUse') => {
  const { ownerOf } = await p.view()
  return p.read(tool)[event].map((g, i) => g.hooks.map((h, j) => ownerOf(tool, event, i, j, h.command)).filter(o => !o?.note))
}

test('A set that fails in one app leaves the old entry there, and says so until a set works', async t => {
  const p = desk(t)
  p.write('codex', { PostToolUse: [foreign('a')] })
  const hook = await p.managed()
  const before = readFileSync(p.files.codex, 'utf8')
  const partly = async (tools, def) => {
    const text = readFileSync(p.files.codex, 'utf8')
    writeFileSync(p.files.codex, '{')
    const o = p.order('set', tools, { hook, def })
    await p.beat()
    if (p.ask(o.id)) await p.allow(o)
    writeFileSync(p.files.codex, text)
    assert.deepEqual(o.results.find(r => r.tool === 'codex'), { tool: 'codex', ok: false, reason: 'damaged' })
  }
  const neu = { moments: ['done'], command: 'node C:\\w\\neu.mjs' }
  await partly(['claude', 'codex'], neu)
  assert.deepEqual(await states(p), ['claude on,codex old'])
  assert.deepEqual([(await p.view()).managed[0].file, (await p.view()).managed[0].moments], ['neu.mjs', ['done']])
  assert.equal(readFileSync(p.files.codex, 'utf8'), before)
  await p.restart()
  assert.deepEqual(await states(p), ['claude on,codex old'])
  assert.deepEqual(await owners(p, 'codex'), [[null], [{ hook, program: 'node', file: 'check.mjs', more: false }]])
  // Off and on work on what is there and change nothing about its age.
  p.order('off', ['codex'], { hook })
  await p.beat()
  assert.deepEqual(p.read('codex').PostToolUse, [foreign('a'), { hooks: [] }])
  assert.deepEqual(await states(p), ['claude on,codex old'])
  p.order('on', ['codex'], { hook })
  await p.beat()
  assert.deepEqual(p.read('codex'), JSON.parse(before).hooks)
  assert.deepEqual(await states(p), ['claude on,codex old'])
  // A second one that fails there as well
  await partly(['claude', 'codex'], neu)
  assert.deepEqual(await states(p), ['claude on,codex old'])
  // The new command is known here. The question names the moment the old entry has.
  const again = p.order('set', ['claude', 'codex'], { hook, def: { ...neu, command: null } })
  await p.beat()
  assert.deepEqual(p.ask(again.id).before, { moments: ['activity'], filter: 'any', rules: null })
  assert.deepEqual(p.ask(again.id).targets.map(x => [x.before.includes('check.mjs'), x.after.includes('neu.mjs')]), [[false, true], [true, true]])
  await p.allow(again)
  assert.deepEqual(await states(p), ['claude on,codex on'])
  assert.deepEqual(p.read('codex').PostToolUse, [foreign('a')])
  assert.equal(p.read('codex').Stop.length, 1)
  // An app that should be left out but could not be changed. Delete removes the old entry too.
  await partly(['claude'], { ...neu, command: null })
  assert.deepEqual(await states(p), ['claude on,codex old'])
  p.order('delete', ['claude', 'codex'], { hook })
  await p.beat()
  assert.deepEqual(p.read('codex').Stop, [])
  assert.deepEqual((await p.view()).managed, [])
})

test('An app that is gone is missing, not changed by hand, and a set without it lets it go', async t => {
  const p = desk(t)
  const hook = await p.managed()
  const off = await p.managed(['claude', 'codex'], { def: { moments: ['done'] } })
  p.order('off', ['claude', 'codex'], { hook: off })
  await p.beat()
  for (const [tool, dir] of [['codex', 'x'], ['claude', 'c']]) {
    const other = tool === 'codex' ? 'claude' : 'codex'
    const set = (mine, others) => [`claude ${tool === 'claude' ? mine : others},codex ${tool === 'codex' ? mine : others}`]
    await fs.rename(join(p.home, dir), join(p.home, 'weg'))
    assert.deepEqual(await states(p), [...set('missing', 'on'), ...set('missing', 'off')])
    // Not even a set that wants it there turns that into an edit by hand.
    const again = p.order('set', ['claude', 'codex'], { hook })
    await p.beat()
    await p.allow(again)
    assert.deepEqual(again.results.map(r => [r.tool, r.reason ?? 'ok']).sort(), [[other, 'ok'], [tool, 'missing']].sort())
    assert.equal((await states(p))[0], set('missing', 'on')[0])
    await fs.rename(join(p.home, 'weg'), join(p.home, dir))
    assert.deepEqual(await states(p), [...set('old', 'on'), ...set('off', 'off')])
    const back = p.order('set', ['claude', 'codex'], { hook })
    await p.beat()
    await p.allow(back)
    assert.deepEqual(await states(p), ['claude on,codex on', 'claude off,codex off'])
  }
  // An entry that somebody took out of the file still counts as changed.
  p.write('codex', {})
  assert.equal((await states(p))[0], 'claude on,codex changed')
  rmSync(join(p.home, 'x'), { recursive: true })
  const less = p.order('set', ['claude'], { hook, def: { moments: ['start'], command: null } })
  await p.beat()
  await p.allow(less)
  assert.ok(less.results.every(r => r.ok))
  assert.equal((await states(p))[0], 'claude on')
  p.order('delete', ['claude', 'codex'], { hook: off })
  await p.beat()
  assert.deepEqual(await states(p), ['claude on'])
  assert.ok(!existsSync(join(p.home, 'x')))
})

test('A set that fails everywhere makes nothing old', async t => {
  const p = desk(t)
  const hook = await p.managed()
  const o = p.order('set', ['claude', 'codex'], { hook, def: { command: 'gibt-es-nicht x' } })
  await p.beat()
  assert.ok(o.results.every(r => !r.ok))
  assert.deepEqual(await states(p), ['claude on,codex on'])
})

test('An entry changed by hand keeps its owner only where its place is certain', async t => {
  for (const tool of ['claude', 'codex']) {
    const start = async () => {
      const p = desk(t)
      p.write(tool, { PostToolUse: [foreign('node a.mjs')] })
      const hook = await p.managed([tool])
      p.write(tool, { PostToolUse: [...p.read(tool).PostToolUse, foreign('node b.mjs')] })
      await p.view()
      // What it saw is saved in the queue.
      await p.beat()
      const [a, mine, b] = p.read(tool).PostToolUse
      /** Same place, another argument */
      const edited = structuredClone(mine)
      if (edited.hooks[0].args) edited.hooks[0].args.push('--neu')
      else edited.hooks[0].command += ' --neu'
      return { p, hook, a, mine, b, edited, put: list => p.write(tool, { PostToolUse: list }) }
    }
    const known = hook => ({ hook, program: 'node', file: 'check.mjs', more: false })
    let s = await start()
    assert.deepEqual(await owners(s.p, tool), [[null], [known(s.hook)], [null]])
    s.put([s.a, s.edited, s.b])
    // Right after a start as well: the change was made while the app was closed.
    await s.p.restart()
    assert.deepEqual(await states(s.p), [tool + ' changed'])
    assert.deepEqual(await owners(s.p, tool), [[null], [{ hook: s.hook }], [null]])
    // Once found it is followed, also over a restart.
    s.put([s.edited, s.b, foreign('node c.mjs')])
    await s.p.view()
    await s.p.beat()
    await s.p.restart()
    assert.deepEqual(await owners(s.p, tool), [[{ hook: s.hook }], [null], [null]])
    // A second handler beside it is not ours.
    s.put([{ ...s.edited, hooks: [...s.edited.hooks, ...s.b.hooks] }, s.b, foreign('node c.mjs')])
    assert.deepEqual(await owners(s.p, tool), [[null, null], [null], [null]])
    s.put([{ ...s.mine, hooks: [...s.b.hooks, ...s.mine.hooks] }, s.b, foreign('node c.mjs')])
    assert.deepEqual(await owners(s.p, tool), [[null, known(s.hook)], [null], [null]])
    assert.deepEqual(await states(s.p), [tool + ' changed'])
    // Only the filter was changed.
    s.put([{ ...s.mine, matcher: 'Bash' }, s.b, foreign('node c.mjs')])
    assert.deepEqual(await owners(s.p, tool), [[known(s.hook)], [null], [null]])
    // Set back by hand
    s.put([s.b, s.mine])
    assert.deepEqual(await states(s.p), [tool + ' on'])
    assert.deepEqual(await owners(s.p, tool), [[null], [known(s.hook)]])
    // After it was forgotten in Pinbase it belongs to nobody.
    s.put([s.b, s.edited])
    assert.deepEqual(await owners(s.p, tool), [[null], [{ hook: s.hook }]])
    s.p.order('delete', [tool], { hook: s.hook })
    await s.p.beat()
    assert.deepEqual(await owners(s.p, tool), [[null], [null, null]])

    // Removed: the next one moved to its place.
    for (const list of [x => [x.a, x.b], x => [x.a, x.b, foreign('node c.mjs')]]) {
      s = await start()
      s.put(list(s))
      assert.deepEqual(await states(s.p), [tool + ' changed'])
      assert.ok((await owners(s.p, tool)).flat().every(o => o === null))
    }
    // Moved and changed at the same time: the note in the same group still names its hook.
    s = await start()
    s.put([s.b, s.edited, s.a])
    assert.deepEqual(await owners(s.p, tool), [[null], [{ hook: s.hook }], [null]])
    s.put([s.b, { ...s.edited, hooks: s.edited.hooks.slice(0, 1) }, s.a])
    await s.p.restart()
    assert.ok((await owners(s.p, tool)).flat().every(o => o === null))

    // Two own hooks, both changed at the same time, and one that takes the place of the other
    s = await start()
    const other = await s.p.managed([tool], { def: { command: 'node C:\\w\\zwei.mjs' } })
    const [, , , two] = s.p.read(tool).PostToolUse
    s.put([s.a, s.edited, s.b, { ...two, matcher: 'Bash' }])
    assert.deepEqual((await owners(s.p, tool)).flat().map(o => o?.hook), [undefined, s.hook, undefined, other])
    s.put([s.a, two, s.b, foreign('node d.mjs')])
    assert.deepEqual((await owners(s.p, tool)).flat().map(o => o?.hook), [undefined, other, undefined, undefined])
  }
})

test('An entry that was seen to be gone leaves no place to a later one', async t => {
  const gone = {
    'empty list': (p, tool) => p.write(tool, { PostToolUse: [] }),
    'event removed': (p, tool) => p.write(tool, {}),
    'hooks removed': (p, tool) => writeFileSync(p.files[tool], '{}'),
    'no list': (p, tool) => p.write(tool, { PostToolUse: null }),
    'file deleted': (p, tool) => rmSync(p.files[tool]),
    'folder deleted': (p, tool) => rmSync(join(p.files[tool], '..'), { recursive: true })
  }
  for (const tool of ['claude', 'codex'])
    for (const [name, remove] of Object.entries(gone))
      for (const restart of [false, true]) {
        const at = [tool, name, restart].join(' ')
        const p = desk(t)
        await p.managed([tool])
        remove(p, tool)
        assert.deepEqual(await states(p), [tool + (name === 'folder deleted' ? ' missing' : ' changed')], at)
        if (restart) {
          // What it saw is saved in the queue.
          await p.beat()
          await p.restart()
        }
        mkdirSync(join(p.files[tool], '..'), { recursive: true })
        p.write(tool, { PostToolUse: [foreign('node other.mjs')] })
        assert.deepEqual(await owners(p, tool), [[null]], at)
        assert.deepEqual(await states(p), [tool + ' changed'], at)
      }
})

test('A file that cannot be read for a while does not cost an edited entry its owner', async t => {
  for (const tool of ['claude', 'codex']) {
    const p = desk(t)
    const hook = await p.managed([tool])
    const { PostToolUse: [mine] } = p.read(tool)
    writeFileSync(p.files[tool], '{')
    await p.view()
    await p.beat()
    await p.restart()
    await p.view()
    mine.hooks[0].timeout = 5
    p.write(tool, { PostToolUse: [mine] })
    assert.deepEqual(await owners(p, tool), [[{ hook }]])
  }
})

test('Reasons without a dialog when no app can take the hook, with one when some can', async t => {
  const p = desk(t)
  writeFileSync(p.files.claude, '{')
  rmSync(join(p.home, 'x'), { recursive: true })
  const none = p.order('set', ['claude', 'codex'])
  await p.beat()
  assert.equal(p.events.length, 0)
  assert.deepEqual(none.results, [{ tool: 'claude', ok: false, reason: 'damaged' }, { tool: 'codex', ok: false, reason: 'missing' }])
  assert.ok(!existsSync(join(p.home, 'x')))
  mkdirSync(join(p.home, 'x'))
  const some = p.order('set', ['claude', 'codex'])
  await p.beat()
  assert.deepEqual(p.ask(some.id).targets.map(x => [x.ok, x.reason]), [[false, 'damaged'], [null, null]])
  await p.allow(some)
  assert.equal(p.ask(some.id).state, 'failed')
  assert.deepEqual(some.results, [{ tool: 'claude', ok: false, reason: 'damaged' }, { tool: 'codex', ok: true }])
  assert.equal(readFileSync(p.files.claude, 'utf8'), '{')
  const twice = p.order('set', ['codex'])
  const program = p.order('set', ['codex'], { def: { command: 'gibt-es-nicht x' } })
  const bad = p.order('set', ['codex'], { def: { command: 'node a & b' } })
  await p.beat()
  assert.deepEqual([twice, program, bad].map(o => o.results[0].reason), ['exists', 'program', 'failed'])
  // Nonsense from the server is ignored and stops nothing.
  p.server.orders.push(null, { id: 'x' }, { ...bad, id: randomUUID(), state: 'waiting', tools: ['x'] })
  const fine = p.order('set', ['codex'], { def: { moments: ['start'] } })
  await p.beat()
  assert.equal(p.ask(fine.id).state, 'ask')
})

test('A file in use by another program is reported as locked', { ...windows, timeout: 30000 }, async t => {
  const p = desk(t)
  p.write('codex', {})
  const o = p.order('set', ['codex'])
  await p.beat()
  // Reading is allowed, replacing is not.
  const free = await hold(t, p.files.codex, 'Read')
  await p.allow(o)
  await free()
  assert.deepEqual(o.results, [{ tool: 'codex', ok: false, reason: 'locked' }])
  assert.deepEqual(p.read('codex'), {})
  assert.deepEqual(readdirSync(join(p.home, 'x')), ['hooks.json'])
  assert.deepEqual((await p.view()).managed, [])
})

/** Another program holds a file. share: None, Read … */
async function hold(t, file, share) {
  const child = spawn(shells[1][1], ['-NoProfile', '-NonInteractive', '-Command', `$f=[IO.File]::Open($env:LOCKED,'Open','Read','${share}');'open';[Console]::ReadLine()`],
    { env: { ...process.env, LOCKED: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  t.after(() => child.kill())
  await once(child.stdout, 'data')
  return async () => {
    child.stdin.end('\n')
    await once(child, 'exit')
  }
}

/** From the next time a file gets new content, `locked` runs before anybody reads it again. */
function afterRename(t, file, locked) {
  const { rename } = fs
  const restore = () => { fs.rename = rename; syncBuiltinESMExports() }
  fs.rename = async (from, to) => {
    await rename(from, to)
    if (to !== file) return
    restore()
    await locked()
  }
  syncBuiltinESMExports()
  t.after(restore)
}

test('A file that is in use right after the writing for a moment changes nothing', { ...windows, timeout: 30000 }, async t => {
  const p = desk(t)
  p.write('codex', {})
  const o = p.order('set', ['codex'])
  await p.beat()
  afterRename(t, p.files.codex, async () => {
    const free = await hold(t, p.files.codex, 'None')
    setTimeout(free, 300)
  })
  await p.allow(o)
  assert.equal(p.ask(o.id).state, 'done')
  assert.deepEqual(o.results, [{ tool: 'codex', ok: true }])
  assert.deepEqual(await states(p), ['codex on'])
  p.order('off', ['codex'], { hook: o.hook })
  await p.beat()
  assert.deepEqual(await states(p), ['codex off'])
})

test('A file that stays in use after the writing: nothing is claimed until it can be read', { ...windows, timeout: 60000 }, async t => {
  for (const restart of [false, true]) {
    const p = desk(t)
    p.write('codex', {})
    const o = p.order('set', ['claude', 'codex'])
    await p.beat()
    let free
    afterRename(t, p.files.codex, async () => { free = await hold(t, p.files.codex, 'None') })
    await p.allow(o)
    const lists = p.state.lists
    if (restart) await p.restart()
    const next = p.order('set', ['claude'], { def: { moments: ['start'] } })
    const direct = p.order('delete', ['claude'], { hook: o.hook })
    // Its yes belongs to a run before this one.
    const old = p.order('set', ['claude'], { def: { moments: ['prompt'] } })
    if (restart) old.state = 'running'
    else p.server.orders.pop()
    await p.beat()
    // Not done, not failed, and nothing else is started or reported.
    assert.equal(p.ask(o.id).state, 'writing')
    assert.equal(o.state, 'running')
    assert.equal(p.busy, false)
    assert.equal(p.ask(next.id), undefined)
    assert.equal(direct.state, 'waiting')
    assert.equal(p.state.lists, lists)
    await assert.rejects(p.view())
    p.server.orders = p.server.orders.filter(x => x !== direct)
    await free()
    await p.beat()
    assert.deepEqual(o.results, [{ tool: 'claude', ok: true }, { tool: 'codex', ok: true }])
    assert.deepEqual(await states(p), ['claude on,codex on'])
    assert.equal(p.record().pending, null)
    assert.deepEqual(old.results, restart ? [{ tool: 'claude', ok: false, reason: 'interrupted' }] : undefined)
    // The dialog of an earlier run is gone.
    assert.equal(p.ask(o.id).state, restart ? 'writing' : 'done')
    assert.equal(p.ask(next.id).state, 'ask')
    p.order('off', ['claude', 'codex'], { hook: o.hook })
    await p.beat()
    assert.deepEqual(await states(p), ['claude off,codex off'])
  }
})

test('A yes for another order waits as well while a file does not tell its state', { ...windows, timeout: 30000 }, async t => {
  const p = desk(t)
  p.write('codex', {})
  const [one, two] = [p.order('set', ['codex']), p.order('set', ['claude'])]
  await p.beat()
  let free
  afterRename(t, p.files.codex, async () => { free = await hold(t, p.files.codex, 'None') })
  await p.allow(one)
  await p.allow(two)
  assert.deepEqual([p.ask(two.id).state, p.ask(two.id).targets[0].reason, two.state], ['failed', 'locked', 'waiting'])
  assert.equal(p.read('claude'), null)
  await free()
  await p.beat()
  assert.equal(p.ask(one.id).state, 'done')
  assert.equal(p.ask(two.id).state, 'ask')
  await p.allow(two)
  assert.deepEqual(two.results, [{ tool: 'claude', ok: true }])
})

test('A record in use at the start is read later, never replaced by an empty one', { ...windows, timeout: 60000 }, async t => {
  const p = desk(t)
  const hook = await p.managed()
  p.server.online = false
  const no = p.order('set', ['codex'], { def: { moments: ['start'] } })
  p.server.online = true
  await p.beat()
  p.server.online = false
  await p.handle({ action: 'hookDeny', id: no.id })
  p.server.online = true
  const record = readFileSync(p.io.file, 'utf8')
  assert.equal(JSON.parse(record).outbox.length, 1)
  let free = await hold(t, p.io.file, 'None')
  await p.restart()
  const off = p.order('off', ['claude', 'codex'], { hook })
  const posts = p.posts.length
  await p.beat()
  // Nothing is said about the hooks, not even that there are none.
  await assert.rejects(p.view())
  assert.equal(p.posts.length, posts)
  assert.equal(off.state, 'waiting')
  await free()
  assert.equal(readFileSync(p.io.file, 'utf8'), record)
  await p.beat()
  assert.equal(no.reason, 'declined')
  assert.deepEqual(off.results, [{ tool: 'claude', ok: true }, { tool: 'codex', ok: true }])
  assert.deepEqual(await states(p), ['claude off,codex off'])
  // The same for a hook file, as long as it has to show how far the last writing came.
  p.order('on', ['claude', 'codex'], { hook })
  await p.beat()
  const { hooks } = p.record()
  const { tools, ...definition } = hooks[0]
  writeFileSync(p.io.file, JSON.stringify({ pairing: 'a', hooks: [], outbox: [],
    pending: { id: randomUUID(), hook, definition, tools: Object.entries(tools).map(([tool, next]) => ({ tool, next, reason: null })) } }))
  free = await hold(t, p.files.codex, 'None')
  await p.restart()
  await assert.rejects(p.view())
  await free()
  await p.beat()
  assert.deepEqual(await states(p), ['claude on,codex on'])
})

test('A damaged record is kept beside the new one', async t => {
  for (const text of ['{"pairing":"a","hooks":[{"hoo', 'null', '{"pairing":"a","hooks":{},"outbox":[]}']) {
    const p = desk(t)
    writeFileSync(p.io.file, text)
    await p.restart()
    assert.deepEqual((await p.view()).managed, [])
    // Kept once, however often the app starts before the next order
    for (let i = 0; i < 3; i++) {
      await p.restart()
      await delay(2)
    }
    await p.managed(['codex'])
    const kept = readdirSync(p.home).filter(name => /^own-hooks\.\d+\.damaged\.json$/.test(name))
    assert.deepEqual(kept.map(name => readFileSync(join(p.home, name), 'utf8')), [text])
  }
})

test('All waiting orders are shown, and one yes does not make the others stale', async t => {
  const p = desk(t)
  const orders = ['start', 'prompt', 'done'].map(m => p.order('set', ['claude'], { def: { moments: [m] } }))
  await p.beat()
  assert.deepEqual(p.events.map(e => e.id), orders.map(o => o.id))
  await p.allow(orders[1])
  assert.equal(p.ask(orders[0].id).stale, false)
  await p.allow(orders[0])
  await p.allow(orders[2])
  assert.ok(orders.every(o => o.results[0].ok))
  assert.ok(!p.events.some(e => e.stale))
  assert.deepEqual(Object.keys(p.read('claude')), ['UserPromptSubmit', 'SessionStart', 'Stop'])
})

test('A no is kept until Pinbase has it, "not me" also ends all other orders', async t => {
  const p = desk(t)
  const o = p.order('set', ['codex'])
  await p.beat()
  p.server.online = false
  await p.handle({ action: 'hookDeny', id: o.id })
  assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: o.id })
  assert.deepEqual(p.record().outbox, [{ id: o.id, step: 'declined', reason: 'declined' }])
  await p.restart()
  p.server.online = true
  await p.beat()
  assert.equal(o.reason, 'declined')
  assert.deepEqual(p.record().outbox, [])
  assert.equal(p.events.length, 2)
  const [a, b] = [p.order('set', ['codex']), p.order('set', ['claude'])]
  await p.beat()
  p.server.online = false
  await p.handle({ action: 'hookNotMe', id: a.id })
  assert.equal(p.state.accept, false)
  assert.deepEqual(p.events.slice(-2), [{ type: 'hookEnd', id: a.id }, { type: 'hookEnd', id: b.id }])
  p.server.online = true
  await p.beat(false)
  assert.equal(a.reason, 'not_me')
  // Any answer ends the entry, also one that says the order is gone.
  p.state.accept = true
  const c = p.order('set', ['codex'])
  await p.beat()
  p.server.orders = []
  await p.handle({ action: 'hookDeny', id: c.id })
  assert.deepEqual(p.record().outbox, [])
})

test('"Not me" also counts for an order that is no longer open', async t => {
  const p = desk(t)
  const o = p.order('set', ['codex'])
  await p.beat()
  p.server.orders = []
  void p.beat()
  await p.handle({ action: 'hookNotMe', id: o.id })
  assert.equal(p.state.accept, false)
  assert.deepEqual(p.posts, [{ id: o.id, step: 'declined', reason: 'not_me' }])
})

test('"Not me" does not wait for the queue, and nothing queued runs after it', async t => {
  let arrived, release
  const begun = new Promise(ok => { arrived = ok })
  const gate = new Promise(ok => { release = ok })
  const p = desk(t, { onPost: m => { if (m.id === slow?.id && m.step === 'begin') { arrived(); return gate } } })
  let slow
  const hook = await p.managed(['claude'])
  const other = await p.managed(['codex'])
  const strange = p.order('set', ['claude'], { def: { moments: ['start'] } })
  await p.beat()
  slow = p.order('off', ['claude'], { hook })
  const queued = [p.order('delete', ['codex'], { hook: other }), p.order('set', ['codex'], { def: { moments: ['prompt'] } })]
  const files = [p.files.claude, p.files.codex].map(f => readFileSync(f, 'utf8'))
  void p.beat()
  await begun
  const more = p.order('off', ['codex'], { hook: other })
  void p.beat()
  const yes = p.allow(strange)
  const answer = p.handle({ action: 'hookNotMe', id: strange.id })
  // At once, while the queue still waits for the server
  assert.equal(p.state.accept, false)
  assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: strange.id })
  // Turned on again before the queue goes on: that is no yes for what was in it.
  p.state.accept = true
  release()
  await yes
  await answer
  await p.beat()
  assert.deepEqual([p.files.claude, p.files.codex].map(f => readFileSync(f, 'utf8')), files)
  assert.deepEqual(slow.results, [{ tool: 'claude', ok: false, reason: 'interrupted' }])
  assert.ok([...queued, more].every(o => o.state === 'waiting' && !p.ask(o.id)))
  assert.deepEqual([strange.state, strange.reason], ['closed', 'not_me'])
  assert.ok(!p.posts.some(m => [...queued, more].some(o => o.id === m.id)))
})

test('"Not me" also ends an order whose start was lost on the way', async t => {
  const p = desk(t)
  const hook = await p.managed(['codex'])
  const strange = p.order('set', ['claude'])
  const off = p.order('off', ['codex'], { hook })
  p.server.lose = true
  const text = readFileSync(p.files.codex, 'utf8')
  await p.beat()
  assert.equal(off.state, 'running')
  await p.handle({ action: 'hookNotMe', id: strange.id })
  assert.deepEqual([strange.reason, off.results], ['not_me', [{ tool: 'codex', ok: false, reason: 'interrupted' }]])
  p.state.accept = true
  await p.beat()
  assert.equal(readFileSync(p.files.codex, 'utf8'), text)
})

test('A lost result is sent again and never written twice', async t => {
  let fail = 1
  const p = desk(t, { onPost: m => { if (m.step === 'done' && fail-- > 0) throw Error('offline') } })
  const o = p.order('set', ['codex'])
  await p.beat()
  await p.allow(o)
  assert.equal(o.state, 'running')
  const text = readFileSync(p.files.codex, 'utf8')
  await p.restart()
  await p.beat()
  assert.deepEqual(o.results, [{ tool: 'codex', ok: true }])
  assert.equal(readFileSync(p.files.codex, 'utf8'), text)
})

test('A crash while writing: what is in the files counts, the rest is reported', async t => {
  const p = desk(t)
  const hook = await p.managed()
  const o = p.order('set', ['claude', 'codex'], { hook, def: { command: 'node C:\\w\\neu.mjs' } })
  await p.beat()
  const before = { claude: readFileSync(p.files.claude, 'utf8'), codex: readFileSync(p.files.codex, 'utf8') }
  // Before each save the record still is what a crash up to there would leave.
  const { file } = p.io
  const left = []
  Object.defineProperty(p.io, 'file', { configurable: true, get: () => (left.push(readFileSync(file, 'utf8')), file) })
  await p.allow(o)
  Object.defineProperty(p.io, 'file', { value: file })
  writeFileSync(file, left.find(text => JSON.parse(text).pending))
  writeFileSync(p.files.codex, before.codex)
  Object.assign(o, { state: 'running', results: undefined })
  await p.restart()
  await p.beat()
  assert.deepEqual(o.results, [{ tool: 'claude', ok: true }, { tool: 'codex', ok: false, reason: 'interrupted' }])
  assert.equal(readFileSync(p.files.codex, 'utf8'), before.codex)
  assert.deepEqual(await states(p), ['claude on,codex old'])
  assert.equal(p.record().pending, null)
})

test('Only orders that were running at the first heartbeat after a start count as interrupted', async t => {
  let during
  const p = desk(t, { onPost: async m => { if (m.step === 'done' && !during) during = p.beat() } })
  const old = p.order('set', ['codex'])
  old.state = 'running'
  await p.beat()
  assert.deepEqual(old.results, [{ tool: 'codex', ok: false, reason: 'interrupted' }])
  // A heartbeat that arrives while an order is being written
  during = undefined
  const hook = p.order('set', ['claude'], { def: { moments: ['done'] } })
  await p.beat()
  const writing = p.allow(hook)
  const beat = p.beat()
  await writing
  await beat
  await during
  assert.deepEqual(hook.results, [{ tool: 'claude', ok: true }])
  assert.equal(p.busy, false)
  // Not ours and not from an earlier run
  const strange = p.order('set', ['claude'])
  strange.state = 'running'
  await p.beat()
  assert.equal(strange.results, undefined)
})

test('Another pairing does not own the hooks of the last one', async t => {
  const p = desk(t)
  const hook = await p.managed()
  const text = readFileSync(p.files.codex, 'utf8')
  await p.restart({ pairing: 'b' })
  const { managed, ownerOf } = await p.view()
  assert.deepEqual(managed, [])
  assert.equal(ownerOf('codex', 'PostToolUse', 0, p.read('codex').PostToolUse[0].hooks[0].command), null)
  for (const action of ['off', 'on', 'delete']) {
    const o = p.order(action, ['codex'], { hook })
    await p.beat()
    assert.deepEqual(o.results, [{ tool: 'codex', ok: false, reason: 'failed' }])
  }
  assert.equal(readFileSync(p.files.codex, 'utf8'), text)
})

test('The record cannot be written: no hook is written either', async t => {
  const p = desk(t)
  const o = p.order('set', ['claude', 'codex'])
  await p.beat()
  mkdirSync(p.io.file)
  await p.allow(o)
  assert.ok(o.results.every(r => r.reason === 'failed'))
  assert.ok(!existsSync(p.files.claude) && !existsSync(p.files.codex))
})

// ---- Protection hooks

const guard = (rules = ['.env', '*.key'], more = {}) => ({ recipe: 'protect', moments: ['before'], filter: 'edit', command: null, rules, ...more })
const stop = (rules = ['git push'], more = {}) => ({ recipe: 'block', moments: ['before'], filter: 'command', command: null, rules, ...more })
/** What the entries in a hook file do with a change of a file: the exit codes of all of them */
function runEntries(p, tool, path) {
  const cwd = join(p.home, 'projekt')
  mkdirSync(cwd, { recursive: true })
  const env = { ...process.env, USERPROFILE: p.home, HOME: p.home, SystemRoot: root }
  const input = JSON.stringify(tool === 'claude' ? { tool_name: 'Write', cwd, tool_input: { file_path: join(cwd, path), content: 'x' } }
    : { tool_name: 'apply_patch', cwd, tool_input: { command: `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch` } })
  return (p.read(tool).PreToolUse ?? []).flatMap(g => g.hooks).map(h => (h.args
    ? spawnSync(h.command, h.args, { cwd, env, input, windowsHide: true })
    : spawnSync(join(root, 'System32', 'cmd.exe'), ['/d', '/c', `"${h.command}"`], { cwd, env, input, windowsHide: true, windowsVerbatimArguments: true })).status)
}

test('A protection hook is written after a yes, with its list and the real check', windows, async t => {
  const p = desk(t)
  const o = p.order('set', ['claude', 'codex'], { def: guard() })
  await p.beat()
  const ask = p.ask(o.id)
  assert.deepEqual([ask.action, ask.recipe, ask.name, ask.rules, ask.before, ask.always, ask.everywhere, ask.replaces, ask.renews, ask.forget],
    ['set', 'protect', null, ['.env', '*.key'], null, ['own-hooks.json', 'hook-runs'], [], false, false, false])
  assert.deepEqual([p.read('claude'), p.read('codex')], [null, null])
  await p.allow(o)
  for (const tool of ['claude', 'codex']) {
    const [{ matcher, hooks }] = p.read(tool).PreToolUse
    assert.deepEqual([matcher, hooks.length, hooks[0].timeout], [tool === 'claude' ? 'Edit|Write|NotebookEdit' : 'apply_patch', 1, 10])
    // Under this name the record itself is protected as well.
    assert.deepEqual([runEntries(p, tool, '.ENV'), runEntries(p, tool, 'a.js'), runEntries(p, tool, '..\\own-hooks.json')], [[2], [0], [2]], tool)
  }
  const [m] = (await p.view(true)).managed
  assert.deepEqual([m.recipe, m.rules, m.version, m.program, m.file, m.more, m.tools], ['protect', ['.env', '*.key'], 1, 'node', null, true,
    [{ tool: 'claude', state: 'on', records: true }, { tool: 'codex', state: 'on', records: true }]])
  // An older server would refuse the whole list.
  assert.deepEqual((await p.view()).managed, [])

  const block = p.order('set', ['claude'], { def: stop() })
  await p.beat()
  assert.deepEqual([p.ask(block.id).recipe, p.ask(block.id).always], ['block', null])
  await p.allow(block)
  assert.equal(p.read('claude').PreToolUse[1].matcher, 'Bash|PowerShell')
})

test('Orders for protection hooks that do not fit are refused before any dialog', async t => {
  const p = desk(t)
  for (const def of [guard([]), guard(['**']), guard(null), guard(['.env'], { command: 'node a.mjs' }), guard(['.env'], { filter: 'any' }), guard(['.env'], { moments: ['activity'] }),
    guard(['.env'], { recipe: 'block' }), guard(['x'.repeat(9999)]), { ...definition(), rules: ['.env'] }]) {
    const o = p.order('set', ['claude'], { def })
    await p.beat()
    assert.deepEqual(o.results, [{ tool: 'claude', ok: false, reason: 'failed' }], JSON.stringify(def).slice(0, 200))
  }
  // Another kind of hook under the id of a protection hook would switch it off.
  const hook = await p.managed(['claude'], { def: guard() })
  const text = readFileSync(p.files.claude, 'utf8')
  const count = p.events.length
  for (const def of [definition(), stop(), { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null }]) {
    const o = p.order('set', ['claude'], { hook, def })
    await p.beat()
    assert.deepEqual(o.results, [{ tool: 'claude', ok: false, reason: 'failed' }])
  }
  assert.equal(p.events.length, count)
  assert.equal(readFileSync(p.files.claude, 'utf8'), text)
})

test('A line that cmd would cut is refused before the dialog, in that app only', windows, async t => {
  const home = folder(t)
  const at = length => 'C:\\' + 'x'.repeat(length) + '.exe'
  const make = length => groupsFor('codex', guard(), { env: process.env, home, file: join(home, 'own-hooks.json'), lang: 'de', node: at(length) }, randomUUID())
  const [{ group: { hooks: [h] } }] = await make(1)
  assert.equal((await make(8001 - h.command.length))[0].group.hooks[0].command.length, 8000)
  await assert.rejects(make(8002 - h.command.length), /failed/)
  const p = desk(t, { io: { node: at(8000) } })
  const o = p.order('set', ['claude', 'codex'], { def: guard() })
  await p.beat()
  assert.deepEqual(p.ask(o.id).targets.map(x => x.reason), [null, 'failed'])
  const alone = p.order('set', ['codex'], { def: stop() })
  await p.beat()
  assert.equal(p.ask(alone.id), undefined)
  assert.deepEqual(alone.results, [{ tool: 'codex', ok: false, reason: 'failed' }])
})

test('Switching off and deleting a protection hook need a yes here, switching on does not', async t => {
  const same = (p, before) => assert.deepEqual([p.read('claude'), p.read('codex')], before)
  for (const action of ['off', 'delete']) {
    const p = desk(t)
    const hook = await p.managed(undefined, { def: guard() })
    const before = [p.read('claude'), p.read('codex')]
    const send = async () => {
      const o = p.order(action, ['claude', 'codex'], { hook })
      await p.beat()
      return o
    }
    let o = await send()
    assert.deepEqual([p.ask(o.id).state, p.ask(o.id).action, p.ask(o.id).recipe, p.ask(o.id).rules, p.ask(o.id).forget, p.ask(o.id).always], ['ask', action, 'protect', ['.env', '*.key'], false, null])
    assert.deepEqual(p.ask(o.id).targets.map(x => [x.on, x.reason, !!x.before]), [[true, null, true], [true, null, true]])
    same(p, before)
    // A yes to something else
    await p.allow(o, 'f'.repeat(64))
    assert.equal(p.ask(o.id).stale, true)
    // Offline
    p.server.online = false
    await p.allow(o)
    assert.equal(p.ask(o.id).state, 'failed')
    p.server.online = true
    same(p, before)
    // Withdrawn
    await p.beat()
    p.server.orders = []
    await p.beat()
    assert.deepEqual(p.events.at(-1), { type: 'hookEnd', id: o.id })
    same(p, before)
    // The answer to the start was lost: not even a protection hook is weakened later.
    o = await send()
    p.server.lose = true
    await p.allow(o)
    await p.beat()
    assert.deepEqual(o.results.map(r => r.reason), ['interrupted', 'interrupted'])
    same(p, before)
    // It started in an earlier run
    o = await send()
    o.state = 'running'
    await p.restart()
    await p.beat()
    assert.deepEqual(o.results.map(r => r.reason), ['interrupted', 'interrupted'])
    // Waiting over a restart: asked again
    o = await send()
    await p.restart()
    await p.beat()
    same(p, before)
    // Declined
    await p.handle({ action: 'hookDeny', id: o.id })
    assert.equal(o.state, 'closed')
    same(p, before)
    o = await send()
    await p.allow(o)
    assert.deepEqual([o.results.every(r => r.ok), p.ask(o.id).state], [true, 'done'])
    assert.ok(![p.files.claude, p.files.codex].some(f => readFileSync(f, 'utf8').includes('pinbase protect')))
    if (action === 'delete') continue
    // Switching on brings back exactly what was confirmed.
    const count = p.events.length
    p.order('on', ['claude', 'codex'], { hook })
    await p.beat()
    assert.equal(p.events.length, count)
    same(p, before)
    // "Not me" changes nothing and stops accepting.
    o = await send()
    await p.handle({ action: 'hookNotMe', id: o.id })
    assert.deepEqual([o.reason, p.state.accept], ['not_me', false])
    same(p, before)
  }
  // The other kinds stay without a question.
  for (const def of [definition(), { recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null }]) {
    const p = desk(t)
    const hook = await p.managed(undefined, { def })
    const count = p.events.length
    for (const action of ['off', 'on', 'delete']) {
      const o = p.order(action, ['claude', 'codex'], { hook })
      await p.beat()
      assert.ok(o.results.every(r => r.ok))
    }
    assert.equal(p.events.length, count)
  }
})

test('A changed list shows both lists, the same list renews only the check', async t => {
  const p = desk(t)
  const hook = await p.managed(undefined, { def: guard() })
  const change = p.order('set', ['claude', 'codex'], { hook, def: guard(['.env', 'a/b.txt']) })
  await p.beat()
  assert.deepEqual([p.ask(change.id).change, p.ask(change.id).before.rules, p.ask(change.id).rules, p.ask(change.id).renews], [true, ['.env', '*.key'], ['.env', 'a/b.txt'], false])
  assert.ok(p.ask(change.id).targets.every(x => x.before !== x.after))
  await p.allow(change)
  assert.equal(p.read('claude').PreToolUse.length, 1)
  assert.deepEqual((await p.view(true)).managed[0].rules, ['.env', 'a/b.txt'])
  // The entry comes from an older Pinbase Desktop.
  const record = p.record()
  record.hooks[0].version = 0
  writeFileSync(p.io.file, JSON.stringify(record))
  await p.restart()
  assert.equal((await p.view(true)).managed[0].version, 0)
  const renew = p.order('set', ['claude', 'codex'], { hook, def: guard(['.env', 'a/b.txt']) })
  await p.beat()
  assert.equal(p.ask(renew.id).renews, true)
  await p.allow(renew)
  assert.equal((await p.view(true)).managed[0].version, 1)
})

test('A hook whose Node.js was removed counts as not up to date until it is saved again', async t => {
  const p = desk(t)
  const [former, present] = ['a', 'b'].map((name) => {
    mkdirSync(join(p.home, name))
    copyFileSync(node, join(p.home, name, 'node.exe'))
    return join(p.home, name, 'node.exe')
  })
  p.io.node = former
  const def = guard(['.env'])
  const hook = await p.managed(undefined, { def })
  const states = async () => (await p.view(true)).managed[0].tools.map(x => x.state)
  assert.deepEqual(await states(), ['on', 'on'])
  rmSync(former)
  p.io.node = present
  assert.deepEqual(await states(), ['old', 'old'])
  const again = p.order('set', ['claude', 'codex'], { hook, def })
  await p.beat()
  await p.allow(again)
  assert.deepEqual(await states(), ['on', 'on'])
  assert.ok(!JSON.stringify([p.read('claude'), p.read('codex')]).includes(JSON.stringify(former).slice(1, -1)))
})

test('After a change that worked in one app only, the question names the lists that are in the files', async t => {
  const p = desk(t)
  const hook = await p.managed(undefined, { def: guard(['.env', 'geheim/']) })
  const change = p.order('set', ['claude', 'codex'], { hook, def: guard(['.env', '*.key']) })
  await p.beat()
  const text = readFileSync(p.files.codex, 'utf8')
  writeFileSync(p.files.codex, '{')
  await p.allow(change)
  await p.allow(change)
  writeFileSync(p.files.codex, text)
  assert.deepEqual((await p.view(true)).managed[0].tools.map(x => x.state), ['on', 'old'])
  const ask = async (action, tools, def) => {
    const o = p.order(action, tools, { hook, def })
    await p.beat()
    return [o, p.ask(o.id)]
  }
  for (const action of ['off', 'delete'])
    for (const [tools, rules] of [[['codex'], ['.env', 'geheim/']], [['claude'], ['.env', '*.key']], [['claude', 'codex'], ['.env', '*.key', 'geheim/']]]) {
      if (action === 'delete' && tools.length < 2) continue
      const [o, shown] = await ask(action, tools)
      assert.deepEqual(shown.rules, rules, action + tools)
      await p.handle({ action: 'hookDeny', id: o.id })
    }
  // A new list takes something away in either app.
  let [o, shown] = await ask('set', ['claude', 'codex'], guard(['.env']))
  assert.deepEqual([shown.rules, shown.before.rules, shown.renews], [['.env'], ['.env', '*.key', 'geheim/'], false])
  await p.handle({ action: 'hookDeny', id: o.id })
  // An app that cannot be changed now keeps its list.
  writeFileSync(p.files.codex, '{')
  ;[o, shown] = await ask('off', ['claude', 'codex'])
  assert.deepEqual([shown.rules, shown.targets.map(x => x.reason)], [['.env', '*.key'], [null, 'damaged']])
  await p.allow(o)
  assert.deepEqual([p.ask(o.id).state, p.ask(o.id).rules], ['failed', ['.env', '*.key']])
  writeFileSync(p.files.codex, text)
  // Off in one app: only the list of the other one still stops the agent.
  ;[o, shown] = await ask('delete', ['claude', 'codex'])
  assert.deepEqual(shown.rules, ['.env', 'geheim/'])
  await p.allow(o)
  assert.deepEqual((await p.view(true)).managed, [])
})

test('After connecting again the old check is replaced, so switching off lets changes through', windows, async t => {
  for (const tool of ['claude', 'codex']) {
    const p = desk(t)
    const own = { matcher: 'x', hooks: [{ type: 'command', command: 'node own.mjs' }] }
    p.write(tool, { PreToolUse: [own] })
    await p.managed([tool], { def: guard() })
    await p.managed([tool], { def: stop() })
    // Disconnected and connected: the record of before counts no more, the entries still stop.
    await p.restart({ pairing: 'b' })
    assert.deepEqual((await p.view(true)).managed, [])
    // Somebody put a hook of their own next to it.
    const groups = p.read(tool).PreToolUse
    groups[1].hooks.push({ type: 'command', command: 'node beside.mjs' })
    p.write(tool, { PreToolUse: groups })
    const o = p.order('set', [tool], { def: guard(['.env']) })
    await p.beat()
    assert.deepEqual([p.ask(o.id).replaces, p.ask(o.id).change], [true, false])
    await p.allow(o)
    assert.ok(o.results[0].ok)
    const list = p.read(tool).PreToolUse
    const kinds = list.map(g => g.hooks.map(h => /pinbase (\w+)/.exec(JSON.stringify(h))?.[1] ?? h.command))
    assert.deepEqual(kinds, [['node own.mjs'], ['node beside.mjs'], ['block'], ['protect']])
    const off = p.order('off', [tool], { hook: o.hook })
    await p.beat()
    assert.equal(p.ask(off.id).replaces, false)
    await p.allow(off)
    p.write(tool, { PreToolUse: p.read(tool).PreToolUse.slice(2) })
    assert.ok(!runEntries(p, tool, '.env').includes(2) && !readFileSync(p.files[tool], 'utf8').includes('pinbase protect'), tool)
  }
})

test('Setting up again names every rule that goes with the old check, or says that its list cannot be read', async t => {
  for (const [first, second, next, dropped] of [
    [guard(['.env', '*.key', 'geheim/', 'grüße [a].txt', 'c:/kunden/']), guard(['.ENV', 'x.pem']), guard(['.env', '*.key']), ['geheim/', 'grüße [a].txt', 'c:/kunden/', 'x.pem']],
    [stop(['git push', 'rm', 'npm publish']), stop(['git push']), stop(['git push']), ['rm', 'npm publish']]
  ]) {
    const p = desk(t)
    await p.managed(['claude'], { def: first })
    await p.managed(['codex'], { def: second })
    // The other kind is a hook of its own and says nothing here.
    await p.managed(['claude'], { def: first.recipe === 'block' ? guard(['fremd']) : stop(['fremd']) })
    await p.restart({ pairing: 'b' })
    const text = readFileSync(p.files.codex, 'utf8')
    const ask = async (tools = ['claude', 'codex']) => {
      const o = p.order('set', tools, { def: next })
      await p.beat()
      const { change, before, rules, replaces, unread, dropped } = p.ask(o.id)
      assert.deepEqual([change, before, rules, replaces], [false, null, next.rules, true])
      return [o, unread, dropped]
    }
    const [o, ...shown] = await ask()
    assert.deepEqual(shown, [false, dropped])
    await p.handle({ action: 'hookDeny', id: o.id })

    // One of the two is no longer written the way Pinbase does it.
    writeFileSync(p.files.codex, text.replace("rules:['", "rules:[...'"))
    const [other, ...partly] = await ask()
    assert.deepEqual(partly, [true, dropped.filter(rule => rule !== 'x.pem')])
    await p.handle({ action: 'hookDeny', id: other.id })
    writeFileSync(p.files.codex, text)

    // An app that keeps its old check loses nothing.
    const claude = readFileSync(p.files.claude, 'utf8')
    writeFileSync(p.files.claude, '{')
    const [alone, ...kept] = await ask()
    assert.deepEqual(kept, [false, dropped.filter(rule => rule === 'x.pem')])
    writeFileSync(p.files.claude, claude)
    await p.handle({ action: 'hookDeny', id: alone.id })

    const [last] = await ask()
    await p.allow(last)
    assert.ok(last.results.every(r => r.ok))
    const change = p.order('set', ['claude', 'codex'], { hook: last.hook, def: { ...next, rules: [next.rules[0]] } })
    await p.beat()
    const now = p.ask(change.id)
    assert.deepEqual([now.change, now.replaces, now.unread, now.dropped], [true, false, false, []])
    await p.handle({ action: 'hookDeny', id: change.id })

    // Next to a known hook, too. Then the same list with a newer check is more than a renewal.
    const record = p.record()
    record.hooks[0].version = 0
    writeFileSync(p.io.file, JSON.stringify(record))
    p.write('codex', { PreToolUse: [...p.read('codex').PreToolUse, JSON.parse(text).hooks.PreToolUse[0]] })
    await p.restart()
    const renew = p.order('set', ['claude', 'codex'], { hook: last.hook, def: next })
    await p.beat()
    const both = p.ask(renew.id)
    assert.deepEqual([both.change, both.replaces, both.renews, both.dropped], [true, true, false, dropped.filter(rule => rule === 'x.pem')])
  }
})

test('A list that stops everything in a connected project says so by name', async t => {
  const p = desk(t)
  // A rule can only be so long. A real folder for tests may lie deeper than that.
  const at = resolve('/werk/pinbase')
  const { existsSync } = disk
  t.mock.method(disk, 'existsSync', path => path === join(at, '.git') || existsSync(path))
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  p.io.places = () => [at, join(at, 'packages', 'web'), resolve('/anders')].map(folder => ({ folder }))
  for (const [rules, names] of [[['.env'], []], [['packages/'], ['web']], [[at.replaceAll('\\', '/') + '/'], ['pinbase', 'web']], [['werk/'], []]]) {
    const o = p.order('set', ['claude'], { def: guard(rules) })
    await p.beat()
    assert.deepEqual(p.ask(o.id)?.everywhere, names, rules[0])
    await p.handle({ action: 'hookDeny', id: o.id })
  }
})

test('A protection hook changed by hand is only forgotten, and its entry stays', async t => {
  const p = desk(t)
  const hook = await p.managed(undefined, { def: guard() })
  const [group] = p.read('claude').PreToolUse
  group.hooks[0].timeout = 20
  p.write('claude', { PreToolUse: [group] })
  assert.deepEqual(await (async () => (await p.view(true)).managed[0].tools.map(x => x.state))(), ['changed', 'on'])
  const o = p.order('delete', ['claude', 'codex'], { hook })
  await p.beat()
  assert.deepEqual([p.ask(o.id).forget, p.ask(o.id).targets.map(x => x.forget)], [false, [true, false]])
  await p.allow(o)
  assert.deepEqual([p.read('claude').PreToolUse, p.read('codex').PreToolUse], [[group], []])
  assert.deepEqual((await p.view(true)).managed, [])
  // Only here
  const alone = await p.managed(['claude'], { def: stop() })
  p.write('claude', { PreToolUse: [] })
  const last = p.order('delete', ['claude'], { hook: alone })
  await p.beat()
  assert.equal(p.ask(last.id).forget, true)
  await p.allow(last)
  assert.deepEqual([last.results, (await p.view(true)).managed], [[{ tool: 'claude', ok: true }], []])
})

test('An own command and its note are one hook, whichever of both was changed by hand', async t => {
  for (const tool of ['claude', 'codex']) {
    const p = desk(t)
    const hook = await p.managed([tool])
    const [mine] = p.read(tool).PostToolUse
    const all = async () => {
      const { ownerOf } = await p.view(true)
      return p.read(tool).PostToolUse[0].hooks.map((h, i) => { const o = ownerOf(tool, 'PostToolUse', 0, i, h.command); return o && [o.hook === hook, o.note === true, o.file ?? null] })
    }
    const put = (...hooks) => p.write(tool, { PostToolUse: [{ ...mine, hooks }] })
    const [command, note] = mine.hooks
    const other = { type: 'command', command: 'node other.mjs' }
    assert.deepEqual([await states(p), await all()], [[tool + ' on'], [[true, false, 'check.mjs'], [true, true, null]]])
    put({ ...command, timeout: 5 }, note)
    assert.deepEqual([await states(p), await all()], [[tool + ' changed'], [[true, false, null], [true, true, null]]])
    put(command, { ...note, timeout: 9 })
    assert.deepEqual([await states(p), await all()], [[tool + ' changed'], [[true, false, 'check.mjs'], null]])
    put(other, command)
    assert.deepEqual(await all(), [null, [true, false, 'check.mjs']])
    put(command)
    assert.deepEqual([await states(p), await all()], [[tool + ' changed'], [[true, false, 'check.mjs']]])
  }
})

test('Own commands from before the journal say that they note nothing', async t => {
  const p = desk(t)
  const hook = await p.managed()
  const record = p.record()
  for (const use of Object.values(record.hooks[0].tools)) use.entries[0].group.hooks.length = 1
  delete record.hooks[0].rules
  delete record.hooks[0].version
  writeFileSync(p.io.file, JSON.stringify(record))
  for (const tool of ['claude', 'codex']) p.write(tool, { PostToolUse: [record.hooks[0].tools[tool].entries[0].group] })
  await p.restart()
  const [m] = (await p.view(true)).managed
  assert.deepEqual([m.rules, m.version, m.tools.map(x => [x.state, x.records])], [null, null, [['on', false], ['on', false]]])
  assert.ok(!('rules' in (await p.view()).managed[0]) && !('records' in (await p.view()).managed[0].tools[0]))
  // The next change adds the note.
  const o = p.order('set', ['claude', 'codex'], { hook, def: { moments: ['done'] } })
  await p.beat()
  await p.allow(o)
  assert.deepEqual((await p.view(true)).managed[0].tools.map(x => x.records), [true, true])
})

// ---- Together with the list

test('The list names own hooks, never a full command, and is fresh before the result', async t => {
  const home = folder(t)
  const env = { CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x'), PATH: join(node, '..'), SystemRoot: root, APPDATA: join(home, 'r'), LOCALAPPDATA: join(home, 'l') }
  mkdirSync(env.CLAUDE_CONFIG_DIR)
  mkdirSync(env.CODEX_HOME)
  const file = join(env.CODEX_HOME, 'hooks.json')
  writeFileSync(file, JSON.stringify({ hooks: { Stop: [foreign('node b.mjs')] } }))
  const list = async () => {
    const { hooks } = JSON.parse(readFileSync(file, 'utf8'))
    await gate
    return [{ cwd: env.CODEX_HOME, errors: [], warnings: [], hooks: Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((g, i) => g.hooks.map((h, j) => ({
      key: `${file}:${event.replace(/(?!^)[A-Z]/g, c => '_' + c).toLowerCase()}:${i}:${j}`, eventName: event[0].toLowerCase() + event.slice(1), handlerType: 'command', matcher: g.matcher ?? null,
      command: h.command, source: 'user', sourcePath: file, enabled: true, trustStatus: 'untrusted' })))) }]
  }
  let gate
  const secret = 'GEHEIM4711'
  const bodies = [], events = []
  const config = { anchor: randomUUID(), places: [{ id: randomUUID(), projectId: randomUUID(), folder: home }] }
  const open = (token = 'a'.repeat(64)) => hookView(config, join(home, 'hooks.json'), token, e => events.push(e), { env, home, list,
    fetch: async (_, { body }) => { bodies.push(JSON.parse(body)); return Response.json({ accepted: true }) } })
  let view = open()
  await view.load()
  await view.set({ show: true, accept: true })
  assert.deepEqual(events.at(-1), { type: 'hooks', show: true, accept: true })
  // An older server never sees the new fields.
  view.offer(undefined, true)
  await view.sync()
  assert.deepEqual(Object.keys(bodies[0].hooksReport).sort(), ['hooks', 'schedules', 'tools'])
  assert.ok(!('hook' in bodies[0].hooksReport.hooks[0]))
  const order = { id: randomUUID(), hook: randomUUID(), action: 'set', state: 'waiting', tools: ['claude', 'codex'], ...definition({ command: `node C:\\w\\check.mjs ${secret}`, moments: ['done'] }) }
  view.offer([order], true)
  while (!events.some(e => e.type === 'hook')) await delay(5)
  // A slow reading is under way when the yes comes.
  let release
  gate = new Promise(ok => { release = ok })
  await view.set({ show: true, accept: true })
  writeFileSync(join(env.CODEX_HOME, 'config.toml'), '')
  const reading = view.sync()
  const done = view.answer({ action: 'hookAllow', id: order.id, hash: events.findLast(e => e.type === 'hook').hash })
  while (!bodies.some(b => b.hookOrder?.step === 'begin')) await delay(5)
  await delay(50)
  assert.equal(view.busy, true)
  release()
  await reading
  await done
  assert.equal(view.busy, false)
  const at = bodies.findIndex(b => b.hookOrder?.step === 'done')
  assert.deepEqual(bodies[at].hookOrder, { id: order.id, step: 'done', results: [{ tool: 'claude', ok: true }, { tool: 'codex', ok: true }] })
  const { hooks, manage, managed } = bodies[at - 1].hooksReport
  assert.equal(manage, true)
  assert.deepEqual(managed, [{ hook: order.hook, recipe: 'command', moments: ['done'], filter: 'any', program: 'node', file: 'check.mjs', more: true,
    tools: [{ tool: 'claude', state: 'on' }, { tool: 'codex', state: 'on' }] }])
  assert.deepEqual(hooks.map(h => [h.tool, h.program, h.file, h.more, h.hook]), [['claude', 'node', 'check.mjs', true, order.hook],
    ['codex', 'node', 'b.mjs', false, null], ['codex', 'node', 'check.mjs', true, order.hook]])
  assert.ok(!JSON.stringify(bodies).includes(secret))
  assert.ok(!readFileSync(join(home, 'hooks.json'), 'utf8').includes(secret))
  // Taking orders needs the list and ends with it. A new pairing needs a new yes for both.
  await view.set({ show: false, accept: true })
  assert.deepEqual(events.at(-1), { type: 'hooks', show: false, accept: false })
  await view.set({ show: true, accept: true })
  view.close()
  view = open()
  await view.load()
  assert.deepEqual([view.show, view.accept], [true, true])
  view = open('b'.repeat(64))
  await view.load()
  assert.deepEqual([view.show, view.accept], [false, false])
})

test('What was open at "not me" stays refused after accepting is on again, later orders work', async t => {
  const home = folder(t)
  const env = { CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x'), PATH: join(node, '..'), SystemRoot: root }
  mkdirSync(env.CLAUDE_CONFIG_DIR)
  const file = join(env.CLAUDE_CONFIG_DIR, 'settings.json')
  const events = [], orders = []
  const config = { anchor: randomUUID(), places: [] }
  const open = () => hookView(config, join(home, 'hooks.json'), 'a'.repeat(64), e => events.push(e), { env, home, list: async () => [],
    fetch: async (_, { body }) => {
      const { hookOrder: m } = JSON.parse(body)
      const o = orders.find(x => x.id === m?.id)
      if (m?.step === 'begin') o.state = 'running'
      else if (m) Object.assign(o, { state: 'closed', ...m })
      return Response.json({ accepted: true })
    } })
  let view = open()
  await view.load()
  await view.set({ show: true, accept: true })
  const add = (action, extra = {}) => {
    const o = { id: randomUUID(), hook: randomUUID(), action, state: 'waiting', tools: ['claude'], ...(action === 'set' ? definition() : {}), ...extra }
    orders.push(o)
    return o
  }
  const settled = () => view.answer({ action: 'hookDeny', id: randomUUID() })
  /** What Pinbase answers to one heartbeat. Without orders wanted it closes the waiting ones. */
  const heartbeat = () => {
    const said = view.accept
    if (!said) for (const o of orders) if (o.state === 'waiting') Object.assign(o, { state: 'closed', reason: 'off' })
    const list = structuredClone(said ? orders.filter(o => o.state !== 'closed') : [])
    return () => (view.offer(list, said), settled())
  }
  const first = add('set')
  await heartbeat()()
  await view.answer({ action: 'hookAllow', id: first.id, hash: events.findLast(e => e.type === 'hook').hash })
  const text = readFileSync(file, 'utf8')
  assert.ok(text.includes('check.mjs'))
  const strange = add('set', { moments: ['done'] })
  await heartbeat()()
  // This computer has not heard of the second one at the click. The answer is still on its way.
  const gone = add('delete', { hook: first.hook })
  const late = heartbeat()
  await view.answer({ action: 'hookNotMe', id: strange.id })
  await view.set({ show: true, accept: true })
  assert.deepEqual(events.at(-1), { type: 'hooks', show: true, accept: true })
  await late()
  assert.equal(readFileSync(file, 'utf8'), text)
  // Offline until the next start
  view.close()
  view = open()
  await view.load()
  assert.deepEqual([view.show, view.accept, gone.state], [true, false, 'waiting'])
  await heartbeat()()
  assert.deepEqual([gone.state, gone.reason, strange.reason], ['closed', 'off', 'not_me'])
  assert.equal(readFileSync(file, 'utf8'), text)
  // From the next heartbeat on it takes orders again, without a restart.
  assert.equal(view.accept, true)
  const later = add('delete', { hook: first.hook })
  await heartbeat()()
  assert.deepEqual(later.results, [{ tool: 'claude', ok: true }])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).hooks.PostToolUse, [])
  view.close()
  view = open()
  await view.load()
  assert.equal(view.accept, true)
})
