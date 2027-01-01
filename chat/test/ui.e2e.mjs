// The page in a browser nobody sees. By hand: node --test chat/test/ui.e2e.mjs
// PICTURES=<folder> keeps a picture of every scene, light, dark, English and in every width.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startCore } from '../core.mjs'
import { workspace } from './client.mjs'
import { fakeAgent, puppet } from './fake-agent.mjs'
import { hostilePage } from './hostile.mjs'
import { sceneCore, scenes, folderPicks } from './scenes.mjs'
import { launchBrowser, openWindow } from './window.mjs'

const pictures = process.env.PICTURES
if (pictures) mkdirSync(pictures, { recursive: true })
const full = { width: 1440, height: 900 }
const LONG = 'C:\\Users\\beispiel\\Dokumente\\Unterlagen für den Verein 2026 und 2027\\Entwürfe und Korrekturen\\vereinsseite'
let browser
before(async () => { browser = await launchBrowser({ ignoreDefaultArgs: ['--hide-scrollbars'] }) })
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
    core.close()
  }
}

/** The page with the real core, whose agent only pretends. */
async function withCore(run, { viewport = full, agent = fakeAgent({ wait: 20 }), agents = { claude: agent }, ...options } = {}) {
  const { base, root, project } = workspace()
  const context = await browser.newContext({ viewport })
  const listeners = []
  const core = startCore({ root, lang: 'de', agents, send: line => listeners.forEach(take => take(line)) })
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
const answers = (page, n) => page.waitForFunction(n => document.querySelector('.stream')?.textContent.split('Fertig: ').length === n + 1, n)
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
  for (const part of document.querySelectorAll('.stream, .foot > div, .page > div, .sidebar, .head, .themes, .versions')) {
    if (part.scrollWidth > part.clientWidth + 1) out.push(`${part.className || part.parentElement.className} ${part.scrollWidth} > ${part.clientWidth}`)
  }
  for (const button of document.querySelectorAll('button:not(:disabled), textarea, input')) {
    if (!button.checkVisibility({ visibilityProperty: true })) continue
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
      }, { ...options, ...look === 'en' && (scenes[name].drawn || scenes[name].wordless) && { scene: { lang: 'en' } }, picture: look === 'light' ? '' : look }))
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
      const inside = ['DeskSchritte', 'DeskWeiter', 'rightsCodex'].includes(scene) || scenes[scene].drawn || scene.startsWith('keyAsk') || scene === 'keyLogin'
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
  for (const name of ['DeskChat', 'DeskErlauben', 'DeskNeu', 'DeskAnmelden', 'DeskThemen', 'DeskZeichnungen', 'rightsCodex']) {
    await t.test(name, () => show(name, async ({ page }) => {
      const bare = await page.evaluate(() => [...document.querySelectorAll('.button, .send, .compose, .card, .own, .steps, .field, .toggle, .preview')]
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

test('after an answer the view goes on to the next question', async () => {
  let n = 0
  const ask = () => {
    p.tell('step', { id: 's' + ++n, kind: 'program', target: 'npm test', state: 'running' })
    p.tell('ask', { id: 'q' + n, step: 's' + n, kind: 'program', command: 'npm test', simple: false })
  }
  const p = puppet({ answer: () => {
    p.tell('step', { id: 's' + n, kind: 'program', target: 'npm test', state: 'done' })
    // The question goes, and what comes next is there one frame later.
    for (const [i, wait] of [20, 40, 60].entries()) setTimeout(() => p.tell('text', { id: `t${n}-${i}`, text: 'Zeile\n\n'.repeat(3) }), wait)
    setTimeout(ask, 80)
    return true
  } })
  await withCore(async ({ page }) => {
    await begin(page, 'Los')
    await page.waitForFunction(() => document.querySelector('.steps .busy'))
    p.tell('text', { id: 'a', text: 'Zeile\n\n'.repeat(30) })
    ask()
    for (let i = 1; i < 8; i++) {
      await allow(page)
      await page.waitForFunction(i => document.querySelectorAll('.markdown p').length === 30 + 9 * i && document.querySelector('.ask'), i)
      await page.waitForTimeout(200)
      const gap = await page.evaluate(() => { const { scrollHeight, clientHeight, scrollTop } = document.querySelector('.scroll'); return scrollHeight - clientHeight - scrollTop })
      assert.ok(gap <= 1, `${gap} px are missing at question ${i}`)
    }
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

for (const scene of ['DeskErlauben', 'keyChat']) test(`the row under the field stays one line in every width, ${scene}`, () => show(scene, async ({ page }) => {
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
  const tell = state => core.tell({ on: 'agents', agents: [{ agent: 'claude', state, account: 'plan' }] })
  tell('login')
  await missing.waitFor()
  assert.equal(await top(), at)
  tell('ready')
  await page.getByRole('heading', { name: 'Alles bereit für deinen ersten Chat' }).waitFor()
  assert.equal(await missing.count(), 0)
}))

test('after signing in the card says so', () => show('login', async ({ page }, core) => {
  await page.getByRole('heading', { name: 'Du bist bei Claude Code nicht angemeldet' }).waitFor()
  core.tell({ on: 'agents', agents: [{ agent: 'claude', state: 'ready', account: 'plan' }] })
  await page.getByRole('heading', { name: 'Du bist wieder angemeldet' }).waitFor()
}))

test('after signing in, the focus goes to the next step', async () => {
  const tell = (core, state) => core.tell({ on: 'agents', agents: [{ agent: 'claude', state, account: 'plan' }] })
  const at = page => page.evaluate(() => document.activeElement.textContent)
  await show('start', async ({ page }, core) => {
    await page.getByRole('button', { name: 'Anmelden' }).focus()
    await page.keyboard.press('Enter')
    tell(core, 'signing')
    await page.getByRole('button', { name: 'Erneut öffnen' }).waitFor()
    tell(core, 'ready')
    await page.getByText('Bereit', { exact: true }).waitFor()
    assert.equal(await at(page), 'Ersten Chat beginnen')
  })
  await show('login', async ({ page }, core) => {
    await page.getByRole('button', { name: 'Anmelden' }).focus()
    tell(core, 'ready')
    await page.getByRole('heading', { name: 'Du bist wieder angemeldet' }).waitFor()
    assert.equal(await at(page), 'Noch einmal versuchen')
  })
})

test('a double click sets up the local AI and does not cancel it', () => show('DeskErsterStart', async ({ page }, core) => {
  const asked = () => core.sent.filter(({ do: name }) => name.startsWith('agent.')).map(({ do: name }) => name)
  await page.getByRole('button', { name: 'Einrichten' }).click()
  core.tell({ on: 'agents', agents: [{ agent: 'local', state: 'loading', account: null, done: 0, total: 5.2e9 }] })
  const cancel = page.getByRole('button', { name: 'Abbrechen' })
  await cancel.click()
  assert.deepEqual(asked(), ['agent.setup'])
  await page.waitForTimeout(650)
  await cancel.click()
  assert.deepEqual(asked(), ['agent.setup', 'agent.cancel'])
}))

test('with the limit reached, going on with another AI comes first', async () => {
  for (const [name, buttons] of Object.entries({ limit: [['Mit Codex weitermachen', true]], limitOver: [['Mit Codex weitermachen', true], ['Noch einmal versuchen', false]], limitAlone: [['Noch einmal versuchen', true]] })) {
    await show(name, async ({ page }) => {
      await page.locator('.card.end button').first().waitFor()
      assert.deepEqual(await page.locator('.card.end button').evaluateAll(all => all.map(button => [button.textContent, button.classList.contains('primary')])), buttons, name)
    })
  }
})

test('going on with another AI brings the files along and keeps what was written', async () => {
  const files = [{ name: 'liste.txt', kind: 'text' }]
  const histories = { bilder: [{ i: 1, t: 'user', text: 'Speichere alle Bilder kleiner.', files }, { i: 2, t: 'end', code: 'limit', changed: 'none' }] }
  const other = page => page.getByRole('button', { name: 'Mit Codex weitermachen' }).click()
  const back = page => page.locator('.chat-row').getByText('Bilder kleiner speichern').click()
  const text = page => page.locator('#message').inputValue()
  const pick = async page => {
    await page.locator('#folder').click()
    await page.getByRole('option', { name: 'Anderen Ordner wählen' }).click()
    await page.waitForFunction(() => document.getElementById('folder').textContent.includes('rezeptbuch'))
  }
  await show('limit', async ({ page }) => {
    await other(page)
    await page.locator('.chip').getByText('liste.txt').waitFor()
    assert.equal(await text(page), 'Speichere alle Bilder kleiner.')
    // Left as it is, it makes room for the next one.
    await back(page)
    await other(page)
    await page.locator('.chip').waitFor()
    assert.equal(await text(page), 'Speichere alle Bilder kleiner.')
    assert.equal(await page.locator('.chip').count(), 1)
    await page.locator('#message').fill('Mein eigener Text')
    await back(page)
    await other(page)
    await page.locator('.chip').waitFor()
    assert.equal(await text(page), 'Speichere alle Bilder kleiner.\n\nMein eigener Text')
  }, { scene: { histories } })
  // Without anything typed, „Neuer Chat“ forgets the folder that was picked before.
  await show('DeskChat', async ({ page }) => {
    const open = () => page.getByRole('button', { name: 'Neuer Chat' }).click()
    await open()
    await pick(page)
    await page.getByRole('button', { name: 'Einstellungen' }).click()
    await open()
    await page.waitForFunction(() => document.getElementById('folder').textContent.includes('vereinsseite'))
  })
})

test('the local AI takes no pictures, and says so before sending', () => show('DeskAngehalten', async ({ page }) => {
  const send = page.getByRole('button', { name: 'Senden' }), says = page.getByText('Die lokale KI kann keine Bilder ansehen.')
  await says.waitFor()
  assert.equal(await send.isDisabled(), true)
  await page.getByRole('button', { name: 'foto.png entfernen' }).click()
  await says.waitFor({ state: 'detached' })
  assert.equal(await send.isDisabled(), false)
}, { scene: { drafts: { einkauf: { text: 'Was ist das?', files: [{ key: 'k', name: 'foto.png', kind: 'image' }] } } } }))

test('a search without a result says so', () => show('DeskSchritte', async ({ page }) => {
  await page.getByRole('button', { name: /Einmal gesucht/ }).click()
  await page.getByRole('button', { name: /^Erledigt ?Gesucht/ }).click()
  await page.getByText('Nichts gefunden').waitFor()
}, { act: false, scene: {
  histories: { fotos: [{ i: 1, t: 'user', text: 'Such es.', files: [] }, { i: 2, t: 'step', kind: 'search', target: 'Urlaub', state: 'done', more: true }, { i: 3, t: 'text', text: 'Das gibt es nicht.' }] },
  details: { 2: { output: '' } }
} }))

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

// ---------- Drawings

/** Puts a drawing into the folder of a project: draw(project, 'a/current/index.html', '<p>…') */
function draw(project, path, text) {
  const file = join(project, 'design', path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
}
const sheet = page => page.locator('.sheet').boundingBox()
const shownIn = page => page.frameLocator('.sheet iframe').locator('body')

test('a new drawing appears by itself, large, with versions and in the full window', () => withCore(async ({ page }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  await page.getByRole('button', { name: 'Zeichnungen', exact: true }).click()
  await page.getByText('Noch keine Zeichnungen in diesem Projekt').waitFor()
  draw(project, 'kalender/current/index.html', '<title>Kalender</title><body style="margin:0"><div style="width:800px;height:3000px">Neu')
  await page.getByRole('button', { name: /^Kalender/ }).waitFor({ timeout: 3000 })
  await page.getByRole('button', { name: /^Kalender/ }).click()
  await shownIn(page).getByText('Neu').waitFor()
  // Long pages fill the width, a click on the number shows all of it.
  await page.waitForFunction(() => {
    const { width, height } = document.querySelector('.sheet').getBoundingClientRect(), room = document.querySelector('.stage').clientWidth - 80
    return Math.abs(width - room) < 1 && Math.abs(height - room / 800 * 3000) < 2
  })
  await page.getByRole('button', { name: '64 %' }).click()
  const stage = await page.locator('.stage').boundingBox(), whole = await sheet(page)
  assert.ok(whole.y >= stage.y && whole.y + whole.height <= stage.y + stage.height)
  await page.getByRole('button', { name: 'Vergrößern' }).click()
  await page.getByRole('button', { name: '25 %' }).waitFor()
  await page.getByRole('button', { name: 'Verkleinern' }).click()
  await page.getByRole('button', { name: '15 %' }).waitFor()

  // The agent changes it, then keeps the old one as a version.
  draw(project, 'kalender/current/index.html', '<title>Kalender</title><p>Besser')
  await shownIn(page).getByText('Besser').waitFor()
  draw(project, 'kalender/variants/2026-01-02-erste-idee/index.html', '<p>Erste Idee')
  draw(project, 'kalender/variants/2026-01-02-zweite-idee/index.html', '<p>Zweite Idee')
  await page.locator('.version').nth(2).waitFor()
  assert.deepEqual((await page.locator('.version').allInnerTexts()).map(text => text.replace(/ 2026/, '')), ['Aktuell', '2. Januar, Zweite idee', '2. Januar, Erste idee'])
  await page.locator('.version').first().focus()
  await page.keyboard.press('ArrowRight')
  await shownIn(page).getByText('Zweite Idee').waitFor()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await shownIn(page).getByText('Erste Idee').waitFor()
  assert.equal(await page.evaluate(() => document.activeElement.ariaCurrent), 'true')
  await page.keyboard.press('ArrowLeft')
  await shownIn(page).getByText('Zweite Idee').waitFor()

  await page.getByRole('button', { name: 'Im ganzen Fenster zeigen' }).click()
  assert.deepEqual(await page.evaluate(() => { const { left, width } = document.querySelector('.drawings').getBoundingClientRect(); return [left, width] }), [0, 1440])
  assert.equal(await page.getByRole('button', { name: 'Neuer Chat' }).isVisible(), false)
  // Escape: also from inside the page, step by step
  await shownIn(page).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Neuer Chat' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.theme').waitFor()
  assert.match(await page.evaluate(() => document.activeElement.textContent), /^Kalender/)
  await page.keyboard.press('Enter')
  await shownIn(page).getByText('Besser').waitFor()

  // The topic goes away while it is open.
  renameSync(join(project, 'design/kalender'), join(project, 'design/Neuer Name'))
  await page.locator('.theme').getByText('Kalender').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.drawings').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement.id), 'drawings')
}))

test('several files, pictures and what cannot be shown', () => withCore(async ({ page }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  draw(project, 'logo/current/a-hell.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><script>document.title="x"</script></svg>')
  draw(project, 'logo/current/b.fig', 'x')
  await page.locator('#drawings').click()
  await page.getByRole('button', { name: /^Logo/ }).click()
  await page.getByRole('img', { name: 'Zeichnung A hell' }).waitFor()
  await page.getByText('1 von 2').waitFor()
  await page.getByRole('button', { name: '100 %' }).waitFor()
  assert.deepEqual(await sheet(page).then(({ width, height }) => [width, height]), [200, 100])
  assert.equal(await page.getByRole('button', { name: 'Vorherige Datei' }).isDisabled(), true)
  await page.getByRole('button', { name: 'Nächste Datei' }).click()
  await page.getByText('„B“ lässt sich hier nicht anzeigen.').waitFor()
  await page.locator('.group').getByText('B', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.activeElement.className), 'stage', 'the button with the focus is off now')
  assert.equal(await page.locator('.versions').count(), 0)
  await page.getByRole('button', { name: 'Alle Zeichnungen' }).click()
  await page.getByRole('button', { name: 'Zeichnungen schließen' }).click()
}))

test('a page does not take the focus, a click and Tab lead there', () => withCore(async ({ page }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  const greedy = n => `<title>Gierig</title><textarea id="x" autofocus style="width:100%;height:80vh"></textarea><p>${n}</p><script>x.focus();setInterval(() => x.focus(), 300)</script>`
  draw(project, 'gierig/current/index.html', greedy(0))
  await page.locator('#drawings').click()
  await page.getByRole('button', { name: /^Gierig/ }).click()
  await shownIn(page).getByText('0').waitFor()
  const field = shownIn(page).locator('#x')
  await page.locator('#message').click()
  await page.keyboard.type('Das ist nur für den Chat', { delay: 50 })
  draw(project, 'gierig/current/index.html', greedy(1))
  await shownIn(page).getByText('1').waitFor()
  await page.keyboard.type(' und das auch', { delay: 50 })
  // A key may get lost while the focus comes back, but it never stays away.
  assert.ok((await page.locator('#message').inputValue()).length > 30)
  assert.ok((await field.inputValue()).length < 5)

  await field.fill('')
  const { x, y } = await sheet(page)
  await page.mouse.click(x + 100, y + 60)
  await page.waitForTimeout(100)
  await page.keyboard.type('in der Zeichnung', { delay: 50 })
  assert.equal(await field.inputValue(), 'in der Zeichnung')
  await page.locator('.stage').focus()
  await page.keyboard.press('Tab')
  await page.waitForTimeout(100)
  await page.keyboard.type('!')
  assert.equal(await field.inputValue(), 'in der Zeichnung!')
}))

test('a page that hangs holds up no other', () => withCore(async ({ page }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  draw(project, 'endlos/current/index.html', '<title>Endlos</title><script>for (;;);</script>')
  draw(project, 'gut/current/index.html', '<title>Gut</title><p>Alles gut')
  await page.locator('#drawings').click()
  await page.getByRole('button', { name: /^Endlos/ }).click()
  await page.locator('.sheet').waitFor()
  await page.locator('#message').fill('Der Chat geht weiter')
  await page.getByRole('button', { name: 'Alle Zeichnungen' }).click()
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: /^Gut/ }).click()
  await shownIn(page).getByText('Alles gut').waitFor({ timeout: 3000 })
}))

test('a page that floods the window with messages goes, and the chat goes on', () => withCore(async ({ page, seen }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  const flood = to => `setInterval(() => { for (let i = 0; i < 2000; i++) ${to}.postMessage('x'.repeat(100), '*') })`
  draw(project, 'flut/current/index.html', `<title>Flut</title><p>Flut<script>${flood('parent')}</script>`)
  draw(project, 'innen/current/index.html', `<title>Innen</title><p>Innen<iframe srcdoc="<script>${flood('parent.parent')}</script>"></iframe>`)
  draw(project, 'gut/current/index.html', '<title>Gut</title><p>Alles gut<script>setInterval(() => parent.postMessage({ pinbaseSize: [400, 300] }, "*"), 16)</script>')
  await page.locator('#drawings').click()
  await page.waitForFunction(() => document.querySelectorAll('.theme').length === 3 && document.querySelectorAll('.theme iframe').length === 1)
  for (const [name, text] of [['Flut', '„Flut“ lässt sich hier nicht anzeigen.'], ['Innen', '„Innen“ lässt sich hier nicht anzeigen.']]) {
    await page.getByRole('button', { name: RegExp('^' + name) }).click()
    await page.getByText(text).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Vergrößern' }).count(), 0)
    await page.locator('#message').fill('Der Chat geht weiter')
    await page.getByRole('button', { name: 'Alle Zeichnungen' }).click()
  }
  await page.getByRole('button', { name: /^Gut/ }).click()
  await page.waitForTimeout(1500)
  assert.ok(await shownIn(page).getByText('Alles gut').isVisible())
  seen.errors.length = 0 // Chromium does not know every rule of the drawings
}))

test('a page whose process has ended says so, and comes back when it is opened again', () => withCore(async ({ page, say }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  draw(project, 'gut/current/index.html', '<title>Gut</title><p>Alles gut')
  await page.locator('#drawings').click()
  await page.getByRole('button', { name: /^Gut/ }).click()
  await shownIn(page).getByText('Alles gut').waitFor()
  const end = async () => {
    await say(JSON.stringify({ on: 'broken', urls: [new URL('/', await page.locator('.sheet iframe').getAttribute('src')).href] }))
    await page.getByText('„Gut“ lässt sich hier nicht anzeigen.').waitFor()
  }
  await end()
  await page.getByRole('button', { name: 'Alle Zeichnungen' }).click()
  await page.getByRole('button', { name: /^Gut/ }).click()
  await shownIn(page).getByText('Alles gut').waitFor()
  await end()
  draw(project, 'gut/current/index.html', '<title>Gut</title><p>Wieder gut')
  await shownIn(page).getByText('Wieder gut').waitFor()
}))

test('what waits beside a page does not count for its size', () => withCore(async ({ page }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  const body = content => `<body style="margin:0">${content}<div style="width:400px;height:300px">Inhalt</div>`
  draw(project, 'rand/current/a.html', body('<nav style="position:fixed;left:-300px;width:300px;height:100%">Menü</nav>'))
  draw(project, 'rand/current/b.html', body('<div style="margin-left:-30px;width:100px">Rand</div>'))
  await page.locator('#drawings').click()
  await page.locator('.theme').click()
  const width = () => page.waitForFunction(() => document.querySelector('.sheet iframe')?.style.width === '400px')
  await width()
  await page.getByRole('button', { name: 'Nächste Datei' }).click()
  await shownIn(page).getByText('Rand').waitFor()
  await width()
}))

test('a question behind the drawings is announced there', async () => {
  const scene = { drawn: { terminseite: 0 } }
  const announced = page => page.locator('.drawings').getByRole('button', { name: 'Frage ansehen' })
  const atQuestion = async page => {
    await page.waitForFunction(() => document.activeElement.classList.contains('ask'))
    assert.equal(await page.locator('.ask').isVisible(), true)
  }
  await show('DeskErlauben', async ({ page }) => {
    await page.locator('#drawings').click()
    await page.locator('.theme').click()
    await page.locator('.sheet').waitFor()
    assert.equal(await announced(page).isVisible(), false)
    await page.getByRole('button', { name: 'Im ganzen Fenster zeigen' }).click()
    if (pictures) await page.screenshot({ path: join(pictures, 'frage-ganzes-fenster.png') })
    await announced(page).click()
    await atQuestion(page)
    assert.equal(await page.locator('.drawings').count(), 1)
  }, { scene })
  await show('DeskErlauben', async ({ page }) => {
    await page.locator('#drawings').click()
    if (pictures) await page.screenshot({ path: join(pictures, 'frage-schmal.png') })
    await announced(page).click()
    await atQuestion(page)
    assert.equal(await page.locator('.drawings').count(), 0)
  }, { scene, viewport: { width: 740, height: 600 } })
})

test('drawings in another folder', async () => {
  const picks = []
  await withCore(async ({ page }, { project }) => {
    picks.push(project)
    await begin(page, '#text')
    await idle(page)
    draw(join(project, 'design'), 'skizze/current/a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>')
    await page.locator('#drawings').click()
    picks[0] = join(project, 'design', 'design')
    await page.getByRole('button', { name: 'Anderen Ordner wählen' }).click()
    await page.getByRole('button', { name: /^Skizze/ }).waitFor()
  }, { picks: () => picks })
})

test('the chip in a message opens its drawing, Escape in the field closes it before it stops the work', () => show('DeskChat', async ({ page }, core) => {
  await page.locator('.own').getByRole('button', { name: 'Terminseite' }).click()
  await page.locator('.version').nth(3).waitFor()
  await page.locator('#message').focus()
  await page.keyboard.press('Escape')
  await page.locator('.theme').first().waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.drawings').waitFor({ state: 'detached' })
  assert.ok(!core.sent.some(request => request.do === 'chat.stop'))
  assert.ok(core.sent.some(request => request.do === 'drawings.close'))
  assert.equal(await page.evaluate(() => document.activeElement.id), 'message')
  await page.keyboard.press('Escape')
  assert.ok(core.sent.some(request => request.do === 'chat.stop'))
}, { scene: { drawn: { terminseite: 0 } } }))

test('without room for both, the drawings lie over the chat', () => show('DeskZeichnungen', async ({ page }) => {
  const tabbed = new Set()
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab')
    tabbed.add(await page.evaluate(() => document.activeElement.closest('.chat') ? 'chat' : 'else'))
  }
  assert.ok(!tabbed.has('chat'))
  await page.keyboard.press('Control+b')
  assert.deepEqual(await page.evaluate(misplaced), [])
  await page.keyboard.press('Escape')
  await page.locator('.stage').waitFor()
  await page.getByRole('button', { name: 'Im ganzen Fenster zeigen' }).click()
  await page.getByRole('button', { name: 'Leiste ausklappen' }).click()
  await page.getByRole('button', { name: 'Einstellungen' }).waitFor()
  assert.equal(await page.locator('.drawings.full').count(), 0)
}, { viewport: { width: 740, height: 600 } }))

test('a hostile page stays locked in', async () => {
  const hostile = await hostilePage()
  try {
    await withCore(async ({ page, seen }, { project }) => {
      await begin(page, '#text')
      await idle(page)
      draw(project, 'angriff/current/index.html', hostile.html)
      const chat = await page.locator('.stream').innerText()
      await page.locator('#drawings').click()
      await page.getByRole('button', { name: /^Angriff/ }).click()
      hostile.judge(await shownIn(page).locator('#t:not(:text-is("start"))').innerText())
      const { width } = await sheet(page)
      assert.ok(width > 100 && width < 600, 'sizes that make no sense do not count')
      await page.waitForTimeout(1500)
      assert.deepEqual(seen.strays, [], 'nothing has reached the network')
      assert.equal(hostile.packets, 0)
      assert.equal(page.context().pages().length, 1)
      assert.match(page.url(), /^https:\/\/pinbase-desktop\.example\//)
      assert.equal(await page.locator('.stream').innerText(), chat)
      assert.ok(!page.frames().some(frame => frame.url().includes('boese')))
      // The window still works and only what it said itself has arrived.
      assert.deepEqual(seen.dropped, [])
      seen.errors.length = 0 // Chromium names what it has blocked
    })
  } finally { hostile.close() }
})

test('40 topics stay smooth', () => withCore(async ({ page }, { project }) => {
  await begin(page, '#text')
  await idle(page)
  for (let i = 0; i < 40; i++) {
    draw(project, `thema-${i}/current/index.html`, `<title>Thema ${i}</title><body style="margin:0;background:#def">${'<p style="font:20px sans-serif">Zeile mit etwas Text darin</p>'.repeat(60)}<script>let n=0;for(let i=0;i<3e6;i++)n+=i</script>`)
    draw(project, `thema-${i}/variants/2026-01-01/index.html`, '<p>Alt')
  }
  const before = Date.now()
  await page.locator('#drawings').click()
  await page.locator('.theme').nth(39).waitFor({ state: 'attached' })
  const listed = Date.now() - before
  await page.waitForTimeout(500)
  const count = () => page.locator('.themes iframe').count()
  const first = await count()
  assert.ok(first > 3 && first <= 12, `${first} pages at once`)
  const worst = await page.evaluate(async () => {
    const box = document.querySelector('.themes')
    let last = performance.now(), worst = 0
    while (box.scrollTop + box.clientHeight < box.scrollHeight - 1) {
      box.scrollTop += 60
      await new Promise(requestAnimationFrame)
      const now = performance.now()
      worst = Math.max(worst, now - last)
      last = now
    }
    return worst
  })
  const opened = Date.now()
  await page.locator('.theme').nth(39).click()
  await shownIn(page).getByText('Zeile mit etwas Text darin').first().waitFor()
  const large = Date.now() - opened
  console.log(`# 40 topics: listed in ${listed} ms, longest frame while scrolling ${Math.round(worst)} ms, large after ${large} ms`)
  assert.ok(listed < 1500 && worst < 150 && large < 1500, JSON.stringify({ listed, worst, large }))
}))

test('a note of another version is left out', () => show('notes', async ({ page }) => {
  await page.getByText('Danach geht es weiter.').waitFor()
  assert.equal(await page.locator('.stream .note').count(), 2)
}))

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

// ---- The account or the key of this PC

const keyText = 'Anthropic rechnet dabei jede Nachricht zusätzlich zum Abo ab.'
const used = agent => agent.calls.filter(({ name }) => name === 'send').map(({ key, text }) => [key, text])
const marker = page => page.locator('.by-key')

test('without a key nobody is asked anything', async () => {
  const agent = fakeAgent({ hasKey: false })
  await withCore(async ({ page }) => {
    await begin(page, '#text')
    await answers(page, 1)
    assert.equal(await marker(page).count(), 0)
    await page.getByRole('button', { name: 'Einstellungen' }).click()
    await page.getByText('Mit deinem Claude-Konto angemeldet').waitFor()
    assert.equal(await page.locator('#account').count(), 0)
    assert.doesNotMatch(await page.innerText('body'), /Schlüssel/)
  }, { agent })
})

test('with a key the first message asks once, and Enter on what is chosen goes on with the account', async () => {
  const agent = fakeAgent({ hasKey: true })
  await withCore(async ({ page }) => {
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').waitFor()
    await page.locator('#message').fill('Meine lange Nachricht')
    await page.keyboard.press('Enter')
    await page.getByRole('heading', { name: 'Womit soll Claude Code arbeiten?' }).waitFor()
    await page.getByText(keyText).waitFor()
    assert.deepEqual([await page.inputValue('#message'), agent.calls.length], ['Meine lange Nachricht', 0])
    await page.waitForFunction(() => document.activeElement.matches('.account [aria-checked=true]'))
    assert.match(await page.evaluate(() => document.activeElement.textContent), /^Mit deinem Claude-Abo$/)
    // What is typed in the meantime goes along.
    await page.locator('#message').fill('Meine längere Nachricht')
    await page.getByRole('button', { name: 'Speichern und senden' }).click()
    await answers(page, 1)
    assert.equal(await marker(page).count(), 0)
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await write(page, 'Noch eine')
    await page.getByRole('heading', { name: 'Noch eine' }).waitFor()
    await answers(page, 1)
    assert.deepEqual(used(agent), [[false, 'Meine längere Nachricht'], [false, 'Noch eine']])
  }, { agent })
})

test('the key is chosen with the keyboard, shown in the chat and changed in the settings for new chats only', async () => {
  const agent = fakeAgent({ hasKey: true })
  await withCore(async ({ page }) => {
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').waitFor()
    await write(page, 'Erster')
    await page.waitForFunction(() => document.activeElement.matches('.account [aria-checked=true]'))
    for (const key of ['ArrowDown', 'Tab', 'Enter']) await page.keyboard.press(key)
    await answers(page, 1)
    assert.equal(await marker(page).innerText(), 'API-Schlüssel')
    await page.getByRole('button', { name: 'Einstellungen' }).click()
    await page.getByText('Mit dem API-Schlüssel auf diesem PC, Abrechnung nach Verbrauch').waitFor()
    await page.locator('#account').click()
    await page.getByRole('option', { name: 'Mit deinem Claude-Abo' }).click()
    await page.getByText('Mit deinem Claude-Konto angemeldet').waitFor()
    await page.locator('.chat-row').getByText('Erster').click()
    await marker(page).waitFor()
    await write(page, 'Zweite')
    await answers(page, 2)
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await write(page, 'Anderer')
    await page.getByRole('heading', { name: 'Anderer' }).waitFor()
    await answers(page, 1)
    assert.equal(await marker(page).count(), 0)
    assert.deepEqual(used(agent), [[true, 'Erster'], [true, 'Zweite'], [false, 'Anderer']])
  }, { agent })
})

test('signed out, the key can be chosen, and the account leads to signing in without losing the message', async () => {
  for (const choice of ['key', 'plan']) {
    const agent = fakeAgent({ hasKey: true, state: 'login' }), codex = fakeAgent()
    await withCore(async ({ page }) => {
      await page.getByRole('button', { name: 'Neuer Chat' }).click()
      await page.locator('#folder').click()
      await page.getByLabel('Name des Projekts').waitFor()
      await page.getByRole('radio', { name: /Claude Code/ }).click()
      await write(page, 'Wichtig')
      await page.getByText('Dafür musst du dich noch anmelden.').waitFor()
      if (choice === 'key') await page.getByRole('radio', { name: /API-Schlüssel/ }).click()
      await page.getByRole('button', { name: 'Speichern und senden' }).click()
      if (choice === 'key') await answers(page, 1)
      else {
        await page.locator('.notice').getByRole('button', { name: 'Anmelden' }).waitFor()
        assert.equal(await page.inputValue('#message'), 'Wichtig')
        assert.match(await page.locator('.notice').innerText(), /Claude Code/)
      }
      assert.deepEqual(used(agent), choice === 'key' ? [[true, 'Wichtig']] : [])
      // Another AI never gets it instead.
      assert.deepEqual(codex.calls, [])
    }, { agents: { claude: agent, codex }, agent })
  }
})

const isChosen = (page, name) => page.getByRole('radio', { name }).getAttribute('aria-checked').then(value => value === 'true')

test('signing in on the way keeps Claude Code, the hint and the message, and then Enter sends it there', async () => {
  let now = 'login'
  const agent = fakeAgent({ hasKey: true, state: () => now }), codex = fakeAgent()
  await withCore(async ({ page }, { core }) => {
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').waitFor()
    await page.getByRole('radio', { name: /Claude Code/ }).click()
    await write(page, 'Wichtig')
    await page.getByRole('button', { name: 'Speichern und senden' }).click()
    const notice = page.locator('.notice'), again = notice.getByRole('button', { name: 'Erneut öffnen' })
    await notice.getByRole('button', { name: 'Anmelden' }).click()
    await again.waitFor()
    assert.deepEqual([await isChosen(page, /Codex/), await page.inputValue('#message')], [false, 'Wichtig'])
    // Too early: It waits for the sign-in.
    await page.locator('#message').press('Enter')
    await page.waitForTimeout(200)
    assert.deepEqual([used(agent), codex.calls, await page.inputValue('#message')], [[], [], 'Wichtig'])
    await again.focus()
    now = 'ready'
    await core.take('{"host":"consoleEnd","agent":"claude"}')
    await notice.waitFor({ state: 'detached' })
    assert.ok(await isChosen(page, /Claude Code/))
    await page.waitForFunction(() => document.activeElement.id === 'message')
    await page.keyboard.press('Enter')
    await answers(page, 1)
    assert.equal(await page.locator('.who').innerText(), 'Claude Code')
    assert.deepEqual([used(agent), codex.calls], [[[false, 'Wichtig']], []])
  }, { agents: { claude: agent, codex }, agent })
})

test('what is typed stays with its agent when that is no longer ready, an empty form takes another one', () => show('DeskErsterChat', async ({ page }, core) => {
  const tell = state => core.tell({ on: 'agents', agents: [{ agent: 'claude', state, account: null }, { agent: 'codex', state: 'ready', account: 'plan' }] })
  const notice = page.locator('.notice')
  tell('login')
  await page.waitForFunction(() => document.querySelector('[role=radio][aria-checked=true]')?.textContent.includes('Codex'))
  assert.equal(await notice.count(), 0)
  tell('ready')
  await page.getByRole('radio', { name: /Claude Code/ }).click()
  await page.locator('#message').fill('Nur für Claude')
  for (const [state, says] of [['failed', 'Lässt sich gerade nicht prüfen.'], ['login', 'Claude-Konto']]) {
    tell(state)
    await notice.getByText(says).waitFor()
    assert.equal(await isChosen(page, /Codex/), false, state)
  }
  // The keyboard still gets to the others.
  assert.equal(await page.getByRole('radio', { name: /Codex/ }).getAttribute('tabindex'), '0')
  tell('ready')
  await notice.waitFor({ state: 'detached' })
  assert.ok(await isChosen(page, /Claude Code/))
}))

test('while it is checked, the usual agent stays chosen, and so does the one the user picks', () => show('DeskErsterChat', async ({ page }, core) => {
  const tell = (claude, codex) => core.tell({ on: 'agents', agents: [{ agent: 'claude', state: claude, account: 'plan' }, { agent: 'codex', state: codex, account: 'plan' }] })
  const chosen = name => page.waitForFunction(name => document.querySelector('[role=radio][aria-checked=true]')?.textContent.includes(name), name)
  const again = () => page.getByRole('button', { name: 'Neuer Chat' }).click()
  tell('checking', 'ready')
  await again()
  await chosen('Claude Code')
  await page.getByRole('radio', { name: /Claude Code.*Wird geprüft/ }).waitFor()
  tell('ready', 'ready')
  await page.getByText('Wird geprüft').waitFor({ state: 'detached' })
  await chosen('Claude Code')
  // Picked with an empty field: It stays, whatever the check finds.
  tell('ready', 'checking')
  await page.getByRole('radio', { name: /Codex/ }).click()
  tell('ready', 'login')
  await page.locator('.notice').getByText('ChatGPT-Konto').waitFor()
  assert.equal(await isChosen(page, /Claude Code/), false)
  tell('ready', 'ready')
  await chosen('Codex')
  // Nothing picked: Without the usual one the form takes another.
  await again()
  tell('checking', 'ready')
  await again()
  await chosen('Claude Code')
  tell('login', 'ready')
  await chosen('Codex')
}))

test('adding a project takes along what is typed and who it is for', async () => {
  let folder
  await withCore(async ({ page }, { project }) => {
    folder = project
    await begin(page, '#text')
    await answers(page, 1)
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await page.getByRole('radio', { name: /Codex/ }).click()
    await page.locator('#message').fill('Nur für Codex')
    folder = join(project, '..', 'garten')
    mkdirSync(folder)
    await page.getByRole('button', { name: 'Projekt hinzufügen' }).click()
    await page.locator('#folder').getByText('garten').waitFor()
    assert.deepEqual([await isChosen(page, /Codex/), await page.inputValue('#message')], [true, 'Nur für Codex'])
  }, { agents: { claude: fakeAgent(), codex: fakeAgent() }, picks: () => [folder] })
})

test('the question stays true when Claude Code cannot be checked, and goes when there is no key to ask about', () => show('keyAsk', async ({ page }, core) => {
  const tell = values => core.tell({ on: 'agents', agents: [{ agent: 'claude', state: 'ready', account: 'plan', ...values }, { agent: 'codex', state: 'ready', account: 'plan' }] })
  tell({ state: 'failed', account: null, key: true, choice: null })
  await page.locator('.notice').getByText('Lässt sich gerade nicht prüfen.').waitFor()
  await page.getByRole('heading', { name: 'Womit soll Claude Code arbeiten?' }).waitFor()
  assert.equal(await page.getByText('nicht mehr auf diesem PC').count(), 0)
  assert.equal(await isChosen(page, /Codex/), false)
  tell({})
  await page.locator('.account').waitFor({ state: 'detached' })
  assert.ok(await isChosen(page, /Claude Code/))
}))

test('a refused key offers the account, and only a click changes the chat', async () => {
  const agent = fakeAgent({ hasKey: true })
  await withCore(async ({ page }) => {
    await page.getByRole('button', { name: 'Neuer Chat' }).click()
    await page.locator('#folder').click()
    await page.getByLabel('Name des Projekts').waitFor()
    await write(page, '#abgelehnt')
    await page.getByRole('radio', { name: /API-Schlüssel/ }).click()
    await page.getByRole('button', { name: 'Speichern und senden' }).click()
    await page.getByRole('heading', { name: 'Anthropic hat den API-Schlüssel nicht angenommen' }).waitFor()
    await page.getByRole('button', { name: 'Noch einmal versuchen' }).click()
    const sent = async n => { while (used(agent).length < n) await page.waitForTimeout(20) }
    await sent(2)
    await page.waitForTimeout(200)
    await page.getByRole('button', { name: 'Mit deinem Claude-Abo weiter' }).click()
    await marker(page).waitFor({ state: 'detached' })
    await sent(3)
    assert.deepEqual(used(agent).map(([key]) => key), [true, true, false])
  }, { agent })
})

test('a key that is gone is said before anything is sent, and the account is one click away', async () => {
  const asked = core => core.sent.filter(({ do: name }) => ['agent.choose', 'chat.plan', 'chat.create', 'chat.retry'].includes(name)).map(({ do: name, choice }) => [name, choice].filter(Boolean).join(' '))
  await show('keyGone', async ({ page }, core) => {
    await page.getByText('Der API-Schlüssel ist nicht mehr auf diesem PC').waitFor()
    await page.getByRole('button', { name: 'Mit deinem Claude-Abo weiter' }).click()
    assert.deepEqual(asked(core), ['chat.plan'])
  })
  await show('keyAskGone', async ({ page }, core) => {
    await page.getByRole('heading', { name: 'Der API-Schlüssel ist nicht mehr auf diesem PC' }).waitFor()
    assert.equal(await page.inputValue('#message'), scenes.keyAskGone.form.text)
    await page.getByRole('button', { name: 'Mit deinem Claude-Abo senden' }).click()
    await page.waitForTimeout(100)
    assert.deepEqual(asked(core), ['chat.create', 'agent.choose plan', 'chat.create'])
  })
})

test('what the key costs is in view with the question, even in the smallest window', () => show('keyAsk', async ({ page }) => {
  const inside = await page.getByText(keyText).evaluate(element => {
    const { top, bottom } = element.getBoundingClientRect(), view = document.querySelector('.page').getBoundingClientRect()
    return top >= view.top && bottom <= view.bottom
  })
  assert.ok(inside)
}, { viewport: { width: 640, height: 480 } }))

test('the question goes when another AI is chosen', () => show('keyAsk', async ({ page }) => {
  await page.getByRole('radio', { name: /Codex/ }).click()
  await page.locator('.account').waitFor({ state: 'detached' })
  await page.getByRole('radio', { name: /Claude Code/ }).click()
  assert.equal(await page.locator('.account').count(), 0)
}))
