import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? 'C:/projekte/netlib/wt-417/frontend/package.json')('playwright')

/** A browser nobody sees, with the same switches as in ChatPage.cs. The whole one, because the small one treats frames differently. */
export const launchBrowser = options => chromium.launch({ headless: true, channel: 'chromium', ...options,
  args: ['--webrtc-ip-handling-policy=disable_non_proxied_udp', '--proxy-server=127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND'] })

const ui = new URL('../ui/', import.meta.url)
const ofDrawing = url => /^https:\/\/[^/]+\.pinbase-drawing\.example\//.test(url)

/** WebView2 hands messages over as text, in both directions. A frame has its own way, which nobody listens to. */
function webview() {
  if (window !== top) return
  const listeners = []
  window.chrome = Object.assign(window.chrome ?? {}, {
    webview: { postMessage: text => window.sayToHost(text), addEventListener: (type, listener) => listeners.push(listener) }
  })
  window.hearFromHost = data => listeners.forEach(listener => listener({ data }))
}

/**
 * The page in a browser, with everything around it that ChatHost.cs does in the app.
 * core: { write(line), listen(take) }. picks(message) answers the dialogs of Windows with paths, [] means cancelled.
 */
export async function openWindow(context, { core, picks = () => [], dark = false }) {
  const site = JSON.parse(readFileSync(new URL('site.json', ui)))
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const seen = { urls: [], consoles: [], states: [], notices: [], zooms: [], strays: [], errors: [], dropped: [], ready: 0, retries: 0 }
  const files = new Map()
  let fileId = 0

  const say = text => page.evaluate(data => window.hearFromHost(data), text).catch(() => {})
  const hosts = {
    pick({ id, kind, for: owner }, message) { connect.core.write(JSON.stringify({ host: 'picked', id, kind, ...(owner && { for: owner }), paths: picks(message) })) },
    paste({ id, for: owner }, message) { connect.core.write(JSON.stringify({ host: 'picked', id, kind: 'files', for: owner, paths: picks(message) })) },
    url({ url }) { seen.urls.push(url) },
    zoom({ value }) { seen.zooms.push(value) },
    ready() { seen.ready++ },
    retry() { seen.retries++ }
  }
  const fromCore = {
    console(message) { seen.consoles.push(message) },
    state(message) { seen.states.push(message) },
    notice(message) { seen.notices.push(message) },
    file(message) { files.get(message.id)?.(message) }
  }
  function connect(next) {
    connect.core = next
    next.listen(line => {
      if (connect.core !== next) return
      if (!line.startsWith('{"host":"')) return say(line)
      const message = JSON.parse(line)
      fromCore[message.host]?.(message)
    })
  }

  await page.exposeBinding('sayToHost', (source, text) => {
    if (text.startsWith('{"id":')) return connect.core.write(JSON.stringify({ page: text }))
    const message = text.startsWith('{"host":"') ? JSON.parse(text) : {}
    if (Object.hasOwn(hosts, message.host)) hosts[message.host](message, message)
    else seen.dropped.push(text)
  })
  await page.addInitScript(webview)
  await page.route('**', async route => {
    const url = route.request().url()
    if (url.startsWith(site.origin)) {
      const name = new URL(url).pathname.slice(1) || 'index.html'
      if (!Object.hasOwn(site.files, name)) {
        seen.strays.push(url)
        return route.fulfill({ status: 404 })
      }
      return route.fulfill({ body: readFileSync(new URL(name, ui)), headers: { 'content-type': site.files[name], 'content-security-policy': site.csp } })
    }
    if (ofDrawing(url)) {
      const id = ++fileId
      const { status, type, headers, body } = await new Promise(resolve => {
        files.set(id, resolve)
        connect.core.write(JSON.stringify({ host: 'file', id, path: new URL(url).pathname }))
      })
      return route.fulfill({ status, headers: { ...headers, 'content-type': type ?? '' }, body: Buffer.from(body ?? '', 'base64') })
    }
    seen.strays.push(url)
    return route.abort()
  })
  page.on('pageerror', error => seen.errors.push(String(error)))
  // A drawing may say what it wants.
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type()) && !ofDrawing(message.location().url)) seen.errors.push(message.text())
  })
  connect(core)
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
  await page.goto(site.origin)
  return {
    page, seen, say,
    /** The core was started again. */
    restart(next) {
      connect(next)
      return say('{"on":"core"}')
    },
    close: () => page.close()
  }
}
