import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { localAgent } from '../../local-agent/agent.mjs'
import { named } from '../../local-agent/detail.mjs'
import { openFolder } from '../../local-agent/folder.mjs'
import { ollama, openModel, pullModel, Trouble } from '../../local-agent/ollama.mjs'
import { limits } from '../limits.mjs'
import { lane } from '../run.mjs'
import { readJson, writeJson } from '../store.mjs'
import { brief, changeOf, textOf } from './changes.mjs'

const model = 'qwen3:8b'
/** What is downloaded for it, in bytes */
const modelSize = 5.2e9
const guide = 'https://ollama.com/download'
/** Before 0.9 Ollama cannot tell thoughts and answer apart. */
const tooOld = version => /^0\.[0-8](\.|$)/.test(version)
/** A question waits as long as the user likes. This is the longest time a timer can have. */
const forever = 2 ** 31 - 1

const kinds = { read_file: 'read', find_files: 'search', search_text: 'search', edit_file: 'change', run_command: 'program' }
/** Why a run ended, by the reasons of local-agent/reasons.mjs. The others mean that the model did not get anywhere. */
const codes = { answer: 'done', stopped: 'stopped', full: 'full', input: 'input', offline: 'offline', missing: 'model', remote: 'model', tools: 'model', failed: 'failed' }

const german = 'geändert|gesetzt|angepasst|aktualisiert|hinzugefügt|eingefügt|ergänzt|erstellt|angelegt|ersetzt|korrigiert|behoben|entfernt|gelöscht|sortiert|gespeichert|' +
  'geschrieben|dazugeschrieben|eingetragen|umbenannt|verschoben|eingebaut|umgesetzt'
