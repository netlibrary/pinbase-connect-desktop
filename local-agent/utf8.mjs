// Runs one command on Windows with UTF-8. Otherwise cmd.exe writes umlauts in an old code page. It looks at the page
// only when it starts, so somebody has to set it before, in the same hidden window. Called by tools.mjs.
import { spawn, spawnSync } from 'node:child_process'
import { born } from '../process-tree.mjs'

spawnSync(process.env.SystemRoot + '\\System32\\chcp.com', ['65001'], { stdio: 'ignore' })
const { child, run } = born(() => spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${process.argv[2]}"`], { stdio: ['ignore', 'inherit', 'inherit'], windowsVerbatimArguments: true }))
// What the command leaves behind can only be found by its number.
const sent = new Promise(resolve => process.send(run, resolve))
const end = code => sent.then(() => process.exit(code))
child.once('error', () => end(1))
child.once('exit', end)
