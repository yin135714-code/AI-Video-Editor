import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  copyFileSync,
  statSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { home, root } from '../core/env.mjs'
import { scan, candidates, search, inspect, confirm, verify } from '../core/library.mjs'

const base = join(home, 'Cache', 'test', 'library')
mkdirSync(base, { recursive: true })
const tmp = mkdtempSync(join(base, 'check-'))
const fixture = join(tmp, '移动盘 #1 & 备份')
const ctx = { home: tmp, cache: join(tmp, 'cache'), root, db: new DatabaseSync(':memory:') }
const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-n', ...args])
const source = join(fixture, "剪辑 ' A.mp4")
const opts = { vision: false }
mkdirSync(fixture)
after(() => {
  ctx.db.close()
  rmSync(tmp, { recursive: true, force: true })
})

test('官方切点、分段检索、连续解码、人物和口述的证据边界', async (t) => {
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x180:r=24:d=1',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:r=24:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=f=600:d=2',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0[out]',
    '-map',
    '[out]',
    '-map',
    '2:a',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    source,
  )
  writeFileSync(join(fixture, "剪辑 ' A.srt"), '1\n00:00:00,100 --> 00:00:00,850\n我看到了海边\n')
  writeFileSync(join(fixture, '文案.md'), '记录两种颜色')
  const stamp = statSync(source).mtimeMs
  const first = await scan(ctx, fixture, opts)
  assert.deepEqual(first.errors, [])
  assert.equal(first.added, 3)
  const red = search(ctx, '找到红色画面')[0]
  const blue = search(ctx, '蓝色画面')[0]
  assert.deepEqual([red.start, red.end, blue.start, blue.end], [0, 1, 1, 2])
  const spoken = search(ctx, '海边')
  assert.ok(spoken.every((x) => x.match !== 'picture'))
  assert.equal(verify(ctx, '样本甲', '海边').length, 0)
  const evidence = {
    asset: red.asset,
    start: 0,
    end: 1,
    person: '样本甲',
    basis: '模拟用户对齐的片段证据',
    visible: true,
    speaking: true,
  }
  assert.throws(() => confirm(ctx, { ...evidence, quote: '虚构内容' }), /无法/)
  confirm(ctx, { ...evidence, quote: '我看到了海边' })
  assert.equal(verify(ctx, '样本甲', '海边').length, 1)
  assert.equal(verify(ctx, '样本甲', '没有说过').length, 0)
  assert.equal(verify(ctx, '未确认人物').length, 0)
  const fine = await inspect(ctx, red)
  assert.equal(fine.frames, 24)
  assert.equal(fine.samples, 8000)
  assert.ok(fine.peak > 0)
  assert.equal((await inspect(ctx, red)).reused, true)
  const second = await scan(ctx, fixture, opts)
  assert.deepEqual([second.added, second.reused], [0, 3])
  await scan(ctx, fixture, { ...opts, model: 'no-voice', transcribe: async () => [] })
  assert.equal(search(ctx, '找到红色画面')[0].source, 'subtitle')
  assert.equal(statSync(source).mtimeMs, stamp)
  t.diagnostic(JSON.stringify({ first, second, frames: fine.frames, samples: fine.samples }))
})

test('同一文件夹新增、变更、相似画面、无声运动和重联', async (t) => {
  const motion = join(fixture, '片段 #2.mov')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=320x180:d=2:r=24',
    '-f',
    'lavfi',
    '-i',
    'color=c=white:s=50x50:d=2:r=24',
    '-filter_complex',
    'overlay=x=30+100*t:y=50',
    '-c:v',
    'libx264',
    motion,
  )
  const still = join(fixture, '红色.png')
  ff('-f', 'lavfi', '-i', 'color=c=red:s=640x360', '-frames:v', '1', '-update', '1', still)
  writeFileSync(join(fixture, '文案.md'), '文案已经变更')
  symlinkSync(tmp, join(fixture, '不得递归的链接'), 'dir')
  const delta = await scan(ctx, fixture, opts)
  assert.deepEqual(delta.errors, [])
  assert.deepEqual([delta.added, delta.changed, delta.reused], [2, 1, 2])
  const moves = search(ctx, '从左到右移动的画面')
  assert.equal(moves[0].path, motion)
  assert.equal(moves[0].hasAudio, false)
  const reds = search(ctx, '红色')
  assert.equal(reds.length, 2)
  assert.equal(reds[0].group, reds[1].group)
  const next = join(tmp, '重联')
  mkdirSync(next)
  copyFileSync(source, join(next, 'renamed.mp4'))
  const replaced = await scan(ctx, next, opts)
  assert.equal(replaced.relinked, 1)
  assert.equal(replaced.added, 0)
  assert.equal(candidates(ctx).length, 2)
  assert.equal(candidates(ctx)[0].quote, '')
  assert.equal(verify(ctx, '样本甲', '海边').length, 0)
  let calls = 0
  const transcribe = async () => {
    calls++
    return [{ start: 0.1, end: 0.8, text: '样本转写' }]
  }
  await scan(ctx, next, { ...opts, transcribe })
  await scan(ctx, next, { ...opts, transcribe })
  assert.equal(calls, 1)
  assert.equal(candidates(ctx)[0].quote, '样本转写')
  t.diagnostic(JSON.stringify({ delta, replaced }))
})
