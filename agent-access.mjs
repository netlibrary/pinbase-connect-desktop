import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomic, protect } from './mcp-bridge.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')
const valid = key => typeof key === 'string' && /^pbd_[\w-]{43}$/.test(key)

/**
 * Zugang, mit dem Codex unter Pinbase Desktop den Dienst von Pinbase erreicht. Er entsteht auf diesem Rechner, liegt mit DPAPI
 * verschlüsselt in einer Datei und gehört zu genau einer Kopplung. Pinbase erfährt nur seinen Fingerabdruck.
 * Die Datei wird nie gelöscht, nur bei einer neuen Kopplung ersetzt.
 */
export function agentAccess(folder, anchor, token, { seal = protect, write = atomic, now = Date.now } = {}) {
  const file = join(folder, anchor + '.bin')
  const device = sha('access:' + token)
  let loading, retryAt = 0
  const open = async blob => {
    const key = await seal(blob, true)
    if (!valid(key)) throw Error('access_store')
    return key
  }
  async function load() {
    const text = await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e })
    let saved
    // Eine beschädigte Datei nennt keine Kopplung und wird wie die einer früheren behandelt.
    try { saved = JSON.parse(text) } catch {}
    if (saved?.v === 1 && saved.device === device) return open(saved.blob)
    const key = 'pbd_' + randomBytes(32).toString('base64url')
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await write(file, JSON.stringify({ v: 1, device, blob: await seal(key) }))
    // Erst wenn der Zugang nachweislich wieder lesbar ist, darf Pinbase ihn kennen.
    if (await open(JSON.parse(await readFile(file, 'utf8')).blob) !== key) throw Error('access_store')
    return key
  }
  return {
    /** Die verschlüsselte Datei. Claude Code liest den Zugang über access-helper.mjs daraus. */
    file,
    /** Liefert {key, hash} oder wirft „access_store“. Nach einem Fehler dauert es eine Minute bis zum nächsten Versuch. */
    async read() {
      if (!loading) {
        if (now() < retryAt) throw Error('access_store')
        loading = load().then(key => ({ key, hash: sha(key) }))
      }
      try { return await loading } catch {
        loading = undefined
        retryAt = now() + 60_000
        throw Error('access_store')
      }
    }
  }
}
