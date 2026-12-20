import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { connectCodex } from './codex-client.mjs'

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const origin = 'https://pinbase.app'

export function validTask(input, projectId) {
  return input?.projectId === projectId && uuid(projectId) && uuid(input.id) && uuid(input.version)
    && (input.roleId === null || uuid(input.roleId)) && typeof input.reply === 'boolean'
    && (input.free === true
      ? input.repo == null && input.number == null && input.description == null
      : typeof input.repo === 'string' && /^[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/i.test(input.repo)
        && Number.isSafeInteger(input.number) && input.number > 0)
}

// Nur solange das Terminal offen ist. Projekt und Arbeitsordner legt der lokale Nutzer fest.
export async function listen(projectId, codex) {
  if (!uuid(projectId)) throw new Error('project')
  const pairing = randomBytes(24).toString('hex')
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    const end = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.headers.origin !== origin
      || !['/check', '/start'].includes(req.url)) return end(403)
    res.setHeader('Access-Control-Allow-Origin', origin)
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST')
      res.setHeader('Access-Control-Allow-Headers', 'content-type, x-pinbase-pair')
      res.setHeader('Access-Control-Allow-Private-Network', 'true')
      return end(204)
    }
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json'
      || req.headers['x-pinbase-pair'] !== pairing) return end(403)
    try {
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 1024) return end(413)
      }
      const input = JSON.parse(raw)
      if (input.projectId !== projectId) return end(403)
      if (req.url === '/check') return end(200, { folder: process.cwd() })
      if (!validTask(input, projectId)) return end(400)
      end(200, { threadId: await codex.dispatch(input) })
    } catch (error) {
      const state = ['busy', 'duplicate', 'unknown'].includes(error.message) ? error.message : 'unavailable'
      end(409, { state })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return { code: server.address().port + '.' + pairing, close: () => server.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const projectId = process.argv[2]
  if (!uuid(projectId)) {
    console.error('node pinbase-codex.mjs <Projekt-ID aus der Übersicht>')
    process.exitCode = 1
  } else {
    const codex = await connectCodex(process.cwd())
    const local = await listen(projectId, codex)
    console.log('Pinbase · ' + process.cwd() + '\nKopplungscode für diesen Browser-Tab · ' + local.code)
    console.log('Nur auf pinbase.app verwenden. Strg+C beendet die Verbindung.')
    process.once('SIGINT', () => { local.close(); codex.close() })
  }
}
