// The drawn pictures as messages of the core, plus the cards nobody has drawn.
import { fileURLToPath } from 'node:url'
import { openDrawings } from '../drawings.mjs'

const minutes = 60_000
const VEREIN = 'D:\\Arbeit\\vereinsseite', FOTO = 'D:\\Arbeit\\foto-helfer', REZEPT = 'D:\\Arbeit\\rezeptbuch', RECHNUNG = 'D:\\Arbeit\\rechnungen'

export const ready = agent => ({ agent, state: 'ready', account: agent === 'local' ? null : 'plan' })
const all = ['claude', 'codex', 'local'].map(ready)
const setup = { agent: 'local', state: 'setup', account: null, total: 5.2e9 }
const loading = { agent: 'local', state: 'loading', account: null, done: 1.92e9, total: 5.2e9 }
const login = agent => ({ agent, state: 'login', account: null })
/** There is a key for Claude Code on this PC. */
const keyed = values => [{ ...ready('claude'), key: true, choice: null, ...values }, ready('codex'), ready('local')]

const project = (id, name, path, more) => ({ id, name, folders: [{ path, missing: false }], open: true, drawings: null, ...more })
const projects = () => [
  project('verein', 'Vereinsseite', VEREIN), project('foto', 'Foto-Helfer', FOTO), project('rezept', 'Rezeptbuch', REZEPT),
  project('rechnung', 'Rechnungsvorlage', RECHNUNG, { open: false })
]

const chat = (id, project, folder, agent, title, order, more) => ({
  id, project, folder, title, agent, key: false, rights: 'ask', state: 'idle', why: null, since: null, updated: Date.now() - order * minutes, unread: false,
  fill: null, slow: null, queued: null, ...more
})
const chats = (changes = {}) => [
  chat('termine', 'verein', VEREIN, 'claude', 'Monatsansicht für Termine', 1, { rights: 'write', state: 'working', since: Date.now() - 2.2 * minutes }),
  chat('lade', 'verein', VEREIN, 'codex', 'Startseite lädt zu langsam', 2),
  chat('anleitung', 'verein', VEREIN, 'local', 'Anleitung für neue Helfer', 3, { state: 'full', fill: 100 }),
  chat('bilder', 'verein', VEREIN, 'claude', 'Bilder kleiner speichern', 4),
  chat('fotos', 'foto', FOTO, 'local', 'Fotos ohne Datum auslassen', 1, { state: 'asking', since: Date.now(), fill: 38 }),
  chat('ordnen', 'foto', FOTO, 'codex', 'Ordner nach Jahr anlegen', 2),
  chat('einkauf', 'rezept', REZEPT, 'local', 'Einkaufsliste sortieren', 1, { state: 'held', why: 'stuck', fill: 29 })
].map(entry => ({ ...entry, ...changes[entry.id] }))

/** Numbers the entries of a history. */
const history = entries => entries.map((entry, n) => ({ i: n + 1, at: Date.now(), ...entry }))
const user = (text, files = []) => ({ t: 'user', text, files })
const text = text => ({ t: 'text', text })
const step = (kind, target, more) => ({ t: 'step', kind, target, state: 'done', more: false, ...more })
const end = (code, more) => ({ t: 'end', code, changed: 'none', ...more })

const photos = user('Manche Fotos haben kein Aufnahmedatum. Überspring sie und sag am Ende, wie viele es waren.')
const change = {
  path: 'umbenennen.py', kind: 'edit', added: 4, removed: 1, cut: 0,
  lines: [
    [' ', 41, 'for bild in bilder:'], ['-', 42, '    datum = aufnahmedatum(bild)'], ['+', 42, '    datum = aufnahmedatum(bild, sonst=None)'],
    ['+', 43, '    if datum is None:'], ['+', 44, '        uebersprungen += 1'], ['+', 45, '        continue'], [' ', 46, '    umbenennen(bild, datum)']
  ]
}
const SORT = 'Sortiere die Zutaten in der Einkaufsliste nach Abteilung, also Gemüse, Kühlregal und Trockenes.'
const SUMMARY = 'Aufgabe: Eine kurze Anleitung für neue Helfer schreiben, ohne Fachwörter.\nFertig: Anmelden und Termine eintragen, beides in anleitung.md.\nOffen: Fotos hochladen. Danach die Anleitung auf der Seite „Mithelfen“ verlinken.'

