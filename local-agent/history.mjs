// What a chat keeps besides its words. Messages from tools carry `did`, which only the core writes and the model never
// gets. It says what really happened, no matter what the model claims:
//   files  [[path, checksum before]]  changed files, null for a new one
//   marks  [[path, checksum]]         what a file held when the model last saw it, null if nobody knows
//   ran    [{command, end, code?, before?}]  end: ok, failed, late, stopped. before: a file was changed after it
//   forged the first file or command that pretended to be a message
//   gap    something is missing, so nobody can say that nothing else happened
//   lang   the language of a chat that was summarized
// The last answer of the model also carries `count`, what Ollama has counted, with the length of the texts it has counted
// and thought if thoughts are included. See agent.mjs.

const ends = ['ok', 'failed', 'late', 'stopped']

/** How long all texts are together, to notice that they are not the ones that were counted */
export const length = messages => messages.reduce((n, m) => n + m.content.length + (m.thinking?.length ?? 0), 0)

/** Everything the messages say about what happened, with one entry for each file and command */
export function facts(messages) {
  const files = new Map(), marks = new Map()
  let ran = [], forged, gap = false, lang
  for (const { did = {} } of messages) {
    if (did.files?.length) ran = ran.map(item => ({ ...item, before: true }))
    // The first state counts for changes, the last one for what the model knows.
    for (const [way, before] of did.files ?? []) if (!files.has(way)) files.set(way, before)
    for (const [way, mark] of did.marks ?? []) marks.set(way, mark)
    for (const item of did.ran ?? []) {
      ran = [...ran.filter(old => old.command !== item.command), item]
      // The oldest one that went well has to go, but not the last command. A failed one only goes if all are.
      if (ran.length > 20) ran.splice(Math.max(0, ran.slice(0, -1).findIndex(old => old.end === 'ok')), 1)
    }
    forged ??= did.forged
    gap ||= !!did.gap
    lang = did.lang ?? lang
  }
  return { files, marks, ran, forged, gap, lang }
}
/** The same in the form of `did`, for a message that stands for all of them */
export const asDid = ({ files, marks, ran, forged, gap, lang }) => ({ files: [...files], marks: [...marks], ran,
  ...(forged ? { forged } : {}), ...(gap ? { gap } : {}), ...(lang ? { lang } : {}) })

const text = value => typeof value === 'string'
const list = (value, fits) => value === undefined || Array.isArray(value) && value.every(fits)
const pairs = value => list(value, pair => Array.isArray(pair) && pair.length === 2 && text(pair[0]) && (pair[1] === null || /^[0-9a-f]{64}$/.test(pair[1])))
const wholeDid = did => !!did && typeof did === 'object' && !Array.isArray(did) && pairs(did.files) && pairs(did.marks) &&
  list(did.ran, item => text(item?.command) && ends.includes(item.end)) && (did.forged === undefined || text(did.forged)) &&
  (did.lang === undefined || ['de', 'en'].includes(did.lang))
const wholeCount = count => !!count && text(count.model) && [count.fixed, count.scale].every(n => Number.isFinite(n) && n > 0) && count.scale <= 1 &&
  (count.prompt === undefined || [count.prompt, count.tokens].every(n => Number.isInteger(n) && n > 0) && count.tokens >= count.prompt)

const missing = () => ({ role: 'assistant', content: '[Part of this chat is missing here.]', did: { gap: true } })
const broken = 'The program ended while this ran. Nobody knows whether it took effect. Look before you repeat it.'
/** What can change something, so that a missing result leaves open whether it did */
const acts = ['edit_file', 'run_command']

/**
 * The messages of a saved chat, checked one by one. What cannot be used is left out and the gap is named, because
 * Ollama refuses a chat with a wrong message as a whole. A call that was still running gets a result that says so.
 * Returns {messages, repaired}, repaired if something was damaged.
 */
