// The proof identifies a person. The timed cues identify the actual words inside
// that interval. Keep both coordinates, independent of the editable clip ID.
import { normalize } from './library.mjs'
import { audit, history, plan } from './planner.mjs'

const sec = (n) => Math.round(n * 1e6) / 1e6
const epsilon = 1e-5

export function checkEvidence(film) {
  const e = film.evidence
  if (!e) return true
  // Studio may split a protected take. Allow contiguous, forward, audible
  // segments of the same source, never a subtitle or an unrelated voiceover.
  let source = e.start,
    next
  for (const c of [...film.clips].sort((a, b) => a.at - b.at)) {
    if (
      c.asset !== e.asset ||
      c.kind !== 'video' ||
      !c.hasAudio ||
      c.hidden ||
      c.disabled ||
      c.muted ||
      c.reverse ||
      !((c.volume ?? 1) > 0) ||
      !((c.speed ?? 1) > 0)
    )
      continue
    const begins = c.start <= e.start + epsilon && c.end > e.start
    if (next === undefined || Math.abs(next - c.at) > epsilon || Math.abs(source - c.start) > epsilon) {
      if (!begins) continue
      source = e.start
    }
    if (!(c.end > source)) continue
    source = c.end
    next = c.at + (c.end - c.start) / (c.speed ?? 1)
    if (source >= e.end - epsilon && next - (source - e.end) / (c.speed ?? 1) <= film.duration + epsilon)
      return true
  }
  throw Error('时间线没有完整保留已确认的本人原话，请检查剪入剪出点、原声、倒放和轨道状态。')
}

function findTakes(shots, facts, quote) {
  const target = normalize(quote),
    found = new Map()
  if (!target) throw Error('原话需包含可核对的文字')
  for (const f of facts) {
    const pool = shots
      .filter((s) => s.asset === f.asset && s.kind === 'video' && s.hasAudio)
      .sort((a, b) => a.start - b.start)
    if (!f.speaking || !f.visible || !normalize(f.quote).includes(target)) continue
    const lines = [
      ...new Map(
        pool
          .flatMap((s) => s.cues ?? [])
          .filter(
            (c) =>
              c.start >= f.start - 0.05 && c.end <= f.end + 0.05 && c.end > c.start && normalize(c.text),
          )
          .map((c) => [JSON.stringify([c.start, c.end, c.text]), c]),
      ).values(),
    ].sort((a, b) => a.start - b.start)
    let text = ''
    const tokens = lines.map((c) => {
      const at = text.length
      text += normalize(c.text)
      return { at, to: text.length, c }
    })
    for (let pos = text.indexOf(target); pos !== -1; pos = text.indexOf(target, pos + 1)) {
      const cues = tokens.filter((x) => x.to > pos && x.at < pos + target.length).map((x) => x.c)
      const start = sec(cues[0].start),
        end = sec(Math.max(...cues.map((c) => c.end)))
      // A sentence may cross a scene boundary. Never bridge a gap in explicit picks.
      const spans = pool.filter((s) => s.end > start && s.start < end)
      let edge = start
      for (const s of spans) if (s.start <= edge + epsilon) edge = Math.max(edge, s.end)
      if (!spans.length || edge < end - epsilon) continue
      const quoteLines = cues.map((c) => c.text)
      const clip = {
        ...spans[0],
        start,
        end,
        duration: sec(end - start),
        volume: 1,
        cues,
        quoteLines,
        quote: quoteLines.join(' '),
      }
      found.set(JSON.stringify([f.asset, start, end]), {
        clip,
        evidence: { asset: f.asset, person: f.person, quote, start, end },
      })
    }
  }
  return [...found.values()]
}

// Let the ordinary batch planner choose the rest, excluding all occurrences of
// the requested words so a short quote is not looped to pad out the film.
function surrounding(shots, takes) {
  let pool = shots
  for (const { clip: q } of takes) {
    pool = pool.flatMap((s) => {
      if (s.asset !== q.asset || q.start >= s.end || q.end <= s.start) return [s]
      return [
        [s.start, q.start],
        [q.end, s.end],
      ]
        .filter(([a, b]) => b - a >= 0.12)
        .map(([start, end]) => {
          const cues = s.cues.filter((c) => c.start >= start && c.end <= end)
          return { ...s, start, end, cues, quote: cues.map((c) => c.text).join(' ') }
        })
    })
  }
  return pool
}

export function planQuote(ctx, shots, options, facts, quote, explicitDuration) {
  const takes = findTakes(shots, facts, quote)
  if (!takes.length) throw Error('所选镜头未覆盖完整原话，无法根据字幕或文案替代本人讲话。')
  const min = Math.min(...takes.map((t) => t.clip.duration))
  if (explicitDuration && min > options.duration + epsilon)
    throw Error('完整原话至少需要 ' + min + ' 秒，超出指定时长。')
  const duration = Math.max(min, options.duration)
  const prior = history(ctx).flatMap((f) => f.clips)
  for (const { clip } of takes)
    clip.uses = prior.filter(
      (c) => c.asset === clip.asset && c.end > clip.start && c.start < clip.end,
    ).length
  const available = takes
    .filter((t) => t.clip.duration <= duration + epsilon)
    .sort((a, b) => a.clip.uses - b.clip.uses)
  const pool = surrounding(shots, takes)
  const groups = new Map(),
    films = [],
    warnings = []
  let recuts = 0
  for (const [i, id] of options.ids.entries()) {
    const { clip, evidence } = available[i % available.length]
    const gap = sec(duration - clip.duration)
    if (!groups.has(gap)) groups.set(gap, [])
    groups.get(gap).push({ id, clip, evidence })
  }
  for (const [gap, group] of groups) {
    const fill =
      gap >= 0.05 && pool.length
        ? plan(ctx, pool, { ...options, ids: group.map((g) => g.id), duration: gap })
        : null
    recuts += fill?.recuts ?? 0
    for (const [i, { id, clip, evidence }] of group.entries()) {
      const clips = fill?.films[i].clips ?? []
      if (!clips.length && gap >= 0.05) warnings.push(id + ' 已按完整原话收尾，未重复同一句来填满时长')
      const index = clips.findIndex((c) => c.asset === clip.asset && c.start >= clip.end)
      clips.splice(index < 0 ? clips.length : index, 0, { ...clip })
      let at = 0
      for (const [j, c] of clips.entries()) {
        c.role = !j
          ? 'opening'
          : c.asset === clip.asset && c.start === clip.start
            ? 'core'
            : j === clips.length - 1
              ? 'closing'
              : 'support'
        c.at = at
        c.clipId = 'c' + String(j + 1).padStart(3, '0')
        at = sec(at + c.duration)
      }
      const film = {
        id,
        clips,
        evidence,
        duration: at,
        angle: clip.quote,
        structure: clips.map((c) => c.role).join(' → '),
      }
      checkEvidence(film)
      films.push(film)
    }
  }
  films.sort((a, b) => options.ids.indexOf(a.id) - options.ids.indexOf(b.id))
  const reports = audit(ctx, films)
  for (const r of reports)
    if (r.risk) warnings.push(r.a + ' / ' + r.b + ' 复用已指定的原话，请核对作品差异')
  return { films, reports, draftReports: reports, recuts, warnings }
}
