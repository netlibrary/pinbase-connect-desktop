import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { remove, temporary } from './test/folders.mjs'

const helper = new URL('./test/folders.mjs', import.meta.url).href
/** A folder with a file, and beside it another one with a link to it and a link to nothing. "junction" needs no special rights. */
function linked(base) {
  const other = join(base, 'fremd'), folder = join(base, 'eigen')
  mkdirSync(join(folder, 'tief'), { recursive: true })
  mkdirSync(other)
  writeFileSync(join(other, 'bleibt.txt'), 'bleibt')
  symlinkSync(other, join(folder, 'tief', 'link'), 'junction')
  symlinkSync(join(base, 'fehlt'), join(folder, 'ins-leere'), 'junction')
  return { other, folder }
}

test('deletes links themselves and leaves alone what is behind them', () => {
  const { other, folder } = linked(temporary('chat-folders-'))
  writeFileSync(join(folder, 'tief', 'schreibgeschuetzt.txt'), '', { mode: 0o444 })
  remove(folder)
  remove(folder)
  assert.deepEqual([existsSync(folder), readFileSync(join(other, 'bleibt.txt'), 'utf8')], [false, 'bleibt'])
})
test('nothing is left when the process ends, also after an error', () => {
  const { other } = linked(temporary('chat-folders-')), temp = temporary('chat-folders-')
  const script = `import { mkdirSync, symlinkSync } from 'node:fs'; import { temporary } from ${JSON.stringify(helper)}
    for (const name of ['a-', 'b-']) { const folder = temporary(name); mkdirSync(folder + '/x'); symlinkSync(${JSON.stringify(other)}, folder + '/x/link', 'junction') }
    console.log('made'); throw Error('odd')`
  const { stdout, status } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }, windowsHide: true })
  assert.deepEqual([stdout.trim(), status, readdirSync(temp), readdirSync(other)], ['made', 1, [], ['bleibt.txt']])
})