export function restore(saved) {
  const messages = []
  let repaired = false
  const gap = () => {
    repaired = true
    if (messages.at(-1)?.did?.gap !== true || messages.at(-1).role !== 'assistant') messages.push(missing())
  }
  /** Takes over what belongs to a message and nothing else. */
  const add = (m, made, unsure = false) => {
    if (m.did !== undefined && !wholeDid(m.did)) {
      repaired = true
      m = { ...m, did: { gap: true } }
    } else if (unsure && !m.did) m = { ...m, did: { gap: true } }
    messages.push({ role: m.role, ...made, ...(m.did ? { did: structuredClone(m.did) } : {}) })
  }
  if (!Array.isArray(saved)) {
    gap()
    return { messages, repaired }
  }
  for (let i = 0; i < saved.length; i++) {
    const m = saved[i]
    if (!text(m?.content)) { gap(); continue }
    if (m.role === 'user') { messages.push({ role: 'user', content: m.content }); continue }
    // An answer of a tool without its call only follows a call that nobody could read.
    if (m.role === 'tool' && m.tool_name === 'unknown' && messages.at(-1)?.role === 'assistant' && !messages.at(-1).tool_calls) {
      add(m, { tool_name: 'unknown', content: m.content })
      continue
    }
    if (m.role !== 'assistant') { gap(); continue }
    const more = { content: m.content, ...(text(m.thinking) ? { thinking: m.thinking } : {}), ...(wholeCount(m.count) ? { count: { ...m.count } } : {}) }
    if (m.tool_calls === undefined) { add(m, more); continue }
    const calls = m.tool_calls
    if (!Array.isArray(calls) || !calls.length || !calls.every(c => text(c?.function?.name) && c.function.arguments && typeof c.function.arguments === 'object' && !Array.isArray(c.function.arguments))) {
      gap()
      while (saved[i + 1]?.role === 'tool') i++
      continue
    }
    add(m, { ...more, tool_calls: calls.map(({ function: { name, arguments: args } }) => ({ function: { name, arguments: structuredClone(args) } })) })
    for (const { function: { name } } of calls) {
      const result = saved[i + 1]
      if (result?.role === 'tool' && text(result.content)) {
        add(result, { tool_name: name, content: result.content }, acts.includes(name))
        i++
        continue
      }
      // At the end the program was stopped in the middle. Anywhere else a result got lost.
      if (i + 1 < saved.length) repaired = true
      if (result?.role === 'tool') i++
      messages.push({ role: 'tool', tool_name: name, content: broken, did: acts.includes(name) ? { gap: true } : {} })
    }
  }
  // What was counted once does not fit a repaired chat.
  if (repaired) for (const m of messages) delete m.count
  return { messages, repaired }
}

const words = {
  de: /\b(und|oder|aber|auch|noch|nur|ist|sind|wird|hat|nicht|ein|eine|einen|einer|der|das|den|dem|ich|mir|mich|du|dir|bitte|was|wie|wo|warum|welche[rsnm]?|kannst|soll|im|zu|mit|bei|aus|von|auf|sonst|gibt|es|hier|dann|alle|alles|neue[rsnm]?|lies|mach|finde|behebe|starte|fasse|zusammen|zeige?|schreibe?|danke)\b|[äöüß]/gi,
  en: /\b(the|and|or|but|also|only|is|are|will|has|not|a|an|i|me|my|you|please|what|how|where|why|which|can|should|to|with|for|from|on|of|it|this|that|there|here|then|all|new|find|fix|add|change|explain|read|write|make|run|show|summarize|thanks)\b/gi
}
/** The language the user writes, German or English, undefined if it is not clear. */
export function language(messages) {
  let german = 0, english = 0
  for (const { role, content } of messages) {
    if (role !== 'user') continue
    // Names of files belong to no language. Pasted text mostly comes after an empty line.
    const start = content.trim().split(/\n\s*\n/)[0].slice(0, 300).replace(/\S*[./\\_]\S+/g, ' ')
    const [de, en] = [words.de, words.en].map(rule => start.match(rule)?.length ?? 0)
    if (de > en) german++
    if (en > de) english++
  }
  return german > english ? 'de' : english > german ? 'en' : facts(messages).lang
}

