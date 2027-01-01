import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { guardCode } from './hook-guard.mjs'
import { runsDir } from './hook-runs.mjs'
import { codexHooks, cronCadence, hookView, listCodex, nextStart, readHooks, rruleCadence, shorten, tomlStrings } from './hooks.mjs'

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
    ['node "C:/Users/R&D #1/.pinbase/agents/pinbase-agents-hook.mjs"', { program: 'node', file: 'pinbase-agents-hook.mjs', more: false }],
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
  const codex = async () => [{ cwd: join(p.home, '.codex'), errors: [], warnings: [], hooks: [{ key: 'C:\\x\\hooks.json:stop:2:1', eventName: 'stop', handlerType: 'command', matcher: null, command: 'node b.mjs', source: 'user', enabled: true, trustStatus: 'modified' }] }]
  const { hooks } = await p.read({ own, codex })
  assert.deepEqual(asked, [['claude', 'Stop', 0, 0, 'node a.mjs'], ['claude', 'Stop', 0, 1, 'node neu.mjs --x'], ['codex', 'Stop', 2, 1, 'node b.mjs']])
  assert.deepEqual(hooks.map(h => [h.file, h.more, h.hook]), [['a.mjs', false, null], ['neu.mjs', true, hook], ['b.mjs', false, hook]])
})

/** What the orders tell about own hooks, for a server that knows protection hooks */
const guarded = (more = {}) => ({ guarded: true, managed: [], ownerOf: () => null, runsIn: () => false, ...more })

test('Claude Code: a file it leaves out as a whole is told apart from one that cannot be read', async t => {
  const p = profile(t)
  const own = guarded()
  const skipped = async () => {
    const { tools: [claude] } = await p.read({ own })
    return [claude.skipped, claude.unreadable.length > 0]
  }
  const good = { type: 'command', command: 'a.cmd' }
  for (const [text, expected] of [
    ['{', [true, true]], ['{"hooks":{}} // x', [true, true]], ['', [false, true]], ['{}', [false, false]], ['{"hooks":[]}', [false, true]],
    [{ hooks: { PreToolUse: [{ matcher: 5, hooks: [good] }] } }, [true, false]],
    [{ hooks: { PermissionRequest: [{ hooks: [{ ...good, timeout: 0 }] }] } }, [true, false]],
    // In other lists only the entry itself is lost.
    [{ hooks: { Stop: [{ hooks: [{ ...good, timeout: 0 }] }] } }, [false, false]],
    [{ hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [good] }] } }, [false, false]]
  ]) {
    p.write('.claude/settings.json', text)
    assert.deepEqual(await skipped(), expected, JSON.stringify(text))
  }
  // A project cannot drop the file of the user.
  p.write('projekt/.claude/settings.json', '{')
  assert.deepEqual(await skipped(), [false, true])
  // An older server gets neither field.
  assert.deepEqual(Object.keys((await p.read()).tools[0]), ['tool', 'off', 'unreadable', 'schedulesUnreadable'])
})

test('Claude Code: projects that switch all hooks off are named', async t => {
  const p = profile(t)
  const offIn = async () => (await p.read({ own: guarded() })).tools[0].offIn
  p.write('.claude/settings.json', {})
  assert.deepEqual(await offIn(), [])
  p.write('projekt/.claude/settings.json', { disableAllHooks: true })
  assert.deepEqual(await offIn(), [p.place.id])
  p.write('projekt/.claude/settings.local.json', { disableAllHooks: false })
  assert.deepEqual(await offIn(), [])
  // Off for the user is not off in the project.
  p.write('.claude/settings.json', { disableAllHooks: true })
  rmSync(join(p.home, 'projekt', '.claude'), { recursive: true })
  const { tools: [claude] } = await p.read({ own: guarded() })
  assert.deepEqual([claude.off, claude.offIn], [true, []])
})

test('Codex: a dropped file and hooks that are switched off as a whole', () => {
  const place = { id: randomUUID(), folder: join(tmpdir(), 'Projekt') }
  const user = join(tmpdir(), 'u')
  const file = join(user, 'hooks.json')
  const own = guarded({ runsIn: tool => tool === 'codex' })
  const of = (entry, more = own) => {
    const { off, skipped, unreadable } = codexHooks([{ cwd: user, hooks: [], errors: [], warnings: [], ...entry }], [place], sign, user, more)
    return [off, skipped, unreadable.length > 0]
  }
  for (const verb of ['read', 'parse']) {
    assert.deepEqual(of({ warnings: [`failed to ${verb} hooks config ${file}: x`] }), [false, true, true])
    assert.deepEqual(of({ warnings: [`failed to ${verb} hooks config ${join(place.folder, '.codex', 'hooks.json')}: x`] }), [true, false, true])
  }
  // The other entries still run.
  assert.deepEqual(of({ warnings: [`invalid matcher "[" in ${file}: x`] }), [false, false, true])
  // It lists nothing although own entries are in the file.
  assert.deepEqual(of({}), [true, false, false])
  assert.deepEqual(of({}, guarded()), [false, false, false])
  // Without the answer for the user nothing is known.
  for (const entries of [[], [{ cwd: place.folder, hooks: [], errors: [], warnings: [] }]]) {
    const { off, offIn, unreadable } = codexHooks(entries, [place], sign, user, own)
    assert.deepEqual([off, offIn, unreadable], [false, [], [{ source: 'user', place: null }]])
  }
  const listed = { key: file + ':stop:0:0', eventName: 'stop', handlerType: 'command', matcher: null, command: 'node b.mjs', source: 'user', enabled: true, trustStatus: 'trusted' }
  assert.deepEqual(of({ hooks: [listed] }), [false, false, false])
})

