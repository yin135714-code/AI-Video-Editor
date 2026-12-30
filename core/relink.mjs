import { lstatSync, existsSync, readlinkSync, symlinkSync, renameSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { addLinkedPlaces } from 'openfilm/kernel/media-links'
import { safeId, hash, read, write } from './env.mjs'

// Only repair dangling links created by this editor and recorded in this film.
// Matching is by the content digest of an already indexed file, never by its name.
export function relink(ctx, id) {
  const folder = join(ctx.projects, safeId(id)),
    assets = join(folder, 'assets')
  if (lstatSync(folder).isSymbolicLink() || lstatSync(assets).isSymbolicLink())
    throw Error('工程目录不是本机普通目录')
  const state = read(join(folder, 'edit.json'))
  if (state.id !== id) throw Error('单片归属不符')
  const saved = read(join(folder, 'relink.json'), {})
  const files = ctx.db
    .prepare("SELECT path,asset FROM lib_files WHERE batch=(SELECT v FROM lib_state WHERE k='current')")
    .all()
  const byHash = new Map(files.map((x) => [x.asset, x.path]))
  const map = new Map()
  for (const c of [...state.clips, state.music, state.effect, state.voice].filter(Boolean)) {
    if (!c.path || !c.asset) continue
    const name = c.src || 'assets/' + hash(c.path).slice(0, 24) + extname(c.path).toLowerCase()
    if (!/^assets\/[a-f0-9]{24}\.[a-z0-9]{1,10}$/.test(name)) continue
    map.set(name, c)
  }
  const repaired = [],
    offline = []
  for (const [name, c] of map) {
    const link = join(folder, name)
    if (existsSync(link)) continue
    const info = lstatSync(link, { throwIfNoEntry: false })
    const source = byHash.get(c.asset)
    if (!source || !info?.isSymbolicLink() || ![c.path, saved[name]?.to].includes(readlinkSync(link))) {
      offline.push(name)
      continue
    }
    const target = realpathSync.native(source)
    if (target !== source) throw Error('素材定位发生变化，请重新扫描')
    addLinkedPlaces([target])
    const tmp = join(assets, '.relink-' + randomUUID())
    symlinkSync(target, tmp)
    const now = lstatSync(link)
    if (!now.isSymbolicLink() || now.ino !== info.ino) throw Error('链接已被其他编辑改动')
    renameSync(tmp, link)
    saved[name] = { asset: c.asset, from: c.path, to: target, time: new Date().toISOString() }
    repaired.push(name)
  }
  if (repaired.length) write(join(folder, 'relink.json'), saved)
  return { id, repaired, offline }
}
