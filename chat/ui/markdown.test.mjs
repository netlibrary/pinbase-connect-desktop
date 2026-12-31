import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inline, Markdown, parse } from './markdown.js'

/** What is on the page afterwards, as short text: <strong>, <a href>, everything else as it is */
function flat(node) {
  if (Array.isArray(node)) return node.map(flat).join('')
  if (node == null || typeof node !== 'object') return String(node ?? '')
  const { type, props, children } = node
  return `<${type}${props?.href ? ` ${props.href}` : ''}>${flat(children)}</${type}>`
}
const blocks = text => parse(text.split('\n'))
const kinds = text => blocks(text).map(({ type }) => type)

test('blocks', () => {
  assert.deepEqual(kinds('# Titel\nText\nweiter\n\n- a\n- b\n\n1. eins\n\n```js\nx\n```\n> z\n\n---\n|a|b|\n|-|-|\n|1|2|'),
    ['heading', 'text', 'list', 'list', 'code', 'quote', 'rule', 'table'])
  assert.equal(blocks('```\noffen')[0].text, 'offen')
  assert.deepEqual(blocks('3. c\n4. d').map(({ ordered, first, items }) => [ordered, first, items.length]), [[true, 3, 2]])
  assert.deepEqual(blocks('- a\n  - b\n- c')[0].items, [['a', '- b'], ['c']])
  assert.deepEqual(blocks('|a \\| b|c|\n|-|-|')[0].rows, [['a | b', 'c']])
})

test('text inside a line', () => {
  assert.equal(flat(inline('**fett** *schräg* `co*de*` a_b_c 2 * 3')), '<strong>fett</strong> <em>schräg</em> <code>co*de*</code> a_b_c 2 * 3')
  assert.equal(flat(inline('***beides***')), '<strong><em>beides</em></strong>')
  assert.equal(flat(inline('siehe https://a.example/b. [Hier](https://a.example/x_(y))')),
    'siehe <a https://a.example/b>https://a.example/b</a>. <a https://a.example/x_(y)>Hier</a>')
  assert.equal(flat(inline('\\*kein\\*')), '*kein*')
})

test('only links into the web, everything else stays text', () => {
  assert.equal(flat(inline('[a](javascript:alert(1)) [b](file:///C:/x) [c](/x)')), 'a b c')
  assert.equal(flat(inline('<img src=x onerror=alert(1)> <b>x</b>')), '<img src=x onerror=alert(1)> <b>x</b>')
  assert.equal(flat(inline('![Bild](https://a.example/b.png)')), 'Bild')
})

test('a text that is still written looks the same afterwards', () => {
  assert.equal(flat(inline('Das ist **wich', true)), 'Das ist <strong>wich</strong>')
  assert.equal(flat(inline('Datei `no', true)), 'Datei <code>no</code>')
  assert.equal(flat(inline('mal *', true)), 'mal ')
  assert.equal(flat(inline('Das ist **wich')), 'Das ist **wich')
})

test('the head of a table waits until it is clear that it is one', () => {
  const shown = (text, live = true) => Markdown.render.call({ text, live }).children.map(({ props }) => props.source)
  for (const text of ['Liste:\n| Zut', 'Liste:\n| Zutat | Menge |', 'Liste:\n| Zutat | Menge |\n', 'Liste:\n| Zutat | Menge |\n|']) assert.deepEqual(shown(text), ['Liste:'], text)
  assert.deepEqual(shown('| a |\n|-'), ['| a |\n|-'])
  assert.deepEqual(shown('| a |\nkeine'), ['| a |\nkeine'])
  assert.deepEqual(shown('| a |\n|-|\n| 1'), ['| a |\n|-|\n| 1'])
  assert.deepEqual(shown('| a |', false), ['| a |'])
  const start = performance.now()
  shown('|\n'.repeat(50_000))
  assert.ok(performance.now() - start < 1000)
})

test('a list of tasks has boxes', () => {
  const block = Markdown.render.call({ text: '- [x] fertig\n- [ ] offen\n- [xy] Text', live: false }).children[0]
  const items = block.type.render.call(block.props)[0].children.map(({ children }) => children)
  assert.deepEqual(items.map(([mark]) => mark?.type === 'input' ? mark.props.checked : null), [true, false, null])
  assert.deepEqual(items.map(flat), ['<input></input><p>fertig</p>', '<input></input><p>offen</p>', '<p>[xy] Text</p>'])
})

test('hostile text does not hold up the page', () => {
  for (const part of ['*', '_a', '[', '![](', '`a', '``', '**a ', '> ', '- ', '|a', 'https://', '\\']) {
    const text = part.repeat(100_000 / part.length)
    const start = performance.now()
    parse([text])
    inline(text)
    inline(text, true)
    parse(text.replaceAll(part, `${part}\n`).split('\n'))
    assert.ok(performance.now() - start < 1000, `${part}: ${performance.now() - start} ms`)
  }
})

test('a long text keeps its finished blocks', () => {
  const props = Markdown.render.call({ text: 'a\n\nb\n\nc', live: true }).children.map(({ props }) => props)
  assert.deepEqual(props.map(({ source, live }) => [source, live]), [['a', false], ['b', false], ['c', true]])
})
