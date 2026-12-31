// Ollama reads the calls of a model itself and hands them over ready. Versions such as 0.9.6 lose a call without a word
// if a text in it holds a brace without its partner, which code has all the time. Models that write their calls in
// <tool_call> are therefore read here. The prompt stays exactly the one their template would build.

export const readsHere = template => /<tools>/.test(template ?? '') && /<tool_call>/.test(template ?? '')

/** What the template of Qwen and others puts behind the instructions */
export const toolText = tools => `\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>\n${
  tools.map(tool => JSON.stringify(tool)).join('\n')}\n</tools>\n\nFor each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n</tool_call>`

const open = '<tool_call>', close = '</tool_call>'
/** Splits a stream into text for the user and calls. A mark cut in two between pieces is held back until it is clear. */
export function callReader() {
  let rest = '', inside = false
  const calls = [], broken = []
  function take(block) {
    const found = objects(block)
    // Something left over next to a change means that a part of its text landed outside. Then nothing is changed.
    const left = found.reduce((text, part) => text.replace(part, () => ''), block).trim()
    if (left && found.some(text => parse(text)?.function.name === 'edit_file')) return broken.push(block.trim())
    for (const text of found.length ? found : [block]) {
      const call = parse(text)
      if (call) calls.push(call)
      else if (text.trim()) broken.push(text.trim())
    }
  }
  return {
    calls,
    broken,
    /** The part of the piece that is an answer */
    add(piece) {
      rest += piece
      let text = ''
      for (;;) {
        const mark = inside ? close : open, at = rest.indexOf(mark)
        if (at >= 0) {
          if (inside) take(rest.slice(0, at))
          else text += rest.slice(0, at)
          rest = rest.slice(at + mark.length)
          inside = !inside
          continue
        }
        if (!inside) {
          let keep = Math.min(rest.length, mark.length - 1)
          while (keep && !mark.startsWith(rest.slice(-keep))) keep--
          text += rest.slice(0, rest.length - keep)
          rest = keep ? rest.slice(-keep) : ''
        }
        return text
      }
    },
    end() {
      // The last mark is often missing.
      if (inside) take(rest)
      const text = inside ? '' : rest
      rest = ''
      inside = false
      return text
    }
  }
}

/** The objects in a text, one after another. Braces inside of texts do not count. */
function objects(text) {
  const found = []
  let depth = 0, from = 0, quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"' && depth) quoted = true
    else if (c === '{' && !depth++) from = i
    else if (c === '}' && depth && !--depth) found.push(text.slice(from, i + 1))
  }
  // The last brace is missing now and then.
  if (depth && !quoted) found.push(text.slice(from) + '}'.repeat(depth))
  return found
}
function parse(text) {
  // Small models write a line break or a backslash into a JSON text as it is.
  for (const read of [text => text, text => text.replace(/"(?:[^"\\]|\\[^])*"/g, part => part
    .replace(/\\(?!["\\/bfnrt]|u[0-9a-f]{4})/gi, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'))]) {
    try {
      const { name, arguments: args, parameters } = JSON.parse(read(text))
      if (typeof name === 'string') return { function: { name, arguments: args ?? parameters ?? {} } }
    } catch { /* The next way, or none */ }
  }
}
