import { h } from './vendor/vue.js'
import { agentActions } from './start.js'
import { icon } from './icons.js'
import { button, lineCount, visible } from './parts.js'
import {
  act, agentName, agentOf, answer, isMissing, isReady, lacksKey, lastOwnText, newChat, now, otherAgent, pickFolder, recap, sendAgain, sendText, state, usePlan
} from './state.js'
import { moment, t, texts } from './texts.js'

const path = change => visible(change.to ? `${change.path} → ${change.to}` : change.path)

const fileLine = (name, change) => h('div', { class: 'file' }, [icon('file', 16), h('span', { class: 'mono' }, name), change && lineCount(change)])

/** The changed lines of a file. Where the numbers jump, lines in between are not shown. */
export function diff(change) {
  const rows = []
  let last
  change.lines.forEach(([sign, n, text], i) => {
    if (sign !== '-') {
      if (last && n > last + 1) rows.push(h('div', { class: 'diff-line gap', key: `gap-${i}` }, '…'))
      last = n
    }
    rows.push(h('div', { class: ['diff-line', { plus: sign === '+', minus: sign === '-' }], key: i }, [
      h('span', n), h('span', { class: sign === '+' ? 'good' : 'bad' }, sign === '-' ? '−' : sign), h('span', visible(text))
    ]))
  })
  if (change.cut) rows.push(h('div', { class: 'diff-line gap', key: 'cut' }, `… ${t('cut.lines', { n: change.cut })}`))
  return h('div', { class: 'diff mono', tabindex: 0 }, h('div', rows))
}

export function askTitle({ kind, changes = [] }) {
  if (kind !== 'file') return t(`ask.${kind}`)
  if (changes.length > 1) return t('ask.files', { n: changes.length })
  return t({ add: 'ask.create', remove: 'ask.delete', move: 'ask.move' }[changes[0]?.kind] ?? 'ask.file')
}

/** When the last question was answered. The next one may stand in its place now. */
let answeredAt = 0

export const AskCard = {
  props: { item: Object },
  data: () => ({ answered: false, shownAt: Date.now() }),
  unmounted() { answeredAt = Date.now() },
  methods: {
    async answer(yes, always) {
      if (this.answered) return
      // A double click must not allow what nobody has read.
      if (yes && Date.now() - Math.max(this.shownAt, answeredAt) < 600) return
      this.answered = true
      await answer(this.item, yes, always)
      this.answered = false
    }
  },
  render() {
    const { kind, changes, command, detail, target, label, always, outside } = this.item
    const hint = kind === 'program' ? t('ask.programHint') : always && t('ask.alwaysHint')
    const single = changes?.length === 1 && changes[0]
    return h('section', { class: 'card ask', tabindex: -1, 'data-i': this.item.i, 'aria-label': askTitle(this.item) }, [
      h('header', [
        h('h2', askTitle(this.item)),
        single && fileLine(path(single), single),
        kind === 'read' && target && fileLine(visible(target)),
        kind === 'other' && label && h('p', label),
        outside && h('p', { class: 'warning' }, [icon('warn', 16), t('ask.outside')])
      ]),
      command && h('pre', { class: 'what mono', tabindex: 0 }, visible(command)),
      detail && h('pre', { class: 'what mono', tabindex: 0 }, visible(detail)),
      single && single.lines.length > 0 && h('div', { class: 'what' }, diff(single)),
      changes?.length > 1 && h('div', { class: 'what many', tabindex: 0 },
        changes.map((change, i) => h('div', { key: i }, [fileLine(path(change), change), change.lines.length > 0 && diff(change)]))),
      h('footer', [
        h('div', { class: 'buttons' }, [
          button(t('ask.allow'), () => this.answer(true), { primary: true }),
          button(t('ask.decline'), () => this.answer(false)),
          always && button(t('ask.always'), () => this.answer(true, true))
        ]),
        hint && h('p', { class: 'hint' }, hint)
      ])
    ])
  }
}

// ---------- After a run

const local = (agent, a, b) => t(agent === 'local' ? a : b, { agent: agentName(agent) })

export function endTitle(item, { agent, folder }) {
  const name = { agent: agentName(agent) }
  switch (item.code) {
    case 'stopped': return t('chat.stopped')
    case 'stuck': return t('stuck.title')
    case 'full': return t('full.title')
    case 'limit': return item.until ? t('end.limit', { ...name, time: moment(item.until) }) : t('end.limitOpen', name)
    case 'offline': return local(agent, 'local.off', 'end.offline')
    case 'model': return local(agent, 'local.gone', 'end.model')
    case 'folder': return t('end.folder', { path: visible(folder) })
    default: return t(texts[`end.${item.code}`] ? `end.${item.code}` : 'end.failed', name)
  }
}

