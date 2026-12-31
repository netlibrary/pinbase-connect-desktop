import { h } from './vendor/vue.js'

// Text of an agent as page elements. Everything that is not known here stays text, HTML and pictures included.

const fence = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/
const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const rule = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const quote = /^ {0,3}>\s?/
const item = /^(\s*)([-*+]|\d{1,9}[.)])(?:\s+|$)(.*)$/
const task = /^\[([ xX])\](?:\s+|$)/
const divider = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

const interrupts = line => fence.test(line) || heading.test(line) || rule.test(line) || quote.test(line) ||
  /^\s*([-*+]|1[.)])\s+\S/.test(line)
const isTable = (lines, at) => lines[at].includes('|') && at + 1 < lines.length &&
  lines[at + 1].includes('-') && lines[at + 1].includes('|') && divider.test(lines[at + 1])
const indent = line => line.length - line.trimStart().length

/** The end of a text that may become the head of a table with the next characters */
const maybeTable = /(?:^|\n) {0,3}\|[^\n]*(?:\n[ |:]*)?$/

/** The blocks of a text as {type, from, to, …}. `from` and `to` are line numbers. */
export function parse(lines) {
  const blocks = []
  for (let at = 0; at < lines.length;) {
    const from = at
    const add = block => blocks.push({ ...block, from, to: at })
    const line = lines[at]
    let match
    if (!line.trim()) at++
    else if ((match = fence.exec(line))) {
      const [, marks] = match
      const end = new RegExp(`^ {0,3}${marks[0]}{${marks.length},}\\s*$`)
      while (++at < lines.length && !end.test(lines[at]));
      const text = lines.slice(from + 1, at).join('\n')
      at = Math.min(at + 1, lines.length)
      add({ type: 'code', text })
    } else if ((match = heading.exec(line))) {
      at++
      add({ type: 'heading', level: match[1].length, text: match[2] })
    } else if (rule.test(line)) {
      at++
      add({ type: 'rule' })
    } else if (quote.test(line)) {
      while (at < lines.length && quote.test(lines[at])) at++
      add({ type: 'quote', lines: lines.slice(from, at).map(l => l.replace(quote, '')) })
    } else if (isTable(lines, at)) {
      at += 2
      while (at < lines.length && lines[at].includes('|')) at++
      add({ type: 'table', rows: [line, ...lines.slice(from + 2, at)].map(cells) })
    } else if (item.test(line)) {
      const items = []
      const base = indent(line)
      const ordered = /\d/.test(item.exec(line)[2])
      let first = 1
      while (at < lines.length) {
        const [, , marker, text] = item.exec(lines[at]) ?? []
        if (marker === undefined || indent(lines[at]) !== base || /\d/.test(marker) !== ordered || rule.test(lines[at])) break
        if (!items.length && ordered) first = parseInt(marker)
        const inner = [text]
        while (++at < lines.length) {
          const next = lines[at]
          if (next.trim() ? indent(next) <= base && (interrupts(next) || item.test(next)) : !(indent(lines[at + 1] ?? '') > base)) break
          inner.push(next.slice(Math.min(indent(next), base + marker.length + 1)))
        }
        items.push(inner)
        // One empty line between two items does not end the list
        if (!lines[at]?.trim() && indent(lines[at + 1] ?? '') === base && item.test(lines[at + 1] ?? '')) at++
      }
      add({ type: 'list', ordered, first, items })
    } else {
      while (++at < lines.length && lines[at].trim() && !interrupts(lines[at]) && !isTable(lines, at));
      add({ type: 'text', text: lines.slice(from, at).join('\n') })
    }
  }
  return blocks
}

const cells = line => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'))

const word = /[\p{L}\p{N}_]/u
const address = /^https?:\/\/[^\s<>]+/

function link(url, children) {
  return h('a', { href: url, title: url }, children)
}

/**
 * Bold, italics, code, links and line breaks. While a text is still being written (`live`), an open mark already counts,
 * so nothing changes its look later.
 */
