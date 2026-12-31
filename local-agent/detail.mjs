import { stripVTControlCharacters } from 'node:util'

/** What the window gets of a step at most, in characters. A long output keeps its start and its end. */
export const bounds = { head: 20_000, tail: 60_000, list: 80_000, read: 8000 }

/** What a program printed, without colors and control characters. Of a line written over, only the last state stays. */
export const clean = text => stripVTControlCharacters(text).split('\n').map(line => {
  const plain = line.replace(/\r+$/, '')
  return plain.slice(plain.lastIndexOf('\r') + 1)
}).join('\n').replace(/[\0-\x08\x0B-\x1F\x7F]/g, '')

/** Text of a file. Every control character can be seen, so nothing the model has read stays hidden. */
export const seen = text => text.replaceAll('\r\n', '\n').replace(/[\0-\x08\x0B-\x1F\x7F-\x9F]/g, '\uFFFD')
/**
 * Characters nobody sees, that turn the direction of a text or control a window. Emoji hold some of them on
 * purpose, so a whole one is matched too, as the group.
 */
export const unseen = /(\p{RGI_Emoji})|[^\P{Cc}\t\r\n]|[\p{Cf}\p{Zl}\p{Zp}\p{DI}\u2800]/gv
/** A command or name of the model that is not used, short and with \uFFFD for what nobody would see */
export const named = (text, most) => (text.length > most ? text.slice(0, most) + '…' : text).replace(unseen, (_, emoji) => emoji ?? '\uFFFD')

export const lineBreaks = text => text.split('\n').length - 1
/**
 * A long text as {text, cut}, cut says how many lines are missing. They are missing after exactly `head` characters.
 * Without a tail the text stops after a whole line, where possible, and they are missing at its end.
 */
export function shorten(text, head, tail = 0) {
  if (text.length <= head + tail) return { text }
  const line = text.lastIndexOf('\n', head), from = tail || line <= 0 ? head : line
  const to = text.length - tail
  return { text: text.slice(0, from) + text.slice(to), cut: Math.max(1, lineBreaks(text.slice(from, to))) }
}
