import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { atomic } from './mcp-bridge.mjs'

// Changes single hook entries in the settings file of Claude Code or Codex. Every other
// byte stays as it is. A file that is not clearly understood is never written.
// Errors carry the reason that Pinbase shows: missing, damaged, changed, locked or failed.

const maxBytes = 2 ** 20
const gone = (e) => ['ENOENT', 'ENOTDIR'].includes(e?.code)
const reasons = ['missing', 'damaged', 'changed', 'locked', 'failed']
/** The reason of an error, never its text */
export const reasonOf = (e) =>
  ['EPERM', 'EACCES', 'EBUSY'].includes(e?.code) ? 'locked' : reasons.includes(e?.message) ? e.message : 'failed'

/** Spans of all values. The text is valid JSON already, so only the structure is of interest. */
export function scan(text) {
  let at = 0
  const space = () => {
    while (' \t\r\n'.includes(text[at] || 'x')) at++
  }
  const string = () => {
    const start = at++
    while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1
    return JSON.parse(text.slice(start, ++at))
  }
  const value = () => {
    space()
    const start = at
    const open = text[at]
    if (open === '"') string()
    else if (open === '{' || open === '[') {
      const items = []
      at++
      for (space(); text[at] !== '}' && text[at] !== ']'; space()) {
        if (text[at] === ',') {
          at++
          space()
        }
        const from = at
        let key
        if (open === '{') {
          key = string()
          space()
          at++
        }
        const node = value()
        items.push({ key, start: from, end: node.end, value: node })
      }
      at++
      return { start, end: at, items }
    } else while (/[\w.+-]/.test(text[at] ?? '')) at++
    return { start, end: at }
  }
  return value()
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
/**
 * Claude Code leaves out its whole user file if one entry in these lists has a wrong shape: no hook in it
 * runs. In other lists it only drops the entry. Only shapes that are certainly wrong count here.
 */
export function skipsAll(hooks) {
  const text = (v) => typeof v === 'string'
  const wrong = (h) => !isObject(h) || !text(h.type) || (h.type === 'command' && !text(h.command)) ||
    (h.timeout !== undefined && !(h.timeout > 0 && typeof h.timeout === 'number')) ||
    (h.onFailure !== undefined && !['continue', 'block'].includes(h.onFailure))
  return ['PreToolUse', 'PermissionRequest'].some((event) => Object.hasOwn(hooks, event) && (!Array.isArray(hooks[event]) ||
    hooks[event].some((g) => !isObject(g) || (g.matcher !== undefined && !text(g.matcher)) || !Array.isArray(g.hooks) || g.hooks.some(wrong))))
}
/** The hooks part of a file, or an error if a part this module relies on has another shape */
export function hooksOf(text, tool) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw Error('damaged')
  }
  if (!isObject(data)) throw Error('damaged')
  // Codex does not load a hook file with other keys.
  if (tool === 'codex' && Object.keys(data).some((k) => !['description', 'hooks'].includes(k))) throw Error('damaged')
  const hooks = Object.hasOwn(data, 'hooks') ? data.hooks : {}
  if (!isObject(hooks) || (tool === 'claude' && skipsAll(hooks))) throw Error('damaged')
  return { data, hooks }
}
export const groupsOf = (hooks, event) => {
  const groups = Object.hasOwn(hooks, event) ? hooks[event] : []
  if (!Array.isArray(groups) || groups.some((g) => !isObject(g) || !Array.isArray(g.hooks))) throw Error('damaged')
  return groups
}
/** One key of an object. Which of two equal keys counts is not certain. */
export function member(node, key) {
  const found = node.items.filter((i) => i.key === key)
  if (found.length > 1) throw Error('damaged')
  return found[0]?.value
}

const emptyGroup = { hooks: [] }
export const isEmptyGroup = (group) => isDeepStrictEqual(group, emptyGroup)