export function inline(text, live = false, depth = 0) {
  const out = []
  const nearest = new Map()
  // Every mark is looked up once per place, so a text full of open marks stays fast
  const find = (mark, from) => {
    if (!(nearest.get(mark) >= from)) {
      const place = text.indexOf(mark, from)
      nearest.set(mark, place < 0 ? Infinity : place)
    }
    return nearest.get(mark)
  }
  const inner = part => depth < 8 ? inline(part, live, depth + 1) : [part]
  let plain = ''
  const push = node => {
    if (plain) out.push(plain)
    plain = ''
    if (node) out.push(node)
  }
  for (let i = 0; i < text.length;) {
    const c = text[i]
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1]
      i += 2
      continue
    }
    if (c === '`') {
      const marks = /^`+/.exec(text.slice(i, i + 20))[0]
      const start = i + marks.length
      let end = find(marks, start)
      while (end < text.length && text[end + marks.length] === '`') {
        while (text[end] === '`') end++
        end = find(marks, end)
      }
      if (end < text.length || live && start < text.length) {
        push(h('code', text.slice(start, end)))
        i = end + marks.length
        continue
      }
      plain += marks
      i = start
      continue
    }
    if (c === '[' || c === '!' && text[i + 1] === '[') {
      const open = c === '!' ? i + 2 : i + 1
      const close = find(']', open)
      if (text[close + 1] === '(') {
        let end = find(')', close)
        if (text[end + 1] === ')' && text.slice(close + 2, end).includes('(')) end++
        const label = text.slice(open, close)
        if (end < text.length || live) {
          const url = text.slice(close + 2, end).trim().split(/\s/)[0]
          push()
          if (c === '!') plain = label || url
          else if (end < text.length && address.test(url)) push(link(url, inner(label)))
          else out.push(...inner(label))
          i = end + 1
          continue
        }
      }
    }
    if (c === 'h' && !word.test(text[i - 1] ?? '')) {
      const url = address.exec(text.slice(i, i + 2000))?.[0].replace(/[.,;:!?'"*_)\]]+$/, '')
      if (url) {
        push(link(url, url))
        i += url.length
        continue
      }
    }
    if (c === '*' || c === '_') {
      const mark = text[i + 1] === c ? c + c : c
      const start = i + mark.length
      const opens = /\S/.test(text[start] ?? '') && !(c === '_' && word.test(text[i - 1] ?? ''))
      if (opens) {
        let end = find(mark, start)
        while (end < text.length && (/\s/.test(text[end - 1]) || end === start || mark.length === 1 && text[end + 1] === c ||
          c === '_' && word.test(text[end + mark.length] ?? ''))) {
          end += mark.length
          while (text[end] === c) end++
          end = find(mark, end)
        }
        if (mark.length === 2 && text[start] === c && text[end + 2] === c) end++
        if (end < text.length || live) {
          push(h(mark.length === 2 ? 'strong' : 'em', inner(text.slice(start, end))))
          i = end + mark.length
          continue
        }
      }
      if (live && start >= text.length) break
      plain += mark
      i = start
      continue
    }
    if (c === '\n') push(h('br'))
    else plain += c
    i++
  }
  push()
  return out
}

const render = (blocks, live) => blocks.map((block, i) => element(block, live && i === blocks.length - 1))

function element(block, live) {
  switch (block.type) {
    case 'code': return h('pre', { tabindex: 0 }, h('code', block.text))
    case 'heading': return h(`h${Math.min(block.level + 1, 6)}`, inline(block.text, live))
    case 'rule': return h('hr')
    case 'quote': return h('blockquote', render(parse(block.lines), live))
    case 'list': return h(block.ordered ? 'ol' : 'ul', block.ordered && block.first !== 1 ? { start: block.first } : null,
      block.items.map(([first, ...more], i) => {
        const mark = task.exec(first)
        const content = render(parse([mark ? first.slice(mark[0].length) : first, ...more]), live && i === block.items.length - 1)
        return h('li', { class: { task: mark } }, [mark && h('input', { type: 'checkbox', checked: mark[1] !== ' ', disabled: true }), ...content])
      }))
    case 'table': return h('div', { class: 'table', tabindex: 0 }, h('table', [
      h('thead', h('tr', block.rows[0].map(cell => h('th', inline(cell))))),
      h('tbody', block.rows.slice(1).map(row => h('tr', row.map(cell => h('td', inline(cell))))))
    ]))
    default: return h('p', inline(block.text, live))
  }
}

// Only redrawn when its own text changes, so a long answer stays fast while it grows
const Block = { props: ['source', 'live'], render() { return render(parse(this.source.split('\n')), this.live) } }

export const Markdown = {
  props: { text: String, live: Boolean },
  render() {
    const all = this.text.split('\n')
    const blocks = parse(all)
    return h('div', { class: 'markdown' }, blocks.map((block, i) => {
      const live = this.live && i === blocks.length - 1
      const source = all.slice(block.from, block.to).join('\n')
      return h(Block, { key: i, live, source: live && block.type === 'text' && block.to >= all.length - 1 ? source.replace(maybeTable, '') : source })
    }))
  }
}
