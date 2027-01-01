import { computed, nextTick, reactive, ref, shallowReactive } from './vendor/vue.js'
import { ask, listen, paste, pick, ready } from './bridge.js'
import { setLanguage, t, texts } from './texts.js'

const blank = () => ({ text: '', files: [], error: '', needsAgent: false, sending: false, declines: false, sentAt: 0 })

export const state = reactive({
  ready: false,
  trouble: '', // 'taken' | 'down' | 'closed'
  limits: { text: 100_000, files: 10 },
  projects: [],
  chats: [],
  agents: [],
  view: 'start', // 'start' | 'new' | 'chat' | 'settings'
  chosen: null, // the chat marked in the sidebar, its content may still be on the way
  open: null, // { id, items, more, folds, details, draft, drawings: null or { theme, full, changes } }
  alert: '',
  confirm: null, // { text, action, run }
  spoken: '' // read out by screen readers
})

export const form = reactive({ project: null, folder: null, pick: null, name: '', agent: null, rights: 'ask', from: null, hint: '', given: { text: '', files: [] }, noFolder: false, ...blank() })

/** The time as the window shows it, a little behind. */
export const now = ref(Date.now())

// ---------- Looking things up

const chatOf = id => state.chats.find(chat => chat.id === id)
export const projectOf = id => state.projects.find(project => project.id === id)
export const agentOf = name => state.agents.find(agent => agent.agent === name)
export const isReady = name => agentOf(name)?.state === 'ready'
export const agentName = name => t(`agent.${name}`)
/** Why an agent cannot be held to reading only, as the key of a text. undefined if it can. */
export function noReading(name) {
  const { guard, rules } = agentOf(name) ?? {}
  return guard === false ? 'rights.readNoGuard' : rules ? 'rights.readOwnRules' : undefined
}
export const current = computed(() => state.view === 'chat' ? chatOf(state.open?.id) : null)
export const chatsOf = project => state.chats.filter(chat => chat.project === project).sort((a, b) => b.updated - a.updated)
const newest = without => state.chats.filter(chat => chat.project !== without).sort((a, b) => b.updated - a.updated)[0]

export const isWorking = chat => chat.state === 'working' || chat.state === 'stopping'
const isBusy = chat => isWorking(chat) || chat.state === 'asking'
export const isClosed = chat => chat.state === 'full' || chat.state === 'lost'

/** Another chat may be changing files in the same folder. */
export const isShared = (folder, own) => state.chats.some(chat =>
  chat.id !== own && chat.folder === folder && chat.rights !== 'read' && isBusy(chat))

export const isMissing = chat => projectOf(chat.project)?.folders.find(folder => folder.path === chat.folder)?.missing ?? false

/** Claude Code or Codex, whichever is ready and not the given one. */
export const otherAgent = own => ['claude', 'codex'].find(name => name !== own && isReady(name))

// ---------- Texts for what went wrong

const errorText = (code, image) => {
  if (code === 'state') return ''
  if (code === 'rights') return t(noReading('codex') ?? 'error.failed')
  if (code === 'file.size' && image) return t('error.file.sizeImage')
  return t(texts[`error.${code}`] ? `error.${code}` : 'error.failed')
}

let alertTimer
function alert(code) {
  state.alert = errorText(code)
  clearTimeout(alertTimer)
  alertTimer = setTimeout(() => { state.alert = '' }, 8000)
  // The list on the page is out of date
  if (code === 'unknown') refresh()
}

/** Runs a request whose only failure worth telling is a short message. undefined if it failed. */
export const act = (action, fields) => ask(action, fields).catch(error => alert(error.code))

// ---------- What is typed but not sent

let saveTimer, unsaved
function save() {
  clearTimeout(saveTimer)
  const run = unsaved
  unsaved = null
  return run?.()
}

const keys = files => files.map(({ key }) => ({ key }))

