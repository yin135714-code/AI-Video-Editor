import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { home } from '../core/env.mjs'
import { speechStatus, speechActivity, transcribe, beats } from '../core/speech.mjs'

const dir = join(home, 'Cache', 'test', 'speech')
mkdirSync(dir, { recursive: true })
const cache = mkdtempSync(join(dir, 'check-'))
const db = new DatabaseSync(':memory:')
const ctx = { home, cache, db, project: 'speech-test' }
after(() => {
  db.close()
  rmSync(cache, { recursive: true, force: true })
})

test('OpenFilm Cut 从实测波形提取节拍，重复查询复用项目缓存', async () => {
  const path = join(cache, '脉冲 & clicks #1.wav')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=if(lt(mod(t\\,0.5)\\,0.025)\\,0.7\\,0):s=24000:d=3',
    path,
  ])
  const before = statSync(path).mtimeMs
  const times = await beats(ctx, path)
  assert.deepEqual(times, [0, 0.5, 1, 1.5, 2, 2.5])
  assert.deepEqual(await beats(ctx, path), times)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audio_cache').get().n, 1)
  assert.equal(statSync(path).mtimeMs, before)
})

test('无声不生成对白或节拍，不下载模型', async () => {
  const path = join(cache, '无声.wav')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=d=2', path])
  assert.deepEqual(await transcribe(ctx, path), [])
  assert.deepEqual(await beats(ctx, path), [])
  assert.equal((await speechStatus({ ...ctx, home: cache })).ready, false)
})

test('macOS 合成旁白的本地检测和 Whisper 时间码', { skip: process.platform !== 'darwin' }, async (t) => {
  const original = join(cache, '旁白 demo.aiff'),
    path = join(cache, '留白 demo.wav')
  execFileSync('say', ['-v', 'Tingting', '-o', original, '今天天气很好。让我们一起去公园散步。'])
  execFileSync('ffmpeg', ['-v', 'error', '-i', original, '-af', 'adelay=1500:all=1', path])
  const spans = await speechActivity(ctx, path, 8)
  assert.ok(spans.some(([a, b]) => a > 1.3 && b > a))
  t.diagnostic(JSON.stringify({ spans }))
  if (!(await speechStatus(ctx)).ready) return t.skip('本机尚未安装 Whisper Small')
  const start = performance.now()
  const lines = await transcribe(ctx, path)
  const ms = Math.round(performance.now() - start)
  const again = performance.now()
  assert.deepEqual(await transcribe(ctx, path), lines)
  t.diagnostic(JSON.stringify({ lines, ms, cachedMs: Math.round(performance.now() - again) }))
  assert.ok(lines.every((l) => l.end > l.start && l.start >= 1 && l.end <= 8))
  assert.match(lines.map((l) => l.text).join(''), /公园|公園|天气|天氣/)
})
