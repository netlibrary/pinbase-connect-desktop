import { createHash, randomBytes } from 'node:crypto'
import { watch } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import { limits } from './limits.mjs'
import { visible, within } from './paths.mjs'

/** Every version has an address of its own, and with that a process of its own. So a page that hangs holds up nothing else. */
const originOf = key => `https://${key}.pinbase-drawing.example/${key}/`
/** Everything a drawing may load */
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2'
}
/** Drawings of other programs, which the window can only name */
const foreign = new Set(['.pdf', '.fig', '.sketch', '.tldr', '.excalidraw', '.drawio'])
/** Folders of a topic with something to see. Its folder "source" is never shown. */
const kinds = ['current', 'variants', 'archive']
const notTopics = new Set([...kinds, 'source', 'node_modules'])
/** So much of a page is read for the pictures it uses. Its title stands near the start. */
const pageStart = 1024 * 1024, headStart = 64 * 1024
/** Changes of so many milliseconds are told at once. */
const pause = 500

const headers = {
  'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; font-src 'self' data:; base-uri 'none'; form-action 'none'; webrtc 'block'; frame-ancestors https://pinbase-desktop.example",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store'
}

/**
 * Runs in every page at its end. The window cannot look into a page, so it is told how much of it is filled, that somebody
 * wants to leave with Escape, and that somebody clicks.
 */
function inPage() {
  const root = document.documentElement
  let told = '', depends = false
  function size() {
    let left = Infinity, right = 0, bottom = root.offsetHeight
    for (const element of document.body?.getElementsByTagName('*') ?? []) {
      const box = element.getBoundingClientRect()
      // Something may wait to the left of the page, such as a closed menu.
      if (!box.width || !box.height || box.right + scrollX <= 0) continue
      left = Math.min(left, Math.max(0, box.left + scrollX))
      right = Math.max(right, box.right + scrollX)
      bottom = Math.max(bottom, box.bottom + scrollY)
    }
    // Something narrow at the left edge has a width of its own. Everything else fills the page or stands in its middle.
    const width = left <= 20 && right + left < innerWidth ? right + left : innerWidth
    return [root.scrollWidth > innerWidth ? root.scrollWidth : Math.ceil(width),
      root.scrollHeight > innerHeight ? root.scrollHeight : Math.ceil(Math.min(bottom, innerHeight))]
  }
  function tell() {
    const now = size()
    if (depends || String(now) === told || !now[0] || !now[1]) return
    told = String(now)
    parent.postMessage({ pinbaseSize: now }, '*')
  }
  // A page that grows with its frame would never come to an end.
  addEventListener('resize', () => { if (told && String([innerWidth, innerHeight]) === told && String(size()) !== told) depends = true })
  addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) parent.postMessage({ pinbaseEscape: true }, '*') })
  addEventListener('load', tell)
  new ResizeObserver(tell).observe(root)
  addEventListener('pointerdown', () => parent.postMessage({ pinbaseClick: true }, '*'), true)
}
const pageEnd = Buffer.from(`\n<script>(${inPage})()</script>`)

const natural = new Intl.Collator(undefined, { numeric: true }).compare
const ending = name => extname(name).toLowerCase()
const stem = name => basename(name, extname(name))
const isImage = name => types[ending(name)]?.startsWith('image/') === true
const isPage = name => ending(name) === '.html'
const drawn = name => isPage(name) || isImage(name) || foreign.has(ending(name))
/** „mitglied-werden“ as „Mitglied werden“ */
const spoken = name => {
  const words = visible(name).replace(/[-_\s]+/g, ' ').trim()
  return words && words[0].toUpperCase() + words.slice(1)
}

const entries = dir => readdir(dir, { withFileTypes: true }).catch(() => [])
/** Links are neither files nor folders here, so nothing leads out of the drawings. */
const foldersIn = async dir => (await entries(dir)).filter(entry => entry.isDirectory()).map(entry => entry.name)

