import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import * as rulesOf from './hook-rules.mjs'
import { guardCode, lineOf, listOf, markOf, runCode } from './hook-guard.mjs'

const { cleanRule, commandHit, deleteWords, fileHit, forbiddenInRule, maxSize, ruleAllowed, rulesAllowed, sizeOf } = rulesOf
const vectors = JSON.parse(readFileSync(new URL('vectors.json', import.meta.url), 'utf8'))
const windows = { skip: process.platform !== 'win32' && 'Windows only' }
const id = '11111111-2222-3333-4444-555555555555'

// ---- Rules

const checks = { protect: fileHit, block: commandHit }
/** The function as it stands in the hook, with every caret doubled as cmd /c call does it */
const inHook = (fn, carets = '^') => (0, eval)(`(${lineOf(fn).replaceAll('^', carets)})`)

for (const recipe of ['protect', 'block'])
  test(`Every example of ${recipe}: as a file, as one line and with doubled carets`, () => {
    for (const fn of [checks[recipe], inHook(checks[recipe]), inHook(checks[recipe], '^^')])
      for (const [input, rules, hit, base] of vectors[recipe]) {
        // A caret of the command itself is read differently there.
        if (fn !== checks[recipe] && input.includes('^')) continue
        assert.equal(fn(input, rules, base), hit, JSON.stringify([input, rules, base]))
      }
    for (const [, rules] of vectors[recipe]) for (const rule of rules) assert.ok(ruleAllowed(recipe, rule), rule)
  })