test('Codex: projects that switch all hooks off are named, the only connected one as well', () => {
  const user = join(tmpdir(), 'u', '.codex')
  const [a, b] = ['A', 'B'].map(name => ({ id: randomUUID(), folder: join(tmpdir(), name) }))
  const mine = { key: join(user, 'hooks.json') + ':stop:0:0', eventName: 'stop', handlerType: 'command', matcher: null, command: 'node b.mjs', source: 'user', enabled: true, trustStatus: 'trusted' }
  const inA = { ...mine, key: 'a', source: 'project', sourcePath: join(a.folder, '.codex', 'hooks.json') }
  const answer = (cwd, hooks, more = {}) => ({ cwd, hooks, errors: [], warnings: [], ...more })
  const own = guarded({ runsIn: tool => tool === 'codex' })
  const of = (entries, places = [a, b]) => {
    const { off, offIn, hooks } = codexHooks(entries, places, sign, user, own)
    return [off, offIn, hooks.length]
  }
  const on = answer(user, [mine])
  assert.deepEqual(of([on, answer(a.folder, []), answer(b.folder, [mine])]), [false, [a.id], 1])
  assert.deepEqual(of([on, answer(a.folder, [])], [a]), [false, [a.id], 1])
  assert.deepEqual(of([on, answer(a.folder.toUpperCase() + '\\', [inA])], [a]), [false, [a.id], 2])
  assert.deepEqual(of([on, answer(a.folder, [mine, inA]), answer(b.folder, [mine])]), [false, [], 2])
  // No chat starts with a broken config, and a file that was in use proves nothing.
  assert.deepEqual(of([on, answer(a.folder, [], { errors: [{ path: a.folder, message: 'x' }] }),
    answer(b.folder, [], { warnings: ['failed to read hooks config ' + join(user, 'hooks.json') + ': x'] })]), [false, [], 1])
  // Off for the user is not off in the project, and a project can switch them on for itself.
  assert.deepEqual(of([answer(user, []), answer(a.folder, []), answer(b.folder, [mine])]), [true, [], 1])
})

