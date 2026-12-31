// The page in a browser nobody sees. By hand: node --test chat/test/ui.e2e.mjs
// PICTURES=<folder> keeps a picture of every scene, light, dark, English and in every width.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startCore } from '../core.mjs'
import { workspace } from './client.mjs'
import { fakeAgent, puppet } from './fake-agent.mjs'
import { sceneCore, scenes, folderPicks } from './scenes.mjs'
import { chromium, openWindow } from './window.mjs'

const pictures = process.env.PICTURES
if (pictures) mkdirSync(pictures, { recursive: true })
const full = { width: 1440, height: 900 }
const LONG = 'C:\\Users\\beispiel\\Dokumente\\Unterlagen für den Verein 2026 und 2027\\Entwürfe und Korrekturen\\vereinsseite'
let browser
before(async () => { browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] }) })
after(() => browser.close())

const clean = ({ seen }) => {
  assert.deepEqual(seen.errors, [])
  assert.deepEqual(seen.strays, [])
  assert.deepEqual(seen.dropped, [])
}

/** Opens a scene as it was drawn and hands it to look(window, core). */
async function show(name, look, { viewport = full, picture, act = true, ...options } = {}) {
  const context = await browser.newContext({ viewport, ...options.context })
  const scene = { ...scenes[name], ...options.scene }
  const core = sceneCore(scene)
  const window = await openWindow(context, { core, picks: folderPicks, dark: options.dark ?? scene.dark })
  try {
    await window.page.waitForSelector('.columns')
    await window.page.evaluate(() => document.fonts.ready)
    if (act) await scene.act?.(window.page)
    await window.page.waitForTimeout(100)
    if (pictures) await window.page.screenshot({ path: join(pictures, `${[name, picture].filter(Boolean).join('-')}.png`) })
    await look(window, core)
    clean(window)
  } finally {
    await context.close()
  }
}

