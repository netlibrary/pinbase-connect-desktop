import { existsSync, realpathSync } from 'node:fs'
import { readdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const windows = process.platform === 'win32'

/** A problem the model is told about. The text goes to the model, never a system message with private paths. */
export class Refused extends Error {}
export class Missing extends Refused {}

// Windows also reaches ".env" as ".ENV" or, from some programs, as ".env." and ".env ".
const secret = [/^\.env/, /\.env$/, /^\.(git|ssh|gnupg|aws|azure|kube|docker|npmrc|yarnrc|netrc|pypirc|pgpass|git-credentials|dev\.vars|htpasswd|vault-token|terraformrc|boto|s3cfg)$/, /^_netrc$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/, /^\.?(credentials|secrets?)(\.|$)/, /^(service[-_]?account|client[-_]secret).*\.json$/, /^auth\.json$/, /(-key|firebase-adminsdk.*)\.json$/, /^kubeconfig(\.|$)|\.kubeconfig$/,
  /\.(pem|key|pfx|p12|p8|ppk|jks|keystore|kdbx|asc|gpg|ovpn|machine|device)$/]
/** Whether the name of a file or folder stands for access data or the inside of git */
export function locked(name) {
  const plain = name.toLowerCase().replace(/[. ]+$/, '')
  return secret.some(rule => rule.test(plain))
}
const names = path => path.split(/[\\/]+/).filter(Boolean)
const device = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\.|$)/i

/**
 * The one place that turns a path from the model into a path on disk. Whatever the path looks like, only its real place
 * counts: every link is followed before the check.
 */
export function openFolder(path) {
  const root = realpathSync.native(path)

  /** The way from the folder to a real path, with "/" between the names. Outside of it throws. */
  function inside(real) {
    const way = relative(root, real)
    if (way === '..' || way.startsWith('..' + sep) || isAbsolute(way)) throw new Refused('This path is outside the project folder. Only files inside it are available.')
    if (names(way).some(locked)) throw new Refused('This file is locked because it can hold secrets or belongs to git. Do not try again.')
    return way.replaceAll('\\', '/')
  }
  function parse(text) {
    let given = String(text ?? '').trim() || '.'
    if (given.length > 1000 || /[\0-\x1f]/.test(given)) throw new Refused('This is not a valid path.')
    // Network shares and device paths, also with forward slashes
    if (/^[\\/]{2}/.test(given)) throw new Refused('This path is outside the project folder. Only files inside it are available.')
    if (windows) {
      // "C:x" depends on the drive, "x:y" is a hidden stream inside a file.
      if (given.replace(/^[a-z]:(?=[\\/])/i, '').includes(':')) throw new Refused('This is not a valid path.')
      if (names(given).some(name => device.test(name) || /[<>"|?*]/.test(name) || (/[. ]$/.test(name) && !/^\.\.?$/.test(name)))) throw new Refused('This is not a valid path.')
    }
    // Models like to put the name of the folder in front, although they are already in it.
    const [first, ...rest] = names(given)
    if (first?.toLowerCase() === basename(root).toLowerCase() && !isAbsolute(given) && !existsSync(join(root, first))) given = rest.join('/') || '.'
    return resolve(root, given)
  }

  return {
    root,
    name: basename(root),
    inside,
    /** The real place of something that exists, as {real, way} */
    async find(text) {
      const path = parse(text)
      // Says the same whether a locked file exists or not.
      if (!relative(root, path).startsWith('..')) inside(path)
      let real
      try { real = await realpath(path) } catch (error) {
        // Outside of the folder nobody learns what exists.
        inside(path)
        if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new Missing('Not found. Use find_files to see what exists.')
        throw new Refused('This path cannot be opened.')
      }
      return { real, way: inside(real) }
    },
    /** The place for a new file. The part that already exists is followed to its real place. */
    async place(text) {
      let above = parse(text)
      const missing = []
      for (;;) {
        try { above = await realpath(above); break } catch (error) {
          if (error.code !== 'ENOENT' || dirname(above) === above) throw new Refused('This path cannot be used.')
          missing.unshift(basename(above))
          above = dirname(above)
        }
      }
      const real = join(above, ...missing)
      return { real, way: inside(real), exists: !missing.length }
    },
    /** All files below a real path, without links, locked names and installed packages, as "/" paths from the folder */
    async *files(from, signal) {
      const stack = [from]
      while (stack.length) {
        signal?.throwIfAborted()
        const at = stack.pop()
        const entries = await readdir(at, { withFileTypes: true }).catch(() => [])
        entries.sort((a, b) => a.name < b.name ? -1 : 1)
        const below = []
        for (const entry of entries) {
          if (locked(entry.name)) continue
          const real = join(at, entry.name)
          if (entry.isFile()) yield { real, way: relative(root, real).replaceAll('\\', '/') }
          else if (entry.isDirectory() && entry.name !== 'node_modules') below.push(real)
        }
        stack.push(...below.reverse())
      }
    }
  }
}
