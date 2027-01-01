import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { drawingOf, openDrawings, topicOf } from './drawings.mjs'
import { limits } from './limits.mjs'
import { client, workspace } from './test/client.mjs'

/** A folder with drawings and the way to look at them */
function place(t, files = {}) {
  const { base, project } = workspace(), folder = join(realpathSync.native(project), 'design')
  const told = []
  const write = (path, content = 'x') => {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), content)
  }
  for (const [path, content] of Object.entries(files)) write(path, content)
  const drawings = openDrawings(folder, () => told.push(1))
  t.after(() => drawings.close())
  const get = async address => {
    const { status, body, ...more } = await drawings.file(new URL(address).pathname)
    return { status, text: body && Buffer.from(body, 'base64').toString(), ...more }
  }
  return { base, folder, drawings, told, write, get, only: async theme => (await drawings.versions(theme))[0].files[0] }
}
const age = (path, days) => utimesSync(path, new Date(Date.now() - days * 86_400_000), new Date(Date.now() - days * 86_400_000))

test('topics: the latest change first, named by their page or folder', async t => {
  const { drawings, folder } = place(t, {
    'terminseite/current/index.html': '<!doctype html><title>\n Termine &amp; Monat </title>', 'terminseite/current/index.png': 'png',
    'mitglied-werden/current/form.svg': '<svg/>', 'logo/current/logo.fig': 'x', 'nur-frueher/variants/2026-01-02/a.png': 'x',
    'leer/current/notes.txt': 'x', 'quelle/source/a.html': 'x', 'source/current/a.html': 'x', '.git/current/a.html': 'x', 'lose.png': 'x'
  })
  age(join(folder, 'mitglied-werden/current/form.svg'), 1)
  age(join(folder, 'logo/current/logo.fig'), 2)
  age(join(folder, 'nur-frueher/variants/2026-01-02/a.png'), 3)
  const themes = await drawings.list()
  assert.deepEqual(themes.map(({ theme, name, file }) => [theme, name, file.kind, !!file.url, !!file.thumb]), [
    ['terminseite', 'Termine & Monat', 'page', true, true], ['mitglied-werden', 'Mitglied werden', 'image', true, false],
    ['logo', 'Logo', 'none', false, false], ['nur-frueher', 'Nur frueher', 'image', true, false]
  ])
  assert.ok(themes[0].at > themes[1].at)
})

test('versions: the current one first, then by day, with more files than one', async t => {
  const { drawings } = place(t, {
    'a/current/index.html': '<img src="bild.png">', 'a/current/bild.png': 'x', 'a/current/handy.html': 'x', 'a/current/extra.png': 'x',
    'a/variants/2026-12-19/a.png': 'x', 'a/variants/2026-12-28-liste-links/a.png': 'x', 'a/variants/2026-12-28-liste-rechts/a.png': 'x',
    'a/archive/2025-01-01-alt.png': 'x', 'a/archive/idee/a.svg': 'x', 'a/variants/2026-02-31-falsch/a.png': 'x', 'a/variants/leer/notes.txt': 'x'
  })
  const versions = await drawings.versions('a')
  assert.deepEqual(versions.map(({ current, date, name }) => [current, date, name]), [
    [true, null, null], [false, '2026-12-28', 'Liste rechts'], [false, '2026-12-28', 'Liste links'], [false, '2026-12-19', null],
    [false, '2025-01-01', 'Alt'], [false, null, 'Idee'], [false, null, '2026 02 31 falsch']
  ])
  assert.deepEqual(versions[0].files.map(({ name, kind }) => [name, kind]), [['Index', 'page'], ['Handy', 'page'], ['Extra', 'image']])
  assert.equal(new Set(versions.map(({ key }) => key)).size, 7)
  for (const { key } of versions) assert.match(key, /^[0-9a-f]{32}$/)
  for (const theme of ['b', '', '.', '..', 'a/current', 'A\\..\\a']) assert.equal(await drawings.versions(theme), null, theme)
})

