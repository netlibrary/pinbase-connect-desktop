import { spawn } from 'node:child_process'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { born, stopTree } from '../../process-tree.mjs'
import { limits } from '../limits.mjs'

const longestLine = 32 * 1024 * 1024
const wait = ms => delay(ms, undefined, { ref: false })

/**
 * Starts a program that exchanges one JSON object per line. program is its path or a list of path and first arguments.
 * With starter, everything the program has started ends together with it, see windows/Job.cs.
 * read(message) gets what the program says. If it throws, failed(message) gets the same message and the program goes on.
 * ended() comes once, after it is gone and its last words are read.
 */
export function startProgram({ program, args, cwd, env, starter, read, failed = () => {}, ended }) {
  const [exe, ...first] = [program].flat()
  const line = [...first, ...args]
  const { child, run } = born(() => spawn(starter ?? exe, starter ? ['--run', exe, ...line] : line,
    { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }))
  let rest = '', halt
  const kill = () => halt ??= (async () => {
    // The starter takes everything along at once. Without it the processes have to be found first.
    if (!starter) await stopTree(run).catch(() => {})
    child.kill()
    await gone
  })()
  const gone = new Promise(resolve => {
    child.once('error', resolve)
    child.once('exit', () => {
      // A program that is still running somewhere may hold the output open.
      child.once('close', resolve)
      void wait(2000).then(resolve)
    })
  }).then(() => {
    child.stdout.destroy()
    ended()
  })
  child.stdin.on('error', () => {})
  child.stdout.on('error', () => {})
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    const parts = chunk.split('\n')
    for (const [i, part] of parts.entries()) {
      rest += part
      if (rest.length > longestLine) {
        rest = ''
        child.stdout.destroy()
        return void kill()
      }
      if (i === parts.length - 1) return
      let message
      try { message = JSON.parse(rest) } catch { /* Not a message. */ }
      rest = ''
      if (!message || typeof message !== 'object') continue
      try { read(message) } catch (error) {
        // Never the message itself, it can hold anything.
        console.error('agent message', error?.name)
        failed(message)
      }
    }
  })
  return {
    pid: child.pid,
    say(message) { child.stdin.write(JSON.stringify(message) + '\n') },
    /** Ends it at once, with everything it has started */
    kill,
    /** Lets it finish on its own first */
    async end() {
      child.stdin.end()
      await Promise.race([gone, wait(3000)])
      if (child.exitCode === null && child.signalCode === null) await kill()
    }
  }
}

/** Text of a program without colors and control characters. Of a line it has written over, only the last state stays. */
export const cleanText = text => stripVTControlCharacters(text).replace(/\r\n/g, '\n').split('\n')
  .map(line => line.slice(line.lastIndexOf('\r', line.length - 2) + 1)).join('\n').replace(/[\0-\x08\x0B-\x1F\x7F]/g, '')

const piece = 1024 * 1024
/**
 * A file with the output of a program as {text, missing}, null if there is none. Of a large one only the start and the end
 * are kept, missing counts the lines in between.
 */
export function outputOf(path) {
  let file
  try { file = openSync(path, 'r') } catch { return null }
  try {
    const { size } = fstatSync(file), kept = []
    let missing = 0
    for (let at = 0, read; ; at += read) {
      const part = Buffer.allocUnsafe(piece)
      read = readSync(file, part, 0, piece, at)
      if (!read) break
      if (!at || at + read > size - piece) kept.push(part.subarray(0, read))
      else for (let i = 0; i < read; i++) if (part[i] === 10) missing++
    }
    return { text: Buffer.concat(kept).toString(), missing }
  } catch { return null } finally { closeSync(file) }
}

/**
 * Start and end of a long text as {text, cut}. The window puts the number of missing lines after exactly `head` characters.
 * Without an end the text stops after a whole line, where possible.
 */
export function shorten(text, head = limits.outHead, tail = limits.outTail) {
  if (text.length <= head + tail) return { text }
  const from = tail ? head : text.lastIndexOf('\n', head) > 0 ? text.lastIndexOf('\n', head) : head
  const to = tail ? text.length - tail : text.trimEnd().length
  return { text: text.slice(0, from) + (tail ? text.slice(to) : ''), cut: Math.max(1, text.slice(from, to).split('\n').length - 1) }
}
