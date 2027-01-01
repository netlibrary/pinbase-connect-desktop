import { resolve } from 'node:path'
import { topicOf } from './drawings.mjs'
import { limits } from './limits.mjs'
import { attachment, inside, plain, shown, visible } from './paths.mjs'
import { ranks } from './store.mjs'

const endCodes = new Set(['done', 'stopped', 'login', 'key', 'limit', 'credit', 'busy', 'offline', 'full', 'input', 'lost', 'model', 'old',
  'folder', 'stuck', 'failed'])
const stopTime = 5000, quitTime = 3000, closeTime = 4000, answerTime = 3000, pieceTime = 50
const rank = rights => ranks.indexOf(rights)
const chars = (value, max) => typeof value === 'string' ? visible(value.length > max ? value.slice(0, max - 1) + '…' : value) : undefined

/** Runs tasks one after the other. A failing one does not hold up the next. */
export function lane() {
  let last = Promise.resolve()
  return task => {
    const result = last.then(task)
    last = result.catch(() => {})
    return result
  }
}

/** Resolves with other if the promise takes longer than ms or fails. */
export function atMost(ms, promise, other) {
  let timer
  return Promise.race([Promise.resolve(promise).catch(() => other), new Promise(resolve => { timer = setTimeout(resolve, ms, other) })])
    .finally(() => clearTimeout(timer))
}

/** How much a question has to show */
const sizeOf = ({ command, detail, changes = [] }) =>
  (command ?? detail)?.length ?? changes.reduce((sum, { lines }) => sum + lines.reduce((all, line) => all + line[2].length + 1, 0), 0)

/** The drawing a file belongs to, if there is one */
const drawingIn = ({ drawing }) => drawing ? { drawing } : {}

/** What a run did to the files. shared means somebody else could have changed something, too. */
function changedBy(steps, shared) {
  const tried = steps.filter(step => step.state !== 'declined')
  if (tried.some(step => step.kind === 'change' && step.state === 'done')) return 'some'
  return shared || tried.some(step => ['change', 'program', 'other'].includes(step.kind)) ? 'maybe' : 'none'
}

/** What a chat is after its run has ended this way */
function afterwards(code) {
  const state = ['full', 'lost'].includes(code) ? code : ['done', 'stopped'].includes(code) ? 'idle' : 'held'
  return { state, why: state === 'held' ? code : null, since: null, queued: null }
}

/** Two messages of the user as one */
const joined = (first, second) => ({ text: [first?.text, second?.text].filter(Boolean).join('\n\n'),
  files: [...first?.files ?? [], ...second?.files ?? []] })
const none = message => message.text || message.files.length ? message : null

/** Throws if a message is larger than an agent may get. */
function fits({ text, files }) {
  if (text.length > limits.text) throw Error('invalid')
  if (files.length > limits.files) throw Error('file.many')
  if (files.reduce((sum, file) => sum + file.size, 0) > limits.textFiles) throw Error('file.total')
}

/**
 * Copies attachments into the folder of a chat. keys belongs to the window: key → {name, path, drawing?, temp?}. Nothing is final before
 * done(); undo() removes the copies again. images: false refuses pictures.
 */
export async function attach(list, { keys, files, folder, images = true }) {
  const rows = []
  const allowed = kind => { if (kind === 'image' && !images) throw Error('file.type') }
  const undo = () => Promise.all(rows.filter(row => row.copied).map(row => files.drop(row.file.path)))
  try {
    for (const id of new Set(list)) {
      const key = keys.get(id)
      if (!key) throw Error('unknown')
      if (key.file) allowed(key.file.kind)
      if (key.file && files.place(key.file.path) === key.path) { rows.push({ id, key, file: key.file }); continue }
      const { kind, name, body, save, path, size } = await attachment(key.path, folder)
      allowed(kind)
      const copy = body && await files.copy(save, body).catch(() => { throw Error('store') })
      rows.push({ id, key, copied: !!copy, file: { name: key.name ?? name, kind, path: copy ?? path, size, ...drawingIn(key) } })
    }
  } catch (error) {
    await undo()
    throw error
  }
  return {
    files: rows.map(row => row.file),
    undo,
    /** From now on the keys stand for the copies. */
    done() {
      const used = rows.filter(row => row.copied && row.key.temp).map(row => row.key.path)
      for (const { id, file, copied } of rows) if (copied) keys.set(id, { name: file.name, path: files.place(file.path), file })
      return used
    }
  }
}

