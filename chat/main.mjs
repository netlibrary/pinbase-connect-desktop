import { parseArgs } from 'node:util'

// A key for Claude Code is billed on top of the account. Only its adapter gets it, and only uses it if the user has chosen so.
// Everything else here would pass its environment on. Marks of a program that started this one would change how the agents behave.
const key = {}
const foreign = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']
for (const name of Object.keys(process.env)) {
  const isKey = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].includes(name.toUpperCase())
  if (isKey && process.env[name].trim()) key[name.toUpperCase()] = process.env[name]
  if (isKey || foreign.includes(name.toUpperCase()) || /^(?:PINBASE|WEBVIEW2)_/i.test(name)) delete process.env[name]
}
process.env.PINBASE_CHAT = '1'

const { values } = parseArgs({ options: { root: { type: 'string' }, lang: { type: 'string' }, starter: { type: 'string' } } })
if (!values.root || !['de', 'en'].includes(values.lang)) {
  console.error('usage')
  process.exit(2)
}
const { agents } = await import('./agents/index.mjs')
const { runCore } = await import('./core.mjs')
runCore({ root: values.root, lang: values.lang, agents: agents({ starter: values.starter, lang: values.lang, key }) })
