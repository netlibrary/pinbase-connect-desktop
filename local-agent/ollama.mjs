import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { Readable } from 'node:stream'
import { json } from 'node:stream/consumers'
import { promisify } from 'node:util'
import { readsHere } from './calls.mjs'

/** What went wrong, as one of the reasons in reasons.mjs */
export class Trouble extends Error {}

/** No answer is ever this long, in bytes. Whoever sends more is broken and would only fill the memory. */
const longest = 4 * 2 ** 20
/**
 * So long a model stays on the graphics card after its last answer. It covers reading an answer and writing the next message,
 * and loading it again takes only seconds. Ollama itself would keep it for five minutes.
 */
export const keepMs = 120_000
const keep = { keep_alive: keepMs / 1000 }
const local = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
/** The way to the Ollama on this computer. An address elsewhere is refused, chats stay here. */
export function ollama(url = 'http://127.0.0.1:11434', fetcher = fetch) {
  if (!local.test(url)) throw Error('address')
  async function call(path, body, signal) {
    let response
    try {
      response = await fetcher(url + path, { method: body ? 'POST' : 'GET', redirect: 'error', signal,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    } catch (error) {
      signal?.throwIfAborted()
      throw new Trouble('offline', { cause: error })
    }
    // Node 22 forgets the signal of a fetch when it cleans up its memory. The stream keeps it.
    if (response.ok) return Readable.fromWeb(response.body, { signal })
    const text = await response.text().catch(() => '')
    throw new Trouble(response.status === 404 && path !== '/api/pull' ? 'missing' : /exceeds.*context|context length/i.test(text) ? 'full' : 'failed', { cause: text.slice(0, 500) })
  }
  return {
    async version(signal) { return String((await json(await call('/api/version', undefined, signal))).version) },
    async show(model, signal) { return json(await call('/api/show', { model }, signal)) },
    async loaded(signal) { return (await json(await call('/api/ps', undefined, signal))).models ?? [] },
    async files(signal) { return (await json(await call('/api/tags', undefined, signal))).models ?? [] },
    /** Loads the model without asking it anything. */
    async load(model, size, signal) {
      await json(await call('/api/chat', { model, messages: [], stream: false, options: { num_ctx: size }, ...keep }, signal))
    },
    /** The answer piece by piece, as Ollama sends it. The last piece has done. */
    async *chat(request, signal) {
      let done = false
      for await (const piece of pieces(await call('/api/chat', { ...request, stream: true, ...keep }, signal), signal, longest)) {
        done ||= !!piece.done
        yield piece
      }
      if (!done) throw new Trouble('offline')
    },
    /** What Ollama says while it downloads a model. It ends the download when signal does. */
    async *pull(model, signal) { yield* pieces(await call('/api/pull', { model, stream: true }, signal), signal) }
  }
}

/** The JSON lines of an answer. most limits all of them together, and one line always has the limit of an answer. */
async function* pieces(answer, signal, most = Infinity) {
  const decoder = new TextDecoder()
  let rest = '', size = 0
  try {
    for await (const bytes of answer) {
      if ((size += bytes.length) > most || rest.length > longest) throw new Trouble('failed', { cause: 'too much' })
      const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n')
      rest = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        const piece = JSON.parse(line)
        if (piece.error) throw new Trouble('failed', { cause: String(piece.error).slice(0, 500) })
        yield piece
      }
    }
  } catch (error) {
    signal?.throwIfAborted()
    throw error instanceof Trouble ? error : new Trouble('offline', { cause: error })
  }
}

/** What is behind an error of a download. Ollama only has words for it. A full disk comes first, it ends as a failed connection. */
const troubles = [
  ['space', /no space left|not enough space|disk (is )?full|quota exceeded|speicherplatz/i],
  ['old', /newer version of ollama/i],
  ['unknown', /file does not exist|model.*not found|invalid model name/i],
  ['internet', /dial tcp|lookup|no such host|time(d )?out|connection|network|tls|certificate|\beof\b|max retries|deadline/i]
]
/**
 * Downloads a model, only when somebody calls it for the user. Nothing else in here ever does.
 * progress({state, done, total}) gets bytes over all parts known so far: Ollama names them one after another, so total can
 * still grow. state is loading or checking. After an end in between, the next call goes on where this one stopped.
 * Throws Trouble with one of the reasons in reasons.mjs, stopped after signal.
 */
export async function pullModel({ model, url, server = ollama(url), signal, progress = () => {}, every = 200 }) {
  const parts = new Map()
  let good = false, said = 0, before
  const tell = state => {
    const now = Date.now()
    if (state === before && now - said < every) return
    said = now
    before = state
    const sum = name => [...parts.values()].reduce((n, part) => n + part[name], 0)
    progress({ state, done: sum('done'), total: sum('total') })
  }
  try {
    for await (const { status, digest, total, completed } of server.pull(model, signal)) {
      if (digest && Number.isFinite(total) && total > 0) {
        // The number of a part never goes back, not even if Ollama loads a piece of it again.
        parts.set(digest, { total, done: Math.min(total, Math.max(Number.isFinite(completed) ? completed : 0, parts.get(digest)?.done ?? 0)) })
        tell('loading')
      } else if (/^verifying/.test(status)) {
        for (const part of parts.values()) part.done = part.total
        tell('checking')
      }
      if (status === 'success') good = true
    }
  } catch (error) {
    if (signal?.aborted) throw new Trouble('stopped')
    if (!(error instanceof Trouble) || error.message !== 'failed') throw error
    throw new Trouble(troubles.find(([, rule]) => rule.test(error.cause))?.[0] ?? 'failed', { cause: error.cause })
  }
  if (!good) throw new Trouble('offline')
}

/** Free memory of the graphics card in bytes, undefined if nobody knows */
export async function freeGraphics(exec = promisify(execFile)) {
  const program = process.platform === 'win32' ? win32.join(process.env.SystemRoot, 'System32', 'nvidia-smi.exe') : 'nvidia-smi'
  try {
    const { stdout } = await exec(program, ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 10_000 })
    const free = stdout.split('\n').map(line => parseInt(line, 10)).filter(Number.isFinite)
    return free.length ? Math.max(...free) * 2 ** 20 : undefined
  } catch { return undefined }
}

