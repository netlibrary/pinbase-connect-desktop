import { randomBytes, randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { sameFolder } from '../codex-client.mjs'
import { drawingOf, openDrawings } from './drawings.mjs'
import { limits } from './limits.mjs'
import { attachment, projectFolder } from './paths.mjs'
import { atMost, attach, lane, openChat } from './run.mjs'
import { choices, newChat, nextTitle, openStore, ranks, titleOf } from './store.mjs'

// Every reason the window knows. Anything else is a fault of ours.
const reasons = new Set(['invalid', 'unknown', 'state', 'folder', 'wide', 'agent', 'account', 'rights', 'store', 'taken',
  'file.size', 'file.type', 'file.outside', 'file.many', 'file.total'])
const pickTime = 30 * 60_000

function check(condition) { if (!condition) throw Error('invalid') }
function text(value, max = Infinity, min = 0) {
  check(typeof value === 'string' && value.length >= min && value.length <= max)
  return value
}
/** A name in one line */
const label = (value, max) => text(text(value).replace(/[\s\p{Cc}]+/gu, ' ').trim(), max, 1)
function flag(value) {
  check(typeof value === 'boolean')
  return value
}
function level(value) {
  check(ranks.includes(value))
  return value
}
function keyList(value) {
  check(Array.isArray(value) && value.every(file => typeof file?.key === 'string'))
  return value.map(file => file.key)
}
/** What the user sends: a text, attachments or both */
function message(m) {
  const keys = keyList(m.files ?? [])
  text(m.text, limits.text)
  if (keys.length > limits.files) throw Error('file.many')
  check(m.text.trim() || keys.length)
  return { text: m.text, keys }
}

/**
 * The core behind the chat window. root is the folder with all chats, agents the programs by name, send gets every message as one
 * line without its end and may return a promise that resolves once it is on its way. take() accepts one line of the window. close() saves what is running and ends the agents, closed
 * resolves after that.
 */
export function startCore({ root, lang, agents, send, now = Date.now }) {
  const say = value => send(JSON.stringify(value))
  const chats = new Map(), keys = new Map(), picks = new Map(), missing = new Set()
  const known = Object.fromEntries(Object.keys(agents).map(agent => [agent, { state: 'checking' }]))
  const signing = new Set(), wantedFiles = []
  const inIndex = lane()
  let store, opening, shownChat, drawings, toldState, toldAgents, picked = 0, readers = 0, closing, close
  const closed = new Promise(resolve => { close = resolve })

  // ---- Agents

  /** Only says something if this PC has a key or new chats would need one. The key itself stays with the agent. */
  function keyInfo({ hasKey }) {
    const choice = store?.choice ?? null
    return hasKey || (hasKey === false && choice === 'key') ? { key: hasKey, choice } : {}
  }
  const agentList = () => Object.entries(known).map(([agent, { state, account, guide, done, total, trouble }]) => ({ agent,
    state: state === 'login' && signing.has(agent) ? 'signing' : state, account: account ?? null, ...(guide ? { guide } : {}),
    ...(total ? { total } : {}), ...(state === 'loading' ? { done } : {}), ...(trouble ? { trouble } : {}), ...keyInfo(agents[agent]) }))
  function tellAgents() {
    const list = JSON.stringify(agentList())
    if (list !== toldAgents) say({ on: 'agents', agents: agentList() })
    toldAgents = list
    tellState()
  }
  async function status(agent, age) {
    let state
    try { state = await agents[agent].check(age) } catch { state = { state: 'failed' } }
    if (state.state === 'ready') signing.delete(agent)
    known[agent] = state
    tellAgents()
    return state
  }
  const checkAgents = () => Promise.all(Object.keys(agents).map(agent => status(agent, known[agent].state === 'ready' ? 10_000 : 2000)))
  /** Throws if the agent cannot work with these rights right now. With a key nobody has to be signed in. */
  async function ready(agent, rights, key) {
    if (key && !agents[agent].hasKey) throw Error('account')
    const { state } = await status(agent, 60_000)
    if (state !== 'ready' && !(key && state === 'login')) throw Error('agent')
    if (rights === 'read') readable(agent)
  }
  /** Whether a new chat works with the key of this PC. Throws if the user has to decide first. */
  function usesKey({ hasKey }) {
    if (hasKey === undefined) return false
    if (store.choice === 'key' ? !hasKey : hasKey && !store.choice) throw Error('account')
    return store.choice === 'key'
  }
  /** Throws if the agent cannot be held to reading only. */
  function readable(agent) { if (agents[agent]?.reads === false) throw Error('rights') }
  function agentOf(value) {
    check(typeof value === 'string' && Object.hasOwn(agents, value))
    return value
  }

  // ---- Folders and projects

  const folderAt = path => projectFolder(path, { own: [root] })
  const viewProject = ({ id, name, folders, open, drawings }) =>
    ({ id, name, folders: folders.map(path => ({ path, missing: missing.has(path) })), open, drawings })
  const tellProject = project => say({ on: 'project', project: viewProject(project) })
  /** Whether the folder of a project is still the same one */
  async function present(path) {
    const real = await folderAt(path).catch(() => null)
    const there = !!real && sameFolder(real, path)
    if (there === missing.has(path)) {
      if (there) missing.delete(path)
      else missing.add(path)
      store.projects.filter(p => p.folders.includes(path)).forEach(tellProject)
    }
    return there
  }
  const projectOf = id => store.projects.find(p => p.id === id) ?? refuse('unknown')
  function refuse(code) { throw Error(code) }
  const chatOf = id => (typeof id === 'string' && chats.get(id)) || refuse('unknown')
  const chatsOf = project => [...chats.values()].filter(chat => chat.data.project === project)

  /** The folder behind something the user has picked */
  function pickOf(id) {
    const pick = picks.get(id)
    if (!pick || pick.at + pickTime < now()) throw Error('unknown')
    return pick.path
  }
  /** Changes projects, form or choice for good or not at all. */
  async function saveIndex(values) {
    const before = { ...store }
    Object.assign(store, values)
    try { await store.save() } catch {
      Object.assign(store, before)
      throw Error('store')
    }
  }
  const saveProjects = projects => saveIndex({ projects })
  const replaced = (project, values) => store.projects.map(p => p === project ? { ...p, ...values } : p)
  const newProject = (path, name) => ({ id: randomUUID(), name: name ?? basename(path), folders: [path], open: true, drawings: null, created: now() })
  const owner = path => store.projects.find(p => p.folders.some(folder => sameFolder(folder, path)))

  /** Where the drawings of a project lie: the folder the user has chosen, otherwise the one agents are told */
  const drawingsAt = (folder, project = owner(folder)) => project?.drawings ?? join(folder, 'design')
  /** The drawings of the chat in the window */
  async function listDrawings({ data }) {
    const project = projectOf(data.project), folder = drawingsAt(data.folder, project)
    if (drawings?.chat !== data.id || drawings.folder !== folder) {
      closeDrawings()
      drawings = { chat: data.id, ...openDrawings(folder, () => say({ on: 'drawings', chat: data.id })) }
    }
    const { list } = drawings
    if (!project.drawings && !await present(data.folder)) throw Error('folder')
    return { themes: await list() }
  }
  function closeDrawings() {
    drawings?.close()
    drawings = undefined
  }

  // ---- Chats

  function key(file) {
    const id = 'f-' + randomBytes(12).toString('hex')
    keys.set(id, file)
    return id
  }
  const unlinkAll = paths => paths.forEach(path => unlink(path).catch(() => {}))
  function tellState() {
    const count = (...states) => [...chats.values()].filter(chat => states.includes(chat.data.state)).length
    const state = JSON.stringify({ host: 'state', working: count('working', 'stopping'), asking: count('asking'),
      loading: Object.values(known).some(({ state }) => state === 'loading') })
    if (state !== toldState) send(state)
    toldState = state
  }
  function addChat({ data, files }) {
    const chat = openChat({ data, files, lang, agent: agents[data.agent], hub: {
      page: say, now, key, keys, unlink: unlinkAll, status: tellState,
      notice: kind => say({ host: 'notice', kind, chat: data.id, title: data.title }),
      ready: rights => Object.hasOwn(agents, data.agent) ? ready(data.agent, rights, data.key) : refuse('agent'),
      readable: () => readable(data.agent),
      folder: async () => { if (!await present(data.folder)) throw Error('folder') },
      drawings: () => drawingsAt(data.folder, projectOf(data.project)),
      refused: () => Object.hasOwn(agents, data.agent) && status(data.agent, 2000),
      began() {
        for (const other of chats.values()) {
          if (other === chat || !other.busy || !sameFolder(other.data.folder, data.folder)) continue
          if (other.rights !== 'read') chat.share()
          if (data.rights !== 'read') other.share()
        }
      }
    } })
    chats.set(data.id, chat)
    return chat
  }
  async function removeChat(id) {
    await chats.get(id).remove()
    chats.delete(id)
    say({ on: 'chat.gone', id })
    tellState()
  }

  async function create(m, reply) {
    const { text: words, keys: list } = message(m)
    const agent = agentOf(m.agent), rights = level(m.rights)
    const from = m.from === undefined || m.from === null ? undefined : chatOf(m.from)
    check(m.project === null || typeof m.project === 'string')
    const byPick = typeof m.pick === 'string'
    check(byPick || (m.project !== null && typeof m.folder === 'string'))
    const name = byPick && m.name !== undefined && m.name !== null ? label(m.name, 80) : undefined
    if (m.project !== null) projectOf(m.project)
    const withKey = usesKey(agents[agent])
    await ready(agent, rights, withKey)
    return inIndex(async () => {
      let project = m.project === null ? undefined : projectOf(m.project), folder
      if (byPick) folder = await folderAt(pickOf(m.pick))
      else {
        if (!project.folders.includes(m.folder)) throw Error('unknown')
        folder = m.folder
        if (!await present(folder)) throw Error('folder')
      }
      project ??= owner(folder) ?? newProject(folder, name)
      const before = store.projects, isNew = !before.includes(project)
      const changed = isNew || !project.folders.includes(folder)
      if (!project.folders.includes(folder)) project = { ...project, folders: [...project.folders, folder] }
      const id = randomUUID(), files = store.files(id), created = now()
      const data = newChat({ id, project: project.id, folder, agent, rights, key: withKey, created, updated: created })
      try {
        await files.create(data, { id: project.id, name: project.name }).catch(() => refuse('store'))
        const attached = await attach(list, { keys, files, folder, images: agents[agent].images })
        data.title = from ? nextTitle(from.data.title) : titleOf(words) || attached.files[0]?.name || project.name
        if (changed) await saveProjects(isNew ? [...before, project] : before.map(p => p.id === project.id ? project : p))
        await addChat({ data, files }).first({ text: words, files: attached.files }, () => {
          if (changed) tellProject(project)
          unlinkAll(attached.done())
          picks.delete(m.pick)
          reply({ chat: chats.get(id).view() })
        })
      } catch (error) {
        chats.delete(id)
        await files.remove().catch(() => {})
        if (store.projects !== before) {
          store.projects = before
          await store.save().catch(() => {})
        }
        throw error
      }
    })
  }

  // ---- What the window can ask for

  const commands = {
    hello(m, reply) {
      closeShown()
      // At once: An answer that is older than the events before it would undo them in the window.
      reply({ v: 1, lang, limits: { text: limits.text, files: limits.files }, projects: store.projects.map(viewProject),
        chats: [...chats.values()].map(chat => chat.view()), agents: agentList(), form: store.form })
      checkAgents()
      Promise.all(store.projects.flatMap(p => p.folders).map(present)).catch(() => {})
    },
    'project.add': ({ pick }) => inIndex(async () => {
      const path = await folderAt(pickOf(pick))
      const project = owner(path) ?? newProject(path)
      if (!store.projects.includes(project)) {
        await saveProjects([...store.projects, project])
        tellProject(project)
      }
      picks.delete(pick)
      return { project: viewProject(project) }
    }),
    'project.rename': ({ project, name }) => editProject(project, { name: label(name, 80) }),
    'project.fold': ({ project, open }) => editProject(project, { open: flag(open) }),
    async 'project.check'({ project }) {
      await Promise.all(projectOf(project).folders.map(present))
      return { project: viewProject(projectOf(project)) }
    },
    'project.move': ({ project: id, folder, pick }) => inIndex(async () => {
      const project = projectOf(id)
      if (!project.folders.includes(folder)) throw Error('unknown')
      const own = chatsOf(id).filter(chat => chat.data.folder === folder)
      if (own.some(chat => chat.busy)) throw Error('state')
      const path = await folderAt(pickOf(pick))
      const moved = { ...project, folders: [...new Set(project.folders.map(at => at === folder ? path : at))] }
      // The project knows both places until every chat has moved, so a crash in between loses nothing.
      await saveProjects(replaced(project, { folders: [...new Set([...project.folders, path])] }))
      for (const chat of own) await chat.move(path)
      await saveProjects(replaced(projectOf(id), moved))
      picks.delete(pick)
      tellProject(moved)
      return { project: viewProject(moved) }
    }),
    'project.remove': ({ project: id }) => inIndex(async () => {
      projectOf(id)
      if (chatsOf(id).some(chat => chat.busy)) throw Error('state')
      for (const chat of chatsOf(id)) await removeChat(chat.data.id)
      await saveProjects(store.projects.filter(p => p.id !== id))
      say({ on: 'project.gone', id })
    }),

    'chat.create': create,
    'form.save': ({ form }) => inIndex(() => saveIndex({ form: form === null ? null : formOf(form) })),
    async 'chat.open'({ chat: id }, reply) {
      const chat = chatOf(id)
      if (shownChat !== chat) closeShown()
      shownChat = chat
      await chat.open(value => {
        // Another chat may have been opened in the meantime.
        if (shownChat !== chat) chat.close()
        reply(value)
      })
      present(chat.data.folder).catch(() => {})
    },
    'chat.before'({ chat, i }) {
      check(Number.isSafeInteger(i))
      return chatOf(chat).before(i)
    },
    'chat.files': ({ chat }) => chatOf(chat).lastFiles(),
    'chat.close'({ chat }) { if (shownChat === chatOf(chat)) closeShown() },
    'chat.seen': ({ chat }) => chatOf(chat).seen(),
    'chat.draft': ({ chat, text: words, files }) => chatOf(chat).draft({ text: text(words), keys: keyList(files ?? []) }),
    'chat.send': (m, reply) => chatOf(m.chat).send(message(m), reply),
    'chat.retry': ({ chat }, reply) => chatOf(chat).retry(reply),
    'chat.unqueue': ({ chat }) => chatOf(chat).unqueue(),
    'chat.stop': ({ chat }) => chatOf(chat).stop(),
    'chat.answer'({ chat, i, yes, always = false, text: words = '', files = [] }, reply) {
      const own = keyList(files)
      check((Number.isSafeInteger(i) && i > 0) || (i === null && yes === false))
      check(flag(yes) ? !words && !own.length : !flag(always))
      if (own.length > limits.files) throw Error('file.many')
      return chatOf(chat).answer({ i, yes, always: flag(always), text: text(words, limits.text), keys: own }, reply)
    },
    'chat.rights': ({ chat, rights }) => chatOf(chat).rights(level(rights)),
    /** The other way there is none: A chat that has begun never starts to cost more. */
    'chat.plan': ({ chat }) => chatOf(chat).plan(),
    'chat.rename': ({ chat, title }) => chatOf(chat).rename(label(title, 120)),
    async 'chat.remove'({ chat }) {
      chatOf(chat)
      await removeChat(chat)
    },
    'step.detail'({ chat, i }) {
      check(Number.isSafeInteger(i))
      return chatOf(chat).detail(i)
    },
    async find({ text: words }) {
      const wanted = text(words, 200, 1).trim().toLowerCase()
      const found = []
      for (const chat of [...chats.values()].sort((a, b) => b.data.updated - a.data.updated)) {
        const project = store.projects.find(p => p.id === chat.data.project)
        const texts = [chat.data.title, project?.name ?? '', ...await chat.texts().catch(() => [])]
        if (texts.some(value => value.toLowerCase().includes(wanted)) && found.push(chat.data.id) === 200) break
      }
      return { chats: found }
    },

    'drawings.list': ({ chat }) => listDrawings(chatOf(chat)),
    async 'drawings.open'({ chat, theme }) {
      const { data } = chatOf(chat), wanted = text(theme)
      const versions = drawings?.chat === data.id && await drawings.versions(wanted)
      return versions ? { versions } : refuse('unknown')
    },
    // The chat may be gone already.
    'drawings.close'({ chat }) { if (drawings?.chat === chat) closeDrawings() },
    'drawings.folder': ({ chat: id, pick }) => inIndex(async () => {
      const chat = chatOf(id), folder = await folderAt(pickOf(pick)), { project } = chat.data
      await saveProjects(replaced(projectOf(project), { drawings: folder }))
      picks.delete(pick)
      tellProject(projectOf(project))
      return listDrawings(chat)
    }),

    'agents.check'() { checkAgents() },
    /** What new chats work with */
    'agent.choose': ({ agent, choice }) => inIndex(async () => {
      const { hasKey } = agents[agentOf(agent)]
      check(hasKey !== undefined && choices.includes(choice))
      if (choice === 'key' && !hasKey) throw Error('account')
      await saveIndex({ choice })
      tellAgents()
    }),
    async 'agent.signIn'({ agent }) {
      const { state, login } = await status(agentOf(agent), 2000)
      if (state !== 'login' || !login) throw Error('state')
      signing.add(agent)
      tellAgents()
      say({ host: 'console', agent, exe: login.exe, args: login.args })
    },
    /** Only the local AI has to be downloaded or started. The answer does not wait for the download. */
    'agent.setup'({ agent }) {
      const { setup } = agents[agentOf(agent)]
      check(setup)
      setup(() => status(agent, 0))
    },
    async 'agent.start'({ agent }) {
      const { start } = agents[agentOf(agent)]
      check(start)
      const started = start().catch(() => refuse('agent'))
      status(agent, 0)
      try { await started } finally { await status(agent, 0) }
    },
    'agent.cancel'({ agent }) {
      if (!signing.delete(agentOf(agent))) return agents[agent].cancel?.()
      tellAgents()
      say({ host: 'console', agent })
    }
  }

  function closeShown() {
    closeDrawings()
    shownChat?.close()
    shownChat = undefined
  }
  const editProject = (id, values) => inIndex(async () => {
    await saveProjects(replaced(projectOf(id), values))
    tellProject(projectOf(id))
  })
  function formOf(form) {
    check(form && typeof form === 'object')
    const optional = value => value === null || value === undefined ? null : text(value, 40_000)
    return { project: optional(form.project), folder: optional(form.folder), agent: optional(form.agent),
      rights: level(form.rights), text: text(form.text ?? '') }
  }

  /** Reads the folder once. After a failure the next hello tries again. */
  const open = () => opening ??= (async () => {
    store = await openStore(root).catch(error => refuse(error.message === 'taken' ? 'taken' : 'store'))
    const all = store.chats.map(addChat)
    await Promise.all(all.map(chat => chat.recover()))
    tellState()
  })().catch(error => {
    opening = undefined
    throw error
  })

  // ---- Messages

  async function page(line) {
    if (Buffer.byteLength(line) > limits.line) {
      const [, id] = /^\s*\{\s*"id"\s*:\s*(\d{1,15})\s*,/.exec(line.slice(0, 100)) ?? []
      if (id) say({ re: Number(id), error: 'invalid' })
      return
    }
    let m
    try { m = JSON.parse(line) } catch { return }
    if (!Number.isSafeInteger(m?.id)) return
    await answer(m.id, reply => {
      check(typeof m.do === 'string' && Object.hasOwn(commands, m.do))
      return commands[m.do](m, reply)
    }, m.do === 'hello')
  }
  /** Runs a request and sends exactly one answer. It may come early through reply(). */
  async function answer(id, task, first) {
    let done = false
    const reply = value => {
      if (!done) say({ re: id, ok: value === undefined ? {} : value })
      done = true
    }
    try {
      if (closing) throw Error('state')
      if (first) await open()
      else await (opening ?? refuse('unknown')).catch(() => refuse('unknown'))
      reply(await task(reply))
    } catch (error) {
      const code = reasons.has(error?.message) ? error.message : 'invalid'
      if (code !== error?.message) console.error('chat core', error?.code ?? error?.name)
      if (!done) say({ re: id, error: code })
      done = true
    }
  }

  /** The folder an attachment has to do with: a chat, a folder of a project or one that was just picked */
  function baseOf(place) {
    if (chats.has(place)) return chats.get(place).data.folder
    if (store.projects.some(p => p.folders.includes(place))) return place
    return pickOf(place)
  }
  async function pickedFiles(m) {
    const folder = baseOf(m.for), pasted = join(root, '.paste'), files = []
    if (m.paths.length > limits.files) throw Error('file.many')
    for (const path of m.paths) {
      const { name, kind } = await attachment(path, folder), drawing = await drawingOf(drawingsAt(folder), path)
      files.push({ key: { name, path, drawing, temp: dirname(path) === pasted }, name, kind, drawing })
    }
    return { files: files.map(file => ({ ...file, key: key(file.key) })) }
  }
  async function pickedFolder([path]) {
    const real = await folderAt(path), pick = 'p-' + ++picked
    picks.set(pick, { path: real, at: now() })
    return { pick, path: real, name: basename(real) }
  }

  const hosts = {
    picked(m) {
      if (!Number.isSafeInteger(m.id) || !Array.isArray(m.paths) || !m.paths.every(path => typeof path === 'string')) return
      return answer(m.id, () => !m.paths.length ? null : m.kind === 'folder' ? pickedFolder(m.paths) : pickedFiles(m))
    },
    consoleEnd({ agent }) {
      if (!Object.hasOwn(agents, agent)) return
      // 0 asks anew, even if a run was refused a moment ago. After a cancel nothing has changed.
      return status(agent, signing.delete(agent) ? 0 : 2000)
    },
    /** Files are large, and a drawing may ask for any number of them. So only a few are read and sent at a time. */
    async file({ id, path }) {
      if (wantedFiles.length === limits.drawingQueue) return say({ host: 'file', id, status: 404 })
      wantedFiles.push({ id, path: String(path) })
      if (readers === limits.drawingReads) return
      readers++
      for (let next; (next = wantedFiles.shift());) await say({ host: 'file', id: next.id, ...await drawings?.file(next.path) ?? { status: 404 } })
      readers--
    },
    path({ value }) { if (typeof value === 'string') process.env.PATH = value },
    quit: () => end()
  }

  const end = () => closing ??= (async () => {
    closeDrawings()
    await opening?.catch(() => {})
    await Promise.all([...chats.values()].map(chat => chat.quit()))
    await atMost(1000, inIndex(() => {}))
    await store?.release()
    close()
  })()

  return {
    closed,
    async take(line) {
      let m
      try { m = JSON.parse(line) } catch { return }
      if (typeof m?.page === 'string') return page(m.page)
      if (typeof m?.host === 'string' && Object.hasOwn(hosts, m.host)) return hosts[m.host](m)
    },
    close: end
  }
}

/** Runs the core over stdin and stdout until the window says quit or is gone. */
export function runCore(options) {
  const core = startCore({ ...options, send: line => new Promise(done => process.stdout.write(line + '\n', done)) })
  let parts = []
  // Other separators such as U+2028 are part of a text, so only the line feed ends a message.
  process.stdin.on('data', chunk => {
    for (let at; (at = chunk.indexOf(10)) >= 0; chunk = chunk.subarray(at + 1)) {
      core.take(Buffer.concat([...parts, chunk.subarray(0, at)]).toString('utf8'))
      parts = []
    }
    if (chunk.length) parts.push(chunk)
  })
  for (const event of ['end', 'error']) process.stdin.on(event, core.close)
  process.stdout.on('error', core.close)
  core.closed.then(() => process.stdout.write('', () => process.exit(0)))
}