test('a page cannot hold up the window with its title', async t => {
  const { drawings } = place(t, { 'boese/current/index.html': '<title '.repeat(1024 * 1024 / 7), 'gut/current/index.html': '<titlebar></titlebar><title lang="de">Gut</title>' })
  const start = performance.now()
  assert.deepEqual((await drawings.list()).map(({ name }) => name).sort(), ['Boese', 'Gut'])
  assert.ok(performance.now() - start < 1000)
})

test('among very many files the pages come first, and every change gives a new address', async t => {
  const { drawings, folder, write, only } = place(t, { 'a/current/index.html': '<title>Richtig</title>', 'a/current/teil/a.css': 'eins' })
  const index = join(folder, 'a/current/index.html'), seen = []
  const address = async () => { seen.push((await only('a')).url) }
  await address()
  await address()
  assert.equal(seen[0], seen[1])
  write('a/current/index.html', '<title>Richtig</title> zurückgeholt')
  age(index, 2)
  await address()
  rmSync(join(folder, 'a/current/teil/a.css'))
  await address()
  assert.equal(new Set(seen).size, 3)
  for (let i = 0; i < limits.drawingFiles; i++) write(`a/current/a-${i}.txt`)
  assert.equal((await drawings.list())[0].name, 'Richtig')
})

test('41 topics and 31 versions: the oldest are missing', async t => {
  const { drawings, folder, write } = place(t)
  for (let i = 0; i < limits.drawingThemes + 1; i++) {
    write(`t${i}/current/a.png`)
    age(join(folder, `t${i}/current/a.png`), i)
  }
  for (let i = 0; i < limits.drawingVersions; i++) write(`t0/variants/2026-01-${String(i + 1).padStart(2, '0')}/a.png`)
  const themes = await drawings.list()
  assert.equal(themes.length, 40)
  assert.ok(!themes.some(({ theme }) => theme === 't40'))
  const versions = await drawings.versions('t0')
  assert.equal(versions.length, 30)
  assert.equal(versions.at(-1).date, '2026-01-02')
})