/** Keeps what was typed, a moment later. */
export function keep(draft) {
  const { id } = state.open ?? {}
  unsaved = draft === form
    ? () => act('form.save', { form: form.text ? { project: form.project, folder: form.folder, agent: form.agent, rights: form.rights, text: form.text } : null })
    : () => act('chat.draft', { chat: id, text: draft.text, files: keys(draft.files) })
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, 500)
}

function addFiles(draft, files) {
  draft.files = [...draft.files, ...files]
  if (draft.files.length > state.limits.files) {
    draft.files = draft.files.slice(0, state.limits.files)
    draft.error = t('error.file.many')
  }
  keep(draft)
}

const attachTo = async (draft, request, image) => {
  draft.error = ''
  try {
    const found = await request()
    if (found) addFiles(draft, found.files)
  } catch (error) {
    draft.error = errorText(error.code, image)
  }
}
const owner = draft => draft === form ? form.pick?.pick ?? form.folder : state.open.id

export const attach = draft => draft === form && !hasFolder() ? askForFolder() : attachTo(draft, () => pick('files', owner(draft)))
export const pasteImage = draft => draft === form && !hasFolder() ? askForFolder() : attachTo(draft, () => paste(owner(draft)), true)

export function detach(draft, file) {
  draft.files = draft.files.filter(({ key }) => key !== file.key)
  keep(draft)
}

/** Sends a draft. It stays in the field until the core has taken it. */
async function submit(draft, request) {
  if (draft.sending) return
  clearTimeout(saveTimer)
  unsaved = null
  const { text, files } = draft
  Object.assign(draft, { sending: true, error: '', needsAgent: false })
  try {
    const ok = await request({ text, files: keys(files) })
    draft.text = draft.text.startsWith(text) ? draft.text.slice(text.length) : draft.text
    draft.files = draft.files.filter(file => !files.includes(file))
    draft.sentAt = Date.now()
    return ok
  } catch ({ code }) {
    if (code === 'agent') {
      draft.needsAgent = true
      act('agents.check')
    } else if (code === 'folder') draft.error = draft === form ? t('end.folder', { path: form.pick?.path ?? form.folder }) : ''
    else draft.error = errorText(code)
  } finally {
    draft.sending = false
  }
}

/** The local AI takes no pictures. */
export const isBlind = draft => (draft === form ? form.agent : current.value?.agent) === 'local' && draft.files.some(({ kind }) => kind === 'image')

export const canSend = draft => Boolean(draft.text.trim() || draft.files.length) && draft.text.length <= state.limits.text && !draft.sending
  && !isBlind(draft) && current.value?.state !== 'stopping'

// ---------- Focus

export async function focusMessage() {
  await nextTick()
  document.getElementById('message')?.focus()
}

/** An agent has moved on, and the button that did it may be gone. Then the focus goes to what comes next. */
async function keepFocus(at = document.activeElement) {
  const place = at.closest('.agent, .end')
  if (!place) return
  await nextTick()
  if (at.isConnected) return
  const next = place.querySelector('button') ?? document.querySelector('.begin button:enabled') ?? document.getElementById('message') ?? place
  next.focus()
}

/** The next open question, otherwise the field. */
async function focusNext(answered) {
  await nextTick()
  const next = [...document.querySelectorAll('.ask')].find(card => card.dataset.i !== String(answered))
  if (next) next.focus()
  else focusMessage()
}

// ---------- Moving around

/** Leaves the open view. What was typed is saved first. */
async function leave() {
  await save()
  if (state.view === 'chat' && state.open) await act('chat.close', { chat: state.open.id })
}

/** The text for the field from what the core has kept and what still stands there. */
function merge(kept, typed) {
  if (!typed || kept.includes(typed)) return kept
  return typed.includes(kept) ? typed : `${kept}\n\n${typed}`
}

