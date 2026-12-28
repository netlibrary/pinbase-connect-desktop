import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, win32 } from 'node:path'
import { promisify } from 'node:util'

const windows = process.platform === 'win32'
// So weit dürfen zwei Angaben zum Start desselben Prozesses auseinanderliegen. ps nennt nur ganze Sekunden.
const slack = windows ? 50 : 2000

/** Alle laufenden Prozesse als {pid, parent, start}, start in Millisekunden seit 1970. */
export async function processes() {
  const options = { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }
  if (!windows) {
    const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid=,stat=,lstart='], options)
    return stdout.split('\n').flatMap(line => {
      const [, pid, parent, state, start] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? []
      return pid && !state.startsWith('Z') ? [{ pid: Number(pid), parent: Number(parent), start: Date.parse(start) }] : []
    })
  }
  const system = win32.join(process.env.SystemRoot, 'System32')
  const script = "$ErrorActionPreference='Stop';" +
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | Where-Object CreationDate | ForEach-Object {' +
    "[string]$_.ProcessId+' '+$_.ParentProcessId+' '+[DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds()}"
  const { stdout } = await promisify(execFile)(win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { ...options, cwd: system })
  return stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const [pid, parent, start] = line.split(' ').map(Number)
    return { pid, parent, start }
  })
}

// Windows vergibt Prozessnummern neu und lässt die Nummer des Startenden stehen, auch wenn es ihn nicht mehr gibt.
// Ein Kind ist deshalb nie älter als der Prozess, der es gestartet hat.
function grow(tree, all) {
  for (let size = -1; size !== tree.size;) {
    size = tree.size
    for (const p of all) {
      if (!tree.has(p.pid) && tree.has(p.parent) && p.start >= tree.get(p.parent) - slack) tree.set(p.pid, p.start)
    }
  }
}

/**
 * Beendet genau den Prozess, der zwischen from und to unter dieser Nummer gestartet wurde, samt allem, was er
 * gestartet hat.
 * Liefert, ob es etwas zu beenden gab. Mit stray wirft es „parent“, solange das Programm noch läuft, das ihn gestartet
 * hat. Ist der Prozess selbst schon weg, endet mit stray, was er bis seen gestartet hat: So lange gehörte ihm die Nummer
 * sicher, danach kann sie ein fremdes Programm bekommen haben.
 */
export async function stopTree({ pid, from, to, parent, seen }, { stray = false, list = processes, kill = id => process.kill(id, 'SIGKILL') } = {}) {
  const tree = new Map()
  for (let round = 0; round < 4; round++) {
    const all = await list()
    if (!round) {
      const root = all.find(p => p.pid === pid && p.start >= from - slack && p.start <= to + slack)
      if (stray && all.some(p => p.pid === parent && p.start <= from + slack)) throw Error('parent')
      if (root) tree.set(pid, root.start)
      else if (stray) for (const p of all) if (p.parent === pid && p.start >= from && p.start <= seen) tree.set(p.pid, p.start)
      if (!tree.size) return false
    }
    grow(tree, all)
    const alive = [...tree].filter(([id, start]) => all.some(p => p.pid === id && Math.abs(p.start - start) <= slack))
    if (!alive.length) break
    for (const [id] of alive) try { kill(id) } catch { /* Schon beendet oder nicht erlaubt. */ }
  }
  return true
}

/** Startet einen Prozess und merkt sich, woran er später sicher zu erkennen ist. */
export function born(start) {
  const from = Date.now()
  const child = start()
  return { child, run: { pid: child.pid, from, to: Date.now(), parent: process.pid } }
}

/**
 * Merkt sich laufende Prozesse über einen Absturz hinaus, dazu alle zwei Sekunden, dass es sie noch gibt.
 * sweep() beendet beim nächsten Start, was davon noch läuft.
 * Klappt das Merken nicht, startet ein Auftrag trotzdem.
 */
export function runBook(file, stop = stopTree) {
  let rows = [], timer
  const own = new Set()
  const save = () => {
    const temp = file + '.' + process.pid + '.tmp'
    try {
      if (!rows.length) return unlinkSync(file)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(temp, JSON.stringify(rows), { mode: 0o600 })
      renameSync(temp, file)
    } catch { try { unlinkSync(temp) } catch {} }
  }
  return {
    add(run) {
      if (!run.pid) return
      rows.push(run)
      own.add(run)
      run.seen = run.to
      save()
      // Bis Node das Ende eines Prozesses gemeldet hat, vergibt das System seine Nummer nicht neu.
      timer ??= setInterval(() => {
        for (const r of own) r.seen = Date.now()
        save()
      }, 2000).unref()
    },
    drop(run) {
      if (!own.delete(run)) return
      rows = rows.filter(r => r !== run)
      if (!own.size) timer = clearInterval(timer)
      save()
    },
    async sweep() {
      let old = []
      try { old = JSON.parse(readFileSync(file, 'utf8')) } catch {}
      if (!Array.isArray(old)) old = []
      for (const row of old) {
        if (![row?.pid, row?.from, row?.to, row?.parent].every(n => Number.isSafeInteger(n) && n > 0)) continue
        try { await stop(row, { stray: true }) } catch { rows.push(row) }
      }
      if (old.length) save()
    }
  }
}
