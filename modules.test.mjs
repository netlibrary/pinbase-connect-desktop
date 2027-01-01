import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import assert from 'node:assert/strict'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
/** Alle eigenen Module, die eine Datei direkt oder über andere lädt oder startet, sie selbst eingeschlossen. Pfade ab hier, mit / */
function loaded(start, found = new Set()) {
  if (found.has(start)) return found
  found.add(start)
  for (const [, name] of read(start).matchAll(/(?:from|import|new URL)\s*\(?\s*['"](\.{1,2}\/[\w./-]+\.m?js)['"]/g)) loaded(posix.join(posix.dirname(start), name), found)
  return found
}
/** Alle Dateien der Chats und ihrer lokalen KI, Pfade ab hier, mit / */
const chatFiles = ['chat', 'local-agent'].flatMap(folder => readdirSync(new URL(folder, import.meta.url), { recursive: true, withFileTypes: true })).filter(f => f.isFile())
  .map(f => relative(import.meta.dirname, join(f.parentPath, f.name)).replaceAll('\\', '/'))
/** Was der Bau davon mitnimmt, siehe windows/build.ps1 */
const builtIn = chatFiles.filter(f => !f.endsWith('.test.mjs') && !f.startsWith('chat/test/') && !['chat/PLAN.md', 'local-agent/fake-ollama.mjs'].includes(f))

test('jedes Modul der App steht in der Windows-App, im Archiv und im Paket', () => {
  const needed = [...loaded('desktop.mjs')].sort()
  assert.ok(['agent-access.mjs', 'process-tree.mjs', 'device.mjs', 'hook-guard.mjs', 'access-helper.mjs'].every(f => needed.includes(f)))
  const names = (text, from, to) => {
    const start = text.indexOf(from)
    assert.ok(start >= 0, from)
    return [...text.slice(start, text.indexOf(to, start)).matchAll(/['"]([\w-]+\.mjs)['"]/g)].map(m => m[1])
  }
  const lists = {
    'windows/build.ps1': names(read('./windows/build.ps1'), '$files=@(', ')'),
    'windows/ConnectDesktop.cs': names(read('./windows/ConnectDesktop.cs'), 'string[] Modules = {', '}'),
    'package.json': JSON.parse(read('./package.json')).files
  }
  for (const [file, list] of Object.entries(lists)) {
    assert.deepEqual(needed.filter(name => !list.includes(name)), [], file)
    assert.equal(new Set(list).size, list.length, file)
  }
  // Die Windows-App prüft genau die Dateien, die der Bau hineinlegt.
  assert.deepEqual(lists['windows/build.ps1'].toSorted(), lists['windows/ConnectDesktop.cs'].toSorted())
})

test('Alles, was der Kern und die Seite der Chats laden, ist in der Windows-App', () => {
  const root = [...read('./windows/ConnectDesktop.cs').match(/string\[\] Modules = \{([^}]*)\}/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1])
  const core = [...loaded('chat/main.mjs')]
  assert.ok(['chat/core.mjs', 'chat/agents/claude.mjs', 'local-agent/utf8.mjs', 'process-tree.mjs'].every(f => core.includes(f)))
  assert.deepEqual(core.filter(f => !builtIn.includes(f) && !root.includes(f)), [])
  // Die Seite liegt in der App und kann nichts neben ihrem Ordner laden. Was sie lädt, muss in site.json stehen.
  const site = JSON.parse(read('./chat/ui/site.json'))
  const page = Object.keys(site.files).map(f => 'chat/ui/' + f)
  assert.deepEqual(page.filter(f => !builtIn.includes(f)), [])
  const start = [...read('./chat/ui/index.html').matchAll(/(?:src|href)="([^":]+)"/g)].map(m => posix.join('chat/ui', m[1]))
  assert.ok(start.some(f => f.endsWith('.js')))
  const needed = new Set(start.flatMap(f => f.endsWith('.js') ? [...loaded(f)] : [f]))
  assert.deepEqual([...needed].filter(f => !page.includes(f)), [])
  // Der Bau lässt genau die Dateien weg, die nur für die Entwicklung da sind.
  const build = read('./windows/build.ps1')
  for (const part of ["'*.test.mjs'", "'chat/test/*'", "'chat/PLAN.md','local-agent/fake-ollama.mjs'"]) assert.ok(build.includes(part), part)
})

test('npm test führt jede Testdatei aus', () => {
  const script = JSON.parse(read('./package.json')).scripts.test.split(' ').map(f => f.replaceAll('"', ''))
  const tests = [...readdirSync(new URL('.', import.meta.url)), ...chatFiles].filter(f => f.endsWith('.test.mjs'))
  assert.deepEqual(tests.filter(f => !script.includes(f) && !script.includes(posix.join(posix.dirname(f), '*.test.mjs'))), [])
})

test('Adresse, Servername und Werkzeugnamen von Pinbase stehen nur in pinbase.mjs', () => {
  const own = [...readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'pinbase.mjs'),
    ...builtIn.filter(f => f.endsWith('.mjs'))]
  const named = f => read(f).match(/(?:https|wss):\/\/[\w.]*pinbase\.app[\w/]*|(?<=['"])pinbase-(?:memory|agents)(?=['"])|\b(?:memory_(?:load|search|remember|propose|task|briefing|workspace|notes?|session_\w+)|session_(?:start|update)|project_preview|rules_load|role_chats)\b/g) ?? []
  // Die Brücke wird als einzelne Datei kopiert und kann nichts daneben laden.
  assert.deepEqual(own.flatMap(f => named(f).map(name => f + ' ' + name)), ['mcp-bridge.mjs https://api.pinbase.app/connect/v1/mcp'])
})