let turn = 0
/** `anew`: the chat is open already, but the core has forgotten that. */
export async function openChat(id, anew = false) {
  if (!anew && state.view === 'chat' && state.open?.id === id && state.chosen === id) return focusMessage()
  const mine = ++turn
  state.chosen = id
  await save()
  let found
  try {
    found = await ask('chat.open', { chat: id })
  } catch ({ code }) {
    state.chosen = state.open?.id ?? null
    return alert(code)
  }
  if (mine !== turn) return
  const { chat, items, more, draft } = found
  put(state.chats, chat)
  const typed = anew ? state.open?.draft.text : ''
  state.open = {
    id, more,
    items: shallowReactive(items.map(shallowReactive)),
    folds: {},
    details: shallowReactive({}),
    drawings: null,
    draft: { ...blank(), ...draft, text: merge(draft?.text ?? '', typed) }
  }
  state.view = 'chat'
  localStorage.setItem('chat', id)
  seen()
  focusMessage()
}

export async function show(view) {
  turn++
  await leave()
  state.chosen = null
  state.view = view
  act('agents.check')
}

/** Opens the form. Without anything typed in it, it starts with the project of the open chat. `preset` may bring text and files. */
export async function newChat(preset) {
  const here = current.value, empty = !form.text && !form.files.length
  if (preset || empty) Object.assign(form, { project: here?.project ?? newest()?.project ?? null, folder: here?.folder ?? newest()?.folder ?? null, agent: null, rights: 'ask' })
  if (empty) Object.assign(form, { from: null, hint: '' })
  if (empty && state.projects.length) Object.assign(form, { pick: null, name: '' })
  if (preset?.text !== undefined) {
    // What the last preset has filled in makes room, but never what the user has written.
    const { text, files } = preset, { given } = form
    const own = { text: form.text === given.text ? '' : form.text, files: form.files.filter(({ key }) => !given.files.some(file => file.key === key)) }
    Object.assign(form, { from: null, hint: '', given: { text, files } })
    preset = { ...preset, text: merge(text, own.text), files: [...files, ...own.files].slice(0, state.limits.files) }
  }
  Object.assign(form, { error: '', noFolder: false, needsAgent: false }, preset)
  if (preset?.project !== undefined) form.pick = null
  completeForm()
  await show('new')
  if (preset) keep(form)
  focusMessage()
}

function completeForm() {
  const project = projectOf(form.project) ?? state.projects[0]
  form.project = project?.id ?? null
  if (project && !project.folders.some(({ path }) => path === form.folder)) form.folder = project.folders[0]?.path ?? null
  if (!isReady(form.agent)) {
    const last = state.chats.toSorted((a, b) => b.updated - a.updated).find(chat => isReady(chat.agent))
    form.agent = last?.agent ?? state.agents.find(agent => agent.state === 'ready')?.agent ?? form.agent ?? state.agents[0]?.agent ?? null
  }
}

export function chooseProject(id) {
  Object.assign(form, { project: id, folder: projectOf(id).folders[0]?.path ?? null, pick: null, error: '' })
  keep(form)
}

const hasFolder = () => Boolean(form.pick || form.project && form.folder)

function askForFolder() {
  form.noFolder = true
  document.getElementById('folder')?.focus()
}

/** The dialog of Windows. null if nothing was chosen. */
export async function pickFolder() {
  try {
    return await pick('folder')
  } catch ({ code }) {
    alert(code)
    return null
  }
}

export async function pickFormFolder() {
  const found = await pickFolder()
  if (!found) return
  Object.assign(form, { pick: found, name: found.name[0].toUpperCase() + found.name.slice(1), noFolder: false, error: '' })
}

/** Lets the user add a project. Resolves with it. */
export async function addProject() {
  const found = await pickFolder()
  const added = found && await act('project.add', { pick: found.pick })
  if (!added) return
  put(state.projects, added.project)
  return added.project
}

export function foldProject(project, open) {
  project.open = open
  act('project.fold', { project: project.id, open })
}

