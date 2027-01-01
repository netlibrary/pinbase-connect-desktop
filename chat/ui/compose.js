import { h } from './vendor/vue.js'
import { icon, logo, stopIcon } from './icons.js'
import { button, iconButton, Menu, visible } from './parts.js'
import { agentLine } from './start.js'
import { agentFor, agentName, attach, canSend, detach, isBlind, keep, lacksKey, noReading, pasteImage, showDrawings, state, usePlan } from './state.js'
import { t } from './texts.js'

const levels = ['read', 'ask', 'write']
const symbols = { read: 'eye', ask: 'hand', write: 'edit' }
const fileSymbols = { image: 'image', text: 'file', path: 'file' }

/** An attached file, or a drawing to open. `remove` adds the button for taking it out again. */
export function fileChip(file, remove) {
  const { drawing } = file, opens = drawing && !remove
  return h(opens ? 'button' : 'span', {
    class: ['chip', { drawing }], key: file.key ?? file.name, ...opens && { type: 'button', onClick: () => showDrawings(drawing.theme) }
  }, [
    icon(drawing ? 'palette' : fileSymbols[file.kind], 16),
    h('span', { class: 'clip' }, visible(drawing?.name ?? file.name)),
    remove && iconButton('close', t('compose.detach', { name: file.name }), remove, { size: 15 })
  ])
}

function rightsItems(agent, rights, busy) {
  const locked = noReading(agent)
  return ['ask', 'write', 'read'].map(level => ({
    key: level, text: t(`rights.${level}`), icon: symbols[level], off: level === 'read' && locked,
    hint: level === 'read' && locked ? t('rights.readCodex')
      : busy && levels.indexOf(level) < levels.indexOf(rights) ? t('rights.stops')
        : level === 'read' && t('rights.readHint')
  }))
}

/** A chat that began with the key never goes on with the account by itself. */
const keyGone = () => h('div', { class: 'card notice' }, h('div', { class: 'agent' }, [
  logo('claude', 30),
  h('span', { class: 'agent-text' }, [h('b', t('account.gone')), h('p', t('account.goneChat'))]),
  h('span', { class: 'buttons' }, button(t('account.usePlan'), usePlan))
]))

/**
 * The field for a message, with everything that belongs to it. `chat` only in an open chat: It names the agent and
 * shows how full the chat is. `running` offers to stop. `answers`: what is typed answers a question the user can see.
 */
export const Compose = {
  props: { draft: Object, agent: String, rights: String, chat: Object, placeholder: String, rows: { default: 1 }, running: Boolean, asking: Boolean, answers: Boolean, closed: Boolean },
  emits: ['send', 'stop', 'rights'],
  methods: {
    input(event) {
      if (!this.draft.text) this.draft.declines = this.answers
      this.draft.text = event.target.value
      keep(this.draft)
    },
    keydown(event) {
      if (event.isComposing) return
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        this.$emit('send')
      } else if (event.key === 'Escape' && this.running && !state.open.drawings) this.$emit('stop')
    },
    paste(event) {
      const { items, types } = event.clipboardData
      if (types.includes('text/plain') || ![...items].some(item => item.type.startsWith('image/'))) return
      event.preventDefault()
      pasteImage(this.draft)
    },
    /** Right after sending, this button is where the one for sending was. A double click must not stop. */
    pressStop() {
      if (Date.now() - this.draft.sentAt > 600) this.$emit('stop')
    },
    buttons() {
      const { draft, running } = this
      const filled = Boolean(draft.text || draft.files.length)
      return [
        running && h('button', { type: 'button', key: 'stop', class: ['send', { second: filled }], 'aria-label': t('compose.stop'), title: t('compose.stop'), onClick: this.pressStop }, stopIcon()),
        (filled || !running) && h('button', { type: 'button', key: 'send', class: 'send', 'aria-label': t('compose.send'), title: t('compose.send'), disabled: !canSend(draft), onClick: () => this.$emit('send') }, icon('up', 20))
      ]
    },
    fill() {
      const { fill } = this.chat ?? {}
      if (fill == null) return null
      return h('span', { class: ['fill', { full: fill >= 100 }], title: t('compose.usedHint') },
        [h('i', h('b', { style: { width: `${fill}%` } })), h('span', t('compose.used', { percent: fill })), h('b', { 'aria-hidden': 'true' }, t('compose.usedShort', { percent: fill }))])
    }
  },
  render() {
    const { draft, agent, chat, closed } = this
    const long = draft.text.length > state.limits.text
    const error = long ? t('error.long') : isBlind(draft) ? t('error.file.image') : draft.error || state.alert
    const info = agentFor(agent, chat)
    return [
      chat && !closed && lacksKey(chat) && keyGone(),
      draft.needsAgent && info && info.state !== 'ready' && h('div', { class: 'card notice' }, agentLine(info)),
      error && h('p', { class: 'error', role: 'alert' }, error),
      h('div', { class: ['compose', { closed }] }, [
        draft.files.length > 0 && h('div', { class: 'chips' }, draft.files.map(file => fileChip(file, () => detach(draft, file)))),
        h('textarea', {
          id: 'message', rows: this.rows, class: `rows-${this.rows}`, value: draft.text, 'aria-label': t('compose.label'), placeholder: this.placeholder, disabled: closed,
          onInput: this.input, onKeydown: this.keydown, onPaste: this.paste
        }),
        h('div', { class: 'compose-row' }, [
          !closed && iconButton('add', t('compose.attach'), () => attach(draft)),
          chat && h('span', { class: 'tool who', title: agentName(agent) }, [logo(agent, 17), h('span', agentName(agent))]),
          chat?.key && h('span', { class: 'tool by-key', title: t('account.cost') }, [icon('key', 17), h('span', t('account.marker'))]),
          !closed && h(Menu, {
            class: 'tool', kind: 'listbox', value: this.rights, label: t('rights.label'), title: t('rights.label'),
            items: rightsItems(agent, this.rights, this.running || this.asking), onChoose: level => this.$emit('rights', level)
          }, () => [icon(symbols[this.rights], 17), h('span', t(`rights.${this.rights}`)), icon('down', 17)]),
          h('span', { class: 'space' }),
          !closed && this.fill(),
          !closed && this.buttons()
        ])
      ])
    ]
  }
}
