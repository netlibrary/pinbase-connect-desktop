import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanText, outputOf, shorten, startProgram } from './process.mjs'

const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
/** Runs a script as the program and collects what it says. */
function run(script, args = []) {
  const heard = []
  let over
  const ended = new Promise(resolve => { over = resolve })
  const program = startProgram({ program: [process.execPath, '-e', script], args, cwd: tmpdir(), env: process.env, read: message => heard.push(message), ended: () => over() })
  return { ...program, heard, ended }
}

test('reads one message per line, also in pieces, and skips what is no message', async () => {
  const { heard, ended } = run(`process.stdout.write('{"a":"ü'); setTimeout(() => process.stdout.write('"}\\nkein JSON\\n7\\n{"b":2}\\n'), 50)`)
  await ended
  assert.deepEqual(heard, [{ a: 'ü' }, { b: 2 }])
})
test('a message nobody can read does not stop the next one', async () => {
  const heard = [], failed = []
  await new Promise(ended => startProgram({ program: process.execPath, args: ['-e', 'console.log(`{"a":1}\\n{"a":2}`)'], cwd: tmpdir(), env: process.env, ended,
    read(message) { if (message.a === 1) throw Error('odd'); heard.push(message) }, failed: message => failed.push(message) }))
  assert.deepEqual([failed, heard], [[{ a: 1 }], [{ a: 2 }]])
})
test('passes messages and arguments on and ends when nothing more comes', async () => {
  const program = run(`process.stdin.on('data', d => console.log(JSON.stringify([String(d), process.argv.slice(1)])))`, ['ein Wort', '{"x":"\\"y\\""}'])
  program.say({ hallo: 1 })
  while (!program.heard.length) await delay(10)
  await program.end()
  assert.deepEqual(program.heard, [['{"hallo":1}\n', ['ein Wort', '{"x":"\\"y\\""}']]])
})
test('a line without end stops the program', async () => {
  const { heard, ended } = run(`const part = 'x'.repeat(1024 * 1024); const more = () => process.stdout.write(part, more); more()`)
  await ended
  assert.deepEqual(heard, [])
})
test('kill takes along what the program has started', { timeout: 60_000 }, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'chat-process-')), file = join(folder, 'pid')
  writeFileSync(file, '')
  try {
    const program = run(`const { spawn } = require('child_process'); const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
      require('fs').writeFileSync(${JSON.stringify(file)}, String(child.pid)); process.stdin.resume(); setInterval(() => {}, 1000)`)
    while (!readFileSync(file, 'utf8')) await delay(20)
    const child = Number(readFileSync(file, 'utf8'))
    assert.ok(alive(child) && alive(program.pid))
    await program.kill()
    assert.deepEqual([alive(child), alive(program.pid)], [false, false])
  } finally { rmSync(folder, { recursive: true }) }
})
test('a program that does not exist ends like any other', async () => {
  await new Promise(resolve => startProgram({ program: join(tmpdir(), 'gibt-es-nicht.exe'), args: [], cwd: tmpdir(), env: process.env, read() {}, ended: resolve }))
})

test('text of a program comes without colors, control characters and overwritten states', () => {
  assert.equal(cleanText('\u001B[31mrot\u001B[0m\r\n10 %\r50 %\r100 %\r\n\u0007fertig\tja\0'), 'rot\n100 %\nfertig\tja')
  assert.equal(cleanText('a\rb\r\nc\r\r\nd\r'), 'b\nc\nd')
})
test('five megabytes in one line are done in no time', () => {
  const size = 5_000_000
  for (const [text, length] of [['x'.repeat(size), size], ['x\r'.repeat(size / 2), 1], ['\r'.repeat(size), 0], ['\u001B['.repeat(size / 2), undefined]]) {
    const start = performance.now(), clean = cleanText(text)
    assert.ok(performance.now() - start < 1500, Math.round(performance.now() - start) + ' ms')
    if (length !== undefined) assert.equal(clean.length, length)
  }
})
test('of a large file only the start and the end are read, and the lines between are counted', () => {
  const folder = mkdtempSync(join(tmpdir(), 'chat-output-')), file = join(folder, 'a.txt')
  try {
    assert.equal(outputOf(file), null)
    writeFileSync(file, 'ü\n')
    assert.deepEqual(outputOf(file), { text: 'ü\n', missing: 0 })
    const all = Array.from({ length: 1_000_000 }, (_, i) => String(i + 1)).join('\n')
    writeFileSync(file, all)
    const { text, missing } = outputOf(file), short = shorten(text)
    assert.ok(text.length < 4 * 1024 * 1024 && missing > 0)
    assert.equal(short.text, shorten(all).text)
    assert.equal(short.cut + missing, shorten(all).cut)
  } finally { rmSync(folder, { recursive: true }) }
})
test('a long output keeps its start and its end and counts what is missing', () => {
  assert.deepEqual(shorten('kurz'), { text: 'kurz' })
  const all = Array.from({ length: 100_000 }, (_, i) => String(i + 1)).join('\n')
  const { text, cut } = shorten(all)
  assert.equal(text, all.slice(0, 20_000) + all.slice(-60_000))
  assert.equal(text.split('\n').length + cut, 100_000)
  const start = shorten(all, 8000, 0)
  assert.ok(all.startsWith(start.text + '\n'))
  assert.equal(start.text.split('\n').length + start.cut, 100_000)
  assert.equal(shorten('x'.repeat(100_000)).cut, 1)
})
