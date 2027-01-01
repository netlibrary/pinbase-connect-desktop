import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localAgent } from './agent.mjs'
import { tokens } from './budget.mjs'
import { openFolder } from './folder.mjs'
import { openModel } from './ollama.mjs'

export const call = (name, args) => ({ function: { name, arguments: args } })
export const read = (path, more) => ({ calls: [call('read_file', { path, ...more })] })
/** An agent with the answers of fakeOllama. events has what it reports. root and messages open a chat again. */
export async function agent(t, answers, { files = {}, size = 16_384, allow, limits, server, root, messages } = {}) {
  if (!root) {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pinbase-agent-')))
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  }
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data)
  const fake = await fakeOllama(t, answers, server)
  const ai = await openModel({ model: 'klein', url: fake.url, size })
  const events = [], me = localAgent({ ai, folder: openFolder(root), allow, limits, messages, emit: e => events.push(e) })
  return { ...fake, me, events, root, of: type => events.filter(e => e.type === type),
    text: () => events.filter(e => e.type === 'text').map(e => e.text).join('') }
}

/**
 * An Ollama for tests. Every answer is {text, thinking, calls, delay, hang, reason} or a function of the request.
 * Like the real one it cuts off old messages silently if a request does not fit.
 * layers are the parts of a model that is not there yet, as {digest: bytes}. pull(done, digest) can stop the download by
 * returning {error}, {drop} or {hang}. What is loaded stays for the next time. have counts it.
 * version can be a function, name is the one model it has.
 */
export async function fakeOllama(t, answers, { model = {}, files, share = () => 1, layers, pull = () => {}, version = '0.9.6', name = 'klein' } = {}) {
  const requests = [], loads = [], kept = [], cut = [], closed = [], pulls = [], have = {}
  let nr = 0, loaded = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const json = value => res.end(JSON.stringify(value))
    const request = body ? JSON.parse(body) : {}
    if (req.url === '/api/version') return json({ version: typeof version === 'function' ? version() : version })
    if (req.url === '/api/ps') return json({ models: loaded })
    if (req.url === '/api/tags') return json({ models: files ?? (layers ? [] : [{ name, size: 5e9 }]) })
    if (req.url === '/api/pull') {
      pulls.push(request)
      const line = value => res.write(JSON.stringify(value) + '\n')
      line({ status: 'pulling manifest' })
      for (const [digest, total] of Object.entries(layers)) {
        const status = 'pulling ' + digest.slice(7, 19)
        line({ status, digest, total, ...(have[digest] ? { completed: have[digest] } : {}) })
        while ((have[digest] ??= 0) < total) {
          const stop = await pull(have[digest], digest)
          if (stop?.error) { line({ error: stop.error }); return res.end() }
          if (stop?.drop) return res.destroy()
          if (stop?.hang) return res.on('close', () => closed.push('pull'))
          have[digest] = Math.min(total, have[digest] + Math.ceil(total / 4))
          line({ status, digest, total, completed: have[digest] })
          await new Promise(setImmediate)
        }
      }
      for (const status of ['verifying sha256 digest', 'writing manifest', 'success']) line({ status })
      layers = undefined
      return res.end()
    }
    if (req.url === '/api/show') {
      if (request.model !== name || layers) return res.writeHead(404).end('{"error":"model not found"}')
      return json({ capabilities: ['completion', 'tools', 'thinking'], model_info: {}, ...model })
    }
    kept.push(request.keep_alive)
    if (!request.messages.length) {
      const size = request.options.num_ctx
      loads.push(size)
      loaded = [{ name, size: 100, size_vram: 100 * share(size) }]
      return json({ done: true, done_reason: 'load' })
    }
    requests.push(request)
    let list = request.messages, prompt
    const measure = () => Math.round(0.8 * (tokens(JSON.stringify(request.tools ?? [])) + tokens(JSON.stringify(list))))
    while ((prompt = measure()) > request.options.num_ctx && list.length > 2) list = [list[0], ...list.slice(2)]
    if (list.length < request.messages.length) cut.push(requests.length)
    const next = typeof answers === 'function' ? answers : answers[Math.min(nr, answers.length - 1)]
    const answer = { ...typeof next === 'function' ? await next(request, nr++) : (nr++, next) }
    res.on('close', () => { if (!res.writableEnded) closed.push(requests.length) })
    if (answer.status) return res.writeHead(answer.status).end(JSON.stringify({ error: answer.error ?? 'x' }))
    // Models that are read here write their calls into the text.
    if (answer.calls && model.template) {
      answer.text = (answer.text ?? '') + answer.calls.map(c => `<tool_call>\n${JSON.stringify(c.function)}\n</tool_call>`).join('\n')
      delete answer.calls
    }
    const line = value => res.write(JSON.stringify(value) + '\n')
    const pieces = text => String(text ?? '').match(/[^]{1,40}/g) ?? []
    for (const thinking of pieces(answer.thinking)) line({ message: { role: 'assistant', content: '', thinking }, done: false })
    if (answer.error) { line({ error: answer.error }); return res.end() }
    // Split in the middle of a character on purpose
    for (const content of pieces(answer.text)) {
      const bytes = Buffer.from(JSON.stringify({ message: { role: 'assistant', content }, done: false }) + '\n')
      res.write(bytes.subarray(0, 60))
      await new Promise(setImmediate)
      res.write(bytes.subarray(60))
    }
    if (answer.delay) await new Promise(resolve => setTimeout(resolve, answer.delay))
    if (answer.hang) return
    if (answer.drop) return res.destroy()
    if (answer.calls) line({ message: { role: 'assistant', content: '', tool_calls: answer.calls }, done: false })
    line({ message: { role: 'assistant', content: '' }, done: true, done_reason: answer.reason ?? 'stop',
      prompt_eval_count: answer.prompt ?? prompt, eval_count: answer.count ?? tokens((answer.text ?? '') + (answer.thinking ?? '') + JSON.stringify(answer.calls ?? '')) })
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { url: 'http://127.0.0.1:' + server.address().port, requests, loads, kept, cut, closed, pulls, have }
}