const running = history([
  user('Auf der Terminseite ist bisher nur eine lange Liste. Ich hätte gern oben den Monat zum Anklicken und darunter die nächsten Termine.', [{ name: 'index.html', kind: 'path', drawing: { theme: 'terminseite', name: 'Terminseite' } }]),
  text('Ich sehe mir zuerst die Zeichnung und die jetzige Seite an.'),
  step('drawing', 'design/terminseite/current/index.html'), ...['termine.html', 'termine.css', 'seite.js', 'termine.json'].map(name => step('read', name)),
  text('Alle Termine stehen schon an einer Stelle. Ich baue den Monat neu und lasse die Liste darunter, so wie in der Zeichnung.'),
  step('change', 'monat.js', { change: 'add', added: 84, removed: 0, more: true }), step('change', 'termine.html', { change: 'edit', added: 12, removed: 31, more: true }),
  step('program', 'npm test', { label: 'Prüft die Seite im Browser', state: 'running' })
])
const asksFile = history([
  photos, step('read', 'umbenennen.py'), step('read', 'datum.py'),
  text('Bei Fotos ohne Datum bricht das Programm bisher ab. Mit dieser Änderung überspringt es sie und zählt mit.'),
  step('change', 'umbenennen.py', { change: 'edit', state: 'running' }), { t: 'ask', step: 5, kind: 'file', changes: [change], always: true, state: 'open' }
])
const asksProgram = history([
  photos, step('read', 'umbenennen.py'), step('read', 'datum.py'), step('change', 'umbenennen.py', { change: 'edit', added: 4, removed: 1, more: true }),
  text('Die Änderung ist drin. Ich möchte sie einmal zur Probe laufen lassen. Dabei wird noch kein Foto umbenannt.'),
  step('program', 'python umbenennen.py --probe', { state: 'running' }),
  { t: 'ask', step: 6, kind: 'program', command: 'python umbenennen.py --probe', always: false, state: 'open' }
])
const finished = history([
  photos, step('read', 'umbenennen.py', { more: true }), step('read', 'datum.py', { more: true }),
  step('change', 'umbenennen.py', { change: 'edit', added: 4, removed: 1, more: true }),
  step('program', 'python umbenennen.py --probe', { ms: 2100, more: true }),
  text('Fertig. Fotos ohne Datum werden jetzt übersprungen. In der Probe waren es 3 von 128. Umbenannt ist noch nichts.')
])
const details = {
  2: { text: 'import os\n\nfor bild in bilder:\n    datum = aufnahmedatum(bild)\n' }, 3: { text: 'def aufnahmedatum(bild):\n    ...\n' }, 4: { changes: [change] },
  5: { command: 'python umbenennen.py --probe', output: '128 Fotos gefunden\n125 bekommen einen neuen Namen\n  3 ohne Datum übersprungen\nProbe beendet, nichts umbenannt' }
}

/** One chat of Claude Code or another agent that has ended with this entry */
const ended = (entry, values, more = {}) => ({
  projects: projects(), agents: more.agents ?? all, open: 'bilder',
  chats: chats({ bilder: { state: 'held', why: entry.code, ...values } }),
  histories: { bilder: history([user('Speichere alle Bilder im Ordner kleiner.'), step('read', 'bilder.md'), text('Ich fange mit den größten an.'), ...more.before ?? [], entry]) },
  ...more.scene
})

/** What a scene has to do before its picture is taken. */
const click = (...names) => async page => {
  for (const name of names) await page.getByRole('button', { name }).first().click()
}

/** Opens the drawings, or the first one large. Waits until every page in there has come. */
const look = large => async page => {
  await page.locator('#drawings').click()
  await page.locator('.theme, .none').first().waitFor()
  if (large) await page.locator('.theme').first().click()
  await page.waitForTimeout(300)
  await Promise.all(page.frames().slice(1).map(frame => frame.waitForLoadState().catch(() => {})))
  await page.waitForTimeout(100)
}
/** Topics in the folder "drawings" and how many days ago they have changed */
const drawn = { terminseite: 0, startseite: 1, menue: 3, 'mitglied-werden': 10, farben: 17, anfahrt: 22 }

