import { claudeAgent } from './claude.mjs'
import { codexAgent } from './codex.mjs'
import { localAi } from './local.mjs'

/**
 * The agents a chat can use, by name. starter ends everything an agent has started together with it, see windows/Job.cs.
 * programs names another program per agent, as a path or as a list of path and first arguments.
 * local holds the options of localAi, key the variables with a key for Claude Code that were set on this PC.
 */
export const agents = ({ starter, lang, programs = {}, local, key } = {}) => ({
  claude: claudeAgent({ starter, lang, key, program: programs.claude }),
  codex: codexAgent({ starter, program: programs.codex }),
  local: localAi({ starter, ...local })
})
