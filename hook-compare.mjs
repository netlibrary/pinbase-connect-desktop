import { isDeepStrictEqual } from 'node:util'
import { locate } from './hook-file.mjs'
import { inlineOf, markOf, partsOf } from './hook-guard.mjs'
import { rulesAllowed } from './hook-rules.mjs'

// Compares an entry that Pinbase wrote with what stands in the hook file now. What the comparison says
// goes to Pinbase: no argument, no path and no code. What differs there is only said to differ (`hidden`).
// `own`: { hook, recipe } of the record. `entry`: one recorded entry, { event, index, group }.

const objectOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
const handlersOf = (group) => (Array.isArray(group?.hooks) ? group.hooks : [])
const isGuard = (recipe) => ['protect', 'block'].includes(recipe)

/** What Pinbase takes for a key or a password. The web app and the server have the same rule. */
export const looksSecret = (text) =>
  /-----BEGIN .*PRIVATE KEY|\b(?:bearer\s+\S+|(?:sk-|github_pat_|gh[pousr]_|xox[baprs]-)[\w-]{10,})|(?:password|passwd|secret|api[_-]?key|token)["']?\s*[:=]\s*\S|https?:\/\/[^\s/]+@/i.test(text)

/** The second handler of this own command, also if somebody edited it */
export const isNoteOf = (hook, handler) => markOf(handler)?.kind === 'run' && inlineOf(handler).includes(hook)

/** Tells a handler that only this hook can have: by its id, or for "Let me know" by the pipe and the words */
function signatureOf({ recipe, hook }, [main]) {
  if (recipe === 'command') return () => false
  if (isGuard(recipe)) return (h) => isGuard(markOf(h)?.kind) && inlineOf(h).includes(hook)
  const words = (h) => inlineOf(h).match(/pinbase-[\da-f]{12}(?=')|\.end\('[a-z]+ [a-z]+'\)/g)
  const ours = words(main)
  return (h) => ours?.length === 2 && isDeepStrictEqual(words(h), ours)
}

/**
 * The handlers of a group: ours, its note, and what somebody else added. Ours is found by proof, never by
 * its place. Null if several could be ours. `main` is undefined if none is left.
 */
function split(group, own, entry) {
  const [main, second] = entry.group.hooks
  const all = handlersOf(group)
  const isNote = (h) => (second && isDeepStrictEqual(h, second)) || isNoteOf(own.hook, h)
  const rest = all.filter((h) => !isNote(h))
  const signed = signatureOf(own, entry.group.hooks)
  const proofs = [(h) => isDeepStrictEqual(h, main), signed, (h) => isDeepStrictEqual([h?.command, h?.args], [main.command, main.args]), () => true]
  const mine = proofs.map((is) => rest.filter(is)).find((found) => found.length) ?? []
  if (mine.length > 1 || rest.filter(signed).length > 1) return null
  return { main: mine[0], note: all.find((h) => isDeepStrictEqual(h, second)) ?? all.find(isNote), more: rest.filter((h) => h !== mine[0]) }
}

/**
 * Where an own entry stands now: { event, index, exact, group, main, note, more }, null if it is gone, or
 * { several: true } if nobody can tell which one is ours. First the untouched group counts, then the only one
 * with our signature, then the place where it was: `placed`, or -1 if that is not certain.
 */
export function find(hooks, own, entry, placed = -1) {
  const at = locate(hooks, entry)
  if (at >= 0) {
    const group = hooks[entry.event][at]
    const [main, note] = group.hooks
    return { event: entry.event, index: at, exact: true, group, main, note, more: [] }
  }
  const signed = signatureOf(own, entry.group.hooks)
  const found = Object.keys(hooks).flatMap((event) => (Array.isArray(hooks[event]) ? hooks[event] : [])
    .flatMap((group, index) => (handlersOf(group).some((h) => signed(h) || isNoteOf(own.hook, h)) ? [{ event, index }] : [])))
  const place = found.length === 1 ? found[0] : placed >= 0 ? { event: entry.event, index: placed } : null
  // Copied and edited: another one beside ours would run as well.
  if (!place) return found.length ? { several: true } : null
  const group = hooks[place.event]?.[place.index]
  const parts = split(group, own, entry)
  if (!parts) return { several: true }
  return parts.main === undefined ? null : { ...place, exact: false, group, ...parts }
}

const rulesPart = /(,rules:\[)(?:'(?:[^'\\]|\\u[0-9a-f]{4})*',?)*(\],say:')/
/**
 * The check is ours in every character except the rules of its list. Works for each version, because the
 * recorded one is the measure. The paths that Pinbase itself adds to the list have to be the same.
 */
export function onlyListDiffers(was, now) {
  const [a, b] = [partsOf(was), partsOf(now)]
  const around = (h) => [inlineOf(h).replace(rulesPart, '$1$2'), Array.isArray(h.args) ? [h.command, h.args.length] : h.command.split(' -e "')[0]]
  return !!a && !!b && isDeepStrictEqual(a.also, b.also) && isDeepStrictEqual(around(was), around(now))
}

/** Settings of a handler and its group that the comparison does not name on their own */
const othersIn = (handler, group) => {
  const { command, args, timeout, ...rest } = objectOf(handler)
  const { matcher, hooks, ...around } = objectOf(group)
  return { ...around, ...rest }
}
/** Names of the settings that go when the recorded entry replaces what stands there */
export function losesOf(entry, { main, group }) {
  const [was, now] = [othersIn(entry.group.hooks[0], entry.group), othersIn(main, group)]
  return Object.keys(now).filter((key) => !isDeepStrictEqual(now[key], was[key]))
}

/**
 * How an entry differs from what Pinbase wrote, or null. `place`: what find() returned.
 * io: event(name), filter(matcher) → what Pinbase may see of them, shorten(command, args)
 */
export function compare(own, entry, place, { event, filter, shorten }) {
  if (place?.exact) return null
  if (!place) return { gone: true }
  if (place.several) return { several: true }
  const { main: now, group } = place
  const [was, note] = entry.group.hooks
  const diff = {}
  const hidden = new Set()
  // Another way to write the same: two equal values would explain nothing.
  const put = (name, was, now) => (was === now ? hidden.add('settings') : (diff[name] = { was, now }))
  if (place.event !== entry.event) put('event', entry.event, event(place.event))
  if (group.matcher !== entry.group.matcher) put('filter', filter(entry.group.matcher), filter(group.matcher))
  const time = objectOf(now).timeout
  if (time !== was.timeout) diff.timeout = { was: was.timeout, now: Number.isInteger(time) && time > 0 && time < 1e5 ? time : null }
  if (!isDeepStrictEqual([now?.command, now?.args], [was.command, was.args])) {
    if (own.recipe === 'command') {
      const name = (h) => (({ program, file }) => ({ program, file }))(shorten(h?.command, h?.args))
      const [a, b] = [name(was), name(now)]
      if (!isDeepStrictEqual(a, b)) diff.call = { was: a, now: b }
      // What the short form does not show can differ as well, also beside another file name.
      hidden.add('command')
    } else {
      const lists = isGuard(own.recipe) && onlyListDiffers(was, now) ? [was, now].map((h) => partsOf(h).rules) : null
      if (lists?.every((rules) => rulesAllowed(own.recipe, rules)) && !lists[1].some(looksSecret) && !isDeepStrictEqual(...lists)) put('rules', ...lists)
      else hidden.add('check')
    }
  }
  if (!isDeepStrictEqual(othersIn(now, group), othersIn(was, entry.group))) hidden.add('settings')
  if (note && !isDeepStrictEqual(place.note, note)) hidden.add('history')
  if (place.more.length) hidden.add('more')
  // For instance both handlers in another order
  if (!hidden.size && !Object.keys(diff).length) hidden.add('settings')
  return { ...diff, hidden: [...hidden] }
}
