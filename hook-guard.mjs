import { commandHit, fileHit, rulesAllowed, version } from './hook-rules.mjs'

// The code of the hooks "Dateien schützen" and "Befehle stoppen", and the small entry that notes the
// start of an own command. All of it stands inline in the hook file of Claude Code or Codex: no script
// file can go missing, and Codex asks again when the code changes.

/**
 * Runs as a whole on the command line of the hook, see hook-rules.mjs for what may stand in here.
 * `own` holds what differs from hook to hook, `look` finds the rule an event breaks.
 * Exit 2 stops the action, exit 0 lets it pass. Everything unexpected ends with exit 1 and a sentence:
 * the action goes ahead, the user sees that the check failed. cmd may double every caret in here.
 */
function guard(own, look, hit) {
  const fs = require('fs');
  const end = (result, text, code) => {
    try {
      const now = Date.now();
      const file = require('path').join(require('os').homedir(), '.pinbase', 'hook-runs', Math.floor(now / 864e5) - 9 * Math.floor(now / 7776e5) + '.log');
      const log = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND);
      if (fs.fstatSync(log).size < (result === 'passed' ? 5e5 : 1e6)) fs.writeSync(log, [now, own.hook, own.tool, 'before', result].join(' ') + '\n');
    } catch {}
    try {
      if (result === 'stopped' && own.tool === 'claude') fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } }));
      if (text) fs.writeSync(2, text);
    } catch {}
    if (result === 'error') process.kill(process.pid);
    process.exit(code);
  };
  const fail = () => end('error', own.error, 1);
  setTimeout(fail, 5000);
  let text = '';
  process.stdin.setEncoding('utf8').on('data', (part) => (text += part)).on('error', fail).on('end', () =>
    Promise.resolve().then(() => look(JSON.parse(text), own, hit)).then((rule) => (rule ? end('stopped', own.say.replace('#', () => rule), 2) : end('passed', '', 0)), fail));
}

const lookAtCommand = (event, own, hit) => hit(event.tool_input.command, own.rules)

/** Every file of the action, as it is written and as it really lies on the disk */
async function lookAtFiles(event, own, hit) {
  const fs = require('fs').promises;
  const path = require('path');
  const upward = async (start, find) => {
    for (let dir = start; ; dir = path.dirname(dir)) {
      try {
        return await find(dir);
      } catch {
        if (path.dirname(dir) === dir) return start;
      }
    }
  };
  const real = (file) => upward(file, async (dir) => path.join(await fs.realpath(dir), path.relative(dir, file)));
  const input = event.tool_input;
  const names = [];
  if (own.tool === 'claude') names.push(input.file_path || input.notebook_path);
  else {
    let inside = false;
    for (const line of input.command.split(/\r?\n/)) {
      const [, kind, name] = /^[*]{3} (Add File|Delete File|Update File|Move to): ([^]+)/.exec(inside ? line.trimEnd() : line.trim()) || [];
      if (!kind) continue;
      inside = kind === 'Update File' || kind === 'Move to';
      names.push(name);
    }
  }
  if (!names.length || !names.every((name) => name && name.length < 32768)) throw Error();
  const start = own.tool === 'claude' && process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const base = await upward(start, (dir) => fs.access(path.join(dir, '.git')).then(() => dir));
  for (const name of names) {
    const plain = path.resolve(event.cwd, name.replace(/^[\\/]{2}[?.][\\/]/, ''));
    const file = plain.slice(0, 2) + plain.slice(2).replace(/:[^\\/]*/g, '');
    const found = hit(file, own.rules, base) || hit(await real(file), own.rules, await real(base));
    if (found) return found;
  }
  return '';
}

/** Runs next to an own command and only notes that its moment came. The command itself is not touched. */
function noteStart(run) {
  try {
    const fs = require('fs');
    const now = Date.now();
    const file = require('path').join(require('os').homedir(), '.pinbase', 'hook-runs', Math.floor(now / 864e5) - 9 * Math.floor(now / 7776e5) + '.log');
    const log = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND);
    if (fs.fstatSync(log).size < 5e5) fs.writeSync(log, now + run);
  } catch {}
}

const texts = {
  de: {
    protect: 'Pinbase schützt # vor Änderungen. Ändere die Datei auch nicht mit einem Befehl. Frag den Nutzer.',
    block: 'Pinbase stoppt den Befehl #. Führe ihn auch nicht auf einem anderen Weg aus. Frag den Nutzer.',
    error: 'Pinbase konnte das nicht prüfen. Dieser Schutz hat gerade nicht gewirkt.'
  },
  en: {
    protect: 'Pinbase protects # from changes. Do not change the file with a command either. Ask the user.',
    block: 'Pinbase stops the command #. Do not run it in another way either. Ask the user.',
    error: 'Pinbase could not check this. This protection did not work just now.'
  }
}

