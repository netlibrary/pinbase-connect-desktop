// The page, the real core and the real adapter together, only Claude Code itself is played by fake-claude.mjs.
// By hand: node --test chat/test/all.e2e.mjs
// WORK=<folder> says where the chats and the project go, PICTURES=<folder> keeps pictures.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium, openWindow } from './window.mjs'

const work = process.env.WORK ?? tmpdir()
mkdirSync(work, { recursive: true })
const base = realpathSync.native(mkdtempSync(join(work, 'all-')))
const root = join(base, 'chats'), config = join(base, 'claude-config'), fake = join(config, 'fake'), signedOut = join(fake, 'signed-out')
const outside = readdirSync(work)
let folder = join(base, 'rezeptbuch')
mkdirSync(folder)
mkdirSync(fake, { recursive: true })
writeFileSync(signedOut, '')
writeFileSync(join(folder, 'einkauf.md'), 'Milch\nBrot\nÄpfel\n')
writeFileSync(join(folder, 'rezepte.md'), '# Rezepte\n\nPfannkuchen\n')
writeFileSync(join(folder, 'bild.bin'), Buffer.from([0, 1, 2, 255, 13, 10, 0]))

/** Every file of the project with its bytes */
const content = () => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => [entry.name, readFileSync(join(entry.parentPath, entry.name), 'base64')]))
const read = name => readFileSync(join(folder, name), 'utf8')
const starts = () => readFileSync(join(fake, 'starts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).args)
const following = (args, name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
const alive = pid => { try { return process.kill(pid, 0) } catch { return false } }
const until = async (found, what, ms = 8000) => {
  for (const end = Date.now() + ms; !await found();) {
    assert.ok(Date.now() < end, what)
    await new Promise(done => setTimeout(done, 50))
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

const started = new Set()
let served, core, window, page, picks = () => [folder]
const problems = []
function startCore() {
  const child = spawn(process.execPath, [fileURLToPath(new URL('serve.mjs', import.meta.url)), '--root', root, '--lang', 'de', '--agents', 'programs', '--config', config],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  child.stderr.on('data', data => problems.push(String(data)))
  child.stdin.on('error', () => {})
  const lines = createInterface({ input: child.stdout })
  started.add(child.pid)
  served = child
  return core = { write: line => child.stdin.write(line + '\n'), listen: take => lines.on('line', take) }
}
const host = message => core.write(JSON.stringify(message))
const gone = child => child.exitCode !== null || child.signalCode !== null ? null : new Promise(done => child.once('exit', done))

let browser, context
async function open() {
  window = await openWindow(context, { core, picks: message => picks(message) })
  page = window.page
  await page.waitForSelector('.columns')
}
before(async () => {
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  startCore()
  await open()
})
after(async () => {
  await browser?.close()
  if (served && gone(served)) served.kill()
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** What the user does in the window for signing in: The program runs in it and ends. */
function finishSignIn() {
  const { exe, args } = window.seen.consoles.at(-1)
  execFileSync(exe, args, { env: { ...process.env, CLAUDE_CONFIG_DIR: config }, windowsHide: true })
  host({ host: 'consoleEnd', agent: 'claude' })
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
const picture = name => process.env.PICTURES && page.screenshot({ path: join(process.env.PICTURES, `all-${name}.png`) })
async function create(text) {
  await page.locator('.sidebar').getByRole('button', { name: 'Neuer Chat' }).click()
  await page.waitForSelector('.create')
  await write(text)
  await page.waitForSelector('.chat .own')
}

test('1–8 with Claude Code', async t => {
  let ok = true
  /** Every step needs the ones before it. */
  const step = (name, run) => t.test(name, { skip: !ok }, async () => {
    ok = false
    await run().catch(async error => {
      await picture('failed')
      throw error
    })
    assert.deepEqual(window.seen.errors, [])
    assert.deepEqual(window.seen.strays, [])
    ok = true
  })

  await step('1 first start and signing in', async () => {
    await page.getByRole('heading', { name: 'Willkommen bei Pinbase Desktop' }).waitFor()
    assert.ok(await page.getByRole('button', { name: 'Ersten Chat beginnen' }).isDisabled())
    const signIn = page.locator('.agent').getByRole('button', { name: /Anmelden/ })
    await signIn.click()
    await page.getByText('Melde dich in dem Fenster an').waitFor()
    assert.deepEqual(window.seen.consoles.at(-1).args.slice(-2), ['auth', 'login'])
    await page.locator('.agent').getByRole('button', { name: /Abbrechen/ }).click()
    await signIn.waitFor()
    assert.equal(window.seen.consoles.at(-1).exe, undefined, 'the window for signing in is closed')
    await signIn.click()
    await page.getByText('Melde dich in dem Fenster an').waitFor()
    finishSignIn()
    await page.getByText('Mit deinem Claude-Konto angemeldet').waitFor()
    await picture('1-ready')
  })

  await step('2 a folder, a name and a first chat', async () => {
    await press('Ersten Chat beginnen')
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').fill('Meine Rezepte')
    await write('#lesen')
    await page.waitForSelector('.chat')
    await until(async () => await shown() === 'Arbeitet' || await page.getByText('Fertig.').count(), 'the sidebar says that it works')
    await rests()
    await page.locator('.project').getByText('Meine Rezepte').waitFor()
    await page.getByRole('button', { name: '2 Dateien gelesen' }).click()
    await page.getByRole('button', { name: /Gelesen einkauf\.md/ }).click()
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
    await page.getByRole('button', { name: 'Darf Dateien ändern' }).click()
    await page.getByRole('option', { name: /Fragt vor Änderungen/ }).click()
    await page.locator('.note').getByText('Angehalten').waitFor()
    await page.locator('.compose').getByText('Fragt vor Änderungen').waitFor()
    assert.equal(read('einkauf.md'), 'Milch (neu) (neu)\nBrot\nÄpfel\n')
  })

  await step('4 programs ask every time, long output is shortened', async () => {
    await page.getByRole('button', { name: 'Fragt vor Änderungen' }).click()
    await page.getByRole('option', { name: 'Darf Dateien ändern' }).click()
    await write('#programm')
    await page.getByRole('heading', { name: 'Darf ich dieses Programm starten?' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'In diesem Chat immer erlauben' }).count(), 0)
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

  let child
  await step('5 a message waits, the window closes and opens, stopping gives the text back', async () => {
    await write('#lang')
    await until(async () => existsSync(join(fake, 'child.pid')), 'a program runs')
    child = Number(readFileSync(join(fake, 'child.pid'), 'utf8'))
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

  /** The user quits Pinbase. */
  const quit = async () => {
    const programs = family(served.pid)
    const end = gone(served)
    host({ host: 'quit' })
    await end
    assert.equal(served.exitCode, 0)
    await allGone(programs, 'Claude Code is gone too')
  }
  const crash = async () => {
    const programs = family(served.pid)
    const end = gone(served)
    served.kill()
    await end
    await allGone(programs, 'Claude Code ends with the core')
    await window.restart(startCore())
  }
  await step('6 the core dies while it works', async () => {
    await write('#langsam')
    await page.getByText('Ein Wort folgt.').last().waitFor()
    const session = following(starts().at(-1), '--resume') ?? following(starts().at(-1), '--session-id')
    await crash()
    await card('Pinbase Desktop wurde mitten in der Arbeit beendet.')
    assert.ok(await page.getByText('#lang', { exact: true }).count(), 'the history is still there')
    await picture('6-broken')
    await press('Weiter')
    await rests()
    assert.ok(starts().at(-1).includes('--resume'))
    assert.ok(starts().at(-1).includes(session))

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
    await card('Dein Kontingent bei Claude Code ist aufgebraucht. Weiter geht es')
    await write('Weiter so')
    await rests()

    await write('#offline')
    await card('Keine Verbindung zu Claude Code')
    await press('Noch einmal versuchen')
    await rests()
    assert.equal(await page.locator('.own').getByText('#offline').count(), 1, 'trying again does not repeat the message')

    await write('#anmeldung')
    await card('Du bist bei Claude Code nicht angemeldet')
    const windows = window.seen.consoles.length
    await page.locator('.card.end').last().getByRole('button', { name: /Anmelden/ }).click()
    await until(() => window.seen.consoles.length > windows, 'the window for signing in')
    finishSignIn()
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
    assert.equal(await field().inputValue(), '#zulang', 'the text is back')
    await field().fill('')

    await write('#verloren')
    await card('Claude Code kennt diesen Chat nicht mehr.')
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

  await step('nothing is left over', async () => {
    await quit()
    await until(() => [...started, child].every(pid => !alive(pid)), 'all processes are gone')
    assert.deepEqual(readdirSync(base).sort(), ['chats', 'claude-config', 'umgezogen'])
    assert.deepEqual(readdirSync(work).filter(name => !outside.includes(name)), [])
    assert.deepEqual(problems, [])
  })
})
