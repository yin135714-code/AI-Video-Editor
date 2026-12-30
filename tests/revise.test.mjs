import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { home, root, init, dir, run } from '../core/env.mjs'
import { document, media } from '../core/film.mjs'
import { scan, candidates } from '../core/library.mjs'
import { revise, syncFilm } from '../core/revise.mjs'
import { record } from '../core/planner.mjs'

init()
const tmp = mkdtempSync(join(dir(join(home, 'Cache', 'test', 'revise')), 'fixture-'))
const ctx = {
  home,
  root,
  project: 'revision',
  db: new DatabaseSync(':memory:'),
  cache: dir(join(tmp, 'Cache')),
  projects: dir(join(tmp, 'Projects')),
}
const source = dir(join(tmp, '素材 & # 01'))
const folder = dir(join(ctx.projects, 'test'))
const timeline = join(folder, 'film.html')
const read = () => readFileSync(timeline, 'utf8')
const write = (text) => writeFileSync(timeline, text)
const film = { id: 'test', duration: 4, clips: [], title: '原来的字' }
const colors = ['red', 'blue', 'green']
for (const color of colors) {
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=' + color + ':s=320x180:d=5:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=600:duration=5',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    join(source, color + '.mp4'),
  ])
}
run('ffmpeg', [
  '-nostdin',
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=400:duration=4',
  join(source, 'music.wav'),
])
await scan(ctx, source, { vision: false })
const rows = candidates(ctx)
const [red, blue, green] = colors.map((c) => rows.find((r) => r.relative === c + '.mp4'))
const [r, b] = [red, blue].map((s) => media(folder, s.path))
const music = media(folder, join(source, 'music.wav'))
film.clips = [
  { ...red, role: 'opening', src: r, clipId: 'c001', at: 0, start: 0, end: 2, duration: 2 },
  { ...blue, role: 'core', src: b, clipId: 'c002', at: 2, start: 0, end: 2, duration: 2 },
]
const manual = 'style="object-fit: cover; left: 18px; top: 6px; width: 276px;"'
const second = '<video id="c002" src="' + b + '#t=0.5,2.5" at="2" ' + manual + ' volume=".83"></video>'
const picture =
  '<section id="picture">\n  <video id="c001" src="' +
  r +
  '#t=1,3" ' +
  manual +
  ' muted volume="0"></video>\n  ' +
  second +
  '\n</section>'
const title =
  '<section id="titles"><iframe id="title" src="title.html#t=0,1" overrides=\'[{"at":"h1","r":2,"style":{"fontFamily":"Arial"}}]\'></iframe></section>'
const sound =
  '<section id="music"><audio id="music1" src="' +
  music +
  '#t=0,4" volume="0.4" overrides=\'[{"fade":[0.1,0.2]}]\'></audio></section>'
writeFileSync(
  join(folder, 'title.html'),
  '<!doctype html><meta charset="utf-8"><h1>原来的字</h1><script>window.film={frame(t){}}</script>',
)
const base = document(320, 180, [title, picture, sound])
after(() => {
  ctx.db.close()
  rmSync(tmp, { recursive: true, force: true })
})

test('重新读取人工换源、移动、变速、裁剪和未知片段', () => {
  write(
    base
      .replace(r, b)
      .replace('muted', 'speed="2" muted')
      .replace('at="2"', 'at="1"')
      .replace('</body>', '<section id="other"><img src="unknown.png#t=0,2"></section></body>'),
  )
  const current = syncFilm(ctx, film)
  assert.equal(current.clips[0].asset, blue.asset)
  assert.equal(current.clips[0].duration, 1)
  assert.equal(current.clips[1].start, 0.5)
  assert.equal(current.clips[1].at, 1)
  assert.equal(current.clips[1].volume, 0.83)
  assert.match(current.warnings.join(''), /未索引/)
  assert.match(read(), /unknown\.png/)
})

