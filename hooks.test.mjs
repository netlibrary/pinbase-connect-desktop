import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { codexHooks, cronCadence, hookView, nextStart, readHooks, rruleCadence, shorten, tomlStrings } from './hooks.mjs'

const secret = 'sk-GEHEIM-4711'
const sign = value => createHash('sha256').update('test' + JSON.stringify(value)).digest('hex').slice(0, 32)

function profile(t) {
  const home = mkdtempSync(join(tmpdir(), 'pinbase-hooks-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const write = (path, text) => {
    const file = join(home, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text))
    return file
  }
  const place = { id: randomUUID(), projectId: randomUUID(), folder: join(home, 'projekt') }
  mkdirSync(place.folder)
  const env = { APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local') }
  const read = (more = {}) => readHooks({ home, env, sign, places: [place], codex: async () => [], ...more })
  /** Every file with its content, so that a new file next to a database counts as well */
  const all = () => readdirSync(home, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => join(f.parentPath, f.name)).sort().map(f => f + createHash('sha256').update(readFileSync(f)).digest('hex'))
  return { home, write, place, env, read, all }
}

test('Commands keep only program and script name', () => {
  for (const [command, expected] of [
    ['node "C:\\Users\\a b\\check.mjs" --key=' + secret, { program: 'node', file: 'check.mjs', more: true }],
    ['node check.mjs', { program: 'node', file: 'check.mjs', more: false }],
    ['TOKEN=' + secret + ' node ./x.js', { program: 'node', file: 'x.js', more: false }],
    ['& "C:\\Program Files\\nodejs\\node.exe" "C:\\h\\y.mjs"', { program: 'node', file: 'y.mjs', more: false }],
    ['curl -H "Authorization: Bearer ' + secret + '" https://x.test/a.sh', { program: 'curl', file: null, more: true }],
    ['bash -c "KEY=' + secret + ' node x.mjs"', { program: 'bash', file: null, more: true }],
    ['bash -c "echo \\"' + secret + '\\" ab/' + secret + '.sh"', { program: 'bash', file: null, more: true }],
    ["$env:API_KEY='abcd/" + secret + "' ; node x.mjs", { program: null, file: null, more: true }],
    ["$env:API_KEY='abcd/" + secret + "'\nnode x.mjs", { program: null, file: null, more: true }],
    ['(TOKEN=ab/' + secret + ' node x.mjs)', { program: null, file: null, more: true }],
    ['TOKEN=my\\ ' + secret + ' node x.mjs', { program: null, file: null, more: true }],
    ['TOKEN="a\\" ' + secret + ' " node x.mjs', { program: null, file: null, more: true }],
    ['TOKEN="offen ' + secret + ' node x.mjs', { program: null, file: null, more: true }],
    ['TOKEN+=ab/' + secret + ' node x', { program: null, file: null, more: true }],
    ['https://x.test/hook/' + secret, { program: null, file: null, more: false }],
    ['curl x.test/hook/' + secret + '.php', { program: 'curl', file: null, more: true }],
    ['node --key abc/' + secret + '.sh', { program: 'node', file: null, more: true }],
    ['sshpass -p ' + secret + '.pl x', { program: 'sshpass', file: null, more: true }],
    ['C:\\Users\\Max ' + secret + '\\hooks\\run.exe', { program: null, file: null, more: true }],
    ['C:/x/.exe', { program: null, file: null, more: false }],
    ['"$CLAUDE_PROJECT_DIR"/.claude/hooks/check.sh', { program: null, file: 'check.sh', more: false }],
    ['python3 "${CLAUDE_PROJECT_DIR}/hooks/a.py"', { program: 'python3', file: 'a.py', more: false }],
    ['powershell -NoProfile -File "C:\\h\\y.ps1" -Key ' + secret, { program: 'powershell', file: 'y.ps1', more: true }],
    ['cmd /c C:\\h\\y.cmd', { program: 'cmd', file: 'y.cmd', more: true }],
    ['cd "$CLAUDE_PROJECT_DIR" && node x.mjs', { program: 'node', file: 'x.mjs', more: false }],
    ['node --token=' + secret + '.js', { program: 'node', file: null, more: true }],
    ['$' + secret, { program: null, file: null, more: false }],
    ['"C:\\tools\\lint.cmd" ' + secret, { program: null, file: 'lint.cmd', more: true }],
    ...[
      'TOKEN=$(echo ' + secret + ' | base64) node x.mjs',
      'TOKEN="$(echo "a ' + secret + ' b")" node x.mjs',
      'TOKEN=${X:-a ' + secret + '} node x.mjs',
      'TOKEN=my ' + secret + ' node x.mjs',
      'TOKEN= ' + secret + ' node x.mjs',
      'K=1;curl api.test/' + secret,
      'K=1&&curl api.test/' + secret,
      'A=(x ' + secret + ' y) node x.js',
      'A=<(x ' + secret + ' ) node x.js',
      'cd $(x && ' + secret + ' y) && node x.js',
      '"' + secret + '" | node x.mjs',
      "'" + secret + "' | clip",
      '"' + secret + '.sh" | clip',
      'C:\\Users\\Dr.' + secret + ' Muster\\hooks\\run.exe',
      '%USERPROFILE%\\' + secret + ' Meier\\run.cmd',
      '~/' + secret + ' b/run.sh',
      '\\\\srv\\' + secret + ' b\\run.cmd',
      '$env:USERPROFILE\\' + secret + ' b\\x.ps1',
      'cmd /c "C:\\Kunden\\' + secret + '.js Projekt\\hooks\\run.cmd"',
      'cmd /c "C:\\tools\\check kunden\\' + secret + '.js"',
      'node C:\\Kunden\\' + secret + '.js Projekt\\hooks\\a.mjs',
      'C:\\Kunden\\' + secret + '.js Projekt\\run.exe',
      'if [ -n "$X" ]; then ' + secret + '; fi',
      '. ~/' + secret + '/env && node a.js',
    ].map(command => [command, { program: /^(?:cmd|node)/.exec(command)?.[0] ?? null, file: null, more: true }]),
    ...[
      ['cmd /c "C:\\Users\\Max Muster\\hooks\\a.cmd"', 'cmd', 'a.cmd'], ['cmd //c a.cmd', 'cmd', 'a.cmd'], ['cmd /c node a.js', 'cmd', 'a.js'],
      ['python3 "$(git rev-parse --show-toplevel)/.codex/hooks/a.py"', 'python3', 'a.py'], ['bash "${CLAUDE_PLUGIN_ROOT}/hooks/a.sh"', 'bash', 'a.sh'],
      ['"${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/a.sh"', null, 'a.sh'], ['py -3 "C:\\hooks\\a.py"', 'py', 'a.py'], ['python -X utf8 a.py', 'python', 'a.py'],
      ['uv run --script a.py', 'uv', 'a.py'], ['uv run python a.py', 'uv', 'a.py'], ['deno run -A a.ts', 'deno', 'a.ts'], ['bash -e a.sh', 'bash', 'a.sh'],
      ['powershell -exec bypass -file a.ps1', 'powershell', 'a.ps1'], ['node a.js; exit 0', 'node', 'a.js'], ['bash "a.sh"; true', 'bash', 'a.sh'],
      ['./a.sh&', null, 'a.sh'], ['/usr/bin/jq -r .x', 'jq', null], ['/usr/bin/env python3 a.py', 'python3', 'a.py'], ['/usr/bin/afplay /x/Glass.aiff', 'afplay', null],
      ['C:\\tools\\lint.cmd C:\\x', null, 'lint.cmd'],
    ].map(([command, program, file]) => [command, { program, file, more: shorten(command).more }]),
    ['K="a b" L=${HOME} M=$X node x.mjs', { program: 'node', file: 'x.mjs', more: false }],
    ['K=1 curl x.test/' + secret, { program: 'curl', file: null, more: true }],
    ['cd web && K=1 node x.mjs', { program: 'node', file: 'x.mjs', more: false }],
    ['cmd /c "hooks\\check.cmd kunden\\' + secret + '.js"', { program: 'cmd', file: 'check.cmd', more: true }],
    ['cmd /d /s /c "check kunden\\' + secret + '.js"', { program: 'cmd', file: null, more: true }],
    ['powershell "check kunden/' + secret + '.ps1"', { program: 'powershell', file: null, more: true }],
    ['bash "hooks/a.sh kunden/' + secret + '.sh"', { program: 'bash', file: null, more: true }],
    ['powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\h\\x.ps1"', { program: 'powershell', file: 'x.ps1', more: true }],
    ['node --experimental-loader ./' + secret + '.mjs hook.mjs', { program: 'node', file: null, more: true }],
    ['node "C:/Users/R&D #1/.pinbase/memory/pinbase-memory-hook.mjs"', { program: 'node', file: 'pinbase-memory-hook.mjs', more: false }],
    ['node "C:/Users/สมศักดิ์/a.mjs"', { program: 'node', file: 'a.mjs', more: false }],
    ['C:\\PROGRA~1\\nodejs\\node.exe C:\\werkzeuge\\check.mjs --fix', { program: 'node', file: 'check.mjs', more: true }],
    ['node "C:/PROGRA~2/MEINE~12.X/a.mjs"', { program: 'node', file: 'a.mjs', more: false }],
    ['~/PROGRA~1/a.sh', { program: null, file: 'a.sh', more: false }],
    ...['~' + secret, 'a~' + secret, 'a~1' + secret, '~1', 'a b~', 'a~~1'].map(part => ['node C:\\' + part + '\\a.mjs', { program: 'node', file: null, more: true }]),
    ['notify-send fertig', { program: 'notify-send', file: null, more: true }],
    ['/usr/bin/python3 a.py', { program: 'python3', file: 'a.py', more: false }],
    ['', { program: null, file: null, more: false }],
    [undefined, { program: null, file: null, more: false }],
  ]) {
    const result = shorten(command)
    assert.deepEqual(result, expected, String(command))
    assert.ok(!JSON.stringify(result).includes(secret))
  }
  // A hostile command must not hold up the app
  const start = performance.now()
  assert.deepEqual(shorten('X=' + '$abcdefgh'.repeat(40) + '( node a.js'), { program: null, file: null, more: true })
  shorten('A=1 '.repeat(100000))
  assert.ok(performance.now() - start < 200)
  assert.deepEqual(shorten('PATH=$HOME/.local/bin:$PATH node a.js'), { program: 'node', file: 'a.js', more: false })
  assert.deepEqual(shorten('curl', [secret]), { program: 'curl', file: null, more: true })
  assert.deepEqual(shorten('node x.mjs --k a/' + secret, []), { program: null, file: null, more: false })
  assert.deepEqual(shorten('node', ['a.mjs', secret]), { program: 'node', file: 'a.mjs', more: true })
  assert.deepEqual(shorten('C:\\Users\\Max Muster\\node.exe', ['C:\\Max Muster\\a.mjs']), { program: 'node', file: 'a.mjs', more: false })
})

test('Names that Pinbase does not take are left out, so that the list is not refused', () => {
  // The rule of the server for both fields
  const taken = ({ program, file }) => (program === null || /^[\w.-]{1,60}$/.test(program)) && (file === null || /^[\w.-]{1,80}\.[A-Za-z0-9]{1,5}$/.test(file))
  for (const name of ['mein lint.cmd', 'prüfen.cmd', 'lint (1).cmd', 'a+b@c.bat', 'x'.repeat(90) + '.cmd']) {
    const command = 'cmd /c "C:\\Meine Skripte\\' + name + '"'
    assert.deepEqual(shorten(command), { program: 'cmd', file: null, more: true }, name)
    for (const text of [command, 'C:\\Windows\\System32\\cmd.exe /d /c call "C:\\a b\\' + name + '" x', '"C:\\a b\\' + name + '"', 'node "C:\\a b\\' + name + '"'])
      assert.ok(taken(shorten(text)), text)
  }
  assert.deepEqual(shorten('cmd /c "C:\\Meine Skripte\\lint.cmd"'), { program: 'cmd', file: 'lint.cmd', more: true })
})

test('Schedules: simple rhythms are readable, everything else stays open', () => {
  for (const [rule, expected] of [
    ['FREQ=DAILY;BYHOUR=9', { every: 'day', time: '09:00' }],
    ['RRULE:FREQ=DAILY;INTERVAL=1;BYHOUR=9;BYMINUTE=30;BYSECOND=0', { every: 'day', time: '09:30' }],
    ['FREQ=WEEKLY;BYDAY=FR;BYHOUR=17;BYMINUTE=0', { every: 'week', days: [5], time: '17:00' }],
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=8', { every: 'day', time: '08:00' }],
    ['FREQ=HOURLY;INTERVAL=6', { every: 'hours', hours: 6 }],
    ['FREQ=DAILY;BYHOUR=9,15', { every: 'other' }],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYHOUR=9', { every: 'other' }],
    ['FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9', { every: 'other' }],
    ['FREQ=DAILY;BYHOUR=25', { every: 'other' }],
    ['Unsinn', { every: 'other' }],
  ]) assert.deepEqual(rruleCadence(rule), expected, rule)
  for (const [cron, expected] of [
    ['0 9 * * *', { every: 'day', time: '09:00' }],
    ['30 8 * * 1-5', { every: 'week', days: [1, 2, 3, 4, 5], time: '08:30' }],
    ['0 17 * * 5,7', { every: 'week', days: [0, 5], time: '17:00' }],
    ['0 * * * *', { every: 'hours', hours: 1 }],
    ['0 */6 * * *', { every: 'hours', hours: 6 }],
    ['*/5 * * * *', { every: 'other' }],
    ['0 9 1 * *', { every: 'other' }],
    ['0 9 * * FRI', { every: 'other' }],
    ['0 9 * *', { every: 'other' }],
  ]) assert.deepEqual(cronCadence(cron), expected, cron)
  const friday = new Date(2026, 11, 25, 10)
  assert.equal(nextStart({ every: 'day', time: '09:00' }, friday), new Date(2026, 11, 26, 9).toISOString())
  assert.equal(nextStart({ every: 'week', days: [5], time: '17:00' }, friday), new Date(2026, 11, 25, 17).toISOString())
  assert.equal(nextStart({ every: 'week', days: [5], time: '09:00' }, friday), new Date(2027, 0, 1, 9).toISOString())
  assert.equal(nextStart({ every: 'hours', hours: 6 }, friday), null)
})

test('TOML: long texts cannot pretend to be settings', () => {
  const keys = ['name', 'rrule']
  assert.deepEqual(tomlStrings('name = "A \\"B\\""\nprompt = """\nrrule = "falsch"\n"""\nrrule = \'richtig\' # x\n[x]\nname="y"', keys),
    { name: 'A "B"', rrule: 'richtig' })
  assert.deepEqual(tomlStrings('prompt = """kurz"""\nname = "n"', keys), { name: 'n' })
  assert.deepEqual(tomlStrings('name = "ok"\nprompt = """\nNutze \\"""doc\\"""\nname = "' + secret + '"\n"""\nrrule = "r"', keys), { name: 'ok', rrule: 'r' })
  assert.throws(() => tomlStrings('name = "offen', keys))
  assert.throws(() => tomlStrings('name = "a"\nname = "b"', keys))
})

test('Claude Code: user and project settings, nothing secret, no file touched', async t => {
  const p = profile(t)
  p.write('.claude/settings.json', '\uFEFF' + JSON.stringify({ env: { KEY: secret }, hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "C:/x/pinbase-memory-hook.mjs" --client=claude' }] }],
    PostToolUse: [
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'node check.mjs --token ' + secret }] },
      { matcher: 'Bash(' + secret + ')', hooks: [
        { type: 'http', url: 'https://x.test/' + secret, headers: { Authorization: secret } },
        { type: 'mcp_tool', server: secret, tool: secret },
        { type: 'prompt', prompt: secret }] }] } }))
  p.write('projekt/.claude/settings.local.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'fertig.cmd' }] }] } })
  const before = p.all()
  const report = await p.read()
  assert.deepEqual(p.all(), before)
  assert.ok(!JSON.stringify(report).includes('GEHEIM'))
  assert.ok(!JSON.stringify(report).includes(p.home.split(/[\\/]/).at(-1)))
  assert.deepEqual(report.tools, [{ tool: 'claude', off: false, unreadable: [], schedulesUnreadable: false }])
  assert.deepEqual(report.hooks.map(({ id, ...h }) => [h.event, h.matcher, h.kind, h.program, h.file, h.own, h.source, h.place, h.enabled, h.trust]), [
    ['UserPromptSubmit', null, 'command', 'node', 'pinbase-memory-hook.mjs', 'memory', 'user', null, true, null],
    ['PostToolUse', 'Bash', 'command', 'node', 'check.mjs', null, 'user', null, true, null],
    ['PostToolUse', '…', 'http', null, null, null, 'user', null, true, null],
    ['PostToolUse', '…', 'mcp_tool', null, null, null, 'user', null, true, null],
    ['PostToolUse', '…', 'prompt', null, null, null, 'user', null, true, null],
    ['Stop', null, 'command', null, 'fertig.cmd', null, 'local', p.place.id, true, null],
  ])
  assert.equal(new Set(report.hooks.map(h => h.id)).size, 6)
  assert.deepEqual((await p.read()).hooks, report.hooks)
})