export async function createChat() {
  if (!hasFolder()) return askForFolder()
  if (!canSend(form)) return
  const made = await submit(form, message => ask('chat.create', {
    project: form.project,
    ...form.pick ? { pick: form.pick.pick } : { folder: form.folder },
    ...!form.project && { name: form.name.trim() || form.pick.name },
    agent: form.agent, rights: form.rights, ...message,
    ...form.from && { from: form.from }
  }))
  if (!made) return
  Object.assign(form, { project: null, folder: null, pick: null, name: '', from: null, hint: '' })
  act('form.save', { form: null })
  put(state.chats, made.chat)
  const project = projectOf(made.chat.project)
  if (project && !project.open) foldProject(project, true)
  await openChat(made.chat.id)
  if (current.value && isWorking(current.value)) state.spoken = t('state.working')
  if (state.open?.id === made.chat.id) state.open.draft.sentAt = Date.now()
}

// ---------- The open chat

export async function send() {
  const { id, draft } = state.open
  if (!canSend(draft)) return
  // A text begun while a question was open is the answer to it. Begun earlier, it must not decline anything.
  const declines = draft.declines && chatOf(id).state === 'asking'
  await submit(draft, message => declines
    ? ask('chat.answer', { chat: id, i: null, yes: false, ...message })
    : ask('chat.send', { chat: id, ...message }))
  draft.declines = false
  focusMessage()
}

export const stop = () => act('chat.stop', { chat: state.open.id })

export async function sendAgain() {
  const { id, draft } = state.open
  Object.assign(draft, { error: '', needsAgent: false })
  try {
    await ask('chat.retry', { chat: id })
    draft.sentAt = Date.now()
    focusMessage()
  } catch ({ code }) {
    if (code === 'agent') draft.needsAgent = true
    else if (code !== 'folder') draft.error = errorText(code)
  }
}

export async function sendText(text) {
  const { id, draft } = state.open
  if (await act('chat.send', { chat: id, text, files: [] })) draft.sentAt = Date.now()
  focusMessage()
}

export async function answer(item, yes, always = false) {
  const done = await act('chat.answer', { chat: state.open.id, i: item.i, yes, ...always && { always } })
  if (done) focusNext(item.i)
}

/** Adds older entries at the top. `before` runs right before that. */
export async function loadEarlier(before) {
  const { open } = state
  if (!open?.more || open.loading) return
  open.loading = true
  const found = await act('chat.before', { chat: open.id, i: open.items[0].i })
  open.loading = false
  if (!found) return
  before()
  open.items.unshift(...found.items.map(shallowReactive))
  open.more = found.more
}

/** Shows the drawings beside the chat, or one of them large. */
export function showDrawings(theme = null) {
  state.open.drawings ??= { theme, full: false, changes: 0 }
  state.open.drawings.theme = theme
}

export async function loadDetail(i) {
  const { id, details } = state.open
  const found = await act('step.detail', { chat: id, i })
  if (found) details[i] = found.detail
}

/** Tells the core that the open chat was read, but only while the window is really being looked at. */
function seen() {
  if (current.value?.unread && document.hasFocus()) act('chat.seen', { chat: state.open.id })
}

export const lastOwnText = () => state.open.items.findLast(item => item.t === 'user')?.text ?? ''

/** What a new chat needs to know when the agent has lost this one. */
export function recap() {
  const { items } = state.open
  const own = items.filter(item => item.t === 'user').slice(-3).map(item => item.text)
  const reply = items.findLast(item => item.t === 'text')?.text
  return [...own, ...reply ? [reply.replace(/^/gm, '> ')] : []].join('\n\n').slice(0, 4000)
}

// ---------- Messages of the core

function put(list, value) {
  const at = list.findIndex(({ id }) => id === value.id)
  if (at < 0) list.push(value)
  else list[at] = value
}
function drop(list, id) {
  const at = list.findIndex(entry => entry.id === id)
  if (at >= 0) list.splice(at, 1)
}

function speakState(before, chat) {
  if (before?.state === chat.state) return
  if (chat.state === 'working' && before?.state !== 'asking') state.spoken = t('state.working')
  if (chat.state === 'idle') state.spoken = t(before?.state === 'stopping' ? 'chat.stopped' : 'state.done')
}

