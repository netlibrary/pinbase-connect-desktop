import { h, nextTick } from './vendor/vue.js'
import { ask, openLink } from './bridge.js'
import { icon, logo, spinner } from './icons.js'
import { button, hidden, iconButton, Menu, NameField } from './parts.js'
import { act, addProject, chatsOf, foldProject, isWorking, newChat, openChat, removeProject, show, state } from './state.js'
import { t } from './texts.js'

/** What a chat is doing, as shown under its name. null if nothing. */
function status(chat) {
  if (isWorking(chat)) return { text: t('state.working'), mark: () => spinner() }
  if (chat.state === 'full') return { text: t('state.full'), mark: () => icon('pause', 14) }
  if (chat.state === 'lost') return { text: t('state.ended'), mark: () => icon('pause', 14) }
  // Only waiting helps here, not the user
  if (chat.state === 'held' && ['limit', 'busy', 'offline'].includes(chat.why)) return { text: t('state.paused'), mark: () => icon('pause', 14) }
  if (chat.state === 'asking' || chat.state === 'held') return { text: t('state.waiting'), mark: () => icon('clock', 14), waits: true }
  return null
}

const statusLine = ({ text, mark, waits }) => h('span', { class: ['status', { waits }] }, [mark(), text])

function chatRow(chat, opened) {
  const now = status(chat)
  const on = state.chosen === chat.id
  return h('button', {
    type: 'button', key: chat.id, class: ['chat-row', { on, unread: chat.unread }], 'aria-current': on ? 'true' : null, title: chat.title,
    onClick: () => { opened(); openChat(chat.id) }
  }, [
    logo(chat.agent),
    h('span', [
      h('span', { class: 'clip' }, chat.title),
      now && statusLine(now),
      !now && chat.unread && hidden(t('state.done'))
    ])
  ])
}

/** What waits or works in a folded project */
function inside(chats) {
  const chat = chats.find(chat => status(chat)?.waits) ?? chats.find(isWorking)
  return chat && statusLine(status(chat))
}

export const Sidebar = {
  emits: ['opened'],
  data: () => ({ text: '', found: null, renaming: null }),
  mounted() {
    this.reveal()
    this.$watch(() => state.chosen, this.reveal)
  },
  methods: {
    /** Brings the open chat into view, a search that does not find it ends. */
    async reveal() {
      if (this.found && state.chosen && !this.found.includes(state.chosen)) this.clear()
      await nextTick()
      this.$el.querySelector('.chat-row.on')?.scrollIntoView({ block: 'nearest' })
    },
    search(event) {
      this.text = event.target.value
      clearTimeout(this.timer)
      this.timer = setTimeout(this.find, 200)
    },
    async find() {
      const text = this.text.trim()
      const found = text ? await ask('find', { text: text.slice(0, 200) }).catch(() => ({ chats: [] })) : null
      if (text === this.text.trim()) this.found = found?.chats ?? null
    },
    clear() {
      this.text = ''
      this.found = null
    },
    async add() {
      const project = await addProject()
      if (!project) return
      newChat({ project: project.id, folder: project.folders[0].path })
      this.$emit('opened')
    },
    start() {
      newChat()
      this.$emit('opened')
    },
    async renamed({ id: project }, name, byKey) {
      this.renaming = null
      if (name) act('project.rename', { project, name })
      await nextTick()
      if (byKey) document.getElementById(`project-${project}`)?.focus()
    },
    projectAction(project, key) {
      if (key === 'rename') {
        this.renaming = project.id
        return
      }
      const { id: own, name } = project
      const n = chatsOf(own).length
      state.confirm = {
        text: n ? t('project.removeAsk', { name, n }) : t('project.removeEmpty', { name }), action: t('project.remove'),
        run: () => removeProject(own)
      }
    },
    project(project) {
      const chats = chatsOf(project.id).filter(chat => !this.found || this.found.includes(chat.id))
      if (this.found && !chats.length) return null
      const open = Boolean(this.found) || project.open
      const missing = project.folders.find(folder => folder.missing)
      return h('div', { key: project.id }, [
        h('div', { class: 'project' }, this.renaming === project.id
          ? h(NameField, {
            value: project.name, label: t('project.rename'), limit: 80,
            onDone: (name, byKey) => this.renamed(project, name, byKey)
          })
          : [
              h('button', {
                type: 'button', id: `project-${project.id}`, class: 'project-name', 'aria-expanded': open, title: project.name,
                onClick: () => foldProject(project, !project.open)
              }, [icon(open ? 'down' : 'right', 19), h('span', [h('span', { class: 'clip' }, project.name), !open && inside(chats)])]),
              missing && h('span', { class: 'missing', role: 'img', title: t('end.folder', { path: missing.path }), 'aria-label': t('end.folder', { path: missing.path }) }, icon('warn', 16)),
              h(Menu, {
                class: 'icon-button small', label: project.name, 'aria-label': `${t('chat.more')}: ${project.name}`, title: t('chat.more'),
                items: [{ key: 'rename', text: t('project.rename') }, { key: 'remove', text: t('project.remove') }],
                onChoose: key => this.projectAction(project, key)
              }, () => [icon('more')])
            ]),
        open && chats.length > 0 && h('div', { class: 'chats' }, chats.map(chat => chatRow(chat, () => this.$emit('opened'))))
      ])
    },
    list() {
      if (!state.projects.length) return h('p', { class: 'empty' }, t('nav.empty'))
      return [
        h('label', { class: 'search' }, [
          icon('search'),
          h('input', {
            id: 'search', type: 'search', value: this.text, placeholder: t('nav.search'), 'aria-label': t('nav.search'), maxlength: 200,
            onInput: this.search, onKeydown: event => { if (event.key === 'Escape') this.clear() }
          })
        ]),
        h('div', { class: 'projects-head' }, [
          h('h2', { class: 'caption' }, t('nav.projects')),
          iconButton('add', t('nav.addProject'), this.add, { size: 18, class: 'icon-button small' })
        ]),
        h('div', { class: 'projects' }, [
          state.projects.map(this.project),
          this.found?.length === 0 && h('p', { class: 'empty', role: 'status' }, t('nav.noMatch'))
        ])
      ]
    }
  },
  render() {
    return h('nav', { class: 'sidebar', 'aria-label': t('nav.label') }, [
      button(t('nav.newChat'), this.start, { name: 'add', size: 20, class: ['button', { chosen: state.view === 'new' }] }),
      this.list(),
      h('div', { class: 'sidebar-foot' }, [
        h('button', {
          type: 'button', class: ['settings-link', { on: state.view === 'settings' }], 'aria-current': state.view === 'settings' ? 'true' : null,
          onClick: () => { show('settings'); this.$emit('opened') }
        }, [icon('gear', 19), t('nav.settings')]),
        iconButton('help', t('nav.help'), () => openLink(t('nav.helpLink')))
      ])
    ])
  }
}