test('Broken settings are unreadable, not empty', async t => {
  const p = profile(t)
  for (const text of ['{', '[]', '{"hooks":[]}', '{"hooks":{"Stop":{}}}', '{"hooks":{"Stop":[{}]}}', '{"hooks":{"Stop":[{"hooks":[1]}]}}', Buffer.from([0xff, 0xfe]).toString('latin1') + '{']) {
    p.write('.claude/settings.json', text)
    p.write('projekt/.claude/settings.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a.cmd' }] }] } })
    const { tools, hooks } = await p.read()
    assert.deepEqual(tools[0].unreadable, [{ source: 'user', place: null }], text)
    assert.equal(hooks.length, 1)
  }
  p.write('.claude/settings.json', { disableAllHooks: true })
  const { tools, hooks } = await p.read()
  assert.equal(tools[0].off, true)
  assert.equal(hooks[0].enabled, false)
})

test('Claude Code: the closest file decides whether the hooks of a project are off', async t => {
  const p = profile(t)
  const stop = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a.cmd' }] }] } }
  p.write('.claude/settings.json', stop)
  p.write('projekt/.claude/settings.json', stop)
  p.write('projekt/.claude/settings.local.json', { disableAllHooks: true })
  const enabled = async () => (await p.read()).hooks.map(h => [h.source, h.enabled])
  assert.deepEqual(await enabled(), [['user', true], ['project', false]])
  p.write('.claude/settings.json', { ...stop, disableAllHooks: true })
  p.write('projekt/.claude/settings.local.json', { disableAllHooks: false })
  assert.deepEqual(await enabled(), [['user', false], ['project', true]])
})