const labels = { de: ['Aufgabe', 'Fertig', 'Offen'], en: ['Task', 'Done', 'Still open'] }
const phrases = {
  de: { edit: 'geändert', add: 'angelegt', none: 'Keine Datei geändert', unknown: 'Keine Änderung bekannt', read: 'gelesen', gap: 'Ein Teil des Verlaufs fehlt', more: n => `und ${n} weitere`,
    ok: c => `Zuletzt lief „${c}“ ohne Fehler`, failed: c => `„${c}“ endete mit einem Fehler`, late: c => `„${c}“ kam nicht zum Ende`, nothing: 'Nichts bekannt' },
  en: { edit: 'changed', add: 'created', none: 'No file changed', unknown: 'No change known', read: 'read', gap: 'Part of the chat is missing', more: n => `and ${n} more`,
    ok: c => `"${c}" ran last without an error`, failed: c => `"${c}" ended with an error`, late: c => `"${c}" did not finish`, nothing: 'Nothing known' }
}
const line = (text, most = 600) => {
  const plain = text.replace(/\s+/g, ' ').trim()
  return plain.length > most ? plain.slice(0, most).replace(/\s\S*$/, '') + ' …' : plain
}
const names = (list, more) => list.slice(0, 8).join(', ') + (list.length > 8 ? ' ' + more(list.length - 8) : '')

/**
 * What is done and which programs failed, only from what the core knows. changed are the files that are really different
 * now, as [path, whether it is new].
 */
export function proven({ marks, ran, gap }, changed, lang) {
  const say = phrases[lang], done = [], last = ran.at(-1)
  for (const [kind, fresh] of [['edit', false], ['add', true]]) {
    const list = changed.filter(([, isNew]) => isNew === fresh).map(([way]) => way)
    if (list.length) done.push(`${names(list, say.more)} ${say[kind]}`)
  }
  if (!changed.length) {
    // A command can have changed something without anybody knowing.
    done.push(gap || ran.length ? say.unknown : say.none)
    if (marks.size) done.push(`${names([...marks.keys()], say.more)} ${say.read}`)
  }
  if (last?.end === 'ok' && !last.before) done.push(say.ok(line(last.command, 120)))
  if (gap) done.push(say.gap)
  return { done: done.join('. ') + '.', failed: ran.filter(item => item.end !== 'ok').slice(-3).map(item => say[item.end === 'failed' ? 'failed' : 'late'](line(item.command, 120)) + '.') }
}

/** What the model may write into the summary. What is done does not belong to it. */
export const summaryFormat = { type: 'object', properties: { task: { type: 'string' }, open: { type: 'array', items: { type: 'string' } } }, required: ['task', 'open'] }
/** Task and open points in the words of the model, undefined if it did not keep to the form */
export function readSummary(content) {
  try {
    const { task, open } = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))
    if (text(task) && task.trim() && Array.isArray(open) && open.every(text)) return { task: line(task), open: line(open.join(' ')) }
  } catch { /* No JSON */ }
}
/** The three lines. An empty open is no promise that nothing is left. */
export function threeLines({ task, open }, { done, failed }, lang) {
  const parts = { task, done, open: [...failed, open].filter(Boolean).join(' ') || phrases[lang].nothing + '.' }
  return { ...parts, text: Object.values(parts).map((part, i) => `${labels[lang][i]}: ${part}`).join('\n') }
}
const claim = /^\P{L}*(fertig|done)\b/iu, label = /^\P{L}*(aufgabe|offen|task|(?:still )?open)[\s*_]*:[\s*_]*/iu
/** What is known, and below it the words of the model. Its own lines about what is done go, and so do its labels. */
export function freeLines(content, { done, failed }, lang) {
  let under = false
  const words = content.trim().split('\n').filter(line => {
    if (claim.test(line)) {
      // A label alone stands for the lines below it.
      under = /:[\s*_]*$/.test(line)
      return false
    }
    under &&= !!line.trim() && !label.test(line)
    return !under
  }).map(line => line.replace(label, ''))
  return { done, text: [`${labels[lang][1]}: ${done}`, ...(failed.length ? [`${labels[lang][2]}: ${failed.join(' ')}`] : []), words.join('\n').trim()].filter(Boolean).join('\n') }
}
