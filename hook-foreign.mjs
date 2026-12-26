import { createHash, createHmac, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { groupsOf, hooksOf, isEmptyGroup, member, scan } from './hook-file.mjs'
import { markOf } from './hook-guard.mjs'

// Entries of a hook file that do not come from Pinbase: finding them, cutting one out and putting it
// back. Only slices of text move. What goes back is the text that was there, never a new one.
// Errors: failed, damaged, shared (Codex would lose the permission of the entries behind it), exists.

/** An entry larger than this is never cut out: the kept copy has to stay small. */
const maxEntry = 32 * 1024
const sha = (text) => createHash('sha256').update(text).digest('hex')
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** Claude Code drops every other field of an entry when it saves its settings. */
const fields = new Set(['type', 'command', 'args', 'if', 'shell', 'timeout', 'onFailure', 'statusMessage', 'once', 'async', 'asyncRewake', 'rewakeMessage',
  'rewakeSummary', 'holdsTools', 'prompt', 'model', 'continueOnBlock', 'server', 'tool', 'input', 'url', 'headers', 'allowedEnvVars', 'cloud'])
const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.keys(v).sort().map((k) => [k, sorted(v[k])]) : v
/** What makes an entry the same one, wherever it stands: moment, filter and the fields that the app knows */
const contentOf = (tool, event, matcher, handler) =>
  JSON.stringify([event, matcher ?? '', sorted(tool === 'claude' && isObject(handler)
    ? Object.fromEntries(Object.entries(handler).filter(([k]) => fields.has(k))) : handler)])

/** Recognizes a content again without holding it. Each proof has a key of its own, so two of them tell nothing about each other. */
export function proofOf(content, key = randomBytes(16).toString('hex')) {
  return key + ':' + createHmac('sha256', key).update(content).digest('hex')
}
export const fits = (proof, content) => proof === proofOf(content, String(proof).split(':')[0])

/** The line that Windows runs for a handler. Codex takes one of its own for Windows. */
export const commandOf = (handler) => handler?.commandWindows ?? handler?.command_windows ?? handler?.command

/** Our second handler, which only notes the start of an own command */
const isNote = (handler) => markOf(handler)?.kind === 'run'
/** The group holds nothing but this entry, or only our note beside it. Both go and come back together. */
const isWhole = (group, at) => group.hooks.every((h, i) => i === at || isNote(h))
/** Which of two equal keys counts is not certain. */
function doubled({ items }) {
  if (!items) return false
  const keys = items.map((i) => i.key).filter((k) => k !== undefined)
  return new Set(keys).size !== keys.length || items.some((i) => doubled(i.value))
}

/**
 * All entries of a file: [{ event, index, at, matcher, handler, content, note, fixed }]. `note`: our note beside
 * its only entry. `fixed`: why this module does not touch it: own, damaged, twice, shared, or null.
 */
export function entriesOf({ text, hooks }, tool) {
  const quietly = (work) => {
    try {
      return work()
    } catch {
      return null
    }
  }
  const root = text === undefined ? null : quietly(() => member(scan(text), 'hooks'))
  return Object.keys(hooks).flatMap((event) => {
    const groups = quietly(() => groupsOf(hooks, event)) ?? []
    const list = root && quietly(() => member(root, event))
    const found = groups.flatMap((group, index) => {
      const node = list?.items[index].value
      const unclear = !node || doubled(node)
      return group.hooks.map((handler, at) => {
        const whole = isWhole(group, at)
        const size = unclear ? 0 : whole ? node.end - node.start : sizeOf(member(node, 'hooks').items[at])
        return {
          event, index, at, matcher: group.matcher, handler, content: contentOf(tool, event, group.matcher, handler),
          note: isNote(handler) && group.hooks.filter((h) => !isNote(h)).length === 1,
          fixed: ['protect', 'block'].includes(markOf(handler)?.kind) ? 'own'
            : unclear || !isObject(handler) || size > maxEntry ? 'damaged'
              : tool === 'codex' && !whole && at !== group.hooks.length - 1 ? 'shared' : null
        }
      })
    })
    const count = new Map()
    for (const { content } of found) count.set(content, (count.get(content) ?? 0) + 1)
    return found.map((e) => (count.get(e.content) > 1 && [null, 'shared'].includes(e.fixed) ? { ...e, fixed: 'twice' } : e))
  })
}
const sizeOf = ({ start, end }) => end - start

/**
 * Everything in the list of a moment except one entry. Stays the same while only that entry is edited:
 * its filter too, unless it shares it with others.
 */
export function aroundOf(hooks, tool, { event, index, at }) {
  return JSON.stringify(groupsOf(hooks, event).map((group, i) =>
    i === index && isWhole(group, at) ? [group.hooks.length, at]
      : group.hooks.map((h, n) => (i === index && n === at ? null : contentOf(tool, event, group.matcher, h)))))
}

const checked = (text, wanted) => {
  if (!isDeepStrictEqual(JSON.parse(text), wanted)) throw Error('failed')
  return text
}

/**
 * Cuts out one entry. Returns the new text and what brings the entry back: its own text and that of its
 * group without the neighbours, its place, and hashes that tell whether something changed since.
 */
export function take(text, { event, index, at }, tool) {
  const { data, hooks } = hooksOf(text, tool)
  const groups = groupsOf(hooks, event)
  const group = groups[index]
  if (!isObject(group?.hooks[at])) throw Error('failed')
  const list = member(member(scan(text), 'hooks'), event)
  const item = list.items[index]
  if (doubled(item.value)) throw Error('damaged')
  const whole = isWhole(group, at)
  if (tool === 'codex' && !whole && at !== group.hooks.length - 1) throw Error('shared')
  const handlers = member(item.value, 'hooks')
  const handler = handlers.items[at]
  const next = [...groups]
  let from
  let to
  let put = ''
  if (whole && tool === 'codex') {
    // Codex remembers its permission by position, so the place stays.
    from = item.start
    to = item.end
    put = '{"hooks":[]}'
    next[index] = { hooks: [] }
  } else {
    const [node, i] = whole ? [list, index] : [handlers, at]
    const [before, after] = [node.items[i - 1], node.items[i + 1]]
    from = before ? before.end : after ? node.items[i].start : node.start + 1
    to = before ? node.items[i].end : after ? after.start : node.end - 1
    if (whole) next.splice(index, 1)
    else next[index] = { ...group, hooks: group.hooks.toSpliced(at, 1) }
  }
  const result = checked(text.slice(0, from) + put + text.slice(to), { ...data, hooks: { ...hooks, [event]: next } })
  return {
    text: result,
    gone: {
      event, index, at, whole, matcher: group.matcher, entry: text.slice(handler.start, handler.end),
      // A group of its own, in case the old one is gone or changed
      group: whole ? text.slice(item.start, item.end)
        : text.slice(item.start, handlers.start) + '[' + text.slice(handler.start, handler.end) + ']' + text.slice(handlers.end, item.end),
      rest: whole ? null : sha(JSON.stringify(sorted(next[index]))), slice: text.slice(from, to), from, put: put.length, after: sha(result)
    }
  }
}

/**
 * Puts an entry back: into the unchanged file, into its empty place in Codex, into its unchanged group,
 * or else as a group of its own at the end. `moved`: it stands at another place than before.
 */
export function giveBack(text, gone, tool) {
  const { event } = gone
  const { data, hooks } = hooksOf(text, tool)
  const groups = groupsOf(hooks, event)
  const entry = JSON.parse(gone.entry)
  const content = contentOf(tool, event, gone.matcher, entry)
  if (groups.some((g) => g.hooks.some((h) => contentOf(tool, event, g.matcher, h) === content))) throw Error('exists')
  const done = (result, next, index, at) => ({
    text: checked(result, { ...data, hooks: { ...hooks, [event]: next } }), index, at, moved: index !== gone.index || at !== gone.at
  })
  if (sha(text) === gone.after)
    return { text: text.slice(0, gone.from) + gone.slice + text.slice(gone.from + gone.put), index: gone.index, at: gone.at, moved: false }
  const root = scan(text)
  const all = member(root, 'hooks')
  const list = all && member(all, event)
  /** Text with a new item at place `i` of a list or an object */
  const between = (node, i, piece) => {
    const [before, after] = [node.items[i - 1], node.items[i]]
    if (before) return text.slice(0, before.end) + ',' + piece + text.slice(before.end)
    if (after) return text.slice(0, after.start) + piece + ',' + text.slice(after.start)
    return text.slice(0, node.start + 1) + piece + text.slice(node.end - 1)
  }
  if (!gone.whole) {
    const same = groups.flatMap((g, i) => (sha(JSON.stringify(sorted(g))) === gone.rest ? [i] : []))
    if (same.length === 1) {
      const [index] = same
      return done(between(member(list.items[index].value, 'hooks'), gone.at, gone.entry),
        groups.with(index, { ...groups[index], hooks: groups[index].hooks.toSpliced(gone.at, 0, entry) }), index, gone.at)
    }
  }
  const group = JSON.parse(gone.group)
  const at = group.hooks.findIndex((h) => isDeepStrictEqual(h, entry))
  if (tool === 'codex' && gone.whole && isEmptyGroup(groups[gone.index])) {
    const { start, end } = list.items[gone.index]
    return done(text.slice(0, start) + gone.group + text.slice(end), groups.with(gone.index, group), gone.index, at)
  }
  const next = [...groups, group]
  const last = list?.items.at(-1)
  let result
  if (last) {
    // The spaces that stand before the last group
    const lead = list.items.length > 1 ? text.slice(list.items.at(-2).end, last.start).replace(',', '') : text.slice(list.start + 1, last.start)
    result = between(list, list.items.length, lead + gone.group)
  } else if (list) result = between(list, 0, gone.group)
  else {
    const own = JSON.stringify(event) + ':[' + gone.group + ']'
    result = all ? between(all, all.items.length, own) : between(root, root.items.length, '"hooks":{' + own + '}')
  }
  return done(result, next, next.length - 1, at)
}