export const scenes = {
  DeskChat: { open: 'termine', histories: { termine: running } },
  DeskNeu: {
    open: 'lade', histories: { lade: [] }, form: { project: 'rezept', folder: REZEPT, agent: 'claude', rights: 'ask', text: SORT },
    async act(page) { await page.getByRole('button', { name: 'Neuer Chat' }).click() }
  },
  DeskErlauben: { open: 'fotos', histories: { fotos: asksFile } },
  DeskProgramm: { open: 'fotos', chats: chats({ fotos: { fill: 44 } }), histories: { fotos: asksProgram } },
  DeskSchritte: {
    open: 'fotos', chats: chats({ fotos: { state: 'idle', fill: 47 } }), histories: { fotos: finished }, details,
    act: click(/2 Dateien gelesen/, /Gestartet/)
  },
  DeskAngehalten: {
    open: 'einkauf', histories: { einkauf: history([user(SORT), step('read', 'einkaufsliste.md'), text('Ich lese die Einkaufsliste und ordne die Zutaten den Abteilungen zu.'), end('stuck', { why: 'repeat' })]) }
  },
  DeskVoll: {
    open: 'anleitung', histories: {
      anleitung: history([
        user('Jetzt noch der Abschnitt zu den Terminen. Bitte Schritt für Schritt.'), step('read', 'anleitung.md'), step('change', 'anleitung.md', { change: 'edit' }),
        text('Der Abschnitt „Termine eintragen“ steht in der Anleitung. Er hat fünf Schritte und erklärt auch, wie man einen Termin wieder löscht.'),
        user('Super. Dann fehlt noch, wie man Fotos hochlädt.'), end('full', { summary: SUMMARY })
      ])
    }
  },
  DeskErsterStart: { projects: [], chats: [], agents: [ready('claude'), ready('codex'), setup] },
  DeskAnmelden: { projects: [], chats: [], agents: [ready('claude'), login('codex'), loading] },
  DeskLaden: { projects: [], chats: [], agents: [ready('claude'), ready('codex'), loading] },
  DeskErsterChat: { projects: [], chats: [], agents: [ready('claude'), ready('codex'), setup], act: click('Neuer Chat') },
  DeskErsterOrdner: { projects: [], chats: [], agents: [ready('claude'), ready('codex'), setup], act: click('Neuer Chat', 'Ordner wählen') }
}
scenes.DeskWeiter = { ...scenes.DeskVoll, act: click('Mit Zusammenfassung weiter') }
Object.assign(scenes, {
  DeskThemen: { ...scenes.DeskChat, drawn, act: look() },
  DeskZeichnungen: { ...scenes.DeskChat, drawn, act: look(true) },
  DeskOhneZeichnungen: { ...scenes.DeskErlauben, drawn: {}, act: look() }
})
scenes.DeskDunkel = { ...scenes.DeskZeichnungen, dark: true }