test('A computer without either app reports nothing, a failing Codex is unreadable', async t => {
  const p = profile(t)
  assert.deepEqual(await p.read(), { tools: [], hooks: [], schedules: [] })
  mkdirSync(join(p.home, '.codex'))
  const { tools } = await p.read({ codex: async () => { throw Error('codex_start') } })
  assert.deepEqual(tools, [{ tool: 'codex', off: false, unreadable: [{ source: 'user', place: null }], schedulesUnreadable: false }])
})

test('Codex: registered and allowed stay separate, the same hook in two folders counts once', () => {
  const place = { id: randomUUID(), folder: join(tmpdir(), 'Projekt') }
  const base = { handlerType: 'command', matcher: null, enabled: true, isManaged: false, currentHash: 'x', displayOrder: 0, timeoutSec: 600 }
  const user = { ...base, key: 'C:\\u\\hooks.json:pre_tool_use:0:0', eventName: 'preToolUse', source: 'user', sourcePath: join(tmpdir(), 'u', 'hooks.json'), command: 'node a.mjs ' + secret, trustStatus: 'untrusted' }
  const own = { ...base, key: 'p:stop:0:0', eventName: 'stop', source: 'project', sourcePath: join(place.folder, '.codex', 'hooks.json'), command: 'b.cmd', trustStatus: 'trusted', enabled: false }
  const tool = { ...base, handlerType: 'mcpTool', server: secret, tool: secret, key: 'm', eventName: 'postToolUse', source: 'mdm', sourcePath: 'C:\\x', trustStatus: 'managed' }
  const { hooks, unreadable } = codexHooks([
    { cwd: 'a', hooks: [user, own, tool], errors: [], warnings: [] },
    { cwd: 'b', hooks: [{ ...user, key: user.key.toLowerCase() }], errors: [{ path: join(place.folder, '.codex', 'hooks.json'), message: secret }], warnings: [secret] },
  ], [place], sign)
  assert.deepEqual(hooks.map(h => [h.event, h.kind, h.file, h.source, h.place, h.enabled, h.trust]), [
    ['PreToolUse', 'command', 'a.mjs', 'user', null, true, 'untrusted'],
    ['Stop', 'command', 'b.cmd', 'project', place.id, false, 'trusted'],
    ['PostToolUse', 'mcp_tool', null, 'managed', null, true, 'managed'],
  ])
  assert.deepEqual(unreadable, [{ source: 'project', place: place.id }])
  assert.ok(!JSON.stringify(hooks).includes(secret))
  const inner = { id: randomUUID(), folder: join(place.folder, 'web') }
  const nested = codexHooks([{ hooks: [{ ...own, sourcePath: join(inner.folder, '.codex', 'hooks.json') }], errors: [{ path: place.folder }], warnings: [] }], [place, inner], sign)
  assert.equal(nested.hooks[0].place, inner.id)
  assert.deepEqual(nested.unreadable, [{ source: 'project', place: place.id }])
  const failed = message => codexHooks([{ hooks: [], errors: [{ path: place.folder, message }], warnings: [] }], [place, inner], sign).unreadable
  assert.deepEqual(failed(join(tmpdir(), 'u', '.codex', 'config.toml') + ':1:1: invalid type'), [{ source: 'user', place: null }])
  assert.deepEqual(failed(join(inner.folder, '.codex', 'config.toml') + ':1:1: invalid type'), [{ source: 'project', place: inner.id }])
  const warned = warning => codexHooks([{ hooks: [], errors: [], warnings: [warning] }], [place, inner], sign).unreadable
  assert.deepEqual(warned('failed to parse hooks config ' + join(tmpdir(), 'u', 'hooks.json') + ': ' + secret), [{ source: 'user', place: null }])
  assert.deepEqual(warned('failed to parse hooks config ' + join(inner.folder, '.codex', 'hooks.json') + ': x'), [{ source: 'project', place: inner.id }])
  assert.deepEqual(warned('loading hooks from both hooks.json and config.toml'), [])
  // The home folder itself can be a connected place
  const atHome = codexHooks([{ hooks: [], errors: [{ path: place.folder, message: join(place.folder, '.codex', 'config.toml') + ':1:1: x' }], warnings: [] }], [place], sign, join(place.folder, '.codex'))
  assert.deepEqual(atHome.unreadable, [{ source: 'user', place: null }])
  assert.throws(() => codexHooks(undefined, [], sign))
  assert.throws(() => codexHooks([{ cwd: 'a' }], [], sign))
})

