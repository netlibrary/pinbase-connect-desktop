import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { commandKind } from './command-kind.mjs'

// Pinbase shows what an agent is doing and which files it has changed. Only a fixed word and ways inside the project
// folder ever leave this module, never a command, a content, an address or the name of a tool.

/** Entries and characters Pinbase takes at most */
const FILES = 200, PATH = 300

const windows = process.platform === 'win32'
const claudeWords = { Read: 'READING', Glob: 'READING', Grep: 'READING', LS: 'READING', NotebookRead: 'READING',
  Edit: 'EDITING', Write: 'EDITING', MultiEdit: 'EDITING', NotebookEdit: 'EDITING', WebFetch: 'WEB', WebSearch: 'WEB' }
const codexWords = { fileChange: 'EDITING', webSearch: 'WEB', imageView: 'READING' }
const codexChanges = { add: 'ADDED', update: 'CHANGED', delete: 'DELETED' }

/** Where a path leads with every link resolved. Of a missing part the folders above it count. */
function placeOf(path) {
  try { return realpathSync.native(path) } catch {
    return dirname(path) === path ? path : join(placeOf(dirname(path)), basename(path))
  }
}
/** The way from folder to path, null if it does not lie in there */
function wayTo(folder, path) {
  const way = relative(folder, path)
  return !way || way === '..' || way.startsWith('..' + sep) || isAbsolute(way) ? null : way
}
/** In a whole drive, the folder of all users or the home folder itself, a way could name the user. */
const namesUsers = folder => /^(?:[a-z]:)?[\\/]*(?:(?:users|home|documents and settings)[\\/]*)?$/i.test(folder) ||
  !relative(folder, homedir()) || wayTo(folder, homedir()) !== null
/** Claude Code names the folders of its own notes after the whole path of a project, like C--Users-name-project. */
const homeInName = homedir().replace(/[^a-z\d]/gi, '-').toLowerCase() + '-'
const namesHome = way => way.toLowerCase().split('/').some(part => (part + '-').startsWith(homeInName))
/** Claude Code also takes ~ for the home folder and on Windows /c/ for a drive. */
const written = path => {
  const full = path.replace(/^~(?=$|[\\/])/, () => homedir())
  return windows ? full.replace(/^\/([a-z])(?=$|\/)/i, '$1:/') : full
}
const sendable = way => !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\\]/u.test(way) && !/^[a-z]:/i.test(way) && way.split('/').every(part => part.trim())

/** Several changes of one file as one. undefined: nothing is left of them. */
function together(before, now) {
  if (!before) return now
  if (now === 'DELETED') return before === 'ADDED' ? undefined : now
  return before === 'DELETED' ? 'CHANGED' : before
}

/**
 * Follows one run of an agent in folder. moved() is called when the word has changed. claude(event) and codex(method, params)
 * take what the agents say. They never throw, because a run must not suffer from being watched.
 */
export function runActivity(folder, moved = () => {}) {
  const since = Date.now(), steps = new Map(), files = new Map()
  let now = 'THINKING', root, touched = false
  try { root = namesUsers(folder) || namesUsers(placeOf(folder)) ? undefined : placeOf(folder) } catch { /* Without a place there is no list. */ }

  function settle() {
    const next = [...steps.values()].at(-1)?.word ?? 'THINKING'
    if (next === now) return
    now = next
    moved()
  }
  function begin(id, word, path) { if (id !== undefined && word) steps.set(id, { word, path }) }
  function changed(path, change) {
    if (!root || typeof path !== 'string' || !path) return
    const way = wayTo(root, placeOf(resolve(folder, written(path))))?.replaceAll(sep, '/')
    if (!way || !sendable(way) || namesHome(way)) return
    const key = windows ? way.toLowerCase() : way, before = files.get(key), all = together(before?.change, change)
    touched = true
    if (all) files.set(key, { path: before?.path ?? way, change: all })
    else files.delete(key)
  }
  /** Codex also says "add" when it replaces a file. */
  function wasThere(path) {
    try {
      const { birthtimeMs } = statSync(path)
      return birthtimeMs > 0 && birthtimeMs < since - 2000
    } catch { return false }
  }
  const safely = read => (...said) => { try { read(...said); settle() } catch { /* The word stays as it is. */ } }

  return {
    get now() { return now },
    /** {files, total} as Pinbase takes them, undefined as long as nothing was changed. */
    get changes() {
      if (!touched) return undefined
      return { files: [...files.values()].filter(({ path }) => [...path].length <= PATH).slice(0, FILES), total: files.size }
    },
    claude: safely(event => {
      if (event?.type === 'result') return steps.clear()
      const content = Array.isArray(event?.message?.content) ? event.message.content : []
      if (event.type === 'assistant') {
        for (const { type, id, name, input } of content) {
          if (type !== 'tool_use') continue
          const word = ['Bash', 'PowerShell'].includes(name) ? commandKind(input?.command) : Object.hasOwn(claudeWords, name) ? claudeWords[name] : undefined
          begin(id, word, word === 'EDITING' ? input?.file_path ?? input?.notebook_path : undefined)
        }
      } else if (event.type === 'user') {
        const results = content.filter(block => block?.type === 'tool_result')
        // With several results nobody knows which one the details belong to.
        const details = results.length === 1 ? event.tool_use_result : undefined
        for (const { tool_use_id: id, is_error: failed, content: words } of results) {
          const step = steps.get(id)
          steps.delete(id)
          if (!step?.path || failed || details?.error) continue
          const text = typeof words === 'string' ? words : words?.[0]?.text
          changed(step.path, details?.originalFile === null || (details?.originalFile === undefined && /^File created/.test(text)) ? 'ADDED' : 'CHANGED')
        }
      }
    }),
    codex: safely((method, { item } = {}) => {
      if (method === 'item/started') begin(item.id, item.type === 'commandExecution' ? commandKind(item.command) : Object.hasOwn(codexWords, item.type) ? codexWords[item.type] : undefined)
      if (method !== 'item/completed') return
      steps.delete(item.id)
      if (item.type !== 'fileChange' || item.status !== 'completed') return
      for (const { path, kind } of item.changes) {
        if (kind.move_path) {
          changed(path, 'DELETED')
          changed(kind.move_path, 'ADDED')
        } else if (Object.hasOwn(codexChanges, kind.type)) changed(path, kind.type === 'add' && wasThere(path) ? 'CHANGED' : codexChanges[kind.type])
      }
    })
  }
}
