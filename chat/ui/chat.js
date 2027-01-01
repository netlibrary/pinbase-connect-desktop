import { h, nextTick } from './vendor/vue.js'
import { AskCard, askTitle, EndCard, endTitle } from './cards.js'
import { Compose, fileChip } from './compose.js'
import { Drawings } from './drawings.js'
import { icon } from './icons.js'
import { Markdown } from './markdown.js'
import { button, folderPath, Menu, NameField } from './parts.js'
import { act, agentName, current, focusMessage, isClosed, isMissing, isShared, isWorking, loadEarlier, send, showDrawings, state, stop } from './state.js'
import { blocks, StepCard } from './steps.js'
import { t, texts } from './texts.js'

/** So far from the end the view still follows new text. */
const NEAR = 40

const Own = {
  props: { item: Object },
  render() {
    const { text, files } = this.item
    return h('div', { class: 'own' }, [text && h('p', text), files.length > 0 && h('div', { class: 'chips' }, files.map(file => fileChip(file)))])
  }
}

const Reply = {
  props: { item: Object },
  render() {
    const { text, live, cut } = this.item
    if (!text) return null
    return [h(Markdown, { text, live: Boolean(live) }), cut && h('p', { class: 'note' }, t('cut.text'))]
  }
}

/** The open chat. A new one is made for every chat, so nothing of the last one stays. */
export const Chat = {
  data: () => ({ renaming: false, asksUnseen: false }),
  computed: {
    chat() { return current.value },
    items() { return state.open.items },
    draft() { return state.open.draft },
    blocks(_, before) { return blocks(this.items, isWorking(this.chat), before) },
    /** The card whose next step still counts */
    activeEnd() {
      const last = this.items.findLast(item => item.t === 'end' || item.t === 'user')
      return last?.t === 'end' && !last.again && (this.chat.state === 'held' || isClosed(this.chat)) ? last : null
    }
  },
  watch: {
    /** Who sends something wants to see what comes of it, wherever they were reading. */
    'draft.sentAt'() {
      this.follows = true
      this.moved = 0
      this.follow()
    },
    // A question or card of this moment is read out, older ones only count when they are looked at
    'items.length'() {
      const item = this.items.at(-1)
      if (item?.t === 'ask' && item.state === 'open') state.spoken = [askTitle(item), ...(item.changes ?? []).map(({ path }) => path)].join(' ')
      if (item?.t === 'end' && item.code !== 'stopped') state.spoken = endTitle(item, this.chat)
    }
  },
  created() {
    this.follows = true
    this.moved = 0
  },
  mounted() {
    this.sizes = new ResizeObserver(this.follow)
    this.sizes.observe(this.$refs.scroll)
    this.sizes.observe(this.$refs.stream)
    this.follow()
  },
  unmounted() { this.sizes.disconnect() },
  methods: {
    /** The next open question */
    question() { return this.$refs.scroll.querySelector('.ask') },
    follow() {
      const { scroll } = this.$refs
      if (this.follows) {
        scroll.scrollTop = scroll.scrollHeight
        // A question without enough room is read from its start
        const above = scroll.getBoundingClientRect().top - this.question()?.getBoundingClientRect().top
        if (above > 0) scroll.scrollTop -= above
      }
      this.look()
    },
    /** Whether a question waits where the user does not see it */
    look() {
      const view = this.$refs.scroll.getBoundingClientRect(), ask = this.question()?.getBoundingClientRect()
      this.asksUnseen = Boolean(ask) && (ask.top > view.bottom - 60 || ask.bottom < view.top + 60)
    },
    showQuestion() {
      this.follows = true
      this.moved = 0
      this.follow()
      this.question().focus()
    },
    /** From the drawings, which lie over it */
    async leadToQuestion() {
      state.open.drawings.full = false
      await nextTick()
      if (getComputedStyle(this.$refs.scroll).visibility === 'hidden') state.open.drawings = null
      await nextTick()
      this.showQuestion()
    },
    async onScroll() {
      const { scroll } = this.$refs
      if (!scroll) return // The last event of a chat that was just left
      this.look()
      // The view also moves when steps fold up or text comes in. Only the user ends the following.
      const byHand = Date.now() - this.moved < 500
      this.follows = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= NEAR || this.follows && !byHand
      if (scroll.scrollTop > 600 || !state.open.more || state.open.loading) return
      let fromEnd
      await loadEarlier(() => { fromEnd = scroll.scrollHeight - scroll.scrollTop })
      if (fromEnd === undefined || !this.$refs.scroll) return
      await nextTick()
      scroll.scrollTop = scroll.scrollHeight - fromEnd
    },
    /** Notes when the user last moved the view, Infinity while they hold it. A let go scroll bar is not reported. */
    onHand({ type, key }) {
      if (type !== 'keydown' || ['Tab', 'Home', 'PageUp', 'ArrowUp'].includes(key)) this.moved = type === 'pointerdown' ? Infinity : Date.now()
    },
    /** Who opens something wants to read it there, not at the end. Any other click has not moved the view. */
    onClick(event) {
      this.moved = 0
      if (event.target.closest('[aria-expanded]')) this.follows = false
    },
    action(key) {
      const { id, agent } = this.chat
      if (key === 'rename') this.renaming = true
      if (key === 'stop') stop()
      if (key === 'delete') {
        state.confirm = {
          text: [t('chat.deleteAsk'), agent !== 'local' && t('chat.deleteKeeps', { agent: agentName(agent) })].filter(Boolean).join(' '),
          action: t('chat.delete'), run: () => act('chat.remove', { chat: id })
        }
      }
    },
    renamed(title) {
      this.renaming = false
      if (title) act('chat.rename', { chat: this.chat.id, title })
      focusMessage()
    },
    head() {
      const { title, folder, state: now } = this.chat, { drawings } = state.open
      return h('header', { class: 'head' }, [
        h('div', { class: 'head-text' }, [
          this.renaming ? h(NameField, { value: title, label: t('chat.rename'), limit: 120, onDone: this.renamed })
            : h('h1', { class: 'clip', title }, title),
          h('div', { class: 'place' }, [icon('folder', 15), folderPath(folder)])
        ]),
        h('button', {
          type: 'button', id: 'drawings', class: 'toggle', title: t('draw.title'), 'aria-expanded': Boolean(drawings),
          onClick: () => { if (drawings) state.open.drawings = null; else showDrawings() }
        }, [icon('palette', 18), h('span', t('draw.title'))]),
        h(Menu, {
          class: 'icon-button', label: t('chat.more'), 'aria-label': t('chat.more'), title: t('chat.more'),
          items: [
            now === 'asking' && { key: 'stop', text: t('compose.stop') },
            { key: 'rename', text: t('chat.rename') }, { key: 'delete', text: t('chat.delete') }
          ].filter(Boolean),
          onChoose: this.action
        }, () => [icon('more', 20)])
      ])
    },
    block({ type, key, item, steps, working }) {
      const { chat } = this
      switch (type) {
        case 'user': return h(Own, { key, item })
        case 'text': return h(Reply, { key, item })
        case 'steps': return h(StepCard, { key, fold: key, steps, working, chat })
        case 'ask': return h(AskCard, { key, item })
        // Another version may have written one that has no text here.
        case 'note': return texts[`note.${item.code}`] && h('p', { key, class: 'note' }, t(`note.${item.code}`))
        case 'end': return h(EndCard, { key, item, chat, active: item === this.activeEnd })
      }
    },
    queued() {
      const { text, files } = this.chat.queued
      return h('div', { class: 'queued' }, [
        h('div', { class: 'own' }, [text && h('p', text), files.length > 0 && h('div', { class: 'chips' }, files.map(file => fileChip(file)))]),
        h('p', { class: 'hint' }, [t('compose.queued'), h('button', {
          type: 'button', class: 'link', onClick: async () => { await act('chat.unqueue', { chat: this.chat.id }); focusMessage() }
        }, t('compose.edit'))])
      ])
    }
  },
  render() {
    const { chat, activeEnd } = this
    if (!chat) return null
    const closed = isClosed(chat)
    const missing = isMissing(chat) && !closed && activeEnd?.code !== 'folder'
    const asking = chat.state === 'asking', answers = asking && !this.asksUnseen
    const placeholder = closed ? 'full.readOnly' : answers ? 'compose.instead' : activeEnd?.code === 'stuck' ? 'compose.rephrase' : 'compose.more'
    return [h('section', { class: 'chat', onKeydown: this.onHand }, [
      this.head(),
      h('div', { class: 'scroll', ref: 'scroll', tabindex: 0, role: 'region', 'aria-label': chat.title, onScrollPassive: this.onScroll, onWheelPassive: this.onHand, onPointerdown: this.onHand, onPointerup: this.onHand },
        h('div', { class: 'stream', ref: 'stream', onClickCapture: this.onClick }, [
          this.blocks.map(this.block),
          missing && h(EndCard, { key: 'folder', item: { code: 'folder' }, chat, active: true })
        ])),
      h('div', { class: 'foot' }, h('div', [
        this.asksUnseen && button(t('ask.show'), this.showQuestion, { name: 'down', class: 'button to-question' }),
        chat.queued && this.queued(),
        !closed && isShared(chat.folder, chat.id) && h('p', { class: 'hint' }, t('compose.shared')),
        h(Compose, {
          draft: this.draft, agent: chat.agent, rights: chat.rights, chat, closed, placeholder: t(placeholder),
          running: isWorking(chat), asking, answers, onSend: send, onStop: stop,
          onRights: rights => act('chat.rights', { chat: chat.id, rights })
        })
      ]))
    ]), state.open.drawings && h(Drawings, { chat: chat.id, asking, onQuestion: this.leadToQuestion })]
  }
}