test('An entry changed by hand names its hook and shows what stands there now', async t => {
  const p = profile(t)
  const hook = randomUUID()
  p.write('.claude/settings.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node a.mjs' }, { type: 'command', command: 'node neu.mjs --x' }] }] } })
  mkdirSync(join(p.home, '.codex'))
  const asked = []
  const own = { managed: [], ownerOf: (...at) => (asked.push(at), at[3] ? { hook } : null) }
  const codex = async () => [{ errors: [], warnings: [], hooks: [{ key: 'C:\\x\\hooks.json:stop:2:1', eventName: 'stop', handlerType: 'command', matcher: null, command: 'node b.mjs', source: 'user', enabled: true, trustStatus: 'modified' }] }]
  const { hooks } = await p.read({ own, codex })
  assert.deepEqual(asked, [['claude', 'Stop', 0, 0, 'node a.mjs'], ['claude', 'Stop', 0, 1, 'node neu.mjs --x'], ['codex', 'Stop', 2, 1, 'node b.mjs']])
  assert.deepEqual(hooks.map(h => [h.file, h.more, h.hook]), [['a.mjs', false, null], ['neu.mjs', true, hook], ['b.mjs', false, hook]])
})

test('Schedules of both apps, with an open and a closed database', async t => {
  const p = profile(t)
  p.write('.codex/automations/a/automation.toml',
    'version = 1\nid = "a"\nkind = "heartbeat"\nname = "Morgens"\nprompt = "' + secret + '"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=9"\n')
  p.write('.codex/automations/b/automation.toml', 'id = "b"\nname = "Pause"\nstatus = "PAUSED"\nrrule = "FREQ=HOURLY;INTERVAL=2"\n')
  p.write('.codex/automations/c/automation.toml', 'kaputt')
  mkdirSync(join(p.home, '.codex', 'sqlite'))
  const file = join(p.home, '.codex', 'sqlite', 'codex.db')
  const db = new DatabaseSync(file)
  const next = Date.UTC(2026, 11, 26, 8), last = Date.UTC(2026, 11, 25, 8, 4)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE automations (id TEXT, prompt TEXT, next_run_at INTEGER, last_run_at INTEGER)')
  db.prepare('INSERT INTO automations VALUES (?,?,?,?)').run('a', secret, next, last)
  const old = p.write('roaming/Claude/claude-code-sessions/k/o/scheduled-tasks.json', { scheduledTasks: [] })
  assert.ok(old)
  await new Promise(r => setTimeout(r, 20))
  p.write('local/Claude-Data/x/claude-code-sessions/k/o/scheduled-tasks.json', { scheduledTasks: [
    { id: 'wochenrueckblick', enabled: true, cronExpression: '0 17 * * 5', filePath: 'C:/' + secret, lastRunAt: '2026-12-18T16:04:00.000Z' },
    { id: 'mikrosekunden', enabled: false, cronExpression: '0 17 * * 5', lastRunAt: 1.7e15 },
    { id: 'einmal-vorbei', enabled: true, fireAt: Date.UTC(2020, 0, 1) },
    { id: 'einmal', enabled: true, fireAt: Date.UTC(2030, 0, 1) }] })
  const now = new Date(2026, 11, 25, 10)
  const expected = [
    ['codex', 'Morgens', { every: 'day', time: '09:00' }, 'same', true, new Date(next).toISOString(), new Date(last).toISOString()],
    ['codex', 'Pause', { every: 'hours', hours: 2 }, 'new', false, null, null],
    ['claude', 'wochenrueckblick', { every: 'week', days: [5], time: '17:00' }, 'new', true, new Date(2026, 11, 25, 17).toISOString(), '2026-12-18T16:04:00.000Z'],
    ['claude', 'mikrosekunden', { every: 'week', days: [5], time: '17:00' }, 'new', false, null, null],
    ['claude', 'einmal', { every: 'once', at: '2030-01-01T00:00:00.000Z' }, 'new', true, '2030-01-01T00:00:00.000Z', null],
  ]
  const check = async () => {
    const report = await p.read({ now })
    assert.ok(!JSON.stringify(report).includes(secret))
    assert.deepEqual(report.schedules.map(({ id, ...s }) => [s.tool, s.name, s.cadence, s.chat, s.enabled, s.next, s.last]), expected)
    assert.equal(report.tools.find(x => x.tool === 'codex').schedulesUnreadable, true)
  }
  await check()
  db.close()
  const before = p.all()
  await check()
  assert.deepEqual(p.all(), before)
})

