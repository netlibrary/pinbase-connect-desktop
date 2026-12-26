// Rules of the hooks "Dateien schützen" (protect) and "Befehle stoppen" (block).
// The same file lies in Pinbase Desktop and in the web app, so that trying a rule out gives the real answer.
// vectors.json holds examples that desktop, web and server all check.
// hook-guard.mjs puts the text of fileHit and commandHit on one command line. In these two functions
// every statement ends with a semicolon, and there are no comments, double quotes, backticks, dollar
// or percent signs. \x22, \x24 and \x60 stand for the quote, the dollar and the backtick.
// Patterns never look behind, because older browsers do not load such a file at all.

/** Goes up with every change of what fileHit, commandHit or the check around them decide. */
export const version = 1
export const maxRules = 30
export const maxRule = 80
/** Size of all rules in the command line of the hook, where a letter outside ASCII takes six characters */
export const maxSize = 2400
/** The ready choice "Dateien löschen". commandHit counts these words only where a command starts. */
export const deleteWords = ['rm', 'rmdir', 'del', 'erase', 'rd', 'ri', 'unlink', 'remove-item']

/**
 * The rule that covers a path, or an empty text. Upper and lower case are the same.
 * A rule with a drive looks at the full path, every other one only at the part below `base`, the project.
 * For a file outside the project it is the part below the nearest folder both have in common.
 * The worktree of a subagent, .claude/worktrees/<name>, counts as the project it belongs to.
 */
export function fileHit(path, rules, base) {
  const split = (text) => text.normalize('NFC').toLowerCase().split(/[\\/]+/);
  const clean = (name) => {
    if (/^[a-z]:(?![^])/.test(name)) return name;
    let end = (name + ':').indexOf(':');
    while (end > 0 && (name[end - 1] === '.' || name[end - 1] === ' ')) end--;
    return name.slice(0, end);
  };
  const namesOf = (text) => {
    const names = [];
    for (const name of split(text)) {
      if (name === '..') names.pop();
      else if (clean(name)) names.push(clean(name));
    }
    return names;
  };
  const project = (names) => ('/' + names.join('/') + '/').replace(/[/][.]claude[/]worktrees[/][^/]+(?=[/][^])/g, '').split('/').slice(1, -1);
  const full = namesOf(path);
  const own = project(full);
  const home = project([...namesOf(base || ''), '']);
  let from = 0;
  while (from < home.length && own[from] === home[from]) from++;
  const inside = own.slice(from);
  const fits = (name, want) => {
    const bits = want.split('*');
    if (bits.length < 2) return name === want;
    const end = bits.pop();
    let at = bits[0].length;
    if (!name.startsWith(bits[0])) return false;
    for (const bit of bits.slice(1)) {
      at = name.indexOf(bit, at) + bit.length;
      if (at < bit.length) return false;
    }
    return name.length - end.length >= at && name.endsWith(end);
  };
  return rules.find((rule) => {
    const all = split(rule);
    const want = all.filter(Boolean);
    const names = /^[a-z]:/i.test(rule) ? full : inside;
    const last = names.length - want.length - (all.at(-1) ? 0 : 1);
    return want.length > 0 && names.some((_, i) => i <= last && want.every((w, j) => fits(names[i + j], w)));
  }) || '';
}

/**
 * The rule a command line contains, or an empty text. It compares words and does not know what a program does.
 * A quoted text is one word, and its content is read once more as a command line of its own. A second
 * reading of the whole line takes escaped quotes as quotes and a bracket with its content as one word.
 * If there are quotes, the exact readings follow, one for Bash and one for PowerShell. They know that a
 * quote is only a letter in a comment, in a here-document or here-string and behind an escape. There a
 * word with quotes is read again as a whole. A hit in any reading counts.
 * A delete word alone counts only where a command starts: first in its part, behind words such as sudo
 * or cmd and their options, or in a quoted text that stands there.
 */
