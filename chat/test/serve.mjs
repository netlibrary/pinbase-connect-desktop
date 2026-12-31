import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fakeAgent, signedInBy } from './fake-agent.mjs'

/**
 * The real core over stdin and stdout, but with agents that only pretend:
 *   node chat/test/serve.mjs --root <folder> --lang de|en --agents in-process|programs [--config <folder>] [--signed-in <file>]
 * in-process needs no other program. With --signed-in Claude Code is signed out until this file exists.
 * programs starts fake-claude.mjs and speaks the real protocol with it. It keeps its state in the folder of --config, see there.
 */
const { values } = parseArgs({ options: { root: { type: 'string' }, lang: { type: 'string', default: 'de' },
  agents: { type: 'string', default: 'in-process' }, config: { type: 'string' }, 'signed-in': { type: 'string' } } })
if (!values.root || !['in-process', 'programs'].includes(values.agents)) {
  console.error('usage')
  process.exit(2)
}
let agents
if (values.agents === 'in-process') agents = { claude: fakeAgent({ state: signedInBy(values['signed-in']) }) }
else {
  // Nothing here may see the real settings of Claude Code.
  process.env.CLAUDE_CONFIG_DIR = values.config ?? join(values.root, '..', 'claude-config')
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
  const all = await import('../agents/index.mjs')
  agents = all.agents({ lang: values.lang, programs: { claude: [process.execPath, fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))] } })
}
const { runCore } = await import('../core.mjs')
runCore({ root: values.root, lang: values.lang, agents })
