// Runs one command on Windows with UTF-8. Otherwise cmd.exe writes umlauts in an old code page. It looks at the page
// only when it starts, so somebody has to set it before, in the same hidden window. Called by tools.mjs.
// With a mark as the second argument it was started through a starter, which ends all that is left together with it. The
// mark is its last word if the command left something running that still holds the output.
import { spawn, spawnSync } from 'node:child_process'
import { born } from '../process-tree.mjs'

spawnSync(process.env.SystemRoot + '\\System32\\chcp.com', ['65001'], { stdio: 'ignore' })
const [, , command, mark] = process.argv, output = mark ? 'pipe' : 'inherit'
const { child, run } = born(() => spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], { stdio: ['ignore', output, output], windowsVerbatimArguments: true }))
if (mark) {
  for (const stream of ['stdout', 'stderr']) child[stream].on('data', data => process[stream].write(data))
  const end = (code, words = '') => process.stdout.write('', () => process.stderr.write(words, () => process.exit(code)))
  child.once('error', () => end(1))
  child.once('exit', code => {
    const left = setTimeout(end, 1000, code, mark)
    child.once('close', () => { clearTimeout(left); end(code) })
  })
} else {
  // What the command leaves behind can only be found by its number.
  const sent = new Promise(resolve => process.send(run, resolve))
  const end = code => sent.then(() => process.exit(code))
  child.once('error', () => end(1))
  child.once('exit', end)
}