const token = 'a'.repeat(64)
function view(t, more = {}) {
  const p = profile(t)
  const file = join(p.home, 'hooks.json')
  const config = { anchor: randomUUID(), places: [p.place] }
  const sent = [], events = []
  const io = { now: 1e6, reads: 0, ok: true, report: { tools: [], hooks: [], schedules: [] } }
  const open = (pairing = token) => hookView(config, file, pairing, e => events.push(e), {
    now: () => io.now, env: p.env, home: p.home,
    read: async () => { io.reads++; return io.report },
    fetch: async (url, init) => { sent.push(JSON.parse(init.body).hooksReport); return { ok: io.ok, json: async () => ({ accepted: true }) } },
    ...more,
  })
  return { ...p, file, config, hooks: open(), open, sent, events, io }
}

test('Switched off, nothing is read and nothing is sent', async t => {
  const v = view(t)
  await v.hooks.load()
  await v.hooks.sync()
  assert.deepEqual([v.io.reads, v.sent, v.events], [0, [], [{ type: 'hooks', show: false, accept: false }]])
})

test('Switched on it reads once a minute, sends changes and stops when switched off', async t => {
  const v = view(t)
  await v.hooks.load()
  await v.hooks.set({ show: true })
  await v.hooks.sync()
  await v.hooks.sync()
  assert.deepEqual([v.io.reads, v.sent.length], [1, 1])
  v.io.now += 60_000
  await v.hooks.sync()
  assert.deepEqual([v.io.reads, v.sent.length], [2, 1])
  v.io.now += 60_000
  v.io.report = { ...v.io.report, hooks: [1] }
  await v.hooks.sync()
  assert.equal(v.sent.length, 2)
  v.io.now += 180_000
  await v.hooks.sync()
  assert.equal(v.sent.length, 3)
  await v.hooks.set({ show: false })
  v.io.now += 180_000
  await v.hooks.sync()
  assert.equal(JSON.parse(readFileSync(v.file, 'utf8')).show, false)
  assert.deepEqual([v.io.reads, v.sent.length], [4, 3])
})

