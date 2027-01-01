import { lstat, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { limits } from './limits.mjs'

const windows = process.platform === 'win32'
const same = name => windows ? name.toLowerCase() : name

/** Characters that turn the reading direction around could make a question show something else than it allows. */
export const visible = text => text.replace(/[\u202A-\u202E\u2066-\u2069]/g, '\uFFFD')

/** The way from folder to path if it lies in the folder, '' for the folder itself, otherwise null. Looks at names only. */
export function within(folder, path) {
  const way = relative(folder, path)
  return way === '..' || way.startsWith('..' + sep) || isAbsolute(way) ? null : way
}

/** The path as the user sees it: inside the folder without it and with slashes, otherwise in full */
export function shown(folder, path) {
  const way = within(folder, resolve(folder, path))
  return visible(way ? way.replaceAll('\\', '/') : resolve(folder, path))
}

/**
 * Checks a folder for a project and returns its real place. Throws "folder" if it is not there, "wide" if it holds or
 * belongs to something that is no project.
 */
export async function projectFolder(path, { home = homedir(), env = process.env, own = [] } = {}) {
  let real
  try {
    real = await realpath(path)
    if (!(await stat(real)).isDirectory()) throw Error('folder')
  } catch { throw Error('folder') }
  if (parse(real).root === real) throw Error('wide')
  const users = [home, env.SystemDrive && join(env.SystemDrive + sep, 'Users')]
  const guarded = [env.SystemRoot, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, env.APPDATA,
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Pinbase'), ...['.claude', '.codex', '.ssh'].map(name => join(home, name)), ...own]
  for (const path of [...users, ...guarded].filter(Boolean)) {
    const at = await realpath(path).catch(() => resolve(path))
    if (within(real, at) !== null || (!users.includes(path) && within(at, real) !== null)) throw Error('wide')
  }
  return real
}

// Names Claude Code protects in every folder, see "Protected paths" in its manual
const guardedNames = new Set(['.git', '.vscode', '.idea', '.husky', '.cargo', '.devcontainer', '.yarn', '.mvn', '.claude',
  '.gitconfig', '.gitmodules', '.bashrc', '.bash_profile', '.bash_login', '.bash_aliases', '.bash_logout', '.zshrc', '.zprofile',
  '.zshenv', '.zlogin', '.zlogout', '.profile', '.envrc', '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnp.cjs', '.pnp.loader.mjs',
  '.pnpmfile.cjs', 'bunfig.toml', '.bunfig.toml', '.bazelrc', '.bazelversion', '.bazeliskrc', '.pre-commit-config.yaml',
  'lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml', 'gradle-wrapper.properties', 'maven-wrapper.properties',
  '.devcontainer.json', '.ripgreprc', 'pyrightconfig.json', '.mcp.json', '.claude.json', 'remote-settings.json',
  // Rules and accesses of other programs
  '.codex', '.agents', '.ssh', '.gitattributes'])
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00B9\u00B2\u00B3])\s*(?:\.|$)/i

function harmless(way) {
  const names = way.split(/[\\/]/).map(name => name.toLowerCase())
  return names.every((name, at) => name && !guardedNames.has(name) && !name.startsWith('.env')
    && !(name === 'git' && names[at - 1] === '.config')
    // Windows reads these names as another file.
    && !/[. ]$|[:\u0000-\u001F]|~\d/.test(name) && !device.test(name))
}

/** Where a path really leads, with every link resolved. Of a missing part the folders above it count. null if unclear. */
async function place(path) {
  for (let at = path, missing = ''; ; missing = join(basename(at), missing), at = dirname(at)) {
    try { return join(await realpath(at), missing) } catch (error) {
      if (error.code !== 'ENOENT' || dirname(at) === at) return null
      // A link to a missing target
      if (await lstat(at).catch(() => null)) return null
    }
  }
}

/** The way from the folder to a path if it really lies there, otherwise null */
export async function inside(folder, path) {
  const [root, real] = await Promise.all([place(resolve(folder)), place(resolve(folder, path))])
  return root && real ? within(root, real) : null
}

/** Whether a file may be changed without asking: it really lies in the folder and nothing on the way there is protected. */
export async function plain(folder, path) {
  if (typeof path !== 'string' || !path || path.split(/[\\/]/).includes('..')) return false
  const base = folder.replace(/[\\/]+$/, '')
  const written = (isAbsolute(path) ? path : base + sep + path).replaceAll('/', sep)
  if (!same(written).startsWith(same(base) + sep) || !harmless(written.slice(base.length + 1))) return false
  const way = await inside(folder, written)
  if (!way || !harmless(way)) return false
  // The same file can have a second name outside.
  const there = await stat(written).catch(() => null)
  return !there?.isFile() || there.nlink === 1
}

const images = [
  { ext: '.png', also: [], is: b => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  { ext: '.jpg', also: ['.jpeg'], is: b => b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  { ext: '.webp', also: [], is: b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  { ext: '.gif', also: [], is: b => /^GIF8[79]a/.test(b.toString('latin1', 0, 6)) }
]

/** Reads at most limit bytes and one more, so that nothing grows behind our back. */
async function start(path, limit) {
  const file = await open(path, 'r')
  try {
    if (!(await file.stat()).isFile()) throw Error('file.type')
    const body = Buffer.alloc(limit + 1)
    let size = 0
    for (let read; size < body.length; size += read) {
      ({ bytesRead: read } = await file.read(body, size, body.length - size, size))
      if (!read) break
    }
    return body.subarray(0, size)
  } finally { await file.close() }
}

/**
 * Looks at the content of a file the user wants to attach: {kind, name, size, body?, save?, path?}. Images and short texts
 * carry their content and the name for the copy, anything else in the project the way to it. size counts for texts only. Throws file.size, file.type or file.outside.
 */
export async function attachment(path, folder) {
  const name = visible(basename(path)), own = extname(path).toLowerCase()
  let body
  try { body = await start(path, limits.image) } catch (error) { throw Error(error.message === 'file.type' ? error.message : 'file.type') }
  const image = images.find(i => i.is(body))
  if (image) {
    if (body.length > limits.image) throw Error('file.size')
    const save = own === image.ext || image.also.includes(own) ? basename(path) : basename(path, extname(path)) + image.ext
    return { kind: 'image', name, body, save, size: 0 }
  }
  if (images.some(i => i.ext === own || i.also.includes(own))) throw Error('file.type')
  const text = isText(body)
  if (text && body.length <= limits.textFile) return { kind: 'text', name, body, save: basename(path), size: body.length }
  const way = await inside(folder, path)
  if (way) return { kind: 'path', name, path: way.replaceAll('\\', '/'), size: 0 }
  throw Error(text ? 'file.size' : 'file.outside')
}

function isText(body) {
  if (body.includes(0)) return false
  // The last character may be cut off.
  try { new TextDecoder('utf-8', { fatal: true }).decode(body, { stream: body.length > limits.image }) } catch { return false }
  return true
}

/** A name that is safe in the folder of a chat */
export const safeName = name => name.replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^(.{60}).*(\.[^.]{1,8})$/su, '$1$2').slice(0, 80).replace(/[. ]+$/, '') || 'file'
