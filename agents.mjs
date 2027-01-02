import { sameFolder } from './codex-client.mjs'
import { receive } from './connect.mjs'

/** Waits for the promise, but no longer than one slow agent may hold up a heartbeat or another agent. */
export function within(promise, ms = 10_000) {
  let timer
  const limit = new Promise(resolve => { timer = setTimeout(resolve, ms) })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

// Only these codes leave the device, never local exception text or CLI output.
function reason(error, agent) {
  if (['EACCES','EPERM','ENOENT','ENOTDIR'].includes(error?.code)) return 'folder'
  if (['folder','memory','workspace','approval','login','offline','claude','memory_conflict',
    'codex_missing','codex_start','codex_timeout',
    'claude_missing','claude_login','claude_old','claude_rules'].includes(error?.message)) {
    return error.message
  }
  if (agent === 'codex' && error?.message === 'timeout') return 'codex_timeout'
  if (agent === 'codex' && error?.message === 'codex') return 'codex_start'
  return 'unknown'
}

/**
 * The agents of this computer. A slot is one workspace for one agent: {id, projectId, folder, agent, grant}. Its grant
 * names it. Every slot has its own process, problem and result, so a stop or an end never reaches the other agent.
 * Agents in different folders work side by side, in the same folder one after another.
 *
 * verify(folder) throws if the folder is not the confirmed one. blocked(slot) says why an agent may not work right now:
 * undefined for nothing, null for wait. usable(slot) is the same question for an idle process without asking anyone.
 * While an agent works, every report carries what it is doing. If that changes, one more report follows, see follow().
 * holds() tells whether Pinbase knows a slot that takes nothing because its folder is in use.
 * calls(slot, changed) calls the chats of the user in this workspace, see chat-calls.mjs. Meanwhile its agent counts as working.
 */
export function agentSlots({ anchor, machine, launch, verify, blocked, usable, permits, holds, stopping, onProblem, fetcher, live, calls }) {
  const slots = new Map()
  let closed = false, count = 0, turns = 0
  // The last access of this computer, the timer and the time of the last report that only told a change
  let access, timer, extra = -Infinity
  const owns = s => !closed && slots.get(s.slot.grant) === s && permits(s.slot)
  const working = s => !!s.client?.busy && !s.client.offline || !!s.calls?.busy
  const unreported = s => !!(s.interrupted || s.local?.failed || s.client?.endedVersion || s.calls?.called)
  const moved = s => !s.running && owns(s) && working(s) && !!s.local?.reports && !!s.client?.activity && s.client.activity.now !== s.word
  const peersOf = s => [...slots.values()].filter(q => q !== s && sameFolder(q.slot.folder, s.slot.folder))
  const wake = s => live.wake?.(s.slot.grant)
  // Who shares the folder may have waited for it.
  const wakeAll = s => { for (const q of [s, ...peersOf(s)]) wake(q) }

  function drop(s) {
    const {client} = s
    s.client = s.local = s.routes = undefined
    client?.close()
  }
  /** The end of a run and its cause outlive the process until Pinbase knows of them. */
  function retire(s) {
    const {client, local} = s
    const version = local.failed ?? client.endedVersion
    if (version) s.interrupted = {version, failure:local.failed ? local.failure : client.endedFailure,
      changes:local.failed ? local.changes : client.endedChanges, report:local.failed ? local.report : client.endedReport}
    drop(s)
  }
  /** Without a grant or an approval even running work ends at once. */
  function end(s) {
    drop(s)
    s.calls?.stop()
    s.interrupted = s.problem = undefined
  }
  function localOf(s) {
    if (!s.local) {
      const {id, projectId, folder, agent, grant} = s.slot
      s.local = {grant, connectionId:id, projectId, folder, machine, tool:agent, anchor}
      s.routes = live.books?.[agent]?.forPlace(s.local)
    }
    return s.local
  }

  /** Gets the agent of a slot ready. undefined: it can take work, null: wait, otherwise the problem. */
  async function prepare(s) {
    const {slot} = s
    // Codex keeps the chats it has worked in to itself until it ends. Only then the user can open them. Pinbase knows the
    // chat of every task, so a new process continues it.
    if (s.client?.holdsChat && s.routes && !s.client.busy && !unreported(s)) drop(s)
    await verify(slot.folder)
    // Who still works keeps reporting and gets nothing new.
    if (!s.client?.busy) {
      const problem = await blocked(slot)
      if (problem !== undefined) {
        if (s.client) retire(s)
        return problem
      }
    }
    if (!s.client) {
      const client = await launch(slot)
      if (!owns(s)) {
        client.close()
        return null
      }
      client.onSettled?.(() => wakeAll(s))
      client.onActivity?.(follow)
      s.client = client
    }
    const {client} = s
    if (!client.busy && !client.offline) {
      const problem = await client.problem?.()
      if (problem) return problem
      if (client.signedIn && !await client.signedIn()) return slot.agent === 'codex' ? 'login' : 'claude'
      if (client.memoryReady && !await client.memoryReady()) return 'memory'
    }
    return s.client === client ? undefined : null
  }

  /** Reports to Pinbase and takes a task if the agent is ready and the folder is free. False if Pinbase refused. */
  async function ask(s, token, ready) {
    const peers = peersOf(s)
    // A result can still go out after its process is gone.
    const client = s.client ?? {busy:true}
    const idle = ready && !client.busy && !client.offline && !s.calls?.busy
    if (idle && !stopping()) {
      // Whoever worked here last lets the others ask first.
      await within(Promise.all(peers.filter(q => !q.problem && (q.turn - s.turn || q.nr - s.nr) < 0).map(q => q.asked)))
      if (!owns(s) || s.client !== client) return true
    }
    const waits = idle && peers.some(q => q.asking || working(q))
    const local = localOf(s)
    if (s.interrupted) {
      local.failed = s.interrupted.version
      local.failure = s.interrupted.failure
      local.changes = s.interrupted.changes
      local.report = s.interrupted.report
      s.interrupted = undefined
    }
    // A server that does not know hold would hand out a task. It only sees an agent at work.
    local.hold = waits && holds()
    local.occupied = !ready || stopping() || (waits && !holds())
    s.held = waits
    const first = s.asking = idle && !waits && !stopping()
    const asked = () => { s.asking = false; s.release() }
    s.word = client.activity?.now
    s.told = performance.now()
    try {
      return await receive(client, local, token, fetcher, () => {
        s.turn = ++turns
        // receive hands the task over in this very step. From then on the agent itself is busy.
        queueMicrotask(asked)
        return owns(s) && s.client === client && !stopping()
      }, s.routes, () => wake(s), s.calls)
    } finally {
      asked()
      if (first && !working(s)) for (const q of peers) if (q.held) wake(q)
    }
  }

  async function check(s, token) {
    let problem
    try { problem = stopping() ? undefined : await prepare(s) } catch (error) { problem = reason(error, s.slot.agent) }
    // Whatever keeps an agent from new work, the end of its last run still goes out.
    const ready = problem === undefined
    try {
      if (owns(s) && (ready && s.client || unreported(s)) && !await ask(s, token, ready) && ready) problem = 'access'
    } catch (error) { if (ready) problem = reason(error, s.slot.agent) }
    s.problem = owns(s) && problem || undefined
    if (s.problem) onProblem?.(s.problem)
  }

  /** One more report in between. If it fails nothing happens, the next one carries the same. */
  async function tell(s) {
    // The run can be over by now. Its end goes out on its own.
    if (!working(s)) return
    const accepted = await ask(s, access, true).catch(() => true)
    if (accepted || !owns(s)) return
    s.problem = 'access'
    onProblem?.(s.problem)
  }
  /**
   * Tells Pinbase that an agent is doing something else now: for each agent two seconds after its last report at the earliest,
   * for the whole computer once a second. Whatever changes until then is not told. Who was heard longest ago comes first.
   */
  function follow() {
    clearTimeout(timer)
    for (;;) {
      const next = [...slots.values()].filter(moved).sort((a, b) => a.told - b.told)[0]
      if (!next) return
      const wait = Math.max(next.told + 2000, extra + 1000) - performance.now()
      if (wait > 0) {
        timer = setTimeout(follow, Math.ceil(wait))
        return
      }
      extra = performance.now()
      begin(next, tell)
    }
  }
  /** Runs work for a slot. Nothing else reports for it until that is over. */
  function begin(s, work) {
    const {promise, resolve} = Promise.withResolvers()
    s.asked = promise
    s.release = resolve
    // Every slot of a round is in line before the first one goes on.
    return s.running = Promise.resolve().then(() => work(s)).finally(() => {
      s.running = undefined
      s.release()
      if (s.again) wake(s)
      s.again = false
      follow()
    })
  }

  function enforce() {
    for (const s of slots.values()) {
      if (!permits(s.slot)) end(s)
      else s.client?.enforce?.()
    }
  }
  return {
    get busy() { return [...slots.values()].some(working) },
    /** Work or a result Pinbase does not know the end of yet */
    get unfinished() { return [...slots.keys()].some(this.pending) },
    /** The slots that work or still have a result to report */
    get work() { return [...slots.values()].filter(s => owns(s) && (working(s) || unreported(s))).map(s => s.slot) },
    pending(grant) {
      const s = slots.get(grant)
      return !!s && owns(s) && (working(s) || !!s.asking || unreported(s))
    },
    /** A process that has ended may still have one result to report. */
    reachable(grant) {
      const s = slots.get(grant)
      return !!s?.client && (!s.client.offline || unreported(s))
    },
    problem: grant => slots.get(grant)?.problem,
    /** Ends at once what lost its approval on this computer or may now do less than it was started with. */
    enforce,
    /** Takes over the slots Pinbase has confirmed. Whatever is missing ends at once. */
    keep(list) {
      const current = new Set(list.map(slot => slot.grant))
      for (const [grant, s] of slots) if (!current.has(grant)) {
        slots.delete(grant)
        end(s)
      }
      for (const slot of list) if (!slots.has(slot.grant)) {
        const s = {slot, nr:++count, turn:0}
        s.calls = calls?.(slot, () => wakeAll(s))
        slots.set(slot.grant, s)
      }
      enforce()
      for (const s of slots.values()) {
        if (s.client && (s.client.offline ? !s.running : !s.client.busy && !usable(s.slot))) retire(s)
      }
    },
    /** Checks the slots with these grants. One check per slot at a time, a slow one is not started twice. */
    visit(grants, token, woken = false) {
      access = token
      return Promise.all(grants.map(grant => {
        const s = slots.get(grant)
        if (s.running) {
          s.again ||= woken
          return s.running
        }
        return begin(s, s => check(s, token))
      }))
    },
    close() {
      closed = true
      clearTimeout(timer)
      for (const s of slots.values()) {
        s.client?.close()
        s.calls?.stop()
      }
    }
  }
}