/** A first message that cannot go before the user has chosen. wordless: act works in every language. */
const asksKey = agents => ({
  chats: [], agents, form: { project: 'rezept', folder: REZEPT, agent: 'claude', rights: 'ask', text: SORT }, refused: { 'chat.create': 'account' }, wordless: true,
  async act(page) {
    await page.locator('#message').press('Enter')
    await page.locator('.account, .notice').waitFor()
  }
})
const plainChat = history([user('Warum sind die Bilder so groß?'), text('Sie kommen direkt aus der Kamera. Ich kann sie für die Seite verkleinern.')])
const many = { ...change, path: 'src/termine.js' }
Object.assign(scenes, {
  login: ended(end('login'), {}, { agents: [login('claude'), ready('codex')] }),
  loginDone: ended(end('login'), {}),
  limit: ended(end('limit', { until: Date.now() + 90 * minutes }), {}),
  limitOver: ended(end('limit', { until: Date.now() - 5 * minutes }), {}),
  limitAlone: ended(end('limit'), {}, { agents: [ready('claude')] }),
  credit: ended(end('credit'), {}),
  busy: ended(end('busy'), {}),
  offline: ended(end('offline'), {}),
  offlineLocal: ended(end('offline'), { agent: 'local' }, { agents: [ready('claude'), { agent: 'local', state: 'off', account: null }] }),
  model: ended(end('model'), {}),
  modelLocal: ended(end('model'), { agent: 'local' }, { agents: [ready('claude'), setup] }),
  old: ended(end('old'), {}, { agents: [{ agent: 'claude', state: 'old', account: null, guide: 'https://example.com/claude' }] }),
  failed: ended(end('failed'), {}),
  broken: ended(end('broken', { changed: 'maybe' }), {}),
  input: ended(end('input'), {}, { scene: { drafts: { bilder: { text: 'Sehr langer Text', files: [] } } } }),
  lost: ended(end('lost'), { state: 'lost' }),
  fullPlain: ended(end('full'), { state: 'full' }),
  stopped: ended(end('stopped', { changed: 'maybe' }), { state: 'idle', why: null }, { before: [step('read', 'fotos.md'), step('program', 'npm run kleiner', { state: 'stopped' })] }),
  stuckChanged: ended(end('stuck', { why: 'steps', changed: 'some' }), { agent: 'local' }, { agents: [ready('codex'), ready('local')] }),
  folder: ended(end('folder'), {}, { scene: { projects: projects().map(p => p.id === 'verein' ? { ...p, folders: [{ path: VEREIN, missing: true }] } : p) } }),
  missing: { open: 'lade', histories: { lade: history([user('Warum lädt die Startseite so langsam?'), text('Zwei Bilder sind sehr groß.')]) }, projects: projects().map(p => p.id === 'verein' ? { ...p, folders: [{ path: VEREIN, missing: true }] } : p) },
  queued: {
    open: 'termine', histories: { termine: running },
    chats: chats({ termine: { queued: { text: 'Bitte auch den Feiertag am 6. Januar eintragen.', files: [{ name: 'feiertage.txt', kind: 'text' }] } }, lade: { rights: 'write', state: 'working', since: Date.now(), unread: true }, bilder: { unread: true } })
  },
  slow: { open: 'termine', chats: chats({ termine: { slow: 'offline' } }), histories: { termine: running.slice(0, 1) } },
  askMany: {
    open: 'ordnen', chats: chats({ ordnen: { state: 'asking', since: Date.now() } }),
    histories: { ordnen: history([
      user('Lege die Ordner an.'), { t: 'note', code: 'askRead' }, { t: 'note', code: 'ownRules' }, step('change', 'a', { state: 'running' }), step('other', undefined, { label: 'Kalender', state: 'running' }),
      { t: 'ask', step: 4, kind: 'file', always: true, state: 'open', changes: [many, { path: 'neu.txt', kind: 'add', added: 1, removed: 0, cut: 0, lines: [['+', 1, 'Hallo']] }, { path: 'alt.txt', to: 'archiv/alt.txt', kind: 'move', added: 0, removed: 0, cut: 0, lines: [] }] },
      { t: 'ask', step: 5, kind: 'other', label: 'Kalender', detail: '{\n  "tag": "Montag"\n}', always: false, state: 'open' }
    ]) }
  },
  askLong: {
    open: 'bilder', chats: chats({ bilder: { state: 'asking', since: Date.now() } }),
    histories: { bilder: history([user('Bau die Seite um.'), step('change', 'seite.html', { state: 'running' }), { t: 'ask', step: 2, kind: 'file', always: true, state: 'open',
      changes: [{ path: 'seite.html', kind: 'edit', added: 40, removed: 0, cut: 0, lines: Array.from({ length: 40 }, (_, n) => ['+', n + 1, n ? `Zeile ${n}` : `// ok${' '.repeat(600)}loeschen("alles")`]) }] }]) }
  },
  askOutside: {
    open: 'bilder', chats: chats({ bilder: { state: 'asking', since: Date.now() } }),
    histories: { bilder: history([user('Schreib es auf.'), step('change', 'x', { state: 'running' }), { t: 'ask', step: 2, kind: 'file', always: false, outside: true, state: 'open', changes: [{ path: 'C:\\Users\\ich\\Desktop\\notiz.txt', kind: 'add', added: 2, removed: 0, cut: 12, lines: [['+', 1, 'Erste Zeile'], ['+', 2, 'x'.repeat(300)]] }] }]) }
  },
  markdown: {
    open: 'bilder', histories: { bilder: history([user('Erklär mir das.\nMit Beispiel.'), text('# So geht es\n\nDie Bilder liegen in `bilder/`. **Wichtig:** Das Original bleibt, siehe [Anleitung](https://example.com/hilfe).\n\n1. Ordner öffnen\n2. Größe prüfen\n   - bis 2 MB: nichts tun\n   - darüber: verkleinern\n\n## Beispiel\n\n```js\nconst breite = 1600 // so breit wird ein Bild höchstens, auch auf großen Bildschirmen und im Ausdruck\nsave(bild, { breite })\n```\n\n| Bild | vorher | nachher |\n|---|---:|---:|\n| start.jpg | 4,2 MB | 380 KB |\n| team.jpg | 3,1 MB | 290 KB |\n\n> Tipp: Danach die Seite neu laden.\n\nFertig.')]) }
  },
  // The last note is from another version.
  notes: { open: 'ordnen', histories: { ordnen: history([user('Lege die Ordner an.'), { t: 'note', code: 'ownRules' }, { t: 'note', code: 'long' }, { t: 'note', code: 'unknown' }, text('Danach geht es weiter.')]) } },
  start: { projects: [], chats: [], agents: [login('claude')] },
  checking: { projects: [], chats: [], agents: [{ ...login('claude'), state: 'checking' }] },
  startReady: { projects: [], chats: [], agents: [ready('claude')] },
  signing: { projects: [], chats: [], agents: [{ ...login('claude'), state: 'signing' }] },
  settings: { open: 'lade', histories: { lade: [] }, act: click('Einstellungen') },
  keyAsk: asksKey(keyed()),
  keyAskLogin: asksKey(keyed(login('claude'))),
  keyAskGone: asksKey(keyed({ key: false, choice: 'key' })),
  keyForm: { ...asksKey(keyed({ choice: 'key' })), act: undefined },
  keyLogin: { ...asksKey(keyed({ ...login('claude'), choice: 'plan' }).slice(0, 1)), refused: { 'chat.create': 'agent' } },
  keySigning: { ...asksKey(keyed({ ...login('claude'), state: 'signing', choice: 'plan' })), refused: { 'chat.create': 'agent' } },
  keyStart: { projects: [], chats: [], agents: keyed(login('claude')) },
  keySettings: { open: 'lade', histories: { lade: [] }, agents: keyed({ choice: 'key' }), act: page => page.locator('.settings-link').click(), wordless: true },
  keySettingsOpen: { open: 'lade', histories: { lade: [] }, agents: keyed(), wordless: true, async act(page) {
    await page.locator('.settings-link').click()
    await page.locator('#account').click()
  } },
  keyChat: { open: 'bilder', agents: keyed({ choice: 'key' }), chats: chats({ bilder: { key: true, fill: 12 } }), histories: { bilder: plainChat } },
  keyGone: { open: 'bilder', agents: keyed({ key: false, choice: 'key' }), chats: chats({ bilder: { key: true } }), histories: { bilder: plainChat } },
  keyRefused: ended(end('key'), { key: true }, { agents: keyed({ choice: 'key' }) }),
  keyCredit: ended(end('credit'), { key: true }, { agents: keyed({ choice: 'key' }) }),
  rightsCodex: { open: 'ordnen', histories: { ordnen: [] }, act: click(/Fragt vor/) }
})

