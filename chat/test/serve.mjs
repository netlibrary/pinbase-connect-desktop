import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fakeAgent, signedInBy } from './fake-agent.mjs'

/**
 * The real core over stdin and stdout, but with agents that only pretend:
 *   node chat/test/serve.mjs --root <folder> --lang de|en --agents in-process|programs [--config <folder>] [--signed-in <file>] [--ollama <address>] [--key]
 * in-process needs no other program. With --signed-in Claude Code is signed out until this file exists.
 * programs starts fake-claude.mjs and fake-codex.mjs and speaks the real protocols with them. They keep their state in the folder of
 * --config, see there.
 * With --key this PC has an invented key for Claude Code. A real one never gets here.
 * The local AI is missing there, unless --ollama names the address of an Ollama. It never looks for the real one.
 */
const { values } = parseArgs({ options: { root: { type: 'string' }, lang: { type: 'string', default: 'de' },
  agents: { type: 'string', default: 'in-process' }, config: { type: 'string' }, 'signed-in': { type: 'string' }, ollama: { type: 'string' },
  key: { type: 'boolean', default: false } } })
if (!values.root || !['in-process', 'programs'].includes(values.agents)) {
  console.error('usage')
  process.exit(2)
}
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete process.env[name]
let agents
if (values.agents === 'in-process') agents = { claude: fakeAgent({ state: signedInBy(values['signed-in']), hasKey: values.key }) }
else {
  // Nothing here may see the real settings of an agent.
  process.env.CLAUDE_CONFIG_DIR = process.env.CODEX_HOME = values.config ?? join(values.root, '..', 'claude-config')
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true })
  const pretend = name => [process.execPath, fileURLToPath(new URL(`./fake-${name}.mjs`, import.meta.url))]
  const all = await import('../agents/index.mjs')
  agents = all.agents({ lang: values.lang, ...(values.key ? { key: { ANTHROPIC_API_KEY: 'sk-erfunden-0123456789-abcdefghijklmnop' } } : {}), programs: { claude: pretend('claude'), codex: pretend('codex') },
    local: { url: values.ollama ?? 'http://127.0.0.1:9', find: () => values.ollama && process.execPath } })
}
const { runCore } = await import('../core.mjs')
runCore({ root: values.root, lang: values.lang, agents })
