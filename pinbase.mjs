// Addresses of Pinbase and the names agents know it by. mcp-bridge.mjs is copied and runs on its own,
// so it repeats the address it needs.
export const site = 'https://pinbase.app'
const api = 'https://api.pinbase.app'
/** Where agents reach the memory of Pinbase */
export const memoryUrl = api + '/mcp'
/** The same for Claude Code in the Windows app, limited to one workspace */
export const desktopUrl = memoryUrl + '/desktop'
/** Heartbeat and tasks of this computer */
export const computerUrl = memoryUrl + '/computer'
/** Signals that a workspace should check for work */
export const channelUrl = api.replace(/^http/, 'ws') + '/graphql/agents'

/** Name of the Pinbase server wherever Pinbase Desktop adds it itself */
export const serverName = 'pinbase-agents'
/** What Pinbase Desktop called it up to 1.12.0 */
export const formerName = 'pinbase-memory'
/** Names under which the guides of Pinbase add it, in lower case */
export const serverNames = [serverName, formerName, 'pinbase']
/** Files of Pinbase that hooks of the user start */
export const hookFile = /pinbase-(?:(?:memory|agents)-(?:hook|start|handover)|claude-link)\.mjs/i

// What a server calls its tools depends on its version. The newest name comes first.
const tools = {
  start: ['session_start', 'memory_session_start'],
  task: ['task', 'memory_task'],
  update: ['session_update', 'memory_session_update'],
  preview: ['project_preview', 'memory_briefing']
}
/** Every name of the only two tools a task from Pinbase needs. Permissions cover them all: the server may be updated at any time. */
export const taskTools = [...tools.start, ...tools.task]
/** The only tools of Pinbase a called chat needs to read its messages and to answer */
export const messageTools = ['messages_read', 'message_send']
/** What every line begins with that Pinbase puts into a chat of the user. The hooks tell it from the input of the user by that. */
export const callMark = 'Pinbase · '
/** Whether a tool is the one meant by `kind`, whatever the server calls it */
export const isTool = (kind, name) => tools[kind].includes(name)
/**
 * What a server calls its tools, as {start, task, update, preview}. offered are the names from its tools/list. A tool it
 * does not offer is missing. Without offered nobody could ask the server: then these are the newest names and `note` says so.
 */
export function toolNames(offered) {
  const names = Object.entries(tools).map(([kind, all]) => [kind, offered ? all.find(name => offered.includes(name)) : all[0]])
  return { ...Object.fromEntries(names.filter(([, name]) => name)), ...(offered ? {} : { note: 'If Pinbase does not offer ' +
    `${tools.start[0]} and ${tools.task[0]}, use ${tools.start[1]} and ${tools.task[1]} instead.` }) }
}
/** The names the server at this address uses right now. An error if it does not offer what a task needs. */
export async function askNames(url, headers, fetcher = fetch) {
  const reply = await fetcher(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  })
  if (!reply.ok) throw Error('network')
  const names = toolNames((await reply.json()).result.tools.map(tool => tool.name))
  if (!names.start || !names.task) throw Error('tools')
  return names
}
