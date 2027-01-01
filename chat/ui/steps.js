import { h, nextTick } from './vendor/vue.js'
import { diff } from './cards.js'
import { icon, spinner } from './icons.js'
import { hidden, lineCount, visible } from './parts.js'
import { loadDetail, now, state } from './state.js'
import { t } from './texts.js'

/** So many steps the card shows while the agent works */
const SHORT = 5
/** Shortened output has its gap after so many characters */
const HEAD = 20_000

/** What finished steps add up to: „2 Dateien gelesen, 1 Datei geändert“. */
export function summary(steps) {
  const count = (kind, state = 'done') => steps.filter(step => step.kind === kind && step.state === state).length
  const files = kind => new Set(steps.filter(step => step.kind === kind && step.state === 'done').map(step => step.target ?? step.i)).size
  const others = count('other')
  const parts = [
    [count('drawing'), 'step.drawingViewed'],
    [files('read'), 'step.filesRead'],
    [count('search'), 'step.searched'],
    [files('change'), 'step.filesChanged'],
    [count('program'), 'step.programsStarted'],
    [count('web'), 'step.web']
  ].filter(([n]) => n).map(([n, key]) => t(key, { n }))
  if (others) parts.push(parts.length ? t('step.others', { n: others }) : t('step.other'))
  const failed = steps.filter(step => step.state === 'failed').length
  if (failed) parts.push(t('step.failedCount', { n: failed }))
  if (!parts.length) return t(steps.some(step => step.state === 'declined') ? 'step.declined' : steps.some(step => step.state === 'stopped') ? 'chat.stopped' : 'state.working')
  return parts.map((part, i) => i ? part[0].toLowerCase() + part.slice(1) : part).join(', ')
}

const words = { read: 'read', search: 'search', program: 'started', drawing: 'drawingViewed', web: 'web', other: 'other' }
const changes = { add: 'created', edit: 'changed', remove: 'deleted', move: 'moved' }

/** Name and object of one step. The agent's own words count only while it is running. */
function wording(step) {
  if (step.state === 'running' && step.label) return [step.label]
  const word = step.state === 'declined' ? 'declined' : step.kind === 'change' ? changes[step.change] ?? 'changed' : words[step.kind]
  return [t(step.state === 'stopped' ? 'chat.stopped' : `step.${word}`), step.target ?? (step.kind === 'other' ? step.label : undefined)]
}

const marks = {
  done: () => h('span', { class: 'step-mark good' }, [icon('check', 17), hidden(t('step.other'))]),
  failed: () => h('span', { class: 'step-mark bad' }, [icon('warn', 17), hidden(t('step.failed'))]),
  declined: () => h('span', { class: 'step-mark' }, icon('close', 17)),
  stopped: () => h('span', { class: 'step-mark' }, icon('pause', 17)),
  running: () => h('span', { class: 'step-mark dot' })
}

function cells(step) {
  const [word, target] = wording(step)
  return [marks[step.state](), h('span', { class: 'word' }, word),
    h('span', { class: 'mono target', title: target && visible(target) }, target && visible(target))]
}

const same = (a, b) => a && a.working === b.working && a.steps.length === b.steps.length && a.steps.every((step, i) => step === b.steps[i])

/**
 * The history as it is shown: steps in a row become one card, a question does not interrupt it. While the agent works,
 * the last card says so. `before` are the blocks of last time, unchanged cards are taken over so nothing is drawn twice.
 */
export function blocks(items, working, before = []) {
  const cards = new Map(before.filter(block => block.type === 'steps').map(block => [block.key, block]))
  const asked = new Set(items.filter(item => item.t === 'ask' && item.state === 'open').map(item => item.step))
  const out = []
  let card, previous = 0
  const open = () => {
    if (!card) out.push(card = { type: 'steps', key: `steps-${previous}`, steps: [], working: false })
    return card
  }
  for (const item of items) {
    if (item.t === 'step') {
      if (!asked.has(item.i)) open().steps.push(item)
    } else if (item.t === 'ask' || item.t === 'note') {
      if (item.t === 'note' || item.state === 'open') out.push({ type: item.t, key: item.i, item })
    } else {
      card = undefined
      previous = item.i
      if (!item.again) out.push({ type: item.t, key: item.i, item })
    }
  }
  // Right after its last entry a run is over, even if the chat does not say so yet
  if (working && out.at(-1)?.type !== 'end') open().working = true
  return out.map(block => block.type === 'steps' && same(cards.get(block.key), block) ? cards.get(block.key) : block)
}

