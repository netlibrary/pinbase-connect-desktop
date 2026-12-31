import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, realpath, rename, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, win32 } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual, promisify } from 'node:util'
import { commit, edit, isEmptyGroup, locate, readTarget, reasonOf } from './hook-file.mjs'
import { compare, find, isNoteOf, losesOf, onlyListDiffers } from './hook-compare.mjs'
import { aroundOf, commandOf, entriesOf, fits, giveBack, proofOf, take as cutOut } from './hook-foreign.mjs'
import { guardCode, isIncludedNode, listOf, markOf, partsOf, runCode } from './hook-guard.mjs'
import { keptDays } from './hook-kept.mjs'
import { fileHit, rulesAllowed, version } from './hook-rules.mjs'
import { runsDir } from './hook-runs.mjs'
import { atomic } from './mcp-bridge.mjs'

// Hooks that Pinbase manages on this computer. New and changed content is written only after
// a yes in the dialog here, and so is everything that weakens a protection hook. The record next
// to the app is the source of truth: it knows the exact groups that were confirmed, and only those
// are ever changed. The one exception is an old check that a new protection hook replaces.
// An entry that does not come from Pinbase can be adopted: then it is switched off, deleted and brought
// back with exactly its own text. Whatever takes it out or puts it back after deleting needs a yes here.

const toolNames = ['claude', 'codex']
const sha = (value) => createHash('sha256').update(value).digest('hex')
const uuid = (v) => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v)

// ---- Definition