test('Codex is asked for its own folder as well, and always closed again', async () => {
  const asked = []
  let closed = 0
  const before = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(tmpdir(), 'u', '.codex')
  try {
    const connect = async cwd => ({ hooks: async cwds => (asked.push([cwd, ...cwds]), ['x']), close: () => closed++ })
    assert.deepEqual(await listCodex([{ folder: 'A' }, { folder: 'B' }], undefined, connect), ['x'])
  } finally {
    if (before === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = before
  }
  assert.deepEqual([asked, closed], [[['A', join(tmpdir(), 'u', '.codex'), 'A', 'B']], 1])
})

test('A check that no record knows is named, one of our own or in a project is not', async t => {
  const p = profile(t)
  const code = recipe => guardCode({ tool: 'claude', hook: randomUUID(), recipe, rules: ['x'], also: [], lang: 'de' })
  const h = recipe => ({ type: 'command', command: 'node', args: ['-e', code(recipe)], timeout: 10 })
  const list = { PreToolUse: [{ hooks: [h('protect'), h('block'), { type: 'command', command: 'a.cmd' }] }] }
  p.write('.claude/settings.json', { hooks: list })
  p.write('projekt/.claude/settings.json', { hooks: list })
  const guards = async own => (await p.read({ own })).hooks.map(x => x.guard)
  assert.deepEqual(await guards(guarded()), ['protect', 'block', null, null, null, null])
  assert.deepEqual(await guards(guarded({ ownerOf: (...a) => (a[3] ? null : { hook: randomUUID() }) })), [null, 'block', null, null, null, null])
  assert.ok((await guards({ ...guarded(), guarded: false })).every(g => g === undefined))
  // The note of an own command is not a hook of its own.
  const noted = await p.read({ own: guarded({ ownerOf: (...a) => (a[3] === 1 ? { hook: randomUUID(), note: true } : null) }) })
  assert.equal(noted.hooks.length, 5)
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

// ---- Runs

test('The journal exists only while the hooks are shown', async t => {
  const v = view(t)
  const dir = runsDir(v.home)
  // Left behind by an earlier time
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '3.log'), 'x')
  await v.hooks.load()
  assert.ok(!existsSync(dir))
  await v.hooks.set({ show: true })
  assert.equal(readdirSync(dir).length, 9)
  rmSync(dir, { recursive: true })
  await v.hooks.ready()
  assert.ok(!existsSync(dir))
  // Somebody deleted it. A minute later it is there again.
  v.io.now += 60_000
  await v.hooks.ready()
  assert.equal(readdirSync(dir).length, 9)
  const again = v.open()
  await again.load()
  assert.equal(readdirSync(dir).length, 9)
  await again.set({ show: false })
  assert.ok(!existsSync(dir))
})

test('Disconnecting deletes the journal for good, quitting keeps it', async t => {
  const v = view(t)
  const dir = runsDir(v.home)
  await v.hooks.set({ show: true })
  v.hooks.close()
  assert.equal(readdirSync(dir).length, 9)
  const next = v.open()
  await next.load()
  await next.disconnected()
  assert.ok(!existsSync(dir))
  // The dialog may still be open.
  v.io.now += 60_000
  await next.ready()
  await next.set({ show: true })
  assert.ok(!existsSync(dir))
})

test('Switches that cannot be read delete no journal', async t => {
  const v = view(t)
  await v.hooks.set({ show: true })
  const dir = runsDir(v.home)
  const { readFile } = fs
  t.after(() => { fs.readFile = readFile; syncBuiltinESMExports() })
  fs.readFile = async (file, ...rest) => (file === v.file ? Promise.reject(Object.assign(Error('busy'), { code: 'EBUSY' })) : readFile(file, ...rest))
  syncBuiltinESMExports()
  const next = v.open()
  await next.load()
  assert.equal(readdirSync(dir).length, 9)
})

test('Runs reach only a server that knows them, stops at once and passes with the regular report', async t => {
  const start = Date.now()
  const at = (minutes) => start + minutes * 60_000
  const v = view(t, { read: readHooks, list: async () => [] })
  mkdirSync(join(v.home, 'c'))
  v.env.CLAUDE_CONFIG_DIR = join(v.home, 'c')
  v.env.CODEX_HOME = join(v.home, 'x')
  v.io.now = start
  await v.hooks.set({ show: true, accept: true })
  const answer = m => v.hooks.answer(m)
  const settled = () => answer({ action: 'hookDeny', id: randomUUID() })
  const hook = randomUUID(), message = randomUUID()
  const orders = [
    { id: randomUUID(), hook, action: 'set', state: 'waiting', tools: ['claude'], recipe: 'protect', moments: ['before'], filter: 'edit', command: null, rules: ['.env'] },
    { id: randomUUID(), hook: message, action: 'set', state: 'waiting', tools: ['claude'], recipe: 'notify', moments: ['permission', 'done'], filter: 'any', command: null, rules: null }]
  v.hooks.offer(orders, true, true)
  await settled()
  for (const o of orders) await answer({ action: 'hookAllow', id: o.id, hash: v.events.findLast(e => e.type === 'hook' && e.id === o.id).hash })
  const noted = (minutes, result, more = '') => appendFileSync(join(runsDir(v.home), Math.floor(at(minutes) / 864e5) % 9 + '.log'), `${at(minutes)} ${hook} claude before ${result}${more}\n`)
  const round = async minutes => {
    v.io.now = at(minutes)
    const count = v.sent.length
    await v.hooks.sync()
    return v.sent.slice(count).filter(Boolean).at(-1)
  }
  let report = await round(5)
  assert.deepEqual([report.guards, report.runs, report.runsCut, report.managed.length], [1, [], false, 2])
  noted(5.5, 'passed')
  assert.equal(await round(6.1), undefined)
  noted(6.2, 'stopped')
  noted(6.3, 'stopped', ' C:\\geheim\\.env')
  report = await round(7.2)
  assert.deepEqual(report.runs.map(r => [r.hook, r.result, r.count]), [[hook, 'stopped', 1], [hook, 'passed', 1]])
  assert.ok(!JSON.stringify(report).includes('geheim'))
  noted(7.3, 'passed')
  assert.equal(await round(8.3), undefined)
  assert.equal((await round(10.3)).runs.find(r => r.result === 'passed').count, 2)
  // The app has shown a message. Without a hook for it, or for another moment, there is no run.
  v.hooks.noticed({ tool: 'claude', moment: 'done' })
  v.hooks.noticed({ tool: 'codex', moment: 'done' })
  v.hooks.noticed({ tool: 'claude', moment: 'start' })
  assert.deepEqual((await round(13.4)).runs.filter(r => r.hook === message).map(r => [r.tool, r.moment, r.result, r.count]), [['claude', 'done', 'done', 1]])
  // An older server
  v.hooks.offer([], true, false)
  report = await round(16.5)
  assert.ok(!('guards' in report) && !('runs' in report) && !('runsCut' in report))
  assert.deepEqual(report.managed.map(m => m.recipe), ['notify'])
  assert.ok(!('rules' in report.managed[0]))
})
