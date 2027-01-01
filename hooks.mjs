import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { open, readFile, readdir, stat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectCodex, sameFolder } from './codex-client.mjs'
import { skipsAll } from './hook-file.mjs'
import { markOf } from './hook-guard.mjs'
import { keptHooks } from './hook-kept.mjs'
import { hookOrders } from './hook-orders.mjs'
import { version } from './hook-rules.mjs'
import { addRun, dropRuns, openRuns, readRuns, runsDir } from './hook-runs.mjs'
import { atomic } from './mcp-bridge.mjs'
import { computerUrl, hookFile } from './pinbase.mjs'

// Reads hooks and local schedules of Claude Code and Codex after the user turned
// this on here. Nothing in this module writes to a file of either app; hook-orders.mjs does.
// Commands are shortened before they leave the computer: program and file name only.

const maxBytes = 2 ** 20
const maxItems = 300
const extension = '\\.(?:mjs|cjs|js|ts|py|ps1|sh|bash|cmd|bat|rb|pl|php)'
const scripts = new RegExp('^[\\w.-]{1,80}' + extension + '$', 'i')
/** A script followed by more words is a whole command line, not one path. */
const line = new RegExp('(?:' + extension + '|\\.exe)\\s', 'i')
const missing = (e) => ['ENOENT', 'ENOTDIR'].includes(e?.code)
const clean = (value, length = 100) =>
  String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, length)

async function readText(file) {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) throw Error('file')
    return new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile()).replace(/^\uFEFF/, '')
  } finally {
    await handle.close()
  }
}

