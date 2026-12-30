import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { home, dir, root, init } from '../core/env.mjs'
import { nextIds, job, advance, exclusive, create, loadFilm } from '../core/jobs.mjs'
import { search } from '../core/library.mjs'
test('批次中断后按检查点恢复，跨进程锁定，繁简检索，草稿不记交付', async () => {
  init()
  const tmp = mkdtempSync(join(dir(join(home, 'Cache/test')), 'jobs-'))
  const ctx = {
    root,
    home: tmp,
    cache: dir(join(tmp, 'work')),
    project: 'jobs',
    projects: dir(join(tmp, 'projects')),
    db: new DatabaseSync(join(tmp, 'test.sqlite')),
  }
  try {
    const folder = dir(join(tmp, 'mixed folder #1'))
    writeFileSync(join(folder, 'intro.md'), '這是測試文字。開場。')
    let id
    await assert.rejects(
      exclusive(ctx, async () => {
        id = create(ctx, { folder, brief: '做一条三秒文字快讯' })
        await advance(ctx, id, {
          onStep: (step) => {
            if (step === 'planned') throw Error('intentional stop')
          },
        })
      }),
      /intentional stop/,
    )
    assert.equal(job(ctx, id).stage, 'planned')
    assert.deepEqual(nextIds(ctx, 2), ['f002', 'f003'])
    assert.equal(search(ctx, '测试文字')[0].match, 'text')
    await exclusive(ctx, async () => {
      await assert.rejects(
        exclusive(ctx, () => {}),
        /任务/,
      )
      const r = await advance(ctx, id, { draft: true })
      assert.equal(r.composed.length, 1)
      assert.equal(job(ctx).status, 'draft')
      assert.equal(loadFilm(ctx, r.ids[0]).duration, 3)
      assert.ok(existsSync(join(ctx.projects, r.ids[0], 'film.html')))
      assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM edit_usage').get().n, 0)
    })
  } finally {
    ctx.db.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