/** The page with the real core, whose agent only pretends. */
async function withCore(run, { viewport = full, agent = fakeAgent({ wait: 20 }), ...options } = {}) {
  const { base, root, project } = workspace()
  const context = await browser.newContext({ viewport })
  const listeners = []
  const core = startCore({ root, lang: 'de', agents: { claude: agent }, send: line => listeners.forEach(take => take(line)) })
  try {
    const window = await openWindow(context, { core: { write: line => core.take(line), listen: take => listeners.push(take) }, picks: () => [project], ...options })
    await window.page.waitForSelector('.columns')
    await run(window, { core, project, agent })
    clean(window)
  } finally {
    await context.close()
    await core.close?.()
    await delay(100)
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

/** Starts a first chat through the page. */
async function begin(page, text) {
  await page.getByRole('button', { name: 'Neuer Chat' }).click()
  await page.locator('#folder').click()
  await page.getByLabel('Name des Projekts').waitFor()
  await page.locator('#message').fill(text)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.chat')
}
const write = async (page, text) => {
  await page.locator('#message').fill(text)
  await page.keyboard.press('Enter')
}
/** Allows the question that is shown. Right after it has come up a click does not count yet. */
async function allow(page) {
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Erlauben', exact: true }).click()
}
const answers = (page, n) => page.waitForFunction(n => document.querySelector('.stream').textContent.split('Fertig: ').length === n + 1, n)
const idle = page => page.waitForFunction(() => !document.querySelector('.steps .busy, .ask') && !document.querySelector('.chat-row.on .spin'))

/** Runs in the page: every text with too little contrast to what is behind it */
function weakTexts() {
  const draw = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  const behind = element => {
    const layers = []
    for (let at = element; at; at = at.parentElement) layers.unshift(getComputedStyle(at).backgroundColor)
    return layers
  }
  const luminance = layers => {
    draw.clearRect(0, 0, 1, 1)
    for (const color of layers) { draw.fillStyle = color; draw.fillRect(0, 0, 1, 1) }
    const [r, g, b] = [...draw.getImageData(0, 0, 1, 1).data].map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const out = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const element = walk.currentNode.parentElement
    if (!walk.currentNode.data.trim() || element.closest('.hidden') || !element.getClientRects().length) continue
    const back = behind(element)
    const [a, b] = [luminance([...back, getComputedStyle(element).color]), luminance(back)]
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    if (ratio < 4.5) out.push(`${walk.currentNode.data} ${ratio.toFixed(2)}`)
  }
  return out
}

/** Runs in the page: what cannot be reached or runs out of the window */
function misplaced() {
  const out = []
  if (document.documentElement.scrollWidth > innerWidth || document.body.scrollHeight > innerHeight) out.push('page scrolls')
  for (const part of document.querySelectorAll('.stream, .foot > div, .page > div, .sidebar, .head')) {
    if (part.scrollWidth > part.clientWidth + 1) out.push(`${part.className || part.parentElement.className} ${part.scrollWidth} > ${part.clientWidth}`)
  }
  for (const button of document.querySelectorAll('button:not(:disabled), textarea, input')) {
    if (button.closest('.sidebar') && !document.querySelector('.over') && innerWidth < 760) continue
    if (document.querySelector('.over') && !button.closest('.sidebar')) continue
    if (document.querySelector('.menu') && !button.closest('.menu')) continue
    button.scrollIntoView({ block: 'nearest' })
    const { left, top, width, height } = button.getBoundingClientRect()
    const found = document.elementFromPoint(left + width / 2, top + height / 2)
    if (!found || !button.contains(found) && !found.contains(button)) out.push(`covered: ${button.textContent || button.ariaLabel}`)
    if (left < 0 || left + width > innerWidth + 0.5) out.push(`outside: ${button.textContent || button.ariaLabel}`)
  }
  return out
}

for (const [look, options] of Object.entries({ light: {}, dark: { dark: true }, en: { scene: { lang: 'en', act: undefined } } })) {
  test(`every scene, ${look}`, async t => {
    for (const name of Object.keys(scenes)) {
      await t.test(name, () => show(name, async ({ page }) => {
        assert.deepEqual(await page.evaluate(weakTexts), [])
        assert.deepEqual(await page.evaluate(misplaced), [])
        assert.equal(await page.evaluate(() => document.documentElement.lang), look === 'en' ? 'en' : 'de')
        assert.doesNotMatch(await page.innerText('body'), /undefined|null|NaN|\{\w+\}|\[object/)
      }, { ...options, picture: look === 'light' ? '' : look }))
    }
  })
}

for (const [name, options] of Object.entries({
  1100: { viewport: { width: 1100, height: 800 } }, 760: { viewport: { width: 760, height: 700 } }, 640: { viewport: { width: 640, height: 480 } },
  '200 %': { viewport: { width: 720, height: 450 }, context: { deviceScaleFactor: 2 } },
  '640 at 200 %': { viewport: { width: 320, height: 240 }, context: { deviceScaleFactor: 2 } }
})) {
  test(`every scene, ${name}`, async t => {
    const narrow = options.viewport.width < 760
    for (const scene of Object.keys(scenes)) {
      const act = narrow && scenes[scene].act && (async page => {
        await page.getByRole('button', { name: 'Leiste ausklappen' }).click()
        await scenes[scene].act(page)
      })
      const inside = ['DeskSchritte', 'DeskWeiter', 'noGuard'].includes(scene)
      await t.test(scene, () => show(scene, async ({ page }) => {
        assert.deepEqual(await page.evaluate(misplaced), [])
      }, { ...options, picture: name.replace(/ %/, ''), scene: narrow && !inside ? { act } : {} }))
    }
  })
}

test('the sidebar of a narrow window lies over the chat and leaves after a choice', () => show('DeskChat', async ({ page }) => {
  assert.equal(await page.locator('.sidebar').count(), 0)
  await page.getByRole('button', { name: 'Leiste ausklappen' }).click()
  assert.deepEqual(await page.evaluate(misplaced), [])
  assert.equal(await page.evaluate(() => document.querySelector('.main').getBoundingClientRect().width), 640)
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => !document.activeElement.closest('.main')), 'the chat below cannot be reached')
  }
  await page.getByRole('button', { name: /Startseite/ }).click()
  await page.waitForSelector('.sidebar', { state: 'detached' })
}, { viewport: { width: 640, height: 480 } }))

