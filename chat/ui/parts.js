import { h, nextTick } from './vendor/vue.js'
import { icon } from './icons.js'
import { t } from './texts.js'

/** Marks that reverse the reading direction could make a path or command look like another one. */
export const visible = text => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '\ufffd')

export const button = (text, onClick, { primary, name, size = 19, ...rest } = {}) =>
  h('button', { type: 'button', class: ['button', { primary }], onClick, ...rest }, [name && icon(name, size), text])

export const iconButton = (name, label, onClick, { size = 20, ...rest } = {}) =>
  h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label, onClick, ...rest }, icon(name, size))

/** A folder in one line. Without room it gives way in the middle, so its own name stays readable. */
export function folderPath(path) {
  const shown = visible(path), [, before, name] = /^(.*)([\\/][^\\/]+)$/.exec(shown) ?? [, '', shown]
  return h('span', { class: 'path', title: shown }, [h('span', { class: 'clip' }, before), h('span', { class: 'clip' }, name)])
}

export const hidden = text => h('span', { class: 'hidden' }, text)

/** +84 −31, read out as „84 Zeilen neu, 31 Zeilen entfernt“ */
export function lineCount({ added = 0, removed = 0 }) {
  if (!added && !removed) return null
  return h('span', { class: 'mono count' }, [
    h('span', { 'aria-hidden': 'true' }, [
      added > 0 && h('span', { class: 'good' }, `+${added}`), added > 0 && removed > 0 && ' ',
      removed > 0 && h('span', { class: 'bad' }, `−${removed}`)
    ]),
    hidden([added > 0 && t('step.added', { n: added }), removed > 0 && t('step.removed', { n: removed })].filter(Boolean).join(', '))
  ])
}

export const progress = (percent, label) => h('span', {
  class: 'progress', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent
}, h('b', { style: { width: `${percent}%` } }))

let menus = 0

/**
 * A button with a list. `kind` is 'listbox' for a choice and 'menu' for actions. items: [{key, text, hint?, icon?, off?}]
 */
export const Menu = {
  inheritAttrs: false,
  props: { items: Array, value: String, kind: { default: 'menu' }, label: String },
  emits: ['choose'],
  data: () => ({ open: false, id: `menu-${++menus}` }),
  unmounted() { this.listen(false) },
  methods: {
    options() { return [...this.$refs.list.querySelectorAll('button:not(:disabled)')] },
    async show() {
      this.open = true
      await nextTick()
      const { list, button } = this.$refs
      list.showPopover()
      const at = button.getBoundingClientRect()
      const width = Math.min(Math.max(list.offsetWidth, at.width), innerWidth - 16)
      const height = list.offsetHeight
      const below = at.bottom + 6 + height <= innerHeight - 8 || at.top < height + 14
      list.style.minWidth = `${at.width}px`
      list.style.left = `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`
      list.style.top = `${below ? Math.min(at.bottom + 6, innerHeight - height - 8) : at.top - height - 6}px`
      this.listen(true)
      const options = this.options()
      ;(options.find(option => option.dataset.key === this.value) ?? options[0])?.focus()
    },
    close(focus = true) {
      this.open = false
      this.listen(false)
      if (focus) this.$refs.button.focus()
    },
    outside(event) {
      const { list, button } = this.$refs
      if (!(event.target instanceof Node && (list.contains(event.target) || button.contains(event.target)))) this.close(false)
    },
    listen(on) {
      const change = on ? addEventListener : removeEventListener
      change('pointerdown', this.outside, true)
      change('resize', this.outside)
      change('blur', this.outside)
    },
    choose(key) {
      this.close()
      this.$emit('choose', key)
    },
    onKeydown(event) {
      const options = this.options()
      const at = options.indexOf(document.activeElement)
      const go = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key]
      if (go !== undefined) options.at(go % options.length)?.focus()
      else if (event.key === 'Escape') this.close()
      else if (event.key === 'Tab') return this.close()
      else if (event.key.length === 1 && event.key !== ' ') {
        const letter = event.key.toLowerCase()
        const from = [...options.slice(at + 1), ...options.slice(0, at + 1)]
        from.find(option => option.textContent.trim().toLowerCase().startsWith(letter))?.focus()
      } else return
      event.preventDefault()
      event.stopPropagation()
    }
  },
  render() {
    const listbox = this.kind === 'listbox'
    return [
      h('button', {
        type: 'button', ref: 'button', 'aria-haspopup': this.kind, 'aria-expanded': this.open, 'aria-controls': this.open ? this.id : null,
        ...this.$attrs, onClick: () => this.open ? this.close() : this.show(),
        onKeydown: event => { if (!this.open && listbox && /^Arrow(Up|Down)$/.test(event.key)) { event.preventDefault(); this.show() } }
      }, this.$slots.default()),
      this.open && h('div', { ref: 'list', id: this.id, class: 'menu', popover: 'manual', role: this.kind, 'aria-label': this.label, onKeydown: this.onKeydown },
        this.items.map(item => h('button', {
          type: 'button', key: item.key, tabindex: -1, 'data-key': item.key, disabled: item.off,
          role: listbox ? 'option' : 'menuitem', 'aria-selected': listbox ? item.key === this.value : null,
          onClick: () => this.choose(item.key)
        }, [
          item.icon && icon(item.icon, 18),
          h('span', [item.text, item.hint && h('small', item.hint)]),
          listbox && item.key === this.value && icon('check', 17)
        ])))
    ]
  }
}

/** Changes a name in place. Enter or leaving the field keeps it, Escape does not. */
export const NameField = {
  props: { value: String, label: String, limit: Number },
  emits: ['done'],
  mounted() {
    // The menu that led here gives its focus back first
    requestAnimationFrame(() => {
      this.$el.focus()
      this.$el.select()
    })
  },
  methods: {
    done(keep, byKey) {
      if (this.over) return
      this.over = true
      const name = this.$el.value.trim()
      this.$emit('done', keep && name && name !== this.value ? name : null, byKey)
    }
  },
  render() {
    return h('input', {
      class: 'name-field', value: this.value, 'aria-label': this.label, maxlength: this.limit,
      onBlur: () => this.done(true),
      onKeydown: event => {
        if (event.isComposing) return
        if (event.key === 'Enter') this.done(true, true)
        if (event.key === 'Escape') this.done(false, true)
        event.stopPropagation()
      }
    })
  }
}

/** A question that has to be answered before anything else. confirm: {text, action, run} */
export const Confirm = {
  props: { confirm: Object },
  emits: ['done'],
  mounted() { this.$el.showModal() },
  render() {
    return h('dialog', { class: 'confirm', 'aria-labelledby': 'confirm', onClose: () => this.$emit('done') }, [
      h('p', { id: 'confirm' }, this.confirm.text),
      h('div', { class: 'buttons' }, [
        button(this.confirm.action, () => { this.confirm.run(); this.$el.close() }, { class: 'button danger' }),
        button(t('start.cancel'), () => this.$el.close(), { autofocus: true })
      ])
    ])
  }
}