test('A list the server did not take is sent again', async t => {
  const v = view(t)
  await v.hooks.set({ show: true })
  v.io.ok = false
  await v.hooks.sync()
  v.io.ok = true
  v.io.now += 60_000
  await v.hooks.sync()
  await v.hooks.sync()
  assert.equal(v.sent.length, 2)
})

test('A list that got lost on the way goes out with the next heartbeat', async t => {
  let answer = () => { throw Error('offline') }
  let requests = 0
  const v = view(t, { fetch: async () => { requests++; return answer() } })
  await v.hooks.set({ show: true })
  await v.hooks.sync()
  answer = () => ({ ok: false, status: 502 })
  await v.hooks.sync()
  answer = () => Response.json({ accepted: true })
  await v.hooks.sync()
  assert.equal(requests, 3)
  await v.hooks.sync()
  assert.equal(requests, 3)
  // A list the server refuses is not repeated all the time.
  await v.hooks.set({ show: true })
  answer = () => ({ ok: false, status: 400 })
  await v.hooks.sync()
  await v.hooks.sync()
  assert.equal(requests, 4)
})

test('"Not me" stays off even if it cannot be saved, and says so only once it is', async t => {
  const v = view(t)
  await v.hooks.load()
  await v.hooks.set({ show: true, accept: true })
  const saved = readFileSync(v.file, 'utf8')
  v.events.length = 0
  // A folder in its place cannot be replaced.
  rmSync(v.file)
  mkdirSync(v.file)
  const answer = v.hooks.answer({ action: 'hookNotMe', id: randomUUID() })
  assert.deepEqual([v.hooks.show, v.hooks.accept], [true, false])
  await answer
  assert.deepEqual(v.events, [{ type: 'refuseError' }])
  // A failed click on the switch does not say so either.
  await assert.rejects(v.hooks.set({ show: true, accept: false }))
  v.hooks.offer([], false)
  await new Promise(ok => setTimeout(ok, 100))
  assert.deepEqual(v.events, [{ type: 'refuseError' }])
  assert.equal(v.hooks.accept, false)
  rmSync(v.file, { recursive: true })
  writeFileSync(v.file, saved)
  v.hooks.offer([], false)
  for (let i = 0; v.events.length < 2 && i < 100; i++) await new Promise(ok => setTimeout(ok, 10))
  assert.deepEqual(v.events.at(-1), { type: 'hooks', show: true, accept: false })
  assert.equal(JSON.parse(readFileSync(v.file, 'utf8')).accept, false)
  // A switch that is still being saved does not win over it.
  const on = v.hooks.set({ show: true, accept: true })
  await v.hooks.answer({ action: 'hookNotMe', id: randomUUID() })
  await on
  assert.equal(v.hooks.accept, false)
  assert.deepEqual(v.events.at(-1), { type: 'hooks', show: true, accept: false })
  assert.equal(JSON.parse(readFileSync(v.file, 'utf8')).accept, false)
})

