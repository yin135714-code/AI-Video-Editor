import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { plan, record, audit, history } from '../core/planner.mjs'

function context(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, project: '示例甲' }
}
const shot = (asset, start, end, at = 0, extra = {}) => ({
  asset,
  id: 'shot-' + asset,
  kind: 'video',
  group: 'group-' + asset,
  start,
  end,
  at,
  ...extra,
})
const film = (id, ...clips) => ({ id, clips })
const pairAudit = (ctx, a, b) => audit(ctx, [film('A', ...a), film('B', ...b)])[0]

test('并集合并多次命中的源片段，排除豁免片尾、隐藏轨及间隙', (t) => {
  const ctx = context(t)
  const a = [shot('s', 10, 20, 5), shot('brand', 0, 9, 22, { exempt: true })]
  const b = [
    shot('s', 12, 17),
    shot('s', 15, 19, 5),
    shot('other', 0, 8, 9),
    shot('s', 10, 20, 17, { disabled: true }),
  ]
  const r = pairAudit(ctx, a, b)
  assert.equal(r.effective, 10)
  assert.equal(r.exact, 7)
  assert.equal(r.ratio, 0.7)
  assert.equal(r.approximate, 0)
  assert.equal(r.shorter, 'A')
})

test('匀速、倒放、多轨与跨文件近似画面均投射到短片时间轴', (t) => {
  const ctx = context(t)
  const a = [shot('s', 0, 10, 0, { speed: 2, reverse: true }), shot('p', 0, 2)]
  const b = [shot('s', 0, 4), shot('q', 0, 2, 4, { group: 'group-s' }), shot('p', 0, 1, 6)]
  const r = pairAudit(ctx, a, b)
  assert.equal(r.effective, 5)
  assert.equal(r.exact, 3)
  assert.equal(r.approximate, 1)
  assert.equal(r.overlap, 4)
  assert.equal(r.ratio, 0.8)
})

test('开头和核心相同即告警，核查相邻顺序和原话，忽略静音', (t) => {
  const ctx = context(t)
  const a = [
    shot('x', 0, 1),
    shot('y', 0, 1, 1, { role: 'core', quote: '初次见面。' }),
    shot('z', 0, 48, 2, { muted: true, quote: '静音' }),
  ]
  const b = [
    shot('x', 0, 1),
    shot('y', 0, 1, 1, { role: 'core', quote: '初次，见面' }),
    shot('w', 0, 48, 2, { quote: '静音' }),
  ]
  const r = pairAudit(ctx, a, b)
  assert.ok(r.opening && r.core && r.risk && !r.duplicate)
  assert.equal(r.ratio, 0.04)
  assert.equal(r.sequence, 2)
  assert.deepEqual(r.quotes, ['初次，见面'])
})

test('先统筹再追加，同一个长镜头分配到不同原片区间', (t) => {
  const ctx = context(t)
  const source = [shot('long', 5, 50)]
  const first = plan(ctx, source, { ids: ['a', 'b', 'c'], duration: 8 })
  assert.equal(first.reports.length, 3)
  assert.ok(first.reports.every((x) => !x.risk && x.ratio === 0))
  for (const f of first.films) record(ctx, f, 'v001')
  const next = plan(ctx, source, { ids: ['d'], duration: 8 })
  assert.equal(next.films[0].clips[0].start, 29)
  assert.equal(next.reports.length, 3)
  assert.ok(next.reports.every((x) => !x.risk))
  assert.deepEqual(history({ ...ctx, project: '示例乙' }), [])
})

test('初剪雷同时真正替换镜头并再次审核，成片可回溯', (t) => {
  const ctx = context(t)
  const shots = Array.from({ length: 4 }, (_, i) =>
    shot('f' + i, 0, 3, 0, { description: 'd' + i, score: i ? 0.68 : 1, quality: 0.9 - i / 100 }),
  )
  const result = plan(ctx, shots, { ids: ['a', 'b'], duration: 6 })
  assert.ok(result.draftReports[0].opening)
  assert.equal(result.draftReports[0].ratio, 0.333333)
  assert.ok(result.recuts > 0)
  assert.equal(result.reports[0].ratio, 0)
  assert.equal(new Set(result.films.flatMap((f) => f.clips.map((c) => c.asset))).size, 4)
  for (const f of result.films) {
    assert.equal(f.clips[0].role, 'opening')
    assert.ok(f.clips.some((c) => c.role === 'core'))
    assert.equal(f.clips.at(-1).at + f.clips.at(-1).duration, 6)
    record(ctx, f, 'v1')
  }
  assert.deepEqual(audit(ctx, result.films), result.reports)
})

test('局部返修原子替换历史，计数可重算，错误写入不丢旧版', (t) => {
  const ctx = context(t)
  const x = shot('old', 0, 4)
  const y = shot('new', 5, 9)
  record(ctx, film('f1', x), 'v01')
  record(ctx, film('f2', x), 'v01')
  record(ctx, film('f2', x), 'v01')
  const usage = () => ctx.db.prepare('SELECT uses FROM edit_frequency WHERE asset=?').get('old').uses
  assert.equal(usage(), 2)
  record(ctx, film('f1', y), 'v02')
  assert.equal(usage(), 1)
  assert.throws(() => record(ctx, film('f1', x, shot('bad', 4, 2)), 'v03'))
  const f = history(ctx).find((f) => f.id === 'f1')
  assert.equal(f.version, 'v02')
  assert.equal(f.clips[0].asset, 'new')
  assert.equal(usage(), 1)
})

test('图像按需要持有，内容不足时清楚提示实质相同，不用无关素材充数', (t) => {
  const ctx = context(t)
  const shots = [
    shot('only', 0, 0, 0, { kind: 'image', score: 1 }),
    shot('other', 0, 30, 0, { score: 0 }),
  ]
  const result = plan(ctx, shots, { ids: ['f1', 'f2'], duration: 3.25 })
  assert.equal(result.films[0].clips[0].end, 3.25)
  assert.equal(result.films[0].clips[0].asset, 'only')
  assert.ok(result.reports[0].duplicate)
  assert.match(result.warnings[0], /实质相同/)
})

test('配音停顿优先并依据文案选画面，短截取不冒认整句话', (t) => {
  const ctx = context(t)
  const a = shot('1', 0, 5, 0, { description: '红色花朵' })
  const b = shot('2', 0, 5, 0, { description: '飞行的鸟' })
  const cues = [
    { start: 0, end: 2.7, text: '飞行的鸟' },
    { start: 2.7, end: 6, text: '红色花朵' },
  ]
  const opts = { ids: ['f'], duration: 6, cues, beats: [3] }
  const [first, second] = plan(ctx, [a, b], opts).films[0].clips
  assert.equal(first.asset, '2')
  assert.equal(second.asset, '1')
  assert.equal(second.at, 2.7)
  const partial = shot('a', 0, 5, 0, {
    quote: '完整一句',
    cues: [{ start: 0, end: 5, text: '完整一句' }],
  })
  const c = plan(ctx, [partial], { ids: ['f'], duration: 2 }).films[0].clips[0]
  assert.equal(c.quote, '')
  assert.deepEqual(c.cues, [])
})

test('未经选择的素材不写历史，输入异常应快速终止', (t) => {
  const ctx = context(t)
  const shots = [shot('x', 0, 1)]
  assert.throws(() => plan(ctx, shots, { ids: ['1', '1'], duration: 2 }))
  assert.throws(() => plan(ctx, shots, { ids: ['1'], duration: Infinity }))
  assert.throws(() => plan(ctx, [], { ids: ['1'], duration: 2 }))
  assert.deepEqual(history(ctx), [])
})
