import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { adminAccess, adminTarget, dashboardReady, startSsh } from './admin.mjs'
import { receiver } from './device.mjs'

test('local opt-in only accepts an SSH destination, never a command or URL', t => {
  const dir = mkdtempSync(join(tmpdir(), 'admin-fixture-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  assert.equal(adminTarget(dir), null)
  for (const value of ['-option', 'ssh host', 'a:secret@host', 'a\nb', 'https://example.test', 'host;other']) {
    writeFileSync(join(dir,'admin-target.txt'), value)
    assert.equal(adminTarget(dir), null)
  }
  writeFileSync(join(dir,'admin-target.txt'), 'operator@example.test\r\n')
  assert.equal(adminTarget(dir), 'operator@example.test')
})

test('fixed loopback forwarding with non-interactive OpenSSH and no shell', () => {
  startSsh('operator@example.test', (exe,args,opts) => {
    assert.match(exe, /System32[\\/]OpenSSH[\\/]ssh.exe$/)
    assert.equal(opts.shell, false)
    assert.equal(opts.windowsHide, true)
    assert.equal(args.at(-1), 'operator@example.test')
    assert.equal(args[args.indexOf('-L')+1], '127.0.0.1:5100:127.0.0.1:5100')
    for (const flag of ['-N','BatchMode=yes','StrictHostKeyChecking=yes','ExitOnForwardFailure=yes']) {
      assert.ok(args.includes(flag))
    }
  }, 'Windows')
})

test('dashboard check accepts only the local Admin HTML and never follows redirects', async () => {
  for (const [status,type,html,ok] of [
    [200, 'text/html; charset=utf-8', '<title>Pinbase Admin</title>', true],
    [302, 'text/html', '<title>Pinbase Admin</title>', false],
    [200, 'application/json', '<title>Pinbase Admin</title>', false],
    [200, 'text/html', '<title>Other application</title>', false],
  ]) {
    const actual = await dashboardReady(async (url,options) => {
      assert.equal(url,'http://127.0.0.1:5100/')
      assert.equal(options.redirect,'error')
      assert.equal(options.credentials,'omit')
      return new Response(html, {status, headers:{'content-type':type}})
    })
    assert.equal(actual,ok)
  }
})

function fixture(overrides = {}) {
  const events = [], children = []
  const admin = adminAccess('example.test', event => events.push(event), {
    free:async()=>true, ready:async()=>true,
    start: () => {
      const proc = Object.assign(new EventEmitter(), {exitCode:null, killed:false, kill(){this.killed=true}})
      children.push(proc)
      return proc
    }, ...overrides
  })
  return {events, children, admin}
}

test('permission alone never starts a tunnel, double click reuses it and close only stops our process', async () => {
  const {events, children, admin} = fixture()
  await admin.open()
  admin.authorize('true')
  assert.deepEqual(events,[])
  admin.authorize(true)
  assert.equal(children.length,0)
  await Promise.all([admin.open(),admin.open()])
  assert.deepEqual(events.map(x=>x.state),['idle','checking','open'])
  await admin.open()
  assert.equal(children.length,1)
  admin.close()
  assert.ok(children[0].killed)
  await admin.open()
  children[0].emit('exit',0)
  assert.equal(events.at(-1).state,'open')
  admin.authorize(false)
  assert.equal(events.at(-1).state,'hidden')
  assert.ok(children[1].killed)
  await admin.open()
  assert.equal(children.length,2)
})

test('a busy port never opens a browser or takes over an existing tunnel', async () => {
  const {events, children, admin} = fixture({free:async()=>false})
  admin.authorize(true)
  await admin.open()
  assert.equal(children.length,0)
  assert.equal(events.at(-1).reason,'busy')
  admin.authorize(false)
})

test('withdrawal during a probe discards late results, expiry closes open tunnels', async () => {
  const probe = Promise.withResolvers()
  const {events, children, admin} = fixture({ready:()=>probe.promise,leaseMs:100})
  admin.authorize(true)
  const pending = admin.open()
  await Promise.resolve()
  admin.authorize(false)
  probe.resolve(true)
  await pending
  assert.ok(children[0].killed)
  assert.equal(events.at(-1).state,'hidden')
  assert.equal(events.some(e=>e.state==='open'),false)
  admin.authorize(true)
  await admin.open()
  await wait(140)
  assert.equal(events.at(-1).state,'hidden')
  assert.ok(children[1].killed)
})

test('an unreachable dashboard and ssh launch failure are distinct and never open a browser', async () => {
  const timeout = fixture({timeoutMs:0})
  timeout.admin.authorize(true)
  await timeout.admin.open()
  assert.equal(timeout.events.at(-1).reason,'unreachable')
  assert.ok(timeout.children[0].killed)
  timeout.admin.authorize(false)
  const probe = Promise.withResolvers()
  const {admin, children, events} = fixture({ready:()=>probe.promise})
  admin.authorize(true)
  const pending = admin.open()
  await Promise.resolve()
  children[0].emit('error', {code:'ENOENT'})
  probe.resolve(true)
  await pending
  assert.equal(events.at(-1).reason,'missing')
  assert.equal(events.some(e=>e.state==='open'),false)
  admin.authorize(false)
})

test('a Windows heartbeat carries only the capability, old servers and revocation hide it', async () => {
  const place={id:randomUUID(), projectId:randomUUID(), folder:process.cwd()}
  const cfg={anchor:place.id, places:[place], tool:'codex', taskApprovals:[]}
  const {admin, children, events} = fixture()
  const desktop = {admin,sync(){},declined:()=>[]}
  let response
  const device = receiver(cfg,undefined,async (_,opts)=>{
    const payload = JSON.parse(opts.body)
    assert.equal(payload.adminMenu,true)
    assert.equal(opts.body.includes('example.test'),false)
    return response
  },desktop)
  const poll = async props => {
    response = Response.json({enabled:[],desktop:'windows',...props})
    await device.poll('test')
  }
  await poll({adminMenu:'true'})
  await poll({adminMenu:true,desktop:'console'})
  assert.deepEqual(events,[])
  await poll({adminMenu:true})
  await admin.open()
  await poll({})
  assert.equal(events.at(-1).state,'hidden')
  assert.ok(children[0].killed)
  await poll({adminMenu:true})
  response=new Response(null,{status:401})
  assert.equal(await device.poll('test'),false)
  assert.equal(events.at(-1).state,'hidden')
  device.close()
})