test('contrast mode of Windows: everything keeps a border and a visible focus', async t => {
  for (const name of ['DeskChat', 'DeskErlauben', 'DeskNeu', 'DeskAnmelden', 'noGuard']) {
    await t.test(name, () => show(name, async ({ page }) => {
      const bare = await page.evaluate(() => [...document.querySelectorAll('.button, .send, .compose, .card, .own, .steps, .field')]
        .filter(element => getComputedStyle(element).borderTopWidth === '0px').map(element => element.className))
      assert.deepEqual(bare, [])
    }, { picture: 'contrast', context: { forcedColors: 'active' } }))
  }
})

test('the focus is always visible', () => show('DeskErlauben', async ({ page }) => {
  const without = []
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const found = await page.evaluate(() => {
      const element = document.activeElement
      if (element === document.body) return ''
      const around = element.closest('.compose, .search')
      const shown = getComputedStyle(element).outlineStyle !== 'none' && getComputedStyle(element).outlineWidth !== '0px' ||
        element.matches('textarea, input') && around && getComputedStyle(around).boxShadow.includes('inset')
      return shown ? '' : element.outerHTML.slice(0, 120)
    })
    if (found) without.push(found)
  }
  assert.deepEqual(without, [])
}))

test('a whole chat with nothing but the keyboard', () => withCore(async ({ page }, { project }) => {
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key) }
  const focused = () => page.evaluate(() => document.activeElement.matches('body, section, div') ? '' : document.activeElement.textContent || document.activeElement.ariaLabel || document.activeElement.id)
  const until = async (key, name) => {
    for (let i = 0; i < 40; i++) {
      if ((await focused()).includes(name)) return
      await press(key)
    }
    assert.fail(`no way to ${name}`)
  }
  await press('Control+n')
  await page.waitForSelector('#message')
  await page.keyboard.type('#aendern')
  await press('Enter')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'folder')
  await page.getByText('Wähle zuerst einen Ordner.').waitFor()
  await press('Enter')
  await page.getByLabel('Name des Projekts').waitFor()
  await page.locator('#message').focus()
  await press('Enter')
  await page.waitForSelector('.ask')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'message', 'the question must not take the focus')
  await page.waitForTimeout(700)
  await until('Shift+Tab', 'Erlauben')
  await until('Shift+Tab', 'Ablehnen')
  await until('Shift+Tab', 'Erlauben')
  await press('Enter')
  await idle(page)
  assert.equal(readFileSync(join(project, 'notizen.txt'), 'utf8'), 'Neue Zeile\n')
  await page.waitForFunction(() => document.activeElement.id === 'message')
  // The level: open, letter, arrows, Escape
  await until('Tab', 'Fragt vor')
  await press('Enter', 'ArrowDown')
  assert.match(await focused(), /^Darf Dateien/)
  await press('Escape')
  assert.match(await focused(), /^Fragt vor/)
  await press('ArrowDown', 'n', 'Enter')
  await page.locator('.compose').getByText('Nur lesen').waitFor()
  // Renaming through the menu
  await until('Shift+Tab', 'Weitere Aktionen')
  await press('Enter', 'Enter')
  await page.waitForFunction(() => document.activeElement.matches('.name-field'))
  await page.keyboard.type('Mein Titel')
  await press('Enter')
  await page.getByRole('heading', { name: 'Mein Titel' }).waitFor()
  // Shortcuts
  await press('Control+k')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search')
  await press('Control+b')
  assert.equal(await page.locator('.sidebar').count(), 0)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'message')
  await press('Control+b')
  await until('Shift+Tab', 'Weitere Aktionen')
  await until('Shift+Tab', 'Rezeptbuch')
  await until('Tab', 'Weitere Aktionen')
  await press('Enter', 'Enter')
  await page.waitForFunction(() => document.activeElement.matches('.name-field'))
  await page.keyboard.type('Kochbuch')
  await press('Enter')
  await page.waitForFunction(() => document.activeElement.matches('.project-name') && document.activeElement.textContent === 'Kochbuch')
  // Deleting asks first, Escape keeps the chat
  await page.locator('#message').focus()
  await until('Shift+Tab', 'Weitere Aktionen')
  await press('Enter', 'c', 'Enter')
  await page.waitForSelector('dialog[open]')
  assert.equal(await focused(), 'Abbrechen')
  await press('Escape')
  await page.waitForSelector('dialog', { state: 'detached' })
  assert.equal(await page.locator('.chat').count(), 1)
}))

