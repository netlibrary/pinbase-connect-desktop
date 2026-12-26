import { appendFile, mkdir, open, readFile, rm, stat, truncate } from 'node:fs/promises'
import { join } from 'node:path'

// The journal of the hooks from Pinbase: one line per run, "time id tool moment result", in one file
// per UTC day. The hooks themselves write it, see hook-guard.mjs. It holds no path, command or rule.
// Only this module creates the folder. Without it the hooks still work and write nothing.

const day = 864e5
const kept = 7 * day
const maxRows = 100
const maxBytes = 4 * 2 ** 20
// Seven full days reach back into an eighth, and the file of tomorrow is always empty. The hooks count the same way.
const files = [0, 1, 2, 3, 4, 5, 6, 7, 8]
const fileOf = (dir, number) => join(dir, (number % files.length) + '.log')
const today = (at) => Math.floor(at / day)

/** Not below AppData: a packaged app sees its own copy of that folder. */
export const runsDir = (home) => join(home, '.pinbase', 'hook-runs')

/** Creates what is missing and empties the file of tomorrow, the only one that no hook writes to. */
export async function openRuns(dir, now) {
  await mkdir(dir, { recursive: true })
  for (const n of files) await (await open(fileOf(dir, n), 'a')).close()
  await truncate(fileOf(dir, today(now) + 1))
}
export async function dropRuns(dir) {
  for (const n of files) cache.delete(fileOf(dir, n))
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}

/** Every program here can write to the files, so a line in another form counts as not there. */
const line = /^(\d{13}) ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{32}) (claude|codex) (start|prompt|before|permission|activity|done|time) (stopped|passed|error|done|started)$/
function parse(text) {
  const [, at, id, tool, moment, result] = line.exec(text) ?? []
  // Only schedules have the short id. All that is known of them is a start.
  const fits = at && (id.length === 32 ? moment === 'time' && result === 'started' : moment !== 'time')
  return fits ? [{ at: Number(at), id, tool, moment, result }] : []
}
/** Path → its lines as { at, id, tool, moment, result }, read again only when the file changed */
const cache = new Map()
async function linesOf(file) {
  const info = await stat(file).catch(() => null)
  if (!info || info.size > maxBytes) return []
  const stamp = info.mtimeMs + ':' + info.size
  if (cache.get(file)?.stamp !== stamp) {
    const text = await readFile(file, 'latin1').catch(() => null)
    if (text === null) return cache.get(file)?.lines ?? []
    const lines = text.split('\n').flatMap(parse)
    cache.set(file, { stamp, lines })
  }
  return cache.get(file).lines
}

/** Notes a run that Pinbase Desktop sees itself. Without the folder nothing is noted. */
export const addRun = (dir, { id, tool, moment, result, at }) =>
  appendFile(fileOf(dir, today(at)), [at, id, tool, moment, result].join(' ') + '\n').catch(() => {})

/** A stop and an error stay on their own. The others are counted together for each day. */
const single = (result) => ['stopped', 'error'].includes(result)
const minute = 60_000
/** So many errors stay on their own. Older ones are counted for each day, so that there is room for the rest. */
const maxErrors = 40

/**
 * What Pinbase shows of the last seven days, newest first. `hooks` are the known ids, `schedules` have
 * their last start as well: that is noted here if it is new. `cut`: there were more rows than fit.
 */
export async function readRuns(dir, hooks, schedules, now) {
  const read = async () => (await Promise.all(files.map((n) => linesOf(fileOf(dir, n))))).flat()
  let lines = await read()
  const missing = schedules.filter(({ id, last }) => {
    const at = Date.parse(last ?? '')
    return at > now - kept && at <= now && !lines.some((l) => l.id === id && l.at === at)
  })
  for (const { id, tool, last } of missing) await addRun(dir, { id, tool, moment: 'time', result: 'started', at: Date.parse(last) })
  if (missing.length) lines = await read()

  // The day as the user sees it on the clock
  const keyOf = (at, { id, tool, moment, result }) => [new Date(at).toDateString(), id, tool, moment, result].join()
  const known = new Set([...hooks, ...schedules.map((s) => s.id)])
  const rows = []
  const open = new Map()
  for (const { at, id, tool, moment, result } of lines.filter((l) => known.has(l.id) && l.at > now - kept && l.at <= now).sort((a, b) => a.at - b.at)) {
    const key = keyOf(at, { id, tool, moment, result })
    const row = open.get(key)
    // One start of a schedule, noted twice
    if (moment === 'time' && row?.to === at) continue
    if (row && (!single(result) || at - row.to <= minute)) {
      row.to = at
      row.count = Math.min(row.count + 1, 99_999)
    } else {
      const next = { id, tool, moment, result, from: at, to: at, count: 1 }
      open.set(key, next)
      rows.push(next)
    }
  }
  rows.sort((a, b) => b.to - a.to)
  let errors = 0
  const older = new Map()
  const all = rows.filter((row) => {
    if (row.result !== 'error' || ++errors <= maxErrors) return true
    const key = keyOf(row.to, row)
    const day = older.get(key)
    if (!day) return older.set(key, row)
    day.from = row.from
    day.count = Math.min(day.count + row.count, 99_999)
    return false
  })
  // An error stays until the user has seen it, and every hook keeps its last run. Of the rest the oldest go first, stops last.
  const seen = new Set()
  const last = new Set(all.filter(({ id, tool, moment }) => {
    const key = [id, tool, moment].join()
    return !seen.has(key) && seen.add(key)
  }))
  const rank = (r) => (r.result === 'error' ? 0 : last.has(r) ? 1 : r.result === 'stopped' ? 2 : 3)
  const gone = new Set(all.toSorted((a, b) => rank(a) - rank(b)).slice(maxRows))
  return {
    runs: all.filter((r) => !gone.has(r)).map(({ id, from, to, ...r }) => ({
      hook: r.moment === 'time' ? null : id, schedule: r.moment === 'time' ? id : null, ...r,
      from: new Date(from).toISOString(), to: new Date(to).toISOString()
    })),
    cut: gone.size > 0
  }
}
