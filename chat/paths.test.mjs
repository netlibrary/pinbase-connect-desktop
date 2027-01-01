import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { limits } from './limits.mjs'
import { attachment, plain, projectFolder, safeName, shown } from './paths.mjs'
import { workspace } from './test/client.mjs'

const windows = process.platform === 'win32'
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100)])

test('Ohne Frage nur gewöhnliche Dateien im Ordner', async () => {
  const { base, project } = workspace()
  mkdirSync(join(project, 'unter', 'tief'), { recursive: true })
  mkdirSync(join(project, '.git', 'hooks'), { recursive: true })
  mkdirSync(join(base, 'rezeptbuch-2'))
  mkdirSync(join(base, 'fremd'))
  symlinkSync(join(base, 'fremd'), join(project, 'nach-aussen'), 'junction')
  symlinkSync(join(project, '.git'), join(project, 'harmlos'), 'junction')
  symlinkSync(join(project, 'unter'), join(project, 'innen'), 'junction')
  mkdirSync(join(base, 'weg'))
  symlinkSync(join(base, 'weg'), join(project, 'leer'), 'junction')
  rmdirSync(join(base, 'weg'))
  const yes = ['a.txt', 'neu.txt', 'unter/neu.txt', 'unter/tief/x/y/neu.md', 'innen/neu.txt', 'git/x', 'config', '.github/x.yml', 'env.txt',
    'com.txt', 'console.log', 'Käse – Übersicht.txt', '.gitignore', '.config/x']
  for (const way of yes) assert.equal(await plain(project, join(project, way)), true, way)
  assert.equal(await plain(project, 'a.txt'), true)
  if (windows) assert.equal(await plain(project, join(project, 'a.txt').toUpperCase()), true)

  const raw = way => project + (windows ? '\\' : '/') + way
  const no = ['', '.', '..', '../a.txt', 'unter/../a.txt', '../rezeptbuch-2/a.txt', 'nach-aussen/x.txt', 'nach-aussen/neu/x.txt', 'harmlos/config',
    'leer', 'leer/x.txt', '.git', '.git/config', '.GIT/hooks/pre-commit', 'unter/.git/config', '.env', '.env.local', '.ENV', '.envrc', '.config/git/ignore',
    '.env.', '.mcp.json ', '.mcp.json.', '.git ', '.git./config', '.git::$DATA', '.git::$INDEX_ALLOCATION/config', 'a.txt:geheim', 'GIT~1', 'GIT~1/config',
    'con', 'NUL', 'nul.txt', 'Com1', 'lpt9.log', 'aux .txt', 'a\nb', 'a\u0000b', 'unter//a.txt', './a.txt']
  for (const way of no) assert.equal(await plain(project, raw(way)), false, JSON.stringify(way))
  for (const path of [join(base, 'aussen.txt'), base, project, project + '-2/a.txt', undefined, null, 7]) assert.equal(await plain(project, path), false, String(path))
})

test('Hat eine Datei noch einen zweiten Namen, wird gefragt', async () => {
  const { base, project } = workspace()
  writeFileSync(join(base, 'aussen.txt'), 'Inhalt')
  linkSync(join(base, 'aussen.txt'), join(project, 'zweiter.txt'))
  assert.equal(await plain(project, join(project, 'zweiter.txt')), false)
  rmSync(join(base, 'aussen.txt'))
  assert.equal(await plain(project, join(project, 'zweiter.txt')), true)
})

test('Jeder geschützte Name bleibt geschützt, als Datei, als Ordner und in Großbuchstaben', async () => {
  const { project } = workspace()
  const names = ['.git', '.vscode', '.idea', '.husky', '.cargo', '.devcontainer', '.yarn', '.mvn', '.claude', '.gitconfig', '.gitmodules', '.bashrc',
    '.bash_profile', '.bash_login', '.bash_aliases', '.bash_logout', '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout', '.profile', '.envrc',
    '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnp.cjs', '.pnp.loader.mjs', '.pnpmfile.cjs', 'bunfig.toml', '.bunfig.toml', '.bazelrc', '.bazelversion',
    '.bazeliskrc', '.pre-commit-config.yaml', 'lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml', 'gradle-wrapper.properties',
    'maven-wrapper.properties', '.devcontainer.json', '.ripgreprc', 'pyrightconfig.json', '.mcp.json', '.claude.json', '.codex', '.agents', '.ssh',
    '.gitattributes', '.env', '.env.production', '.config/git']
  for (const name of names) for (const way of [name, name.toUpperCase(), 'unter/' + name, name + '/x.txt']) {
    assert.equal(await plain(project, join(project, way)), false, way)
  }
})