// The space U+0020 is the only blank. Any other blank or invisible character could hide a part of the line.
const banned = /[^\S ]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800$%!^{}`|&;<>'~\u2018-\u201f]/u
/**
 * cmd, PowerShell or no shell at all may read the line. Characters that one of them interprets are
 * not allowed in quotes either: PowerShell drops the quotes when it calls a .cmd file.
 * Pinbase checks the same rule on the web and on the server.
 */
export function commandAllowed(command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 1000 || banned.test(command)) return false
  const parts = command.split('"')
  return parts.length % 2 === 1 && parts.every((p, i) => (i % 2 ? p !== '' && !p.endsWith('\\') : !/[()]/.test(p)))
}

const moments = ['start', 'prompt', 'before', 'permission', 'activity', 'done']
const filtered = ['before', 'activity']
/** The filter of the two protection hooks. They stop an action before it happens. */
const guards = { protect: 'edit', block: 'command' }
const isGuard = (recipe) => Object.hasOwn(guards, recipe ?? '')
function validDefinition({ recipe, moments: at, filter, command, rules }) {
  if (!Array.isArray(at)) return false
  if (isGuard(recipe)) return isDeepStrictEqual(at, ['before']) && filter === guards[recipe] && command === null && rulesAllowed(recipe, rules)
  if (rules !== null) return false
  if (recipe === 'notify') return isDeepStrictEqual(at, ['permission', 'done']) && filter === 'any' && command === null
  return recipe === 'command' && at.length === 1 && moments.includes(at[0]) && commandAllowed(command) &&
    (filter === 'any' || (['command', 'edit'].includes(filter) && filtered.includes(at[0])))
}
/** They name an entry of the last hook list. The hook id is new. */
const named = ['adopt', 'remove']
const isId = (v) => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
const validOrder = (o) =>
  uuid(o?.id) && uuid(o.hook) && ['set', 'off', 'on', 'delete', 'release', 'undo', 'keep', 'restore', ...named].includes(o.action) &&
  (!named.includes(o.action) || isId(o.entry)) && (o.action !== 'keep' || isId(o.mark)) && ['waiting', 'running'].includes(o.state) &&
  Array.isArray(o.tools) && o.tools.length > 0 && o.tools.every((t) => toolNames.includes(t)) && new Set(o.tools).size === o.tools.length

// ---- Commands

/** Words of an allowed command, without their quotes */
const wordsOf = (command) => [...command.matchAll(/(?:[^\s"]|"[^"]*")+/g)].map((m) => m[0].replaceAll('"', ''))
/** PowerShell cuts -name.value and reads , @ # on its own. In quotes a word stays one word everywhere. */
const quoted = (word) => (/^(?!-.*[.:])[\p{L}\p{N}_\\/:.+-]+$/u.test(word) ? word : '"' + word.replace(/\\+$/, '$&$&') + '"')
/** A path that both shells start without quotes */
const plainPath = /^[a-z]:[\\\p{L}\p{N}_.~+-]+$/iu
const executable = /\.(?:exe|com|cmd|bat)$/i
const system = (env) => win32.join(env.SystemRoot || 'C:\\Windows', 'System32')

async function isProgram(path) {
  // An app alias of Windows cannot be opened, but it can be started.
  const info = await stat(path).catch(() => lstat(path)).catch(() => null)
  return !!info && !info.isDirectory()
}
/**
 * Full path of a program. A bare name in the command would let a file in the open project run
 * instead, because cmd looks there first.
 */
export async function programPath(word, env) {
  const local = /^[a-z]:[\\/]/i
  const names = executable.test(word) ? [word] : ['.exe', '.com', '.cmd', '.bat'].map((e) => word + e)
  const dirs = /[\\/:]/.test(word)
    ? local.test(word) ? [''] : []
    : (env.PATH ?? env.Path ?? '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => local.test(d))
  for (const dir of dirs)
    for (const name of names) {
      const path = win32.normalize(dir ? win32.join(dir, name) : name)
      if (await isProgram(path)) return path
    }
  throw Error('program')
}

/** The short name Windows keeps for a path with spaces. Not every drive has them. */
async function shortPath(path, env) {
  if (/["%^!&]/.test(path)) return path
  const { stdout } = await promisify(execFile)(win32.join(system(env), 'cmd.exe'), ['/d', '/c', `for %I in ("${path}") do @echo %~sI`],
    { cwd: system(env), windowsHide: true, windowsVerbatimArguments: true, timeout: 5000 })
  return stdout.trim()
}
/** First part of a shell line. It never starts with a quote, which PowerShell would print instead of running it. */
async function startOf(path, env, short) {
  if (plainPath.test(path)) return path
  const name = await short(path, env).catch(() => '')
  if (plainPath.test(name) && (await isProgram(name))) return name
  // PowerShell keeps the quotes only around a space.
  if (banned.test(path) || !path.includes(' ')) throw Error('program')
  return win32.join(system(env), 'cmd.exe') + ' /d /c call "' + path + '"'
}

/**
 * Line that starts a batch file or cmd itself. A batch file often names its programs without a path,
 * and cmd looks for them in the open project first. The variable turns that off for this call.
 * Behind --% PowerShell passes the rest on as it is, and cmd skips the word itself. The first quote
 * and the last one belong to /c: they keep the & away from the shell outside.
 */
function batchLine(path, args, env) {
  if (/[\p{Cc}\p{Cf}"%^&!]/u.test(path)) throw Error('program')
  return win32.join(system(env), 'cmd.exe') + ' --% /d /c "set NoDefaultCurrentDirectoryInExePath=1&' + ['"' + path + '"', ...args.map(quoted)].join(' ') + '"'
}
/**
 * The command behind a handler as the user would type it, or null. An unchanged start of the line stands for
 * the program as it was typed. Whether Pinbase would write the same handler again is for the caller to check.
 */
function typedOf(handler, was, typed) {
  if (typeof handler?.command !== 'string') return null
  const first = quoted(wordsOf(typed)[0])
  if (Array.isArray(handler.args))
    return [handler.command === was.command ? first : quoted(handler.command), ...handler.args.map((a) => quoted(String(a)))].join(' ')
  const batch = /^.* --% \/d \/c "set NoDefaultCurrentDirectoryInExePath=1&("[^"]+")(.*)"$/s
  const [now, old] = [batch.exec(handler.command), batch.exec(was.command)]
  if (now) return (now[1] === old?.[1] ? first : now[1]) + now[2]
  const start = (line) => /^(?:\S+\\cmd\.exe \/d \/c call "[^"]+"|\S+)/i.exec(line)?.[0]
  const head = start(handler.command)
  return head ? (head === start(was.command) ? first : head) + handler.command.slice(head.length) : null
}
const isBatch = (path) => /(?:\.(?:cmd|bat)|[\\/]cmd\.exe)$/i.test(path)

const events = { start: 'SessionStart', prompt: 'UserPromptSubmit', before: 'PreToolUse', activity: 'PostToolUse', done: 'Stop' }
const matchers = {
  claude: { command: 'Bash|PowerShell', edit: 'Edit|Write|NotebookEdit' },
  codex: { command: 'Bash', edit: 'apply_patch' }
}
function placeOf(tool, moment, filter) {
  if (moment === 'permission')
    return tool === 'claude' ? { event: 'Notification', matcher: 'permission_prompt' } : { event: 'PermissionRequest' }
  return { event: events[moment], matcher: matchers[tool][filter] }
}

/** Local name of the pipe on which Pinbase Desktop hears that a chat is done or waits. One per Windows user. */
export const pipeName = (home = homedir()) => 'pinbase-' + sha(home.toLowerCase()).slice(0, 12)

/** A path as the check compares it: the real one, also if its end does not exist yet, in lower case with slashes */
async function realPath(path) {
  const up = dirname(path)
  const real = await realpath(path).catch(async () => (up === path ? path : join(await realPath(up), basename(path))))
  return real.replaceAll('\\', '/').toLowerCase()
}
/** What "Dateien schützen" protects with every list: the record and the journal of Pinbase Desktop, and its own Node.js if that runs the check */
const alwaysFor = async ({ file, home, node }) =>
  [await realPath(file), (await realPath(runsDir(home))) + '/', ...(isIncludedNode(node) ? [await realPath(node)] : [])]

/** Time limits in seconds as Pinbase writes them */
const usual = { command: 60, notify: 5, protect: 10, block: 10 }
/** A check gives up after 5 seconds on its own. With less than this the app may end it first, and the agent goes on. */
const leastForGuard = 10
const longest = 600

/** Line length Codex gets at most. cmd reads 8,191 characters. */
const maxLine = 8000
/**
 * The entries a definition stands for in one app: [{ event, group }]. The first handler of a group is
 * the hook. An own command has a second one that only notes when the hook started.
 */
export async function groupsFor(tool, definition, { env, home, file, lang, node = process.execPath, short = shortPath }, hook) {
  const inline = async (js, timeout) => {
    if (tool === 'claude') return { type: 'command', command: node, args: ['-e', js], timeout }
    const command = `${await startOf(node, env, short)} -e "${js}"`
    if (command.length > maxLine) throw Error('failed')
    return { type: 'command', command, timeout }
  }
  const { recipe, rules } = definition
  const handler = async (moment) => {
    // The chat window of Pinbase Desktop tells the user itself, see chat/main.mjs.
    // Codex reports a request before it is clear who answers it. In Pinbase Remote that is never the user, see connectCodex.
    const quiet = 'process.env.PINBASE_CHAT||' + (tool === 'codex' && moment === 'permission' ? 'process.env.PINBASE_REMOTE||' : '')
    if (recipe === 'notify') return inline(`${quiet}require('net').connect('//./pipe/${pipeName(home)}').on('error',()=>{}).end('${tool} ${moment}')`, usual.notify)
    if (isGuard(recipe)) return inline(guardCode({ tool, hook, recipe, rules, lang, also: recipe === 'protect' ? await alwaysFor({ file, home, node }) : [] }), usual[recipe])
    const [first, ...args] = wordsOf(definition.command)
    const path = await programPath(first, env)
    const batch = isBatch(path)
    if (tool === 'claude' && !batch) return { type: 'command', command: path, args, timeout: usual.command }
    const command = batch ? batchLine(path, args, env) : [await startOf(path, env, short), ...args.map(quoted)].join(' ')
    // The default shell of Claude Code can be Git Bash, which drops the backslashes of a path.
    return { type: 'command', command, ...(tool === 'claude' ? { shell: 'powershell' } : {}), timeout: usual.command }
  }
  return Promise.all(definition.moments.map(async (moment) => {
    const { event, matcher } = placeOf(tool, moment, definition.filter)
    const note = recipe === 'command' ? [await inline(runCode({ tool, hook, moment }), 5)] : []
    return { event, group: { ...(matcher ? { matcher } : {}), hooks: [await handler(moment), ...note] } }
  }))
}

/** Everything that runs, one line per entry. For an own command, the second line is its note. */
const linesOf = (entries) => entries.flatMap(({ group: { hooks } }) => hooks.map(lineOf)).join('\n')
const lineOf = (h) => (typeof h?.command !== 'string' ? JSON.stringify(h) : Array.isArray(h.args) ? [h.command, ...h.args.map(String)].map(quoted).join(' ') : h.command)
/** Whole entries as the user reads them, each with its moment and its filter */
function wholeOf(entries) {
  const all = {}
  for (const { event, group } of entries) (all[event] ??= []).push(group)
  return JSON.stringify(all, null, 2)
}
const readers = { time: (e) => e.group.hooks[0]?.timeout, filter: (e) => e.group.matcher, event: (e) => e.event }
/**
 * What the command lines of an entry do not show, for the dialog: { at, name, was, now } for each value that
 * changes, and for a time limit that is not the usual one. Without a `was` the entry is new.
 */
const rowsOf = (recipe, was, now, names = ['time', 'filter', 'event']) => names.flatMap((name) => {
  const plain = (v) => (v === undefined ? null : ['string', 'number'].includes(typeof v) ? v : JSON.stringify(v))
  const [a, b] = [was ?? now, now].map((entry) => plain(readers[name](entry)))
  return a !== b || (name === 'time' && b !== usual[recipe]) ? [{ at: now.event, name, was: a, now: b }] : []
})

/** The rules of a list that another one does not contain, each once. Upper and lower case are the same. */
function missing(list, others) {
  const known = new Set(others.map((rule) => rule.toLowerCase()))
  return list.filter((rule) => !known.has(rule.toLowerCase()) && known.add(rule.toLowerCase()))
}

/**
 * Names of the connected projects in which a list stops every change. The name ~ cannot be part of
 * a rule, so a rule that covers it covers everything there.
 */
function everywhere(rules, places) {
  const root = (dir) => {
    for (let at = dir; ; at = dirname(at)) {
      if (existsSync(join(at, '.git'))) return at
      if (dirname(at) === at) return dir
    }
  }
  return [...new Set(places.filter(({ folder }) => fileHit(folder + '/~', rules, root(folder))).map(({ folder }) => basename(folder)))]
}

// ---- Notices

/**
 * Hears "claude done" or "codex permission" from the hooks of the recipe notify and hands it to the
 * app. Nothing else is accepted and nothing is answered.
 */
export function noticeServer(notify, { name = pipeName(), now = Date.now } = {}) {
  const last = new Map()
  const server = createServer((socket) => {
    let text = ''
    const timer = setTimeout(() => socket.destroy(), 1000)
    socket.setEncoding('latin1')
    socket.on('error', () => {})
    socket.on('close', () => clearTimeout(timer))
    socket.on('data', (part) => {
      text += part
      if (text.length > 32) socket.destroy()
    })
    socket.on('end', () => {
      const [, tool, moment] = /^(claude|codex) (done|permission)$/.exec(text) ?? []
      if (!tool || now() - (last.get(text) ?? -Infinity) < 2000) return
      last.set(text, now())
      notify({ type: 'notice', tool, moment })
    })
  })
  server.maxConnections = 16
  // Without the pipe the hooks end silently. Everything else keeps working.
  server.on('error', () => {})
  server.listen('\\\\.\\pipe\\' + name)
  return server
}

// ---- Orders

/**
 * io: env, home, file (record), pairing, accept() and refuse() for the switch on this computer,
 * post(message) → accepted, refresh() sends the hook list, shorten(command) → short form,
 * describe(event, matcher, kind, command, args) → what Pinbase may see of an entry, sign(value) → proof with the
 * key of this computer, kept: store of keptHooks(),
 * lang for the sentences of the checks, places() → connected folders. Without a pairing there is no
 * record and no order, only bringing back and deleting kept entries.
 * refuse() switches off at once and saves that afterwards.
 */
export function hookOrders(notify, io) {
  let hooks = []
  /**
   * What is being written. It stays until every file has told how far the writing came, over a
   * restart as well. Until then nothing else is written and no list is sent.
   */
  let pending = null
  /** The plan behind `pending`, for its dialog. Not known after a restart. */
  let writing = null
  /**
   * What stood in each list of own entries at the last look, and whose it was:
   * { 'claude Stop': [{ hash, hook }] }. That finds the place of an entry changed by hand.
   */
  let places = {}
  /**
   * Entries that Pinbase manages without having written them: { hook, tool, known: proof of the entry, short:
   * what Pinbase sees, on, place: { event, index, at, around: proof of everything beside it }, null if it was
   * missing at the last look }. Their text
   * stands only in the hook file, and in the kept store while they are off.
   */
  let adopted = []
  /** Entries of the hook lists so far: id → { tool, content }, null if it stands for several. */
  let listed = null
  /** Counts the steps that change hook files. What was read before one of them is out of date. */
  let steps = 0
  /** Which kept entries were missing in their file at the last look */
  const missingKept = new Map()
  /** Answers the server has not confirmed yet */
  let outbox = []
  const prompts = new Map()
  const finished = new Set()
  /** The server may have taken the start of these, but its answer was lost: id → whether it had a yes. Nothing was written. */
  const uncertain = new Map()
  let active = null
  /** Orders of the last heartbeat */
  let seen = []
  /** Counts "That wasn't me". What was queued before it must not run any more. */
  let refusals = 0
  /** The record was read. Before that nothing is written, saved or reported. */
  let loaded = false
  let loading
  let started = false
  let closed = false
  let latest
  let tail = Promise.resolve()
  /** One after another. Nothing that waits here may hold up a heartbeat or throw into it. */
  const enqueue = (work) => (tail = tail.then(work).catch(() => {}))
  const save = async () => {
    if (!loaded) throw Error('failed')
    if (!io.pairing) return
    await atomic(io.file, JSON.stringify({ pairing: io.pairing, hooks, places, adopted, pending, outbox }))
  }
  const own = (hook) => hooks.find((h) => h.hook === hook)
  const adoptedBy = (hook) => adopted.find((a) => a.hook === hook)
  const { kept } = io
  /** Works on an entry that Pinbase did not write */
  const isForeign = ({ action, hook, local }) => local === true || ['release', 'undo', ...named].includes(action) || !!adoptedBy(hook) || !!kept.get(hook)
  /**
   * Names what goes without a question, so anything unknown asks. The record here decides, never the order:
   * a stolen account must not weaken a protection silently, and an adopted entry may be one.
   */
  function needsYes({ action, hook, local }, keep) {
    if (local) return true
    if (['adopt', 'release', 'on'].includes(action) || (action === 'keep' && keep === 'free')) return false
    return !(['off', 'delete'].includes(action) && own(hook) && !isGuard(own(hook).recipe))
  }
  const read = (tool) => readTarget(tool, io.env, io.home)
  /** Both hook files, null for one that cannot be read right now, `missing` if the app itself is not there */
  async function readFiles() {
    const files = {}
    for (const tool of toolNames)
      files[tool] = await read(tool).catch((e) => (e.message === 'missing' ? { hooks: {}, missing: true } : null))
    return files
  }
  const isIn = (target, use) => use.entries.every((e) => locate(target.hooks, e) >= 0)

  // -- Record

  async function readRecord() {
    if (!io.pairing) {
      loaded = true
      return
    }
    let bytes
    try {
      bytes = await readFile(io.file)
    } catch (e) {
      // Only a missing file means that there is nothing yet. A locked one is read again later.
      if (e.code !== 'ENOENT') throw e
      loaded = true
      return
    }
    let saved
    try {
      saved = JSON.parse(bytes)
      if (!Array.isArray(saved.hooks) || !Array.isArray(saved.outbox) || (saved.pending && !Array.isArray(saved.pending.tools))) throw Error('format')
    } catch {
      // Kept once beside the new record.
      await rename(io.file, io.file.replace(/(?:\.json)?$/, '.' + Date.now() + '.damaged.json'))
      loaded = true
      return
    }
    // Another pairing may belong to another account. Its entries count as not from Pinbase.
    if (saved.pairing !== io.pairing) {
      loaded = true
      return
    }
    hooks = saved.hooks
    places = saved.places ?? {}
    adopted = Array.isArray(saved.adopted) ? saved.adopted : []
    pending = saved.pending ?? null
    // An answer given in the meantime stays.
    outbox = [...saved.outbox, ...outbox]
    // A heartbeat can still name an order whose answer goes out with this start.
    for (const { id } of outbox) finished.add(id)
    loaded = true
    if (!pending) return
    finished.add(pending.id)
    await finish()
  }
  /** True once the record was read. Tried again with every heartbeat until then. */
  async function ready() {
    if (loaded && !loading) return true
    loading ??= readRecord().finally(() => (loading = undefined))
    await loading.catch(() => {})
    return loaded
  }

  /**
   * Notes whose entries stand where. One that was changed by hand keeps its owner if it is still at
   * its place and nothing else in that list changed, and from then on wherever its new content goes.
   * In any other case somebody else's entry could have moved there, so it gets no owner.
   * True if something is new.
   */
  function track(files) {
    const next = {}
    for (const tool of toolNames)
      for (const h of hooks) {
        const use = h.tools[tool]
        for (const { event } of use?.on ? use.entries : []) next[tool + ' ' + event] ??= listNow(files[tool], tool, event)
      }
    const changed = JSON.stringify(next) !== JSON.stringify(places)
    places = next
    return changed
  }
  function listNow(target, tool, event) {
    const last = places[tool + ' ' + event] ?? []
    // Only a file that cannot be read says nothing. Without a list there is no place left that a later entry could take.
    if (!target) return last
    const list = Object.hasOwn(target.hooks, event) ? target.hooks[event] : []
    const groups = Array.isArray(list) ? list : []
    const now = groups.map((g) => ({ hash: sha(JSON.stringify(g)), hook: null }))
    const lost = []
    for (const { hook, tools } of hooks) {
      const entry = tools[tool]?.on && tools[tool].entries.find((e) => e.event === event)
      const at = entry ? locate(target.hooks, entry) : -1
      if (at >= 0) now[at].hook = hook
      else if (entry) lost.push(hook)
    }
    const steady = last.length === now.length && last.every((l, i) => l.hook || l.hash === now[i].hash)
    for (const hook of lost) {
      const was = last.findIndex((l) => l.hook === hook)
      if (was < 0) continue
      const same = now.flatMap((n, i) => (n.hash === last[was].hash ? [i] : []))
      const at = same.includes(was) || (!same.length && steady) ? was : same.length === 1 ? same[0] : -1
      if (at >= 0) now[at].hook ??= hook
    }
    return now
  }

  // -- Own entries that somebody changed

  const standing = new WeakMap()
  /**
   * Where the entries of all own hooks that are on stand in a file: [{ own, entry, place }], see find(). Looked at
   * once for each reading. `own` is the hook as it was when these entries were written.
   */
  function standingIn(file, tool) {
    if (!standing.has(file)) standing.set(file, hooks.flatMap((h) => (h.tools[tool]?.on ? h.tools[tool].entries : []).map((entry) => {
      const own = { ...h, ...h.tools[tool].old }
      return { own, entry, place: find(file.hooks, own, entry, listNow(file, tool, entry.event).findIndex((l) => l.hook === h.hook)) }
    })))
    return standing.get(file)
  }
  const entriesFor = (file, tool, hook) => standingIn(file, tool).filter(({ own }) => own.hook === hook)
  /** The filter a matcher stands for, or the names of tools. Pinbase uses three words of its own for the first. */
  const filterFor = (tool) => (matcher) => {
    const { matcher: seen } = io.describe('', matcher)
    if (seen === null) return 'any'
    return Object.entries(matchers[tool]).find(([, m]) => m === matcher)?.[0] ?? (['any', 'command', 'edit'].includes(seen) ? '…' : seen)
  }
  /** Entries that Pinbase would write for an edited command. An open difference must not look for its program every minute. */
  const written = new Map()
  async function writeAgain(tool, definition, hook) {
    const key = JSON.stringify([tool, definition, hook])
    if (!written.has(key)) {
      const [entry] = await groupsFor(tool, definition, io, hook).catch(() => [])
      if (!entry) return null
      if (written.size > 50) written.clear()
      written.set(key, entry.group)
    }
    return written.get(key)
  }
  /**
   * What the record holds after taking over the version in one app: { definition, use }, `definition` is null if
   * only time limits differ. Null if Pinbase could not have written the entry itself, because then switching it
   * off and on or a later change would silently lose something.
   */
  async function takeOver(tool, own, use, found, diff) {
    if (found.some(({ place }) => !place || place.several) || diff.some((d) => d.event || d.hidden.some((h) => h !== 'command'))) return null
    const least = isGuard(own.recipe) ? leastForGuard : 1
    if (found.some(({ place: { main } }) => !Number.isInteger(main?.timeout) || main.timeout < least || main.timeout > longest)) return null
    const entries = found.map(({ entry, place }) => ({ ...entry, index: place.index, group: place.group }))
    const [{ entry, place }] = found
    const { recipe, moments, version } = own
    let definition = null
    if (own.recipe !== 'command') {
      if (diff.some((d) => d.filter)) return null
      if (diff[0].rules) definition = { recipe, moments, filter: own.filter, command: null, rules: diff[0].rules.now, version }
    } else if (diff[0].filter || diff[0].hidden.length) {
      const filter = filterFor(tool)(place.group.matcher)
      const command = diff[0].hidden.length ? typedOf(place.main, entry.group.hooks[0], use.command) : use.command
      definition = { recipe, moments, filter, command, rules: null, version: null }
      if (!validDefinition(definition) || place.group.matcher !== matchers[tool][filter]) return null
      if (diff[0].hidden.length) {
        const again = await writeAgain(tool, definition, own.hook)
        if (!again || !isDeepStrictEqual({ ...again, hooks: again.hooks.with(0, { ...again.hooks[0], timeout: place.main.timeout }) }, place.group)) return null
      }
    }
    // An entry from before the last change cannot become what the hook is now.
    if (definition && use.old) return null
    return { definition, use: { ...use, ...(definition ? { command: definition.command } : {}), entries } }
  }
  /**
   * How an own hook differs from what is in the files, or null: { tools: [{ tool, diff, taken }], keep, mark }.
   * `keep`: free or ask, or why the version from here cannot be taken over. `mark` tells one content of the
   * changed entries from another.
   */
  async function compareHook(h, files) {
    const tools = []
    for (const [tool, use] of Object.entries(h.tools)) {
      const file = files[tool]
      if (!use.on || !file || file.missing) continue
      const found = entriesFor(file, tool, h.hook)
      const see = { event: (name) => io.describe(name).event, filter: filterFor(tool), shorten: io.shorten }
      const diff = found.flatMap(({ own, entry, place }) => {
        const d = compare(own, entry, place, see)
        return d ? [{ at: entry.event, ...d }] : []
      })
      if (diff.length) tools.push({ tool, found, diff, taken: await takeOver(tool, { ...h, ...use.old }, use, found, diff) })
    }
    if (!tools.length) return null
    const all = tools.flatMap((t) => t.diff)
    const gone = tools.filter((t) => t.found.every(({ place }) => !place)).length
    const takes = tools.filter((t) => t.taken)
    const guard = isGuard(h.recipe)
    const altered = ({ entry, place }) => !!place?.main && !onlyListDiffers(entry.group.hooks[0], place.main)
    let keep = guard || all.some((d) => d.hidden?.length) ? 'ask' : 'free'
    if (all.some((d) => d.several)) keep = 'several'
    else if (gone === Object.keys(h.tools).length) keep = 'gone'
    else if (gone && gone === tools.length) keep = 'part'
    else if (guard && tools.some((t) => t.found.some(altered))) keep = 'check'
    else if (guard && all.some((d) => d.timeout?.now && d.timeout.now < leastForGuard)) keep = 'time'
    // Two apps with different new content would be two hooks.
    else if (takes.length < tools.length) keep = takes.length ? 'differs' : 'other'
    else if (new Set(tools.map((t) => JSON.stringify(t.taken.definition))).size > 1) keep = 'differs'
    const mark = io.sign(tools.map(({ tool, found }) => [tool, found.map(({ place }) => place && (place.several ? 'several' : [place.event, place.group]))]))
    return { tools, keep, mark }
  }

  // -- Entries that do not come from Pinbase

  const looked = new WeakMap()
  /** All entries of a file that was read, looked at once */
  function entriesIn(file, tool) {
    if (!looked.has(file)) looked.set(file, entriesOf(file, tool))
    return looked.get(file)
  }
  const described = ({ event, matcher, handler }) => io.describe(event, matcher, handler?.type, commandOf(handler), handler?.args)
  /** Probably the same hook in another form. Only the name of a script says so: `npx` or `node -e` may run anything. */
  const lookAlike = (a, b) => a.file !== null && a.event === b.event && a.program === b.program && a.file === b.file
  /**
   * The own hook behind one handler of a file. `exact`: it is as Pinbase wrote it. `note`: this handler is only
   * the second one of an own command.
   */
  function handlerOwner(file, tool, event, index, at) {
    const handler = file?.hooks[event]?.[index]?.hooks?.[at]
    for (const { own: { hook }, entry: { group: { hooks: [main, note] } }, place } of handler ? standingIn(file, tool) : []) {
      if (isNoteOf(hook, handler)) return { hook, note: true, exact: isDeepStrictEqual(handler, note) }
      if (handler === place?.main) return { hook, note: false, exact: isDeepStrictEqual(handler, main) }
    }
    return null
  }
  const placed = (tool, file, { event, index, at }, was) => {
    const around = aroundOf(file.hooks, tool, { event, index, at })
    return was?.index === index && was.at === at && fits(was.around, around) ? was : { event, index, at, around: proofOf(around) }
  }
  /**
   * Finds the adopted entries. One that was edited is followed if it had its place at the last look, still has
   * it, and nothing else in the list of its moment changed: nothing is written for that, and every later
   * question shows it as it is then. One that is off and stands there again is on. One that is missing loses its
   * place, so that no later entry there counts as its edit. `back`: proof of the entry that Pinbase just put
   * back, which is nobody's edit. Returns hook → entry.
   */
  function trackAdopted(files, back = null) {
    const found = new Map()
    const before = JSON.stringify(adopted)
    for (const tool of toolNames) {
      const file = files[tool]
      const mine = adopted.filter((a) => a.tool === tool)
      if (!file || !mine.length) continue
      const all = entriesIn(file, tool)
      const at = ({ place }) => place && all.find((e) => e.event === place.event && e.index === place.index && e.at === place.at)
      for (const a of mine) {
        const hits = all.filter((e) => fits(a.known, e.content))
        const hit = hits.length === 1 ? hits[0] : a.on ? hits.find((e) => e === at(a)) : null
        if (hit) found.set(a.hook, hit)
      }
      for (const a of mine) {
        const now = at(a)
        if (!a.on || found.has(a.hook) || !now || [...found.values()].includes(now)) continue
        const clear = ['own', 'twice'].every((f) => now.fixed !== f) && !described(now).own && !handlerOwner(file, tool, now.event, now.index, now.at) &&
          fits(a.place.around, aroundOf(file.hooks, tool, now)) && !(back && fits(back, now.content))
        if (!clear) continue
        const { own: _, ...short } = described(now)
        Object.assign(a, { known: proofOf(now.content), short })
        found.set(a.hook, now)
      }
      for (const a of mine) {
        const entry = found.get(a.hook)
        Object.assign(a, entry ? { on: true, place: placed(tool, file, entry, a.place) } : { place: null })
      }
    }
    return { found, changed: before !== JSON.stringify(adopted) }
  }
  /** Kept texts from before an edit that was followed */
  const outdated = () => kept.items.filter((i) => (adoptedBy(i.id)?.known ?? i.known) !== i.known)
  /**
   * A text from before an edit goes. If the entry there now may be another hook, the text is the only copy
   * of the one before. Then it stays under an id of its own and can be brought back.
   */
  async function sortOut() {
    for (const { id, short, text } of outdated()) await (lookAlike(short, adoptedBy(id).short) ? kept.drop(id, text) : kept.part(id, randomUUID()))
  }
  /** Saves what was found, and only then touches the texts of an edited entry */
  async function follow() {
    await save()
    await sortOut()
  }

  /** Kept entries that are missing in their file. While that cannot be read, the last answer stays. */
  function absent(files) {
    return kept.items.filter((i) => {
      if (files[i.tool]) missingKept.set(i.id, !entriesIn(files[i.tool], i.tool).some((e) => fits(i.known, e.content)))
      return missingKept.get(i.id) ?? i.until === null
    })
  }
  /**
   * What Pinbase offers to bring back: of this pairing, with a date. Not while more entries look like it
   * than at the removal, because then the user probably set it up again in another form.
   */
  function offered(files) {
    const like = ({ tool, short }) => (files[tool] ? entriesIn(files[tool], tool).filter((e) => lookAlike(described(e), short)).length : 0)
    const old = outdated()
    return absent(files)
      .filter((i) => !old.includes(i) && i.pairing === io.pairing && i.until && Date.parse(i.until) > now() && like(i) <= i.beside)
      .sort((a, b) => Date.parse(b.until) - Date.parse(a.until))
      .slice(0, 40)
  }
  const now = () => (io.now ?? Date.now)()
  /**
   * Puts the dates of kept texts right, whatever a crash left behind, removes what is over and tells the
   * app what is kept. A text has no date while its hook is off. It gets one as soon as its entry stands in
   * the file, or as its hook counts as on.
   */
  async function tendKept() {
    if (closed || pending || !loaded || !(await kept.ready())) return
    const files = kept.items.length ? await readFiles() : {}
    const missing = absent(files)
    for (const item of kept.items) {
      const mine = item.pairing === io.pairing ? adoptedBy(item.id) : undefined
      const ends = mine ? mine.on : item.until !== null || !missing.includes(item)
      if (ends !== (item.until !== null)) await kept.date(item.id, ends).catch(() => {})
    }
    await kept.clean().catch(() => {})
    const items = kept.items.filter((i) => missing.some((m) => m.id === i.id))
      .map(({ id, tool, short, until }) => ({ id, name: short.file ?? short.program ?? null, tool, off: until === null, until, readable: kept.isOpen(id) }))
      .sort((a, b) => (Date.parse(b.until) || Infinity) - (Date.parse(a.until) || Infinity) || 0)
    if (JSON.stringify(items) === kept.told) return
    kept.told = JSON.stringify(items)
    notify({ type: 'hooksKept', items })
  }

  /** What take() returned as the user reads it, with our note if that goes along */
  const shown = ({ event, group }) => wholeOf([{ event, group: JSON.parse(group) }])
  /**
   * The same plan as for own hooks, for one entry in one file. `change` is what the record needs to know
   * after a crash. It never holds the text of the entry.
   */
  async function planForeign(order) {
    const { action, hook, local } = order
    const [tool] = order.tools
    const mine = adoptedBy(hook)
    const item = kept.get(hook)
    const t = { tool, file: null, before: null, after: null, reason: null, known: mine && { on: mine.on }, next: undefined, forget: false, replaced: [], entry: null, moved: false }
    const plan = { order, foreign: true, definition: null, tools: [t], asks: needsYes(order), everywhere: [], standing: null, short: mine?.short ?? item?.short ?? null }
    const change = { action, tool, known: mine?.known, short: plan.short, wants: null }
    const open = async () => {
      const gone = await kept.open(hook)
      t.entry = shown(gone)
      return gone
    }
    const target = async () => {
      const file = await read(tool).catch((e) => {
        t.file = e.file ?? null
        throw e
      })
      t.file = file.file
      return file
    }
    const only = (file, content) => {
      const hits = entriesIn(file, tool).filter(content)
      // What stood in the list may have changed since. Then it is another question.
      if (hits.length !== 1 || hits[0].fixed || described(hits[0]).own) throw Error('edited')
      return hits[0]
    }
    const takeOut = (file, entry) => {
      const { text, gone } = cutOut(file.text, entry, tool)
      const short = described(entry)
      Object.assign(t, { target: file, text, entry: shown(gone), next: { on: false } })
      Object.assign(change, { wants: 'out', known: mine?.known ?? proofOf(entry.content) })
      const beside = entriesIn(file, tool).filter((e) => e.content !== entry.content && lookAlike(described(e), short)).length
      Object.assign(plan, { gone, content: entry.content, beside })
    }
    const putBack = async () => {
      const gone = await open()
      const file = await target()
      const { text, moved } = giveBack(file.text, gone, tool)
      Object.assign(t, { target: file, text, next: { on: true }, moved: tool === 'codex' && moved })
      Object.assign(change, { wants: 'in', known: item.known })
    }
    try {
      if (order.tools.length !== 1 || (mine && mine.tool !== tool) || (item && item.tool !== tool)) throw Error('failed')
      if (!['adopt', 'release'].includes(action) && !(await kept.ready())) throw Error('failed')
      if (named.includes(action)) {
        if (own(hook) || mine || item) throw Error('failed')
        const entry = listed?.get(order.entry)
        if (entry?.tool !== tool) throw Error('edited')
        const file = await target()
        const hit = only(file, (e) => e.content === entry.content)
        if (adopted.some((a) => a.on && a.tool === tool && fits(a.known, hit.content)) || handlerOwner(file, tool, hit.event, hit.index, hit.at)) throw Error('edited')
        const { own: _, ...short } = described(hit)
        plan.short = change.short = short
        if (action === 'remove') takeOut(file, hit)
        else Object.assign(change, { known: proofOf(hit.content), place: placed(tool, file, hit) })
      } else if (action === 'release') {
        if (!mine?.on) throw Error('edited')
      } else if (action === 'off' || (action === 'delete' && mine?.on)) {
        if (!mine?.on) throw Error('edited')
        const file = await target()
        takeOut(file, only(file, (e) => fits(mine.known, e.content)))
      } else if (action === 'delete' && mine) {
        // It is not in the file. A text that is lost must not keep it in the list for good.
        if (item) await open()
      } else if (action === 'on' && mine && !mine.on) await putBack()
      else if (action === 'undo') {
        const isOpen = local || (item?.pairing === io.pairing && item.until && Date.parse(item.until) > now() && (!mine || mine.on))
        if (!item || !isOpen) throw Error('edited')
        await putBack()
      } else if (action === 'drop' && local && item) await open().catch(() => {})
      else throw Error('edited')
      plan.change = change
    } catch (e) {
      t.reason = ['edited', 'exists'].includes(e.message) ? e.message : e.message === 'shared' ? 'edited' : reasonOf(e)
    }
    plan.hash = sha(JSON.stringify([order.id, action, hook, tool, t.file, t.reason, t.text ?? null, t.entry, t.target?.bytes ? sha(t.target.bytes) : null]))
    return plan
  }

  // -- Plan

  /** `taken`: what keeping the version in this app puts into the record, null if that is not possible */
  async function planTool(order, definition, tool, taken) {
    const known = own(order.hook)?.tools[tool]
    const remove = order.action === 'delete' || (order.action === 'set' && !order.tools.includes(tool))
    const plan = { tool, file: null, before: known ? linesOf(known.entries) : null, after: null, reason: null, known, next: undefined,
      // forget: nothing of ours is left to remove. replaced: the lists of the checks of an earlier
      // pairing that go, null for one that cannot be read.
      // gone: not even an edited version of it. left: copies of our entries that belong to somebody else.
      forget: false, replaced: [], gone: false, left: null, entry: null, rows: [], loses: [], stays: [], moved: false, staysMoved: false }
    try {
      if (!definition || (order.action !== 'set' && !known)) throw Error('failed')
      if (own(order.hook) && own(order.hook).recipe !== definition.recipe) throw Error('failed')
      const target = await read(tool).catch((e) => {
        plan.file = e.file ?? null
        // Without the app there is nothing left to remove.
        if (remove && e.message === 'missing') return null
        throw e
      })
      plan.file ??= target.file
      plan.target = target
      plan.text = target?.text
      const groups = (event) => JSON.parse(plan.text).hooks?.[event] ?? []
      const take = (entry, cut) => {
        const at = locate({ [entry.event]: groups(entry.event) }, entry)
        if (at < 0) return null
        plan.text = edit(plan.text, entry.event, at, null, tool, cut)
        return at
      }
      const put = (event, index, group) => {
        plan.text = edit(plan.text, event, index, group, tool)
        return { event, index: index ?? groups(event).length - 1, group }
      }
      const slot = ({ event, index }) => tool === 'codex' && index !== null && isEmptyGroup(groups(event)[index])
      const alreadyThere = ({ event, group }, except = -1) => {
        const [mine] = group.hooks
        if (groups(event).some((g, i) => i !== except && (g.matcher ?? '') === (group.matcher ?? '') && g.hooks.some((h) => isDeepStrictEqual(h, mine))))
          throw Error('exists')
      }
      const copies = () => known.entries.map((e) => groups(e.event).filter((g) => isDeepStrictEqual(g, e.group)).length)
      if (order.action === 'keep') {
        if (!taken) throw Error('edited')
        // Nothing is written, so a change elsewhere in the file does not matter.
        plan.target = plan.text = undefined
        const { entries } = plan.next = taken.use
        Object.assign(plan, { after: linesOf(entries), entry: wholeOf(entries), rows: entries.flatMap((e, i) => rowsOf(definition.recipe, known.entries[i], e)) })
        return plan
      }
      if (order.action === 'restore') {
        const found = known.on ? entriesFor(target, tool, order.hook) : []
        if (found.every(({ place }) => place?.exact) || found.some(({ place }) => place?.several)) throw Error('edited')
        const entries = []
        for (const { entry, place } of found) {
          // Places can move while other entries are written.
          const at = place ? locate({ [place.event]: groups(place.event) }, place) : -1
          if (place && at < 0) throw Error('edited')
          if (place?.exact) {
            entries.push({ ...entry, index: at })
            continue
          }
          const back = place?.event === entry.event
          alreadyThere(entry, back ? at : -1)
          if (place && !back) plan.text = edit(plan.text, place.event, at, null, tool, true)
          const next = put(entry.event, back ? at : slot(entry) ? entry.index : null, entry.group)
          entries.push(next)
          // Codex remembers its permission by the numbers of group and handler.
          const before = (h) => [place.event, place.index, place.group.hooks.indexOf(h)]
          const isMoved = (from, to) => tool === 'codex' && !isDeepStrictEqual(from, to)
          if (!place) plan.moved ||= isMoved([entry.event, entry.index], [next.event, next.index])
          else {
            const ours = [place.main, place.note].filter((h) => h !== undefined)
            plan.moved ||= ours.some((h, i) => isMoved(before(h), [next.event, next.index, i]))
            plan.loses.push(...losesOf(entry, place))
          }
          // What somebody else added to our entry goes on as an entry of its own.
          if (place?.more.length) {
            const own = put(place.event, null, { ...place.group, hooks: place.more })
            plan.stays.push(...place.more)
            plan.staysMoved ||= place.more.some((h, i) => isMoved(before(h), [own.event, own.index, i]))
          }
        }
        const stood = found.map(({ place }) => place && { event: place.event, exact: place.exact, main: place.main,
          group: { ...place.group, hooks: [place.main, place.note].filter((h) => h !== undefined) } })
        const there = stood.filter(Boolean)
        const gone = there.filter((e) => !e.exact)
        plan.next = { ...known, entries }
        Object.assign(plan, { before: linesOf(there) || null, after: linesOf(entries), entry: gone.length ? wholeOf(gone) : null, rows: entries.flatMap((e, i) => rowsOf(definition.recipe, stood[i], e)) })
        if (isGuard(definition.recipe))
          plan.rules = !there.length ? [] : onlyListDiffers(entries[0].group.hooks[0], there[0].main) ? partsOf(there[0].main).rules : null
        return plan
      }
      if (remove) {
        plan.forget = !!target && known.on && !known.entries.some((e) => locate({ [e.event]: groups(e.event) }, e) >= 0)
        for (const e of target ? known.entries : []) {
          // An entry edited by hand is no longer ours and stays.
          if (known.on) take(e, true)
          else if (slot(e) && e.index === groups(e.event).length - 1) plan.text = edit(plan.text, e.event, e.index, null, tool, true)
        }
        if (target) plan.left = copies()
        plan.gone = plan.forget && entriesFor(target, tool, order.hook).every(({ place }) => !place)
        plan.next = null
        return plan
      }
      if (known?.on && !isIn(target, known)) throw Error('edited')
      if (order.action === 'off') {
        plan.next = { ...known, on: false }
        if (known.on) plan.next.entries = known.entries.map((e) => {
          const at = take(e, false)
          return { ...e, index: tool === 'codex' ? at : null }
        })
        plan.left = copies()
      } else if (order.action === 'on') {
        plan.next = { ...known, on: true }
        if (!known.on) plan.next.entries = known.entries.map((e) => {
          alreadyThere(e)
          return put(e.event, slot(e) ? e.index : null, e.group)
        })
      } else {
        const wanted = await groupsFor(tool, definition, io, order.hook)
        // A time limit that was taken over stays. A command has only one, whatever its moment is.
        for (const g of wanted) {
          const was = known?.entries.find((e) => e.event === g.event) ?? (known?.entries.length === 1 ? known.entries[0] : null)
          if (was) g.group.hooks[0].timeout = was.group.hooks[0].timeout
          plan.rows.push(...rowsOf(definition.recipe, was, g, ['time']))
        }
        // A hook that stays off takes no check away.
        if (isGuard(definition.recipe) && known?.on !== false) {
          const { event } = wanted[0]
          const mine = hooks.flatMap((h) => (h.tools[tool]?.on ? h.tools[tool].entries : [])).map((e) => (e.event === event ? locate({ [event]: groups(event) }, e) : -1))
          // From the end, so that the places before stay
          for (let i = groups(event).length - 1; i >= 0; i--) {
            const group = groups(event)[i]
            const old = group.hooks.filter((h) => markOf(h)?.kind === definition.recipe)
            const rest = group.hooks.filter((h) => !old.includes(h))
            if (mine.includes(i) || !old.length) continue
            plan.text = edit(plan.text, event, i, rest.length ? { ...group, hooks: rest } : null, tool, true)
            plan.replaced.unshift(...old.map(listOf))
          }
        }
        const before = (event) => known?.entries.find((e) => e.event === event)
        if (known && !known.on) {
          plan.next = { on: false, command: definition.command, entries: wanted.map((g) => ({ ...g, index: before(g.event)?.index ?? null })) }
        } else {
          for (const e of known?.entries ?? []) if (!wanted.some((g) => g.event === e.event)) take(e, true)
          plan.next = { on: true, command: definition.command, entries: wanted.map((g) => {
            const old = before(g.event)
            const at = old ? locate({ [g.event]: groups(g.event) }, old) : null
            alreadyThere(g, at ?? -1)
            return put(g.event, at, g.group)
          }) }
        }
      }
      plan.after = linesOf(plan.next.entries)
    } catch (e) {
      plan.reason = ['edited', 'exists', 'program'].includes(e.message) ? e.message : reasonOf(e)
    }
    return plan
  }

  function definitionOf(order) {
    const known = own(order.hook)
    if (order.action !== 'set') return known ?? null
    const { recipe, moments: at, filter, rules = null } = order
    const command = order.command ?? (recipe === 'command' ? known?.command : null) ?? null
    const definition = { recipe, moments: at, filter, command, rules, version: isGuard(recipe) ? version : null }
    return validDefinition(definition) ? definition : null
  }
  /**
   * The rules that stop the agent now in the apps this order can change. After a set that worked in
   * one app only, the lists differ. If the hook is on in none of them, all their lists count.
   */
  function standingRules(tools, rules) {
    const open = tools.filter((t) => t.known && !t.reason)
    const on = open.filter((t) => t.known.on && !t.forget)
    return rules && [...new Set([on, open].find((list) => list.length)?.flatMap((t) => t.known.old?.rules ?? rules) ?? rules)]
  }
  async function planOrder(order) {
    if (isForeign(order)) return planForeign(order)
    const definition = definitionOf(order)
    const others = ['set', 'delete'].includes(order.action) ? Object.keys(own(order.hook)?.tools ?? {}) : []
    const names = toolNames.filter((t) => order.tools.includes(t) || others.includes(t))
    const now = order.action === 'keep' && definition ? await compareHook(own(order.hook), await readFiles()) : null
    const fit = !!now && ['free', 'ask'].includes(now.keep) && now.mark === order.mark && isDeepStrictEqual(now.tools.map((t) => t.tool).sort(), [...order.tools].sort())
    const tools = []
    for (const tool of names) tools.push(await planTool(order, definition, tool, fit ? now.tools.find((t) => t.tool === tool).taken : null))
    const standing = standingRules(tools, own(order.hook)?.rules ?? null)
    const taken = fit ? now.tools[0].taken.definition : null
    // The lists of the version that goes and of the one that counts afterwards. Null: the check itself was altered.
    let lists = null
    if (order.action === 'keep') lists = { was: standing, now: taken?.rules ?? standing }
    if (order.action === 'restore' && standing) {
      const there = tools.filter((t) => !t.reason).map((t) => t.rules)
      lists = { was: there.includes(null) ? null : [...new Set(there.flat())], now: standing }
    }
    const covered = order.action === 'set' && definition?.recipe === 'protect' ? everywhere(definition.rules, io.places()) : []
    const hash = sha(JSON.stringify([order.id, order.action, definition, covered, standing, now?.mark,
      tools.map((t) => [t.tool, t.file, t.reason, t.text ?? null, t.after, t.target?.bytes ? sha(t.target.bytes) : null])]))
    return { order, definition, tools, hash, asks: needsYes(order, now?.keep), everywhere: covered, standing, lists, taken }
  }

  // -- Dialog

  function show(plan, state, stale = false) {
    const { order, definition, tools, hash } = plan
    const known = plan.known
    const { action, local = false } = order
    const { recipe } = definition ?? {}
    // What the order brings, or what it takes away
    const rules = (plan.lists ? plan.lists.now : action === 'set' ? definition?.rules : plan.standing) ?? null
    // What still can go through. The others stay as they are.
    const open = tools.filter((t) => !t.reason)
    const replaced = open.flatMap((t) => t.replaced)
    const { program, file } = definition?.command ? io.shorten(definition.command) : {}
    const path = definition?.command && wordsOf(definition.command)[0].split(/[\\/]/).at(-1)
    notify({
      type: 'hook', id: order.id, action, local, foreign: plan.foreign === true, recipe: recipe ?? null, change: !!known,
      name: file ?? program ?? path ?? plan.short?.file ?? plan.short?.program ?? null, rules,
      moments: definition?.moments ?? [], filter: definition?.filter ?? 'any', state, stale, hash,
      before: known ? { moments: known.moments, filter: known.filter, rules: plan.lists ? plan.lists.was : plan.standing } : null,
      always: recipe === 'protect' && action === 'set' ? ['own-hooks.json', 'hook-runs'] : null,
      everywhere: plan.everywhere, replaces: replaced.length > 0,
      // What an old check still stops and the new list does not, and whether one of them could not be read
      dropped: missing(replaced.flatMap((list) => list ?? []), rules ?? []), unread: replaced.includes(null) || (action === 'restore' && isGuard(recipe) && !plan.lists?.was),
      renews: action === 'set' && isGuard(recipe) && known?.version < version && isDeepStrictEqual(plan.standing, rules) && !replaced.length,
      forget: action === 'delete' && open.length > 0 && open.every((t) => t.forget),
      targets: tools.map((t) => ({ tool: t.tool, file: t.file, before: t.before, after: t.after, ok: t.ok ?? (t.reason ? false : null), reason: t.reason,
        // on: the hook runs in this app until now. off: it is turned off there afterwards.
        on: t.known?.on === true || (plan.foreign === true && t.next?.on === false), off: t.next?.on === false, forget: t.forget,
        gone: t.gone === true, entry: t.entry, rows: t.rows ?? [], loses: t.loses ?? [],
        stays: t.stays?.length ? linesOf([{ group: { hooks: t.stays } }]) : null, moved: t.moved, staysMoved: t.staysMoved === true }))
    })
  }
  function ask(plan, stale = false) {
    // Its hook went away in the meantime. The next heartbeat reports that.
    if (!plan.asks) return dismiss(plan.order.id)
    const known = own(plan.order.hook)
    // An app that still has the old entry is the reason to ask again, so its state is the one before.
    plan.known = known && (plan.tools.find((t) => t.known?.old)?.known.old ?? stateOf(known))
    prompts.set(plan.order.id, plan)
    show(plan, 'ask', stale)
  }
  const stateOf = ({ moments, filter, rules, version }) => ({ moments, filter, rules, version })
  function dismiss(id) {
    if (prompts.delete(id)) notify({ type: 'hookEnd', id })
  }

  // -- Execute

  /**
   * A tool counts as done if its file now has what was planned, however far the writing came.
   * Undefined if the file is in use and does not tell. Then it is read again up to `tries` times.
   * `foreign`: the change of an entry that Pinbase did not write.
   */
  async function applied({ tool, known, next, left }, tries = 1, foreign = null) {
    if (foreign && !foreign.wants) return true
    const target = await read(tool).catch((e) => (e.message === 'missing' ? { hooks: {} } : reasonOf(e)))
    if (target === 'locked') {
      if (tries <= 1) return
      await delay(200)
      return applied({ tool, known, next, left }, tries - 1, foreign)
    }
    if (typeof target === 'string') return false
    if (foreign) return entriesIn(target, tool).some((e) => fits(foreign.known, e.content)) === (foreign.wants === 'in')
    if (next?.on) return isIn(target, next)
    const count = ({ event, group }) => (Array.isArray(target.hooks[event]) ? target.hooks[event] : []).filter((g) => isDeepStrictEqual(g, group)).length
    // An exact copy that somebody made of our entry stays.
    return !known?.on || known.entries.every((e, i) => count(e) <= (left?.[i] ?? 0))
  }
  function settleForeign({ hook, foreign: { action, tool, known, short, place } }) {
    const mine = adoptedBy(hook)
    if (action === 'adopt') adopted = [...adopted, { hook, tool, known, short, on: true, place }]
    else if (['delete', 'release'].includes(action)) adopted = adopted.filter((a) => a !== mine)
    else if (['off', 'on'].includes(action) && mine) mine.on = action === 'on'
  }
  /** Takes the result into the record and into the outbox */
  function settle({ id, hook, definition, foreign, tools }) {
    const done = tools.filter((t) => t.ok)
    const before = own(hook)
    if (foreign && done.length) settleForeign(pending)
    else if (done.length) {
      const entry = { hook, ...((done.some((t) => t.next) && definition) || before), tools: { ...before?.tools } }
      for (const { tool, next } of done) {
        if (next) entry.tools[tool] = next
        else delete entry.tools[tool]
      }
      // A new definition leaves the entries of all other apps behind. `old`: when that starts.
      if (definition)
        for (const tool of Object.keys(entry.tools)) {
          const use = entry.tools[tool]
          if (use && !done.some((t) => t.tool === tool)) entry.tools[tool] = { ...use, old: use.old ?? stateOf(before) }
        }
      const at = hooks.findIndex((h) => h.hook === hook)
      hooks = hooks.toSpliced(at < 0 ? hooks.length : at, at < 0 ? 0 : 1, ...(Object.keys(entry.tools).length ? [entry] : []))
    }
    outbox.push({ id, step: 'done', results: tools.map((t) => (t.ok ? { tool: t.tool, ok: true } : { tool: t.tool, ok: false, reason: t.reason })) })
    pending = null
  }
  /** Settles `pending` once every file tells how far the writing came. False while one is in use. */
  async function finish() {
    const { foreign, hook } = pending
    for (const t of pending.tools) t.ok ??= t.reason ? false : await applied(t, 1, foreign)
    if (pending.tools.some((t) => t.ok === undefined)) return false
    for (const t of pending.tools) {
      t.reason = t.ok ? null : (t.reason ?? t.error ?? 'interrupted')
      Object.assign(writing?.tools.find((p) => p.tool === t.tool) ?? {}, { ok: t.ok, reason: t.reason })
    }
    if (foreign && pending.tools[0].ok) {
      // As long as the record is not saved, a restart comes back here.
      if (['on', 'undo', 'delete'].includes(foreign.action)) await kept.date(hook, true).catch(() => {})
      const content = writing?.content
      if (foreign.wants === 'out') await kept.trim(hook, (i) => i.tool === foreign.tool && !!content && fits(i.known, content)).catch(() => {})
    }
    // The entry may be out of its file without the record knowing. Then what stands at its place later is not its edit.
    // If it is still there, trackAdopted finds it by its content and gives it its place again.
    const left = foreign?.wants === 'out' && !pending.tools[0].ok && adoptedBy(hook)
    if (left) left.place = null
    settle(pending)
    steps++
    await kept.ready()
    const files = await readFiles()
    track(files)
    trackAdopted(files, foreign?.wants === 'in' ? foreign.known : null)
    await follow().catch(() => {})
    await tendKept()
    return true
  }
  async function write(plan, stopped) {
    const { order, definition, tools } = plan
    const foreign = plan.change ?? null
    steps++
    pending = {
      id: order.id, hook: order.hook, definition: order.action === 'set' ? definition : (plan.taken ?? null), foreign,
      tools: tools.map(({ tool, known, next, reason, left }) => ({ tool, known, next, reason, left }))
    }
    // Without the record nobody could later tell that an entry is ours.
    const recorded = await save().then(() => true, () => false)
    writing = plan
    for (const t of pending.tools) {
      if (!t.reason && !recorded) t.reason = 'failed'
      if (!t.reason && stopped()) t.reason = 'interrupted'
      if (t.reason) continue
      const { target, text } = tools.find((p) => p.tool === t.tool)
      let written = true
      // Without anything to write, only an edit in the meantime can go wrong.
      t.error = target ? 'failed' : 'edited'
      // The copy is on the disk before the entry leaves its file.
      if (plan.sealed)
        await sortOut().then(() => kept.put({ id: order.hook, pairing: io.pairing, tool: t.tool, short: foreign.short, known: foreign.known, beside: plan.beside, text: plan.sealed,
          until: order.action === 'off' ? null : kept.inDays(keptDays) })).catch((e) => (t.reason = reasonOf(e)))
      if (t.reason) continue
      try {
        if (target) await commit(target, text)
      } catch (e) {
        t.error = reasonOf(e)
        written = e.written === true
      }
      // A virus scanner or a backup may open the new file for a moment.
      t.ok = await applied(t, written ? 10 : 1, foreign)
      if (!written) t.ok ??= false
    }
    if (!(await finish())) await save().catch(() => {})
  }
  /** The list goes first, so that the result never stands next to an old one. */
  async function publish() {
    await io.refresh().catch(() => {})
    await flush()
  }
  /** Looks again at files that were in use after the writing */
  async function resume() {
    if (!pending || !(await finish())) return
    const plan = writing
    await publish()
    if (plan?.asks) show(plan, plan.tools.every((t) => t.ok) ? 'done' : 'failed')
  }
  /** Nothing is written before the server said that the order still stands. */
  async function execute(plan) {
    const { id } = plan.order
    const turn = refusals
    const stopped = () => turn !== refusals || !io.accept()
    if (finished.has(id) || stopped()) return 'gone'
    // The files of the last order do not tell yet what became of it.
    if (pending) return 'busy'
    active = id
    try {
      // Without an encrypted copy nothing is taken out.
      if (plan.gone && !plan.tools[0].reason) {
        plan.sealed = await kept.seal(plan.gone).catch(() => null)
        if (!plan.sealed) plan.tools[0].reason = 'failed'
        if (stopped()) return 'gone'
      }
      let accepted
      try {
        accepted = await io.post({ id, step: 'begin' })
      } catch {
        if (!stopped()) uncertain.set(id, plan.asks)
        return 'offline'
      }
      finished.add(id)
      if (!accepted) return 'gone'
      await write(plan, stopped)
      if (pending) return 'later'
      await publish()
      return plan.tools.every((t) => t.ok) ? 'done' : 'failed'
    } finally {
      active = null
    }
  }
  /** A click in the window on this computer. Pinbase knows nothing of it, so nothing is asked or reported there. */
  async function executeLocal({ order: { id, hook, action }, tools: [t] }) {
    if (pending) return 'busy'
    active = id
    steps++
    let back = null
    try {
      if (action === 'drop') {
        const mine = adoptedBy(hook)
        if (mine && !mine.on) {
          const all = adopted
          adopted = adopted.filter((a) => a !== mine)
          await save().catch((e) => {
            adopted = all
            throw e
          })
        }
        await kept.drop(hook)
        t.ok = true
      } else {
        const { known } = kept.get(hook)
        back = known
        let error = null
        await commit(t.target, t.text).catch((e) => (error = e))
        t.ok = (await applied(t, !error || error.written ? 10 : 1, { wants: 'in', known })) === true
        if (!t.ok) t.reason = error ? reasonOf(error) : 'locked'
      }
    } catch (e) {
      Object.assign(t, { ok: false, reason: reasonOf(e) })
    } finally {
      steps++
      active = null
    }
    // Finds the entry that is back, and gives its text a date.
    const files = await readFiles()
    track(files)
    trackAdopted(files, back)
    await follow().catch(() => {})
    await tendKept()
    await io.refresh().catch(() => {})
    return t.ok ? 'done' : 'failed'
  }
  /** Opens the question for a kept entry, or says at once why it does not work */
  async function askLocal(action, hook) {
    if (closed || !(await ready()) || !(await kept.ready())) return
    const item = kept.get(hook)
    if (!item) return tendKept()
    const open = [...prompts.values()].find(({ order }) => order.local && order.hook === hook && order.action === action)
    const plan = await planOrder(open?.order ?? { id: randomUUID(), hook, action, tools: [item.tool], local: true })
    if (!plan.tools[0].reason) return ask(plan)
    await impossible(plan)
    await tendKept()
  }
  /** A question about what stands in the file now, and it does not fit any more. There is nothing left to ask, only to tell. */
  const isOver = (plan) => (plan.foreign === true || ['keep', 'restore'].includes(plan.order.action)) && plan.tools.every((t) => t.reason)
  async function impossible(plan) {
    const { order, tools: [t] } = plan
    prompts.delete(order.id)
    if (!order.local) {
      if ((await execute(plan)) === 'gone') return notify({ type: 'hookEnd', id: order.id })
    }
    // Only the window here has a word for this. Pinbase hears that it failed.
    else if (t.reason === 'failed' && !kept.isOpen(order.hook)) t.reason = 'unreadable'
    for (const each of plan.tools) each.ok = false
    show(plan, 'failed')
  }
  /** Every answer of the server ends an entry. Only a missing one is worth another try. */
  async function flush() {
    for (const item of [...outbox]) {
      try {
        await io.post(item)
      } catch (e) {
        if (!(e.status >= 400 && e.status < 500 && e.status !== 429)) return
      }
      outbox = outbox.filter((o) => o !== item)
      await save().catch(() => {})
    }
  }

  // -- Heartbeat

  /** Open questions about orders. Those from the window on this computer do not depend on any. */
  const orderPrompts = () => [...prompts].filter(([, { order }]) => !order.local).map(([id]) => id)
  function interrupted({ id, tools }) {
    finished.add(id)
    outbox.push({ id, step: 'done', results: tools.map((tool) => ({ tool, ok: false, reason: 'interrupted' })) })
  }
  async function round() {
    if (!latest || closed || !(await ready()) || !latest) return
    const { list, said } = latest
    latest = undefined
    await resume()
    await flush()
    if (!io.accept()) {
      started = false
      for (const id of orderPrompts()) dismiss(id)
      return
    }
    // The heartbeat was sent before the switch was turned on, so its answer says nothing about orders.
    if (!said) return
    const orders = list.filter(validOrder)
    for (const id of orderPrompts()) if (!orders.some((o) => o.id === id && o.state === 'waiting')) dismiss(id)
    if (pending) return
    const first = !started
    started = true
    let wrote = false
    for (const order of orders) {
      const { id } = order
      if (closed || pending || !io.accept()) return
      if (finished.has(id) || prompts.has(id)) continue
      if (order.state === 'running') {
        // Its yes belongs to an earlier run, or the confirmation was lost before anything was written.
        const lost = uncertain.has(id)
        // One with a yes never runs later. The others are looked at again: by now they may need one.
        const plan = lost && !uncertain.get(id) ? await planOrder(order) : null
        uncertain.delete(id)
        if (plan && !plan.asks) wrote = (await execute(plan)) !== 'offline' || wrote
        else if (lost || first) {
          interrupted(order)
          await save().catch(() => {})
          await flush()
        }
        continue
      }
      uncertain.delete(id)
      // Until the first list it is not known which entry is meant.
      if (named.includes(order.action) && !listed) continue
      const plan = await planOrder(order)
      // The plan takes a moment, and an answer in the dialog does not wait for it.
      if (finished.has(id) || !io.accept()) continue
      if (plan.asks && plan.tools.some((t) => !t.reason)) ask(plan)
      else wrote = (await execute(plan)) !== 'offline' || wrote
    }
    if (wrote) await renew()
  }
  /** Our own writing changed the files under the open dialogs. That is no reason to ask twice. */
  async function renew() {
    for (const [id, old] of [...prompts]) {
      const plan = await planOrder(old.order)
      if (plan.hash === old.hash || !prompts.has(id)) continue
      if (isOver(plan)) await impossible(plan)
      else ask(plan)
    }
  }

  // -- Answers from the dialog

  async function allow({ id, hash }) {
    const shown = prompts.get(id)
    const local = shown?.order.local === true
    if (!shown || closed || (!local && !io.accept())) return
    await resume()
    const plan = await planOrder(shown.order)
    if (!prompts.has(id)) return
    if (isOver(plan)) return impossible(plan)
    if (hash !== shown.hash || plan.hash !== shown.hash) return ask(plan, true)
    plan.known = shown.known
    show(plan, 'writing')
    prompts.delete(id)
    const result = await (local ? executeLocal(plan) : execute(plan))
    if (result === 'gone') return notify({ type: 'hookEnd', id })
    // The dialog keeps saying that it is being written. The result follows with a later heartbeat.
    if (result === 'later') return
    if (result === 'offline' || result === 'busy')
      for (const t of plan.tools) Object.assign(t, { ok: false, reason: t.reason ?? (result === 'busy' ? 'locked' : 'failed') })
    show(plan, result === 'done' ? 'done' : 'failed')
    await renew()
  }
  async function answered(id, reason) {
    finished.add(id)
    outbox.push({ id, step: 'declined', reason })
    await save().catch(() => {})
    await flush()
  }
  async function decline(id) {
    if (!prompts.has(id)) return
    const { local } = prompts.get(id).order
    dismiss(id)
    if (local) return
    await answered(id, 'declined')
  }
  /**
   * Does not wait in the queue, and counts even if the order is no longer open: somebody else may
   * be sending orders. Only the report to Pinbase waits.
   */
  function notMe(id) {
    if (!uuid(id)) return
    refusals++
    // Pinbase may show these as being written. They never will be.
    const lost = seen.filter((o) => validOrder(o) && uncertain.has(o.id))
    uncertain.clear()
    for (const o of seen) if ((o?.state === 'waiting' || lost.includes(o)) && o.id !== active) finished.add(o.id)
    dismiss(id)
    for (const other of orderPrompts()) dismiss(other)
    const off = io.refuse()
    return enqueue(async () => {
      await off.catch(() => {})
      for (const o of lost) if (o.id !== id) interrupted(o)
      await answered(id, 'not_me')
    })
  }

  return {
    get busy() {
      return active !== null
    },
    async load() {
      await ready()
      await enqueue(tendKept)
    },
    /** Open orders of a heartbeat. `said`: it told the server that this computer takes orders. */
    sync(list, said) {
      latest = { list: Array.isArray(list) ? list.slice(0, 100) : [], said }
      if (said) seen = latest.list
      return enqueue(round)
    },
    handle(message) {
      if (message?.action === 'hookAllow') return enqueue(() => allow(message))
      if (message?.action === 'hookDeny') return enqueue(() => decline(message.id))
      if (message?.action === 'hookNotMe') return notMe(message.id)
      if (message?.action === 'keptBack') return enqueue(() => askLocal('undo', message.id))
      if (message?.action === 'keptDrop') return enqueue(() => askLocal('drop', message.id))
    },
    /** Looks after the kept texts. Never while something is being written. */
    tend: () => enqueue(async () => {
      if (await ready()) await tendKept()
    }),
    /** Entries of the list that Pinbase gets now: id → { tool, content }, or null for an id that is not clear */
    list(entries) {
      listed = new Map([...(listed ?? []), ...entries])
    },
    /** The own hook that gave notice, or undefined */
    noticed: (tool) => hooks.find((h) => h.recipe === 'notify' && h.tools[tool]?.on)?.hook,
    /**
     * State of the own hooks in the files as they are now, and a way to recognize their entries.
     * `guarded`: the server knows protection hooks. An older one would refuse a list with them.
     * `foreign`: it also knows adopted and kept entries.
     */
    async view(guarded = false, foreign = false) {
      if (!(await ready())) throw Error('locked')
      const step = steps
      const files = await readFiles()
      await kept.ready()
      // While something is being written, a new entry would look like a foreign one.
      if (pending || step !== steps) throw Error('locked')
      const moved = track(files)
      const tracked = trackAdopted(files)
      if (moved || tracked.changed || outdated().length) void enqueue(follow)
      const mine = guarded ? hooks : hooks.filter((h) => !isGuard(h.recipe))
      const compared = new Map()
      for (const h of foreign ? mine : []) compared.set(h.hook, await compareHook(h, files))
      if (pending || step !== steps) throw Error('locked')
      // Without its Node.js an entry does nothing. Saving the hook again writes the one that is there now.
      const isDead = ({ group }) => {
        const node = /[a-z]:[\\/][^":]*?[\\/]node\.exe/i.exec(group.hooks[0]?.command ?? '')?.[0]
        return !!node && !existsSync(node)
      }
      const useOf = (file, use) => {
        // Nobody edited an entry whose app is gone.
        if (file?.missing) return 'missing'
        // A file that cannot be read right now says nothing about the entry.
        if (use.on && file && !isIn(file, use)) return 'changed'
        return use.old || (use.on && use.entries.some(isDead)) ? 'old' : use.on ? 'on' : 'off'
      }
      const short = (command) => (command === null ? { program: 'node', file: null, more: true } : io.shorten(command))
      // An own command from before the journal has no second handler.
      const records = (h, use) => h.recipe !== 'command' || use.entries.every((e) => e.group.hooks.length > 1)
      const isOn = ({ hook, tool, on }) => (!on ? 'off' : files[tool]?.missing ? 'missing' : !files[tool] || tracked.found.has(hook) ? 'on' : 'changed')
      const entryAt = (tool, event, index, at, command) =>
        files[tool] && entriesIn(files[tool], tool).find((e) => e.event === event && e.index === index && e.at === at && (commandOf(e.handler) ?? null) === (command ?? null))
      return {
        managed: [
          ...mine.map((h) => ({
            hook: h.hook, recipe: h.recipe, moments: h.moments, filter: h.filter, ...short(h.command),
            ...(guarded ? { rules: h.rules ?? null, version: h.version ?? null } : {}),
            ...(foreign ? { event: null, matcher: null, kind: null, keep: compared.get(h.hook)?.keep ?? null, mark: compared.get(h.hook)?.mark ?? null } : {}),
            tools: Object.entries(h.tools).map(([tool, use]) => ({ tool, state: useOf(files[tool], use),
              ...(guarded ? { records: records(h, use) } : {}), ...(foreign ? {
                diff: compared.get(h.hook)?.tools.find((x) => x.tool === tool)?.diff ?? null,
                limits: use.entries.flatMap(({ event, group: { hooks: [{ timeout }] } }) => (timeout === usual[h.recipe] ? [] : [{ at: event, seconds: timeout }]))
              } : {}) }))
          })),
          ...(foreign ? adopted : []).map((a) => ({
            hook: a.hook, recipe: 'adopted', moments: [], filter: 'any', rules: null, version: null, ...a.short, keep: null, mark: null,
            tools: [{ tool: a.tool, state: isOn(a), records: false, diff: null, limits: [] }]
          }))
        ],
        ...(foreign ? { kept: offered(files).map(({ id, tool, until, short: { more, ...seen } }) => ({ hook: id, tool, ...seen, until })) } : {}),
        /** One entry of a user file with its `fixed`. Nothing if the file holds something else there by now. */
        entryAt,
        /** Own entries stand in the file of this app and should run. */
        runsIn: (tool) => hooks.some((h) => h.tools[tool]?.on && files[tool] && !files[tool].missing && isIn(files[tool], h.tools[tool])),
        /**
         * The own hook behind one handler of a file. An entry changed by hand comes without the short form,
         * because the content is no longer ours.
         * `note`: this handler is only the second one of an own command.
         */
        ownerOf(tool, event, index, at, command) {
          // Codex may still name what it read before.
          const handler = files[tool]?.hooks[event]?.[index]?.hooks?.[at]
          const owner = handler && (commandOf(handler) ?? null) === (command ?? null) ? handlerOwner(files[tool], tool, event, index, at) : null
          const use = mine.find((h) => h.hook === owner?.hook)?.tools[tool]
          // An older server sees an edited note as an entry of its own.
          if (owner?.note && !owner.exact && !foreign) return null
          if (use) return owner.note ? { hook: owner.hook, note: true } : { hook: owner.hook, ...(owner.exact ? short(use.command) : {}) }
          if (owner || !foreign) return null
          const entry = entryAt(tool, event, index, at, command)
          if (entry?.note) return { hook: null, note: true }
          const [hook] = [...tracked.found].find(([, e]) => e === entry) ?? []
          return hook && entry ? { hook } : null
        }
      }
    },
    close() {
      closed = true
    },
    /** Ends for good: closes what is open and waits for what is running, so that another one can take over. */
    async leave() {
      for (const id of [...prompts.keys()]) dismiss(id)
      closed = true
      await tail
    }
  }
}
