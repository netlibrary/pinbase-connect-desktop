// The page, the real core and the real adapters together. Only the agents are played: Claude Code and Codex by programs that speak
// their protocol, Ollama by fake-ollama.mjs.
// By hand: node --test chat/test/all.e2e.mjs
// WORK=<folder> says where the chats and the projects go, PICTURES=<folder> keeps pictures.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { call, fakeOllama, read as reads } from '../../local-agent/fake-ollama.mjs'
import { texts } from '../ui/texts.js'
import { temporary } from './folders.mjs'
import { hostilePage } from './hostile.mjs'
import { launchBrowser, openWindow } from './window.mjs'

const work = process.env.WORK ?? tmpdir()
mkdirSync(work, { recursive: true })

const following = (args, name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
/** The two agents with an account. state is where the imitation keeps what it knows, resumed() the conversation its last start went on with. */
const people = {
  claude: {
    agent: 'claude', name: 'Claude Code', account: 'Mit deinem Claude-Konto angemeldet', login: ['auth', 'login'], state: 'fake', read: '2 Dateien gelesen', opens: /Gelesen einkauf\.md/,
    resumed: () => following(rows('claude', 'starts.jsonl').at(-1).args, '--resume')
  },
  codex: {
    agent: 'codex', name: 'Codex', account: 'Mit deinem ChatGPT-Konto angemeldet', login: ['login'], state: 'fake-codex', read: '2 Programme gestartet', opens: /Gestartet Get-Content einkauf\.md/,
    resumed: () => rows('codex', 'heard.jsonl').findLast(({ method }) => /^thread\/(start|resume)$/.test(method)).params.threadId
  }
}

// One scenario runs after the other, each with its own folder, core and window.
let base, root, config, folder, options, outside
let served, core, browser, context, window, page, picks
const problems = [], started = new Set()

const stateOf = (agent, name) => join(config, people[agent].state, name)
const rows = (agent, name) => readFileSync(stateOf(agent, name), 'utf8').trim().split('\n').map(line => JSON.parse(line))
/** The conversation an agent has used last */
const session = agent => readdirSync(join(config, people[agent].state)).filter(name => name.endsWith('.json'))
  .toSorted((a, b) => statSync(stateOf(agent, a)).mtimeMs - statSync(stateOf(agent, b)).mtimeMs).at(-1).slice(0, -5)

/** Every file of the project with its bytes */
const content = () => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => [entry.name, readFileSync(join(entry.parentPath, entry.name), 'base64')]))
const read = name => readFileSync(join(folder, name), 'utf8')
const alive = pid => { try { return process.kill(pid, 0) } catch { return false } }
const until = async (found, what, ms = 8000) => {
  for (const end = Date.now() + ms; !await found();) {
    assert.ok(Date.now() < end, what)
    await delay(50)
  }
}

/** All processes that this one has started, and theirs, by number with their program */
function family(pid) {
  const all = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; born = $_.CreationDate.Ticks } } | ConvertTo-Json -Compress'],
  { encoding: 'utf8', windowsHide: true }))
  // Windows gives numbers away again. What is older than its parent belongs to somebody else.
  const found = all.filter(p => p.pid === pid)
  for (const parent of found) found.push(...all.filter(p => p.parent === parent.pid && p.born >= parent.born && !found.includes(p)))
  return new Map(found.slice(1).map(p => [p.pid, p.name]))
}
const allGone = (programs, what) => until(() => [...programs.keys()].every(pid => !alive(pid)), `${what}: ${[...programs]}`)