test('返修前锁、Studio 历史、范围切分与未修改片段逐字保留', async (t) => {
  write(base)
  const lock = new DatabaseSync(join(ctx.cache, 'revise-test.sqlite'))
  lock.exec('BEGIN EXCLUSIVE')
  await assert.rejects(revise(ctx, film, 'c001 换镜头'), /正在返修/)
  lock.close()
  const cut = await revise(ctx, film, '第 0.5 秒到第 1.5 秒换成绿色画面', { shot: green.id })
  assert.equal(readFileSync(join(cut.revision.snapshot, 'film.html'), 'utf8'), base)
  assert.match(cut.revision.history, /Kept as version/)
  assert.deepEqual(
    cut.clips.map((c) => [c.at, c.start, c.end]),
    [
      [0, 1, 1.5],
      [0.5, 0, 1],
      [1.5, 2.5, 3],
      [2, 0.5, 2.5],
    ],
  )
  assert.equal(cut.clips[1].asset, green.asset)
  assert.equal(cut.clips[1].clipId, 'c001')
  assert.equal(cut.clips[3].clipId, 'c002')
  assert.ok(read().includes(second) && read().includes(title) && read().includes(sound))
  assert.ok(cut.clips.every((c) => c.style.includes('left: 18px')))
  t.diagnostic(cut.revision.history)
})

test('时间点只换一个镜头，音乐、原声和 h1 的其他覆盖设置独立保留', async () => {
  write(base)
  const cut = await revise(ctx, film, '第1秒换成绿色画面')
  assert.equal(cut.clips.length, 2)
  assert.equal(cut.clips[0].asset, green.asset)
  assert.ok(read().includes(second))
  const mixed = await revise(ctx, cut, '音乐轻一点，保留现场声音')
  assert.ok(!mixed.clips[0].muted && mixed.clips[0].volume === 1)
  assert.ok(read().includes(second))
  assert.match(read(), /volume="0.22"/)
  assert.match(read(), /"fade":\[0.1,0.2\]/)
  await revise(ctx, mixed, '标题改成“开始 & 继续”，换成大字报')
  assert.match(read(), /开始 &amp; 继续/)
  assert.match(read(), /Arial/)
  assert.match(read(), /fontWeight/)
})

test('锁定轨道拒绝替换', async () => {
  const frozen = base.replace('id="picture"', 'id="picture" locked')
  write(frozen)
  await assert.rejects(revise(ctx, film, '把 c001 换成绿色画面'), /锁定/)
  assert.equal(read(), frozen)
})

test('同一长镜头可以改选不重合的动作区间，缺少标题轨时可加标题', async () => {
  write(base.replace(title, ''))
  const cut = await revise(ctx, { ...film, title: '' }, 'c001 更换镜头', { shot: red.id })
  assert.equal(cut.clips[0].start, 3)
  assert.equal(cut.clips[0].end, 5)
  const changed = await revise(ctx, cut, '标题改成“增加标题”')
  assert.equal(changed.title, '增加标题')
  assert.match(read(), /iframe id="title"/)
  assert.ok(read().includes(second))
})

test('同等匹配时避开其他成片和当前人工镜头，忽略本片过期版本', async () => {
  write(base)
  const part = (id, start, end) =>
    record(
      ctx,
      {
        id,
        duration: end - start,
        clips: [{ ...blue, at: 0, start, end, duration: end - start, clipId: 'c001', role: 'opening' }],
      },
      'v001',
    )
  part('prior', 2.5, 3) // The current second clip already uses 0.5–2.5.
  part(film.id, 3, 5) // A stale version of this film must not reserve the only remaining gap.
  const cut = await revise(ctx, film, '第1秒换成蓝色画面')
  assert.equal(cut.clips[0].asset, blue.asset)
  assert.deepEqual([cut.clips[0].start, cut.clips[0].end], [3, 5])
  assert.ok(read().includes(second))
})

test('历史相似组参与取舍，其他蓝色文件与完整字幕区间均受保护', async () => {
  const project = { ...ctx, project: 'near' }
  run('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x0044CC:s=320x180:d=5:r=24',
    '-c:v',
    'libx264',
    join(source, 'alternate.mp4'),
  ])
  writeFileSync(join(source, 'alternate.srt'), '1\n00:00:01,700 --> 00:00:03,100\n完整的一段\n')
  await scan(project, source, { vision: false })
  const alternate = candidates(project).find((s) => s.relative === 'alternate.mp4')
  assert.notEqual(alternate.group, blue.group)
  record(
    project,
    {
      id: 'other',
      duration: 2,
      clips: [
        { ...blue, id: 'different', asset: 'another-file', at: 0, start: 0, end: 2, role: 'opening' },
      ],
    },
    'v001',
  )
  write(base.replace(b, media(folder, green.path)))
  const cut = await revise(project, film, 'c001 换成蓝色画面')
  assert.equal(cut.clips[0].asset, alternate.asset)
  assert.equal(cut.clips[0].quote, '完整的一段')
  assert.ok(cut.clips[0].start <= 1.7 && cut.clips[0].end >= 3.1)
})