test('screen readers hear what happens, but no pieces of text', () => withCore(async ({ page }) => {
  await page.evaluate(() => {
    window.heard = []
    new MutationObserver(() => {
      const text = document.querySelector('[aria-live]')?.textContent
      if (text && text !== window.heard.at(-1)) window.heard.push(text)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await begin(page, '#lesen')
  await idle(page)
  await write(page, '#aendern')
  await page.waitForSelector('.ask')
  await allow(page)
  await idle(page)
  await write(page, '#lang')
  await page.getByRole('button', { name: 'Anhalten' }).waitFor()
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Anhalten' }).click()
  await page.getByText('Angehalten').first().waitFor()
  await page.waitForTimeout(100)
  const heard = (await page.evaluate(() => window.heard)).join(' / ')
  assert.match(heard, /Arbeitet.*Antwort fertig.*Arbeitet.*Darf ich diese Datei anlegen\? .*notizen\.txt.*Antwort fertig.*Arbeitet.*Angehalten/)
  assert.doesNotMatch(heard, /Fertig: /)
}))

test('hostile text stays text', () => withCore(async window => {
  const { page } = window
  let dialogs = 0
  page.on('dialog', dialog => { dialogs++; dialog.dismiss() })
  await begin(page, '#boese <img src=x onerror=alert(9)>')
  await page.waitForSelector('.ask')
  assert.match(await page.locator('.ask .what').innerText(), /^echo \ufffd"<b>harmlos<\/b>"$/)
  await allow(page)
  await idle(page)
  for (const card of await page.locator('.steps-head').all()) await card.click()
  for (const step of await page.locator('button.step').all()) await step.click()
  await page.waitForTimeout(200)
  const text = await page.innerText('.stream')
  for (const part of ['<script>alert(1)</script>', '<img src=x onerror=alert(4)>', '<script>alert(5)</script>', '<img src=x onerror=alert(9)>']) assert.ok(text.includes(part), part)
  assert.equal(await page.locator('.stream').locator('script, img, iframe, a').count(), 0)
  assert.equal(dialogs, 0)
  if (pictures) await page.screenshot({ path: join(pictures, 'hostile.png') })
}))

test('a double click on send does not stop, a later click does', () => withCore(async ({ page }, { agent }) => {
  await begin(page, '#lesen')
  await idle(page)
  await page.locator('#message').fill('#lang')
  const at = await page.getByRole('button', { name: 'Senden' }).boundingBox()
  await page.mouse.dblclick(at.x + 18, at.y + 18, { delay: 30 })
  await page.waitForTimeout(500)
  assert.equal(agent.calls.filter(({ name }) => name === 'stop').length, 0)
  await page.waitForTimeout(300)
  await page.mouse.click(at.x + 18, at.y + 18)
  await page.getByText('Angehalten').first().waitFor()
}))

test('a double click allows one question, not the next one as well', () => withCore(async ({ page }, { agent }) => {
  await begin(page, '#lesen #zwei')
  await page.locator('.ask').nth(1).waitFor()
  const button = page.getByRole('button', { name: 'Erlauben', exact: true }).first(), at = await button.boundingBox()
  await page.mouse.click(at.x + 30, at.y + 20)
  await page.waitForTimeout(700)
  assert.equal(await page.locator('.ask').count(), 2, 'nobody has read it yet')
  for (const gap of [40, 250]) await page.mouse.click(at.x + 30, at.y + 20, { delay: gap })
  await page.waitForTimeout(700)
  assert.equal(await page.locator('.ask').count(), 1)
  assert.equal(agent.calls.filter(({ name }) => name === 'answer').length, 1)
  await button.click()
  await idle(page)
}))

test('title, change and buttons of a question are in view together, and long lines hide nothing', async t => {
  for (const [width, height] of [[1440, 900], [1366, 768], [1280, 720], [1100, 750], [640, 480]]) {
    await t.test(`${width} x ${height}`, () => show('askLong', async ({ page }) => {
      const found = await page.evaluate(() => {
        const view = document.querySelector('.scroll').getBoundingClientRect(), diff = document.querySelector('.diff')
        const inside = selector => {
          const { top, bottom } = document.querySelector(selector).getBoundingClientRect()
          return top >= view.top && bottom <= view.bottom
        }
        return { title: inside('.ask h2'), file: inside('.ask .file'), buttons: inside('.ask .buttons'), hidden: diff.scrollWidth - diff.clientWidth }
      })
      assert.deepEqual(found, { title: true, file: true, buttons: height > 480, hidden: 0 })
    }, { viewport: { width, height }, picture: String(width) }))
  }
})

test('a question out of view is announced and not declined by accident', async () => {
  const p = puppet()
  await withCore(async ({ page }) => {
    await begin(page, 'Los')
    await page.waitForFunction(() => document.querySelector('.steps .busy'))
    p.tell('text', { id: 'a', text: 'Zeile\n\n'.repeat(60) })
    await page.waitForFunction(() => document.querySelectorAll('.markdown p').length === 60)
    await page.mouse.move(700, 400)
    await page.mouse.wheel(0, -1500)
    await page.waitForTimeout(600)
    p.tell('step', { id: 's', kind: 'program', target: 'npm test', state: 'running' })
    p.tell('ask', { id: 'q', step: 's', kind: 'program', command: 'npm test', simple: false })
    const show = page.getByRole('button', { name: 'Frage ansehen' })
    await show.waitFor()
    if (pictures) await page.screenshot({ path: join(pictures, 'unseen.png') })
    await write(page, 'Übrigens, danke')
    await page.getByText('Wird gesendet, sobald die Antwort fertig ist').waitFor()
    assert.equal(p.said('answer').length, 0)
    // Sending leads to the end, so the question is there now.
    await show.waitFor({ state: 'detached' })
    await page.mouse.wheel(0, -1500)
    await show.click()
    assert.ok(await page.evaluate(() => document.activeElement.matches('.ask')))
    await write(page, 'Nein, lieber nicht')
    await page.waitForSelector('.ask', { state: 'detached' })
    await page.waitForTimeout(100)
    assert.equal(p.said('answer')[0][2].yes, false)
  }, { agent: p.agent })
})

test('while the agent stops nothing can be sent, and what was running did not fail', async () => {
  const p = puppet()
  await withCore(async ({ page }) => {
    await begin(page, 'Los')
    await page.waitForFunction(() => document.querySelector('.steps .busy'))
    p.tell('step', { id: 's', kind: 'program', target: 'npm test', state: 'running' })
    await page.waitForTimeout(700)
    await page.getByRole('button', { name: 'Anhalten' }).click()
    await page.locator('#message').fill('Danach')
    const send = page.getByRole('button', { name: 'Senden' })
    assert.ok(await send.isDisabled())
    p.tell('end', { code: 'stopped' })
    await page.locator('.steps-head').getByText('Angehalten').waitFor()
    assert.equal(await page.locator('.step-mark.bad').count(), 0)
    assert.ok(await send.isEnabled())
  }, { agent: p.agent })
})

test('the row under the field stays one line in every width', () => show('DeskErlauben', async ({ page }) => {
  await page.locator('#message').fill('x')
  for (let width = 320; width <= 1100; width += 20) {
    await page.setViewportSize({ width, height: 700 })
    await page.waitForTimeout(30)
    const found = await page.evaluate(() => {
      const row = document.querySelector('.compose-row'), send = document.querySelector('.send').getBoundingClientRect(), box = row.getBoundingClientRect()
      return [row.scrollWidth <= row.clientWidth, box.height < 40, box.right - send.right < 2]
    })
    assert.deepEqual(found, [true, true, true], `${width} px`)
  }
}))

test('the sidebar shows the open chat and what waits in a folded project', () => withCore(async ({ page }) => {
  const chosen = () => page.evaluate(() => {
    const row = document.querySelector('.chat-row.on')?.getBoundingClientRect(), list = document.querySelector('.projects').getBoundingClientRect()
    return Boolean(row) && row.top >= list.top && row.bottom <= list.bottom
  })
  await begin(page, 'Der allererste')
  await answers(page, 1)
  const next = async text => {
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await write(page, text)
    await page.getByRole('heading', { name: text }).waitFor()
  }
  for (let i = 1; i <= 20; i++) await next(`Nummer ${i}`)
  await page.locator('.chat-row').last().click()
  await page.getByRole('heading', { name: 'Der allererste' }).waitFor()
  await page.reload()
  await page.waitForSelector('.chat')
  await page.waitForTimeout(100)
  assert.ok(await chosen(), 'after opening the window')
  await page.locator('#search').fill('Nummer 7')
  await page.waitForFunction(() => document.querySelectorAll('.chat-row').length === 1)
  await next('Gesucht und neu')
  assert.equal(await page.inputValue('#search'), '')
  assert.ok(await chosen(), 'after a search')
  await page.locator('.project-name').click()
  await next('#aendern')
  assert.ok(await chosen(), 'in a folded project')
  await page.locator('.project-name').click()
  await page.locator('.project-name').getByText('Wartet auf dich').waitFor()
  if (pictures) await page.screenshot({ path: join(pictures, 'folded.png') })
}))

test('the last folder of a long path stays readable', () => show('DeskChat', async ({ page }) => {
  const found = await page.evaluate(() => {
    const [before, name] = document.querySelector('.place .path').children
    return [before.scrollWidth > before.clientWidth, name.scrollWidth <= name.clientWidth, name.textContent]
  })
  assert.deepEqual(found, [true, true, '\\vereinsseite'])
}, {
  viewport: { width: 640, height: 480 }, scene: {
    projects: [{ id: 'verein', name: 'Verein', open: true, drawings: null, folders: [{ path: LONG, missing: false }] }],
    chats: [{ id: 'termine', project: 'verein', folder: LONG, title: 'Termine', agent: 'claude', rights: 'ask', state: 'idle', why: null, since: null, updated: 1, unread: false, fill: null, slow: null, queued: null }]
  }, picture: 'path'
}))

test('a message stands above the field, not on it', () => show('DeskChat', async ({ page, say }) => {
  await say('{"on":"trouble","code":"store"}')
  const alert = page.getByRole('alert')
  await alert.waitFor()
  assert.ok((await alert.boundingBox()).y + (await alert.boundingBox()).height <= (await page.locator('.compose').boundingBox()).y)
  if (pictures) await page.screenshot({ path: join(pictures, 'alert.png') })
}))

test('the first page says what is missing only when it knows, and does not jump', () => show('checking', async ({ page }, core) => {
  const top = () => page.locator('h1').evaluate(element => element.getBoundingClientRect().top)
  const at = await top(), missing = page.getByText('Richte zuerst eine KI ein.')
  assert.equal(await missing.count(), 0)
  const tell = state => core.tell({ on: 'agents', agents: [{ agent: 'claude', state, account: 'plan', guard: null }] })
  tell('login')
  await missing.waitFor()
  assert.equal(await top(), at)
  tell('ready')
  await page.getByRole('heading', { name: 'Alles bereit für deinen ersten Chat' }).waitFor()
  assert.equal(await missing.count(), 0)
}))

test('after signing in the card says so', () => show('login', async ({ page }, core) => {
  await page.getByRole('heading', { name: 'Du bist bei Claude Code nicht angemeldet' }).waitFor()
  core.tell({ on: 'agents', agents: [{ agent: 'claude', state: 'ready', account: 'plan', guard: null }] })
  await page.getByRole('heading', { name: 'Du bist wieder angemeldet' }).waitFor()
}))

test('text arrives without jumping, and stays put for someone who reads further up', () => withCore(async ({ page }) => {
  await begin(page, '#lesen')
  await answers(page, 1)
  for (let i = 0; i < 6; i++) {
    await write(page, `#lesen ${'Zeile\n'.repeat(6)}`)
    await answers(page, i + 2)
    await idle(page)
  }
  const watch = () => page.evaluate(async () => {
    const scroll = document.querySelector('.scroll')
    const compose = document.querySelector('.compose').getBoundingClientRect().top
    const out = { gaps: [], moves: 0, compose: 0, tops: new Set() }
    for (const end = performance.now() + 1800; performance.now() < end;) {
      await new Promise(requestAnimationFrame)
      out.gaps.push(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop)
      out.tops.add(document.querySelector('.own').getBoundingClientRect().top)
      out.compose = Math.max(out.compose, Math.abs(document.querySelector('.compose').getBoundingClientRect().top - compose))
    }
    return { gap: Math.max(...out.gaps), tops: out.tops.size, compose: out.compose }
  })
  await write(page, '#langsam')
  await page.waitForTimeout(150)
  const following = await watch()
  // One frame may pass before the view follows
  assert.ok(following.gap <= 60, `${following.gap} px behind`)
  assert.equal(following.compose, 0)
  await idle(page)
  await write(page, '#langsam')
  await page.waitForTimeout(150)
  await page.mouse.move(700, 400)
  await page.mouse.wheel(0, -500)
  await page.waitForTimeout(200)
  assert.equal((await watch()).tops, 1)
}))

test('what is opened comes into view, and the line that opened it stays', () => withCore(async ({ page }) => {
  await begin(page, '#lesen')
  for (let i = 0; i < 8; i++) {
    await answers(page, i + 1)
    await idle(page)
    if (i < 7) await write(page, '#lesen')
  }
  const inside = selector => page.evaluate(selector => {
    const area = document.querySelector('.scroll').getBoundingClientRect(), part = [...document.querySelectorAll(selector)].at(-1).getBoundingClientRect()
    return part.top >= area.top - 1 && part.bottom <= area.bottom + 1
  }, selector)
  await page.locator('.steps-head').last().click()
  await page.waitForTimeout(100)
  assert.ok(await inside('.steps-head') && await inside('.steps-all'))
  for (const n of [0, 1]) {
    await page.locator('.steps').last().locator('button.step').nth(n).click()
    await page.waitForTimeout(100)
    assert.ok(await inside('.box'), `box ${n}`)
  }
  // Something is open further up, but whoever sends a message wants to see it and what comes of it.
  await page.locator('.steps-head').first().click()
  await page.waitForTimeout(100)
  assert.ok(!await inside('.steps-head'))
  await write(page, '#aendern')
  await page.waitForSelector('.ask')
  await page.waitForTimeout(100)
  assert.ok(await inside('.own') && await inside('.ask'))
}))

test('changing the chat never shows an empty view', () => withCore(async ({ page }) => {
  await begin(page, '#lesen eins')
  await idle(page)
  await page.getByRole('button', { name: 'Neuer Chat' }).click()
  await page.locator('#message').fill('#lesen zwei')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: /zwei/ }).waitFor()
  await idle(page)
  const empty = await page.evaluate(async () => {
    let empty = 0
    for (let i = 0; i < 10; i++) {
      document.querySelectorAll('.chat-row')[i % 2 ? 0 : 1].click()
      for (let frame = 0; frame < 8; frame++) {
        await new Promise(requestAnimationFrame)
        const { scrollHeight, clientHeight, scrollTop } = document.querySelector('.scroll') ?? {}
        if (!document.querySelector('.own') || scrollHeight - clientHeight - scrollTop > 1) empty++
      }
    }
    return empty
  })
  assert.equal(empty, 0)
}))

test('2000 entries scroll smoothly', async () => {
  const items = Array.from({ length: 2000 }, (_, n) => [
    { t: 'user', text: `Frage ${n}`, files: [] }, { t: 'step', kind: 'read', target: 'a.txt', state: 'done', more: true },
    { t: 'text', text: `**Antwort** ${n} mit \`Code\` und einem Satz, der über mehr als nur eine Zeile geht, damit die Höhe stimmt.\n\n- eins\n- zwei` },
    { t: 'step', kind: 'change', change: 'edit', target: 'b.txt', state: 'done', added: 3, removed: 1, more: true }
  ][n % 4]).map((item, n) => ({ i: n + 1, at: 0, ...item }))
  await show('DeskSchritte', async ({ page }) => {
    const { slow, worst } = await page.evaluate(async () => {
      const scroll = document.querySelector('.scroll')
      let last = performance.now(), slow = 0, worst = 0
      for (let i = 0; i < 240; i++) {
        scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 }))
        scroll.scrollTop -= 300
        await new Promise(requestAnimationFrame)
        const now = performance.now()
        if (i > 2 && now - last > 34) slow++
        if (i > 2) worst = Math.max(worst, now - last)
        last = now
      }
      return { slow, worst }
    })
    assert.ok(slow <= 5, `${slow} of 240 frames late, the worst ${worst.toFixed(0)} ms`)
    const typed = await page.evaluate(async () => {
      const field = document.getElementById('message')
      const start = performance.now()
      for (let i = 0; i < 20; i++) {
        field.value += 'a'
        field.dispatchEvent(new Event('input'))
        await new Promise(requestAnimationFrame)
      }
      return (performance.now() - start) / 20
    })
    assert.ok(typed < 34, `${typed.toFixed(0)} ms for a letter`)
  }, { act: false, scene: { histories: { fotos: items } } })
})

