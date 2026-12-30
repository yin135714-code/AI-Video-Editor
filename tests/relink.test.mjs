import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync, realpathSync, writeFileSync, rmSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { init, dir, home, hash, write } from '../core/env.mjs'
import { relink } from '../core/relink.mjs'
import { initLibrary } from '../core/library.mjs'

test('仅精确指纹匹配可修复原片断链，不按同名替换', () => {
  init()
  const temp = mkdtempSync(join(dir(join(home, 'Cache/test')), 'disk-'))
  const db = new DatabaseSync(':memory:')
  const ctx = { db, projects: dir(join(temp, 'project')) }
  const original = process.env.OPENFILM_HOME
  try {
    process.env.OPENFILM_HOME = join(temp, 'isolated')
    initLibrary(ctx)
    const folder = dir(join(ctx.projects, 'f001'))
    dir(join(folder, 'assets'))
    const old = join(temp, '位置A', '素材.mp4'),
      src = 'assets/' + hash(old).slice(0, 24) + '.mp4'
    const asset = hash('fixture')
    const moved = join(dir(join(temp, '位置 B #1')), '改名.mp4')
    writeFileSync(moved, 'fixture')
    write(join(folder, 'edit.json'), { id: 'f001', clips: [{ asset, src, path: old }] })
    symlinkSync(old, join(folder, src))
    db.exec("INSERT INTO lib_state VALUES('current','new')")
    db.prepare("INSERT INTO lib_files(path,asset,batch) VALUES(?,?,'new')").run(moved, 'mismatch')
    assert.deepEqual(relink(ctx, 'f001').offline, [src])
    assert.equal(readlinkSync(join(folder, src)), old)
    db.prepare('UPDATE lib_files SET asset=?').run(asset)
    assert.deepEqual(relink(ctx, 'f001').repaired, [src])
    assert.equal(realpathSync.native(join(folder, src)), moved)
    assert.equal(relink(ctx, 'f001').repaired.length, 0)
  } finally {
    db.close()
    process.env.OPENFILM_HOME = original
    rmSync(temp, { force: true, recursive: true })
  }
})
