import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { dir, home, run } from '../core/env.mjs'
import { reviewOutput } from '../core/qc.mjs'
test('全片解码并标注长黑场和无效音轨', () => {
  const tmp = mkdtempSync(join(dir(join(home, 'Cache/test')), 'quality-'))
  try {
    const p = join(tmp, 'black.mp4')
    run('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=160x90:d=1',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=d=1',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      p,
    ])
    const r = reviewOutput(p)
    assert.equal(r.decoded, true)
    assert.equal(r.black.length, 1)
    assert.ok(r.peakDb < -85)
    assert.equal(r.warnings.length, 2)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
