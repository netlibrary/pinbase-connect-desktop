import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir, realpath, rename, rm, truncate, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { safeName } from './paths.mjs'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const ranks = ['read', 'ask', 'write']
/** What new chats with Claude Code work with: the account of the user or the key of this PC */
export const choices = ['plan', 'key']
export const states = ['idle', 'working', 'asking', 'stopping', 'held', 'full', 'lost']

/** A virus scanner can hold a file for a moment. */
async function patient(task) {
  for (let left = 5; ; left--) {
    try { return await task() } catch (error) {
      if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
      await delay(50)
    }
  }
}

/** Replaces a file as a whole or not at all. */
export async function writeJson(file, value) {
  const temp = file + '.tmp'
  try {
    const handle = await open(temp, 'w')
    try {
      await handle.writeFile(JSON.stringify(value))
      await handle.sync()
    } finally { await handle.close() }
    await patient(() => rename(temp, file))
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

/** The content of a file, undefined if it is missing or broken. A broken one is kept under another name. */
export async function readJson(file, valid) {
  let text
  try { text = await patient(() => readFile(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  try {
    const value = JSON.parse(text)
    if (value?.v > 1 || valid(value)) return value
  } catch { /* Not JSON */ }
  await patient(() => rename(file, file + '.broken'))
}

/** Every line that can be read, as its text and its value */
function* lines(raw) {
  for (let from = 0, to; from < raw.length; from = to + 1) {
    to = raw.indexOf(10, from)
    if (to < 0) to = raw.length
    const text = raw.toString('utf8', from, to)
    try { yield { text, value: JSON.parse(text) } } catch { /* Cut off by a crash */ }
  }
}

/** Title of a chat from its first message */
export function titleOf(text) {
  // The start of a line is enough, and links in a very long one would take their time.
  const plain = text.split(/\r?\n/).map(line => line.slice(0, 1000).replace(/^\s*(?:(?:>|#{1,6}|[-*+]|\d+[.)])\s+)*/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|[*`~]/g, '').replace(/^\s*(?:Aufgabe|Task):/i, '').replace(/[\s\p{Cc}]+/gu, ' ').trim()).find(Boolean) ?? ''
  if (plain.length <= 60) return plain
  const cut = plain.slice(0, 59), end = cut.lastIndexOf(' ')
  return cut.slice(0, end > 20 ? end : 59).trimEnd() + '…'
}

/** Title of a chat that continues another one */
export function nextTitle(title) {
  const [, base, count] = /^(.*) \((\d+)\)$/s.exec(title) ?? [, title, 1]
  return base.slice(0, 110) + ' (' + (Number(count) + 1) + ')'
}

/** The folder of one chat. items holds its entries without the details, which stay on disk. */
export function chatFiles(dir) {
  const log = join(dir, 'log.jsonl'), copies = join(dir, 'files')
  const items = new Map()
  // Entries that could not be written yet, and whether the file ends inside a line
  let waiting = [], gap = false, loading, texts

  async function write(entries, sure) {
    const handle = await open(log, 'a')
    const { size } = await handle.stat().catch(async error => { await handle.close(); throw error })
    try {
      await handle.appendFile((gap ? '\n' : '') + entries.map(entry => JSON.stringify(entry) + '\n').join(''))
      if (sure) await handle.sync()
      await handle.close()
      gap = false
      return size
    } catch (error) {
      await handle.close().catch(() => {})
      await truncate(log, size).catch(() => { gap = true })
      throw error
    }
  }
  async function load() {
    const raw = await patient(() => readFile(log)).catch(error => {
      if (error.code === 'ENOENT') return Buffer.alloc(0)
      throw error
    })
    gap = raw.length > 0 && raw.at(-1) !== 10
    for (const { value } of lines(raw)) {
      if (!Number.isSafeInteger(value?.i) || typeof value.t !== 'string') continue
      const { detail, ...item } = value
      items.set(item.i, item)
    }
    const sorted = [...items].sort(([a], [b]) => a - b)
    items.clear()
    for (const [i, item] of sorted) items.set(i, item)
  }
  return {
    dir, items,
    get next() { return Math.max(0, ...[...items.keys()].slice(-1)) + 1 },
    load() { return loading ??= load().catch(error => { loading = undefined; throw error }) },
    /** Starts a new chat. */
    async create(data, project) {
      await mkdir(dir)
      loading = Promise.resolve()
      await write([{ t: 'head', v: 1, id: data.id, project, folder: data.folder, agent: data.agent, created: data.created }])
    },
    /** The first line, undefined if it cannot be read */
    async head() {
      const raw = await patient(() => readFile(log)).catch(() => Buffer.alloc(0))
      const { value } = lines(raw).next().value ?? {}
      return value?.t === 'head' && value.v === 1 ? value : undefined
    },
    save(data) { return writeJson(join(dir, 'chat.json'), data) },
    /** Adds entries. What fails now goes along next time. */
    async append(entries) {
      waiting.push(...entries)
      if (!waiting.length) return
      await write(waiting)
      waiting = []
    },
    /** Adds an entry for good or not at all. Returns how to take it back. */
    async commit(entry) {
      await this.append([])
      const size = await write([entry], true)
      return () => truncate(log, size).catch(() => {})
    },
    /** The details of a step */
    async detail(i) {
      const raw = await patient(() => readFile(log)), begin = Buffer.from('\n{"i":' + i + ',')
      const at = raw.lastIndexOf(begin)
      if (at >= 0) for (const { value } of lines(raw.subarray(at + 1))) return value.detail
    },
    /** Everything the user wrote, for the search */
    async texts() {
      await loading
      if (loading) return [...items.values()].filter(item => item.t === 'user').map(item => item.text)
      return texts ??= [...lines(await patient(() => readFile(log)))].filter(line => line.value?.t === 'user').map(line => String(line.value.text))
    },
    /** Saves a copy and returns its name. */
    async copy(name, body) {
      await mkdir(copies, { recursive: true })
      for (let n = 1; ; n++) {
        const file = n + '-' + safeName(name)
        try {
          await writeFile(join(copies, file), body, { flag: 'wx' })
          return file
        } catch (error) {
          if (error.code === 'EEXIST') continue
          await unlink(join(copies, file)).catch(() => {})
          throw error
        }
      }
    },
    place: name => join(copies, name),
    drop: name => unlink(join(copies, name)).catch(() => {}),
    /** Removes copies nothing refers to any more. */
    async sweep(used) {
      for (const name of await readdir(copies).catch(() => [])) if (!used.has(name)) await this.drop(name)
    },
    async remove() {
      const gone = join(dirname(dir), '.weg-' + basename(dir))
      try { await patient(() => rename(dir, gone)) } catch {
        // Another program holds a file. The next start removes the folder.
        return await writeFile(join(dir, '.weg'), '')
      }
      await rm(gone, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    }
  }
}

/** Keeps every other program with these chats away. Throws "taken" if one has them and does not end within wait. */
async function lock(root, wait) {
  const name = 'pinbase-chats-' + createHash('sha256').update((await realpath(root)).toLowerCase()).digest('hex').slice(0, 32)
  for (const until = Date.now() + wait; ;) {
    const server = createServer(socket => socket.destroy())
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(process.platform === 'win32' ? '\\\\.\\pipe\\' + name : '\0' + name, resolve)
      })
      server.unref()
      return () => new Promise(resolve => server.close(resolve))
    } catch {
      if (Date.now() >= until) throw Error('taken')
      await delay(100)
    }
  }
}

const isText = value => typeof value === 'string'
const isProject = p => uuid.test(p?.id) && isText(p.name) && Array.isArray(p.folders) && p.folders.every(isText)
const isMessage = m => m === null || (isText(m?.text) && Array.isArray(m.files) && m.files.every(f => isText(f?.name) && isText(f.path)))
const isChat = id => d => d?.v === 1 && d.id === id && [d.project, d.folder, d.title, d.agent].every(isText) && ranks.includes(d.rights)
  && states.includes(d.state) && Number.isFinite(d.updated) && Number.isFinite(d.created) && isMessage(d.queued) && isMessage(d.draft)
  && ['boolean', 'undefined'].includes(typeof d.key) && (d.session === null || (isText(d.session?.id) && typeof d.session.started === 'boolean'))

/** A new chat as it is stored. key: It works with the key of this PC instead of the account. */
export const newChat = values => ({ v: 1, title: '', rights: 'ask', key: false, state: 'idle', why: null, since: null, unread: false, fill: null,
  session: null, queued: null, draft: null, next: 1, ...values })

/** Builds a chat from its log if chat.json is broken. The agent cannot continue it. */
async function rebuild(id, files) {
  const head = await files.head()
  if (head?.id !== id || !isText(head.folder) || !isText(head.agent) || !uuid.test(head.project?.id)) return
  await files.load()
  const own = [...files.items.values()].filter(item => item.t === 'user')
  const created = Number(head.created) || 0, last = own.at(-1)?.at ?? created
  const end = { i: files.next, t: 'end', at: last, code: 'lost', changed: 'maybe' }
  files.items.set(end.i, end)
  await files.append([end])
  const data = newChat({ id, project: head.project.id, folder: head.folder, title: titleOf(own[0]?.text ?? '') || basename(head.folder),
    agent: head.agent, state: 'lost', created, updated: last })
  await files.save(data)
  return data
}

/**
 * Opens the folder with all chats: {projects, form, choice, chats: [{data, files}]}. Broken parts are put aside, the rest stays usable.
 * wait is how long another program may take to end.
 */
export async function openStore(root, { wait = 5000 } = {}) {
  await mkdir(root, { recursive: true })
  const release = await lock(root, wait)
  try {
    const file = join(root, 'index.json')
    const index = await readJson(file, value => value?.v === 1 && Array.isArray(value.projects)) ?? {}
    const projects = (Array.isArray(index.projects) ? index.projects : []).filter(isProject)
    const chats = []
    await rm(join(root, '.paste'), { recursive: true, force: true }).catch(() => {})
    await mkdir(join(root, '.paste'), { recursive: true })
    for (const { name } of await readdir(root, { withFileTypes: true })) {
      const dir = join(root, name)
      if (name.startsWith('.weg-') || (uuid.test(name) && (await readdir(dir).catch(() => [])).includes('.weg'))) {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
        continue
      }
      if (!uuid.test(name)) continue
      const files = chatFiles(dir)
      try {
        const data = await readJson(join(dir, 'chat.json'), isChat(name)) ?? await rebuild(name, files)
        if (data?.v === 1) chats.push({ data: newChat(data), files })
      } catch { /* It cannot be read right now. The next start tries again. */ }
    }
    chats.sort((a, b) => a.data.created - b.data.created)
    for (const { data, files } of chats) {
      const known = projects.find(p => p.id === data.project)
      if (known?.folders.includes(data.folder)) continue
      if (known) { known.folders.push(data.folder); continue }
      const name = (await files.head())?.project?.name
      projects.push({ id: data.project, name: isText(name) && name ? name : basename(data.folder), folders: [data.folder], open: true,
        drawings: null, created: data.created })
    }
    return {
      projects, chats,
      form: index.form ?? null,
      choice: choices.includes(index.choice) ? index.choice : null,
      /** Saves projects, form and choice. The file of a newer version stays as it is. */
      async save() {
        if (index.v > 1) throw Error('store')
        await writeJson(file, { v: 1, projects: this.projects, form: this.form, choice: this.choice })
      },
      files: id => chatFiles(join(root, id)),
      release
    }
  } catch (error) {
    await release()
    throw error
  }
}