async function readStart(path, size) {
  const file = await open(path)
  try {
    const length = Math.min(size, pageStart)
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally { await file.close() }
}

const named = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' }
function titleOf(page) {
  const from = page.slice(0, headStart).search(/<title[\s>]/i), rest = from < 0 ? '' : page.slice(from, headStart)
  const title = /^[^>]*>([^<]*)<\/title>/i.exec(rest)?.[1] ?? ''
  const text = title.replace(/&(?:#(\d{1,6})|(\w+));/g, (all, code, name) => code ? String.fromCodePoint(code) : named[name] ?? all)
  return visible(text.replace(/\s+/g, ' ').trim()).slice(0, 80)
}

/** „2026-12-28-kalender-oben“: the day and the name of a version */
function versionOf(name) {
  const [, date, rest] = /^(\d{4}-\d{2}-\d{2})(?:[-_ ](.*))?$/.exec(name) ?? []
  const day = date && new Date(date)
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return { date: null, name: spoken(name) }
  return { date, name: spoken(rest ?? '') || null }
}

/** All versions of a topic, the latest first: {dir, current, date, name, only?}. only: they lie loose in dir, by these names. */
async function versionsOf(topic) {
  const out = [], there = await foldersIn(topic)
  for (const kind of ['variants', 'archive'].filter(kind => there.includes(kind))) {
    const dir = join(topic, kind), loose = new Map()
    for (const entry of await entries(dir)) {
      if (entry.isDirectory()) out.push({ dir: join(dir, entry.name), current: false, ...versionOf(entry.name) })
      else if (entry.isFile() && drawn(entry.name)) loose.set(stem(entry.name), [...loose.get(stem(entry.name)) ?? [], entry.name])
    }
    for (const [name, only] of loose) out.push({ dir, only, current: false, ...versionOf(name) })
  }
  out.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || natural(b.name ?? '', a.name ?? ''))
  return [...there.includes('current') ? [{ dir: join(topic, 'current'), current: true, date: null, name: null }] : [], ...out]
}

/** Adds the files of a version, a page first, when it has last changed, and a mark for its state. null if there is nothing to see. */
async function look(version) {
  const { dir, only } = version
  const all = await readdir(dir, { withFileTypes: true, recursive: !only }).catch(() => [])
  const rank = entry => entry.parentPath === dir && drawn(entry.name) ? order(entry) : 3
  const near = all.filter(entry => entry.isFile() && (!only || only.includes(entry.name))).sort((a, b) => rank(a) - rank(b)).slice(0, limits.drawingFiles)
  const found = await Promise.all(near.map(async entry => {
    const path = join(entry.parentPath, entry.name), { size, mtimeMs } = await stat(path).catch(() => ({}))
    return { name: entry.name, path, own: entry.parentPath === dir, size, at: Math.round(mtimeMs) }
  }))
  const there = found.filter(file => file.at)
  const files = there.filter(file => file.own && drawn(file.name)).sort((a, b) => order(a) - order(b) || natural(a.name, b.name))
  // The latest time alone would miss a file that is gone or came back with an old date.
  const mark = createHash('sha256').update(there.map(({ path, size, at }) => [path, size, at].join('|')).sort().join('\n')).digest('hex').slice(0, 16)
  return files.length ? { ...version, files, mark, at: Math.max(...there.map(file => file.at)) } : null
}
const order = ({ name }) => !isPage(name) ? 2 : stem(name).toLowerCase() === 'index' ? 0 : 1

const isTopic = name => !name.startsWith('.') && !notTopics.has(name.toLowerCase())
const isFolder = async path => (await lstat(path).catch(() => null))?.isDirectory() === true
/** The topics in a folder with drawings */
const topicsIn = async folder => await isFolder(folder) ? (await foldersIn(folder)).filter(isTopic) : []
/** The latest version of a topic with something to see */
async function latest(topic) {
  for (const version of await versionsOf(topic)) {
    const found = await look(version)
    if (found) return found
  }
}
/** What a topic is called: the title of its page, otherwise its folder */
async function nameOf(topic, { dir, files: [first] }) {
  const page = isPage(first.name) && await readStart(join(dir, first.name), first.size).catch(() => '')
  return page && titleOf(page) || spoken(basename(topic))
}

/** The topic a path belongs to if it leads to something the window can show. folder holds the drawings. */
export function topicOf(folder, path) {
  const [topic, kind, file] = within(folder, path)?.split(sep) ?? []
  return file && kinds.includes(kind) && isTopic(topic) ? topic : null
}
/** The same for a file somebody attaches: {theme, name} or undefined */
export async function drawingOf(folder, path) {
  const theme = topicOf(folder, path), version = theme && await latest(join(folder, theme))
  return version ? { theme, name: await nameOf(join(folder, theme), version) } : undefined
}

/**
 * The drawings in one folder, for as long as the window shows them. changed() is called soon after something in there has changed.
 * Every version gets an address nobody can guess. It counts until close().
 */
export function openDrawings(folder, changed) {
  const places = new Map(), keys = new Map()
  let watcher, watched, timer, closed = false

  function keyOf({ dir, only }) {
    const id = [dir, ...only ?? []].join('|')
    if (!keys.has(id)) {
      const key = randomBytes(16).toString('hex')
      keys.set(id, key)
      places.set(key, dir)
    }
    return keys.get(id)
  }

  function soon() {
    timer ??= setTimeout(() => {
      timer = undefined
      changed()
    }, pause)
  }
  function unwatch() {
    watcher?.close()
    watcher = watched = undefined
  }
  /** Without the folder, its place is watched until it is there. */
  function follow(there) {
    const place = there ? folder : dirname(folder)
    if (closed || place === watched) return
    unwatch()
    try {
      watcher = watch(place, { recursive: there }, (event, name) => {
        if (!name || (there ? name.split(sep)[1]?.toLowerCase() !== 'source' : name.toLowerCase() === basename(folder).toLowerCase())) soon()
      })
      watcher.on('error', () => {
        unwatch()
        soon()
      })
      watched = place
    } catch { unwatch() }
  }

  /** The files of a version as the window shows them. The pictures a page uses do not count. */
  async function shown(version, most = Infinity) {
    const { dir, files, mark } = version, key = keyOf(version)
    const address = name => `${originOf(key)}${encodeURIComponent(name)}?${mark}`
    const fits = ({ name, size }) => size <= limits.drawing && !foreign.has(ending(name))
    const pictures = files.filter(file => fits(file) && isImage(file.name)).map(({ name }) => name)
    const used = [], out = []
    for (const file of files) {
      if (out.length >= most) break
      const { name } = file, label = spoken(stem(name))
      if (!fits(file)) out.push({ url: null, thumb: null, kind: 'none', name: label })
      else if (isPage(name)) {
        const page = await readStart(join(dir, name), file.size).catch(() => '')
        const picture = pictures.find(image => stem(image) === stem(name))
        used.push(page, picture ?? '')
        out.push({ url: address(name), thumb: picture ? address(picture) : null, kind: 'page', name: titleOf(page) || label })
      } else if (!used.some(text => text.includes(name) || text.includes(encodeURI(name)))) {
        out.push({ url: address(name), thumb: null, kind: 'image', name: label })
      }
    }
    return out
  }

  return {
    folder,
    /** Topics with something to see, what has changed last comes first */
    async list() {
      follow(await isFolder(folder))
      const found = await Promise.all((await topicsIn(folder)).map(async theme => ({ theme, version: await latest(join(folder, theme)) })))
      const newest = found.filter(({ version }) => version).sort((a, b) => b.version.at - a.version.at).slice(0, limits.drawingThemes)
      return Promise.all(newest.map(async ({ theme, version }) =>
        ({ theme, name: await nameOf(join(folder, theme), version), at: version.at, file: (await shown(version, 1))[0] })))
    },
    /** The versions of a topic, null if it is gone */
    async versions(theme) {
      if (!(await topicsIn(folder)).includes(theme)) return null
      const found = (await Promise.all((await versionsOf(join(folder, theme))).slice(0, limits.drawingVersions).map(look))).filter(Boolean)
      if (!found.length) return null
      return Promise.all(found.map(async version =>
        ({ key: keyOf(version), name: version.name, date: version.date, current: version.current, files: await shown(version) })))
    },
    /** What the window gets for an address: {status, type, headers, body}. Nothing outside the folder of the version. */
    async file(path) {
      const missing = { status: 404 }
      try {
        const [, key, ...way] = path.split('/').map(decodeURIComponent)
        const dir = places.get(key), type = types[ending(way.at(-1) ?? '')]
        if (!dir || !type || way.some(name => !name || /^\.+$|[\\/:\u0000-\u001F]/.test(name))) return missing
        const wanted = join(dir, ...way), real = await realpath(wanted)
        // A link on the way there has another real place, and so has a name Windows only reads as this file.
        if (real.toLowerCase() !== wanted.toLowerCase()) return missing
        const file = await open(real)
        try {
          const { size } = await file.stat()
          if (size > limits.drawing) return missing
          const own = await file.readFile(), body = isPage(real) ? Buffer.concat([own, pageEnd]) : own
          // The page has no origin of its own, so its fonts come from a stranger.
          const font = type.startsWith('font/') ? { 'Access-Control-Allow-Origin': '*' } : {}
          return { status: 200, type, headers: { ...headers, ...font }, body: body.toString('base64') }
        } finally { await file.close() }
      } catch { return missing }
    },
    close() {
      closed = true
      clearTimeout(timer)
      unwatch()
      places.clear()
      keys.clear()
    }
  }
}
