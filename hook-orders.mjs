import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, realpath, rename, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, win32 } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual, promisify } from 'node:util'
import { commit, edit, isEmptyGroup, locate, readTarget, reasonOf } from './hook-file.mjs'
import { guardCode, listOf, markOf, runCode } from './hook-guard.mjs'
import { fileHit, rulesAllowed, version } from './hook-rules.mjs'
import { runsDir } from './hook-runs.mjs'
import { atomic } from './mcp-bridge.mjs'

// Hooks that Pinbase manages on this computer. New and changed content is written only after
// a yes in the dialog here, and so is everything that weakens a protection hook. The record next
// to the app is the source of truth: it knows the exact groups that were confirmed, and only those
// are ever changed. The one exception is an old check that a new protection hook replaces.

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
const validOrder = (o) =>
  uuid(o?.id) && uuid(o.hook) && ['set', 'off', 'on', 'delete'].includes(o.action) && ['waiting', 'running'].includes(o.state) &&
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
/** What "Dateien schützen" protects with every list: the record and the journal of Pinbase Desktop */
const alwaysFor = async ({ file, home }) => [await realPath(file), (await realPath(runsDir(home))) + '/']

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
    if (recipe === 'notify') return inline(`require('net').connect('//./pipe/${pipeName(home)}').on('error',()=>{}).end('${tool} ${moment}')`, 5)
    if (isGuard(recipe)) return inline(guardCode({ tool, hook, recipe, rules, lang, also: recipe === 'protect' ? await alwaysFor({ file, home }) : [] }), 10)
    const [first, ...args] = wordsOf(definition.command)
    const path = await programPath(first, env)
    const batch = isBatch(path)
    if (tool === 'claude' && !batch) return { type: 'command', command: path, args, timeout: 60 }
    const command = batch ? batchLine(path, args, env) : [await startOf(path, env, short), ...args.map(quoted)].join(' ')
    // The default shell of Claude Code can be Git Bash, which drops the backslashes of a path.
    return { type: 'command', command, ...(tool === 'claude' ? { shell: 'powershell' } : {}), timeout: 60 }
  }
  return Promise.all(definition.moments.map(async (moment) => {
    const { event, matcher } = placeOf(tool, moment, definition.filter)
    const note = recipe === 'command' ? [await inline(runCode({ tool, hook, moment }), 5)] : []
    return { event, group: { ...(matcher ? { matcher } : {}), hooks: [await handler(moment), ...note] } }
  }))
}