test('a page is locked in and reports its size', async t => {
  const { get, only } = place(t, { 'a/current/index.html': '<p>Hallo</p>', 'a/current/schrift/a.woff2': 'x', 'a/current/a.css': 'p{}' })
  const { url } = await only('a')
  const page = await get(url)
  assert.equal(page.status, 200)
  assert.equal(page.type, 'text/html; charset=utf-8')
  assert.match(page.text, /^<p>Hallo<\/p>\n<script>.*pinbaseSize.*<\/script>$/s)
  const { 'Content-Security-Policy': csp, ...others } = page.headers
  assert.deepEqual(others, { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' })
  assert.match(csp, /^sandbox allow-scripts; default-src 'none'; .*form-action 'none'; webrtc 'block'; frame-ancestors https:\/\/pinbase-desktop\.example$/)
  assert.doesNotMatch(csp, /allow-same-origin/)
  const near = name => get(new URL(name, url))
  assert.equal((await near('schrift/a.woff2')).headers['Access-Control-Allow-Origin'], '*')
  assert.deepEqual(await near('a.css').then(({ text, headers }) => [text, 'Access-Control-Allow-Origin' in headers]), ['p{}', false])
})

test('nothing outside a version is handed out', async t => {
  const { base, folder, drawings, get, only, write } = place(t, {
    'a/current/index.html': 'x', 'a/current/a.exe': 'x', 'a/current/.env': 'GEHEIM', 'a/current/sub/b.css': 'b', 'a/source/geheim.html': 'x', 'b/current/b.html': 'x'
  })
  const { url } = await only('a'), root = url.slice(0, url.indexOf('/index.html'))
  assert.equal((await get(root + '/sub/b.css')).status, 200)
  for (const way of ['/a.exe', '/.env', '/', '', '/fehlt.html', '/..%2fsource/geheim.html', '/..%2F..%2Fsource%2Fgeheim.html', '/%2e%2e/source/geheim.html',
    '/..%5csource%5cgeheim.html', '/sub%2fb.css', '/index.html.', '/index.html%20', '/index.html::$DATA', '/INDEX~1.HTM', '/%00index.html', '/%', '/sub/../../source/geheim.html']) {
    const path = root.slice(root.indexOf('.example') + 8) + way
    assert.deepEqual(await drawings.file(path), { status: 404 }, way)
  }
  for (const path of ['/', '', '/index.html', '/' + '0'.repeat(32) + '/index.html', '/__proto__/index.html']) assert.deepEqual(await drawings.file(path), { status: 404 }, path)

  const outside = join(base, 'fremd')
  mkdirSync(join(outside, 'current'), { recursive: true })
  writeFileSync(join(outside, 'geheim.html'), 'x')
  writeFileSync(join(outside, 'current', 'geheim.html'), 'x')
  symlinkSync(outside, join(folder, 'a/current/link'), 'junction')
  symlinkSync(outside, join(folder, 'link'), 'junction')
  symlinkSync(join(outside, 'current'), join(folder, 'a/variants'), 'junction')
  assert.equal((await get(root + '/link/geheim.html')).status, 404)
  assert.deepEqual((await drawings.list()).map(({ theme }) => theme).sort(), ['a', 'b'])
  assert.equal((await drawings.versions('a')).length, 1)
  // A version that becomes a link after it was shown
  const b = await only('b')
  renameSync(join(folder, 'b/current'), join(folder, 'b/weg'))
  symlinkSync(join(outside, 'current'), join(folder, 'b/current'), 'junction')
  writeFileSync(join(outside, 'current/b.html'), 'x')
  assert.equal((await get(b.url)).status, 404)
  for (const link of ['a/current/link', 'link', 'a/variants', 'b/current']) rmdirSync(join(folder, link))

  write('c/current/gross.png')
  truncateSync(join(folder, 'c/current/gross.png'), limits.drawing + 1)
  const big = await only('c')
  assert.deepEqual([big.kind, big.url], ['none', null])
  truncateSync(join(folder, 'c/current/gross.png'), limits.drawing)
  const { url: fits } = await only('c')
  assert.equal((await get(fits)).status, 200)
  truncateSync(join(folder, 'c/current/gross.png'), limits.drawing + 1)
  assert.equal((await get(fits)).status, 404)
  drawings.close()
  assert.equal((await get(url)).status, 404)
})

test('what changes is told once and soon, also without a folder at first', async t => {
  const { folder, drawings, told, write } = place(t)
  const news = async n => { for (let i = 0; i < 60 && told.length < n; i++) await delay(50) }
  assert.deepEqual(await drawings.list(), [])
  write('a/current/index.html')
  await news(1)
  assert.equal(told.length, 1)
  assert.equal((await drawings.list()).length, 1)
  await delay(700)
  told.length = 0
  for (let i = 0; i < 20; i++) write(`a/current/${i}.png`)
  await news(1)
  await delay(700)
  assert.equal(told.length, 1)
  write('a/source/a.html')
  await delay(700)
  const before = told.length
  write('a/source/a.html', 'y')
  await delay(700)
  assert.equal(told.length, before, 'the originals are not shown')
  // The folder goes and comes back.
  renameSync(join(folder, 'a'), join(folder, 'b'))
  await news(before + 1)
  assert.deepEqual((await drawings.list()).map(({ theme }) => theme), ['b'])
  const last = told.length
  drawings.close()
  write('b/current/neu.png')
  await delay(700)
  assert.equal(told.length, last)
})

test('which files belong to a drawing', async t => {
  const { folder } = place(t, { 'a/current/index.html': '<title>Ansicht</title>', 'a/current/teil/b.css': 'x' })
  assert.equal(topicOf(folder, join(folder, 'a/current/teil/b.css')), 'a')
  assert.equal(topicOf(folder, join(folder, 'a/archive/2026-01-01/a.png')), 'a')
  for (const path of ['a/source/a.html', 'a/current', 'a', '', '../a.txt', 'source/current/a.png']) assert.equal(topicOf(folder, join(folder, path)), null, path)
  assert.deepEqual(await drawingOf(folder, join(folder, 'a/current/index.html')), { theme: 'a', name: 'Ansicht' })
  assert.equal(await drawingOf(folder, join(folder, 'a/source/x.html')), undefined)
})

test('the window: list, open, a new drawing, another folder, close', async t => {
  const { base, root, project } = workspace(), c = client(root)
  t.after(() => c.core.close())
  await c.ask('hello')
  const chat = await c.start(project, '#text')
  await c.state(chat, 'idle')
  assert.deepEqual(await c.ask('drawings.list', { chat }), { themes: [] })
  await assert.rejects(c.ask('drawings.open', { chat, theme: 'a' }), { message: 'unknown' })

  mkdirSync(join(project, 'design/a/current'), { recursive: true })
  writeFileSync(join(project, 'design/a/current/index.html'), '<title>Ansicht</title>')
  await c.until(() => c.messages.find(m => m.on === 'drawings' && m.chat === chat))
  const { themes: [theme] } = await c.ask('drawings.list', { chat })
  assert.equal(theme.name, 'Ansicht')
  const { versions } = await c.ask('drawings.open', { chat, theme: 'a' })
  const file = async (id, url) => {
    c.host({ host: 'file', id, path: new URL(url).pathname })
    return c.until(() => c.messages.find(m => m.host === 'file' && m.id === id))
  }
  const { url } = versions[0].files[0], answer = await file(1, url)
  assert.deepEqual([Object.keys(answer)[0], answer.status], ['host', 200])

  // Only a few are read at a time, and what is too much is refused at once.
  const { pathname } = new URL(url), many = limits.drawingReads + limits.drawingQueue + 7, told = c.messages.length
  for (let id = 1000; id < 1000 + many; id++) c.host({ host: 'file', id, path: pathname })
  const late = () => c.messages.slice(told).filter(m => m.host === 'file')
  assert.deepEqual(late().map(({ id, status }) => [id >= 1000 + many - 7, status]), Array.from({ length: 7 }, () => [true, 404]))
  await c.until(() => late().length === many)
  assert.equal(late().filter(({ status }) => status === 200).length, many - 7)

  const { files } = await c.pick('files', join(project, 'design/a/current/index.html'), chat)
  assert.deepEqual(files[0].drawing, { theme: 'a', name: 'Ansicht' })
  await c.ask('chat.draft', { chat, text: '', files })
  const { draft } = await c.open(chat)
  assert.deepEqual(draft.files[0].drawing, { theme: 'a', name: 'Ansicht' })
  await c.ask('chat.send', { chat, text: 'So bitte', files: draft.files })
  await c.state(chat, 'idle')
  const own = c.list('user').at(-1)
  assert.deepEqual(own.files[0].drawing, { theme: 'a', name: 'Ansicht' })

  await c.ask('drawings.list', { chat })
  const other = join(base, 'entwuerfe')
  mkdirSync(join(other, 'b/current'), { recursive: true })
  writeFileSync(join(other, 'b/current/b.png'), 'x')
  const { pick } = await c.pick('folder', other)
  assert.deepEqual((await c.ask('drawings.folder', { chat, pick })).themes.map(({ name }) => name), ['B'])
  assert.equal(c.messages.findLast(m => m.on === 'project').project.drawings, other)
  assert.equal((await file(2, url)).status, 404)
  const { themes: [b] } = await c.ask('drawings.list', { chat })
  assert.equal((await file(3, b.file.url)).status, 200)
  await c.ask('drawings.close', { chat })
  assert.deepEqual(await file(4, b.file.url), { host: 'file', id: 4, status: 404 })
})