/** A new chat with the last own message and its files, for the same project and folder. */
async function again(chat, agent, more) {
  const files = more?.files ?? (await act('chat.files', { chat: chat.id }))?.files ?? []
  newChat({ project: chat.project, folder: chat.folder, agent, from: chat.id, text: lastOwnText(), ...more, files })
}
const primary = (text, onClick) => button(text, onClick, { primary: true })
const retry = (main = true) => button(t('end.again'), sendAgain, { primary: main })
const switchTo = (chat, agent, main) => button(t('stuck.switch', { agent: agentName(agent) }), () => again(chat, agent), { primary: main })

async function move(chat) {
  const found = await pickFolder()
  if (found) act('project.move', { project: chat.project, folder: chat.folder, pick: found.pick })
}

/** With the key not accepted or paid for, the account is the other way. Without the key the card above the field says so. */
const keyOr = chat => !chat.key ? retry() : !lacksKey(chat) && [retry(), button(t('account.usePlan'), async () => { if (await usePlan()) sendAgain() })]

/** The one next step of a card. */
function next(item, chat) {
  const other = otherAgent(chat.agent)
  switch (item.code) {
    case 'login': case 'old': return isReady(chat.agent, chat) ? retry() : agentActions(agentOf(chat.agent))
    case 'key': case 'credit': return keyOr(chat)
    case 'offline': case 'model': return chat.agent !== 'local' || isReady('local') ? retry() : agentActions(agentOf('local'))
    case 'limit': return [other && switchTo(chat, other, true), (!item.until || now.value >= item.until) && retry(!other)]
    case 'folder': return isMissing(chat)
      ? [primary(t('first.choose'), () => move(chat)), button(t('end.folderCheck'), () => act('project.check', { project: chat.project }))]
      : chat.state === 'held' && retry()
    case 'broken': return primary(t('end.continue'), () => sendText(t('end.continue')))
    case 'input': return primary(t('end.newChat'), () => {
      const { text, files } = state.open.draft
      again(chat, chat.agent, text || files.length ? { text, files } : {})
    })
    case 'lost': return primary(t('end.newChat'), () => again(chat, chat.agent, { text: recap() }))
    default: return retry()
  }
}

function stuck(item, chat, active) {
  const other = active && otherAgent(chat.agent)
  const why = { steps: 'steps', time: 'time', repeat: 'repeat', loop: 'repeat' }[item.why] ?? 'talk'
  const changed = { none: 'stuck.unchanged', some: 'stuck.changed' }[item.changed]
  return [
    h('p', [t(`stuck.${why}`), changed && ` ${t(changed)}`]),
    active && h('p', other ? t('stuck.next', { agent: agentName(other) }) : t('stuck.nextAlone')),
    other && h('div', { class: 'buttons' }, switchTo(chat, other)),
    other && h('p', { class: 'hint' }, t('stuck.switchHint'))
  ]
}

const labels = ['full.task', 'full.done', 'full.open'].flatMap(key => texts[key])
const summaryLine = line => {
  const label = labels.find(text => line.startsWith(text))
  return h('p', label ? [h('b', label), line.slice(label.length)] : line)
}

function full(item, chat) {
  const continued = { hint: t('new.summaryFrom', { chat: chat.title }), text: item.summary, files: [] }
  return item.summary ? [
    h('p', t('full.body')),
    h('div', { class: 'summary' }, item.summary.split('\n').map(summaryLine)),
    h('p', { class: 'hint' }, t('full.hint')),
    h('div', { class: 'buttons' }, primary(t('full.continue'), () => again(chat, chat.agent, continued)))
  ] : [
    h('p', t('full.bodyAgent')),
    h('div', { class: 'buttons' }, primary(t('end.newChat'), () => again(chat, chat.agent))),
    h('p', { class: 'hint' }, t('full.plain'))
  ]
}

/** The titles once the agent is ready again */
const solved = { login: 'end.loginDone', old: 'end.oldDone' }

/** `active`: nothing has happened since, so the card still offers its next step. */
export const EndCard = {
  props: { item: Object, chat: Object, active: Boolean },
  render() {
    const { item, chat, active } = this
    if (item.code === 'stopped') return h('p', { class: 'note' }, [icon('pause', 15), endTitle(item, chat)])
    const steps = active && !['stuck', 'full'].includes(item.code) && [next(item, chat)].flat().filter(Boolean)
    return h('section', { class: ['card', 'end', item.code] }, [
      h('h2', active && isReady(chat.agent, chat) && solved[item.code] ? t(solved[item.code], { agent: agentName(chat.agent) }) : endTitle(item, chat)),
      item.code === 'stuck' && stuck(item, chat, active),
      item.code === 'full' && full(item, chat),
      steps?.length > 0 && h('div', { class: 'buttons' }, steps)
    ])
  }
}