const done = german + '|changed|updated|added|created|replaced|fixed|corrected|removed|deleted|modified|sorted|saved|written|wrote|renamed|moved|implemented|set to'
/** Matches whole words. A gap in the pattern stands for one blank. */
const words = pattern => new RegExp(`(?<!\\p{L})(?:${pattern.replaceAll(' ', '\\s+')})(?!\\p{L})`, 'iu')
const denied = words(`(?:(?:nichts?|nothing) (?:\\S+ )?|(?:not|never|\\w+n['’]t) (?:\\S+ ){0,2}|(?:kein\\p{L}*|no) (?:\\S+ ){0,3})(?:${done})`)
/** What was long ago is a story: "… wurde 1990 von Oma angelegt" */
const story = words('(?:wurden?|was|were) (?:(?:im Jahr|in) )?(?:1\\d|20)\\d\\d')
const claims = [
  words(`(?:habe?|wurden?|I|I['’]ve|has|have|was|were) .{0,150}?(?<!\\p{L})(?:${done})`),
  // "Der Rabatt beträgt jetzt …", "The list is now …"
  words('(?:ist|sind|steht|stehen|hat|haben|beträgt|is|are|has|have) (?:\\S+ ){0,3}(?:jetzt|nun|now)'),
  words('(?:Änderung(?:en)?|changes?) (?:ist|sind|is|are) (?:drin|fertig|gemacht|complete|done|made|in place)'),
  // "Rabatt auf 10 Prozent gesetzt."
  new RegExp(`^(?!.*(?<!\\p{L})(?:wird|werden)(?!\\p{L})).*(?<!\\p{L})(?:${german})\\P{L}*$`, 'iu'),
  new RegExp(`^\\P{L}*(?:${done}|erledigt|fertig|done)(?!\\p{L}|\\s+(?:ist|sind|with))`, 'iu')
]
/** Whether an answer says that something was changed: "Ich habe … geändert", "… was added", "Fertig" */
const claimed = text => text.split(/(?<=[.!?:;][*_"“”)]*)\s+|\n+|,?\s(?:dass|that)\s/)
  .some(said => claims.some(claim => claim.test(said)) && !denied.test(said) && !story.test(said))
/** "Kannst du … ändern?" wants a change, "Was hast du geändert?" does not. */
const request = words("(?!(?:hast|bist) )\\p{L}+st du|(?:können|könnten|würden) (?:Sie|wir)|(?:can|could|will|would) (?:you|we)|bitte|please")
/**
 * What the answer may hide, as the code of a note: the last program failed, or no file was changed although it was tried or
 * claimed. Whoever asks a question gets no such note, there the answer may speak of what was changed before. A program can
 * change files without anybody knowing, so after one that worked there is nothing to say.
 */
export function honest({ changed, last }, { tried, asked, text }) {
  if (last) return last.end === 'ok' ? undefined : 'programFailed'
  const question = /\?\s*$/m.test(asked) && !request.test(asked)
  return !changed.length && (tried || !question && claimed(text)) ? 'unchanged' : undefined
}

function findOllama() {
  const windows = process.platform === 'win32', name = windows ? 'ollama.exe' : 'ollama', { LOCALAPPDATA, PATH } = process.env
  const folders = [...(windows && LOCALAPPDATA ? [join(LOCALAPPDATA, 'Programs', 'Ollama')] : []), ...(PATH ?? '').split(delimiter).filter(Boolean)]
  return folders.map(folder => join(folder, name)).find(existsSync)
}

/** The model works for one chat at a time. The others wait in the order they came. */
function turns() {
  const waiting = []
  let taken = false
  return {
    get taken() { return taken },
    /** Resolves when it is the turn of the caller, rejects as soon as signal ends the wait. */
    async take(signal) {
      signal.throwIfAborted()
      if (!taken) return void (taken = true)
      await new Promise((resolve, reject) => {
        const begin = () => { signal.removeEventListener('abort', leave); resolve() }
        const leave = () => { waiting.splice(waiting.indexOf(begin), 1); reject(signal.reason) }
        waiting.push(begin)
        signal.addEventListener('abort', leave, { once: true })
      })
    },
    give() {
      const next = waiting.shift()
      taken = !!next
      next?.()
    }
  }
}

/** The local AI as an agent for chats. url is the Ollama it works with, find() names the program that starts it, starter see index.mjs. */
export function localAi({ url = 'http://127.0.0.1:11434', find = findOllama, starter } = {}) {
  const server = ollama(url), turn = turns()
  // loading: {done, stop} of the running download. trouble: why the last one failed. refused: the version that was too old for it
  let loading, trouble, refused, starting

  const total = () => Math.max(modelSize, loading?.total ?? 0)
  async function state() {
    if (loading) return { state: 'loading', done: loading.done, total: total() }
    if (starting) return { state: 'checking' }
    if (!find()) return { state: 'missing' }
    const soon = AbortSignal.timeout(3000)
    let version, files
    try { [version, files] = await Promise.all([server.version(soon), server.files(soon)]) } catch (error) {
      if (soon.aborted || error.message === 'offline') return { state: 'off' }
      throw error
    }
    if (tooOld(version) || version === refused) return { state: 'old' }
    if (files.some(file => file.name === model)) return { state: 'ready' }
    return { state: 'setup', total: total(), ...(trouble ? { trouble } : {}) }
  }

  return {
    images: false,
    check: async () => ({ account: null, guide, ...await state() }),
    /** Downloads the model, only when the user asks for it. changed() comes whenever check() has something new. */
    async setup(changed) {
      if (loading) return
      const stop = new AbortController()
      loading = { done: 0, stop }
      trouble = refused = undefined
      changed()
      try {
        await pullModel({ model, server, signal: stop.signal, every: 500, progress({ done, total }) {
          Object.assign(loading, { done, total })
          changed()
        } })
      } catch ({ message }) {
        if (message === 'old') refused = await server.version().catch(() => undefined)
        else if (!stop.signal.aborted) trouble = ['space', 'internet'].includes(message) ? message : 'failed'
      }
      loading = undefined
      changed()
    },
    cancel() { loading?.stop.abort() },
    /** Starts Ollama and resolves when it answers. It ends together with Pinbase Desktop, see the job in windows/ChatHost.cs. */
    start: () => starting ??= (async () => {
      let gone = false
      const child = spawn(find(), ['serve'], { env: { ...process.env, OLLAMA_HOST: new URL(url).host }, windowsHide: true, stdio: 'ignore' })
      child.once('error', () => { gone = true }).once('exit', () => { gone = true })
      child.unref()
      for (const end = Date.now() + 20_000; ; await delay(200)) {
        const last = gone || Date.now() > end
        if (await server.version(AbortSignal.timeout(2000)).catch(() => null)) return
        if (last) throw Error('offline')
      }
    })().finally(() => { starting = undefined }),
    open: options => openChat({ ...options, server, turn, starter })
  }
}

/** The message with its attachments as one text */
async function wordsOf(folder, text, files) {
  const parts = [text]
  for (const { kind, name, path } of files) {
    parts.push(kind === 'text' ? `Attached file ${name}:\n${await readFile(resolve(folder, path), 'utf8')}` : 'Attached file: ' + path)
  }
  return parts.filter(Boolean).join('\n\n')
}

/** What a question wants to change, compared with the file as it is now */
function plannedChange(path, { kind, before, after, hidden }) {
  // Nobody may allow characters he cannot see.
  const change = (from, to) => hidden ? changeOf(path, from && named(from, Infinity), named(to, Infinity)) : changeOf(path, from, to)
  if (kind === 'create') return change(null, after)
  const text = (textOf(path) ?? '').replaceAll('\r\n', '\n')
  const whole = change(text, kind === 'add' ? text + after : text.replace(before, () => after))
  // In a file with very long lines the passage alone says it better.
  return whole.cut || whole.lines.reduce((sum, line) => sum + line[2].length, 0) > limits.ask ? change(before, after) : whole
}

function openChat({ folder, session, lang, dir, emit, server, turn, starter }) {
  const file = join(dir, 'local.json'), inOrder = lane()
  let known = session?.started === true
  // saved is what the disk held at first, me the agent with the whole conversation, unsent a message it does not know yet.
  let saved, me, unsent, run

  const tell = (now, event) => { if (!now.closed) emit({ ...event, run: now.run }) }

  // ---- The conversation on the disk

  async function load() {
    saved = known ? await readJson(file, value => Array.isArray(value?.messages)) : { messages: [] }
    if (!saved) throw new Trouble('lost')
    // It was added right before Pinbase Desktop ended.
    if (saved.messages.findLast(m => m?.role === 'user')?.content !== saved.unsent) unsent = saved.unsent
  }
  const save = () => inOrder(async () => {
    try { await writeJson(file, { v: 1, messages: me?.messages ?? saved.messages, unsent }) } catch { return }
    if (known) return
    known = true
    if (run) tell(run, { type: 'session', id: 'local', started: true })
  })

  async function openAgent(now) {
    const ai = await openModel({ model, server, signal: now.stop.signal })
    me = localAgent({ ai, folder: openFolder(folder), messages: saved.messages, limits: { askMs: forever }, starter, allow: question, emit: hear })
  }

  // ---- A run

  /** Waits until the model is free for this chat. */
  async function take(now) {
    const waits = turn.taken
    if (waits) tell(now, { type: 'slow', code: 'waiting' })
    await turn.take(now.stop.signal)
    now.has = true
    if (waits) tell(now, { type: 'slow', code: null })
  }
  function give(now) {
    if (now.has) turn.give()
    now.has = false
  }

  async function work(now, { text, files = [], rights }) {
    if (!await stat(folder).then(found => found.isDirectory(), () => false)) return { code: 'folder' }
    now.read = rights === 'read'
    now.asked = text
    if (!saved) await load()
    let words = await wordsOf(folder, text, files)
    // Without a saved conversation the core sends everything again. Sent once more, it is the same message.
    if (known && unsent) words = `\n\n${unsent}`.endsWith('\n\n' + words) ? unsent : unsent + '\n\n' + words
    // In a summary the names of attached files are enough.
    const next = files.length ? [text, ...files.map(attached => attached.name)].filter(Boolean).join(' ') : words
    unsent = words
    await take(now)
    if (!me) await openAgent(now)
    now.stop.signal.throwIfAborted()
    const reason = await me.run(words)
    // The core gives a message that is too long back to the user. A full chat takes it along in its summary.
    if (!now.end.dropped || ['input', 'full'].includes(reason)) unsent = undefined
    if (reason === 'answer') {
      const code = honest(now.end, now)
      if (code) tell(now, { type: 'note', code })
    }
    if (reason === 'full') return { code: 'full', summary: await summarize(now, now.end.dropped ? next : undefined) }
    return ended(reason)
  }
  const ended = reason => codes[reason] ? { code: codes[reason] } : { code: 'stuck', why: reason }

  async function summarize(now, next) {
    if (now.stop.signal.aborted) return
    now.summing = true
    await me.summarize({ lang, next: next?.replace(/\s+/g, ' ').trim() })
    return now.summary
  }

  async function begin(now, message) {
    let end
    try { end = await work(now, message) } catch (error) {
      end = now.stop.signal.aborted ? { code: 'stopped' } : !(error instanceof Trouble) ? { code: 'failed' }
        : error.message === 'lost' ? { code: 'lost' } : ended(error.message)
    }
    give(now)
    // What the user has stopped is not sent again.
    if (end.code === 'stopped') unsent = undefined
    if (saved) await save()
    run = undefined
    tell(now, { type: 'end', ...end })
    now.over()
  }

  // ---- What the agent reports

  function hear(event) {
    const now = run
    if (now.summing) {
      if (event.type === 'summary') now.summary = event.text
      return
    }
    switch (event.type) {
      case 'text':
        now.text += event.text
        return tell(now, { type: 'text', id: 'text-' + now.texts, add: event.text })
      case 'thinking':
        now.texts++
        return
      case 'step': return step(now, event)
      case 'fill':
        void save()
        return tell(now, { type: 'fill', percent: Math.min(100, 100 * event.used / (event.size - event.reserve)) })
      case 'end': now.end = event
    }
  }

  function step(now, { id, tool, target, state, path, denied, stale, ms, detail }) {
    const kind = kinds[tool] ?? 'other'
    const place = path ? { path: join(folder, path) } : { target }
    const said = { type: 'step', id, kind, ...(kind === 'other' ? { label: tool } : place) }
    if (state === 'started') {
      now.texts++
      now.text = ''
      return tell(now, { ...said, state: 'running' })
    }
    void save()
    if (kind === 'change' && !denied) now.tried = true
    if (denied) return tell(now, { ...said, state: 'declined', ms, detail: now.wanted.get(id) ?? detail })
    if (detail?.change) {
      const { before, after } = detail.change, change = changeOf(place.path, before, after)
      return tell(now, { ...said, state, ms, change: change.kind, added: change.added, removed: change.removed, detail: { changes: [brief(change)] } })
    }
    tell(now, { ...said, state, ms, detail })
    if (stale) tell(now, { type: 'note', code: 'stale' })
  }

  /** Asks the user. Meanwhile the model is free for another chat. */
  async function question({ step: id, kind, path, command, forged, ...rest }, signal) {
    const now = run
    if (now.read) return false
    if (kind === 'command') {
      now.wanted.set(id, { command })
      tell(now, { type: 'ask', id, step: id, kind: 'program', command, simple: false })
    } else {
      const place = join(folder, path), change = plannedChange(place, { kind, ...rest })
      now.wanted.set(id, { changes: [brief(change)] })
      tell(now, { type: 'step', id, kind: 'change', path: place, change: change.kind, state: 'running' })
      // After a file that pretended to speak for the user, every change is asked about.
      tell(now, { type: 'ask', id, step: id, kind: 'file', changes: [change], simple: !forged })
    }
    give(now)
    const yes = await new Promise(resolve => {
      now.asks.set(id, resolve)
      signal.addEventListener('abort', () => {
        if (now.asks.delete(id)) tell(now, { type: 'asked', id })
        resolve(false)
      }, { once: true })
    })
    await take(now)
    return yes
  }

  return {
    send(message) {
      const now = run = { run: message.run, stop: new AbortController(), asks: new Map(), wanted: new Map(), asked: '', texts: 0, text: '', tried: false }
      now.ended = new Promise(resolve => { now.over = resolve })
      void begin(now, message)
    },
    /** The model only learns yes or no. The core sends the words of the user as the next message. */
    answer(id, { yes }) {
      const decide = run?.asks.get(id)
      run?.asks.delete(id)
      decide?.(yes)
      return false
    },
    async stop() {
      const now = run
      if (!now) return
      now.stop.abort()
      await me?.stop()
      await now.ended
    },
    async close() {
      if (run) run.closed = true
      await this.stop()
      await inOrder(() => {})
    }
  }
}
