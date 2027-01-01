import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Deletes a file or a folder with everything in it. A link goes itself, nothing behind it is touched. */
export function remove(path) {
  const found = lstatSync(path, { throwIfNoEntry: false })
  if (!found) return
  if (!found.isDirectory()) return unlinkSync(path)
  for (const name of readdirSync(path)) remove(join(path, name))
  rmdirSync(path)
}

const made = []
/** A new folder for tests in parent, by its real name. It is deleted when the process ends, after everything the tests close themselves. */
export function temporary(prefix, parent = tmpdir()) {
  const folder = realpathSync.native(mkdtempSync(join(parent, prefix)))
  if (!made.length) process.on('exit', clear)
  made.push(folder)
  return folder
}
function clear() {
  for (const folder of made) {
    // Windows lets go of files and folders a little after the program that used them has ended.
    for (let left = 50; ; left--) {
      try { remove(folder); break } catch (error) { if (!left) throw error }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}
