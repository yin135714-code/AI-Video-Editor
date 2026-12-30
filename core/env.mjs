import { homedir, availableParallelism, totalmem } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  lstatSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
export const root = dirname(dirname(fileURLToPath(import.meta.url)))
export const home = resolve(process.env.AVE_HOME || join(homedir(), 'Movies', 'AI-Video-Editor'))
export const cli = join(root, 'node_modules/openfilm/bin/openfilm.mjs')
export const workers = Math.max(
  1,
  Math.min(3, Math.floor(availableParallelism() / 3), Math.floor(totalmem() / 2 ** 33)),
)
export const hash = (s) => createHash('sha256').update(s).digest('hex')
export const safeId = (s) => {
  if (typeof s !== 'string' || !/^[-_\p{L}\p{N}]{1,80}$/u.test(s))
    throw Error('无效编号，请用文字、数字、- 或 _')
  return s
}
export function dir(p) {
  mkdirSync(p, { recursive: true, mode: 0o700 })
  if (lstatSync(p).isSymbolicLink()) throw Error('不能写入目录链接 ' + p)
  return p
}
export function init() {
  if ([homedir(), root, '/'].includes(home)) throw Error('业务文件需使用专属数据目录')
  process.umask(0o077)
  for (const key of Object.keys(process.env)) if (key.startsWith('OPENFILM_')) delete process.env[key]
  for (const name of ['Projects', 'Exports', 'Data', 'Cache', 'Assets', 'OpenFilmHome'])
    dir(join(dir(home), name))
  Object.assign(process.env, {
    OPENFILM_HOME: join(home, 'OpenFilmHome'),
    OPENFILM_LIBRARY: join(home, 'Projects'),
    OPENFILM_SAVED: join(home, 'Assets'),
    OPENFILM_EXPORTS: join(home, 'Exports'),
    PLAYWRIGHT_BROWSERS_PATH: join(home, 'Cache/browsers'),
    OPENFILM_NO_BROWSER: '1',
    OPENFILM_NO_UPDATE_CHECK: '1',
    XDG_CACHE_HOME: join(home, 'Cache'),
    TMPDIR: dir(join(home, 'Cache/tmp')),
    PATH: join(root, '.runtime/bin') + ':' + process.env.PATH,
  })
}
export function context(project) {
  init()
  safeId(project)
  const filename = project + '.sqlite',
    path = join(home, 'Data', filename)
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('禁止使用外部数据库链接')
  if (
    existsSync(path) &&
    !readdirSync(join(home, 'Data')).some((f) => f.normalize('NFC') === filename.normalize('NFC'))
  )
    throw Error('项目大小写与已存在项目不同')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY,name TEXT NOT NULL)')
  db.prepare('INSERT OR IGNORE INTO owner VALUES(1,?)').run(project)
  if (db.prepare('SELECT name FROM owner WHERE id=1').get().name !== project) {
    db.close()
    throw Error('该数据库属于另一项目')
  }
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
  return {
    db,
    project,
    cache: dir(join(home, 'Cache', project)),
    home,
    root,
    projects: dir(join(home, 'Projects', project)),
    exports: dir(join(home, 'Exports', project)),
  }
}
export function write(p, data) {
  const tmp = p + '.' + randomUUID() + '.part'
  writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 2), { flag: 'wx' })
  renameSync(tmp, p)
}
export function read(p, def) {
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : def
}
export function run(program, args, cwd = root) {
  try {
    return execFileSync(program, args.map(String), {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (e) {
    throw Error(
      [program, e.stdout, e.stderr, e.code]
        .filter(Boolean)
        .join('\n')
        .replace(/([?&]key=)[^&\s]+/g, '$1***')
        .slice(-4500),
      { cause: e },
    )
  }
}
export const of = (cwd, ...args) => run(process.execPath, [cli, ...args], cwd)
export const probe = (p) =>
  JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', p]))