function working(chat) {
  if (chat.slow) return t(`slow.${chat.slow}`)
  const minutes = Math.floor((now.value - chat.since) / 60_000)
  return minutes >= 1 ? t('chat.workingFor', { n: minutes }) : t('state.working')
}

/** The place in shortened text where lines are missing. */
const gap = n => h('span', { class: 'gap' }, `… ${t('cut.lines', { n })} …`)

function output(detail, { kind, state }) {
  const { command, output, cut, text, changes } = detail
  if (changes) return changes.map(change => h('div', { class: 'box' }, diff(change)))
  const main = output ?? text ?? ''
  const at = cut && output ? HEAD : main.length
  return h('div', { class: 'box', tabindex: 0 }, [
    command && h('pre', { class: 'mono' }, visible(command)),
    main ? [h('pre', { class: 'mono' }, [main.slice(0, at), cut ? gap(cut) : null, main.slice(at)])]
      : h('p', { class: 'hint' }, t({ failed: 'step.failed', stopped: 'chat.stopped' }[state] ?? (kind === 'search' ? 'step.nothingFound' : 'step.noOutput')))
  ])
}

/** Shows what was just opened, but never pushes the line out of the view that opened it. */
async function reveal(head) {
  await nextTick()
  head?.nextElementSibling?.scrollIntoView({ block: 'nearest' })
  head?.scrollIntoView({ block: 'nearest' })
}

const Step = {
  props: { step: Object },
  computed: {
    fold() { return `step-${this.step.i}` },
    open() { return this.step.more && state.open.folds[this.fold] }
  },
  methods: {
    async toggle({ currentTarget }) {
      state.open.folds[this.fold] = !this.open
      if (!this.open) return
      if (!state.open.details[this.step.i]) await loadDetail(this.step.i)
      reveal(currentTarget)
    }
  },
  render() {
    const { step } = this
    const detail = state.open.details[step.i]
    const right = lineCount(step) ?? (step.ms >= 1000 && h('span', { class: 'mono faint' }, t('step.seconds', { seconds: Math.round(step.ms / 1000) })))
    if (!step.more) return h('div', { class: 'step' }, [...cells(step), right])
    return [
      h('button', { type: 'button', class: 'step', 'aria-expanded': Boolean(this.open), onClick: this.toggle },
        [...cells(step), right, icon(this.open ? 'down' : 'right')]),
      this.open && detail && output(detail, step)
    ]
  }
}

export const StepCard = {
  props: { steps: Array, working: Boolean, fold: String, chat: Object },
  data: () => ({ all: false }),
  computed: {
    open() { return Boolean(this.steps.length && (state.open.folds[this.fold] ?? this.working)) }
  },
  methods: {
    mark() {
      if (this.working || !this.steps.some(step => step.state !== 'running')) return h('span', { class: 'step-mark busy' }, spinner())
      if (this.steps.some(step => step.state === 'failed')) return h('span', { class: 'step-mark bad' }, icon('warn', 17))
      if (this.steps.some(step => step.state === 'done')) return h('span', { class: 'step-mark good' }, icon('check', 17))
      return h('span', { class: 'step-mark' }, icon(this.steps.some(step => step.state === 'declined') ? 'close' : 'pause', 17))
    },
    short() {
      const earlier = this.all ? 0 : Math.max(0, this.steps.length - SHORT)
      return h('div', { class: 'steps-short' }, [
        earlier > 0 && h('button', { type: 'button', class: 'earlier', onClick: () => { this.all = true } }, t('step.others', { n: earlier })),
        this.steps.slice(earlier).map(step => h('div', { key: step.i }, [...cells(step), lineCount(step)]))
      ])
    }
  },
  render() {
    if (!this.steps.length && !this.working) return null
    const head = [this.mark(), h('span', { class: 'title' }, this.working ? working(this.chat) : summary(this.steps))]
    return h('section', { class: 'steps' }, [
      this.steps.length
        ? h('button', {
          type: 'button', class: 'steps-head', 'aria-expanded': this.open,
          onClick: ({ currentTarget }) => {
            state.open.folds[this.fold] = !this.open
            reveal(currentTarget)
          }
        }, [...head, icon(this.open ? 'down' : 'right', 19)])
        : h('div', { class: 'steps-head' }, head),
      this.open && (this.working ? this.short() : h('div', { class: 'steps-all' }, this.steps.map(step => h(Step, { step, key: step.i }))))
    ])
  }
}
