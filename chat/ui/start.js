import { h } from './vendor/vue.js'
import { openLink } from './bridge.js'
import { icon, logo, pinbaseMark } from './icons.js'
import { button, Menu, progress } from './parts.js'
import { act, agentName, agentOf, agentsNow, chooseAccount, newChat } from './state.js'
import { number, t } from './texts.js'

const gigabytes = bytes => number(bytes / 1e9, { maximumFractionDigits: 1 })

const accounts = { plan: agent => `start.${agent}Ready`, key: () => 'start.signedInKey', pcKey: () => 'start.pcKey', open: () => 'start.pcKeyFound' }
const troubles = { space: 'start.space', internet: 'start.internet', failed: 'start.setUpFailed' }
const waits = { checking: 'start.checking', failed: 'start.failed', old: 'start.old', off: 'start.off', signing: 'start.signing' }

/** What the line of an agent says. In the form it is what the agent is good for. */
function agentText(info, inForm) {
  const { agent, state, account, done, total, trouble, key, choice } = info
  if (state === 'loading') {
    return [t('start.loaded', { done: gigabytes(done), total: gigabytes(total) }),
      progress(Math.round(100 * done / total), t('start.loadingLabel'))]
  }
  if (state === 'missing') return t(agent === 'local' ? 'start.step1' : 'start.missing')
  if (waits[state]) return t(waits[state])
  if (agent === 'local') {
    if (state === 'ready') return t('new.localHint')
    return t(troubles[trouble] ?? 'start.localHint', { size: number(Math.round(total / 1e9)) })
  }
  if (state === 'ready' && inForm && key && !choice) return t('new.openHint')
  if (state === 'ready' && !(inForm && account === 'plan')) return t(accounts[account]?.(agent) ?? 'start.signedIn')
  return t(`new.${agent}Hint`)
}

/** When one of these buttons was pressed. The next one may stand in its place now, and a double click must not press that as well. */
let pressedAt = 0

/** The buttons that bring an agent one step closer to ready. */
export function agentActions(info) {
  const { agent, guide } = info
  const action = (key, onClick) => button(t(key), onClick, { 'aria-label': `${t(key)}, ${agentName(agent)}` })
  const request = (key, name) => action(key, () => {
    if (Date.now() - pressedAt < 600) return
    pressedAt = Date.now()
    act(name, { agent })
  })
  switch (info.state) {
    case 'login': return [request('start.signIn', 'agent.signIn')]
    case 'signing': return [request('start.openAgain', 'agent.signIn'), request('start.cancel', 'agent.cancel')]
    case 'loading': return [request('start.cancel', 'agent.cancel')]
    case 'setup': return [request('start.setUp', 'agent.setup')]
    case 'off': return [request('start.run', 'agent.start')]
    case 'missing': return guide ? [action('start.install', () => openLink(guide))] : []
    case 'old': return guide ? [action('start.update', () => openLink(guide))] : []
    default: return []
  }
}

/** One agent with its state and next step. `inForm` for the list in „Neuer Chat“. */
export const agentLine = (info, inForm) => h('div', { class: 'agent', key: info.agent, tabindex: -1 }, [
  logo(info.agent, inForm ? 28 : 30),
  h('span', { class: 'agent-text' }, [h('b', agentName(info.agent)), h('p', agentText(info, inForm))]),
  info.state === 'ready' ? h('span', { class: 'ready' }, [icon('check', 18), t('start.stateReady')])
    : h('span', { class: 'buttons' }, agentActions(info))
])

export const agentHint = info => agentText(info, true)

const agentCard = () => h('div', { class: 'agents' }, [
  h('h2', { class: 'label' }, t('start.onThisPc')),
  h('div', { class: 'card large' }, agentsNow().map(info => agentLine(info)))
])

/** What the two ways to work with Claude Code are called. Its own sign-in is not always a subscription. */
export const accountText = ({ state, account }, choice) =>
  t(choice === 'key' ? 'account.key' : state === 'ready' && account !== 'plan' ? 'account.own' : 'account.plan')

/** Only there if this PC has a key or had one. */
function accountField() {
  const info = agentOf('claude')
  if (!info || info.key === undefined) return null
  const { key, choice } = info
  const now = choice ? accountText(info, choice) : t('account.later')
  return h('div', { class: 'part' }, [
    h('span', { class: 'label' }, t('account.newChats')),
    h(Menu, {
      id: 'account', class: 'field', kind: 'listbox', value: choice ?? undefined, label: t('account.newChats'), 'aria-label': `${t('account.newChats')}: ${now}`,
      items: ['plan', 'key'].map(way => ({ key: way, text: accountText(info, way), off: way === 'key' && !key,
        hint: way === 'key' && t(key ? 'account.cost' : 'account.gone') })),
      onChoose: way => chooseAccount('claude', way)
    }, () => [h('span', { class: 'clip' }, now), icon('down', 19)]),
    choice === 'key' && h('p', { class: 'hint' }, t(key ? 'account.cost' : 'account.gone'))
  ])
}

export const Start = {
  render() {
    const agents = agentsNow()
    const some = agents.some(({ state }) => state === 'ready')
    const all = some && agents.every(({ agent, state }) => agent === 'local' || state === 'ready')
    const checking = agents.some(({ state }) => state === 'checking')
    return h('section', { class: 'page start' }, h('div', [
      h('div', { class: 'welcome' }, [
        pinbaseMark(46, 52),
        h('h1', t(all ? 'start.ready' : 'start.welcome')),
        h('p', t(all ? 'start.readyHint' : 'start.welcomeHint'))
      ]),
      h('div', { class: 'begin' }, [
        button(t('start.begin'), () => newChat(), { primary: true, disabled: !some }),
        !some && !checking && h('p', { class: 'hint' }, t('start.needOne'))
      ]),
      agentCard()
    ]))
  }
}

export const Settings = {
  render: () => h('section', { class: 'page settings' }, h('div', [h('h1', t('nav.settings')), agentCard(), accountField()]))
}
