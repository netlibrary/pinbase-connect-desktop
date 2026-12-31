import { createHash } from 'node:crypto'

/**
 * How many tokens a text takes at most, without asking the model. Ollama cannot count without computing, and what does
 * not fit it cuts off silently. So this leans to too many. Digits count one by one, as Qwen does.
 */
export function tokens(text) {
  let n = 0
  for (const [part] of String(text).matchAll(/[A-Z]?[a-z]+|[A-Z]+|\d|[\r\n]+|\s+|([!-/:-@[-`{-~])\1*|[^\x00-\x7f]|./gu)) {
    const c = part.charCodeAt(0)
    if (c > 127) n += Math.max(1, Buffer.byteLength(part) - 1)
    else if (/[a-z]/.test(part)) n += Math.ceil(part.length / 4)
    else if (/[A-Z]/.test(part)) n += Math.ceil(part.length / 2)
    else if (/\s/.test(part)) n += part === ' ' ? 0 : 1 + Math.floor(part.length / 16)
    else n += Math.ceil(part.length / 4)
  }
  // Base64, keys and compressed code have no words the model knows.
  for (const [part] of String(text).matchAll(/[\w+/=]{80,}/g)) if (/\d/.test(part) && /[a-z]/i.test(part)) n += Math.ceil(part.length / 6)
  return n
}

/** A message with its frame, a tool call as the JSON the model sees */
export const messageTokens = m => 8 + tokens(m.content ?? '') + tokens(m.thinking ?? '') +
  (m.tool_calls ?? []).reduce((n, call) => n + 12 + tokens(JSON.stringify(call.function)), 0)

/** The start of a text that takes at most this many tokens */
export function head(text, most) {
  if (tokens(text) <= most) return text
  let low = 0, high = Math.min(text.length, most * 12)
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (tokens(text.slice(0, mid)) <= most) low = mid
    else high = mid - 1
  }
  return text.slice(0, low)
}

/** Lines from the front as long as they fit, at least a part of the first one */
export function fitting(lines, most) {
  const kept = []
  let used = 0
  for (const line of lines) {
    used += tokens(line) + 1
    if (used > most) break
    kept.push(line)
  }
  if (!kept.length && lines.length) kept.push(head(lines[0], most))
  return kept
}

/** Start and end of an output. What is missing in between is said. */
export function ends(text, most) {
  if (tokens(text) <= most) return { text, cut: false }
  const lines = text.split('\n')
  const first = fitting(lines, most * 0.3)
  // The end of an output says how it went.
  const last = fitting(lines.slice(first.length).reverse(), most * 0.7).reverse()
  return { text: [...first, `[Cut: ${lines.length - first.length - last.length} lines left out here]`, ...last].join('\n'), cut: true }
}

/** Whether a text ends in the same piece over and over or, unless it is code, keeps repeating a sentence */
export function repeating(text, code = false) {
  const tail = text.slice(-2400)
  for (let step = 1; step <= tail.length / 4; step++) {
    const need = Math.max(step * 4, 400)
    if (need > tail.length) break
    let same = 0
    while (same < need && tail[tail.length - 1 - same] === tail[tail.length - 1 - same - step]) same++
    if (same >= need - step) return true
  }
  if (code) return false
  const seen = new Map()
  for (const part of text.slice(-12_000).split(/(?<=[.!?])\s+|\n+/)) {
    const line = part.trim()
    if (line.length < 30) continue
    const count = (seen.get(line) ?? 0) + 1
    if (count >= 8) return true
    seen.set(line, count)
  }
  return false
}

/**
 * Counts how often the same call brought the same result. Times in an output do not make it a new one. fresh says that
 * something was changed since the last time.
 */
export function callBook() {
  const seen = new Map()
  let changes = 0
  return (name, args, result, changed) => {
    if (changed) changes++
    const plain = result.replace(/\d+(\.\d+)?\s?ms\b|(duration_ms\D{0,3})\d+(\.\d+)?/g, '$2')
    const key = createHash('sha256').update(JSON.stringify([name, Object.entries(args).sort(([a], [b]) => a < b ? -1 : 1), plain])).digest('hex')
    const before = seen.get(key), times = (before?.times ?? 0) + 1
    seen.set(key, { times, changes })
    return { times, fresh: !!before && before.changes < changes }
  }
}

// These marks separate the speakers for the model. In a file they could pass a line off as a word of the user.
const marks = /<(?=\|[^|<>\n]{1,40}\|>|\/?(?:tool_response|tool_call|tools|think|start_of_turn|end_of_turn)>)|\[(?=\/?INST\])/g
/** Text from files and commands without the marks of a conversation */
export const asData = text => text.replace(marks, mark => mark === '<' ? '‹' : '⟦')
