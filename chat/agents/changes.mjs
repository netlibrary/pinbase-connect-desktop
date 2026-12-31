import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { limits } from '../limits.mjs'

const around = 3
// Beyond this many differing lines a passage counts as replaced as a whole.
const effort = 1000

/** Lines of a text, without the empty one after the last line break */
const linesOf = text => {
  const lines = (text ?? '').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** Shortest way from a to b as [sign, index in a, index in b] per line, or null if it takes more than effort steps (Myers) */
function shortest(a, b) {
  const most = Math.min(a.length + b.length, effort)
  const reach = new Int32Array(2 * most + 3), zero = most + 1
  const before = []
  for (let d = 0; d <= most; d++) {
    before.push(reach.slice(zero - d - 1, zero + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[zero + k - 1] < reach[zero + k + 1]) ? reach[zero + k + 1] : reach[zero + k - 1] + 1
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++
      reach[zero + k] = x
      if (x >= a.length && x - k >= b.length) return trace(before, a.length, b.length)
    }
  }
  return null
}
function trace(before, x, y) {
  const steps = []
  for (let d = before.length - 1; d >= 0; d--) {
    const at = k => before[d][k + d + 1], k = x - y
    const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    while (x > at(from) && y > at(from) - from) steps.push([' ', --x, --y])
    if (d) steps.push(from > k ? ['+', x, --y] : ['-', --x, y])
  }
  return steps.reverse()
}

function compare(a, b) {
  let start = 0, end = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end)
  const middle = shortest(left, right) ?? [...left.map((_, i) => ['-', i, 0]), ...right.map((_, i) => ['+', left.length, i])]
  const same = (count, x, y) => Array.from({ length: count }, (_, i) => [' ', x + i, y + i])
  return [...same(start, 0, 0), ...middle.map(([sign, x, y]) => [sign, x + start, y + start]), ...same(end, a.length - end, b.length - end)]
}

/** The change with its lines in full. rows are [sign, number, text], signs count for the whole change. */
function change(path, kind, rows) {
  const count = sign => rows.filter(row => row[0] === sign).length
  return { path, kind, added: count('+'), removed: count('-'),
    lines: rows.slice(0, limits.diffLines).map(([sign, number, text]) => [sign, number,
      // Control characters stay visible, so a question never hides what it would allow.
      text.replace(/[\0-\x08\x0B-\x1F\x7F]/g, '\uFFFD')]),
    cut: Math.max(0, rows.length - limits.diffLines) }
}
/** The same for a finished step, where long lines end early. A question shows them in full. */
export const brief = change => ({ ...change, lines: change.lines.map(([sign, number, text]) => [sign, number,
  text.length > limits.diffWidth ? text.slice(0, limits.diffWidth) + '…' : text]) })

/** What changes between two texts of a file. null stands for a file that does not exist. */
export function changeOf(path, before, after) {
  const a = linesOf(before), b = linesOf(after)
  const rows = compare(a, b).map(([sign, x, y]) => sign === '-' ? [sign, x + 1, a[x]] : [sign, y + 1, b[y]])
  const near = new Set()
  rows.forEach(([sign], i) => { if (sign !== ' ') for (let j = i - around; j <= i + around; j++) near.add(j) })
  return change(path, before === null ? 'add' : after === null ? 'remove' : 'edit', rows.filter((_, i) => near.has(i)))
}

/** The same from passages an agent has reported: [{oldStart, newStart, lines: ['-old', '+new', ' same']}] */
export function changeFrom(path, passages) {
  return change(path, 'edit', passages.flatMap(({ oldStart, newStart, lines }) => {
    let x = oldStart, y = newStart
    return lines.flatMap(line => {
      const sign = line[0], text = line.slice(1).replace(/\r$/, '')
      if (sign === '-') return [[sign, x++, text]]
      if (sign === ' ') x++
      return sign === '+' || sign === ' ' ? [[sign, y++, text]] : []
    })
  }))
}

/** Text of a file, or null if there is none to read */
export function textOf(path) {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

/** Where a path leads with every link resolved. Of a missing part the folders above it count. */
function placeOf(path) {
  try { return realpathSync.native(path) } catch {
    return dirname(path) === path ? path : join(placeOf(dirname(path)), basename(path))
  }
}
/** Identifies a file by its real place and its content. Compare it later to see whether it is still the same. */
export function stampOf(path) {
  const place = placeOf(path)
  try {
    const content = readFileSync(path)
    return [place, content.length, createHash('sha256').update(content).digest('hex')].join(' ')
  } catch (error) { return place + ' ' + (error.code ?? 'unreadable') }
}
