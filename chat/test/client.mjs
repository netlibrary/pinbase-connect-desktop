import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startCore } from '../core.mjs'
import { fakeAgent } from './fake-agent.mjs'

/** A new folder for a test with a project in it: {base, root, project} */
export function workspace() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-chat-')))
  const project = join(base, 'rezeptbuch')
  mkdirSync(project)
  writeFileSync(join(project, 'a.txt'), 'Inhalt A\n')
  writeFileSync(join(project, 'b.txt'), 'Inhalt B\n')
  return { base, root: join(base, 'chats'), project }
}

/** The core together with a window that keeps what it is told, like the page and ChatHost.cs do */
export function client(root, { agent = fakeAgent(), agents = { claude: agent }, ...options } = {}) {
  const messages = [], waiting = new Map(), chats = new Map(), items = new Map()
  let id = 0
  const core = startCore({ root, lang: 'de', agents, ...options, send(line) {
    const m = JSON.parse(line)
    messages.push(m)
    if ('re' in m) {
      const { resolve, reject } = waiting.get(m.re) ?? {}
      waiting.delete(m.re)
      if (m.error) reject?.(Error(m.error))
      else resolve?.(m.ok)
    }
    if (m.on === 'chat') chats.set(m.chat.id, m.chat)
    if (m.on === 'item') items.set(m.item.i, m.item)
    if (m.on === 'text') items.get(m.i).text += m.add
  } })
  const host = m => core.take(JSON.stringify(m))
  const wait = send => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject })
    send(id)
  })
  const window = {
    core, messages, chats, items, host,
    raw: text => core.take(JSON.stringify({ page: text })),
    ask: (action, fields = {}) => wait(id => window.raw(JSON.stringify({ id, do: action, ...fields }))),
    pick: (kind, paths, owner) => wait(id => host({ host: 'picked', id, kind, for: owner, paths: [paths].flat() })),
    /** Resolves as soon as test() returns something. */
    async until(test, ms = 8000) {
      for (const end = Date.now() + ms; ;) {
        const found = test()
        if (found) return found
        if (Date.now() > end) throw Error('timeout: ' + test)
        await delay(5)
      }
    },
    state: (chat, state) => window.until(() => chats.get(chat)?.state === state && chats.get(chat)),
    question: () => window.until(() => [...items.values()].find(item => item.t === 'ask' && item.state === 'open')),
    list: type => [...items.values()].filter(item => !type || item.t === type).sort((a, b) => a.i - b.i),
    async open(chat) {
      const opened = await window.ask('chat.open', { chat })
      items.clear()
      for (const item of opened.items) items.set(item.i, item)
      chats.set(chat, opened.chat)
      return opened
    },
    /** Starts a chat in a folder and opens it. */
    async start(folder, text, more = {}) {
      const { pick } = await window.pick('folder', folder)
      const { chat } = await window.ask('chat.create', { project: null, pick, agent: 'claude', rights: 'ask', text, files: [], ...more })
      await window.open(chat.id)
      return chat.id
    }
  }
  return window
}