/** Words of a command line. An escaped or open quote makes the rest ambiguous, so reading stops there. */
function split(command) {
  const words = []
  const next = /\s*((?:[^\s"']+|"[^"]*"|'[^']*')+)/y
  for (let at = 0; ; at = next.lastIndex) {
    next.lastIndex = at
    const word = next.exec(command)?.[1]
    const rest = command.slice(at).trim() !== ''
    if (word === undefined) {
      // The word before an open quote may be only the first half of a value.
      if (rest && /\S/.test(command[at])) words.pop()
      return { words, open: rest }
    }
    if (/\\["']|\\$|[`^]/.test(word)) return { words, open: true }
    words.push(word)
  }
}
const home = '(?:CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT|CODEX_HOME|HOME|USERPROFILE)'
const base = new RegExp('^(?:\\$' + home + '|\\$\\{' + home + '(?::-\\.)?\\}|\\$env:' + home + '|%' + home + '%|~)(?=[\\\\/])', 'i')
const memoryHook = new RegExp('[\\\\/]\\.pinbase[\\\\/](?:memory|agents)[\\\\/](' + hookFile.source + ')$')
/** Last part of a plain path. Assignments, addresses, variables and options are none. A folder may have its short Windows name (PROGRA~1). */
function nameOf(word) {
  const path = word.replace(/["']/g, '').replace(base, '')
  const mine = memoryHook.exec(path)
  if (mine) return mine[1]
  if (!/^(?!-)(?:[a-z]:)?(?:[\p{L}\p{M}\p{N}_.,+@()\\/ -]|(?<=[^\\/\s~])~\d{1,6}(?=[\\/.]|$))+$/iu.test(path) || line.test(path)) return ''
  // With a space it is one path only if it says where it starts.
  if (/\s/.test(path) && path === word.replace(/["']/g, '') && !/^(?:[a-z]:)?[\\/]/i.test(path)) return ''
  return path.split(/[\\/]/).at(-1)
}
const interpreters = /^(?:node|bun|deno|tsx|python[\d.]*|py|pythonw|pwsh|powershell|cmd|bash|sh|zsh|ruby|perl|php|uv)$/i
/** Options without a value of their own. The word after any other option is not taken for a script. */
const plain = [
  [/^(?:node|tsx|bun)$/i, /^(?:--enable-source-maps|--no-warnings|--experimental-(?:strip-types|transform-types|vm-modules|sqlite)|run)$/],
  [/^(?:py|python)/i, /^-(?:[uBIEsS]|3(?:\.\d+)?)$/],
  [/^(?:bash|sh|zsh)$/i, /^-[elux]+$/],
  [/^deno$/i, /^(?:run|-A|--allow-[a-z]+)$/],
  [/^uv$/i, /^(?:run|--script|--quiet|-q|--no-project|python3?)$/],
  [/^(?:pwsh|powershell)$/i, /^-(?:NoProfile|nop|NonInteractive|NoLogo|NoExit|STA|MTA|File|f)$/i],
  [/^cmd$/i, /^\/{1,2}[dsq]$/i]
]
/** Options whose value says nothing about the hook. */
const paired = [
  [/^(?:pwsh|powershell)$/i, /^-(?:ExecutionPolicy|exec|ex|ep|WindowStyle|w|Version|v)$/i],
  [/^(?:py|python)/i, /^-X$/]
]
const optionsOf = (list, program) => list.find(([name]) => name.test(program))?.[1]
/** "a.js;" ends a command. Inside quotes the last character would be the quote. */
const unended = (word) => word.replace(/(?:;|&&?|\|\|?)$/, '')
const absolute = (word) => /^["']*(?:(?:[a-z]:)?[\\/])/i.test(word) || base.test(word.replace(/["']/g, ''))
/** An unquoted Windows path that goes on in the next word was cut at a space in a folder name. */
const isCut = (word, next = '') =>
  /\\/.test(word) && !/["']/.test(word) && absolute(word) && /^[^"'\\$%~/-][^"']*\\/.test(next) && !/^[a-z]:/i.test(next)

function scriptOf(program, rest) {
  const single = optionsOf(plain, program)
  const double = optionsOf(paired, program)
  let at = 0
  while (at < rest.length) {
    if (single?.test(rest[at])) at++
    else if (double?.test(rest[at])) at += 2
    else break
  }
  if (/^cmd$/i.test(program)) return /^\/{1,2}c$/i.test(rest[at] ?? '') ? behindCmd(rest.slice(at + 1)) : null
  if (isCut(rest[at] ?? '', rest[at + 1])) return null
  const name = nameOf(unended(rest[at] ?? ''))
  return scripts.test(name) ? name : null
}

/** The text behind /c is a command line of its own. */
function behindCmd(words) {
  const [first = ''] = words
  if (!/^"[^"]*"$/.test(first) || !/\s/.test(first)) return named(words).file
  const text = first.slice(1, -1)
  if (absolute(text)) {
    // One path with a space in it. Only cmd scripts are certain not to be an argument.
    if (!line.test(text)) return /\.(?:cmd|bat)$/i.test(text) ? nameOf(text) || null : null
    // Either a script with arguments or a folder that is called like a script.
    if (/[\\/]/.test(text.slice(text.search(line)))) return null
  }
  const { program, file } = shorten(text)
  return program || /\.(?:cmd|bat)$/i.test(file ?? '') ? file : null
}

const tools = /^(?:curl|wget|npx|npm|pnpm|yarn|git|gh|jq|docker)$/i
const system = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\/[\w.-]+$/
/** Words of a shell that start no program */
const keywords = /^(?:if|for|foreach|while|until|case|function|export|set|source|cd|\W*)$/i
/** Name of the first word. A path or a quoted text must end like a program. Otherwise it may be a folder or a value. */
function programOf(word, assigned) {
  const name = nameOf(unended(word))
  if (!/^[\w.-]{1,60}$/.test(name)) return null
  const bare = name.replace(/\.exe$/i, '')
  if (!bare || keywords.test(bare)) return null
  if (bare !== name || scripts.test(name) || interpreters.test(name) || tools.test(name) || system.test(word)) return bare
  // Behind an assignment an unknown word may be the rest of a value written without quotes.
  return /^[\w.-]+$/.test(word) && !assigned ? bare : null
}

function named(words, assigned = false) {
  const [first = '', ...rest] = words
  if (isCut(first, rest[0])) return { program: null, file: null }
  const program = programOf(first, assigned)
  if (program === 'env' && interpreters.test(rest[0] ?? '')) return named(rest)
  // A script that is started directly is the file. No program is named beside it.
  if (program && scripts.test(program)) return { program: null, file: program }
  return { program, file: program && interpreters.test(program) ? scriptOf(program, rest) : null }
}

/** An assignment whose value cannot reach into the next word. */
const assignment = /^[a-z_]\w*=(?:[^\s"'$(){}<>;&|]|\$\w+\b|\$\{\w+\}|"(?:[^"$(){}]|\$\w+\b|\$\{\w+\})*"|'[^']*')+$/i
const maxCommand = 4000
const topLevel = '$(git rev-parse --show-toplevel)'

/**
 * Program and script name of a command. Arguments, variables and folders never leave
 * this function: what is not clearly a program or its script is not named at all.
 */
export function shorten(command, args) {
  const { program, file, more } = shortened(command, args)
  // Pinbase takes only names in these forms and refuses the whole list otherwise.
  const known = { program: /^[\w.-]{1,60}$/.test(program ?? '') ? program : null, file: /^[\w.-]{1,80}\.[a-z\d]{1,5}$/i.test(file ?? '') ? file : null }
  return { ...known, more: more || known.program !== program || known.file !== file }
}
function shortened(command, args) {
  if (typeof command !== 'string') return { program: null, file: null, more: false }
  if (command.length > maxCommand) return { program: null, file: null, more: true }
  // With a separate argument list, the command is the path of the program as it is.
  const listed = Array.isArray(args)
  if (listed) {
    const words = [command, ...args.map(String)]
    const { program, file } = named(words)
    return { program, file, more: words.length > (program && file ? 2 : 1) }
  }
  const { words, open } = split(command.split(topLevel).join('${CLAUDE_PROJECT_DIR}'))
  let at = 0
  let assigned = false
  const skip = () => {
    while (assignment.test(words[at] ?? '')) {
      at++
      assigned = true
    }
  }
  const called = words[0] === '&'
  if (called) at++
  skip()
  const joined = words.indexOf('&&', at) - at
  const folder = (w) => !/[(){}<>;|&]/.test(w.replace(/^(["']?)\$\{\w+\}/, '$1'))
  if (words[at] === 'cd' && joined > 0 && joined < 4 && words.slice(at + 1, at + joined).every(folder)) {
    at += joined + 1
    skip()
  }
  const rest = words.slice(at)
  // In PowerShell a quoted text in front of a pipe is a value.
  const value = !called && /^["']/.test(rest[0] ?? '') && (/\|$/.test(rest[0]) || /^\|/.test(rest[1] ?? ''))
  const { program, file } = value ? { program: null, file: null } : named(rest, assigned)
  return { program, file, more: open || rest.length > (program && file ? 2 : 1) }
}

/** Filters are tool names or start reasons. Anything else stays on the computer. */
const filter = (matcher) =>
  matcher == null || matcher === '' || matcher === '*'
    ? null
    : typeof matcher === 'string' && /^[\w|*. ,-]{1,80}$/.test(matcher)
      ? matcher
      : '…'

const ownFile = new RegExp('^' + hookFile.source + '$')
const own = (file, program) =>
  ownFile.test(file ?? program ?? '') ? 'memory' : null

function claudeHooks(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error('format')
  const hooks = settings.hooks ?? {}
  if (typeof hooks !== 'object' || Array.isArray(hooks)) throw Error('format')
  return Object.entries(hooks).flatMap(([event, groups]) => {
    if (!Array.isArray(groups)) throw Error('format')
    return groups.flatMap((group, index) => {
      if (!Array.isArray(group?.hooks)) throw Error('format')
      return group.hooks.map((hook, at) => {
        if (!hook || typeof hook !== 'object') throw Error('format')
        return { event, index, at, matcher: group.matcher, hook }
      })
    })
  })
}

const kinds = ['command', 'http', 'mcp_tool', 'prompt', 'agent']
const eventName = (name) => (/^[a-z]{1,40}$/i.test(name) ? name[0].toUpperCase() + name.slice(1) : 'Other')
/** What Pinbase may see of an entry: never an argument, an address, a prompt or the name of a setting */
export function describe(event, matcher, kind, command, args) {
  const { program, file, more } = kind === 'command' ? shorten(command, args) : { program: null, file: null, more: false }
  return { event: eventName(event), matcher: filter(matcher), kind: kinds.includes(kind) ? kind : 'other', program, file, more, own: own(file, program) }
}
/** Why Pinbase cannot manage or remove an entry. `spot`: the entry in the user file, undefined if it is not from there. */
const fixedOf = (spot, isUser, mine) => (mine ? 'own' : !isUser ? 'place' : spot ? spot.fixed : 'damaged')
/**
 * `owner` names the hook of Pinbase behind an entry, with its short form unless somebody changed the
 * entry by hand, or null. Undefined if the server does not ask for it. The same goes for `guard` and `spot`.
 */
function entry(sign, { tool, event, matcher, command, args, kind, source, place, enabled, trust, secret, owner, guard, spot, isUser }) {
  const { own: memory, ...seen } = describe(event, matcher, kind, command, args)
  const { program, file, more } = owner?.more !== undefined ? owner : seen
  return {
    id: sign([tool, source, place, event, matcher ?? null, kind, secret]),
    tool,
    ...seen,
    program,
    file,
    more,
    own: owner?.more !== undefined ? own(file, program) : memory,
    source,
    place,
    enabled,
    trust,
    ...(owner !== undefined ? { hook: owner?.hook ?? null } : {}),
    ...(guard !== undefined ? { guard } : {}),
    ...(spot !== undefined ? { fixed: fixedOf(spot, isUser, memory || guard) } : {})
  }
}
/** The check of a protection hook that no record knows, for instance after connecting again */
function strayGuard(handler, isUser, owner) {
  const kind = isUser && !owner ? markOf(handler)?.kind : null
  return ['protect', 'block'].includes(kind) ? kind : null
}

async function readClaude({ home, claudeDir, places, sign, own }) {
  const user = claudeDir ?? join(home, '.claude')
  const files = [{ file: join(user, 'settings.json'), source: 'user', place: null }]
  // One value counts for a project. Its local file wins over the project's, that one over the user's.
  const switches = new Map()
  const isOff = (place) =>
    ['local', 'project', 'user'].map((s) => switches.get(s + (s === 'user' ? '' : place))).find((v) => v !== undefined) ===
    true
  for (const p of places)
    for (const [name, source] of [
      ['settings.json', 'project'],
      ['settings.local.json', 'local']
    ]) {
      const file = join(p.folder, '.claude', name)
      if (!files.some((f) => relative(f.file, file) === '')) files.push({ file, source, place: p.id })
    }
  const result = { tool: 'claude', off: false, skipped: false, offIn: [], unreadable: [], hooks: [], found: existsSync(user) }
  const found = []
  const parse = (text, source) => {
    try {
      return JSON.parse(text)
    } catch (e) {
      // An empty file may only be on its way to the disk.
      if (source === 'user' && text.trim()) result.skipped = true
      throw e
    }
  }
  for (const { file, source, place } of files) {
    try {
      const settings = parse(await readText(file), source)
      if (source === 'user' && settings?.hooks && skipsAll(settings.hooks)) result.skipped = true
      const hooks = claudeHooks(settings).flatMap(({ event, index, at, matcher, hook }) => {
        const isUser = source === 'user'
        const owner = own && (isUser ? own.ownerOf('claude', event, index, at, hook.command) : null)
        if (owner?.note) return []
        const spot = own?.foreign ? (isUser && own.entryAt('claude', event, index, at, hook.command)) || null : undefined
        return [{ off: () => isOff(place), content: spot?.content, hook: entry(sign, {
          tool: 'claude',
          event,
          matcher,
          kind: hook.type,
          command: hook.command,
          args: hook.args,
          source,
          place,
          enabled: true,
          trust: null,
          secret: hook,
          owner,
          guard: own?.guarded ? strayGuard(hook, isUser, owner) : undefined,
          spot,
          isUser
        }) }]
      })
      result.found = true
      if (typeof settings.disableAllHooks === 'boolean') switches.set(source + (place ?? ''), settings.disableAllHooks)
      found.push(...hooks)
    } catch (e) {
      if (missing(e)) continue
      result.found = true
      result.unreadable.push({ source, place })
    }
  }
  result.off = switches.get('user') === true
  result.offIn = places.map((p) => p.id).filter((id) => (switches.get('local' + id) ?? switches.get('project' + id)) === true)
  result.hooks = found.map(({ off, hook }) => ({ ...hook, enabled: !off() }))
  result.contents = found.map(({ content }) => content)
  return result
}

const codexFolder = (env = process.env, home = homedir()) => env.CODEX_HOME || join(home, '.codex')
const codexKinds = { mcpTool: 'mcp_tool' }
const codexSources = {
  user: 'user',
  project: 'project',
  plugin: 'plugin'
}
/** Codex skips a hook file it cannot use and only warns about it. */
const skipped = /failed to (?:read|parse|inspect|normalize)\b[^:]*\bhooks?\b|is not a file|invalid matcher/i
/** Then no hook of that file runs. A wrong matcher only costs its own entry. */
const dropped = /failed to (?:read|parse) hooks config/i
/**
 * Codex itself says which hooks exist and which of them it allows to run. It answers for each folder
 * on its own. The answer for `codexDir`, outside the projects, tells what counts for the user.
 */
export function codexHooks(entries, places, sign, codexDir, own) {
  const seen = new Set()
  const result = { tool: 'codex', off: false, skipped: false, offIn: [], unreadable: [], hooks: [], contents: [], found: true }
  if (!Array.isArray(entries)) throw Error('format')
  // The innermost folder counts when one connected folder lies in another.
  const nested = [...places].sort((a, b) => b.folder.length - a.folder.length)
  const placeOf = (path) =>
    nested.find((p) => {
      const inside = relative(p.folder, path)
      return !/^\.\.(?:[\\/]|$)/.test(inside) && !isAbsolute(inside)
    })?.id ?? null
  const plainPath = (path) => path.replaceAll('\\', '/').toLowerCase()
  // The user's own folder can lie in a connected one.
  const isUser = (text) => !!codexDir && plainPath(text).includes(plainPath(codexDir) + '/')
  const placeIn = (text) =>
    isUser(text) ? null : (nested.find((p) => plainPath(text).includes(plainPath(p.folder) + '/.codex/'))?.id ?? null)
  // For a broken file Codex names the folder it was asked about. Only the message says which file it is.
  const placeOfError = ({ path, message }) => {
    const text = String(message ?? '')
    return placeIn(text) ?? (/\.toml|\.json/i.test(text) || !path ? null : placeOf(String(path)))
  }
  const unreadable = (place) => {
    if (!result.unreadable.some((u) => u.place === place))
      result.unreadable.push({ source: place ? 'project' : 'user', place })
  }
  for (const { hooks, errors, warnings } of entries) {
    if (!Array.isArray(hooks) || !Array.isArray(errors)) throw Error('format')
    for (const error of errors) unreadable(placeOfError(error))
    for (const warning of Array.isArray(warnings) ? warnings.map(String) : [])
      if (skipped.test(warning)) {
        unreadable(placeIn(warning))
        if (dropped.test(warning) && !placeIn(warning)) result.skipped = true
      }
    for (const h of hooks) {
      const key = String(h.key).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const source = codexSources[h.source] ?? 'managed'
      const kind = codexKinds[h.handlerType] ?? h.handlerType
      const [, group, at] = /hooks\.json:\w+:(\d+):(\d+)$/.exec(key) ?? []
      // An entry in config.toml counts as the user's too. Only its key tells that it is not in the hook file.
      const isOwn = source === 'user' && !!group
      const owner = own && (isOwn ? own.ownerOf('codex', eventName(h.eventName), Number(group), Number(at), h.command) : null)
      if (owner?.note) continue
      const spot = own?.foreign ? (isOwn && own.entryAt('codex', eventName(h.eventName), Number(group), Number(at), h.command)) || null : undefined
      result.contents.push(spot?.content)
      result.hooks.push(
        entry(sign, {
          tool: 'codex',
          event: h.eventName,
          matcher: h.matcher,
          kind,
          command: h.command,
          source,
          place: source === 'project' ? placeOf(h.sourcePath) : null,
          enabled: h.enabled !== false,
          trust: ['managed', 'trusted', 'untrusted', 'modified'].includes(h.trustStatus) ? h.trustStatus : null,
          secret: [h.command, h.server, h.tool],
          owner,
          guard: own?.guarded ? strayGuard(h, isOwn, owner) : undefined,
          spot,
          isUser: isOwn
        })
      )
    }
  }
  // Where hooks are switched off, Codex lists nothing and says nothing about it.
  const answerFor = (folder) => entries.find((e) => typeof e.cwd === 'string' && sameFolder(e.cwd, folder))
  const lists = (answer) => answer.hooks.some((h) => h.source === 'user')
  const general = codexDir ? answerFor(codexDir) : undefined
  if (general && lists(general))
    result.offIn = places
      .filter((p) => {
        const answer = answerFor(p.folder)
        // With an error no chat starts there. A file that could not be read says nothing about the project.
        return answer && !lists(answer) && !answer.errors.length && !(answer.warnings ?? []).some((w) => dropped.test(String(w)))
      })
      .map((p) => p.id)
  else if (own?.runsIn('codex')) {
    // Own entries in the file give it away.
    if (!general) unreadable(null)
    result.off = !result.unreadable.some((u) => !u.place)
  }
  return result
}

export async function listCodex(places, signal, connect = connectCodex) {
  const client = await connect(places[0]?.folder ?? homedir(), undefined, undefined, undefined, signal)
  try {
    return await client.hooks([codexFolder(), ...places.map((p) => p.folder)])
  } finally {
    client.close()
  }
}

const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const clock = (hour, minute) =>
  Number.isInteger(hour) && Number.isInteger(minute) && hour >= 0 && hour < 24 && minute >= 0 && minute < 60
    ? String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
    : null
const daily = (days, time) => {
  const list = [...new Set(days)].sort((a, b) => a - b)
  if (!time || !list.length) return { every: 'other' }
  return list.length === 7 ? { every: 'day', time } : { every: 'week', days: list, time }
}
const all = [0, 1, 2, 3, 4, 5, 6]

export function rruleCadence(rule) {
  const fields = Object.fromEntries(
    String(rule)
      .replace(/^RRULE:/i, '')
      .split(';')
      .filter(Boolean)
      .map((part) => part.toUpperCase().split('='))
  )
  const { FREQ, INTERVAL = '1', BYDAY, BYHOUR, BYMINUTE = '0', BYSECOND, WKST, ...rest } = fields
  if (Object.keys(rest).length) return { every: 'other' }
  const days = BYDAY ? BYDAY.split(',').map((d) => weekdays.indexOf(d)) : null
  if (days?.includes(-1)) return { every: 'other' }
  if (FREQ === 'HOURLY' && !BYHOUR && !days && /^[1-9]\d?$/.test(INTERVAL))
    return INTERVAL === '24' ? { every: 'other' } : { every: 'hours', hours: Number(INTERVAL) }
  const time = /^\d+$/.test(BYHOUR ?? '') && /^\d+$/.test(BYMINUTE) ? clock(Number(BYHOUR), Number(BYMINUTE)) : null
  if (INTERVAL !== '1') return { every: 'other' }
  if (FREQ === 'DAILY') return daily(days ?? all, time)
  return FREQ === 'WEEKLY' && days ? daily(days, time) : { every: 'other' }
}

export function cronCadence(cron) {
  const [minute, hour, day, month, week, ...rest] = String(cron).trim().split(/\s+/)
  if (rest.length || week === undefined || day !== '*' || month !== '*') return { every: 'other' }
  if (/^\d+$/.test(minute) && week === '*') {
    if (hour === '*') return { every: 'hours', hours: 1 }
    const step = /^\*\/([1-9]\d?)$/.exec(hour)
    if (step && 24 % Number(step[1]) === 0) return { every: 'hours', hours: Number(step[1]) }
  }
  const time = /^\d+$/.test(minute) && /^\d+$/.test(hour) ? clock(Number(hour), Number(minute)) : null
  if (week === '*') return daily(all, time)
  const days = week.split(',').flatMap((part) => {
    const range = /^([0-7])(?:-([0-7]))?$/.exec(part)
    if (!range) return [-1]
    const [from, to] = [Number(range[1]), Number(range[2] ?? range[1])]
    return from > to ? [-1] : Array.from({ length: to - from + 1 }, (_, i) => (from + i) % 7)
  })
  return days.includes(-1) ? { every: 'other' } : daily(days, time)
}

/** Next local start of a daily or weekly schedule. Both apps shift the real start by a few minutes. */
export function nextStart(cadence, now = new Date()) {
  if (!['day', 'week'].includes(cadence.every)) return null
  const [hour, minute] = cadence.time.split(':').map(Number)
  for (let i = 0; i < 8; i++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, hour, minute)
    if (at > now && (cadence.every === 'day' || cadence.days.includes(at.getDay()))) return at.toISOString()
  }
  return null
}

/** An escaped quote does not close a text in double quotes. */
const ends = (line, closing) => (closing === '"""' ? line.replace(/\\./g, '') : line).includes(closing)

/** Top-level strings of a TOML file. Other values and long texts are skipped, not interpreted. */
export function tomlStrings(text, keys) {
  const result = {}
  let closing
  for (const line of text.split(/\r?\n/)) {
    if (closing) {
      if (ends(line, closing)) closing = undefined
      continue
    }
    if (/^\s*\[/.test(line)) break
    const pair = /^\s*([\w-]+)\s*=\s*(.*)$/.exec(line)
    if (!pair) continue
    const long = /^("""|''')/.exec(pair[2])
    if (long) {
      if (!ends(pair[2].slice(3), long[1])) closing = long[1]
      continue
    }
    if (!keys.includes(pair[1])) continue
    if (Object.hasOwn(result, pair[1])) throw Error('format')
    const value = /^(?:("(?:[^"\\]|\\.)*")|'([^']*)')\s*(?:#.*)?$/.exec(pair[2])
    if (!value) throw Error('format')
    result[pair[1]] = value[1] ? JSON.parse(value[1]) : value[2]
  }
  return result
}

const time = (value) => {
  const ms = typeof value === 'number' ? (value < 1e11 ? value * 1000 : value) : Date.parse(value ?? '')
  // Four-digit years only. A value in another unit is no time.
  return ms > 0 && ms < 253402300800000 ? new Date(ms).toISOString() : null
}

async function codexTimes(codexDir) {
  const result = new Map()
  for (const name of ['codex.db', 'codex-dev.db']) {
    const file = join(codexDir, 'sqlite', name)
    if (!existsSync(file)) continue
    try {
      // Without a write-ahead log an immutable read leaves no file next to the database.
      const url = pathToFileURL(file)
      if (!existsSync(file + '-wal') || !existsSync(file + '-shm')) url.searchParams.set('immutable', '1')
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(url, { readOnly: true })
      try {
        for (const row of db.prepare('SELECT id, next_run_at AS next, last_run_at AS last FROM automations').all())
          result.set(row.id, { next: time(row.next), last: time(row.last) })
      } finally {
        db.close()
      }
    } catch {
      // Without the database the schedule is still known. Only its times are missing.
    }
  }
  return result
}

async function codexSchedules(codexDir, sign) {
  const root = join(codexDir, 'automations')
  const result = { tool: 'codex', unreadable: 0, items: [] }
  const folders = await readdir(root, { withFileTypes: true }).catch((e) => {
    if (missing(e)) return []
    result.unreadable++
    return []
  })
  if (!folders.length) return result
  const times = await codexTimes(codexDir)
  for (const folder of folders) {
    if (!folder.isDirectory()) continue
    try {
      const text = await readText(join(root, folder.name, 'automation.toml'))
      const { id = folder.name, name, status, rrule, kind } = tomlStrings(text, ['id', 'name', 'status', 'rrule', 'kind'])
      if (!name || !status || !rrule) throw Error('format')
      if (status === 'DELETED') continue
      const at = times.get(id)
      const enabled = status === 'ACTIVE'
      result.items.push({
        id: sign(['codex-schedule', id]),
        tool: 'codex',
        name: clean(name) || 'Codex',
        cadence: rruleCadence(rrule),
        chat: kind === 'heartbeat' ? 'same' : 'new',
        enabled,
        next: enabled ? (at?.next ?? null) : null,
        last: at?.last ?? null
      })
    } catch (e) {
      if (!missing(e)) result.unreadable++
    }
  }
  return result
}

async function claudeSchedules(roots, sign, now) {
  const result = { tool: 'claude', unreadable: 0, items: [] }
  const list = async (dir) =>
    (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => join(dir, d.name))
  // One file per account and organization. Only the one in use last belongs to the running app.
  let newest
  for (const root of roots)
    for (const account of await list(join(root, 'claude-code-sessions')))
      for (const org of await list(account)) {
        const file = join(org, 'scheduled-tasks.json')
        const info = await stat(file).catch(() => null)
        if (info?.isFile() && !(newest?.at >= info.mtimeMs)) newest = { file, at: info.mtimeMs }
      }
  if (!newest) return result
  try {
    const { scheduledTasks } = JSON.parse(await readText(newest.file))
    if (!Array.isArray(scheduledTasks)) throw Error('format')
    result.items = scheduledTasks.flatMap((task) => {
      if (typeof task?.id !== 'string' || typeof task.enabled !== 'boolean') throw Error('format')
      const once = task.cronExpression ? null : time(task.fireAt)
      if (!task.cronExpression && (!once || Date.parse(once) < now.getTime())) return []
      const cadence = once ? { every: 'once', at: once } : cronCadence(task.cronExpression)
      return [
        {
          id: sign(['claude-schedule', task.id]),
          tool: 'claude',
          name: clean(task.id) || 'Claude',
          cadence,
          chat: 'new',
          enabled: task.enabled,
          next: task.enabled ? (once ?? nextStart(cadence, now)) : null,
          last: time(task.lastRunAt)
        }
      ]
    })
  } catch {
    result.items = []
    result.unreadable = 1
  }
  return result
}

function claudeRoots(env) {
  const roots = env.APPDATA ? [join(env.APPDATA, 'Claude')] : []
  return { roots, profiles: env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Claude-Data') : null }
}

/** The same entry can stand in one file twice. */
const unique = (items) => [...new Map(items.map((item) => [item.id, item])).values()].slice(0, maxItems)

/**
 * Entries of all user files with what they stand for: id → { tool, content }. An id that stands for several
 * is not clear: Codex names two entries the same that differ only in their time limit. Both are marked.
 */
function clearIds(tools) {
  const result = new Map()
  const count = new Map()
  for (const { hooks } of tools) for (const { id } of hooks) count.set(id, (count.get(id) ?? 0) + 1)
  for (const { tool, hooks, contents = [] } of tools)
    hooks.forEach((h, i) => {
      if (count.get(h.id) > 1 && [null, 'shared'].includes(h.fixed)) h.fixed = 'twice'
      result.set(h.id, h.fixed === null && !h.hook && contents[i] ? { tool, content: contents[i] } : null)
    })
  return result
}

/** Everything Pinbase shows. `sign` turns local details into an id that reveals nothing about them. */
export async function readHooks({
  places,
  sign,
  codex = listCodex,
  home = homedir(),
  env = process.env,
  now = new Date(),
  own
}) {
  const codexDir = codexFolder(env, home)
  const claude = await readClaude({ home, claudeDir: env.CLAUDE_CONFIG_DIR, places, sign, own })
  const tools = claude.found ? [claude] : []
  if (existsSync(codexDir)) {
    tools.push(
      await codex(places)
        .then((entries) => codexHooks(entries, places, sign, codexDir, own))
        .catch(() => ({ tool: 'codex', off: false, skipped: false, offIn: [], unreadable: [{ source: 'user', place: null }], hooks: [] }))
    )
  }
  if (own?.foreign) own.list?.(clearIds(tools))
  const { roots, profiles } = claudeRoots(env)
  if (profiles)
    for (const dir of await readdir(profiles, { withFileTypes: true }).catch(() => []))
      if (dir.isDirectory()) roots.push(join(profiles, dir.name))
  const schedules = [await codexSchedules(codexDir, sign), await claudeSchedules(roots, sign, now)]
  return {
    tools: tools.map(({ tool, off, skipped, offIn, unreadable }) => ({
      tool,
      off,
      ...(own?.guarded ? { skipped, offIn } : {}),
      unreadable,
      schedulesUnreadable: schedules.find((s) => s.tool === tool)?.unreadable > 0
    })),
    hooks: unique(tools.flatMap((t) => t.hooks)),
    schedules: unique(schedules.flatMap((s) => s.items)),
    ...(own ? { managed: own.managed } : {}),
    ...(own?.foreign ? { foreign: true, kept: own.kept } : {})
  }
}

/** Changes when a file changes that Codex reads hooks from. Saves starting Codex on every round. */
function codexStamp(places, env, home) {
  const dirs = [codexFolder(env, home), ...places.map((p) => join(p.folder, '.codex'))]
  return dirs
    .flatMap((dir) => ['hooks.json', 'config.toml'].map((name) => join(dir, name)))
    .map((file) => {
      try {
        const { mtimeMs, size } = statSync(file)
        return mtimeMs + ':' + size
      } catch {
        return '-'
      }
    })
    .join()
}

const readEvery = 60_000
const sendEvery = 3 * 60_000
const codexEvery = 15 * 60_000
const codexRetry = 5 * 60_000

/** Tells one pairing from another without storing its credential. */
const pairingOf = (token) => createHash('sha256').update('pinbase-hooks:' + token).digest('hex')

/**
 * Both switches live on this computer: `show` lets Pinbase see the hooks, `accept` lets it send
 * orders for them. While `show` is off nothing is read. Every heartbeat carries their state, and
 * the server drops the last list as soon as it is off.
 */
export function hookView(config, file, token, notify, overrides = {}) {
  const io = { read: readHooks, list: listCodex, fetch, now: Date.now, env: process.env, home: homedir(), ...overrides }
  const pairing = pairingOf(token)
  let show = false
  let accept = false
  /** The saved switches were read. Until then nobody is told that they are off, and nothing is saved. */
  let known = false
  /**
   * "That wasn't me" was chosen, and Pinbase has not heard yet that this computer takes no orders.
   * It hears that first, which ends all orders open at the click, even if accepting is on again.
   */
  let refused = false
  /** The server knows orders and takes the report fields that belong to them. */
  let supported = false
  /** It also knows protection hooks and runs. */
  let guarded = false
  /** And hooks that do not come from Pinbase, adopted and kept ones. */
  let foreign = false
  // Never leaves this computer. Without it nobody can test guesses about a command against its id.
  let key = randomBytes(32).toString('hex')
  let current
  let closed = false
  let running
  let readAt = 0
  let sentAt = 0
  let sentHash = ''
  let codex
  /** "That wasn't me" switched off, but that is not saved yet. */
  let unsaved = false
  let turned = 0
  let saving = Promise.resolve()
  const runs = runsDir(io.home)
  let tended = -Infinity
  /** Pinbase no longer knows this computer. */
  let unpaired = false
  let journal = Promise.resolve()
  /** One after another, so that nothing creates the folder again after it was deleted */
  const inJournal = (work) => (journal = journal.then(work).catch(() => {}))
  /** The journal exists only while the hooks are shown: nothing is collected that nobody sees. */
  async function tend() {
    if (!known || unpaired || io.now() - tended < readEvery) return
    tended = io.now()
    await inJournal(() => (show ? openRuns(runs, io.now()) : dropRuns(runs)))
  }
  /** One after another, each with the switches as they are then. The last one always wins. */
  const save = () => {
    const next = saving.then(async () => {
      if (!(await read())) throw Error('locked')
      await atomic(file, JSON.stringify({ pairing, key, show, accept, refused }))
    })
    saving = next.catch(() => {})
    return next
  }
  const sign = (value) => createHmac('sha256', key).update(JSON.stringify(value)).digest('hex').slice(0, 32)
  const display = () => notify({ type: 'hooks', show, accept })
  /** True once the switches are known. A file that is only in use is read again later. */
  async function read() {
    if (known) return true
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (e) {
      if (e.code !== 'ENOENT') return known
    }
    if (known) return true
    known = true
    try {
      const saved = JSON.parse(text)
      // Every new pairing needs its own yes. It may belong to another account.
      if (saved.pairing === pairing && /^[a-f0-9]{64}$/.test(saved.key)) {
        key = saved.key
        show = saved.show === true
        accept = show && saved.accept === true && !refused
        refused ||= saved.refused === true
      }
    } catch {}
    return true
  }
  const post = async (message, signal) => {
    const response = await io.fetch(computerUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ device: config.anchor, desktop: 'windows', tool: 'codex', machine: hostname(), ...message })
    })
    if (!response.ok) throw Object.assign(Error('offline'), { status: response.status })
    return (await response.json()).accepted === true
  }
  const codexEntries = async (places, signal) => {
    const stamp = codexStamp(places, io.env, io.home)
    if (codex?.stamp !== stamp || io.now() - codex.at >= (codex.error ? codexRetry : codexEvery)) {
      const at = io.now()
      try {
        codex = { stamp, at, entries: await io.list(places, signal) }
      } catch (error) {
        if (signal.aborted) throw error
        // A Codex that cannot answer is not started again every minute.
        codex = { stamp, at, error }
      }
    }
    if (codex.error) throw codex.error
    return codex.entries
  }
  async function round(signal) {
    await tend()
    if (!show || signal.aborted || io.now() - readAt < readEvery) return
    const places = config.places.filter((p) => existsSync(p.folder))
    // An older server refuses a report with fields it does not know.
    const own = supported ? { ...(await orders.view(guarded, foreign)), guarded, foreign, list: orders.list } : undefined
    const manage = accept && !refused
    const read = await io.read({
      places,
      sign,
      codex: (list) => codexEntries(list, signal),
      env: io.env,
      home: io.home,
      own
    })
    const report = own ? { ...read, manage } : read
    if (own?.guarded) {
      const seen = await inJournal(() => show && readRuns(runs, own.managed.map((m) => m.hook), read.schedules, io.now()))
      Object.assign(report, { guards: version, runs: seen?.runs ?? [], runsCut: seen?.cut ?? false })
    }
    if (!show || signal.aborted) return
    readAt = io.now()
    // Runs that let everything pass wait for the regular report. A stop or an error goes out at once.
    const urgent = { ...report, runs: report.runs?.filter((r) => ['stopped', 'error'].includes(r.result)) }
    const hash = createHash('sha256').update(JSON.stringify(urgent)).digest('hex')
    if (hash === sentHash && readAt - sentAt < sendEvery) return
    const accepted = await post({ hooksReport: report }, signal).catch((e) => {
      // Without an answer Pinbase still shows the old list. The next heartbeat sends this one again.
      if (!(e.status < 500)) readAt = 0
      throw e
    })
    if (!accepted) throw Error('refused')
    sentHash = hash
    sentAt = readAt
    // The switch was turned while this list was on its way.
    if (own && manage !== (accept && !refused)) readAt = 0
  }
  async function set(wanted) {
    if (!known && !(await read())) throw Error('locked')
    const before = [show, accept]
    const turn = ++turned
    show = wanted?.show === true
    accept = show && wanted.accept === true
    readAt = 0
    sentHash = ''
    if (!show) current?.abort()
    try {
      await save()
      unsaved = false
      tended = -Infinity
      await tend()
    } catch (e) {
      if (turn === turned) [show, accept] = before
      // What is not saved must not look as if it were.
      if (!unsaved) display()
      throw e
    } finally {
      if (!accept) void orders.sync([], false)
    }
    display()
  }
  /** Stays off even if that cannot be saved. Then it is tried again with every heartbeat. */
  async function refuse() {
    turned++
    accept = false
    refused = true
    readAt = 0
    sentHash = ''
    void orders.sync([], false)
    await store(true)
  }
  async function store(first) {
    try {
      await save()
      unsaved = false
      display()
    } catch {
      unsaved = true
      if (first) notify({ type: 'refuseError' })
    }
  }
  async function sync() {
    if (running || closed) return
    current = new AbortController()
    // The next heartbeat tries again.
    running = round(current.signal).catch(() => {})
    await running
    running = undefined
  }
  const orders = hookOrders(notify, {
    env: io.env,
    home: io.home,
    file: join(dirname(file), 'own-hooks.json'),
    pairing,
    shorten,
    describe,
    sign,
    kept: io.kept ?? keptHooks({ file: join(dirname(file), 'kept-hooks.json'), now: io.now }),
    now: io.now,
    lang: io.lang,
    places: () => config.places,
    accept: () => accept,
    refuse,
    post: (hookOrder) => post({ hookOrder }),
    async refresh() {
      // A reading that is under way may have seen the files before the change.
      while (running) await running
      readAt = 0
      sentHash = ''
      await sync()
    }
  })
  return {
    display,
    /** Undefined while the saved switches cannot be read */
    get show() {
      return known ? show : undefined
    },
    /** What the next heartbeat says. Undefined like `show`. */
    get accept() {
      return known ? accept && !refused : undefined
    },
    /** Before each heartbeat: reads the switches if that was not possible yet. */
    async ready() {
      if (!known && (await read())) display()
      await tend()
      void orders.tend()
    },
    /** A hook file is being changed. The app must not quit now. */
    get busy() {
      return orders.busy
    },
    async load() {
      await read()
      await orders.load()
      if (known) display()
      await tend()
    },
    set,
    /**
     * Orders of a heartbeat, undefined from an older server. `said`: it told that orders are welcome.
     * `guards`: the server knows protection hooks and runs. `others`: it also knows adopted and kept hooks.
     */
    offer(list, said, guards, others) {
      if (unsaved && !accept) void store(false)
      supported = Array.isArray(list)
      guarded = supported && guards === true
      foreign = guarded && others === true
      if (!supported) return
      // A heartbeat from before the click may still bring the orders of then.
      void orders.sync(list, said && !refused)
      if (said || !refused) return
      refused = false
      readAt = 0
      if (!unsaved) void save().catch(() => {})
    },
    /** The app has handed a message of "Let me know" to Windows. */
    noticed({ tool, moment }) {
      const id = orders.noticed(tool)
      if (id && ['permission', 'done'].includes(moment)) void inJournal(() => show && addRun(runs, { id, tool, moment, result: 'done', at: io.now() }))
    },
    /** Answers from a dialog, and clicks on kept hooks */
    answer: (message) => orders.handle(message),
    /** The computer was disconnected: hooks that stay behind must not go on noting runs nobody sees. */
    disconnected() {
      unpaired = true
      return inJournal(() => dropRuns(runs))
    },
    /** Ends a reading that is under way, so that quitting never waits for Codex. */
    close() {
      closed = true
      orders.close()
      current?.abort()
    },
    sync
  }
}