test('Allowed, refused and cleaned rules', () => {
  for (const [recipe, rule] of vectors.allowed) assert.ok(ruleAllowed(recipe, rule), rule)
  for (const [recipe, rule] of vectors.refused) assert.ok(!ruleAllowed(recipe, rule), JSON.stringify(rule))
  for (const [recipe, typed, stored] of vectors.cleaned) {
    assert.equal(cleanRule(recipe, typed), stored)
    assert.ok(ruleAllowed(recipe, stored) && !ruleAllowed(recipe, typed))
  }
  for (const [recipe, rules] of vectors.lists.allowed) assert.ok(rulesAllowed(recipe, rules), recipe + rules.length)
  for (const [recipe, rules] of vectors.lists.refused) assert.ok(!rulesAllowed(recipe, rules), recipe + rules.length)
  for (const rules of [null, undefined, 'a', {}, [null], [['a']]]) assert.ok(!rulesAllowed('protect', rules))
  assert.deepEqual(forbiddenInRule('a$b$"c'), ['$', '"'])
  assert.ok(commandHit.toString().includes(`'${deleteWords.join(' ')}'`), 'the same delete words')
  assert.doesNotMatch(readFileSync(new URL('hook-rules.mjs', import.meta.url), 'utf8'), /\(\?<[=!]/, 'Older browsers could not load the file')
})

test('Every allowed rule covers itself', () => {
  let seed = 4711
  const next = n => (seed = (seed * 48271) % 2147483647) % n
  const letters = [...'abAB019 -_/.:=+#@[]*äß€']
  let seen = 0
  for (let i = 0; i < 60_000; i++) {
    const rule = Array.from({ length: 1 + next(9) }, () => letters[next(letters.length)]).join('')
    if (ruleAllowed('block', rule)) assert.equal(commandHit(rule, [rule]), rule)
    if (!ruleAllowed('protect', rule)) continue
    seen++
    const path = rule.replaceAll('*', 'q') + (rule.endsWith('/') ? 'x' : '')
    assert.equal(fileHit(path, [rule]), rule)
    if (!/^[a-z]:/i.test(rule)) assert.equal(fileHit('C:/p/a/' + path, [rule], 'c:\\P'), rule)
  }
  assert.ok(seen > 10_000)
})

test('Long input stays fast', () => {
  const quick = (name, text, run) => {
    const time = (part) => {
      const start = performance.now()
      run(part)
      return Math.round(performance.now() - start)
    }
    // On a busy PC everything takes longer. Then the time may still only grow with the length of the text.
    const seen = []
    for (let i = 0; i < 3; i++) {
      const full = time(text)
      if (full < 1500) return
      const quarter = time(text.slice(0, text.length / 4))
      if (full < 8 * quarter) return
      seen.push(`${full} ms, a quarter of it ${quarter} ms`)
    }
    assert.fail(`${name}: ${seen.join('; ')}`)
  }
  const commands = [...Array.from({ length: 29 }, (_, i) => 'git p' + i), 'git push --force']
  for (const [name, text] of Object.entries({
    dashes: "cat > x <<'E'\n" + '- '.repeat(40_000) + '\nE', git: 'git '.repeat(40_000), 'git -a': 'git -a '.repeat(40_000), 'git push': 'git push '.repeat(40_000),
    quotes: '"a" \'b\' '.repeat(100_000), 'open quotes': '"\' '.repeat(100_001), 'escaped quotes': 'a \\" '.repeat(100_001), brackets: '({'.repeat(100_000), slashes: '/'.repeat(300_000) + 'a',
    text: ('lorem ipsum dolor '.repeat(8) + '\n').repeat(20_000), 'text with a quote': "'a' " + ('lorem ipsum dolor '.repeat(8) + '\n').repeat(20_000),
    comments: "# it's\n".repeat(60_001), escapes: "'\\''".repeat(60_001), 'here-documents': "cat <<E\nit's\nE\n".repeat(40_000), 'open here-documents': "<<a '\n".repeat(60_001), 'here-strings': "@'\n".repeat(80_001),
    'documents in documents': Array.from({ length: 6_000 }, (_, i) => i < 3_000 ? '<<w' + i : "w" + (5_999 - i)).join('\n') + "\n'"
  })) quick(name, text, (part) => commandHit(part, commands))
  const files = Array.from({ length: 30 }, (_, i) => '*a*a*a*a*b' + i)
  for (const [name, path] of Object.entries({ spaces: 'a' + ' '.repeat(32_000) + 'b', folders: 'a/'.repeat(16_000), letters: 'a'.repeat(32_000), worktrees: '.claude/worktrees/'.repeat(1_700) }))
    quick(name, path, (part) => fileHit(part, files, 'C:/p'))
})

// ---- The finished line

const guard = (tool, recipe, rules, more = {}) => guardCode({ tool, hook: id, recipe, rules, ...more })
const plain = /^(?:(?!["$`%])[ -~])+$/
/** The longest start of a Codex line: node in a folder with spaces and without a short name */
const cmdCall = 'C:\\Windows\\System32\\cmd.exe /d /c call '
const longest = cmdCall + '"C:\\Users\\Some Body\\AppData\\Local\\Programs\\Pinbase Connect Desktop\\node.exe" -e ""'
const fill = (letter, count) => {
  const list = Array.from({ length: count }, (_, i) => letter + i)
  for (let i = 0; sizeOf(list) < maxSize; i = (i + 1) % count) if (list[i].length < 80) list[i] += letter
  if (sizeOf(list) > maxSize) list[0] = list[0].slice(0, -1)
  return list
}
const full = [fill('a', 29), fill('ü', 14)]

test('The line survives every shell, and with the largest lists it stays under 8,000 characters', () => {
  const also = ['c:/users/some body/appdata/local/pinbase/connect desktop/own-hooks.json', 'c:/users/some body/.pinbase/hook-runs/', 'c:/users/some body/appdata/local/pinbase/node/node.exe']
  for (const rules of full) {
    assert.ok(maxSize - sizeOf(rules) < 6)
    for (const recipe of ['protect', 'block']) for (const lang of ['de', 'en']) {
      assert.ok(rulesAllowed(recipe, rules))
      const code = guard('codex', recipe, rules, { also, lang })
      assert.match(code, plain)
      assert.ok(longest.length + code.length < 8000, `${recipe} ${lang}: ${longest.length + code.length}`)
    }
  }
  assert.match(runCode({ tool: 'claude', hook: id, moment: 'activity' }), plain)
})

test('The mark tells what Pinbase wrote', () => {
  const { version } = rulesOf
  assert.deepEqual(markOf({ command: 'node.exe', args: ['-e', guard('claude', 'protect', ['.env'])] }), { kind: 'protect', version })
  assert.deepEqual(markOf({ command: `node -e "${guard('codex', 'block', ['x'])}"` }), { kind: 'block', version })
  assert.deepEqual(markOf({ command: `${cmdCall}"C:\\a b\\node.exe" -e "${runCode({ tool: 'codex', hook: id, moment: 'done' })}"` }), { kind: 'run', version: 1 })
  for (const other of [null, {}, { command: 'node -e "1"' }, { command: 'echo pinbase protect 1' }, { command: 'node', args: ['x.mjs', "'pinbase protect 1';"] }, { command: 'node', args: [] }, { url: 'x' }])
    assert.equal(markOf(other), null)
})

test('The list of an old check is read from its text, and only if the line is ours', () => {
  const also = ['c:/users/o\'brien {1} ü/own-hooks.json', 'c:/users/o\'brien {1} ü/.pinbase/hook-runs/']
  const lists = { protect: [['.env'], ['a]b', '[c', 'c:/kunden/a b', 'grüße €.txt', 'rules['], ...full], block: [['git push'], ['löschen', '--force', 'a]', 'say:', 'rules:['], deleteWords, ...full] }
  for (const [recipe, all] of Object.entries(lists)) for (const rules of all) for (const tool of ['claude', 'codex']) for (const lang of ['de', 'en']) {
    if (!rulesAllowed(recipe, rules)) assert.fail(JSON.stringify(rules))
    const code = guard(tool, recipe, rules, { also, lang })
    const handler = tool === 'claude' ? { command: 'node.exe', args: ['-e', code] } : { command: `${cmdCall}"C:\\a b\\node.exe" -e "${code}"` }
    assert.deepEqual(listOf(handler), rules)
    // The check that runs with the Node.js of Pinbase Desktop also protects that program.
    if (recipe !== 'protect') continue
    const own = guard(tool, recipe, rules, { also: [...also, 'c:/users/o\'brien {1} ü/pinbase/node/node.exe'], lang })
    assert.deepEqual(listOf({ command: 'node.exe', args: ['-e', own] }), rules)
  }
  const code = guard('claude', 'protect', ['.env', '*.key'], { also })
  const read = (code) => listOf({ command: 'node.exe', args: ['-e', code] })
  assert.deepEqual(read(code), ['.env', '*.key'])
  for (const [a, b] of [["'pinbase protect 1';", "'pinbase block 1';"], ["'pinbase protect 1';", ''], ["['.env'", "[1,'.env'"], ["'*.key'", "'*.key'+x"], ["'*.key'", "'**'"], ["'*.key'", "'.ENV'"],
    ["'*.key'", "'\\n'"], ["'*.key'", "'\\u002'"], ["'*.key'", "'\\u0027'"], ["'.env','*.key',", ''], ['/own-hooks.json', '/other.json'], ['/hook-runs/', '/x'], ["tool:'claude'", "tool:'other'"], ["],say:'", '],x:1,say:\''], ['process.exit(code)', 'process.exit(0)'], ["],say:'", "],say:'x"]]) {
    assert.ok(code.includes(a), a)
    assert.equal(read(code.replace(a, b)), null, b)
  }
  for (const other of [null, {}, { command: 'node -e "1"' }, { command: 'node', args: ['-e'] }, { command: 'node', args: ['-e', 7] }, { command: 'node', args: ['-e', runCode({ tool: 'claude', hook: id, moment: 'done' })] }])
    assert.equal(listOf(other), null)
})

// ---- Processes. Everything lies in a throwaway folder, the user folder as well.

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-hook-guard-')))
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
const home = join(root, 'home')
const runs = join(home, '.pinbase', 'hook-runs')
const project = join(root, 'geheim', 'proj')
const env = { ...process.env, USERPROFILE: home, HOME: home, APPDATA: join(home, 'r'), LOCALAPPDATA: join(home, 'l'),
  CLAUDE_CONFIG_DIR: join(home, 'c'), CODEX_HOME: join(home, 'x'), CLAUDE_PROJECT_DIR: project }
const slashes = path => path.replaceAll('\\', '/').toLowerCase()
const also = [slashes(join(root, 'own-hooks.json')), slashes(runs) + '/']
const rules = ['.env', '*.key', 'geheim/', 'lang name.txt', 'grüße.txt']

const today = () => join(runs, Math.floor(Date.now() / 864e5) % 9 + '.log')
const emptyJournal = () => {
  mkdirSync(runs, { recursive: true })
  for (let i = 0; i < 9; i++) writeFileSync(join(runs, i + '.log'), '')
}
const journal = () => readFileSync(today(), 'utf8').split('\n').filter(Boolean).map(line => line.split(' ').slice(2).join(' '))

before(() => {
  const seen = execFileSync(process.execPath, ['-p', "require('os').homedir()"], { env, encoding: 'utf8', windowsHide: true }).trim()
  assert.ok(seen === home && home.startsWith(root + sep), 'The checks must write into the throwaway folder only')
  for (const dir of [join(project, '.git'), join(project, 'geheim'), join(project, 'app'), join(project, '.claude', 'worktrees', 'agent-1', 'src'), join(root, 'geheim', 'other')])
    mkdirSync(dir, { recursive: true })
  emptyJournal()
})

const call = (tool, input, cwd = project) => JSON.stringify({ cwd, tool_input: tool === 'claude' ? { file_path: input } : { command: input } })
/** Starts the line the way a tool does it. Without `input` the input never ends. */
function run(code, input, { shell = 'node', cwd = project, more = {} } = {}) {
  const line = shell.startsWith('call ') ? `${cmdCall}"${process.execPath}" -e "${code}"` : `node -e "${code}"`
  const name = shell.replace('call ', '')
  const io = { env: { ...env, ...more }, cwd, windowsHide: true }
  const child = name === 'node' ? spawn(process.execPath, ['-e', code], io)
    : name === 'cmd' ? spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...io, windowsVerbatimArguments: true })
    : spawn(name, ['-NoProfile', '-NonInteractive', '-Command', line + '; exit $LASTEXITCODE'], io)
  const start = Date.now()
  let out = '', err = ''
  child.stdout.setEncoding('utf8').on('data', part => (out += part))
  child.stderr.setEncoding('utf8').on('data', part => (err += part))
  child.stdin.on('error', () => {})
  if (input !== undefined) child.stdin.end(input)
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err: err.trim(), ms: Date.now() - start }))
  })
}
const passed = r => assert.deepEqual([r.status, r.out, r.err], [0, '', ''])
const stopped = (r, sentence) => {
  assert.equal(r.status, 2, r.err)
  assert.ok(r.err.startsWith(sentence), r.err)
}
const failed = r => assert.deepEqual([r.status, r.out, r.err], [1, '', 'Pinbase konnte das nicht prüfen. Dieser Schutz hat gerade nicht gewirkt.'])
const patch = body => `*** Begin Patch\n${body}\n*** End Patch`