test('older entries come in at the top without moving what is read', () => withCore(async ({ page }, { core }) => {
  await begin(page, '#lesen')
  await answers(page, 1)
  for (let i = 0; i < 60; i++) {
    await write(page, `#lesen Nummer ${i}`)
    await answers(page, i + 2)
    await idle(page)
  }
  await page.getByRole('button', { name: 'Neuer Chat' }).click()
  await page.locator('.chat-row').click()
  await page.waitForSelector('.chat')
  const before = await page.locator('.own').count()
  assert.ok(before < 61, 'only the end is there at first')
  const moved = await page.evaluate(async () => {
    const scroll = document.querySelector('.scroll')
    let moved = 0
    while (document.querySelectorAll('.own').length < 61) {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      scroll.scrollTop = Math.min(scroll.scrollTop, 500)
      const first = document.querySelector('.own'), top = first.getBoundingClientRect().top, count = document.querySelectorAll('.own').length
      while (document.querySelectorAll('.own').length === count) await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      moved = Math.max(moved, Math.abs(first.getBoundingClientRect().top - top))
    }
    return moved
  })
  assert.ok(moved < 2, `${moved} px`)
}))

test('the core is gone, started again, and gone for good', () => show('DeskChat', async (window, core) => {
  const { page, seen } = window
  await page.locator('#message').fill('Noch da')
  await page.waitForTimeout(600)
  // Somebody keeps typing while the core comes back
  await Promise.all([window.restart(core), page.keyboard.type(' und mehr')])
  await page.waitForTimeout(200)
  assert.equal(core.sent.filter(request => request.do === 'hello').length, 2)
  assert.equal(await page.inputValue('#message'), 'Noch da und mehr')
  await window.say('{"on":"down"}')
  await page.getByRole('heading', { name: 'Die Chats lassen sich gerade nicht öffnen.' }).waitFor()
  await page.getByRole('button', { name: 'Erneut versuchen' }).click()
  assert.equal(seen.retries, 1)
  await window.restart(core)
  await page.waitForSelector('.chat')
}))

