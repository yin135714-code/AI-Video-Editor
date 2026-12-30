import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { context, run, of, dir } from '../core/env.mjs'
import { media, document, render } from '../core/film.mjs'
const ctx = context('smoke'),
  id = 'demo' + Date.now(),
  folder = dir(join(ctx.projects, id))
const source = join(dir(join(ctx.cache, '素材 #1 & 原声')), id + '.mp4')
run('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=640x360:rate=30',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440',
  '-t',
  '3',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  source,
])
const src = media(folder, source)
writeFileSync(
  join(folder, 'film.html'),
  document(640, 360, [
    '<section><video id="a" src="' +
      src +
      '#t=1.5,2.5"></video><video id="b" at="1" src="' +
      src +
      '#t=0,1"></video></section>',
  ]),
)
console.log(folder, of(folder, 'film', 'look', '--check'))
console.log(render(ctx, id, 'v001', { duration: 2 }))
console.log(
  of(folder, 'open', '.').replace(/([?&]key=)[^&\s]+/g, '$1***'),
  of(folder, 'film', 'look', '0.4'),
)