/**
 * A function as one short line, see hook-rules.mjs. Their texts and patterns hold no blank next to a brace,
 * behind a comma or semicolon, or on both sides of an operator.
 */
export const lineOf = (fn) => fn.toString().replace(/\r?\n\s*/g, '').replace(/ ([=!<>&|?:+-]+) |([{,;]) | (?=[{}])/g, '$1$2')
/** A text, a list or an object as JavaScript that every shell passes on unchanged */
function literal(value) {
  if (Array.isArray(value)) return '[' + value.map(literal).join() + ']'
  if (typeof value === 'object') return '{' + Object.entries(value).map(([key, v]) => key + ':' + literal(v)).join() + '}'
  return "'" + value.replace(/[^ -~]|['"$`%^\\]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + "'"
}
/** Between double quotes, PowerShell and cmd leave everything else as it is. */
function checked(code) {
  if (/["$`%]|[^ -~]/.test(code)) throw Error('failed')
  return code
}

/**
 * The check as one line for node -e. It starts with a fixed mark, see markOf.
 * `also`: full real paths that Pinbase itself needs. The check protects them with every list.
 */
export function guardCode({ tool, hook, recipe, rules, also = [], lang = 'de' }) {
  const { [recipe]: say, error } = texts[lang]
  const own = { tool, hook, recipe, rules: recipe === 'protect' ? [...rules, ...also] : rules, say, error }
  const parts = recipe === 'protect' ? [lookAtFiles, fileHit] : [lookAtCommand, commandHit]
  return checked(`'pinbase ${recipe} ${version}';(${lineOf(guard)})(${[literal(own), ...parts.map(lineOf)].join()})`)
}

/** Whether this is the Node.js that comes with Pinbase Desktop. Unlike an installed one, every program of the user can change it. */
export const isIncludedNode = (path) => /[\\/]pinbase[\\/]node[\\/]node\.exe$/i.test(path)

/** The second entry of an own command, as one line for node -e */
export const runCode = ({ tool, hook, moment }) =>
  checked(`'pinbase run 1';(${lineOf(noteStart)})(' ${[hook, tool, moment, 'started'].join(' ')}\\n')`)

/** The code behind node -e, or an empty text */
export const inlineOf = (handler) => {
  const code = Array.isArray(handler?.args)
    ? handler.args[0] === '-e' && handler.args[1]
    : / -e "(.*)"$/s.exec(handler?.command ?? '')?.[1]
  return typeof code === 'string' ? code : ''
}
/** What Pinbase wrote into a hook file: { kind: 'protect' | 'block' | 'run', version }, or null for anything else */
export function markOf(handler) {
  const [, kind, number] = /^'pinbase (protect|block|run) (\d{1,4})';/.exec(inlineOf(handler)) ?? []
  return kind ? { kind, version: Number(number) } : null
}

/**
 * What differs from hook to hook in a check, read from its text and never run: { tool, hook, recipe, rules, also }.
 * Null for anything else. This does not say that the check itself is still the one from Pinbase.
 */
export function partsOf(handler) {
  const [, recipe, tool, hook, list] = /^'pinbase (protect|block) \d{1,4}';\(function guard\(.*?\}\)\(\{tool:'(claude|codex)',hook:'([\w-]{36})',recipe:'\1',rules:\[('(?:[^'\\]|\\u[0-9a-f]{4})*'(?:,'(?:[^'\\]|\\u[0-9a-f]{4})*')*)\],say:'/s
    .exec(inlineOf(handler)) ?? []
  if (!recipe) return null
  const rules = list.slice(1, -1).split("','").map((rule) => rule.replace(/\\u(.{4})/g, (_, code) => String.fromCharCode(parseInt(code, 16))))
  const also = recipe === 'protect' ? rules.splice(isIncludedNode(rules.at(-1)) ? -3 : -2) : []
  if (recipe === 'protect' && (!also[0].endsWith('/own-hooks.json') || !also[1]?.endsWith('/hook-runs/'))) return null
  return { tool, hook, recipe, rules, also }
}

/**
 * The list in a check that Pinbase wrote. Null if anything differs from what guardCode writes. Without the
 * paths that every list of "Dateien schützen" gets, see `also`.
 */
export function listOf(handler) {
  const own = partsOf(handler)
  const isOurs = () => Object.keys(texts).some((lang) => guardCode({ ...own, lang }) === inlineOf(handler))
  return own && rulesAllowed(own.recipe, own.rules) && isOurs() ? own.rules : null
}