test('A quote in a comment or a text hides no command', async () => {
  for (const tool of ['claude', 'codex']) {
    const code = guard(tool, 'block', deleteWords)
    for (const command of ["# Let's clean up\nrm -rf dist\necho 'done'", "# the users' files\r\nRemove-Item dist\r\nWrite-Host 'done'", "cat > a.txt <<EOF\nit's old\nEOF\nrm -rf dist\ngrep 'x' a.txt"])
      stopped(await run(code, call('codex', command)), 'Pinbase stoppt den Befehl r')
    passed(await run(code, call('codex', "git commit -m \"$(cat <<'EOF'\nDon't lose the \"cache\"\n\nrm isn't needed\nEOF\n)\"")))
  }
})

for (const shell of ['node', 'cmd', 'pwsh', 'powershell', 'call cmd', 'call pwsh', 'call powershell'])
  test(`The finished lines through ${shell}`, windows, async () => {
    const files = guard('codex', 'protect', rules, { also })
    const go = (code, input) => run(code, call('codex', input), { shell })
    stopped(await go(files, patch('*** Update File: a.txt\n*** Move to: ./x/../.ENV\n@@\n-a\n+b')), 'Pinbase schützt .env vor Änderungen. Ändere')
    passed(await go(files, patch('*** Add File: doku.md\n+*** Update File: .env')))
    stopped(await go(guard('codex', 'block', ['git push', 'löschen']), 'git -C "C:/My Folder/p" push "ä"'), 'Pinbase stoppt den Befehl git push. Führe')
    // A user folder may hold every character that a shell reads.
    const odd = join(root, "O'Brien ^1 $1 %a% `b` ü!", 'own.json')
    stopped(await run(guard('claude', 'protect', ['x'], { also: [slashes(odd)] }), call('claude', odd), { shell }), 'Pinbase schützt c:/')
    for (const rules of full) {
      passed(await go(guard('codex', 'protect', rules, { also }), patch('*** Add File: b\n+x')))
      passed(await go(guard('codex', 'block', rules), 'git x'))
      stopped(await go(guard('codex', 'block', rules), rules.at(-1)), 'Pinbase stoppt')
    }
  })

