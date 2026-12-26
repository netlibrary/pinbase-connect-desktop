import { copyFile, readdir, readFile, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { atomic, protect } from './mcp-bridge.mjs'

// Texts of hook entries that Pinbase took out and that did not come from there. Each is the only copy.
// It is encrypted for the Windows user and never leaves this computer. The file does not belong to one
// pairing. A text goes by its date, by a click here, or when a newer copy of the same entry replaces it.

const day = 24 * 3600_000
export const keptDays = 30
const maxDated = 40
const format = 1
const isItem = (i) =>
  !!i && ['id', 'tool', 'known', 'text'].every((k) => typeof i[k] === 'string') && !!i.short && typeof i.short === 'object' &&
  (i.until === null || !Number.isNaN(Date.parse(i.until)))

/**
 * One store per process, the only writer of its file. An item: { id: hook id, pairing, tool, short: what
 * Pinbase may see, known: proof of the entry, beside: how many others look like it in Pinbase, text, until:
 * null while the hook is switched off }.
 */
export function keptHooks({ file, protect: seal = protect, now = Date.now }) {
  let items = []
  /** Undefined until the file was read, false for a newer format. That one is neither used nor replaced. */
  let usable
  let loading
  let tail = Promise.resolve()
  /** The text opened last. A question reads it, and the answer to it once more. */
  let opened = {}
  /** Could not be opened. Tried again after the next start. */
  const closed = new Set()
  const [name, dir] = [basename(file, '.json'), dirname(file)]
  const inDays = (days) => new Date(now() + days * day).toISOString()

  async function read() {
    let bytes
    try {
      bytes = await readFile(file)
    } catch (e) {
      // Only a missing file means that there is nothing yet. A locked one is read again later.
      if (e.code !== 'ENOENT') throw e
      usable = true
      return
    }
    let saved = null
    try {
      saved = JSON.parse(bytes)
    } catch {}
    if (saved?.format > format) {
      usable = false
      return
    }
    const good = saved?.format === format && Array.isArray(saved.items) ? saved.items.filter(isItem) : null
    const whole = good && good.length === saved.items.length
    // What cannot be read is set aside before anything replaces it. What can be read goes on.
    if (!whole) await copyFile(file, join(dir, name + '.' + now() + '.damaged.json'))
    items = good ?? []
    usable = true
    if (!whole) await write(items).catch(() => {})
  }
  async function ready() {
    if (usable !== undefined) return usable
    loading ??= read().finally(() => (loading = undefined))
    await loading.catch(() => {})
    return usable === true
  }
  const write = (next) => atomic(file, JSON.stringify({ format, items: next }))
  /** One after another. Memory follows the disk, never the other way round. */
  function change(work) {
    const done = tail.then(async () => {
      if (!(await ready())) throw Error(usable === undefined ? 'locked' : 'failed')
      const next = work(items)
      if (JSON.stringify(next) === JSON.stringify(items)) return
      await write(next)
      items = next
    })
    tail = done.catch(() => {})
    return done
  }

  return {
    /** What the app was told last. It starts with nothing. */
    told: '[]',
    ready,
    /** Items as they are on the disk. Empty before the file was read. */
    get items() {
      return items
    },
    get: (id) => items.find((i) => i.id === id),
    isOpen: (id) => !closed.has(id),
    /** Encrypts what take() returned. Nothing is stored yet. */
    seal: (gone) => seal(JSON.stringify(gone)),
    /** What take() returned, or an error if Windows does not open it any more */
    async open(id) {
      const { text } = items.find((i) => i.id === id) ?? {}
      if (text === undefined) throw Error('failed')
      if (opened.text === text) return opened.gone
      try {
        const gone = JSON.parse(await seal(text, true))
        if (typeof gone?.entry !== 'string') throw Error('failed')
        opened = { text, gone }
        closed.delete(id)
        return gone
      } catch {
        closed.add(id)
        throw Error('failed')
      }
    },
    put: (item) => change((list) => [...list.filter((i) => i.id !== item.id), item]),
    /** From now on it is kept for a while, or without an end */
    date: (id, ends) => change((list) => list.map((i) => (i.id === id ? { ...i, until: ends ? inDays(keptDays) : null } : i))),
    /** The hook with this id is another one by now. Its old text goes on under an id of its own, with a date. */
    part: (id, next) => change((list) => list.map((i) => (i.id === id ? { ...i, id: next, until: i.until ?? inDays(keptDays) } : i))),
    /** `text`: only this copy, not a newer one with the same id */
    drop: (id, text) => change((list) => list.filter((i) => i.id !== id || (text !== undefined && i.text !== text))),
    inDays,
    /**
     * After an entry was taken out: an older copy of the same one goes, and of too many the ones that end
     * first. One without a date in this pairing belongs to a hook that is switched off and stays.
     */
    trim: (id, isSame) => change((list) => {
      const mine = list.find((i) => i.id === id)
      const left = list.filter((i) => i === mine || !mine || (i.until === null && i.pairing === mine.pairing) || !isSame(i))
      const dated = left.filter((i) => i.until !== null && i !== mine).sort((a, b) => Date.parse(b.until) - Date.parse(a.until))
      const over = dated.slice(maxDated - (mine?.until ? 1 : 0))
      return left.filter((i) => !over.includes(i))
    }),
    /** Removes what is over, and files that were set aside long ago */
    async clean() {
      await change((list) => list.filter((i) => i.until === null || Date.parse(i.until) > now()))
      for (const other of await readdir(dir).catch(() => [])) {
        const [, at] = /^\.(\d+)\.damaged\.json$/.exec(other.startsWith(name) ? other.slice(name.length) : '') ?? []
        if (at && Number(at) + keptDays * day < now()) await unlink(join(dir, other)).catch(() => {})
      }
    }
  }
}
