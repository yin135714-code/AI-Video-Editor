import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'

// Keep Studio registrations, the evidence database and all test media under a
// single private fixture, never in actual client projects or the user's Studio.
const data = process.env.AVE_HOME || join(homedir(), 'Movies', 'AI-Video-Editor')
const base = join(data, 'Cache', 'test', 'speech')
mkdirSync(base, { recursive: true })
const scratch = mkdtempSync(join(base, 'evidence-'))
process.env.AVE_HOME = scratch
const { context } = await import('../core/env.mjs')
const { scan, candidates, confirm } = await import('../core/library.mjs')
const { develop, compose } = await import('../core/compose.mjs')
const { syncFilm } = await import('../core/revise.mjs')
const { checkEvidence } = await import('../core/evidence.mjs')
const { render } = await import('../core/film.mjs')
const ctx = context('proof-test')
process.env.PLAYWRIGHT_BROWSERS_PATH = join(data, 'Cache', 'browsers')
after(async () => {
  ctx.db.close()
  const state = join(scratch, 'OpenFilmHome', 'run.json')
  if (existsSync(state)) {
    const { origin, key, pid } = JSON.parse(readFileSync(state, 'utf8'))
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
      await fetch(origin + '/api/quit', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-studio-key': key },
        body: JSON.stringify({ whenIdle: true }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => {})
      // The run file goes away before Studio flushes its last cache writes.
      for (let i = 0; i < 100; i++) {
        try {
          if (Number.isInteger(pid) && pid > 0) process.kill(pid, 0)
          else if (!existsSync(state) && i >= 10) break
        } catch {
          break
        }
        await new Promise((done) => setTimeout(done, 50))
      }
    }
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
})

test('原话位于长证据范围末尾、跨场景跨字幕，剪辑和手改后仍必须完整', async (t) => {
  const input = join(scratch, '合成素材')
  mkdirSync(input)
  const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-n', ...args])
  // An artificial person label and sidecar exercise the evidence boundary only.
  const voice = join(input, '配音.aiff')
  if (process.platform === 'darwin')
    execFileSync('say', ['-v', 'Tingting', '-r', '260', '-o', voice, '今天天气很好。'])
  else ff('-f', 'lavfi', '-i', 'sine=f=420:d=1', voice)
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=320x180:r=24:d=9',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=320x180:r=24:d=1',
    '-i',
    voice,
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]adelay=8000:all=1,apad=whole_dur=10[a]',
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    '10',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    join(input, '模拟.mp4'),
  )
  writeFileSync(
    join(input, '模拟.srt'),
    '1\n00:00:08,000 --> 00:00:09,100\n今天天氣\n\n2\n00:00:09,100 --> 00:00:10,000\n很好。\n',
  )
  writeFileSync(join(input, '文案.txt'), '其他文案不应覆盖原话')
  const scanResult = await scan(ctx, input, { vision: false })
  assert.deepEqual(scanResult.errors, [])
  const rows = candidates(ctx).filter((c) => c.kind === 'video')
  assert.ok(rows.length >= 2)
  const person = '模拟说话人',
    request = { person, quote: '天气很好' }
  confirm(ctx, {
    asset: rows[0].asset,
    person,
    start: 0,
    end: 10,
    visible: true,
    speaking: true,
    basis: '测试脚本附带的模拟证据，非真实人物',
    quote: '今天天气很好',
  })
  await assert.rejects(develop(ctx, ['f001'], '剪 1 秒', request), /完整原话至少/)
  await assert.rejects(develop(ctx, ['f001'], '剪 2 秒静音版', request), /静音/)
  await assert.rejects(develop(ctx, ['f001'], '剪 2 秒', { ...request, quote: '明天' }), /证据/)
  await assert.rejects(develop(ctx, ['f001'], '剪 2 秒', { ...request, picks: [rows[0].id] }), /原话/)
  const batch = await develop(ctx, ['f002', 'f003'], '剪两条 4 秒快剪', request)
  for (const film of batch.films) {
    assert.equal(film.duration, 4)
    assert.equal(checkEvidence(film), true)
    assert.equal(film.clips.filter((c) => c.end > 8).length, 1)
  }
  const {
    films: [film],
  } = await develop(ctx, ['f001'], '剪成 2 秒', request)
  assert.equal(film.voice, null)
  assert.deepEqual(
    film.clips.map((c) => [c.start, c.end]),
    [[8, 10]],
  )
  assert.deepEqual(
    film.cues.map((c) => c.text),
    ['今天天氣', '很好。'],
  )
  assert.equal(checkEvidence(film), true)
  for (const change of [
    { end: 9 },
    { volume: 0 },
    { muted: true },
    { reverse: true },
    { disabled: true },
    { hidden: true },
    { asset: 'other' },
  ]) {
    assert.throws(() => checkEvidence({ ...film, clips: [{ ...film.clips[0], ...change }] }), /原话/)
  }
  if (process.env.AVE_TEST_EVIDENCE_RENDER !== '1') return
  await compose(ctx, film)
  const entry = join(ctx.projects, film.id, 'film.html')
  const initial = readFileSync(entry, 'utf8')
  const synced = syncFilm(ctx, film)
  assert.equal(checkEvidence(synced), true)
  assert.equal(synced.clips[0].volume, 1)
  {
    const output = render(ctx, film.id, 'proof', { fps: 24, duration: 2 })
    assert.ok(output.audio)
    const samples = ff(
      '-i',
      output.target,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      's16le',
      'pipe:1',
    )
    assert.ok(samples.some((b) => b !== 0))
    t.diagnostic(
      JSON.stringify({
        seconds: output.seconds,
        codec: output.codec,
        audio: output.audio,
        ms: output.ms,
      }),
    )
  }
  for (const edit of [
    initial.replace('#t=8,10', '#t=8,9'),
    initial.replace('volume="1"', 'volume="0"'),
    initial.replace('<video ', '<video reverse '),
  ]) {
    assert.notEqual(edit, initial)
    writeFileSync(entry, edit)
    assert.throws(() => checkEvidence(syncFilm(ctx, film)), /原话/)
  }
  const [c] = synced.clips
  const split = {
    ...synced,
    clips: [
      { ...c, end: 9 },
      { ...c, start: 9, at: 1 },
    ],
  }
  assert.equal(checkEvidence(split), true)
  split.clips[1].at = 1.1
  assert.throws(() => checkEvidence(split), /原话/)
  assert.equal(checkEvidence({ clips: [] }), true)
})
