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

/** Name of the Pinbase server in Codex */
export const serverName = 'pinbase-memory'
export const sessionTool = 'memory_session_start'
export const taskTool = 'memory_task'
/** The only two tools a task from Pinbase needs */
export const taskTools = [sessionTool, taskTool]
