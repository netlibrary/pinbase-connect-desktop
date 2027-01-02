import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { formerName, hookFile, memoryUrl, serverName, serverNames } from './pinbase.mjs'
import { commit, edit, groupsOf, hooksOf, insert, member, readJsonTarget, readTarget, scan } from './hook-file.mjs'
import { grantStore, revoke, signIn } from './claude-access.mjs'
import { checkProject, connection, waitOption } from './pinbase-claude-link.mjs'

const events = ['SessionStart', 'UserPromptSubmit', 'PostToolUse']
const modules = ['pinbase-claude-link.mjs', 'claude-access.mjs', 'pinbase.mjs', 'mcp-bridge.mjs']
/** Digests of the copies made by 1.11.0. Its setup did not note them down. */
const released = {
  'pinbase-claude-link.mjs': '2d4a1909dca5666ddf719463f24e9b1087afb4e9bdda1bdb93a72804c79fdc4a',
  'claude-access.mjs': '2141ef0d84ae8d674f696ebcb61a968b4aa9a3acfe29ba21f5f5cc9a48eb5b34',
  'pinbase.mjs': '9a07bd6b73845629ebc7fd9fc0f35f5bff555a33a65a81a22aaa34c9607dac0b',
  'mcp-bridge.mjs': 'aac213ba4b4fb135376e227890faaeb9ceff9547f22327ab78406792dc97abbe'
}
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const digest = value => createHash('sha256').update(value).digest('hex')
const missing = e => { if (e.code !== 'ENOENT') throw e }
const linked = row => hookFile.test([row?.command, ...(Array.isArray(row?.args) ? row.args : [])].join(' '))
const usesPinbase = servers => object(servers) && Object.entries(servers).some(([name, row]) =>
  serverNames.includes(name.toLowerCase()) || linked(row) ||
  (typeof row?.url === 'string' && row.url.split(/[?#]/)[0].replace(/\/+$/, '') === memoryUrl))
const parse = text => {
  try { const data = JSON.parse(text); if (object(data)) return data } catch { /* refuse to edit */ }
  throw Error('damaged')
}

function command(info, dir, ...mode) {
  return { command: info.node, args: [join(dir, modules[0]), ...mode] }
}

/** The folder with the setups of Claude Code, each in one of its own */
export const claudeSetups = root => join(root, 'claude-code')

/** The entries that report a chat to Pinbase, as [event, group] */
const reporting = (info, dir) => events.map(event => [event, { hooks: [{ type: 'command', ...command(info, dir, '--hook'), timeout: 15,
  ...(event === 'PostToolUse' ? { async: true } : {}) }] }])
/**
 * The entries that wait beside an open chat and wake it when Pinbase calls: from its opening on and again after every
 * input. An earlier setup gets them with an update, see refresh.
 */
const waiting = (info, dir) => ['SessionStart', 'UserPromptSubmit'].map(event => [event, { hooks: [{ type: 'command',
  ...command(info, dir, '--hook', waitOption), asyncRewake: true, timeout: 604800 }] }])

// Keep every unrelated setting byte-for-byte, including entries edited since setup.
function serverPlan(text, desired, remove) {
  const data = parse(text)
  const servers = Object.hasOwn(data, 'mcpServers') ? data.mcpServers : {}
  if (!object(servers)) throw Error('damaged')
  const root = scan(text)
  const section = member(root, 'mcpServers')
  if (!remove) {
    if (usesPinbase(servers) || Object.values(data.projects ?? {}).some(project => usesPinbase(project?.mcpServers)))
      throw Error('conflict')
    return section ? insert(text, section, serverName, desired) : insert(text, root, 'mcpServers', { [serverName]: desired })
  }
  const name = [serverName, formerName].find(key => section && member(section, key) && same(servers[key], desired))
  if (!name) return text
  const i = section.items.findIndex(p => p.key === name)
  const { start, end } = section.items[i]
  const left = section.items[i - 1], right = section.items[i + 1]
  const next = text.slice(0, left?.end ?? start) + text.slice(!left && right ? right.start : end)
  delete servers[name]
  if (!same(parse(next), data)) throw Error('changed')
  return next
}

/** Gives the entry of an earlier version its present name. Any other entry stays, also one that has this name already. */
function renamed(text, desired) {
  const data = parse(text), servers = data.mcpServers
  if (!object(servers) || Object.hasOwn(servers, serverName) || !same(servers[formerName], desired)) return text
  const section = member(scan(text), 'mcpServers')
  member(section, formerName)
  const { start, value } = section.items.find(p => p.key === formerName)
  const next = text.slice(0, start) + text.slice(start, value.start).replace(/^"(?:[^"\\]|\\.)*"/, JSON.stringify(serverName)) + text.slice(value.start)
  servers[serverName] = servers[formerName]
  delete servers[formerName]
  if (!same(parse(next), data)) throw Error('changed')
  return next
}

/** Where an entry of this setup stands, or -1 if the user has changed, doubled or removed it */
function placeOf(hooks, [event, group]) {
  const matches = groupsOf(hooks, event).flatMap((g, i) => same(g, group) ? [i] : [])
  return matches.length === 1 ? matches[0] : -1
}

/** Adds the entries of this setup or takes them out again. found: those it has found and removed */
function hooksPlan(target, entries, remove) {
  const data = parse(target.text)
  if (!remove && (data.disableAllHooks || data.allowManagedHooksOnly)) throw Error('disabled')
  const node = member(scan(target.text), 'hooks')
  for (const event of events) {
    if (node) member(node, event)
    if (!remove && groupsOf(target.hooks, event).some(g => g.hooks.some(linked))) throw Error('conflict')
  }
  let text = target.text
  const found = []
  for (const entry of entries) {
    const [event, group] = entry
    if (!remove) {
      text = edit(text, event, null, group, 'claude')
      continue
    }
    const at = placeOf(hooksOf(text, 'claude').hooks, entry)
    if (at < 0) continue
    text = edit(text, event, at, null, 'claude')
    found.push(entry)
  }
  return { text, found }
}

/** The settings with the waiting entries. Undefined if the reporting ones are not all there any more: then the user wants none of them. */
function withWaiting(target, info, dir) {
  if (!reporting(info, dir).every(entry => placeOf(target.hooks, entry) >= 0)) return
  let { text } = target
  for (const [event, group] of waiting(info, dir)) {
    const there = groupsOf(target.hooks, event).some(g => g.hooks.some(h => linked(h) && h.args?.includes(waitOption)))
    if (!there) text = edit(text, event, null, group, 'claude')
  }
  return text
}

function profileOf({ home = homedir(), env = process.env } = {}) {
  const settingsDir = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
  const user = join(env.CLAUDE_CONFIG_DIR || home, '.claude.json')
  return { settingsDir, user, profile: digest(JSON.stringify([user, settingsDir])) }
}

const serverOf = (info, dir) => ({ type: 'stdio', ...command(info, dir, '--stdio') })

async function location(path) {
  if (!isAbsolute(path) || relative(path, await realpath(path))) throw Error('damaged')
}

export async function inspect({ root, home = homedir(), env = process.env, node = process.execPath, anchor }) {
  const base = claudeSetups(root)
  const file = join(base, 'setup.json')
  const { settingsDir, user, profile } = profileOf({ home, env })
  await location(root)
  await location(settingsDir)
  await location(base).catch(missing)
  const manifest = await readJsonTarget(file)
  const installed = !!manifest.bytes
  const info = installed ? parse(manifest.text) : { id: randomUUID(), anchor, node, profile }
  if (!uuid(info.id) || !uuid(info.anchor) || !isAbsolute(info.node) || info.profile !== profile ||
      /\$\{|\p{Cc}/u.test(info.node + base)) throw Error('profile')
  const dir = join(base, info.id)
  if (installed) await location(dir).catch(missing)
  const hooks = await readTarget('claude', env, home)
  const mcp = await readJsonTarget(user)
  const nextUser = serverPlan(mcp.text, serverOf(info, dir), installed)
  const reports = reporting(info, dir), entries = [...reports, ...waiting(info, dir)]
  const nextHooks = hooksPlan(hooks, entries, installed)
  const expected = info.waiting ? entries : reports
  const revision = digest(JSON.stringify([manifest.text, hooks.text, mcp.text, profile, anchor, node]))
  const complete = installed && nextUser !== mcp.text && expected.every(entry => nextHooks.found.includes(entry)) &&
    info.anchor === anchor && (await Promise.all([...modules, 'access.bin'].map(name =>
      lstat(join(dir, name)).then(s => s.isFile() && s.nlink === 1, () => false)))).every(Boolean)
  return { info, dir, manifest, installed, complete, revision, changes: [[mcp, nextUser], [hooks, nextHooks.text]] }
}

// Only undo a write that is still exactly ours. No backup copies of other account settings.
async function writeChanges(changes, signal) {
  const undo = []
  try {
    for (const [target, text] of changes) {
      if (target.text === text) continue
      await commit(target, text)
      undo.push(async () => {
        const after = await readJsonTarget(target.file)
        if (after.text !== text || after.bom !== target.bom) throw Error('changed')
        if (target.bytes) await commit(after, target.text)
        else await unlink(target.file)
      })
      signal?.throwIfAborted()
    }
  } catch (e) {
    let restored = !e.written
    for (const rollback of undo.reverse()) await rollback().catch(() => { restored = false })
    if (!restored) throw Error('partial')
    throw e
  }
}

const shipped = name => readFile(new URL('./' + name, import.meta.url), 'utf8')
const later = (a, b) => typeof a === 'string' && a.localeCompare(b, 'en', { numeric: true }) > 0

/**
 * Brings the copies of an earlier version up to date, all of them or none. 'edited' means that one of them is not
 * as Pinbase Desktop left it, 'known' that the user has already been told so. In the settings of Claude Code only the
 * name of our own server changes, and an earlier setup gets the waiting hooks once. If the user removes them, they stay away.
 */
export async function refresh(root, version, where) {
  const base = claudeSetups(root)
  const manifest = await readJsonTarget(join(base, 'setup.json'))
  if (!manifest.bytes) return
  const info = parse(manifest.text)
  const dir = join(base, info.id)
  if (!uuid(info.id)) throw Error('damaged')
  if (later(info.version, version)) return
  await location(base)
  await location(dir)
  const files = {}, changes = []
  // A file follows those it imports.
  for (const name of modules.toReversed()) {
    const text = await shipped(name), next = digest(text)
    const target = await readJsonTarget(join(dir, name)).catch(e => { if (e.message !== 'damaged') throw e })
    const now = target?.bytes && digest(target.bytes)
    const own = [info.files?.[name] ?? released[name] ?? []].flat()
    if (!target || (now ? now !== next && !own.includes(now) : own.length)) {
      if (info.hinted === version) return 'known'
      await commit(manifest, JSON.stringify({ ...info, hinted: version }))
      return 'edited'
    }
    files[name] = now && now !== next ? [now, next] : [next]
    if (now !== next) changes.push([target, text])
  }
  // Noted first: wherever this ends, the next start knows both states as its own.
  const noted = { ...info, version, files }
  const note = JSON.stringify(noted)
  if (note !== manifest.text) await commit(manifest, note)
  // The copies name the server to the agent, so its entry changes first.
  const { user, profile } = profileOf(where)
  let waits
  if (info.profile === profile) {
    const target = await readJsonTarget(user)
    const text = renamed(target.text, serverOf(info, dir))
    if (text !== target.text) changes.unshift([target, text])
    if (!info.waiting) {
      // Only the new copies know how to wait, so the entries come last. Settings that cannot be read do not hold them up.
      const { home = homedir(), env = process.env } = where ?? {}
      const hooks = await readTarget('claude', env, home).catch(() => {})
      waits = hooks && withWaiting(hooks, info, dir)
      if (waits && waits !== hooks.text) changes.push([hooks, waits])
    }
  }
  if (changes.length) await writeChanges(changes)
  if (waits) await commit(await readJsonTarget(manifest.file), JSON.stringify({ ...noted, waiting: true }))
  return changes.length ? 'updated' : undefined
}

async function tidy(dir) {
  // The program files are private copies in a directory created only for this installation.
  for (const name of modules) await unlink(join(dir, name)).catch(missing)
  const sessions = join(dir, 'sessions')
  if (await lstat(sessions).then(s => s.isDirectory() && !s.isSymbolicLink(), missing)) {
    await location(sessions)
    for (const name of await readdir(sessions))
      if (/^[a-f0-9]{64}\.(?:json|wait|wake)$/.test(name)) await unlink(join(sessions, name)).catch(missing)
    await rmdir(sessions).catch(e => { if (!['ENOENT', 'ENOTEMPTY'].includes(e.code)) throw e })
  }
  await rmdir(dir).catch(e => { if (!['ENOENT', 'ENOTEMPTY'].includes(e.code)) throw e })
}

export async function install(options, revision, open, signal, deps = {}) {
  const { fetcher = fetch, login = signIn, store = grantStore } = deps
  const plan = await inspect(options)
  if (plan.installed) {
    if (!plan.complete) throw Error('partial')
    return 'installed'
  }
  if (plan.revision !== revision) throw Error('changed')
  const grant = await login(open, signal, fetcher)
  const vault = store(plan.dir, deps)
  let made, saved, registered
  try {
    signal.throwIfAborted()
    // Verify read-only access. No session is created and no folder names are sent by this check.
    const { call } = connection(async () => grant.access, fetcher)
    await call()
    const projects = [...new Set(options.projects)]
    if (projects.length) {
      let ok = false
      for (const id of projects) {
        signal.throwIfAborted()
        try { await checkProject(call, id); ok = true; break }
        catch (e) { if (e.message !== 'project') throw e }
      }
      if (!ok) throw Error('project')
    }
    if ((await inspect(options)).revision !== revision) throw Error('changed')
    signal.throwIfAborted()
    await mkdir(dirname(plan.dir), { recursive: true })
    await location(dirname(plan.dir))
    await mkdir(plan.dir)
    made = true
    for (const file of modules)
      await copyFile(new URL('./' + file, import.meta.url), join(plan.dir, file), constants.COPYFILE_EXCL)
    const files = Object.fromEntries(await Promise.all(modules.map(async name => [name, [digest(await shipped(name))]])))
    await commit(plan.manifest, JSON.stringify({ ...plan.info, version: deps.version, files, waiting: true }))
    registered = true
    await vault.install({ ...plan.info, grant })
    saved = true
    signal.throwIfAborted()
    await writeChanges(plan.changes, signal)
    return 'installed'
  } catch (e) {
    let revoked = true
    if (saved) revoked = await vault.remove(plan.info.id).catch(() => false)
    else await revoke(grant, fetcher).catch(() => { revoked = false })
    if (e.message !== 'partial') {
      if (registered) await unlink(plan.manifest.file).catch(missing)
      if (made) await tidy(plan.dir)
    }
    if (!revoked) throw Error('revoke')
    throw e
  }
}

export async function remove(options, revision, deps = {}) {
  const plan = await inspect(options)
  if (!plan.installed) return 'removed'
  if (plan.revision !== revision) throw Error('changed')
  await writeChanges(plan.changes)
  const vault = (deps.store ?? grantStore)(plan.dir, deps)
  const revoked = await vault.remove(plan.info.id).catch(e => { missing(e); return false })
  await unlink(plan.manifest.file)
  await tidy(plan.dir)
  return !revoked ? 'revoke' : plan.complete ? 'removed' : 'retained'
}

const reasons = new Set(['missing', 'damaged', 'changed', 'conflict', 'disabled', 'profile', 'busy', 'timeout',
  'denied', 'cancelled', 'expired', 'partial', 'network', 'login', 'project', 'revoke'])

// Only the local dialog can accept its last review. The device channel has no install action.
// deps.version is the version of Pinbase Desktop.
export function claudeSetup(root, notify, ready, deps = {}) {
  let config, review, pending, reopen = false
  let updating
  const copies = () => refresh(root, deps.version, deps.profile).catch(() => {})
  const show = (state, extra = {}) => notify({ type: 'claudeSetup', state, ...extra })
  const cancel = () => { review = undefined; reopen = false; pending?.abort() }
  const current = () => ({ root, anchor: config?.anchor, ...deps.profile, projects: [...new Set(
    (config?.places ?? []).filter(p => ['read', 'edit'].includes(config.claude?.[p.id])).map(p => p.projectId))] })
  const setup = {
    pair(value) { cancel(); config = value },
    cancel,
    /** Runs once at the start of the app, see refresh. */
    async update() {
      updating = copies()
      if (await updating === 'edited') notify({ type: 'claudeEdited' })
    },
    async handle(step) {
      if (step === 'cancel') return cancel()
      if (pending) {
        if (step === 'inspect' && pending.signal.aborted) reopen = true
        return
      }
      const offered = review
      review = undefined
      pending = new AbortController()
      const { signal } = pending
      try {
        const options = current()
        if (step === 'inspect') {
          // A copy may have been in use at the start.
          await updating
          const edited = await copies()
          const plan = await inspect(options)
          if (signal.aborted) return
          if (!plan.installed && !ready()) return show('missing')
          review = { revision: plan.revision, remove: plan.installed, projects: options.projects }
          return show(plan.installed ? (!plan.complete ? 'incomplete' : ['edited', 'known'].includes(edited) ? 'outdated' : 'managed') : 'preview',
            { folders: options.projects.length > 0 })
        }
        if (!offered || step !== (offered.remove ? 'remove' : 'install') ||
            !same(offered.projects, options.projects)) return show('changed')
        if (offered.remove) return show(await remove(options, offered.revision, deps))
        if (!ready()) return show('missing')
        const open = url => {
          signal.throwIfAborted()
          notify({ type: 'claudeBrowser', url })
        }
        const result = await install(options, offered.revision, open, signal, deps)
        show(result, { folders: options.projects.length > 0 })
      } catch (e) {
        if (['revoke', 'partial'].includes(e.message)) reopen = false
        if (!reopen) show(signal.aborted && !['revoke', 'partial'].includes(e.message) ? 'cancelled'
          : reasons.has(e.message) ? e.message : ['EPERM', 'EACCES', 'EBUSY'].includes(e.code) ? 'locked' : 'failed')
      } finally {
        pending = undefined
        if (reopen) {
          reopen = false
          await setup.handle('inspect')
        }
      }
    }
  }
  return setup
}
