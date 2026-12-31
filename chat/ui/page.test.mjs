import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const files = readdirSync(new URL('.', import.meta.url)).filter(name => name.endsWith('.js') || name === 'index.html' || name === 'style.css')
const source = files.filter(name => name.endsWith('.js') && name !== 'texts.js').map(read).join('\n')

test('the page is allowed exactly the files it has', () => {
  const listed = Object.keys(JSON.parse(read('site.json')).files)
  const present = [...files, ...readdirSync(new URL('vendor/', import.meta.url)).filter(name => name !== 'licenses.txt').map(name => `vendor/${name}`)]
  assert.deepEqual(listed.toSorted(), present.toSorted())
})

test('nothing turns text into HTML', () => {
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|v-html|document\.write|DOMParser|srcdoc|\beval\b|new Function/)
})

test('nothing is loaded from elsewhere', () => {
  assert.doesNotMatch(files.map(read).join('\n'), /(src|href)="https?:|url\(['"]?https?:|import\(|from ['"]https?:/)
})

test('every text is used and every used text exists', async () => {
  const { texts } = await import('./texts.js')
  const keys = Object.keys(texts)
  const literal = new Set([...source.matchAll(/'([a-z]+(?:\.[\w]+)+)'/gi)].map(([, key]) => key))
  const patterns = [...source.matchAll(/`([a-z]+\.[^`]*\$\{[^`]*)`/gi)].map(([, key]) => RegExp(`^${key.replaceAll('.', '\\.').replace(/\$\{[^}]*\}/g, '.+')}$`))
  assert.deepEqual(keys.filter(key => !literal.has(key) && !patterns.some(pattern => pattern.test(key))), [])
  const asked = [...source.matchAll(/\bt\('([\w.]+)'/g)].map(([, key]) => key)
  assert.deepEqual(asked.filter(key => !(key in texts)), [])
})