test('Switches in use at the start are read later, not taken for off', async t => {
  const v = view(t)
  await v.hooks.load()
  await v.hooks.set({ show: true, accept: true })
  const saved = readFileSync(v.file, 'utf8')
  v.events.length = 0
  const { readFile } = fs
  const free = () => { fs.readFile = readFile; syncBuiltinESMExports() }
  t.after(free)
  fs.readFile = (file, ...rest) => (file === v.file ? Promise.reject(Object.assign(Error('busy'), { code: 'EBUSY' })) : readFile(file, ...rest))
  syncBuiltinESMExports()
  const again = v.open()
  await again.load()
  await again.ready()
  again.offer(undefined, false)
  await again.sync()
  assert.deepEqual([again.show, again.accept, v.events, v.sent], [undefined, undefined, [], []])
  // Saving now would lose the key behind all ids.
  await assert.rejects(again.set({ show: true, accept: false }))
  assert.equal(readFileSync(v.file, 'utf8'), saved)
  free()
  await again.ready()
  await again.ready()
  assert.deepEqual([again.show, again.accept, v.events], [true, true, [{ type: 'hooks', show: true, accept: true }]])
  await again.set({ show: true, accept: false })
  assert.equal(JSON.parse(readFileSync(v.file, 'utf8')).key, JSON.parse(saved).key)
  // Content that says nothing is no reason to wait.
  writeFileSync(v.file, '{')
  const fresh = v.open()
  await fresh.load()
  assert.deepEqual([fresh.show, fresh.accept], [false, false])
})

