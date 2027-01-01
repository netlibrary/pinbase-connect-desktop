import { h, nextTick } from './vendor/vue.js'
import { ask } from './bridge.js'
import { icon } from './icons.js'
import { button, iconButton } from './parts.js'
import { act, pickFolder, state } from './state.js'
import { day, t } from './texts.js'

/** What a page gets to stand in until it has told how much it fills */
const WIDTH = 1440, HEIGHT = 900
/** What the page in a frame says about itself: {size?, escape, click}. Anything can come from there. */
function saidBy(frame, event) {
  if (!frame || event.source !== frame.contentWindow) return {}
  const { data } = event, size = data?.pinbaseSize
  const fits = Array.isArray(size) && size.length === 2 && size.every(length => Number.isInteger(length) && length >= 1 && length <= 20_000)
  return { size: fits ? size : undefined, escape: data?.pinbaseEscape === true, click: data?.pinbaseClick === true }
}
/** So many messages in a second would leave the page no time for anything else. */
const FLOOD = 500
const zooms = [0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4]

/** Pages are strangers here: They run, but reach neither this window nor the network. */
const frame = (file, more) => h('iframe', { key: file.url, sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', src: file.url, ...more })

/** A page that floods the window with messages or whose process has ended is no longer shown, until the view or the drawing changes. */
const isBroken = file => Boolean(file?.url && state.open.drawings?.broken.some(address => file.url.startsWith(address)))

/** A drawing in small. A page without a picture of its own is only there while it can be seen. */
const Preview = {
  props: { file: Object },
  data: () => ({ seen: false, width: WIDTH }),
  mounted() {
    addEventListener('message', this.hear)
    this.view = new IntersectionObserver(entries => { this.seen = entries.at(-1).isIntersecting }, { scrollMargin: '200px' })
    this.view.observe(this.$el)
  },
  unmounted() {
    this.view.disconnect()
    removeEventListener('message', this.hear)
  },
  methods: {
    hear(event) { this.width = saidBy(this.$el.querySelector('iframe'), event).size?.[0] ?? this.width }
  },
  render() {
    const { file, seen } = this, picture = file.kind === 'image' ? file.url : file.thumb
    return h('span', { class: 'preview', inert: true }, [
      picture ? h('img', { src: picture, alt: '', loading: 'lazy', decoding: 'async' })
        : file.kind === 'page' && !isBroken(file) ? seen && frame(file, { tabindex: -1, scrolling: 'no', style: { '--width': `${this.width}px` } }) : icon('file', 24)
    ])
  }
}

const close = () => { state.open.drawings = null }
const closeButton = () => iconButton('close', t('draw.close'), close)

/** One topic large, with its earlier versions. `changes` grows with every change in the folder. */
const Drawing = {
  props: { chat: String, theme: String, name: String, changes: Number, full: Boolean },
  emits: ['back', 'leave', 'full'],
  // key: the chosen version, at: the chosen file in it, zoom: null as it suits, 'whole' or a number, size: of the drawing itself
  data: () => ({ versions: null, key: null, at: 0, zoom: null, size: null, room: [0, 0] }),
  computed: {
    version() { return this.versions?.find(({ key }) => key === this.key) ?? this.versions?.[0] },
    file() { return this.version?.files[Math.min(this.at, this.version.files.length - 1)] },
    address() { return this.file?.url },
    shows() { return this.file?.kind !== 'none' && !isBroken(this.file) },
    scale() {
      if (!this.size) return 1
      const [wide, high] = this.size.map((length, i) => Math.min(1, Math.max(0.01, this.room[i] / length)))
      if (typeof this.zoom === 'number') return this.zoom
      // A long page would be too small to see anything.
      return !this.zoom && high < wide * 0.6 ? wide : Math.min(wide, high)
    }
  },
  watch: {
    changes() { this.load() },
    /** The same file after a change keeps its height, so the view does not jump. */
    address(now, before) {
      const same = now && before && now.split('?')[0] === before.split('?')[0]
      if (this.file?.kind !== 'page') this.size = same ? this.size : null
      else this.size = [WIDTH, same && this.size ? this.size[1] : HEIGHT]
    }
  },
  mounted() {
    this.sizes = new ResizeObserver(([{ contentRect: { width, height } }]) => { this.room = [width, height] })
    this.sizes.observe(this.$refs.stage)
    this.$refs.stage.focus()
    addEventListener('message', this.hear)
    this.load()
  },
  unmounted() {
    this.sizes.disconnect()
    removeEventListener('message', this.hear)
  },
  methods: {
    async load() {
      try { this.versions = (await ask('drawings.open', { chat: this.chat, theme: this.theme })).versions } catch { return this.$emit('back') }
      this.keepPlace()
    },
    /** The button with the focus may be gone or off now. */
    async keepPlace(at = document.activeElement) {
      const own = this.$refs.stage?.parentElement.contains(at)
      await nextTick()
      if (own && (!at.isConnected || at.disabled)) this.$refs.stage?.focus()
    },
    turn(at) {
      this.at = at
      this.keepPlace()
    },
    hear(event) {
      const { size, escape } = saidBy(this.$refs.stage.querySelector('iframe'), event)
      if (size) this.size = size
      if (escape) this.$emit('leave')
    },
    /** Keeps the middle of the view where it is. */
    async zoomTo(zoom) {
      const { stage } = this.$refs
      const middle = [(stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth, (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight]
      this.zoom = zoom
      await nextTick()
      stage.scrollTo(middle[0] * stage.scrollWidth - stage.clientWidth / 2, middle[1] * stage.scrollHeight - stage.clientHeight / 2)
    },
    choose(version) {
      this.key = version.key
      this.at = 0
    },
    label(version) {
      if (version.current) return t('draw.current')
      if (!version.date) return version.name
      const text = day(version.date + 'T00:00')
      return version.name && this.versions.filter(({ date }) => date === version.date).length > 1 ? `${text}, ${version.name}` : text
    },
    async onArrow(event) {
      const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key], next = way && this.versions[this.versions.indexOf(this.version) + way]
      if (!next) return
      event.preventDefault()
      this.choose(next)
      await nextTick()
      this.$refs.versions.querySelector('[aria-current]').focus()
    },
    head() {
      const { file, version, scale, size, full } = this, count = version?.files.length ?? 0, at = version?.files.indexOf(file)
      return h('header', { class: 'head inner' }, [
        iconButton('back', t('draw.all'), () => this.$emit('back')),
        h('h2', { class: 'clip', title: this.name }, this.name),
        count > 1 && h('div', { class: 'group' }, [
          h('span', { class: 'clip', title: file.name }, file.name),
          iconButton('left', t('draw.previous'), () => this.turn(at - 1), { disabled: !at }),
          h('span', t('draw.fileOf', { at: at + 1, total: count })),
          iconButton('right', t('draw.next'), () => this.turn(at + 1), { disabled: at === count - 1 })
        ]),
        size && this.shows && h('div', { class: 'group' }, [
          iconButton('minus', t('draw.zoomOut'), () => this.zoomTo(zooms.findLast(zoom => zoom < scale - 0.005)), { size: 19, disabled: scale <= zooms[0] }),
          h('button', { type: 'button', class: 'percent', title: t('draw.fit'), onClick: () => this.zoomTo('whole') }, t('draw.percent', { percent: Math.round(scale * 100) })),
          iconButton('add', t('draw.zoomIn'), () => this.zoomTo(zooms.find(zoom => zoom > scale + 0.005)), { size: 19, disabled: scale >= zooms.at(-1) })
        ]),
        iconButton('full', t(full ? 'draw.back' : 'draw.full'), () => this.$emit('full', !full), { size: 18 }),
        closeButton()
      ])
    },
    sheet() {
      const { file, size, scale } = this
      if (!file) return null
      if (!this.shows) return h('p', { class: 'cannot' }, t('draw.cannotShow', { name: file.name }))
      const label = t('draw.label', { name: this.version.files.length > 1 ? file.name : this.name })
      const [width, height] = size ?? [0, 0], px = length => `${length}px`
      return h('div', { class: 'sheet', style: { width: px(width * scale), height: px(height * scale) } }, file.kind === 'page'
        ? frame(file, { title: label, style: { width: px(width), height: px(height), transform: `scale(${scale})` } })
        : h('img', { key: file.url, src: file.url, alt: label, onLoad: ({ target }) => { this.size = [target.naturalWidth, target.naturalHeight] } }))
    },
    strip() {
      if (!(this.versions?.length > 1)) return null
      return h('div', { class: 'versions' }, [
        h('div', { class: 'label', id: 'versions' }, t('draw.versions')),
        h('div', { ref: 'versions', role: 'group', 'aria-labelledby': 'versions', onKeydown: this.onArrow }, this.versions.map(version => {
          const on = version === this.version, label = this.label(version)
          return h('button', { type: 'button', class: 'version', key: version.key, 'aria-current': on ? 'true' : null, tabindex: on ? 0 : -1, title: label, onClick: () => this.choose(version) },
            [h(Preview, { file: version.files[0] }), h('span', { class: 'clip' }, label)])
        }))
      ])
    }
  },
  render() {
    return [this.head(), h('div', { class: 'stage', ref: 'stage', tabindex: 0, role: 'region', 'aria-label': this.name }, this.sheet()), this.strip()]
  }
}

/** The drawings of the open chat: all topics, or one of them large. Looks at them only, nothing here changes a file. */
export const Drawings = {
  props: { chat: String, asking: Boolean },
  emits: ['question'],
  data: () => ({ themes: null }),
  computed: { view() { return state.open.drawings } },
  watch: {
    'view.changes'() {
      this.view.broken = []
      this.load()
    },
    async 'view.theme'(theme, before) {
      this.view.full &&= Boolean(theme)
      this.view.broken = []
      if (theme || !this.holdsFocus()) return
      await nextTick()
      ;([...this.$el.querySelectorAll('.theme')].find(({ dataset }) => dataset.theme === before) ?? this.$el).focus()
    }
  },
  created() { this.counts = new WeakMap() },
  mounted() {
    for (const [type, listener] of this.listeners()) addEventListener(type, listener, true)
    this.$el.focus()
    addEventListener('keydown', this.onKeydown)
    this.load()
  },
  beforeUnmount() { this.focused = this.holdsFocus() },
  unmounted() {
    removeEventListener('keydown', this.onKeydown)
    for (const [type, listener] of this.listeners()) removeEventListener(type, listener, true)
    ask('drawings.close', { chat: this.chat }).catch(() => {})
    if (this.focused) document.getElementById('drawings')?.focus()
  },
  methods: {
    listeners() { return [['message', this.count], ['keydown', this.invite], ['message', this.invite], ['focusin', this.stay], ['blur', this.keepFocus]] },
    /** A page that floods the window goes, together with the frames it may have inside. */
    count({ source }) {
      let page = source
      while (page && page.parent !== window && page.parent !== page) page = page.parent
      if (!page) return
      const count = this.counts.get(page) ?? { since: Date.now(), messages: 0 }
      if (Date.now() - count.since > 1000) Object.assign(count, { since: Date.now(), messages: 0 })
      this.counts.set(page, count)
      if (++count.messages !== FLOOD) return
      const frame = [...this.$el.querySelectorAll('iframe')].find(({ contentWindow }) => contentWindow === page)
      if (frame) this.view.broken.push(frame.src)
    },
    /** Tab and a click into the page lead there. */
    invite(event) {
      const page = this.$el.querySelector('.sheet iframe'), { click } = saidBy(page, event)
      if (click || event.key === 'Tab') this.invited = Date.now()
      // Told too late, the focus has already been taken back.
      if (click) setTimeout(() => { if (document.activeElement !== page) page.focus() }, 50)
    },
    stay({ target }) { if (target.tagName !== 'IFRAME') Object.assign(this, { own: target, inside: null }) },
    /** A page must not take the focus by itself. Otherwise what the user types for the chat would end up in there. */
    keepFocus() {
      // While the focus is still moving, it cannot be moved back.
      setTimeout(() => {
        const at = document.activeElement
        if (at.tagName !== 'IFRAME' || at === this.inside) return
        if (Date.now() - this.invited < 500) this.inside = at
        else this.own.focus()
      })
    },
    holdsFocus() { return this.$el.contains(document.activeElement) },
    async load() {
      const themes = (await act('drawings.list', { chat: this.chat }))?.themes ?? [], focused = this.holdsFocus()
      this.themes = themes
      await nextTick()
      // The topic with the focus may be gone.
      if (focused && !this.holdsFocus()) this.$el.focus()
    },
    async chooseFolder() {
      const found = await pickFolder()
      const listed = found && await act('drawings.folder', { chat: this.chat, pick: found.pick })
      if (listed) this.themes = listed.themes
    },
    /** One step back: from the full window, from a drawing, from here */
    leave() {
      if (this.view.full) this.view.full = false
      else if (this.view.theme) this.view.theme = null
      else close()
    },
    onKeydown(event) {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !state.confirm) this.leave()
    },
    overview() {
      const { themes } = this
      return [
        h('header', { class: 'head' }, [h('h2', t('draw.title')), closeButton()]),
        themes?.length ? h('div', { class: 'themes' }, themes.map(({ theme, name, at, file }) =>
          h('button', { type: 'button', class: 'theme', key: theme, 'data-theme': theme, onClick: () => { this.view.theme = theme } },
            [h(Preview, { file }), h('b', name), h('small', day(at))])))
          : themes && h('div', { class: 'none' }, [
            icon('palette', 38), h('h3', t('draw.none')), h('p', t('draw.noneHint')),
            button(t('new.otherFolder'), this.chooseFolder), state.alert && h('p', { class: 'error', role: 'alert' }, state.alert)
          ])
      ]
    }
  },
  render() {
    const { theme, full, changes } = this.view
    return h('section', { class: ['drawings', { full }], tabindex: -1, 'aria-label': t('draw.title') }, [theme && this.themes
      ? h(Drawing, {
        key: theme, chat: this.chat, theme, changes, full, name: this.themes.find(entry => entry.theme === theme)?.name ?? theme,
        onBack: () => { this.view.theme = null }, onLeave: this.leave, onFull: on => { this.view.full = on }
      })
      : !theme && this.overview(),
    this.asking && button(t('ask.show'), () => this.$emit('question'), { name: 'left', class: 'button to-question' })])
  }
}
