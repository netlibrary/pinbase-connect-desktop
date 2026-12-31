import { claudeAgent } from './claude.mjs'

/**
 * The agents a chat can use, by name. starter ends everything an agent has started together with it, see windows/Job.cs.
 * programs names another program per agent, as a path or as a list of path and first arguments.
 */
export const agents = ({ starter, lang, programs = {} } = {}) => ({
  claude: claudeAgent({ starter, lang, program: programs.claude })
})
