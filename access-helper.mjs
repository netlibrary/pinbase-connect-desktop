import { readFile } from 'node:fs/promises'
import { protect } from './mcp-bridge.mjs'

// Claude Code starts this program for every connection to Pinbase and reads the headers from its output. The
// credential is in neither the arguments nor the environment of Claude Code, only the path of its encrypted file.
const [file, grant] = process.argv.slice(2)
try {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(grant)) throw Error('grant')
  const key = await protect(JSON.parse(await readFile(file, 'utf8')).blob, true)
  if (!/^pbd_[\w-]{43}$/.test(key)) throw Error('access_store')
  process.stdout.write(JSON.stringify({ Authorization: 'Bearer ' + key, 'Pinbase-Grant': grant }))
} catch {
  // Without output Claude Code reports the server as unavailable. Nothing about the file leaves this process.
  process.exitCode = 1
}