async function begin() {
  base = temporary('all-', work)
  root = join(base, 'chats')
  config = join(base, 'config')
  folder = join(base, 'rezeptbuch')
  outside = readdirSync(work)
  picks = () => [folder]
  problems.length = 0
  started.clear()
  mkdirSync(folder)
  for (const agent of Object.keys(people)) {
    mkdirSync(join(config, people[agent].state), { recursive: true })
    if (options.signedOut?.includes(agent)) writeFileSync(stateOf(agent, 'signed-out'), '')
  }
  if (options.rules) {
    mkdirSync(join(config, 'rules'))
    writeFileSync(join(config, 'rules', 'default.rules'), options.rules)
  }
  writeFileSync(join(folder, 'einkauf.md'), 'Milch\nBrot\nÄpfel\n')
  writeFileSync(join(folder, 'rezepte.md'), '# Rezepte\n\nPfannkuchen\n')
  writeFileSync(join(folder, 'bild.bin'), Buffer.from([0, 1, 2, 255, 13, 10, 0]))
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  startCore()
  await open()
}
function startCore() {
  const { lang = 'de', ollama } = options
  const child = spawn(process.execPath, [fileURLToPath(new URL('serve.mjs', import.meta.url)), '--root', root, '--lang', lang, '--agents', 'programs', '--config', config,
    ...(ollama ? ['--ollama', ollama] : []), ...(options.key ? ['--key'] : [])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  child.stderr.on('data', data => problems.push(String(data)))
  child.stdin.on('error', () => {})
  const lines = createInterface({ input: child.stdout })
  started.add(child.pid)
  served = child
  return core = { write: line => child.stdin.write(line + '\n'), listen: take => lines.on('line', take) }
}
const host = message => core.write(JSON.stringify(message))
const gone = child => child.exitCode !== null || child.signalCode !== null ? null : new Promise(done => child.once('exit', done))
async function open() {
  window = await openWindow(context, { core, picks: message => picks(message), dark: options.dark })
  page = window.page
  await page.waitForSelector('.columns')
}
before(async () => { browser = await launchBrowser() })
after(() => browser?.close())

/**
 * One scenario. run gets step(name, run), every step needs the ones before it. At the end nothing may be left over: no process, and
 * no file beside the project. signedOut: agents nobody is signed in to, rules: what the user has allowed Codex for good, ollama(t) starts
 * the one for the local AI, home: what the folder of the project is called at the end, picture: the first part of the names of pictures, key: this PC has an
 * invented key for Claude Code.
 */
const scenario = (title, { ollama, ...more }, run) => test(title, async t => {
  let ok = true
  const step = (name, run) => t.test(name, { skip: !ok }, async () => {
    ok = false
    await run().catch(async error => {
      await picture('failed')
      throw error
    })
    assert.deepEqual([window.seen.errors, window.seen.strays, window.seen.dropped], [[], [], []])
    ok = true
  })
  options = { home: 'rezeptbuch', ...more, ollama: ollama && (await ollama(t)).url }
  try {
    await begin()
    await run(step)
    await step('nothing is left over', async () => {
      await quit()
      await until(() => [...started].every(pid => !alive(pid)), 'all processes are gone')
      assert.deepEqual(readdirSync(base).sort(), ['chats', 'config', options.home])
      assert.deepEqual(readdirSync(work).filter(name => !outside.includes(name)), [])
      assert.deepEqual(problems, [])
    })
  } finally {
    await context?.close()
    if (served && gone(served)) {
      served.kill()
      await gone(served)
    }
  }
})

/** The user quits Pinbase. */
async function quit() {
  const programs = family(served.pid), end = gone(served)
  host({ host: 'quit' })
  await end
  assert.equal(served.exitCode, 0)
  await allGone(programs, 'the agents are gone too')
}
/** The core dies and the window starts it again. */
async function crash() {
  const programs = family(served.pid), end = gone(served)
  served.kill()
  await end
  await allGone(programs, 'the agents end with the core')
  await window.restart(startCore())
}
/** What the user does in the window for signing in: The program runs in it and ends. */
function finishSignIn(agent) {
  const { exe, args } = window.seen.consoles.at(-1)
  execFileSync(exe, args, { env: { ...process.env, CLAUDE_CONFIG_DIR: config, CODEX_HOME: config }, windowsHide: true })
  host({ host: 'consoleEnd', agent })
}

const press = (name, more = {}) => page.getByRole('button', { name, exact: true, ...more }).last().click()
// A yes only counts a moment after the question has appeared.
const allow = async (name = 'Erlauben') => { await page.getByRole('button', { name, exact: true }).waitFor(); await page.waitForTimeout(700); await press(name) }
const field = () => page.locator('#message')
async function write(text) {
  await field().fill(text)
  await page.getByRole('button', { name: 'Senden' }).click()
  await page.waitForFunction(text => !document.getElementById('message').value.includes(text), text)
}
const row = name => page.locator('.chat-row').filter({ hasText: name })
/** The state the sidebar shows for the open chat, '' if it rests */
const shown = async () => (await page.locator('.chat-row.on .status').allInnerTexts()).join()
const rests = () => until(async () => await page.locator('.chat-row.on').count() && await shown() === '', 'the chat comes to rest')
const card = title => page.locator('.card.end').filter({ hasText: title }).last().waitFor()
const picture = name => process.env.PICTURES && page.screenshot({ path: join(process.env.PICTURES, `${options.picture}-${name}.png`) })
async function create(text, name) {
  await page.locator('.sidebar').getByRole('button', { name: 'Neuer Chat' }).click()
  await page.waitForSelector('.create')
  if (await page.locator('#folder').getByText(folder.split('\\').at(-1)).count() === 0) await page.locator('#folder').click()
  if (name) await page.locator('.create').getByText(name, { exact: true }).first().click()
  await write(text)
  await page.waitForSelector('.chat .own')
}
const chooseRights = async name => {
  await page.locator('.compose').getByRole('button', { name: /^(Fragt vor Änderungen|Darf Dateien ändern|Nur lesen)$/ }).click()
  await page.getByRole('option', { name }).click()
}
const sees = text => page.getByText(text, { exact: true }).last().waitFor()

for (const { agent, name, account, read: readsWith, opens, login, resumed } of Object.values(people)) scenario(`1–8 with ${name}`, { picture: agent, signedOut: ['claude', 'codex'], home: 'umgezogen' }, async step => {
  await step('1 first start and signing in', async () => {
    await page.getByRole('heading', { name: 'Willkommen bei Pinbase Desktop' }).waitFor()
    assert.ok(await page.getByRole('button', { name: 'Ersten Chat beginnen' }).isDisabled())
    const signIn = page.locator('.agent').filter({ hasText: name }).getByRole('button', { name: /Anmelden/ })
    // Right after one of these buttons the next one does not count yet.
    const settle = () => page.waitForTimeout(650)
    await signIn.click()
    await page.getByText('Melde dich in dem Fenster an').waitFor()
    await settle()
    assert.deepEqual(window.seen.consoles.at(-1).args.slice(-login.length), login)
    await page.locator('.agent').getByRole('button', { name: /Abbrechen/ }).click()
    await signIn.waitFor()
    assert.equal(window.seen.consoles.at(-1).exe, undefined, 'the window for signing in is closed')
    await settle()
    await signIn.click()
    await page.getByText('Melde dich in dem Fenster an').waitFor()
    finishSignIn(agent)
    await page.getByText(account).waitFor()
    await picture('1-ready')
  })

  await step('2 a folder, a name and a first chat', async () => {
    await press('Ersten Chat beginnen')
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').fill('Meine Rezepte')
    await write('#lesen')
    await page.waitForSelector('.chat')
    if (agent === 'codex') for (const file of ['bild.bin', 'einkauf.md']) {
      await page.locator('.ask .what').getByText('Get-Content ' + file).waitFor()
      await allow()
    } else await until(async () => await shown() === 'Arbeitet' || await page.getByText('Fertig.').count(), 'the sidebar says that it works')
    await rests()
    await page.locator('.project').getByText('Meine Rezepte').waitFor()
    await page.getByRole('button', { name: readsWith }).click()
    await page.getByRole('button', { name: opens }).click()
    await page.locator('.box').getByText('Milch').waitFor()
    await picture('2-steps')
  })

  await step('3 changing files', async () => {
    const before = content()
    await write('#aendern')
    await page.waitForSelector('.ask')
    assert.equal(await shown(), 'Wartet auf dich')
    assert.match(await page.locator('.ask').innerText(), /Darf ich diese Datei ändern\?[\s\S]*einkauf\.md[\s\S]*Milch[\s\S]*Milch \(neu\)/)
    assert.deepEqual(await page.locator('.ask .diff-line > span:first-child').allInnerTexts(), ['1', '1', '2', '3'])
    await picture('3-ask')
    assert.equal(await page.locator('.ask .hint').innerText(), '„Immer“ gilt nur für Dateien in diesem Ordner. Vor dem Start von Programmen frage ich weiter.')
    await press('Ablehnen')
    await rests()
    assert.deepEqual(content(), before)
    await write('#aendern')
    await allow('In diesem Chat immer erlauben')
    await rests()
    assert.equal(read('einkauf.md'), 'Milch (neu)\nBrot\nÄpfel\n')
    await page.locator('.compose').getByText('Darf Dateien ändern').waitFor()
    await write('#aendern')
    await until(() => read('einkauf.md').startsWith('Milch (neu) (neu)'), 'changes without a question')
    await rests()
    await write('#langsam #aendern')
    await until(async () => await shown() === 'Arbeitet', 'works')
    await chooseRights(/Fragt vor Änderungen/)
    await page.locator('.note').getByText('Angehalten').waitFor()
    await page.locator('.compose').getByText('Fragt vor Änderungen').waitFor()
    assert.equal(read('einkauf.md'), 'Milch (neu) (neu)\nBrot\nÄpfel\n')
  })

  await step('4 programs ask every time, long output is shortened', async () => {
    await chooseRights('Darf Dateien ändern')
    await write('#programm')
    await page.getByRole('heading', { name: 'Darf ich dieses Programm starten?' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'In diesem Chat immer erlauben' }).count(), 0)
    assert.equal(await page.locator('.ask .hint').innerText(), 'Vor jedem Programm frage ich neu.')
    await allow()
    await rests()
    await page.getByRole('button', { name: '1 Programm gestartet' }).click()
    await page.getByRole('button', { name: /Gestartet npm test/ }).click()
    await page.locator('.box').getByText('fünf').waitFor()
    await write('#viel')
    await allow()
    await rests()
    await page.getByRole('button', { name: '1 Programm gestartet' }).last().click()
    await page.getByRole('button', { name: /Gestartet npm run viel/ }).click()
    await page.getByText(/… [\d.]+ Zeilen ausgelassen …/).waitFor()
    assert.match(await page.locator('.box').last().innerText(), /Zeile 1\n[\s\S]*Zeile 100000/)
    await picture('4-cut')
  })

  await step('5 a message waits, the window closes and opens, stopping gives the text back', async () => {
    await write('#lang')
    await until(async () => existsSync(stateOf(agent, 'child.pid')), 'a program runs')
    const child = Number(readFileSync(stateOf(agent, 'child.pid'), 'utf8'))
    started.add(child)
    assert.ok(alive(child))
    await write('Und dann noch das')
    await page.getByText('Wird gesendet, sobald die Antwort fertig ist').waitFor()
    await window.close()
    await open()
    await page.locator('.queued').getByText('Und dann noch das').waitFor()
    await picture('5-queued')
    await press('Anhalten')
    await page.locator('.note').getByText('Angehalten').last().waitFor()
    await page.waitForFunction(() => document.getElementById('message').value === 'Und dann noch das')
    assert.equal(await page.locator('.queued').count(), 0)
    await until(() => !alive(child), 'the program is gone')
    await field().fill('')
  })

  await step('6 the core dies while it works', async () => {
    await write('#langsam')
    await page.getByText('Ein Wort folgt.').last().waitFor()
    const before = session(agent)
    await crash()
    await card('Pinbase Desktop wurde mitten in der Arbeit beendet.')
    assert.ok(await page.getByText('#lang', { exact: true }).count(), 'the history is still there')
    await picture('6-broken')
    await press('Weiter')
    await rests()
    assert.equal(resumed(), before)

    await create('#langsam zuerst')
    await page.getByText('Ein Wort folgt.').first().waitFor()
    await crash()
    await card('Pinbase Desktop wurde mitten in der Arbeit beendet.')
    await press('Weiter')
    await rests()
    await page.getByText('Fertig.').last().waitFor()
  })

  await step('7 what goes wrong has a card and goes on', async () => {
    await write('#kontingent')
    await card(`Dein Kontingent bei ${name} ist aufgebraucht. Weiter geht es`)
    await write('Weiter so')
    await rests()

    await write('#offline')
    await card(`Keine Verbindung zu ${name}`)
    await press('Noch einmal versuchen')
    await rests()
    assert.equal(await page.locator('.own').getByText('#offline').count(), 1, 'trying again does not repeat the message')

    await write('#anmeldung')
    await card(`Du bist bei ${name} nicht angemeldet`)
    const windows = window.seen.consoles.length
    await page.locator('.card.end').last().getByRole('button', { name: /Anmelden/ }).click()
    await until(() => window.seen.consoles.length > windows, 'the window for signing in')
    finishSignIn(agent)
    await press('Noch einmal versuchen')
    await rests()

    // Windows does not let anyone move a folder an agent is working in
    const moved = join(base, 'umgezogen')
    await quit()
    renameSync(folder, moved)
    folder = moved
    await window.restart(startCore())
    await field().fill('Bist du noch da?')
    await press('Senden')
    await card(/Der Ordner .*rezeptbuch ist gerade nicht da/)
    assert.equal(await field().inputValue(), 'Bist du noch da?')
    await picture('7-folder')
    await press('Ordner wählen')
    await page.locator('.place').getByText(moved).waitFor()
    await page.locator('.card.end').getByText('ist gerade nicht da').waitFor({ state: 'detached' })
    await press('Senden')
    await rests()
    await page.locator('.own').getByText('Bist du noch da?').waitFor()

    await field().fill('#zulang')
    await press('Senden')
    await card('Diese Nachricht ist zu lang.')
    await until(async () => await field().inputValue() === '#zulang', 'the text is back')
    await field().fill('')

    await write('#verloren')
    await card(`${name} kennt diesen Chat nicht mehr.`)
    await press('In neuem Chat weiter')
    await page.waitForSelector('.create')
    assert.match(await field().inputValue(), /Bist du noch da\?[\s\S]*#verloren/)
    await field().fill('Neu angefangen')
    await press('Senden')
    await page.waitForSelector('.chat')
    await rests()
  })

  await step('8 renaming, searching, deleting', async () => {
    const before = content()
    await press('Weitere Aktionen')
    await page.getByRole('menuitem', { name: 'Chat umbenennen' }).click()
    await page.getByRole('textbox', { name: 'Chat umbenennen' }).fill('Quittenmus')
    await page.keyboard.press('Enter')
    await row('Quittenmus').waitFor()
    const all = await page.locator('.chat-row').count()
    await page.locator('#search').fill('quitten')
    await until(async () => await page.locator('.chat-row').count() === 1, 'one hit')
    await page.locator('#search').fill('gibt es nicht')
    await page.getByText('Keine passenden Chats').waitFor()
    await page.locator('#search').fill('')
    await until(async () => await page.locator('.chat-row').count() === all, 'all chats again')
    await press('Weitere Aktionen')
    await page.getByRole('menuitem', { name: 'Chat löschen' }).click()
    await picture('8-delete')
    await page.getByRole('dialog').getByRole('button', { name: 'Chat löschen' }).click()
    await row('Quittenmus').waitFor({ state: 'detached' })
    await page.waitForSelector('.chat')
    await page.locator('.project').hover()
    await page.locator('.project').getByRole('button', { name: /Weitere Aktionen/ }).click()
    await page.getByRole('menuitem', { name: 'Projekt entfernen' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Projekt entfernen' }).click()
    await page.getByRole('heading', { name: 'Alles bereit für deinen ersten Chat' }).or(page.getByRole('heading', { name: 'Willkommen bei Pinbase Desktop' })).waitFor()
    assert.deepEqual(content(), before)
    assert.deepEqual(Object.keys(content()).sort(), ['bild.bin', 'einkauf.md', 'rezepte.md'])
    assert.equal(read('einkauf.md'), 'Milch (neu) (neu)\nBrot\nÄpfel\n')
    assert.equal(read('rezepte.md'), '# Rezepte\n\nPfannkuchen\n')
  })
})

scenario('9 Codex asks before everything, except for what the user has allowed for good', { picture: 'codex-asks', signedOut: ['claude'], rules: 'prefix_rule(pattern=["npm"], decision="allow")\n' }, async step => {
  const why = 'Codex liest Dateien mit Programmen. Deshalb fragt es hier auch beim Lesen.', rules = 'Was du in Codex dauerhaft erlaubt hast, läuft auch hier ohne Frage.'
  const locked = async () => {
    await page.locator('.compose').getByRole('button', { name: 'Fragt vor Änderungen' }).click()
    const read = page.getByRole('option', { name: /Nur lesen/ })
    await read.getByText('Geht mit Codex nicht, weil es zum Lesen Programme startet.').waitFor()
    assert.ok(await read.isDisabled())
    await page.keyboard.press('Escape')
  }
  await step('it says why, asks before it reads and cannot be held to reading only', async () => {
    await press('Ersten Chat beginnen')
    await page.locator('#folder').click()
    await locked()
    await write('#lesen')
    await sees(why)
    await sees(rules)
    for (const file of ['bild.bin', 'einkauf.md']) {
      await page.locator('.ask .what').getByText('Get-Content ' + file).waitFor()
      await allow()
    }
    await rests()
    await page.getByRole('button', { name: '2 Programme gestartet' }).waitFor()
    await picture('9-reading')
    await locked()
  })
  await step('what is allowed for good runs, files that could start something still ask', async () => {
    await write('#programm')
    await rests()
    await page.getByRole('button', { name: '1 Programm gestartet' }).waitFor()
    await chooseRights('Darf Dateien ändern')
    await write('#aendern')
    await until(() => read('einkauf.md').startsWith('Milch (neu)'), 'changes without a question')
    await rests()
    await write('#schluessel')
    await page.getByRole('heading', { name: 'Darf ich diese Datei anlegen?' }).waitFor()
    await page.locator('.ask').getByText('.env').waitFor()
    await press('Ablehnen')
    await rests()
    assert.ok(!('.env' in content()))
  })
  await step('it says so once, also after a new start', async () => {
    await quit()
    await window.restart(startCore())
    await write('#aendern')
    await until(() => read('einkauf.md').startsWith('Milch (neu) (neu)'), 'changes without a question')
    await rests()
    for (const text of [why, rules]) assert.equal(await page.getByText(text).count(), 1, text)
  })
})

// What the model of the local AI answers next. The last answer stays.
let answers
{
  const layer = 'sha256:aaaaaaaaaaaaaaaa', change = (old_text, new_text) => ({ calls: [call('edit_file', { path: 'einkauf.md', old_text, new_text })] })
  let fake, space, held
  const ollama = async t => fake = await fakeOllama(t, req => req.tools ? answers.length > 1 ? answers.shift() : answers[0]
    : { text: '{"task":"Die Einkaufsliste nach Regalen sortieren und Doppeltes streichen.","open":["Die Mengen in einkauf.md stehen noch nicht dabei."]}' },
  { name: 'qwen3:8b', layers: { [layer]: 5.2e9 },
    // Slower than the window is told about it
    async pull(done) { await delay(600); return !space ? { error: 'write: no space left on device' } : { hang: held && done >= 2.6e9 } } })

  scenario('1–8 with the local AI', { picture: 'local', signedOut: ['codex'], ollama }, async step => {
    space = false
    held = true
    await step('1 nothing is downloaded before the user asks for it, and it can be cancelled', async () => {
      await sees('Für kleine Aufgaben, ganz ohne Konto. Download: etwa 5 GB.')
      assert.equal(fake.pulls.length, 0)
      await press('Einrichten, Lokale KI')
      await sees('Zu wenig Platz auf dem PC. Gebraucht werden etwa 5 GB.')
      space = true
      await press('Einrichten, Lokale KI')
      await sees('2,6 von 5,2 GB geladen')
      await picture('1-loading')
      await press('Abbrechen, Lokale KI')
      await sees('Für kleine Aufgaben, ganz ohne Konto. Download: etwa 5 GB.')
      held = false
      await press('Einrichten, Lokale KI')
      await sees('Für kleine Aufgaben mit wenigen Dateien. Der Chat bleibt auf diesem PC.')
    })
    await step('2–4 every step opens down to the command and its output', async () => {
      answers = [reads('einkauf.md'), change('Brot\n', 'Brot\nButter\n'), { calls: [call('run_command', { command: 'echo fertig' })] }, { text: 'Butter steht jetzt auf der Liste.' }]
      await create('Setz Butter auf die Einkaufsliste', 'Lokale KI')
      await page.getByText('„Immer“ gilt nur für Dateien in diesem Ordner. Vor dem Start von Programmen frage ich weiter.').waitFor()
      await allow()
      await page.getByText('echo fertig').waitFor()
      assert.equal(await page.locator('.ask .hint').innerText(), 'Vor jedem Programm frage ich neu.')
      await allow()
      await sees('Butter steht jetzt auf der Liste.')
      assert.equal(read('einkauf.md'), 'Milch\nBrot\nButter\nÄpfel\n')
      await page.getByRole('button', { name: '1 Datei gelesen, 1 Datei geändert, 1 Programm gestartet' }).click()
      for (const text of ['Gelesen', 'Geändert', 'Gestartet']) await page.locator('button.step').filter({ hasText: text }).click()
      await page.locator('.box').nth(2).waitFor()
      assert.match((await page.locator('.box').allInnerTexts()).join('\n'), /Milch[^]*Butter[^]*echo fertig\s+fertig/)
      await picture('2-steps')
    })
    await step('3 no, always, and fewer rights in the middle of the work', async () => {
      const before = content()
      answers = [change('Butter', 'Margarine'), { text: 'Dann bleibt es so.' }]
      await write('Nimm Margarine')
      await page.waitForSelector('.ask')
      await press('Ablehnen')
      await sees('Dann bleibt es so.')
      assert.deepEqual(content(), before)
      answers = [change('Butter', 'Margarine'), { text: 'Jetzt steht Margarine da.' }]
      await write('Doch, bitte')
      await allow('In diesem Chat immer erlauben')
      await sees('Jetzt steht Margarine da.')
      answers = [reads('einkauf.md'), change('Margarine', 'Quark'), { text: 'Jetzt steht Quark da.' }]
      await write('Lieber Quark')
      await sees('Jetzt steht Quark da.')
      assert.equal(read('einkauf.md'), 'Milch\nBrot\nQuark\nÄpfel\n')
      answers = [{ text: 'Ich denke nach.', hang: true }]
      await write('Und jetzt sortieren')
      await sees('Ich denke nach.')
      await chooseRights(/Fragt vor Änderungen/)
      await page.locator('.note').getByText('Angehalten').waitFor()
    })
    await step('3 an answer that claims what did not happen is put right', async () => {
      answers = [{ text: 'Ich habe die Mengen in einkauf.md ergänzt.' }]
      await write('Schreib die Mengen dazu')
      await sees('Bei dieser Antwort wurde keine Datei geändert.')
    })
    await step('5 a message waits, a second chat waits for the model, stopping gives the text back', async () => {
      answers = [{ text: 'Ich zähle.', hang: true }]
      await write('Zähl bis tausend')
      await sees('Ich zähle.')
      await write('Und dann noch das')
      await page.locator('.queued').getByText('Und dann noch das').waitFor()
      await create('Was ist 6 mal 7?', 'Lokale KI')
      await sees('Wartet, bis ein anderer lokaler Chat fertig ist')
      await picture('5-waiting')
      answers = [{ text: '42' }]
      await row('Setz Butter').click()
      await page.locator('.queued').waitFor()
      await press('Anhalten')
      await page.waitForFunction(() => document.getElementById('message').value === 'Und dann noch das')
      await field().fill('')
      await row('Was ist').click()
      await sees('42')
    })
    await step('6 the core dies while it works, the conversation goes on', async () => {
      await row('Setz Butter').click()
      answers = [{ text: 'Ich lese noch.', hang: true }]
      await write('Lies alles')
      await sees('Ich lese noch.')
      await crash()
      await card('Pinbase Desktop wurde mitten in der Arbeit beendet.')
      answers = [{ text: 'Weiter geht es.' }]
      await press('Weiter')
      await sees('Weiter geht es.')
      assert.match(JSON.stringify(fake.requests.at(-1).messages), /Setz Butter auf die Einkaufsliste[^]*Quark/, 'the model still knows what was before')
    })
    await step('7 stuck: the task goes on with another AI', async () => {
      answers = [{ calls: [call('search_text', { text: 'Regal' })] }]
      await create('Sortiere die Einkaufsliste nach Regalen', 'Lokale KI')
      await page.getByRole('heading', { name: 'Die lokale KI kommt hier nicht weiter' }).waitFor()
      await page.getByText('Sie hat dreimal dasselbe versucht und dann angehalten. Geändert wurde nichts.').waitFor()
      await picture('7-stuck')
      await press('Mit Claude Code weitermachen')
      await page.waitForSelector('.create')
      assert.equal(await field().inputValue(), 'Sortiere die Einkaufsliste nach Regalen')
      assert.equal(await page.getByRole('radio', { name: /Claude Code/ }).getAttribute('aria-checked'), 'true')
      await press('Senden')
      await page.waitForSelector('.chat .own')
      await rests()
      await sees('Fertig.')
    })
    await step('7 full, with a summary for the next chat', async () => {
      answers = [{ text: 'Gelesen.', prompt: 5200 }]
      await create('Lies die Einkaufsliste', 'Lokale KI')
      await sees('Gelesen.')
      await write('Streich alles Doppelte. ' + 'Bitte genau hinsehen. '.repeat(60))
      await page.getByRole('heading', { name: 'Dieser Chat ist voll' }).waitFor()
      assert.deepEqual(await page.locator('.summary b').allInnerTexts(), ['Aufgabe:', 'Fertig:', 'Offen:'])
      await picture('7-full')
      await press('Mit Zusammenfassung weiter')
      await page.waitForSelector('.create')
      assert.match(await field().inputValue(), /^Aufgabe: Die Einkaufsliste[^]*\nFertig: [^]*\nOffen: Streich alles Doppelte\./)
      answers = [{ text: 'Von vorn.' }]
      await press('Senden')
      await sees('Von vorn.')
    })
    await step('8 deleting does not speak of a copy somewhere else', async () => {
      const count = await page.locator('.chat-row').count()
      await press('Weitere Aktionen')
      await page.getByRole('menuitem', { name: 'Chat löschen' }).click()
      assert.equal(await page.getByRole('dialog').locator('p').innerText(), 'Diesen Chat löschen? Die Dateien im Ordner bleiben.')
      await page.getByRole('dialog').getByRole('button', { name: 'Chat löschen' }).click()
      await until(async () => await page.locator('.chat-row').count() === count - 1, 'the chat is gone')
    })
  })

  scenario('11 all three, in English, dark and without a mouse', { picture: 'english', lang: 'en', dark: true, ollama }, async step => {
    space = true
    held = false
    const key = (...keys) => keys.reduce((before, key) => before.then(() => page.keyboard.press(key)), Promise.resolve())
    const focused = () => page.evaluate(() => {
      const { activeElement: at } = document
      return (at.getAttribute('aria-label') ?? at.innerText).replace(/\s+/g, ' ').trim()
    })
    /** Goes on with Tab until the focus is on something with this name. */
    async function to(name, way = 'Tab') {
      for (let i = 0; i < 80; i++) {
        const now = await focused()
        if (typeof name === 'string' ? now === name : name.test(now)) return
        await key(way)
      }
      assert.fail(`${name} cannot be reached, the focus is on ${await focused()}`)
    }
    /** Every text of the window that is still German */
    async function german() {
      const seen = await page.locator('body').innerText()
      const own = Object.values(texts).filter(([de, en]) => de !== en).flatMap(([de]) => de.split(' | ')).filter(text => text.length > 6 && !text.includes('{'))
      assert.deepEqual(own.filter(text => seen.includes(text)), [])
    }
    const answered = text => page.locator('.stream').getByText(text, { exact: true }).last().waitFor()

    await step('the first start', async () => {
      await page.getByRole('heading', { name: 'Ready for your first chat' }).waitFor()
      await to('Set up, Local AI')
      await key('Enter')
      await until(async () => await page.locator('.agent .ready').count() === 3, 'all three are ready', 20_000)
      await german()
      await picture('1-ready')
      await to('Start your first chat', 'Shift+Tab')
      await key('Enter')
      await page.waitForSelector('.create')
      await to('Choose folder', 'Shift+Tab')
      await key('Enter')
      await page.getByLabel('Project name').waitFor()
    })
    for (const [i, name] of ['Claude Code', 'Codex', 'Local AI'].entries()) await step(`a chat with ${name}`, async () => {
      if (i) {
        await key('Control+n')
        await page.waitForSelector('.create')
      }
      answers = [reads('einkauf.md'), change('Milch', 'Milch (local)'), { text: 'All done.' }]
      await to(/^(Claude Code|Codex|Local AI) For/, 'Shift+Tab')
      while (!(await focused()).startsWith(name)) await key('ArrowDown')
      await german()
      await to('Message')
      await page.keyboard.type('#lesen #aendern')
      await key('Enter')
      if (name === 'Codex') for (const file of ['bild.bin', 'einkauf.md']) {
        await page.locator('.ask .what').getByText('Get-Content ' + file).waitFor()
        await german()
        await page.waitForTimeout(700)
        await to('Allow', 'Shift+Tab')
        await key('Enter')
      }
      await page.getByRole('heading', { name: 'May I change this file?' }).waitFor()
      assert.match(await page.locator('.ask').innerText(), /May I change this file\?[^]*einkauf\.md/)
      assert.match(await page.locator('.ask .hint').innerText(), /I will still ask before running programs/)
      await german()
      if (!i) await picture('3-ask')
      await page.waitForTimeout(700)
      await to('Allow', 'Shift+Tab')
      await key('Enter')
      await answered(name === 'Local AI' ? 'All done.' : 'Fertig.')
      await until(async () => await shown() === '', 'the chat comes to rest')
      await until(async () => await focused() === 'Message', 'the focus is back in the field')
      await to({ Codex: 'Changed 1 file, ran 2 programs', 'Local AI': 'Read 1 file, changed 1 file' }[name] ?? 'Read 2 files, changed 1 file', 'Shift+Tab')
      await key('Enter')
      await to(/^Done Changed einkauf\.md/)
      await key('Enter')
      await page.locator('.box .diff').waitFor()
      await german()
      await picture(`4-${name}`)
    })
    await step('rights, stopping, a drawing, renaming and deleting', async () => {
      answers = [{ text: 'Thinking.', hang: true }]
      await to('Message')
      await page.keyboard.type('Count')
      await key('Enter')
      await answered('Thinking.')
      await key('Escape')
      await page.locator('.note').getByText('Stopped').waitFor()
      await to('Asks before changes')
      await key('Enter', 'ArrowDown', 'Enter')
      await page.locator('.compose').getByText('Can change files').waitFor()
      draw('menu/current/index.html', '<title>Menu</title><p>Hello')
      await to('Drawings', 'Shift+Tab')
      await key('Enter')
      await to(/^Menu/)
      await key('Enter')
      await drawing().getByText('Hello').waitFor()
      await german()
      await picture('10-drawing')
      await key('Escape', 'Escape')
      await page.locator('.drawings').waitFor({ state: 'detached' })
      await to('More actions')
      await key('Enter', 'Enter')
      await until(async () => await focused() === 'Rename chat', 'the field for the name')
      await page.keyboard.type('Shopping')
      await key('Enter')
      await row('Shopping').waitFor()
      await to('More actions', 'Shift+Tab')
      await key('Enter', 'ArrowDown', 'Enter')
      await page.getByRole('dialog').waitFor()
      await german()
      await to('Delete chat', 'Shift+Tab')
      await key('Enter')
      await row('Shopping').waitFor({ state: 'detached' })
      await key('Control+k')
      assert.equal(await focused(), 'Search chats')
    })
  })
}

function draw(name, text) {
  const file = join(folder, 'design', name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const drawing = () => page.frameLocator('.sheet iframe').locator('body')

scenario('10 drawings', { picture: 'drawings' }, async step => {
  await step('a drawing appears by itself, large and with its versions', async () => {
    await create('#lesen', 'Claude Code')
    await rests()
    await press('Zeichnungen')
    await sees('Noch keine Zeichnungen in diesem Projekt')
    draw('test/current/index.html', '<title>Speisekarte</title><p>Erster Stand')
    await page.getByRole('button', { name: /^Speisekarte/ }).click()
    await drawing().getByText('Erster Stand').waitFor()
    draw('test/variants/2026-12-28-mit-bild/index.html', '<p>Mit Bild')
    await page.locator('.version').nth(1).click()
    await drawing().getByText('Mit Bild').waitFor()
    await page.locator('.version').getByText('Aktuell').click()
    await drawing().getByText('Erster Stand').waitFor()
    await picture('10-large')
    await press('Alle Zeichnungen')
  })
  await step('a hostile one stays locked in', async () => {
    const hostile = await hostilePage()
    try {
      draw('angriff/current/index.html', hostile.html)
      await page.getByRole('button', { name: /^Angriff/ }).click()
      hostile.judge(await drawing().locator('#t:not(:text-is("start"))').innerText())
      await page.waitForTimeout(1500)
      assert.deepEqual([window.seen.strays, window.seen.dropped, hostile.packets, context.pages().length], [[], [], 0, 1])
      window.seen.errors.length = 0 // Chromium names what it has blocked
    } finally { hostile.close() }
    await press('Zeichnungen schließen')
  })
  await step('a drawing goes along with a message and opens from there', async () => {
    picks = ({ kind }) => [kind === 'files' ? join(folder, 'design/test/current/index.html') : folder]
    await press('Datei anhängen')
    await page.locator('.compose .chip').getByText('Speisekarte').waitFor()
    await write('#anhang')
    await rests()
    await page.locator('.own').getByRole('button', { name: 'Speisekarte' }).click()
    await drawing().getByText('Erster Stand').waitFor()
    await press('Zeichnungen schließen')
  })
})

scenario('12 a key on this PC', { picture: 'key', signedOut: ['claude'], key: true }, async step => {
  const keys = () => rows('claude', 'starts.jsonl').map(({ keys }) => keys.length)
  await step('the first message asks, and the key works without a sign-in', async () => {
    await press('Neuer Chat')
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').waitFor()
    await page.getByRole('radio', { name: /^Claude Code/ }).click()
    await field().fill('#umgebung')
    await press('Senden')
    await page.getByRole('radio', { name: /API-Schlüssel/ }).click()
    await press('Speichern und senden')
    await page.waitForSelector('.ask')
    assert.match(await page.locator('.ask .what').innerText(), /^set •••$/)
    await allow()
    await sees('In der Umgebung steht ••• und sonst nichts.')
    await rests()
    await page.locator('.by-key').waitFor()
    assert.deepEqual(keys(), [1])
  })
  await step('the key is nowhere in the window and in no file of the chats', async () => {
    await page.locator('.steps-head').first().click()
    await page.locator('button.step').first().click()
    await sees(/KEY=•••/)
    assert.equal((await page.content()).includes('sk-erfunden-'), false)
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
    assert.ok(files.length > 2)
    for (const file of files) assert.equal(readFileSync(file, 'utf8').includes('sk-erfunden-'), false, file)
  })
  await step('without the key the chat says so, and goes on with the account after a click', async () => {
    options.key = false
    await crash()
    await sees('Der API-Schlüssel ist nicht mehr auf diesem PC')
    await field().fill('#erinnern')
    await press('Senden')
    await page.waitForTimeout(300)
    assert.deepEqual([keys(), await field().inputValue()], [[1], '#erinnern'])
    await press('Mit deinem Claude-Abo weiter')
    await page.locator('.by-key').waitFor({ state: 'detached' })
    await field().press('Enter')
    await page.locator('.notice').getByRole('button', { name: 'Anmelden' }).click()
    await until(() => window.seen.consoles.length, 'the window for signing in')
    finishSignIn('claude')
    await page.locator('.notice').waitFor({ state: 'detached' })
    await field().press('Enter')
    await sees(/^Bisher: #umgebung #erinnern$/)
    await rests()
    assert.deepEqual(keys(), [1, 0])
  })
})

scenario('12 the account although there is a key on this PC', { picture: 'account', signedOut: ['claude'], key: true }, async step => {
  await step('signing in on the way keeps Claude Code, and Enter sends the message there', async () => {
    await press('Neuer Chat')
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').waitFor()
    await page.getByRole('radio', { name: /^Claude Code/ }).click()
    await field().fill('#text')
    await press('Senden')
    await page.getByRole('radio', { name: 'Mit deinem Claude-Abo' }).waitFor()
    await press('Speichern und senden')
    const notice = page.locator('.notice')
    await notice.getByRole('button', { name: 'Anmelden' }).click()
    await notice.getByRole('button', { name: 'Erneut öffnen' }).waitFor()
    await picture('12-signing')
    assert.equal(await field().inputValue(), '#text')
    finishSignIn('claude')
    await notice.waitFor({ state: 'detached' })
    await field().press('Enter')
    await sees(/^Fertig\./)
    await rests()
    assert.match(await page.locator('.who').innerText(), /Claude Code/)
    assert.equal(await page.locator('.by-key').count(), 0)
    assert.deepEqual(rows('claude', 'starts.jsonl').map(({ keys }) => keys.length), [0])
  })
})
