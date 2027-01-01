import { claudeAgent } from './claude.mjs'
import { codexAgent } from './codex.mjs'
import { localAi } from './local.mjs'

/**
 * The agents a chat can use, by name. starter ends everything an agent has started together with it, see windows/Job.cs.
 * programs names another program per agent, as a path or as a list of path and first arguments.
 * local holds the options of localAi.
 */
export const agents = ({ starter, lang, programs = {}, local } = {}) => ({
  claude: claudeAgent({ starter, lang, program: programs.claude }),
  codex: codexAgent({ starter, program: programs.codex }),
  local: localAi({ starter, ...local })
})