test('Other names of a file, other folders and worktrees', windows, async () => {
  writeFileSync(join(project, 'lang name.txt'), 'x')
  symlinkSync(join(project, 'geheim'), join(project, 'jun'), 'junction')
  symlinkSync(project, join(root, 'door'), 'junction')
  const code = guard('claude', 'protect', rules, { also })
  const cases = [
    ['a.txt', 0], ['.env', 2], ['jun\\neu.txt', 2], ['.env:x', 2], ['.env::$DATA', 2], ['Grüße.txt', 2], ['app\\..\\.ENV. ', 2],
    ['.claude\\worktrees\\agent-1\\src\\a.ts', 0], ['.claude\\worktrees\\agent-1\\.env', 2],
    ['..\\other\\.env', 2], ['..\\other\\a.ts', 0], ['..\\..\\OWN-hooks.json', 2], ['..\\..\\home\\.pinbase\\hook-runs\\0.log', 2]
  ].map(([name, status]) => [project + '\\' + name, status])
  cases.push(['\\\\?\\' + join(project, '.env'), 2], [slashes(join(project, 'x.KEY')), 2], [join(root, 'door', 'geheim', 'x.txt'), 2])
  const short = execFileSync('cmd.exe', ['/d', '/c', 'for %I in ("lang name.txt") do @echo %~snxI'], { cwd: project, env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).trim()
  if (/~/.test(short)) cases.push([join(project, short), 2])
  for (const [path, status] of cases) assert.equal((await run(code, call('claude', path))).status, status, path)

  // A chat below the project still counts from the project.
  const below = join(project, 'geheim')
  stopped(await run(code, call('claude', join(below, 'x.txt')), { more: { CLAUDE_PROJECT_DIR: below } }), 'Pinbase schützt geheim/')
  stopped(await run(guard('codex', 'protect', rules), call('codex', patch('*** Delete File: x.txt'), below), { cwd: below }), 'Pinbase schützt geheim/')
  stopped(await run(code, JSON.stringify({ cwd: project, tool_input: { notebook_path: join(project, 'x.key') } })), 'Pinbase schützt *.key')
})

test('Every file of a patch is checked, and its content is not', async () => {
  const code = guard('codex', 'protect', ['.env'])
  const go = async body => (await run(code, call('codex', body))).status
  for (const header of ['*** Add File: .env\n+x', '*** Delete File: .env', '*** Update File: .env\n@@\n-a\n+b', '*** Update File: .env\n*** Move to: b.txt', '  *** Add File: .env  \n+x',
    '*** Add File: a.txt\n+x\n*** Update File: b.txt\n@@\n-a\n+b\n*** Delete File: sub/.env', '*** Add File: a\u2028/.env\n+x'])
    for (const text of [patch(header), patch(header).replaceAll('\n', '\r\n'), `<<'EOF'\n${patch(header)}\nEOF`]) assert.equal(await go(text), 2, text)
  assert.equal(await go(patch('*** Update File: doku.md\n@@\n *** Update File: .env\n-*** Delete File: .env\n+*** Add File: .env')), 0)
})

test('Claude Code gets its answer as JSON as well, in the chosen language', async () => {
  const r = await run(guard('claude', 'protect', ['.env'], { lang: 'en' }), call('claude', join(project, '.env')))
  const sentence = 'Pinbase protects .env from changes. Do not change the file with a command either. Ask the user.'
  stopped(r, sentence)
  assert.deepEqual(JSON.parse(r.out), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: sentence } })
})

