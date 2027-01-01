import { h } from './vendor/vue.js'
import { Compose } from './compose.js'
import { icon, logo } from './icons.js'
import { button, folderPath, Menu, visible } from './parts.js'
import {
  addProject, agentName, agentOf, agentsNow, chooseProject, createChat, form, isShared, keep, noReading, pickFormFolder, projectOf, sendWith, state
} from './state.js'
import { accountText, agentHint, agentLine } from './start.js'
import { t } from './texts.js'

const OTHER = 'other'

const label = (text, children) => h('div', { class: 'part' }, [h('span', { class: 'label' }, text), children])

function projectField() {
  return label(t('new.project'), h(Menu, {
    class: 'field', kind: 'listbox', value: form.project, label: t('new.project'), 'aria-label': `${t('new.project')}: ${projectOf(form.project).name}`,
    items: [...state.projects.map(({ id, name }) => ({ key: id, text: name })), { key: OTHER, text: t('nav.addProject'), icon: 'add' }],
    onChoose: async key => {
      if (key !== OTHER) return chooseProject(key)
      const project = await addProject()
      if (project) chooseProject(project.id)
    }
  }, () => [h('span', { class: 'clip' }, projectOf(form.project).name), icon('down', 19)]))
}

function folderField() {
  const path = form.pick?.path ?? form.folder ?? ''
  const content = () => [icon('folder', 18), folderPath(path), icon('down', 19)]
  const props = { id: 'folder', class: 'field', 'aria-label': `${t('new.folder')}: ${visible(path)}` }
  if (!form.project) return label(t('new.folder'), h('button', { type: 'button', ...props, onClick: pickFormFolder }, content()))
  return label(t('new.folder'), h(Menu, {
    ...props, kind: 'listbox', value: form.pick ? undefined : form.folder, label: t('new.folder'),
    items: [...projectOf(form.project).folders.map(({ path }) => ({ key: path, text: visible(path), icon: 'folder' })), { key: OTHER, text: t('new.otherFolder'), icon: 'add' }],
    onChoose: key => {
      if (key === OTHER) return pickFormFolder()
      Object.assign(form, { folder: key, pick: null, error: '' })
      keep(form)
    }
  }, content))
}

const nameField = () => h('label', { class: 'part' }, [
  h('span', { class: 'label' }, t('first.name')),
  h('input', { class: 'field', type: 'text', maxlength: 80, value: form.name, onInput: event => { form.name = event.target.value } })
])

function place() {
  if (form.project) return h('div', { class: 'pair' }, [projectField(), folderField()])
  if (form.pick) return h('div', { class: 'pair' }, [folderField(), nameField()])
  return h('div', [
    h('span', { class: 'label' }, t('first.folder')),
    h('div', { class: 'first-folder' }, [
      button(t('first.choose'), pickFormFolder, { primary: true, name: 'folder', id: 'folder' }),
      h('span', { class: { error: form.noFolder }, role: form.noFolder ? 'alert' : null }, t(form.noFolder ? 'new.folderFirst' : 'first.chooseHint'))
    ])
  ])
}

function chooseAgent(agent) {
  if (form.agent !== agent) form.account = null
  Object.assign(form, { agent, chosen: true })
  if (form.rights === 'read' && noReading(agent)) form.rights = 'ask'
  keep(form)
}

/** `first` takes the focus as long as the chosen agent has no button here. */
function radio(info, first) {
  const on = info.agent === form.agent
  return h('button', {
    type: 'button', key: info.agent, class: ['agent', { on }], role: 'radio', 'aria-checked': on, tabindex: on || first ? 0 : -1, onClick: () => chooseAgent(info.agent)
  }, [
    logo(info.agent, 28),
    h('span', { class: 'agent-text' }, [h('b', agentName(info.agent)), h('p', agentHint(info))]),
    h('span', { class: 'radio' })
  ])
}

function moveChoice(event) {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key]
  if (!step || event.target.role !== 'radio') return
  event.preventDefault()
  const all = [...event.currentTarget.querySelectorAll('[role=radio]')]
  const next = all.at((all.indexOf(event.target) + step) % all.length)
  next.click()
  next.focus()
}

function who() {
  const agents = agentsNow(), choices = agents.filter(({ state }) => state === 'ready' || state === 'checking')
  const first = !choices.some(({ agent }) => agent === form.agent) && choices[0]
  return h('div', [
    h('span', { class: 'label' }, t('new.who')),
    h('div', { class: 'card', role: 'radiogroup', 'aria-label': t('new.who'), onKeydown: moveChoice },
      agents.map(info => choices.includes(info) ? radio(info, info === first) : agentLine(info, true)))
  ])
}

function accountRadio(info, choice) {
  const on = form.account === choice
  const hint = choice === 'key' ? 'account.cost' : info.state === 'login' && 'account.signIn'
  return h('button', { type: 'button', key: choice, class: ['agent', { on }], role: 'radio', 'aria-checked': on, tabindex: on ? 0 : -1, onClick: () => { form.account = choice } }, [
    h('span', { class: 'agent-text' }, [h('b', accountText(info, choice)), hint && h('p', t(hint))]),
    h('span', { class: 'radio' })
  ])
}

/** Before the first message with Claude Code: its own sign-in, or the key that is on this PC as well. Nothing to ask without one of them. */
function accountCard() {
  const info = agentOf(form.agent)
  if (info?.key === undefined) return null
  const title = t(info.key ? 'account.title' : 'account.gone')
  return h('section', { class: 'card account', 'aria-label': title }, [
    h('header', [h('h2', title), h('p', t(info.key ? 'account.hint' : 'account.goneHint'))]),
    info.key && h('div', { role: 'radiogroup', 'aria-label': title, onKeydown: moveChoice }, ['plan', 'key'].map(choice => accountRadio(info, choice))),
    h('footer', button(t(info.key ? 'account.send' : 'account.sendPlan'), () => sendWith(info.key ? form.account : 'plan'), { primary: true, disabled: form.sending }))
  ])
}

export const Create = {
  render() {
    const first = !state.projects.length
    const folder = form.pick?.path ?? form.folder
    return h('section', { class: 'page create' }, h('div', [
      h('h1', t(first ? 'first.title' : 'nav.newChat')),
      place(),
      who(),
      h('div', [
        h('span', { class: 'label' }, t('new.what')),
        form.hint && h('p', { class: 'hint' }, form.hint),
        folder && isShared(folder) && h('p', { class: 'hint' }, t('compose.shared')),
        form.account && accountCard(),
        h(Compose, {
          draft: form, agent: form.agent, rights: form.rights, rows: form.hint ? 3 : 2,
          placeholder: t(first ? 'compose.example' : 'compose.task'),
          onSend: createChat, onRights: rights => { form.rights = rights; keep(form) }
        })
      ])
    ]))
  }
}
