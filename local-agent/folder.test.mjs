import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { Refused, locked, openFolder } from './folder.mjs'

const windows = process.platform === 'win32'
function place(t) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-ordner-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'Projekt')
  for (const dir of ['Projekt/src/tief', 'Projekt/.git/hooks', 'Projekt/node_modules/x', 'Projekt-daneben']) mkdirSync(join(base, dir), { recursive: true })
  for (const file of ['Projekt/src/a.mjs', 'Projekt/src/tief/b.mjs', 'Projekt/.git/config', 'Projekt/.env', 'Projekt/.env.local', 'Projekt/schluessel.pem',
    'Projekt/node_modules/x/i.js', 'Projekt-daneben/geheim.txt', 'aussen.txt']) writeFileSync(join(base, file), 'inhalt')
  return { base, root, folder: openFolder(root) }
}
const says = pattern => error => pattern.test(error.message) && error instanceof Refused

test('Pfade im Ordner führen zur echten Datei, auch mit anderer Schreibweise', async t => {
  const { root, folder } = place(t)
  const real = join(root, 'src', 'a.mjs')
  for (const path of ['src/a.mjs', './src/a.mjs', 'src/tief/../a.mjs', real, ...(windows ? ['src\\a.mjs', 'SRC/A.MJS', real.toUpperCase(), real.replaceAll('\\', '/')] : [])]) {
    assert.deepEqual(await folder.find(path), { real, way: 'src/a.mjs' }, path)
  }
  assert.equal((await folder.find('.')).real, root)
  assert.equal((await folder.find('')).real, root)
  // Mit dem Namen des Ordners davor, aber nur wenn es darin nichts mit diesem Namen gibt
  assert.equal((await folder.find('projekt/src/a.mjs')).real, real)
  assert.equal((await folder.find('Projekt')).real, root)
  mkdirSync(join(root, 'Projekt'))
  await assert.rejects(folder.find('Projekt/src/a.mjs'), says(/Not found/))
})

test('nichts außerhalb des Ordners ist erreichbar oder verrät, ob es existiert', async t => {
  const { base, folder } = place(t)
  const outside = ['..', '../aussen.txt', '../fehlt.txt', 'src/../../aussen.txt', '../Projekt-daneben/geheim.txt', join(base, 'aussen.txt'), dirname(base),
    '//server/teilen/x', ...(windows ? ['\\\\server\\teilen\\x', '\\\\?\\C:\\Windows\\win.ini', '\\\\.\\C:\\x', '\\\\localhost\\C$\\Windows', '/Windows/win.ini', '\\Windows\\win.ini', 'C:/Windows/win.ini', 'Z:\\x', 'q:/x'] : ['/etc/passwd'])]
  for (const path of outside) {
    await assert.rejects(folder.find(path), says(/outside/), path)
    await assert.rejects(folder.place(path), says(/outside|cannot/), path)
  }
  for (const path of ['a\0b', 'x'.repeat(1001), ...(windows ? ['C:src/a.mjs', 'src/a.mjs:strom', 'src/a.mjs::$DATA', 'nul', 'src/CON.txt', 'src/a.mjs.', 'src /a.mjs', 'src/*'] : [])]) {
    await assert.rejects(folder.find(path), says(/not a valid/), JSON.stringify(path))
    await assert.rejects(folder.place(path), says(/not a valid/), JSON.stringify(path))
  }
})

test('Verknüpfungen zählen mit ihrem Ziel', async t => {
  const { base, root, folder } = place(t)
  symlinkSync(join(base, 'Projekt-daneben'), join(root, 'raus'), 'junction')
  symlinkSync(join(root, 'src'), join(root, 'drin'), 'junction')
  symlinkSync(join(root, '.git'), join(root, 'harmlos'), 'junction')
  symlinkSync(join(base, 'fehlt'), join(root, 'leer'), 'junction')
  await assert.rejects(folder.find('raus/geheim.txt'), says(/outside/))
  await assert.rejects(folder.find('raus'), says(/outside/))
  await assert.rejects(folder.place('raus/neu.txt'), says(/outside/))
  await assert.rejects(folder.place('raus/neu/tief.txt'), says(/outside/))
  await assert.rejects(folder.find('harmlos/config'), says(/locked/))
  await assert.rejects(folder.place('harmlos/hooks/pre-commit'), says(/locked/))
  assert.equal((await folder.find('drin/a.mjs')).way, 'src/a.mjs')
  // Die Suche folgt keiner Verknüpfung.
  const files = []
  for await (const { way } of folder.files(root)) files.push(way)
  assert.deepEqual(files, ['src/a.mjs', 'src/tief/b.mjs'])
})

test('Zugangsdaten und das Innere von git bleiben zu', async t => {
  const { root, folder } = place(t)
  for (const path of ['.env', '.env.local', '.env.fehlt', '.git', '.git/config', 'src/../.env', 'schluessel.pem', 'src/.env', 'src/id_rsa', '.git/hooks/neu',
    ...(windows ? ['.ENV', '.Git/config', 'Schluessel.PEM', join(root, '.ENV')] : [])]) {
    await assert.rejects(folder.find(path), says(/locked/), path)
    await assert.rejects(folder.place(path), says(/locked/), path)
  }
  for (const name of ['.env', '.ENV.production', '.envrc', '.env.', '.git ', 'server.key', 'x.pfx', 'id_ed25519', 'id_rsa.pub', '.npmrc', '.git-credentials', 'credentials', 'credentials.json', 'service-account-1.json', 'a.machine',
    'prod.env', '.dev.vars', 'secrets.json', 'secret.yaml', '.secrets', '.credentials.json', 'auth.json', '.htpasswd', '.vault-token', 'kubeconfig', 'kubeconfig.yml', 'dev.kubeconfig', 'gcp-key.json', '.terraformrc', '.boto', '.s3cfg', 'app-firebase-adminsdk-x.json']) assert.ok(locked(name), name)
  for (const name of ['env.mjs', 'keys.mjs', '.gitignore', '.gitattributes', '.github', 'keyboard.key.mjs', 'credentials-form.vue', 'umgebung.md', 'environment.ts', 'hook-secrets.vectors.json', 'auth.mjs', 'oauth.json', 'keys.json', 'monkey.json', 'kubeconfig-hilfe.md']) assert.ok(!locked(name), name)
})

test('kurze Namen von Windows öffnen keine gesperrte Datei', { skip: !windows }, async t => {
  const { root, folder } = place(t)
  const short = path => execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${path}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).trim()
  const name = basename(short(join(root, '.git')))
  if (!name.includes('~')) return t.skip('dieses Laufwerk hat keine kurzen Namen')
  await assert.rejects(folder.find(name + '/config'), says(/locked/))
  await assert.rejects(folder.place(name + '/neu'), says(/locked/))
})

test('eine neue Datei bekommt einen Platz im Ordner', async t => {
  const { root, folder } = place(t)
  assert.deepEqual(await folder.place('neu/x/y.mjs'), { real: join(root, 'neu', 'x', 'y.mjs'), way: 'neu/x/y.mjs', exists: false })
  assert.equal((await folder.place('src/a.mjs')).exists, true)
  await assert.rejects(folder.find('neu.mjs'), says(/Not found/))
})
