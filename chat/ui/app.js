import { createApp, h } from './vendor/vue.js'
import { openLink, retry, setZoom } from './bridge.js'
import { Chat } from './chat.js'
import { Create } from './create.js'
import { icon, pinbaseMark, sidebarIcon } from './icons.js'
import { button, Confirm } from './parts.js'
import { Settings, Start } from './start.js'
import { Sidebar } from './sidebar.js'
import { act, current, newChat, refresh, start, state } from './state.js'
import { setLanguage, t } from './texts.js'

setLanguage(navigator.language.slice(0, 2))

const views = { start: Start, new: Create, settings: Settings }
const narrow = matchMedia('(max-width: 759px)')

/** An agent the user looks at right now is not ready yet. */
const waitsForAgent = () => !state.trouble && (state.view === 'chat'
  ? state.agents.some(info => info.agent === current.value?.agent && info.state !== 'ready')
  : state.agents.some(info => info.state !== 'ready'))

const App = {
  data: () => ({ side: !narrow.matches && localStorage.getItem('sidebar') !== 'closed', narrow: narrow.matches }),
  mounted() {
    narrow.addEventListener('change', () => {
      this.narrow = narrow.matches
      this.side = !narrow.matches && localStorage.getItem('sidebar') !== 'closed'
    })
    addEventListener('keydown', this.onKeydown)
    addEventListener('focus', () => state.ready && act('agents.check'))
    setInterval(() => { if (state.ready && waitsForAgent()) act('agents.check') }, 5000)
  },
  methods: {
    toggle() {
      const full = state.open?.drawings?.full
      if (full) state.open.drawings.full = false
      this.side = full || !this.side
      if (!this.narrow) localStorage.setItem('sidebar', this.side ? 'open' : 'closed')
      this.keepFocus()
    },
    /** On a narrow window the sidebar lies over the chat and makes room after a choice. */
    opened() {
      if (!this.narrow) return
      this.side = false
      this.keepFocus()
    },
    /** Finds a place for the focus when its own is gone or lies under the sidebar. */
    async keepFocus() {
      await this.$nextTick()
      const { activeElement: at } = document
      if (at !== document.body && !at.closest('[inert]')) return
      (this.side ? document.querySelector('.sidebar button') : document.getElementById('message') ?? document.querySelector('.bar button')).focus()
    },
    async onKeydown(event) {
      if (event.key === 'Escape' && this.narrow && this.side) {
        event.preventDefault()
        return this.toggle()
      }
      if (!event.ctrlKey || event.altKey || event.shiftKey && event.key !== '+') return
      const key = event.key.toLowerCase()
      const zoom = { '+': 0.1, '-': -0.1, 0: 0, '=': 0.1 }[event.key]
      if (zoom !== undefined) {
        const now = Number(localStorage.getItem('zoom')) || 1
        const value = zoom ? Math.min(2, Math.max(0.5, Math.round((now + zoom) * 10) / 10)) : 1
        localStorage.setItem('zoom', value)
        setZoom(value)
      } else if (!state.ready || state.trouble || state.confirm) return
      else if (key === 'n') newChat()
      else if (key === 'b') this.toggle()
      else if (key === 'k') {
        this.side = true
        await this.$nextTick()
        document.getElementById('search')?.focus()
      } else return
      event.preventDefault()
    },
    bar() {
      const label = t(this.side ? 'window.sidebarHide' : 'window.sidebarShow')
      return h('div', { class: 'bar' }, [
        state.ready && !state.trouble && h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label, 'aria-expanded': this.side, onClick: this.toggle }, sidebarIcon()),
        h('span', { class: 'brand' }, [pinbaseMark(15, 17), h('span', ['Pinbase ', h('b', 'Desktop')])])
      ])
    },
    trouble() {
      return h('main', { class: 'main' }, h('section', { class: 'page trouble' }, h('div', [
        icon('warn', 38), h('h1', t(state.trouble === 'taken' ? 'trouble.taken' : 'trouble.down')),
        button(t('trouble.again'), () => {
          if (state.trouble === 'down') retry()
          else refresh()
        }, { primary: true })
      ])))
    }
  },
  render() {
    if (state.trouble) return [this.bar(), this.trouble()]
    if (!state.ready) return this.bar()
    return [
      this.bar(),
      h('div', { class: ['columns', { over: this.narrow && this.side }] }, [
        this.side && h(Sidebar, { onOpened: this.opened }),
        this.narrow && this.side && h('div', { class: 'veil', onClick: this.toggle }),
        h('main', { class: 'main', inert: this.narrow && this.side }, state.view === 'chat' ? current.value && h(Chat, { key: state.open.id }) : h(views[state.view], { key: state.view }))
      ]),
      // Where there is a field, it stands above it.
      state.alert && ['start', 'settings'].includes(state.view) && h('p', { class: 'alert', role: 'alert' }, state.alert),
      h('p', { class: 'hidden', 'aria-live': 'polite' }, state.spoken),
      state.confirm && h(Confirm, { confirm: state.confirm, onDone: () => { state.confirm = null } })
    ]
  }
}

// Links leave the window through the browser of the user, never inside it
addEventListener('click', event => {
  const link = event.target.closest?.('a[href]')
  if (!link) return
  event.preventDefault()
  openLink(link.href)
})

start()
createApp(App).mount(document.body)
