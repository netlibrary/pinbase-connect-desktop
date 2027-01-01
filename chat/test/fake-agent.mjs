import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const list = (sign, text) => text.split('\n').filter(Boolean).map((line, i) => [sign, i + 1, line])
/** A change that puts text at the end of a file */
function addition(path, text) {
  const before = existsSync(path) ? readFileSync(path, 'utf8') : null
  const from = before === null ? 0 : before.split('\n').length - 1
  return { path, kind: before === null ? 'add' : 'edit', added: 1, removed: 0, lines: list('+', text).map(([s, n, line]) => [s, n + from, line]), cut: 0 }
}

/**
 * An agent in the same process that does what words in the message ask for, see PLAN.md. state is what check() says and can be
 * a function, reads false if it cannot be held to reading only, hasKey whether this PC has a key for it. calls collects everything the core has asked of it: {name, ...}.
 */
export function fakeAgent({ state = 'ready', account = 'plan', reads, hasKey, calls = [], wait = 5 } = {}) {
  const pause = (factor = 1) => delay(wait * factor)
  return {
    calls, reads, hasKey,
    async check(age) {
      const now = typeof state === 'function' ? state(age) : state
      return { state: now, account: now === 'ready' ? account : null, guide: 'https://code.claude.com/docs/en/setup',
        ...(now === 'login' ? { login: { exe: process.execPath, args: ['auth', 'login'] } } : {}) }
    },
    open({ folder, session, lang, dir, emit }) {
      calls.push({ name: 'open', folder, session, lang, dir })
      let current, count = 0, open = true
      const questions = new Map()

      async function run({ run: n, text, rights }) {
        const own = current = { n, steps: new Map(), over: false, stopped: false }
        const tell = event => { if (open && current === own && !own.over) emit({ run: n, ...event }) }
        own.end = (code, more = {}) => {
          for (const id of questions.keys()) tell({ type: 'asked', id })
          questions.clear()
          for (const [id, kind] of own.steps) tell({ type: 'step', id, kind, state: 'failed' })
          own.child?.kill()
          tell({ type: 'end', code, ...more })
          own.over = true
        }
        const id = name => name + '-' + ++count
        const say = words => { const key = id('text'); tell({ type: 'text', id: key, add: words }); tell({ type: 'text', id: key, text: words }) }
        const begin = (kind, values) => {
          const key = id('step')
          own.steps.set(key, kind)
          tell({ type: 'step', id: key, kind, state: 'running', ...values })
          return key
        }
        const finish = (key, state, values = {}) => {
          const kind = own.steps.get(key)
          if (own.steps.delete(key)) tell({ type: 'step', id: key, kind, state, ...values })
        }
        const ask = (step, values) => new Promise(resolve => {
          const key = id('ask')
          questions.set(key, resolve)
          tell({ type: 'ask', id: key, step, simple: false, ...values })
        })
        const change = async (path, words, simple = true) => {
          const planned = addition(path, words), step = begin('change', { path, change: planned.kind })
          const { yes } = await ask(step, { kind: 'file', changes: [planned], simple })
          if (!yes) return finish(step, 'failed')
          writeFileSync(path, words, { flag: 'a' })
          finish(step, 'done', { added: 1, removed: 0, ms: 3, detail: { changes: [planned] } })
        }
        const program = async (command, output) => {
          const step = begin('program', { target: command, label: 'Tests ausführen' })
          const { yes } = await ask(step, { kind: 'program', command, label: 'Tests ausführen' })
          finish(step, yes ? 'done' : 'failed', yes ? { ms: 1200, detail: { command, output } } : {})
        }
        const has = word => text.includes(word)

        tell({ type: 'session', id: session?.id ?? 'fake-session', started: session?.started ?? false })
        await pause()
        for (const [word, code, more] of [['#anmeldung', 'login'], ['#kontingent', 'limit', { until: Date.now() + 3_600_000 }], ['#ueberlast', 'busy'],
          ['#offline', 'offline'], ['#zulang', 'input'], ['#verloren', 'lost'], ['#absturz', 'failed'], ['#abgelehnt', 'key'],
          ['#fest', 'stuck', { why: 'repeat' }], ['#voll', 'full', { summary: 'Aufgabe: Rezepte sortieren\nFertig: Liste\nOffen: Mengen' }]]) {
          if (has(word)) return own.end(code, more)
        }
        tell({ type: 'session', id: session?.id ?? 'fake-session', started: true })
        if (has('#lesen')) {
          const files = readdirSync(folder, { withFileTypes: true }).filter(file => file.isFile()).slice(0, 2)
          for (const { name } of files) {
            const path = join(folder, name), step = begin('read', { path })
            await pause()
            finish(step, 'done', { ms: 2, detail: { text: readFileSync(path, 'utf8').slice(0, 8000) } })
          }
        }
        if (has('#aendern')) await change(join(folder, 'notizen.txt'), 'Neue Zeile\n')
        if (has('#zwei')) await Promise.all([change(join(folder, 'eins.txt'), 'Eins\n'), change(join(folder, 'zwei.txt'), 'Zwei\n')])
        if (has('#aussen')) await change(join(dirname(folder), 'aussen.txt'), 'Draußen\n')
        if (has('#programm')) await program('npm test', 'eins\nzwei\ndrei\nvier\nfünf\n')
        if (has('#werkzeug')) {
          const step = begin('other', { label: 'Kalender' })
          const { yes } = await ask(step, { kind: 'other', label: 'Kalender', detail: '{"tag":"Montag"}' })
          finish(step, yes ? 'done' : 'failed', { detail: { text: yes ? 'Montag frei' : 'Nein' } })
        }
        if (has('#viel')) {
          const step = begin('program', { target: 'dir /s' })
          finish(step, 'done', { ms: 900, detail: { command: 'dir /s', output: 'Zeile\n'.repeat(3000), cut: 97_000 } })
        }
        if (has('#boese')) {
          const step = begin('read', { path: join(folder, '<img src=x onerror=alert(1)>\u202Egnp.txt') })
          finish(step, 'failed', { detail: { text: '<script>alert(2)</script>' } })
          say('<script>alert(1)</script> **fett** \u202Etxt.exe [Link](javascript:alert(3)) <img src=x onerror=alert(4)>')
          await program('echo \u202E"<b>harmlos</b>"', '<script>alert(5)</script>')
        }
        if (has('#langsam')) {
          const key = id('text')
          for (let part = 1; part <= 20 && !own.over; part++) {
            tell({ type: 'text', id: key, add: 'Stück ' + part + ' ' })
            await delay(100)
          }
        }
        if (has('#abriss')) {
          const key = id('text')
          tell({ type: 'text', id: key, add: 'Halber Anf' })
          tell({ type: 'slow', code: 'offline' })
          await pause()
          tell({ type: 'text', id: key, text: '' })
          tell({ type: 'slow', code: null })
          tell({ type: 'text', id: key, add: 'Ganze ' })
          tell({ type: 'text', id: key, text: 'Ganze Antwort' })
        }
        if (has('#fuellstand')) tell({ type: 'fill', percent: 42 })
        if (has('#lang') && !has('#langsam')) {
          begin('program', { target: 'npm run watch' })
          own.child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
          calls.push({ name: 'child', pid: own.child.pid })
          return
        }
        if (own.over || current !== own) return
        say('Fertig: ' + rights)
        own.end('done')
      }
      return {
        send(message) {
          calls.push({ name: 'send', ...message })
          run(message).catch(() => current.end('failed'))
        },
        async answer(ask, answer) {
          calls.push({ name: 'answer', ask, ...answer })
          const resolve = questions.get(ask)
          if (!resolve) return false
          questions.delete(ask)
          resolve(answer)
          return !!answer.text
        },
        async stop() {
          calls.push({ name: 'stop' })
          await pause()
          if (current && !current.over) current.end('stopped')
        },
        async close() {
          calls.push({ name: 'close' })
          open = false
          current?.child?.kill()
        }
      }
    }
  }
}

/** Signed in as soon as this file exists */
export const signedInBy = file => () => !file || existsSync(file) ? 'ready' : 'login'

/** An agent that only does what the test tells it. calls holds what the core asked, as [name, ...values]. */
export function puppet({ state = 'ready', answer = () => false, stop } = {}) {
  const calls = []
  let emit, run
  return {
    calls,
    said: name => calls.filter(call => call[0] === name),
    /** Reports an event, for the last run or another one */
    tell: (type, values = {}, n = run) => emit({ type, run: n, ...values }),
    agent: {
      check: async () => ({ state: typeof state === 'function' ? state() : state, account: 'plan' }),
      open(options) {
        calls.push(['open', options])
        emit = options.emit
        return {
          send(message) { run = message.run; calls.push(['send', message]) },
          answer(...values) { calls.push(['answer', ...values]); return answer(...values) },
          stop() { calls.push(['stop']); return stop?.() },
          close() { calls.push(['close']) }
        }
      }
    }
  }
}