export const sizes = [32_768, 24_576, 16_384, 12_288, 8192]
/** Stays free for the other programs on this computer */
const spare = 2 * 2 ** 30
/**
 * How much text the model holds at once: the largest size that fits on the graphics card with room for everything else.
 * If something is unknown it is the smallest one.
 */
export function chooseSize({ info = {}, bytes, free }) {
  const kind = info['general.architecture'], of = name => info[`${kind}.${name}`]
  const smallest = sizes.at(-1), longest = of('context_length') ?? smallest
  const heads = of('attention.head_count'), kv = of('attention.head_count_kv') ?? heads
  const width = of('attention.key_length') ?? of('embedding_length') / heads
  // Two values of two bytes for every layer, head and dimension
  const each = of('block_count') * kv * width * 4
  // Measured with qwen3:8b: computing takes almost half as much again as the text itself.
  const fits = size => free !== undefined && bytes > 0 && each > 0 && bytes + each * size * 1.5 + spare <= free
  return sizes.find(size => size <= longest && fits(size)) ?? Math.min(smallest, longest)
}

/**
 * Gets a model ready. size fixes how much it holds, otherwise it is chosen. If part of it does not fit on the graphics
 * card, a smaller size is tried before it works slowly.
 */
export async function openModel({ model, size, url, loadMs = 300_000, server = ollama(url), free = freeGraphics, signal }) {
  const until = AbortSignal.any([AbortSignal.timeout(loadMs), ...(signal ? [signal] : [])])
  const shown = await server.show(model, until)
  // Ollama also offers models that work on foreign computers.
  if (shown.remote_host || shown.remote_model) throw new Trouble('remote')
  if (!shown.capabilities?.includes('tools')) throw new Trouble('tools')
  const find = list => list.find(m => m.name === model || m.model === model)
  let choice = size
  if (!choice) {
    const [room, files, now] = [await free(), find(await server.files(until)), find(await server.loaded(until))]
    // What this model already takes on the card is free for it.
    choice = chooseSize({ info: shown.model_info, bytes: files?.size, free: room === undefined ? undefined : room + (now?.size_vram ?? 0) })
  }
  for (;;) {
    await server.load(model, choice, until)
    const state = find(await server.loaded(until))
    const share = state?.size ? state.size_vram / state.size : 0
    const next = sizes.find(s => s < choice)
    if (size || share >= 1 || !next) return { name: model, size: choice, share, bytes: state?.size, think: shown.capabilities.includes('thinking') || undefined, reads: readsHere(shown.template), chat: server.chat }
    choice = next
  }
}
