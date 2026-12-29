import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
/** Alle eigenen Module, die eine Datei direkt oder über andere lädt oder startet, sie selbst eingeschlossen */
function loaded(start, found = new Set()) {
  if (found.has(start)) return found
  found.add(start)
  for (const [, name] of read(start).matchAll(/(?:from|import|new URL)\s*\(?\s*['"]\.\/([\w-]+\.mjs)['"]/g)) loaded(name, found)
  return found
}

test('jedes Modul der App steht in der Windows-App, im Archiv und im Paket', () => {
  const needed = [...loaded('./desktop.mjs')].map(f => f.replace('./', '')).sort()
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

test('npm test führt jede Testdatei aus', () => {
  const script = JSON.parse(read('./package.json')).scripts.test.split(' ')
  assert.deepEqual(readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.test.mjs') && !script.includes(f)), [])
})

test('Adresse, Servername und Werkzeugnamen von Pinbase stehen nur in pinbase.mjs', () => {
  const own = readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'pinbase.mjs')
  const named = f => read(f).match(/(?:https|wss):\/\/[\w.]*pinbase\.app[\w/]*|(?<=['"])(?:pinbase-memory|memory_session_start|memory_task)(?=['"])/g) ?? []
  // Die Brücke wird als einzelne Datei kopiert und kann nichts daneben laden.
  assert.deepEqual(own.flatMap(f => named(f).map(name => f + ' ' + name)), ['mcp-bridge.mjs https://api.pinbase.app/connect/v1/mcp'])
})
