// The only way out of this page: text messages to the window. What starts with {"host":" is for the window itself,
// what starts with {"id": is for the core.
const view = window.chrome.webview
const waiting = new Map()
let nextId = 1

const say = message => view.postMessage(JSON.stringify(message))

const request = message => new Promise((resolve, reject) => {
  waiting.set(nextId, { resolve, reject })
  say(message(nextId++))
})

/** Asks the core. Resolves with `ok`, rejects with an error that carries the `code`. */
export const ask = (action, fields) => request(id => ({ id, do: action, ...fields }))

/** Lets the user choose a folder or files. null if they changed their mind. */
export const pick = (kind, owner) => request(id => ({ host: 'pick', id, kind, ...(owner && { for: owner }) }))

/** Attaches the image from the clipboard. */
export const paste = owner => request(id => ({ host: 'paste', id, for: owner }))

export const openLink = url => say({ host: 'url', url })
export const setZoom = value => say({ host: 'zoom', value })
export const ready = () => say({ host: 'ready' })
export const retry = () => say({ host: 'retry' })

const failure = code => Object.assign(Error(code), { code })

/** Calls `take` with every message that is not an answer. A new core knows nothing of older requests. */
export function listen(take) {
  view.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if ('re' in message) {
      const request = waiting.get(message.re)
      waiting.delete(message.re)
      if (message.error) request?.reject(failure(message.error))
      else request?.resolve(message.ok)
      return
    }
    if (message.on === 'core') {
      for (const { reject } of waiting.values()) reject(failure('failed'))
      waiting.clear()
    }
    take(message)
  })
}