/** A value over several lines, in the line ends and the indentation of the file */
function pretty(text, value, indent) {
  return JSON.stringify(value, null, unitOf(text)).replaceAll('\n', eolOf(text) + indent)
}
const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n')
const unitOf = (text) => /[{[]\r?\n([ \t]+)/.exec(text)?.[1] ?? '  '

/** Adds to an array or object in the style of the entries around it */
export function insert(text, node, label, value) {
  const { items } = node
  const indentAt = (at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1))[0]
  const last = items.at(-1)
  const before = last && text.slice(items.length > 1 ? items.at(-2).end : node.start + 1, last.start).replace(',', '')
  const compact = last ? !before.includes('\n') : !text.includes('\n')
  const base = indentAt(node.start)
  const gap = last ? before : compact ? '' : eolOf(text) + base + unitOf(text)
  const body = compact ? JSON.stringify(value) : pretty(text, value, gap.slice(gap.lastIndexOf('\n') + 1))
  const piece = gap + (label ? JSON.stringify(label) + (compact ? ':' : ': ') : '') + body
  return last
    ? text.slice(0, last.end) + ',' + piece + text.slice(last.end)
    : text.slice(0, node.start + 1) + piece + (compact ? '' : eolOf(text) + base) + text.slice(node.end - 1)
}

/**
 * New text with one group added (index null), replaced or removed (group null).
 * Codex remembers its permission by position, so a removed group leaves an empty one
 * unless it is the last and `cut` allows to shorten the list.
 */
export function edit(text, event, index, group, tool, cut = false) {
  const { data, hooks } = hooksOf(text, tool)
  const groups = groupsOf(hooks, event)
  if (index !== null && !(index >= 0 && index < groups.length)) throw Error('failed')
  const root = scan(text)
  const hooksNode = member(root, 'hooks')
  const list = hooksNode && member(hooksNode, event)
  const keep = index !== null && !group && tool === 'codex' && !(cut && index === groups.length - 1)
  const wanted = keep ? emptyGroup : group
  let result
  if (index === null) {
    if (!hooksNode) result = insert(text, root, 'hooks', { [event]: [wanted] })
    else if (!list) result = insert(text, hooksNode, event, [wanted])
    else result = insert(text, list, undefined, wanted)
  } else {
    const { start, end } = list.items[index]
    const [before, after] = [list.items[index - 1], list.items[index + 1]]
    if (wanted) {
      const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
      const alone = !keep && text.includes('\n') && /^[ \t]*$/.test(line)
      result = text.slice(0, start) + (alone ? pretty(text, wanted, line) : JSON.stringify(wanted)) + text.slice(end)
    } else if (before) result = text.slice(0, before.end) + text.slice(end)
    else if (after) result = text.slice(0, start) + text.slice(after.start)
    else result = text.slice(0, list.start + 1) + text.slice(list.end - 1)
  }
  // The result must be exactly the old content with this one change.
  const next = [...groups]
  if (index === null) next.push(wanted)
  else next.splice(index, 1, ...(wanted ? [wanted] : []))
  if (!isDeepStrictEqual(JSON.parse(result), { ...data, hooks: { ...hooks, [event]: next } })) throw Error('failed')
  return result
}

async function bytesOf(file) {
  const info = await lstat(file).catch((e) => {
    if (gone(e)) return null
    throw e
  })
  if (!info) return null
  // Replacing a link would cut the connection to the file it stands for.
  if (!info.isFile() || info.nlink > 1 || info.size > maxBytes) throw Error('damaged')
  return readFile(file)
}

/** The user's own hook file. `bytes` is null when it does not exist yet. */
export async function readTarget(tool, env, home) {
  const dir = tool === 'claude' ? env.CLAUDE_CONFIG_DIR || join(home, '.claude') : env.CODEX_HOME || join(home, '.codex')
  const file = join(dir, tool === 'claude' ? 'settings.json' : 'hooks.json')
  // The folder belongs to the app. Without it the app is not in use here.
  if (!(await lstat(dir).catch((e) => { if (!gone(e)) throw e }))) throw Object.assign(Error('missing'), { file })
  try {
    const target = await readJsonTarget(file)
    if (target.bom && tool === 'codex') throw Error('damaged')
    return { ...target, tool, hooks: hooksOf(target.text, tool).hooks }
  } catch (e) {
    throw Object.assign(e, { file })
  }
}

export async function readJsonTarget(file) {
  const bytes = await bytesOf(file)
  if (!bytes) return { file, bytes, bom: false, text: '{}\n' }
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw Error('damaged')
  }
  const bom = text.startsWith('\uFEFF')
  if (bom) text = text.slice(1)
  return { file, bytes, bom, text }
}

const same = (a, b) => (a === null || b === null ? a === b : a.equals(b))

/**
 * Writes the new text if the file still has the bytes the user saw. Neither app offers a lock.
 * The new text is on the disk before the last look, so only the renaming lies between both.
 * An error with `written` came after the writing: the new text is probably there, but was not seen.
 */
export async function commit(target, text) {
  if (text === target.text && target.bytes) return
  const body = Buffer.from((target.bom ? '\uFEFF' : '') + text)
  if (body.length > maxBytes) throw Error('failed')
  if (target.bytes)
    await atomic(target.file, body, async () => {
      if (!same(await bytesOf(target.file), target.bytes)) throw Error('changed')
    })
  else
    await writeFile(target.file, body, { flag: 'wx', mode: 0o600, flush: true }).catch((e) => {
      throw e.code === 'EEXIST' ? Error('changed') : e
    })
  try {
    if (!same(await bytesOf(target.file), body)) throw Error('changed')
  } catch (e) {
    throw Object.assign(e, { written: true })
  }
}

/** Where a known group is now: at its place, or at exactly one other. -1 if it was edited or removed. */
export function locate(hooks, { event, index, group }) {
  const groups = Object.hasOwn(hooks, event) && Array.isArray(hooks[event]) ? hooks[event] : []
  if (index !== null && isDeepStrictEqual(groups[index], group)) return index
  const found = groups.flatMap((g, i) => (isDeepStrictEqual(g, group) ? [i] : []))
  return found.length === 1 ? found[0] : -1
}
