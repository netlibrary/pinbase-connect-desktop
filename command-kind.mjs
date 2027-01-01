// What a command does, as one of three words. It is decided here and the command itself never leaves this computer.
// This only chooses a word to show. It is no protection and allows nothing.

// Enough to recognise a command. Whatever follows is usually text that is written somewhere.
const LONGEST = 20_000
const readers = new Set(['cat', 'type', 'head', 'tail', 'less', 'more', 'ls', 'dir', 'tree', 'find', 'fd', 'grep', 'egrep', 'fgrep', 'rg', 'ag',
  'findstr', 'wc', 'stat', 'file', 'nl', 'bat', 'sed', 'awk', 'cut', 'sort', 'uniq', 'jq', 'diff', 'cmp', 'realpath', 'readlink',
  'get-content', 'gc', 'get-childitem', 'gci', 'get-item', 'gi', 'select-string', 'sls', 'test-path', 'resolve-path',
  'select-object', 'where-object', 'sort-object', 'measure-object', 'format-table', 'format-list', 'out-string'])
/** They neither read nor change a file, so the rest of the line decides. */
const neutral = new Set(['', '$', 'cd', 'pushd', 'popd', 'set-location', 'push-location', 'pop-location', 'echo', 'printf', 'write-output', 'write-host',
  'pwd', 'true', 'exit', 'set', 'export', 'test', '[', '[[', 'for', 'foreach', 'if', 'while', 'done', 'fi', '{', '}'])
/** What can stand in front of the program that really runs */
const wrappers = new Set(['sudo', 'env', 'time', 'command', 'exec', 'nohup', 'nice', 'xargs', 'do', 'then', 'else', '!', '{', 'npx', 'bunx', 'cross-env',
  'winpty', 'xvfb-run', 'c8', 'nyc', 'timeout'])
const starters = { uv: 'run', poetry: 'run', pipenv: 'run', hatch: 'run', bundle: 'exec', npm: 'exec', pnpm: 'exec', yarn: 'exec', dotenv: '--' }
const shells = new Set(['bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd'])
const testPrograms = new Set(['vitest', 'jest', 'mocha', 'ava', 'karma', 'pytest', 'py.test', 'tox', 'nox', 'phpunit', 'pest', 'rspec', 'ctest', 'cucumber',
  'behave', 'bats'])
/** Programs whose first word says what they do */
const testWords = { playwright: ['test'], cypress: ['run'], cargo: ['test', 't', 'nextest'], go: ['test'], dotnet: ['test'], deno: ['test'], swift: ['test'],
  flutter: ['test'], dart: ['test'], mix: ['test'], sbt: ['test'], bazel: ['test'], zig: ['test'], rails: ['test'], ng: ['test'], composer: ['test'] }
/** Programs that take several goals at once, like "gradlew clean :app:test" */
const testGoals = /^(?:[\w.-]*:)*(?:tests?(?![a-z])\S*|\w+Tests?|[\w-]+[-_]tests?|check|verify|e2e)$/
const builders = new Set(['mvn', 'mvnw', 'gradle', 'gradlew', 'make', 'just', 'task', 'rake', 'turbo', 'nx'])
/** Names of scripts in package.json, like "test", "test:unit" or "e2e" */
const testScript = /(?:^|[:_-])(?:tests?|e2e|vitest|jest|playwright|cypress)(?:$|[:_-])/i
// One class for everything after the separator: a name with many of them must never take long, because the whole app waits.
const testFile = /^(?:run[-_.]?)?(?:all[-_.]?)?(?:tests?|e2e)(?:[-_.][\w.-]*)?\.(?:sh|ps1|cmd|bat|py|[cm]?[jt]s)$|[._-](?:test|spec)\.\w+$/i
/** No name of a file is longer on any system. */
const LONGEST_NAME = 255
const withValue = new Set(['--prefix', '-c', '--filter', '-w', '--workspace', '--dir', '--cwd', '--project', '-p'])

const fileName = word => word.split(/[\\/]/).at(-1)
const programOf = word => fileName(word).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|[cm]?js)$/, '')
const isTestFile = word => {
  const name = fileName(word)
  return name.length <= LONGEST_NAME && testFile.test(name)
}
const isOption = word => word.startsWith('-') || /^\/[a-z]$/i.test(word)
/** The words that are neither an option nor its value */
const plain = words => words.filter((word, i) => !isOption(word) && !word.startsWith('+') && !withValue.has(words[i - 1]?.toLowerCase()))

/**
 * The single commands of a line as lists of words, without quotes. writes is set where the output goes to a file. Good enough
 * for bash, PowerShell and cmd alike: a backslash only counts before a quote, because Windows has it in every path.
 */
