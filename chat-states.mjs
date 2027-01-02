import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { processes } from './process-tree.mjs'

// What the hooks of Pinbase have noted of the chats on this computer: which chat it is, where it lies and which program runs it.

export const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)

/** Where the hooks keep their notes. setups is the folder with the setups of Claude Code. */
export async function stateFolders(setups) {
  const own = setups ? await readdir(setups).catch(() => []) : []
  return [join(homedir(), '.pinbase', 'agents', 'sessions'), ...own.filter(uuid).map(id => join(setups, id, 'sessions'))]
}

const read = async file => {
  // A file that cannot be read says nothing.
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return {} }
}
const files = async (dir, end) => (await readdir(dir).catch(() => []))
  .filter(name => /^[a-f0-9]{64}\./.test(name) && name.endsWith(end)).map(name => join(dir, name))

/** The notes that match, as {id, client, chat, cwd, start, process, transcript, file, saved}. id is the session in Pinbase. */
export async function chatStates(folders, match) {
  const found = []
  for (const file of (await Promise.all(folders.map(dir => files(dir, '.json')))).flat()) {
    const state = await read(file)
    if (match(state)) found.push({ ...state, file, saved: await stat(file).then(s => s.mtimeMs, () => 0) })
  }
  return found
}

/**
 * Whether the program of a chat still has it open. A later process with the same number is another program. If a hook of the
 * program waits beside another chat, the program has left this one, for example after /clear. Throws if no program is noted.
 */
export async function isOpen({ process: pid, file, saved }, list = processes) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('process')
  if (!(await list()).some(p => p.pid === pid && p.start <= saved)) return false
  const waiting = await files(dirname(file), '.wait')
  const own = basename(file, '.json') + '.wait'
  if (waiting.some(other => basename(other) === own)) return true
  return !(await Promise.all(waiting.map(read))).some(other => other.program === pid)
}

/** Whether a chat of Claude Code is open in any program the hooks know of */
export async function isChatOpen(chat, setups, list) {
  for (const state of await chatStates(await stateFolders(setups), s => s.chat === chat && s.process)) {
    if (await isOpen(state, list)) return true
  }
  return false
}