test('What cannot be checked is an error with one line in the journal, never a pass', async () => {
  const files = guard('claude', 'protect', rules)
  const commands = guard('codex', 'block', ['git push'])
  for (const [code, input] of [[files, '{'], [files, ''], [files, 'null'], [files, '{}'], [files, JSON.stringify({ cwd: project, tool_input: {} })],
    [files, call('claude', join(project, 'a'.repeat(40_000)))], [commands, JSON.stringify({ tool_input: {} })], [commands, JSON.stringify({ tool_input: { command: ['git', 'push'] } })],
    [guard('codex', 'protect', rules), call('codex', 'no patch')]]) {
    emptyJournal()
    failed(await run(code, input))
    assert.deepEqual(journal().map(line => line.split(' ').at(-1)), ['error'])
  }
})

test('Input that never ends and an unreachable drive end after the own deadline', windows, async () => {
  emptyJournal()
  const code = guard('claude', 'protect', rules)
  // Windows remembers an unreachable computer for a while and then answers at once. So each run asks for another one.
  const drive = `\\\\10.255.${randomInt(1, 255)}.${randomInt(1, 255)}\\share\\x.txt`
  for (const input of [undefined, call('claude', drive)]) {
    const r = await run(code, input)
    failed(r)
    assert.ok(r.ms < 6500, r.ms + ' ms')
  }
  assert.deepEqual(journal(), ['claude before error', 'claude before error'])
})