function commandsOf(text) {
  const list = []
  let words = [], word, writes = false
  const endWord = () => { if (word !== undefined) words.push(word); word = undefined }
  const end = () => { endWord(); if (words.length || writes) list.push({ words, writes }); words = []; writes = false }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && /["'\n]/.test(text[i + 1] ?? '')) {
      if (text[++i] !== '\n') word = (word ?? '') + text[i]
    } else if (c === '"' || c === "'") {
      word ??= ''
      for (i++; i < text.length && text[i] !== c; i++) {
        if (c === '"' && text[i] === '\\' && text[i + 1] === '"') i++
        word += text[i]
      }
    } else if (c === '>') {
      const [all, target] = /^>>?\s*(&\d|"[^"]*"|'[^']*'|[^\s;|&()]*)/.exec(text.slice(i, i + 300))
      if (/^\d$|^\*$/.test(word ?? '')) word = undefined
      endWord()
      writes ||= !/^(?:&\d|\/dev\/\w+|\$null|nul)$/i.test(target)
      i += all.length - 1
    } else if (';|&\n()'.includes(c)) end()
    else if (/\s/.test(c)) endWord()
    else word = (word ?? '') + c
  }
  end()
  return list
}

/** The line without the texts it hands over with <<END, because nothing in them is run */
function withoutTexts(text) {
  let end
  return text.split('\n').flatMap(line => {
    if (end !== undefined) {
      if (line.trim() === end) end = undefined
      return []
    }
    return [line.replace(/(?<!<)<<-?\s*(["']?)(\w+)\1/, (_, quote, name) => { end = name; return ' ' })]
  }).join('\n')
}

/** The words from the program on, without what only prepares its start */
function started(words) {
  let at = 0
  const skipOptions = () => { while (at < words.length && isOption(words[at])) at++ }
  for (;;) {
    const word = words[at] ?? '', program = programOf(word)
    if (/^\$?[\w:]+=/.test(word)) at++
    else if (words[at + 1] === '=' && word.startsWith('$')) at += 2
    else if (wrappers.has(program)) {
      at++
      skipOptions()
      if (program === 'timeout' && /^\d/.test(words[at] ?? '')) at++
    } else if (Object.hasOwn(starters, program) && words[at + 1] === starters[program]) {
      at += 2
      skipOptions()
    } else return words.slice(at)
  }
}

/** The command a shell is told to run, otherwise undefined */
function inner(words) {
  const at = words.findIndex((word, i) => i > 0 && /^(?:-\w*c|-command|\/c)$/i.test(word))
  return at > 0 && at + 1 < words.length ? words.slice(at + 1).join(' ') : undefined
}

function isTest([first = '', ...rest]) {
  const program = programOf(first), args = plain(rest)
  if (testPrograms.has(program) || isTestFile(first)) return true
  if (Object.hasOwn(testWords, program)) return testWords[program].includes(args[0])
  if (builders.has(program)) return args.some(arg => testGoals.test(arg))
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(program)) {
    if (['run', 'run-script'].includes(args[0])) return testScript.test(args[1] ?? '')
    return ['t', 'tst'].includes(args[0]) || /^(?:test|e2e)(?:$|[:_-])/i.test(args[0] ?? '') || (program !== 'npm' && !!args[0] && isTest(args))
  }
  if (program === 'node') return rest.includes('--test') || (!!args[0] && isTest([args[0]]))
  if (program === 'php') return programOf(args[0] ?? '') === 'artisan' ? args[1] === 'test' : !!args[0] && isTest([args[0]])
  if (/^(?:python[\d.]*|py)$/.test(program)) {
    const at = rest.indexOf('-m')
    if (at >= 0) return ['pytest', 'unittest', 'nose2', 'tox', 'nox'].includes(rest[at + 1])
    return fileName(args[0] ?? '') === 'manage.py' ? args[1] === 'test' : !!args[0] && isTest([args[0]])
  }
  return shells.has(program) && !!args[0] && isTestFile(args[0])
}

function isReading(words) {
  const program = programOf(words[0])
  if (program === 'find' && words.some(word => /^-(?:delete|exec|execdir|ok)$/.test(word))) return false
  if (program === 'sed' && words.some(word => /^-\w*i|^--in-place/.test(word))) return false
  return readers.has(program)
}

/** TESTING, READING or TERMINAL for a command line. Everything unclear is TERMINAL. */
export function commandKind(command, depth = 0) {
  let reading = false, other = false
  for (const { words, writes } of commandsOf(withoutTexts(String(command ?? '').slice(0, LONGEST)))) {
    const run = started(words), shell = shells.has(programOf(run[0] ?? '')) && inner(run)
    const kind = shell && depth < 3 ? commandKind(shell, depth + 1) : isTest(run) ? 'TESTING' : undefined
    if (kind === 'TESTING') return kind
    if (writes || kind === 'TERMINAL') other = true
    else if (kind === 'READING' || isReading(run.length ? run : [''])) reading = true
    else if (!neutral.has(programOf(run[0] ?? ''))) other = true
  }
  return reading && !other ? 'READING' : 'TERMINAL'
}
