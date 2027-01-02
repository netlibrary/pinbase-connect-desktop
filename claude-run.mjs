import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopUrl, memoryUrl, serverName, serverNames, toolNames } from './pinbase.mjs'

/** Rules come from Pinbase and AGENTS.md. Claude Code loads neither a CLAUDE.md nor notes of its own. */
export const claudeEnv = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
// Claude Code starts without asking whether it may trust the folder. Its settings could redirect the login or run hooks.
export const userOnly = ['--setting-sources', 'user']
const changes = ['Edit', 'Write', 'NotebookEdit']

const rooted = /^(Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep)\(\/(?!\/)(.*)\)$/s
/** What a single leading slash means in the settings of this folder */
function rootOf(folder) {
  // It means the project folder, but only in its own settings. Elsewhere it needs the full path,
  // where a wildcard stands for every character with a meaning in patterns.
  const path = folder.replaceAll('\\', '/').replace(/^([a-z]):/i, (_, drive) => '/' + drive.toLowerCase()).replace(/\/$/, '')
  // On a network share the rule applies to more than it names, never to less.
  return path.startsWith('//') ? './' : '/' + path.replace(/[^\p{L}\p{N}/._ -]/gu, '?') + '/'
}
/**
 * What the settings in these project folders forbid or want to be asked about together, as {deny, ask}. Nothing else is
 * taken from them. If a file cannot be read, nobody knows what it forbids: it throws "claude_rules".
 */
export async function projectRules(...folders) {
  const rules = { deny: [], ask: [] }
  for (const [folder, name] of folders.flatMap(folder => ['settings.json', 'settings.local.json'].map(name => [folder, name]))) {
    try {
      const text = (await readFile(join(folder, '.claude', name), 'utf8')).replace(/^\uFEFF/, '').trim()
      const own = text ? JSON.parse(text)?.permissions : undefined
      for (const kind of ['deny', 'ask']) {
        const list = own?.[kind] ?? []
        if (!Array.isArray(list) || !list.every(rule => typeof rule === 'string')) throw Error('rules')
        rules[kind].push(...list.map(rule => rule.replace(rooted, (_, tool, rest) => `${tool}(${rootOf(folder)}${rest})`)))
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw Error('claude_rules')
    }
  }
  // Windows limits the length of a command line.
  if (JSON.stringify(rules).length > 20_000) throw Error('claude_rules')
  return rules
}

/** Tasks from the terminal keep the permissions of the user. */
export function terminalArguments(rules) {
  return [...userOnly, '--permission-mode', 'default',
    ...(rules.deny.length || rules.ask.length ? ['--settings', JSON.stringify({ permissions: rules })] : [])]
}

/**
 * Tasks from the Windows app. mode is what the user chose for this folder: "read" or "edit". access is the encrypted file
 * with the access of this computer, grant names the workspace.
 */
export function desktopArguments({ mode, access, grant }, rules) {
  if (!['read', 'edit'].includes(mode)) throw Error('approval')
  const helper = [process.execPath, fileURLToPath(new URL('./access-helper.mjs', import.meta.url)), access, grant]
  const servers = { [serverName]: { type: 'http', url: desktopUrl,
    headersHelper: helper.map(part => '"' + part.replaceAll('\\', '/') + '"').join(' ') } }
  const settings = mode === 'read'
    // Asking means no here, even if the user or one of their hooks allows changes. The attempt stays visible.
    ? { permissions: { deny: rules.deny, ask: [...rules.ask, ...changes, 'Bash', 'PowerShell'] } }
    // Codex would run what a file in .codex tells it to. Schedules would outlive the task.
    : { permissions: { ask: rules.ask, deny: [...rules.deny, 'CronCreate',
      'Edit(**/.codex/**)', 'Write(**/.codex/**)', 'Bash(*.codex*)', 'PowerShell(*.codex*)'] },
    // Another entry for Pinbase would work with the access of the user instead of this folder.
    deniedMcpServers: [{ serverUrl: memoryUrl }, ...serverNames.filter(name => name !== serverName).map(name => ({ serverName: name }))] }
  return [...userOnly,
    ...(mode === 'read'
      ? ['--permission-mode', 'dontAsk', '--strict-mcp-config', '--tools', ['Read', 'Glob', 'Grep', ...changes].join(',')]
      : ['--permission-mode', 'acceptEdits']),
    '--mcp-config', JSON.stringify({ mcpServers: servers }), '--settings', JSON.stringify(settings)]
}

/**
 * A call from Pinbase continues a chat of the user, with the access and the rules of the user. It reads the project and
 * answers in the discussion. Anything else ends without a question, also what the user allows in general.
 * servers: the names under which Claude Code can know Pinbase
 */
export function callArguments(rules, servers) {
  return [...userOnly, '--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep',
    '--settings', JSON.stringify({ permissions: rules, allowedMcpServers: servers.map(serverName => ({ serverName })) })]
}

/** What Claude Code has to know beyond the task itself. Without a mode it was started from the terminal. names: see toolNames */
export function claudeNotes(mode, names = toolNames()) {
  return [
    'Before you work on the task, read AGENTS.md in the project folder if it exists and you have not read it in this chat. Its rules apply.',
    ...(mode ? ['For Pinbase use only the MCP server ' + serverName + ' (tools ' + [names.start, names.task].map(tool => `mcp__${serverName}__${tool}`).join(' and ') + ').'] : []),
    ...(mode === 'read' ? ['Commands cannot run here. If the task needs one, say so in finish.'] : [])
  ]
}

const kinds = { COMMAND: ['Bash', 'PowerShell'], FILES: changes, WEB: ['WebFetch', 'WebSearch'] }
/** What was denied if it was only one kind of action. Names of tools and commands stay on this computer. */
export const deniedKind = denied => denied.length ? Object.keys(kinds).find(kind => denied.every(tool => kinds[kind].includes(tool))) : undefined

/** Why Pinbase could not confirm a task that ended normally although a tool was denied. */
export const deniedReason = (mode, denied) => mode === 'read' && denied.some(tool => changes.includes(tool)) ? 'READ_ONLY' : 'APPROVAL'