/** Everything that runs, one line per entry. For an own command, the second line is its note. */
const linesOf = (entries) =>
  entries.flatMap(({ group: { hooks } }) => hooks.map((h) => (h.args ? [h.command, ...h.args].map(quoted).join(' ') : h.command))).join('\n')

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
 * lang for the sentences of the checks, places() → connected folders.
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
  /** Answers the server has not confirmed yet */
  let outbox = []
  const prompts = new Map()
  const finished = new Set()
  /** The server may have taken the start of these, but its answer was lost. Nothing was written. */
  const uncertain = new Set()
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
    await atomic(io.file, JSON.stringify({ pairing: io.pairing, hooks, places, pending, outbox }))
  }
  const own = (hook) => hooks.find((h) => h.hook === hook)
  /** The record here decides, never the order: a stolen account must not weaken a protection hook silently. */
  const needsYes = ({ action, hook }) => action === 'set' || (action !== 'on' && isGuard(own(hook)?.recipe))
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

  // -- Plan

  async function planTool(order, definition, tool) {
    const known = own(order.hook)?.tools[tool]
    const remove = order.action === 'delete' || (order.action === 'set' && !order.tools.includes(tool))
    const plan = { tool, file: null, before: known ? linesOf(known.entries) : null, after: null, reason: null, known, next: undefined,
      // forget: nothing of ours is left to remove. replaced: the lists of the checks of an earlier
      // pairing that go, null for one that cannot be read.
      forget: false, replaced: [] }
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
      if (remove) {
        plan.forget = !!target && known.on && !known.entries.some((e) => locate({ [e.event]: groups(e.event) }, e) >= 0)
        for (const e of target ? known.entries : []) {
          // An entry edited by hand is no longer ours and stays.
          if (known.on) take(e, true)
          else if (slot(e) && e.index === groups(e.event).length - 1) plan.text = edit(plan.text, e.event, e.index, null, tool, true)
        }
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
      } else if (order.action === 'on') {
        plan.next = { ...known, on: true }
        if (!known.on) plan.next.entries = known.entries.map((e) => {
          alreadyThere(e)
          return put(e.event, slot(e) ? e.index : null, e.group)
        })
      } else {
        const wanted = await groupsFor(tool, definition, io, order.hook)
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
    const definition = definitionOf(order)
    const others = ['set', 'delete'].includes(order.action) ? Object.keys(own(order.hook)?.tools ?? {}) : []
    const names = toolNames.filter((t) => order.tools.includes(t) || others.includes(t))
    const tools = []
    for (const tool of names) tools.push(await planTool(order, definition, tool))
    const standing = standingRules(tools, own(order.hook)?.rules ?? null)
    const covered = order.action === 'set' && definition?.recipe === 'protect' ? everywhere(definition.rules, io.places()) : []
    const hash = sha(JSON.stringify([order.id, order.action, definition, covered, standing,
      tools.map((t) => [t.tool, t.file, t.reason, t.text ?? null, t.after, t.target?.bytes ? sha(t.target.bytes) : null])]))
    return { order, definition, tools, hash, asks: needsYes(order), everywhere: covered, standing }
  }

  // -- Dialog

  function show(plan, state, stale = false) {
    const { order, definition, tools, hash } = plan
    const known = plan.known
    const { action } = order
    const { recipe } = definition ?? {}
    // What the order brings, or what it takes away
    const rules = (action === 'set' ? definition?.rules : plan.standing) ?? null
    // What still can go through. The others stay as they are.
    const open = tools.filter((t) => !t.reason)
    const replaced = open.flatMap((t) => t.replaced)
    const { program, file } = definition?.command ? io.shorten(definition.command) : {}
    const path = definition?.command && wordsOf(definition.command)[0].split(/[\\/]/).at(-1)
    notify({
      type: 'hook', id: order.id, action, recipe: recipe ?? null, change: !!known, name: file ?? program ?? path ?? null, rules,
      moments: definition?.moments ?? [], filter: definition?.filter ?? 'any', state, stale, hash,
      before: known ? { moments: known.moments, filter: known.filter, rules: plan.standing } : null,
      always: recipe === 'protect' && action === 'set' ? ['own-hooks.json', 'hook-runs'] : null,
      everywhere: plan.everywhere, replaces: replaced.length > 0,
      // What an old check still stops and the new list does not, and whether one of them could not be read
      dropped: missing(replaced.flatMap((list) => list ?? []), rules ?? []), unread: replaced.includes(null),
      renews: action === 'set' && isGuard(recipe) && known?.version < version && isDeepStrictEqual(plan.standing, rules) && !replaced.length,
      forget: action === 'delete' && open.length > 0 && open.every((t) => t.forget),
      targets: tools.map((t) => ({ tool: t.tool, file: t.file, before: t.before, after: t.after, ok: t.ok ?? (t.reason ? false : null), reason: t.reason,
        // on: the hook runs in this app until now. off: it is turned off there afterwards.
        on: t.known?.on === true, off: t.next?.on === false, forget: t.forget }))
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
   */
  async function applied({ tool, known, next }, tries = 1) {
    const target = await read(tool).catch((e) => (e.message === 'missing' ? { hooks: {} } : reasonOf(e)))
    if (target === 'locked') {
      if (tries <= 1) return
      await delay(200)
      return applied({ tool, known, next }, tries - 1)
    }
    if (typeof target === 'string') return false
    if (next?.on) return isIn(target, next)
    return !known?.on || known.entries.every((e) => locate(target.hooks, e) < 0)
  }
  /** Takes the result into the record and into the outbox */
  function settle({ id, hook, definition, tools }) {
    const done = tools.filter((t) => t.ok)
    const before = own(hook)
    if (done.length) {
      const entry = { hook, ...((done.some((t) => t.next) && definition) || before), tools: { ...before?.tools } }
      for (const { tool, next } of done) {
        if (next) entry.tools[tool] = next
        else delete entry.tools[tool]
      }
      // A set that worked elsewhere leaves the entry of these apps behind. `old`: when that starts.
      if (definition)
        for (const { tool } of tools) {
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
    for (const t of pending.tools) t.ok ??= t.reason ? false : await applied(t)
    if (pending.tools.some((t) => t.ok === undefined)) return false
    for (const t of pending.tools) {
      t.reason = t.ok ? null : (t.reason ?? t.error ?? 'interrupted')
      Object.assign(writing?.tools.find((p) => p.tool === t.tool) ?? {}, { ok: t.ok, reason: t.reason })
    }
    settle(pending)
    track(await readFiles())
    await save().catch(() => {})
    return true
  }
  async function write(plan, stopped) {
    const { order, definition, tools } = plan
    pending = {
      id: order.id, hook: order.hook, definition: order.action === 'set' ? definition : null,
      tools: tools.map(({ tool, known, next, reason }) => ({ tool, known, next, reason }))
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
      t.error = 'failed'
      try {
        if (target) await commit(target, text)
      } catch (e) {
        t.error = reasonOf(e)
        written = e.written === true
      }
      // A virus scanner or a backup may open the new file for a moment.
      t.ok = await applied(t, written ? 10 : 1)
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
      let accepted
      try {
        accepted = await io.post({ id, step: 'begin' })
      } catch {
        if (!stopped()) uncertain.add(id)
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
      for (const id of [...prompts.keys()]) dismiss(id)
      return
    }
    // The heartbeat was sent before the switch was turned on, so its answer says nothing about orders.
    if (!said) return
    const orders = list.filter(validOrder)
    for (const id of [...prompts.keys()]) if (!orders.some((o) => o.id === id && o.state === 'waiting')) dismiss(id)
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
        const lost = uncertain.delete(id)
        if (lost && !needsYes(order)) wrote = (await execute(await planOrder(order))) !== 'offline' || wrote
        else if (lost || first) {
          interrupted(order)
          await save().catch(() => {})
          await flush()
        }
        continue
      }
      uncertain.delete(id)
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
      if (plan.hash !== old.hash && prompts.has(id)) ask(plan)
    }
  }

  // -- Answers from the dialog

  async function allow({ id, hash }) {
    const shown = prompts.get(id)
    if (!shown || closed || !io.accept()) return
    await resume()
    const plan = await planOrder(shown.order)
    if (!prompts.has(id)) return
    if (hash !== shown.hash || plan.hash !== shown.hash) return ask(plan, true)
    plan.known = shown.known
    show(plan, 'writing')
    prompts.delete(id)
    const result = await execute(plan)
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
    dismiss(id)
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
    for (const other of [...prompts.keys()]) dismiss(other)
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
    },
    /** The own hook that gave notice, or undefined */
    noticed: (tool) => hooks.find((h) => h.recipe === 'notify' && h.tools[tool]?.on)?.hook,
    /**
     * State of the own hooks in the files as they are now, and a way to recognize their entries.
     * `guarded`: the server knows protection hooks. An older one would refuse a list with them.
     */
    async view(guarded = false) {
      if (!(await ready())) throw Error('locked')
      const files = await readFiles()
      // While something is being written, a new entry would look like a foreign one.
      if (pending) throw Error('locked')
      if (track(files)) void enqueue(save)
      const now = places
      const mine = guarded ? hooks : hooks.filter((h) => !isGuard(h.recipe))
      const useOf = (file, use) => {
        // Nobody edited an entry whose app is gone.
        if (file?.missing) return 'missing'
        // A file that cannot be read right now says nothing about the entry.
        if (use.on && file && !isIn(file, use)) return 'changed'
        return use.old ? 'old' : use.on ? 'on' : 'off'
      }
      const short = (command) => (command === null ? { program: 'node', file: null, more: true } : io.shorten(command))
      // An own command from before the journal has no second handler.
      const records = (h, use) => h.recipe !== 'command' || use.entries.every((e) => e.group.hooks.length > 1)
      return {
        managed: mine.map((h) => ({
          hook: h.hook, recipe: h.recipe, moments: h.moments, filter: h.filter, ...short(h.command),
          ...(guarded ? { rules: h.rules ?? null, version: h.version ?? null } : {}),
          tools: Object.entries(h.tools).map(([tool, use]) => ({ tool, state: useOf(files[tool], use), ...(guarded ? { records: records(h, use) } : {}) }))
        })),
        /** Own entries stand in the file of this app and should run. */
        runsIn: (tool) => hooks.some((h) => h.tools[tool]?.on && files[tool] && !files[tool].missing && isIn(files[tool], h.tools[tool])),
        /**
         * The own hook behind one handler of a file. For an entry changed by hand it is the one that
         * was there before, without the short form, because the content is no longer ours.
         * `note`: this handler is only the second one of an own command.
         */
        ownerOf(tool, event, index, at, command) {
          const hook = files[tool] && now[tool + ' ' + event]?.[index]?.hook
          if (!hook) return null
          const { hooks: handlers } = files[tool].hooks[event][index]
          // Codex may still name what it read before.
          if ((handlers?.[at]?.command ?? null) !== (command ?? null)) return null
          const use = mine.find((h) => h.hook === hook)?.tools[tool]
          if (!use) return null
          const [ours, note] = use.entries.find((e) => e.event === event).group.hooks
          if (isDeepStrictEqual(handlers[at], ours)) return { hook, ...short(use.command) }
          if (note && isDeepStrictEqual(handlers[at], note)) return { hook, note: true }
          const edited = at === 0 && handlers.length <= (note ? 2 : 1) && !handlers.some((h) => isDeepStrictEqual(h, ours))
          return edited ? { hook } : null
        }
      }
    },
    close() {
      closed = true
    }
  }
}