test('A new pairing needs its own yes, a restart keeps it', async t => {
  const v = view(t)
  await v.hooks.set({ show: true })
  const saved = readFileSync(v.file, 'utf8')
  assert.ok(!saved.includes(token))
  const again = v.open()
  await again.load()
  assert.equal(again.show, true)
  // The same computer connected once more keeps its anchor, but not its credential.
  const other = v.open('b'.repeat(64))
  await other.load()
  assert.equal(other.show, false)
})

test('Ids stay the same after a restart and cannot be rebuilt from the credential', async t => {
  const ids = []
  const v = view(t, { read: async ({ sign }) => { ids.push(sign(['x'])); return { tools: [], hooks: [], schedules: [] } } })
  await v.hooks.set({ show: true })
  await v.hooks.sync()
  const again = v.open()
  await again.load()
  await again.sync()
  assert.equal(ids[0], ids[1])
  assert.notEqual(ids[0], createHmac('sha256', token).update('["x"]').digest('hex').slice(0, 32))
})

test('A failing Codex is not started again every minute', async t => {
  let starts = 0
  const v = view(t, { read: ({ codex, places }) => codex(places).catch(() => ({ tools: [] })), list: async () => { starts++; throw Error('codex') } })
  await v.hooks.set({ show: true })
  for (let i = 0; i < 10; i++) { await v.hooks.sync(); v.io.now += 60_000 }
  assert.equal(starts, 2)
})

test('Switching off or quitting ends a reading at once and sends nothing', async t => {
  for (const end of [v => v.hooks.set({ show: false }), v => v.hooks.close()]) {
    const v = view(t, { read: ({ codex, places }) => codex(places), list: (_, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(Error('stopped')))) })
    await v.hooks.set({ show: true })
    const reading = v.hooks.sync()
    await end(v)
    await reading
    assert.deepEqual(v.sent, [])
  }
})