test('Ein Projekt ist ein einzelner Ordner, nie ein ganzes Laufwerk, Profil oder ein Ort mit Zugängen', async () => {
  const { base, project } = workspace()
  const home = join(base, 'Benutzer', 'anna'), env = { SystemRoot: join(base, 'Windows'), ProgramFiles: join(base, 'Programme'),
    ProgramData: join(base, 'ProgramData'), APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') }
  for (const dir of [env.SystemRoot, env.ProgramFiles, env.ProgramData, join(env.APPDATA, 'Autostart'), join(env.LOCALAPPDATA, 'Pinbase', 'x'),
    join(env.LOCALAPPDATA, 'Temp', 'projekt'), join(home, '.claude', 'projects'), join(home, '.codex'), join(home, '.ssh'), join(home, 'Dokumente', 'projekt'),
    join(base, 'chats')]) mkdirSync(dir, { recursive: true })
  symlinkSync(join(base, 'Benutzer'), join(project, 'benutzer'), 'junction')
  writeFileSync(join(base, 'datei.txt'), '')
  const look = path => projectFolder(path, { home, env, own: [join(base, 'chats')] })
  for (const path of [project, join(home, 'Dokumente'), join(home, 'Dokumente', 'projekt'), join(env.LOCALAPPDATA, 'Temp', 'projekt')]) assert.equal(await look(path), path)
  for (const path of [parse(base).root, base, join(base, 'Benutzer'), home, join(project, 'benutzer'), join(project, 'benutzer', 'anna'), env.SystemRoot, env.ProgramFiles,
    env.ProgramData, env.APPDATA, join(env.APPDATA, 'Autostart'), join(home, 'AppData'), env.LOCALAPPDATA, join(env.LOCALAPPDATA, 'Pinbase', 'x'),
    join(home, '.claude'), join(home, '.claude', 'projects'), join(home, '.codex'), join(home, '.ssh'), join(base, 'chats')]) {
    await assert.rejects(look(path), { message: 'wide' }, path)
  }
  for (const path of [join(base, 'fehlt'), join(base, 'datei.txt'), '']) await assert.rejects(look(path), { message: 'folder' }, path)
  if (windows) await assert.rejects(projectFolder('C:\\Users'), { message: 'wide' })
})

test('Anhänge zählen nach ihrem Inhalt', async () => {
  const { base, project } = workspace()
  const put = (name, body) => { const path = join(base, name); writeFileSync(path, body); return path }
  const kind = async path => { const { kind, name, save, path: way } = await attachment(path, project); return { kind, name, save, way } }
  assert.deepEqual(await kind(put('bild.PNG', png)), { kind: 'image', name: 'bild.PNG', save: 'bild.PNG', way: undefined })
  assert.equal((await kind(put('foto.jpg', png))).save, 'foto.png')
  assert.deepEqual(await kind(put('brief.txt', 'Schöne Grüße')), { kind: 'text', name: 'brief.txt', save: 'brief.txt', way: undefined })
  const fails = [['falsch.png', 'nur Text', 'file.type'], ['gross.png', Buffer.concat([png, Buffer.alloc(limits.image)]), 'file.size'],
    ['lang.txt', 'x'.repeat(limits.textFile + 1), 'file.size'], ['sehr-lang.txt', 'ü'.repeat(limits.image), 'file.size'],
    ['null.txt', 'a\0b', 'file.outside'], ['kein-utf8.txt', Buffer.from([0x61, 0xfc, 0x62]), 'file.outside']]
  for (const [name, body, code] of fails) await assert.rejects(attachment(put(name, body), project), { message: code }, name)
  for (const path of [project, join(base, 'fehlt.txt')]) await assert.rejects(attachment(path, project), { message: 'file.type' })
  // In the project the path is enough.
  mkdirSync(join(project, 'daten'))
  writeFileSync(join(project, 'daten', 'lang.txt'), 'x'.repeat(limits.textFile + 1))
  writeFileSync(join(project, 'daten', 'x.pdf'), '%PDF\0')
  assert.deepEqual(await kind(join(project, 'daten', 'lang.txt')), { kind: 'path', name: 'lang.txt', save: undefined, way: 'daten/lang.txt' })
  assert.equal((await kind(join(project, 'daten', 'x.pdf'))).way, 'daten/x.pdf')
  symlinkSync(join(project, 'daten'), join(base, 'verknuepft'), 'junction')
  assert.equal((await kind(join(base, 'verknuepft', 'x.pdf'))).way, 'daten/x.pdf')
  symlinkSync(base, join(project, 'raus'), 'junction')
  await assert.rejects(attachment(join(project, 'raus', 'null.txt'), project), { message: 'file.outside' })
})

test('Pfade zeigen, was sie sind', () => {
  const { base, project } = workspace()
  assert.equal(shown(project, join(project, 'unter', 'a.txt')), 'unter/a.txt')
  assert.equal(shown(project, join(base, 'aussen.txt')), join(base, 'aussen.txt'))
  assert.equal(shown(project, project), project)
  assert.equal(shown(project, join(project, 'gnp\u202Egpj.exe')), 'gnp\uFFFDgpj.exe')
  assert.equal(safeName('../a:b*?.txt '), '.._a_b__.txt')
  assert.equal(safeName('...'), 'file')
  assert.match(safeName('ä'.repeat(200) + '.txt'), /^ä{60}\.txt$/)
})
