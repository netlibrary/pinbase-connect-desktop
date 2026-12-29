import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises'
import { installer, ownNode, registerCodex, review, verify } from './mcp-setup.mjs'
import { inside, rpc } from './mcp-bridge.mjs'

const permission = {
  name: 'context7_docs',
  server: 'Context7',
  host: 'mcp.context7.com',
  read: true,
  probe: 'query-docs'
}
function fixture() {
  const place = { id: randomUUID(), projectId: randomUUID(), folder: tmpdir() }
  const job = {
    id: randomUUID(),
    title: 'Project',
    project: place.projectId,
    place: place.id,
    folder: place.folder,
    expires: Date.now() + 100000,
    targets: ['codex', 'claude'].map((tool) => ({ tool, permissions: [permission] }))
  }
  const messages = [],
    reports = [],
    saved = new Map(),
    actions = []
  const app = installer({ anchor: randomUUID(), places: [place] }, (msg) => messages.push(msg), {
    client: async () => true,
    folderCheck: async () => {},
    copy: async () => {},
    fetch: async (_, init) => {
      reports.push(JSON.parse(init.body).mcpReport)
      return { ok: true, json: async () => ({ accepted: true }) }
    },
    configure: async (tool, folder, name) => {
      actions.push([tool, name])
      if (tool === 'claude' && name === 'pinbase-tools') throw Error('conflict')
    },
    verify: async () => 'verified',
    load: async (id) => saved.get(id),
    store: async (id, data) => saved.set(id, data)
  })
  return { place, job, app, actions, messages, reports, saved }
}
test('only accepts an unexpired request for known project, directory and distinct tools', () => {
  const { job, place } = fixture()
  assert.equal(review(job, [place]), place)
  for (const delta of [
    { project: randomUUID() },
    { place: randomUUID() },
    { folder: join(place.folder, 'other') },
    { expires: Date.now() - 1 },
    { title: 'bad\nname' },
    { targets: [job.targets[0], job.targets[0]] }
  ]) {
    assert.throws(() => review({ ...job, ...delta }, [place]))
  }
})
test('polling and stale confirmations cannot install tools', async () => {
  const { job, app, actions, saved } = fixture()
  await app.sync(job, 'device')
  await app.handle({ action: 'mcpInstall', id: randomUUID() })
  await app.sync(null, 'device')
  await app.handle({ action: 'mcpInstall', id: job.id })
  assert.deepEqual(actions, [])
  assert.equal(saved.size, 0)
})
test('separate per-client credentials, one retry for a name conflict, no secrets in UI or reports', async () => {
  const { job, app, actions, messages, reports, saved } = fixture()
  await app.sync(job, 'device')
  await app.handle({ action: 'mcpInstall', id: job.id })
  assert.deepEqual(
    messages.at(-1).targets.map((t) => t.state),
    ['verified', 'conflict']
  )
  await app.handle({ action: 'mcpSeparate', id: job.id })
  assert.deepEqual(
    messages.at(-1).targets.map((t) => t.state),
    ['verified', 'verified']
  )
  assert.deepEqual(actions, [
    ['codex', 'pinbase-tools'],
    ['claude', 'pinbase-tools'],
    ['claude', 'pinbase-tools-2']
  ])
  assert.deepEqual(
    reports.map((r) => r.state),
    ['installing', 'verified', 'installing', 'verified']
  )
  assert.equal(new Set(reports.map((r) => r.hash)).size, 2)
  assert.equal(new Set([...saved.values()].map((s) => s.key)).size, 2)
  assert.doesNotMatch(JSON.stringify({ reports, messages }), /pbmt_/)
})
test('existing access with a missing profile never rotates silently', async () => {
  const { job, app, actions, messages } = fixture()
  job.targets = [{ ...job.targets[0], issued: true }]
  await app.sync(job, 'device')
  await app.handle({ action: 'mcpInstall', id: job.id })
  assert.deepEqual(actions, [])
  assert.equal(messages.at(-1).targets[0].state, 'lost')
})
test('Codex preserves original bytes and refuses to replace a different server', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'pinbase-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await mkdir(join(folder, '.codex'))
  const file = join(folder, '.codex', 'config.toml')
  const original = '[mcp_servers.other]\r\ncommand = "another"\r\n'
  await writeFile(file, original)
  const spec = { command: 'node', args: ['bridge.mjs', 'id'] }
  const undo = await registerCodex(folder, 'pinbase-tools', spec)
  const merged = await readFile(file, 'utf8')
  assert.ok(merged.startsWith(original))
  await registerCodex(folder, 'pinbase-tools', spec)
  await assert.rejects(registerCodex(folder, 'pinbase-tools', { ...spec, command: 'other' }), /conflict/)
  assert.equal(await readFile(file, 'utf8'), merged)
  await undo()
  assert.equal(await readFile(file, 'utf8'), original)
})
test('An own entry whose Node.js is gone gives way to a new one, everything else stays', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'pinbase-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await mkdir(join(folder, '.codex'))
  const file = join(folder, '.codex', 'config.toml')
  const dead = 'C:\\Program Files\\nodejs\\node.exe'
  const spec = { command: 'C:\\Pinbase\\Node\\node.exe', args: ['bridge.mjs', 'id'] }
  for (const [bom, end] of [['', '\n'], ['\ufeff', '\r\n']]) {
    const own = (command) => `[mcp_servers.pinbase-tools]\ncommand = ${JSON.stringify(command)}\nargs = ["bridge.mjs","id"]\n`
    const text = (command) => bom + `# ä\n${own(command)}\n[mcp_servers.other]\ncommand = "x"\n`.replaceAll('\n', end)
    await writeFile(file, text(dead))
    await assert.rejects(registerCodex(folder, 'pinbase-tools', spec), /conflict/)
    await assert.rejects(registerCodex(folder, 'pinbase-tools', { ...spec, args: ['bridge.mjs', 'else'] }, dead), /conflict/)
    const undo = await registerCodex(folder, 'pinbase-tools', spec, dead)
    assert.equal(await readFile(file, 'utf8'), text(spec.command))
    await undo()
    assert.equal(await readFile(file, 'utf8'), text(dead))
  }
})
test('only the official read-only Context7 probe may trigger a documentation call', async () => {
  const methods = []
  const ask = async (_, msg) => {
    methods.push(msg.method)
    return { result: { tools: [{ name: permission.name }], content: [{ type: 'text', text: 'Vue docs' }] } }
  }
  for (const p of [
    { ...permission, read: false },
    { ...permission, host: 'other.invalid' },
    { ...permission, probe: 'write' }
  ]) {
    assert.equal(await verify(null, [p], ask), 'listed')
  }
  assert.equal(await verify(null, [permission], ask), 'verified')
  assert.equal(methods.filter((m) => m === 'tools/call').length, 1)
  await assert.rejects(verify(null, [permission], async () => ({ result: { tools: [] } })))
  await assert.rejects(
    verify(null, [permission], async () => ({
      result: { tools: [permission], content: [{ type: 'text', text: 'Vue rate limit' }] }
    }))
  )
})
test('the bridge restricts the working directory and rejects invalid responses', async () => {
  assert.equal(inside(tmpdir(), join(tmpdir(), 'project')), true)
  assert.equal(inside(tmpdir(), tmpdir().replace(/[\\/]$/, '') + '-other'), false)
  await assert.rejects(
    rpc('test', { id: 1 }, async (url, init) => {
      assert.equal(url, 'https://api.pinbase.app/connect/v1/mcp')
      assert.equal(init.redirect, 'error')
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 2 }) }
    }),
    /response/
  )
})

test('An entry stays ours when Pinbase Desktop runs with another Node.js than before', () => {
  const own = 'C:\\Users\\a\\AppData\\Local\\Pinbase\\Node\\node.exe'
  const installed = 'C:\\Program Files\\nodejs\\node.exe'
  const args = ['C:\\Users\\a\\bridge.mjs', 'f'.repeat(64)]
  const config = { command: own, args }
  for (const command of [own, installed]) {
    assert.ok(ownNode({ command, args }, config, [own, installed]))
    assert.ok(ownNode({ text: `Command: ${command}\n  Args: ${args.join(' ')}` }, config, [own, installed]))
  }
  assert.ok(!ownNode({ command: installed, args }, config, [own]))
  assert.ok(!ownNode({ command: 'C:\\other\\node.exe', args }, config, [own, installed]))
  assert.ok(!ownNode({ command: installed, args: [args[0], 'e'.repeat(64)] }, config, [own, installed]))
  assert.ok(!ownNode({ text: `Command: ${installed}\n  Args: other.mjs` }, config, [own, installed]))
  assert.ok(!ownNode({}, config, [own, installed]))
})
