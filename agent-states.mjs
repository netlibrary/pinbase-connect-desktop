import { homedir } from 'node:os'
import { connectCodex, findCodex } from './codex-client.mjs'
import { claudeState, readiness } from './connect.mjs'

/** Whether Codex can work, with the same states as Claude Code */
export function codexReadiness({ find = () => findCodex(10_000), connect = connectCodex, now } = {}) {
  return readiness({ find, now, absent: error => error.message === 'codex_missing' ? 'missing' : 'failed', async look(codex) {
    let client
    try {
      client = await connect(homedir(), codex)
      return await client.signedIn() ? 'ready' : 'login'
    } catch (error) {
      return { codex_missing: 'missing', codex_start: 'old' }[error.message] ?? 'failed'
    } finally { client?.close() }
  } })
}

/**
 * Tells the window what each agent on this computer still needs. waits(tool) says whether a folder is allowed for it,
 * hidden(tool) whether Pinbase does not know it.
 */
export function agentStates(notify, { waits, hidden }, { codex = codexReadiness(), claude = claudeState } = {}) {
  const agents = [
    { tool: 'codex', source: codex, args: ['login'], state: 'checking' },
    { tool: 'claude', source: claude, args: ['auth', 'login'], state: 'checking' }
  ]
  let told
  function tell() {
    const event = { type: 'agents', items: agents.filter(a => !hidden(a.tool)).map(({ tool, source, args, state }) =>
      ({ tool, state, waiting: state !== 'ready' && waits(tool), ...(state === 'login' && source.program ? { login: { exe: source.program, args } } : {}) })) }
    const text = JSON.stringify(event)
    if (text !== told) notify(event)
    told = text
  }
  return {
    ready(tool) { return !hidden(tool) && agents.some(a => a.tool === tool && a.state === 'ready') },
    /** Something about the folders has changed. Before the first check there is nothing to tell. */
    update() { if (told) tell() },
    /** The window asks every few seconds while it is open, so whoever just signed in is seen soon. */
    async check() {
      tell()
      await Promise.all(agents.filter(a => !hidden(a.tool)).map(async a => {
        a.state = await a.source.check(a.state === 'ready' ? 10_000 : 2000).catch(() => 'failed')
        tell()
      }))
    }
  }
}