/** Stands for the core and answers from a scene, refused names the requests it refuses and why. Changes nothing by itself, `sent` collects what was asked for. */
export function sceneCore(scene) {
  const sent = []
  let take, drawings
  const state = {
    projects: scene.projects ?? projects(), chats: scene.chats ?? chats(), agents: scene.agents ?? all, histories: scene.histories ?? {},
    details: scene.details ?? {}, drafts: scene.drafts ?? {}
  }
  const answers = {
    hello: () => {
      // The chat of the scene is the newest one, so the window starts with it
      const chats = state.chats.map(chat => chat.id === scene.open ? { ...chat, updated: Date.now() } : chat)
      return { v: 1, lang: scene.lang ?? 'de', limits: { text: 100_000, files: 10 }, projects: state.projects, chats, agents: state.agents, form: scene.form ?? null }
    },
    'chat.open': ({ chat }) => ({ chat: state.chats.find(({ id }) => id === chat), items: state.histories[chat] ?? [], more: false, draft: state.drafts[chat] ?? null }),
    'chat.files': ({ chat }) => ({ files: (state.histories[chat].findLast(({ t }) => t === 'user')?.files ?? []).map((file, n) => ({ ...file, key: `a-${n}` })) }),
    'step.detail': ({ i }) => ({ detail: state.details[i] }),
    async 'drawings.list'() {
      drawings ??= openDrawings(fileURLToPath(new URL('drawings', import.meta.url)), () => {})
      const themes = (await drawings.list()).filter(({ theme }) => theme in scene.drawn).map(entry => ({ ...entry, at: Date.now() - scene.drawn[entry.theme] * 1440 * minutes }))
      return { themes: themes.sort((a, b) => b.at - a.at) }
    },
    'drawings.open': async ({ theme }) => ({ versions: await drawings.versions(theme) }),
    'drawings.close'() {
      drawings?.close()
      drawings = undefined
    },
    find: () => ({ chats: [] })
  }
  return {
    sent, state,
    close() { drawings?.close() },
    tell: message => take(JSON.stringify(message)),
    listen(to) { take = to },
    async write(line) {
      const message = JSON.parse(line)
      if (message.host) {
        if (message.host === 'file') take(JSON.stringify({ host: 'file', id: message.id, ...await drawings?.file(message.path) ?? { status: 404 } }))
        if (message.host === 'picked') take(JSON.stringify({ re: message.id, ok: message.paths.length ? { pick: 'p-1', path: message.paths[0], name: message.paths[0].split('\\').at(-1) } : null }))
        return
      }
      const request = JSON.parse(message.page)
      sent.push(request)
      if (scene.refused?.[request.do]) return take(JSON.stringify({ re: request.id, error: scene.refused[request.do] }))
      take(JSON.stringify({ re: request.id, ok: await answers[request.do]?.(request) ?? {} }))
    }
  }
}
export const folderPicks = () => [REZEPT]