/**
 * One chat. data is what chat.json holds, files the folder of the chat, agent the program it talks to.
 * hub connects it with the rest: page(message) to the window, status() after each change, notice(kind), ready(rights) and
 * folder() throw if the agent or the folder cannot be used, drawings() names the folder with drawings, began() before a
 * run, key(file) and keys for attachments, unlink(paths) for pasted pictures, now().
 * Everything that happens to a chat goes through one lane, so an event of the agent never meets a half finished command.
 */
export function openChat({ data, files, agent, lang, hub }) {
  const { page, now } = hub
  const inLane = lane()
  // run: {n, rights, texts, steps, asks, denied, live, late, shared, over, timer}
  let run, runs = 0, client, rest, slow = null, open = false, gone = false
  let piece = { i: 0, add: '' }, pieceTimer

  const busy = () => ['working', 'asking', 'stopping'].includes(data.state)
  const working = () => ['working', 'asking'].includes(data.state)
  const ended = () => ['full', 'lost'].includes(data.state)
  const names = message => message && { text: message.text, files: message.files.map(file => ({ name: file.name, kind: file.kind, ...drawingIn(file) })) }
  const withKeys = message => message && { text: message.text, files: message.files.map(file => {
    const path = file.kind === 'path' ? data.folder + '/' + file.path : files.place(file.path)
    const key = hub.key({ name: file.name, path, ...drawingIn(file), ...(file.kind === 'path' ? {} : { file }) })
    return { key, name: file.name, kind: file.kind, ...drawingIn(file) }
  }) }
  const view = () => {
    const { id, project, folder, title, agent, key, rights, state, why, since, updated, unread, fill } = data
    return { id, project, folder, title, agent, key, rights, state, why, since, updated, unread, fill, slow, queued: names(data.queued) }
  }
  const viewItem = item => item.t === 'user' ? { ...item, files: names(item).files } : item

  /** Every task of this chat. The first one reads the log. */
  const work = task => inLane(async () => {
    if (gone) throw Error('unknown')
    await files.load().then(tidy, () => { throw Error('store') })
    return task()
  })
  let tidied
  /** Once per start: copies nobody needs any more go away. */
  function tidy() {
    data.next = Math.max(data.next, files.next)
    const messages = [...[...files.items.values()].filter(item => item.t === 'user'), data.queued, data.draft]
    return tidied ??= files.sweep(new Set(messages.flatMap(m => m?.files ?? []).map(file => file.path)))
  }

  function show(item) {
    files.items.set(item.i, item)
    if (piece.i === item.i) piece = { i: 0, add: '' }
    if (open) page({ on: 'item', chat: data.id, item: viewItem(item) })
  }
  function tell() {
    page({ on: 'chat', chat: view() })
    hub.status()
  }
  /** Saves entries and the state. The work goes on if that fails, the entries follow later. */
  async function keep(...entries) {
    try {
      if (entries.length) await files.append(entries)
      await files.save(data)
    } catch { page({ on: 'trouble', code: 'store' }) }
  }
  async function log(...entries) {
    try { await files.append(entries) } catch { page({ on: 'trouble', code: 'store' }) }
  }
  /** Changes the state for good or not at all. */
  async function change(values) {
    const before = { ...data }
    Object.assign(data, values)
    try { await files.save(data) } catch {
      Object.assign(data, before)
      throw Error('store')
    }
  }

  /**
   * Messages that will not be sent have gone back in front of what the user is typing. The chat is told first, so none of
   * them stands there twice.
   */
  function tellBack(messages) {
    tell()
    if (open) for (const message of messages) page({ on: 'draft', chat: data.id, add: withKeys(message) })
  }

  // ---- A run

  /**
   * Saves a message, says so with done() and hands it to the agent. Throws "store" if it could not be saved, then nothing has
   * happened. again means the message is already in the log, card is the entry it replaces.
   */
  async function begin(message, { done = () => {}, again, card, draft = data.draft, check } = {}) {
    const at = now(), before = { ...data }
    const item = again ?? { i: data.next, t: 'user', at, text: message.text, files: message.files }
    // What the user has stopped is not sent again.
    const all = [...files.items.values()], stopped = all.findLast(other => other.t === 'end' && other.code === 'stopped')?.i ?? 0
    const own = all.filter(other => other.t === 'user' && other.i > stopped && other.i < item.i)
    Object.assign(data, { state: 'working', why: null, since: at, unread: false, queued: null, draft })
    if (!again) Object.assign(data, { next: data.next + 1, updated: at })
    let takeBack
    try {
      // Until the log has the message, chat.json keeps it as a waiting one. So a crash in between loses nothing.
      await files.save({ ...data, next: again ? data.next : item.i, queued: again ? null : message })
      takeBack = await files.commit(card ?? item)
      await files.save(data)
    } catch {
      await takeBack?.()
      Object.assign(data, before)
      await files.save(data).catch(() => {})
      throw Error('store')
    }
    let over
    run = { n: ++runs, rights: data.rights, texts: new Map(), steps: new Map(), asks: new Map(), denied: new Set(), shared: false,
      over: new Promise(resolve => { over = resolve }), end: over }
    slow = null
    hub.began()
    done()
    show(card ?? item)
    tell()
    clearTimeout(rest)
    if (check && !await check()) return finish({ code: 'folder' })
    // An agent that never took the conversation knows nothing of the messages before.
    const whole = data.session?.started ? message : own.concat(message).reduce(joined)
    launch(run.n, { text: whole.text, rights: data.rights, key: data.key, drawings: shown(data.folder, hub.drawings()),
      files: whole.files.map(({ kind, name, path }) => ({ kind, name, path: kind === 'path' ? path : files.place(path) })) })
  }

  function launch(n, message) {
    const failed = () => event({ type: 'end', run: n, code: 'failed' })
    try {
      client ??= agent.open({ folder: data.folder, session: data.session, lang, dir: files.dir, emit: event })
      Promise.resolve(client.send({ run: n, ...message })).catch(failed)
    } catch { failed() }
  }

  /** Everything the agent reports. What belongs to an earlier run does not count. */
  function event(e) {
    inLane(async () => {
      if (run && e?.run === run.n && Object.hasOwn(events, e.type)) await events[e.type](e)
    }).catch(error => console.error('chat event', error?.code ?? error?.name))
  }

  async function endText() {
    const item = run.live
    if (!item) return
    run.live = undefined
    delete item.live
    show(item)
    if (item.text.trim()) await log(item)
  }

  async function stepOf(id, values) {
    await endText()
    const item = { i: data.next++, t: 'step', at: now(), state: 'running', more: false, ...values }
    run.steps.set(id, item)
    return item
  }

  const events = {
    async session({ id, started }) {
      if (data.session?.id === id && data.session.started === started) return
      data.session = { id, started: started === true }
      await keep()
    },
    async text({ id, add, text }) {
      let item = run.texts.get(id)
      if (run.live !== item) await endText()
      const fresh = !item
      if (item?.cut && text === undefined) return
      if (fresh) {
        if (!(text ?? add)) return
        item = { i: data.next++, t: 'text', at: now(), text: '' }
        run.texts.set(id, item)
      }
      const whole = text ?? item.text + add, length = item.text.length, live = item.live
      item.live = true
      run.live = item
      item.text = whole.slice(0, limits.answer)
      if (whole.length > limits.answer) item.cut = true
      else delete item.cut
      if (fresh || !live || text !== undefined || item.cut) show(item)
      else if (open) {
        piece = { i: item.i, add: (piece.i === item.i ? piece.add : '') + item.text.slice(length) }
        pieceTimer ??= setTimeout(() => {
          pieceTimer = undefined
          if (open && piece.i) page({ on: 'text', chat: data.id, i: piece.i, add: piece.add })
          piece = { i: 0, add: '' }
        }, pieceTime)
      }
    },
    async step(e) {
      let item = run.steps.get(e.id)
      if (item && item.state !== 'running') return
      const fresh = !item
      item ??= await stepOf(e.id)
      const target = e.path ? shown(data.folder, e.path) : e.target
      const drawing = e.kind === 'read' && e.path && topicOf(hub.drawings(), resolve(data.folder, e.path))
      for (const [name, value] of Object.entries({ kind: drawing ? 'drawing' : e.kind, label: chars(e.label, 300), target: chars(target, 300),
        change: e.change, added: e.added, removed: e.removed, ms: e.ms })) if (value !== undefined) item[name] = value
      if (['done', 'failed', 'declined'].includes(e.state)) item.state = e.state === 'failed' ? unfinished(e.id) : e.state
      const detail = e.detail && Object.keys(e.detail).length ? { ...e.detail } : undefined
      if (detail?.command) detail.command = visible(detail.command)
      if (detail?.changes) detail.changes = detail.changes.map(shownChange)
      if (detail) item.more = true
      show(item)
      if (fresh || item.state !== 'running') await log(detail ? { ...item, detail } : item)
    },
    async ask(e) {
      const paths = [...(e.changes ?? []).flatMap(c => [c.path, c.to]), e.path].filter(path => path !== undefined && path !== null)
      let step = run.steps.get(e.step)
      if (!step) {
        step = await stepOf(e.step, { kind: { file: 'change', program: 'program', read: 'read' }[e.kind] ?? 'other' })
        show(step)
        await log(step)
      }
      const rights = effective()
      if (data.state === 'stopping' || rights === 'read') return void decide(e.id, { step: e.step }, { yes: false })
      const harmless = e.kind === 'file' && e.simple === true && paths.length > 0
        && (await Promise.all(paths.map(path => plain(data.folder, path)))).every(Boolean)
      if (harmless && rights === 'write') return void decide(e.id, { step: e.step }, { yes: true })
      // A question that cannot be shown in full is no question.
      if (sizeOf(e) > limits.ask) {
        void decide(e.id, { step: e.step }, { yes: false, long: true })
        return events.note({ code: 'long' })
      }
      const ways = await Promise.all(paths.map(path => inside(data.folder, path)))
      const item = { i: data.next++, t: 'ask', at: now(), step: step.i, kind: ['file', 'program', 'read'].includes(e.kind) ? e.kind : 'other' }
      const more = { label: chars(e.label, 300), command: e.command === undefined ? undefined : visible(e.command),
        changes: e.changes?.map(shownChange), target: e.path ? shown(data.folder, e.path) : undefined,
        detail: e.detail === undefined ? undefined : visible(e.detail), outside: ways.includes(null) || undefined }
      for (const [name, value] of Object.entries(more)) if (value !== undefined) item[name] = value
      Object.assign(item, { always: harmless, state: 'open' })
      run.asks.set(e.id, { item, step: e.step })
      const first = data.state !== 'asking'
      data.state = 'asking'
      show(item)
      tell()
      if (first) hub.notice('waits')
      await keep(item)
    },
    async asked({ id }) {
      const ask = run.asks.get(id)
      if (ask?.item.state !== 'open') return
      await closeAsks([ask], 'gone')
    },
    async fill({ percent }) {
      data.fill = Math.max(0, Math.min(100, Math.round(percent)))
      tell()
      await keep()
    },
    slow({ code }) {
      slow = code ?? null
      tell()
    },
    /** once: only the first time in a chat */
    async note({ code, once }) {
      if (once && [...files.items.values()].some(item => item.t === 'note' && item.code === code)) return
      const item = { i: data.next++, t: 'note', at: now(), code }
      await endText()
      show(item)
      await log(item)
    },
    end: e => finish(e)
  }

  const shownChange = change => ({ ...change, path: shown(data.folder, change.path), ...(change.to ? { to: shown(data.folder, change.to) } : {}) })
  /** More rights count at once, except for a run that began with reading only. */
  const effective = () => run.rights === 'read' ? 'read' : data.rights
  /** What a step without a result is: refused, stopped by the user or failed */
  const unfinished = (id, stopped = data.state === 'stopping') => run.denied.has(id) ? 'declined' : stopped ? 'stopped' : 'failed'
  const openAsks = () => [...run.asks].map(([id, ask]) => ({ id, ...ask })).filter(ask => ask.item.state === 'open')

  /** Tells the agent. Resolves with whether it took the text along. */
  function decide(id, { step }, answer) {
    if (!answer.yes) run.denied.add(step)
    return (async () => await client.answer(id, answer) === true)().catch(() => false)
  }
  /** The agent took the text of the user along with a no. */
  async function took(text) {
    const at = now(), item = { i: data.next++, t: 'user', at, text, files: [] }
    await endText()
    data.updated = at
    show(item)
    await keep(item)
  }
  /** It took the text after all, so the text does not wait any more. */
  async function tookLate({ text, at }) {
    run.late = undefined
    const { queued } = data
    if (queued?.text.startsWith(text, at)) {
      const before = { text: queued.text.slice(0, at).trimEnd() }, after = { text: queued.text.slice(at + text.length).trimStart(), files: queued.files }
      data.queued = none(joined(before, after))
    }
    await took(text)
    tell()
  }
  async function closeAsks(asks, state) {
    for (const { item } of asks) {
      item.state = state
      show(item)
    }
    if (data.state === 'asking' && !openAsks().length) data.state = 'working'
    tell()
    await keep(...asks.map(ask => ask.item))
  }

  async function finish(e) {
    const code = endCodes.has(e.code) ? e.code : 'failed'
    clearTimeout(run.timer)
    await endText()
    const asks = openAsks()
    for (const ask of asks) run.denied.add(ask.step)
    if (asks.length) await closeAsks(asks, 'gone')
    for (const [id, step] of run.steps) {
      if (step.state !== 'running') continue
      step.state = unfinished(id, data.state === 'stopping' || code === 'stopped')
      show(step)
      await log(step)
    }
    const final = ['full', 'lost'].includes(code) ? code : data.state === 'stopping' ? 'stopped' : code
    // Otherwise the agent could get the same text twice.
    if (final === 'done' && run.late && await atMost(answerTime, run.late.taken, false)) await tookLate(run.late)
    const waiting = data.queued, over = run.end
    let end
    if (final !== 'done') {
      end = { i: data.next++, t: 'end', at: now(), code: final }
      if (final === 'stuck' && e.why) end.why = e.why
      if (Number.isFinite(e.until)) end.until = e.until
      end.changed = changedBy([...run.steps.values()], run.shared)
      if (final === 'full' && e.summary) end.summary = e.summary
      show(end)
    }
    run = undefined
    over()
    if (final === 'done' && waiting) {
      try { return await begin(waiting, { check: () => hub.folder().then(() => true, () => false) }) } catch {
        page({ on: 'trouble', code: 'store' })
      }
    }
    // The window must not take the agent for ready when it shows what is missing.
    if (['login', 'old', 'offline', 'model'].includes(final)) await atMost(answerTime, hub.refused())
    Object.assign(data, afterwards(final))
    slow = null
    const back = waiting ? [waiting] : []
    if (final === 'input') back.push(lastOwn())
    for (const message of back) data.draft = joined(message, data.draft)
    if (final !== 'stopped') data.unread = true
    await keep(...(end ? [end] : []))
    tellBack(back)
    if (final === 'done') hub.notice('done')
    if (data.state === 'held') hub.notice('waits')
    rest = setTimeout(() => inLane(() => run ? undefined : leave()), limits.idle).unref()
  }

  const lastOwn = () => [...files.items.values()].findLast(item => item.t === 'user')

  /** Ends the program of the agent. Whatever follows in the lane finds it gone. */
  async function leave() {
    const old = client
    client = undefined
    clearTimeout(rest)
    if (old) await atMost(closeTime, (async () => old.close())())
  }

  async function halt() {
    const { n } = run
    data.state = 'stopping'
    const asks = openAsks()
    run.timer = setTimeout(() => inLane(async () => {
      if (run?.n !== n) return
      await finish({ code: 'stopped' })
      await leave()
    }), stopTime)
    Promise.resolve().then(() => client?.stop()).catch(() => {})
    for (const ask of asks) run.denied.add(ask.step)
    await closeAsks(asks, 'gone')
  }

  /** Puts a message into the queue. Throws before anything has changed. */
  async function enqueue(message, attached, values = {}) {
    const queued = joined(data.queued, message)
    try {
      fits(queued)
      await change({ queued, ...values })
    } catch (error) {
      await attached.undo()
      throw error
    }
    hub.unlink(attached.done())
  }

  return {
    data, view,
    get busy() { return busy() },
    get rights() { return data.rights },
    texts: () => files.texts(),
    /** Another chat works in the same folder. */
    share() { if (run) run.shared = true },

    /** Hands over everything the window shows. reply comes before any further event. */
    open: reply => work(() => {
      open = true
      piece = { i: 0, add: '' }
      const items = [...files.items.values()]
      reply({ chat: view(), items: items.slice(-limits.items).map(viewItem), more: items.length > limits.items, draft: withKeys(data.draft) })
    }),
    close() { open = false },
    before: i => work(() => {
      const items = [...files.items.values()].filter(item => item.i < i)
      return { items: items.slice(-limits.items).map(viewItem), more: items.length > limits.items }
    }),
    /** What was attached to the last message, for a chat that goes on from here. */
    lastFiles: () => work(() => ({ files: withKeys(lastOwn())?.files ?? [] })),
    detail: i => work(async () => {
      const detail = files.items.get(i)?.more ? await files.detail(i).catch(() => { throw Error('store') }) : undefined
      if (!detail) throw Error('unknown')
      return { detail }
    }),

    /** The first message of a new chat. The caller has checked everything. */
    first: (message, reply) => inLane(async () => {
      tidied = true
      await begin(message, { done: reply })
    }),
    send: ({ text, keys }, reply) => work(async () => {
      if (ended() || data.state === 'stopping') throw Error('state')
      if (!working()) {
        await hub.folder()
        await hub.ready(data.rights)
      }
      const attached = await attach(keys, { keys: hub.keys, files, folder: data.folder, images: agent?.images })
      const message = { text, files: attached.files }
      if (working()) {
        await enqueue(message, attached, { draft: null })
        reply({ queued: true })
        return tell()
      }
      try {
        fits(message)
        await begin(message, { draft: null, done() {
          hub.unlink(attached.done())
          reply({ queued: false })
        } })
      } catch (error) {
        await attached.undo()
        throw error
      }
    }),
    retry: reply => work(async () => {
      if (data.state !== 'held') throw Error('state')
      await hub.folder()
      await hub.ready(data.rights)
      const again = lastOwn(), end = [...files.items.values()].findLast(item => item.t === 'end')
      if (!again) throw Error('state')
      await begin({ text: again.text, files: again.files }, { again, card: { ...(end ?? again), ...(end ? { again: true } : {}) }, done: reply })
    }),
    unqueue: () => work(async () => {
      const { queued } = data
      if (!queued) throw Error('state')
      await change({ queued: null, draft: joined(queued, data.draft) })
      tellBack([queued])
    }),
    stop: () => work(async () => {
      if (!working()) throw Error('state')
      await halt()
    }),
    /** i is the entry of a question, null for all open ones. */
    answer: ({ i, yes, always, text, keys }, reply) => work(async () => {
      const asks = data.state === 'asking' ? openAsks().filter(ask => i === null || ask.item.i === i) : []
      if (!asks.length) throw Error('state')
      if (always && !asks[0].item.always) throw Error('invalid')
      const attached = await attach(keys, { keys: hub.keys, files, folder: data.folder, images: agent?.images })
      const message = { text, files: attached.files }
      if (message.files.length) await enqueue(message, attached, { draft: null })
      else if (text) fits(joined(data.queued, message))
      if (always) data.rights = 'write'
      await closeAsks(asks, yes ? 'yes' : 'no')
      if (!text || message.files.length) {
        for (const ask of asks) decide(ask.id, ask, { yes })
        return
      }
      for (const ask of asks.slice(0, -1)) decide(ask.id, ask, { yes })
      const taken = decide(asks.at(-1).id, asks.at(-1), { yes, text })
      data.draft = null
      if (await atMost(answerTime, taken, false)) await took(text)
      else {
        const { n } = run, queued = joined(data.queued, message)
        const late = run.late = { text, taken, at: queued.text.length - text.length }
        data.queued = queued
        await keep()
        void taken.then(yes => yes && inLane(() => run?.n === n && run.late === late ? tookLate(late) : undefined))
      }
      reply()
      tell()
    }),
    rights: rights => work(async () => {
      if (ended()) throw Error('state')
      if (rights === data.rights) return
      if (rights === 'read') hub.readable()
      const lower = working() && rank(rights) < rank(effective())
      await change({ rights })
      if (lower) await halt()
      else tell()
    }),
    /** From now on the account of the user instead of the key. */
    plan: () => work(async () => {
      if (run) throw Error('state')
      await change({ key: false })
      tell()
    }),
    rename: title => work(async () => {
      await change({ title })
      tell()
    }),
    seen: () => work(async () => {
      if (!data.unread) return
      data.unread = false
      tell()
      await keep()
    }),
    draft: ({ text, keys }) => work(async () => {
      const attached = await attach(keys, { keys: hub.keys, files, folder: data.folder })
      try { await change({ draft: none({ text, files: attached.files }) }) } catch (error) {
        await attached.undo()
        throw error
      }
      hub.unlink(attached.done())
    }),
    /** The folder of the project has a new place. */
    move: folder => work(async () => {
      if (run) throw Error('state')
      await leave()
      await change({ folder })
      tell()
    }),
    /** After a crash: what was running is over, and what was waiting is a draft again. */
    recover: () => inLane(async () => {
      if (!busy() && !data.queued) return
      const { next } = data
      await files.load().then(tidy).catch(() => {})
      const own = lastOwn()
      // It was being sent and is in the log already.
      const queued = own?.i >= next && own.text === data.queued?.text ? null : data.queued
      const items = [...files.items.values()], entries = []
      let end = items.at(-1)
      if (busy() && !(end?.t === 'end' && end.i >= next)) {
        for (const item of items) {
          if (item.t === 'step' && item.state === 'running') entries.push(Object.assign(item, { state: 'failed' }))
          if (item.t === 'ask' && item.state === 'open') entries.push(Object.assign(item, { state: 'gone' }))
        }
        const steps = items.filter(item => item.t === 'step' && item.i > (own?.i ?? 0))
        end = { i: data.next++, t: 'end', at: now(), code: 'broken', changed: changedBy(steps, true) }
        files.items.set(end.i, end)
        entries.push(end)
      }
      if (busy()) Object.assign(data, afterwards(end.code))
      Object.assign(data, { queued: null, draft: queued ? joined(queued, data.draft) : data.draft })
      await keep(...entries)
    }),
    /** Pinbase Desktop ends: the state is saved first, then the agent stops. */
    async quit() {
      const halted = await atMost(quitTime, inLane(async () => {
        if (!run) return false
        await finish({ code: 'stopped' })
        return true
      }))
      gone = true
      if (halted) await atMost(quitTime, (async () => client?.stop())())
      await atMost(1500, leave())
    },
    /** Stops the work and deletes the chat. */
    async remove() {
      await work(async () => { if (working()) await halt() })
      while (run) await run.over
      await work(async () => {
        if (run) throw Error('state')
        await leave()
        await files.remove().catch(() => { throw Error('store') })
        gone = true
        open = false
      })
    }
  }
}