export function commandHit(command, rules) {
  const deletes = 'rm rmdir del erase rd ri unlink remove-item'.split(' ');
  const starters = 'sudo doas env xargs nohup nice time timeout exec command call start cmd bash sh zsh wsl pwsh powershell bypass eval iex invoke-expression then do else elif if while until not exist trap return !'.split(' ');
  const nameOf = (text) => {
    if (/^[/]{1,2}[a-z](?![^])/.test(text)) return '-' + text.slice(-1);
    if (text[0] === '-') return text.split(/[=:]/)[0];
    return (text.split(/[\\/]+/).filter(Boolean).pop() || text).replace(/[.](?:exe|cmd|bat|com)(?![^])/, '');
  };
  const parts = [];
  const started = new Set();
  const plain = /\x22.*?\x22|'.*?'|[^\s\x22',<>;&|(){}]+|./gs;
  const strict = /\x22[^\x22\\]*(?:\\.[^\x22\\]*)*\x22|(^|[\s;(])#[^\n]*|\x24('[^'\\]*(?:\\.[^'\\]*)*')|'[^']*'|\\[\\'\x22 ]|[^\s\x22',<>;&|(){}\\]+|./gs;
  const taken = [];
  const read = (text, own, exact) => {
    let words = [];
    let raw = '';
    let open = own;
    let value = false;
    let inside;
    const word = () => {
      if (inside !== undefined) read(raw, inside, exact - 1);
      inside = undefined;
      if (!raw) return;
      const body = exact && taken[raw[0] === '\0' && raw.slice(1) - 1];
      if (body) read(take(body), open, exact - 1);
      const name = nameOf(raw);
      const runs = /^--?(?:exec|ok)(?:dir)?(?![^])/.test(name);
      const option = /^-[^]/.test(name);
      const skipped = option || starters.includes(name) || /^(?:[0-9]+[a-z]?(?![^])|[a-z_][a-z0-9_]*=)/.test(raw);
      if (runs || name === '=') open = own;
      else if (open && !skipped && (!value || deletes.includes(name))) {
        started.add(name);
        open = false;
      }
      value = !runs && (option || name === 'exist');
      words.push(name);
      raw = '';
    };
    const end = (next) => {
      word();
      if (words.length) parts.push({ words, last: new Map(words.map((w, i) => [w, i])) });
      words = [];
      open = next;
      value = false;
    };
    for (const [found, gap, escaped] of text.matchAll(exact ? strict : plain)) {
      const bit = gap ?? escaped ?? found;
      if (bit.length > 1 && (bit[0] === '\x22' || bit[0] === '\'')) {
        const inner = bit.slice(1, -1);
        if (exact) inside ??= open && !raw;
        else read(inner, open && !raw);
        raw += exact && bit[0] === '\x22' ? inner.replace(/\\([\\\x22])/g, '\x241') : inner;
      } else if (exact && /^\\./.test(bit)) raw += bit[1];
      else if (/[\r\n;&|(){}]/.test(bit)) end(own || bit === '(' && raw.endsWith('\x24'));
      else if (/[\s\x22',<>]/.test(bit)) word();
      else raw += bit;
    }
    end(own);
  };
  const take = (text) => {
    const lines = text.split('<#').map((p) => p.split('#>').pop()).join(' ').split(/\r?\n/);
    const ends = lines.map((l) => (/^\s*(?:['\x22]@|\w+(?=['\x22)]))/.exec(l) || [l])[0].trim());
    const last = new Map(ends.map((l, i) => [l, i]));
    let all = '';
    for (let i = 0; i < lines.length; i++) {
      all += lines[i].replace(/<<<?-?\s*['\x22\\]*(\w+)['\x22\\]*|@(['\x22])\s*(?![^])/g, (mark, name, quote) => {
        const end = name || quote + '@';
        if (mark[2] === '<' || !(last.get(end) > i)) return mark;
        const from = i + 1;
        while (ends[++i] !== end);
        const at = ' \0' + taken.push(lines.slice(from, i).join('\n')) + ' ';
        return (name ? at + mark : '@' + at) + lines[i].trim().slice(end.length);
      }) + '\n';
    }
    return all.toLowerCase();
  };
  const typed = command.normalize('NFC').replaceAll('\0', '');
  const whole = typed.replace(/[\\\x60^]\r?\n/g, ' ');
  const line = whole.toLowerCase();
  const other = line.replace(/[\\\x60]\x22|\x22\x22/g, '\'').replace(/\\ |[(][^()]*[)]|[{][^{}]*[}]/g, '_').replace(/\x60/g, ',');
  read(line, true);
  if (other !== line) read(other, true);
  if (/['\x22]|\\\r?\n/.test(typed)) {
    read(take(whole), true, 9);
    read(take(typed.replace(/(?:\s[\\^]|\x60)\r?\n/g, ' ')).replace(/\\/g, '/').replace(/\x60|\x22\x22/g, (q) => '\\' + q.slice(1)), true, 9);
  }
  const follows = ({ words, last }, start, want) => {
    let at = start;
    return want.every((w) => {
      if (w[0] === '-' && at > start) return last.get(w) > start;
      for (let n = 0; n < 50 && at < words.length && words[at] !== w && words[at][0] === '-'; n++) {
        const alone = words[at++].startsWith('--no-');
        if (!alone && at < words.length && words[at] !== w && words[at][0] !== '-') at++;
      }
      return words[at++] === w;
    });
  };
  return rules.find((rule) => {
    const want = rule.toLowerCase().split(' ').map(nameOf);
    if (want.length === 1 && deletes.includes(want[0])) return started.has(want[0]);
    return parts.some((part) => part.words.some((w, i) => w === want[0] && follows(part, i, want)));
  }) || '';
}

const banned = /[^\S ]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800$%!^{}`|&;<>'~"(),?\u2018-\u201f]/u
/** Characters of a rule that are not allowed, for the message under the field */
export const forbiddenInRule = (rule) => [...new Set([...rule].filter((c) => banned.test(c)))]

/** One rule as it is stored. A path starts at the project folder, with or without a slash. */
export function cleanRule(recipe, text) {
  const rule = text.normalize('NFC').trim()
  return recipe === 'protect' ? rule.replaceAll('\\', '/').replace(/^(?:\.?\/)+/, '') : rule.replace(/ +/g, ' ')
}

export function ruleAllowed(recipe, rule) {
  if (typeof rule !== 'string' || !rule || rule.length > maxRule || banned.test(rule) || rule !== cleanRule(recipe, rule)) return false
  if (!/[\p{L}\p{N}]/u.test(rule)) return false
  if (recipe === 'block') return !rule.includes('*') && !rule.includes('\\')
  const names = rule.replace(/^[a-z]:(?=\/)/i, '').split('/')
  // The end of a rule may be empty for a folder and the start behind a drive. A name in between never is.
  return !rule.includes('**') && names.every((n, i) => (n ? !n.includes(':') && !/[. ]$/.test(n) : i === 0 || i === names.length - 1))
}

export const sizeOf = (rules) => rules.reduce((sum, r) => sum + 3 + r.replace(/[^ -~]/g, '      ').length, 0)

export const rulesAllowed = (recipe, rules) =>
  Array.isArray(rules) && rules.length > 0 && rules.length <= maxRules && rules.every((r) => ruleAllowed(recipe, r)) &&
  sizeOf(rules) <= maxSize && new Set(rules.map((r) => r.toLowerCase())).size === rules.length