test('chats that are open elsewhere say so', async () => {
  const context = await browser.newContext({ viewport: full })
  const core = sceneCore(scenes.DeskChat)
  let taken = true
  const write = core.write
  let take
  core.listen = (listen => to => { take = to; listen(to) })(core.listen)
  core.write = line => taken && line.includes('hello') ? take(JSON.stringify({ re: JSON.parse(JSON.parse(line).page).id, error: 'taken' })) : write(line)
  const window = await openWindow(context, { core })
  await window.page.getByRole('heading', { name: 'Die Chats sind schon in einem anderen Fenster offen' }).waitFor()
  taken = false
  await window.page.getByRole('button', { name: 'Erneut versuchen' }).click()
  await window.page.waitForSelector('.chat')
  clean(window)
  await context.close()
})

test('links open in the browser of the user, and the page itself never leaves', () => show('markdown', async ({ page, seen }) => {
  await page.getByRole('link', { name: 'Anleitung' }).click()
  await page.getByRole('button', { name: 'Hilfe' }).or(page.getByRole('link', { name: 'Hilfe' })).click()
  assert.deepEqual(seen.urls, ['https://example.com/hilfe', 'https://pinbase.app/handbuch'])
  assert.match(page.url(), /^https:\/\/pinbase-desktop\.example\//)
}))

test('bigger and smaller', () => show('DeskChat', async ({ page, seen }) => {
  for (const key of ['Control++', 'Control++', 'Control+-', 'Control+0']) await page.keyboard.press(key)
  assert.deepEqual(seen.zooms, [1.1, 1.2, 1.1, 1])
}))
