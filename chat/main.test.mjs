import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { workspace } from './test/client.mjs'

const at = name => fileURLToPath(new URL(name, import.meta.url))

/** A core as its own process: {child, ask, host, messages, ended} */
function start(args, env = process.env) {
  const child = spawn(process.execPath, args, { env, windowsHide: true })
  const messages = [], errors = []
  let rest = Buffer.alloc(0), id = 0
  child.stdout.on('data', chunk => {
    rest = Buffer.concat([rest, chunk])
    for (let end; (end = rest.indexOf(10)) >= 0; rest = rest.subarray(end + 1)) messages.push(JSON.parse(rest.subarray(0, end).toString()))
  })
  child.stderr.on('data', chunk => errors.push(String(chunk)))
  const until = async test => {
    for (const end = Date.now() + 10_000; Date.now() < end; await delay(5)) {
      const found = test()
      if (found) return found
    }
    throw Error('timeout: ' + test + '\n' + errors.join(''))
  }
  const host = m => child.stdin.write(JSON.stringify(m) + '\n')
  const answer = async id => {
    const { ok, error } = await until(() => messages.find(m => m.re === id))
    if (error) throw Error(error)
    return ok
  }
  return { child, messages, errors, until, host,
    ended: new Promise(resolve => child.once('exit', resolve)),
    ask(action, fields = {}) {
      host({ page: JSON.stringify({ id: ++id, do: action, ...fields }) })
      return answer(id)
    },
    pick(path) {
      host({ host: 'picked', id: ++id, kind: 'folder', paths: [path] })
      return answer(id)
    } }
}
async function chat(core, project, text) {
  await core.ask('hello')
  const { pick } = await core.pick(project)
  const { chat } = await core.ask('chat.create', { project: null, pick, agent: 'claude', rights: 'ask', text, files: [] })
  await core.ask('chat.open', { chat: chat.id })
  return chat.id
}
const serve = root => start([at('./test/serve.mjs'), '--root', root])

test('Hart beendet mitten in der Antwort: danach stehen Verlauf und Karte da und es geht weiter', async t => {
  const { root, project } = workspace(), first = serve(root)
  t.after(() => first.child.kill())
  const id = await chat(first, project, '#langsam Grüße\u2028aus zwei Zeilen')
  await first.until(() => first.messages.some(m => m.on === 'text'))
  first.child.kill('SIGKILL')
  await first.ended
  const next = serve(root)
  t.after(() => next.child.kill())
  const hello = await next.ask('hello')
  assert.deepEqual([hello.chats[0].id, hello.chats[0].state, hello.chats[0].why], [id, 'held', 'broken'])
  const { items } = await next.ask('chat.open', { chat: id })
  assert.deepEqual(items.map(item => item.text ?? item.code), ['#langsam Grüße\u2028aus zwei Zeilen', 'broken'])
  await next.ask('chat.send', { chat: id, text: 'Weiter', files: [] })
  await next.until(() => next.messages.some(m => m.on === 'chat' && m.chat.state === 'idle'))
  next.host({ host: 'quit' })
  assert.equal(await next.ended, 0)
  assert.deepEqual(next.errors, [])
})

test('Beenden und ein verschwundenes Fenster speichern „angehalten“ und enden mit 0', async t => {
  for (const leave of [core => core.host({ host: 'quit' }), core => core.child.stdin.end(), core => { core.child.stdout.destroy(); core.host({ host: 'quit' }) }]) {
    const { root, project } = workspace(), core = serve(root)
    t.after(() => core.child.kill())
    const id = await chat(core, project, '#langsam')
    leave(core)
    assert.equal(await core.ended, 0)
    const next = serve(root)
    t.after(() => next.child.kill())
    assert.equal((await next.ask('hello')).chats[0].state, 'idle')
    assert.equal((await next.ask('chat.open', { chat: id })).items.at(-1).code, 'stopped')
    next.child.stdin.end()
    await next.ended
  }
})

test('Der Kern räumt seine Umgebung auf, bevor irgendetwas anderes lädt', async t => {
  const { base, root } = workspace(), home = join(base, 'heim')
  mkdirSync(home)
  // Nothing of the real user: neither programs nor settings. Codex is found without a PATH too, unless there is one that comes first.
  writeFileSync(join(home, 'codex.exe'), '')
  const env = { SystemRoot: process.env.SystemRoot, TEMP: base, USERPROFILE: home, HOME: home, PATH: home, CLAUDE_CONFIG_DIR: home, CODEX_HOME: home, Anthropic_Api_Key: 'sk-erfunden-0815', ANTHROPIC_AUTH_TOKEN: ' ', CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1', CLAUDE_CODE_SESSION_ID: 'x', CODEX_THREAD_ID: 'x', PINBASE_TOKEN: 'x', webview2_user_data_folder: 'x',
    ANTHROPIC_BASE_URL_KEPT: 'x' }
  const code = `process.argv.push('--root', ${JSON.stringify(root)}, '--lang', 'en'); await import(${JSON.stringify(new URL('./main.mjs', import.meta.url).href)});
    console.log(JSON.stringify({ names: Object.keys(process.env) }))`
  const core = start(['--input-type=module', '-e', code], env)
  t.after(() => core.child.kill())
  const { names } = await core.until(() => core.messages.find(m => m.names))
  assert.deepEqual(names.filter(name => /^(anthropic|claudecode|claude_code_|codex_|pinbase_|webview2_)/i.test(name)).sort(), ['ANTHROPIC_BASE_URL_KEPT', 'CODEX_HOME', 'PINBASE_CHAT'])
  const hello = await core.ask('hello')
  assert.deepEqual([hello.lang, hello.agents.map(agent => agent.agent)], ['en', ['claude', 'codex', 'local']])
  // The window learns that there is a key, and nothing more about it.
  assert.deepEqual(hello.agents.map(({ key, choice }) => [key, choice]), [[true, null], [undefined, undefined], [undefined, undefined]])
  await core.until(() => core.messages.some(m => m.on === 'agents' && m.agents.every(({ agent, state }) => state === (agent === 'codex' ? 'failed' : 'missing'))))
  core.child.stdin.end()
  assert.equal(await core.ended, 0)
  assert.equal(JSON.stringify([core.messages, core.errors]).includes('erfunden'), false)
})

test('Ohne Ordner oder Sprache startet nichts', async () => {
  for (const args of [[], ['--root', 'x'], ['--root', 'x', '--lang', 'fr']]) {
    const core = start([at('./main.mjs'), ...args])
    assert.equal(await core.ended, 2)
    assert.deepEqual(core.messages, [])
  }
})