const events = {
  chat({ chat }) {
    if (chat.id === state.open?.id) speakState(chatOf(chat.id), chat)
    put(state.chats, chat)
    if (chat.unread) seen()
  },
  'chat.gone'({ id }) {
    const siblings = chatsOf(chatOf(id)?.project)
    const at = siblings.findIndex(chat => chat.id === id)
    drop(state.chats, id)
    if (state.chosen !== id) return
    state.open = null
    unsaved = null
    const next = siblings[at + 1] ?? siblings[at - 1] ?? newest()
    if (next) openChat(next.id)
    else newChat()
  },
  project({ project }) { put(state.projects, project) },
  'project.gone'({ id }) {
    drop(state.projects, id)
    state.chats = state.chats.filter(chat => chat.project !== id)
    if (form.project === id) Object.assign(form, { project: null, folder: null })
    if (state.open && !chatOf(state.open.id)) {
      state.open = null
      unsaved = null
      if (state.view === 'chat') home()
    }
    if (state.view === 'new') completeForm()
  },
  item({ chat, item }) {
    if (chat !== state.open?.id) return
    const { items } = state.open
    let at = items.length
    while (at && items[at - 1].i > item.i) at--
    const known = at && items[at - 1].i === item.i
    items.splice(known ? at - 1 : at, known ? 1 : 0, shallowReactive(item))
  },
  text({ chat, i, add }) {
    if (chat !== state.open?.id) return
    const item = state.open.items.findLast(entry => entry.i === i)
    if (item) item.text += add
  },
  draft({ chat, add }) {
    if (chat !== state.open?.id) return
    const { draft } = state.open
    draft.text = [add.text, draft.text].filter(Boolean).join('\n\n')
    addFiles(draft, add.files.filter(({ key }) => !draft.files.some(file => file.key === key)))
  },
  drawings({ chat }) { if (chat === state.open?.id && state.open.drawings) state.open.drawings.changes++ },
  agents({ agents }) {
    state.agents = agents
    keepFocus()
    if (state.view === 'new' && !isReady(form.agent)) completeForm()
    if (state.open && isReady(chatOf(state.open.id)?.agent)) state.open.draft.needsAgent = false
    if (isReady(form.agent)) form.needsAgent = false
  },
  trouble({ code }) { alert(code) },
  show({ chat }) { if (chatOf(chat)) openChat(chat) },
  down() { state.trouble = 'down' },
  core() {
    // Keys of files and folders died with the old core
    Object.assign(form, { files: [], pick: null })
    refresh()
  }
}

/** Where the window starts and where it goes when its chat is gone. `leaving` is a project that will not be there any more. */
function home(leaving) {
  const last = chatOf(localStorage.getItem('chat'))
  const chat = last && last.project !== leaving ? last : newest(leaving)
  if (chat) return openChat(chat.id)
  return state.projects.some(({ id }) => id !== leaving) ? newChat() : show('start')
}

/** Leaves the project first, so its chats do not come up one after the other while they are deleted. */
export async function removeProject(id) {
  if (current.value?.project === id && !chatsOf(id).some(isBusy)) await home(id)
  act('project.remove', { project: id })
}

/** Loads everything anew. */
export async function refresh() {
  let found
  try {
    found = await ask('hello')
  } catch ({ code }) {
    // 'down' comes from the window: the core itself is gone. Otherwise it runs but could not open the chats.
    state.trouble = code === 'taken' ? 'taken' : 'closed'
    return
  }
  const { lang, limits, projects, chats, agents } = found
  setLanguage(lang)
  document.documentElement.lang = lang
  Object.assign(state, { trouble: '', limits, projects, chats, agents })
  if (!state.ready && found.form) Object.assign(form, found.form)
  completeForm()
  if (!state.ready) await home()
  else if (state.view === 'chat') await (chatOf(state.open?.id) ? openChat(state.open.id, true) : home())
  state.ready = true
  ready()
  focusMessage()
}

export function start() {
  listen(message => events[message.on]?.(message))
  addEventListener('focus', seen)
  setInterval(() => { now.value = Date.now() }, 10_000)
  refresh()
}