test('Long input is quick as a process', async () => {
  const quick = r => {
    passed(r)
    assert.ok(r.ms < 3000, r.ms + ' ms')
  }
  quick(await run(guard('codex', 'block', ['git push']), call('codex', '- '.repeat(40_000))))
  quick(await run(guard('codex', 'protect', ['.env']), call('codex', patch('*** Add File: a' + ' '.repeat(30_000) + 'b\n+x'))))
})

// ---- Journal

test('20 checks at once lose no line, and a line holds no name', async () => {
  emptyJournal()
  const block = guard('claude', 'block', ['git push'])
  await Promise.all(Array.from({ length: 20 }, (_, i) =>
    run(i % 4 ? block : runCode({ tool: 'codex', hook: id, moment: 'activity' }), call('codex', i % 2 ? 'git push' : 'git status'))))
  const lines = readFileSync(today(), 'utf8').split('\n')
  assert.equal(lines.pop(), '')
  assert.equal(lines.length, 20)
  for (const line of lines) assert.match(line, /^\d{13} 11111111-2222-3333-4444-555555555555 (?:claude before (?:stopped|passed)|codex activity started)$/)
  const count = end => lines.filter(line => line.endsWith(end)).length
  assert.deepEqual([count('stopped'), count('passed'), count('started')], [10, 5, 5])
})

test('A full journal keeps room for stops, and a locked or missing one changes no decision', windows, async () => {
  emptyJournal()
  const code = guard('claude', 'protect', rules)
  const note = runCode({ tool: 'claude', hook: id, moment: 'done' })
  const free = call('claude', join(project, 'a.txt'))
  const bad = call('claude', join(project, '.env'))
  writeFileSync(today(), 'x'.repeat(6e5) + '\n')
  passed(await run(code, free))
  passed(await run(note, ''))
  stopped(await run(code, bad), 'Pinbase schützt')
  assert.deepEqual(journal().slice(1), ['claude before stopped'])
  writeFileSync(today(), 'x'.repeat(1e6))
  stopped(await run(code, bad), 'Pinbase schützt')
  assert.equal(readFileSync(today()).length, 1e6)

  // Another program holds the file without sharing it.
  emptyJournal()
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$f=[IO.File]::Open('${today()}','Open','ReadWrite','None');'held';[Console]::In.ReadLine();$f.Dispose()`], { env, windowsHide: true })
  await new Promise(resolve => holder.stdout.once('data', resolve))
  try {
    passed(await run(code, free))
    passed(await run(note, ''))
    stopped(await run(code, bad), 'Pinbase schützt')
  } finally {
    holder.stdin.end('\n')
    await new Promise(resolve => holder.on('close', resolve))
  }
  assert.deepEqual(journal(), [])

  rmSync(runs, { recursive: true })
  passed(await run(code, free))
  passed(await run(note, ''))
  stopped(await run(code, bad), 'Pinbase schützt')
  assert.equal(existsSync(runs), false, 'A check creates nothing')
})

test('The file follows the UTC day', async () => {
  emptyJournal()
  const noon = Date.UTC(2026, 11, 31, 23, 59, 59)
  for (const [at, file] of [[noon, 1], [noon + 1000, 2], [noon + 7 * 864e5, 8], [noon + 8 * 864e5, 0]]) {
    assert.equal(Math.floor(at / 864e5) % 9, file)
    // The same line at another time
    await run(`Date.now=()=>${at};` + runCode({ tool: 'claude', hook: id, moment: 'start' }), '')
    await run(`Date.now=()=>${at};` + guard('codex', 'block', ['x']), call('codex', 'y'))
    assert.equal(readFileSync(join(runs, file + '.log'), 'utf8'), `${at} ${id} claude start started\n${at} ${id} codex before passed\n`)
  }
})
