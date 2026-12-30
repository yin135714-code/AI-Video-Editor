// All times are seconds. Source intervals are half-open, as in OpenFilm's #t=in,out.
const round = (n) => Math.round(n * 1e6) / 1e6
const duration = (c) => round((c.end - c.start) / (c.speed ?? 1))
const eligible = (c) =>
  !c.exempt && !c.disabled && !c.hidden && ['video', 'image', undefined].includes(c.kind)
const normalize = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
const said = (c) => (c.muted || c.volume === 0 ? '' : normalize(c.quote))
const salient = (c) => c.role === 'opening' || c.role === 'core'
const pair = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))
const akin = (a, b) =>
  !!a.group && a.group === b.group && (a.asset !== b.asset || (a.id && b.id && a.id !== b.id))

export function initPlanner({ db }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS edit_films (
      project TEXT NOT NULL, film TEXT NOT NULL, version TEXT NOT NULL,
      updated TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(project, film));
    CREATE TABLE IF NOT EXISTS edit_usage (
      project TEXT NOT NULL, film TEXT NOT NULL, clip TEXT NOT NULL,
      asset TEXT NOT NULL, shot TEXT NOT NULL, source_in REAL NOT NULL, source_out REAL NOT NULL,
      position REAL NOT NULL, duration REAL NOT NULL, role TEXT NOT NULL,
      visual_group TEXT NOT NULL, exempt INTEGER NOT NULL, last_used TEXT NOT NULL,
      PRIMARY KEY(project, film, clip));
    CREATE INDEX IF NOT EXISTS edit_source ON edit_usage(project, asset, source_in, source_out);
    CREATE VIEW IF NOT EXISTS edit_frequency AS
      SELECT project, asset, source_in, source_out, COUNT(*) AS uses, MAX(last_used) AS last_used
      FROM edit_usage GROUP BY project, asset, source_in, source_out;
  `)
}

// Replace the current cut atomically. A render retry or revision never appends stale uses.
export function record(ctx, film, version) {
  initPlanner(ctx)
  const { db, project } = ctx
  const now = new Date().toISOString()
  if (!film.id || version == null || !project) throw new Error('缺少项目、成片 ID 或版本号')
  const clips = film.clips.filter(
    (c) => !c.disabled && !c.hidden && ['video', 'image', undefined].includes(c.kind),
  )
  db.exec('SAVEPOINT edit_record')
  try {
    const insert = db.prepare('INSERT INTO edit_usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    db.prepare('DELETE FROM edit_usage WHERE project=? AND film=?').run(project, film.id)
    const snapshot = clips.map((c, i) => {
      const {
        id,
        asset,
        start,
        end,
        at,
        group,
        kind,
        role,
        speed,
        reverse,
        exempt,
        quote,
        muted,
        volume,
      } = c
      if (
        !asset ||
        !(start >= 0 && end > start && at >= 0 && duration(c) > 0) ||
        ![start, end, at, duration(c)].every(Number.isFinite)
      )
        throw new Error('无效镜头区间')
      const clipId = c.clipId ?? `c${i + 1}`
      insert.run(
        project,
        film.id,
        clipId,
        asset,
        id ?? '',
        start,
        end,
        at,
        duration(c),
        role ?? 'support',
        group ?? '',
        Number(!!exempt),
        now,
      )
      return {
        id,
        asset,
        clipId,
        start,
        end,
        at,
        group,
        kind,
        role,
        speed,
        reverse,
        exempt,
        quote,
        muted,
        volume,
        duration: duration(c),
      }
    })
    const { id, angle, structure } = film
    db.prepare('INSERT OR REPLACE INTO edit_films VALUES(?,?,?,?,?)').run(
      project,
      id,
      String(version),
      now,
      JSON.stringify({ id, angle, structure, duration: film.duration, clips: snapshot }),
    )
    db.exec('RELEASE edit_record')
  } catch (error) {
    db.exec('ROLLBACK TO edit_record; RELEASE edit_record')
    throw error
  }
}

export function history(ctx) {
  initPlanner(ctx)
  return ctx.db
    .prepare('SELECT snapshot,version,updated FROM edit_films WHERE project=? ORDER BY updated, rowid')
    .all(ctx.project)
    .map(({ snapshot, version, updated }) => ({ ...JSON.parse(snapshot), version, updated }))
}

function length(intervals) {
  let total = 0,
    cursor = -Infinity
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(cursor, a))
    cursor = Math.max(cursor, b)
  }
  return round(total)
}

function timeline(film) {
  const clips = film.clips.filter(eligible).sort((a, b) => a.at - b.at)
  const effective = length(clips.map((c) => [c.at, c.at + duration(c)]))
  return { film, clips, effective }
}

// Compare on the shorter film's timeline, uniting intersections from all tracks before measuring.
// Visual-group matches have no frame alignment. Their contribution is a separate estimate.
function compare(left, right) {
  const [A, B] = left.effective <= right.effective ? [left, right] : [right, left]
  const exactSpans = [],
    similarSpans = [],
    quotes = new Set()
  let opening = false,
    core = false,
    sequence = 0
  let run = new Uint32Array(B.clips.length + 1)
  for (const [i, a] of A.clips.entries()) {
    const next = new Uint32Array(run.length)
    const quote = said(a)
    for (const [j, b] of B.clips.entries()) {
      if (quote && quote === said(b)) quotes.add(a.quote)
      const same = a.asset && a.asset === b.asset
      const intersection = same && pair(a, b)
      if (intersection) {
        const offset = a.reverse ? a.end - Math.min(a.end, b.end) : Math.max(a.start, b.start) - a.start
        const start = a.at + offset / (a.speed ?? 1)
        exactSpans.push([start, start + intersection / (a.speed ?? 1)])
      } else if (akin(a, b)) {
        similarSpans.push([a.at, a.at + Math.min(duration(a), duration(b))])
      } else continue
      if (!i && !j) opening = true
      if (a.role === 'core' && b.role === 'core') core = true
      next[j + 1] = run[j] + 1
      sequence = Math.max(sequence, next[j + 1])
    }
    run = next
  }
  const { effective } = A
  const exact = length(exactSpans)
  const overlap = Math.min(effective, length([...exactSpans, ...similarSpans]))
  const ratio = effective ? round(overlap / effective) : 0
  const angle = !!A.film.angle && normalize(A.film.angle) === normalize(B.film.angle)
  const structure = !!A.film.structure && A.film.structure === B.film.structure
  const duplicate =
    ratio >= 0.9 || (ratio >= 0.7 && (opening || core || sequence >= 2 || quotes.size > 0))
  const risk = !!(
    opening ||
    core ||
    ratio >= 0.5 ||
    sequence >= 2 ||
    quotes.size ||
    (angle && structure && ratio > 0)
  )
  return {
    a: left.film.id,
    b: right.film.id,
    shorter: A.film.id,
    effective,
    overlap,
    exact,
    approximate: round(overlap - exact),
    ratio,
    opening,
    core,
    quotes: [...quotes],
    sequence,
    angle,
    structure,
    duplicate,
    risk,
  }
}

function review(films, previous) {
  const seen = previous.map(timeline)
  const reports = []
  for (const film of films.map(timeline)) {
    for (const other of seen) reports.push(compare(film, other))
    seen.push(film)
  }
  return reports
}

export function audit(ctx, films) {
  const ids = new Set(films.map((f) => f.id))
  return review(
    films,
    history(ctx).filter((f) => !ids.has(f.id)),
  )
}

function lines(c) {
  if (!said(c)) return []
  return c.quoteLines?.length ? c.quoteLines : [c.quote]
}

// Turn the desired rhythm into time slots. Cue boundaries take priority over nearby beats.
function schedule(opts, index, longest) {
  const end = round(opts.duration)
  const pace = { fast: 1.45, slow: 4.4, normal: 2.65 }[opts.pace] ?? 2.65
  const target = Math.min(longest, pace * [1, 0.83, 1.16][index % 3])
  const count = Math.max(1, Math.round(end / target), Math.ceil(end / longest))
  const step = end / count
  const cues = opts.cues ?? []
  const speech = cues.flatMap((c) => [c.start, c.end]).filter(Number.isFinite)
  const beats = (opts.beats ?? []).filter(Number.isFinite)
  const slots = []
  let at = 0
  for (let i = 0; i < count; i++) {
    let boundary = (i + 1) * step
    if (i + 1 < count) {
      const nearest = (points) =>
        points
          .filter((t) => Math.abs(t - boundary) < step * 0.27)
          .sort((a, b) => Math.abs(a - boundary) - Math.abs(b - boundary))[0]
      boundary = nearest(speech) ?? nearest(beats) ?? boundary
    } else boundary = end
    boundary = round(boundary)
    const role = !i
      ? 'opening'
      : i === Math.max(1, Math.floor(count * [0.52, 0.68, 0.4][index % 3]))
        ? 'core'
        : i === count - 1
          ? 'closing'
          : 'support'
    const cue = cues
      .filter((c) => c.start < boundary && c.end > at)
      .map((c) => c.text)
      .join(' ')
    slots.push({ at, end: boundary, role, cue })
    at = boundary
  }
  const order = { opening: 0, core: 1, closing: 2, support: 3 }
  return slots.sort((a, b) => order[a.role] - order[b.role])
}

function usageIndex(previous) {
  const assets = new Map(),
    groups = new Map(),
    quotes = new Map()
  function add(map, key, item) {
    if (!key) return
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(item)
  }
  function remember(clip, film) {
    if (!eligible(clip)) return
    const entry = { clip, film }
    add(assets, clip.asset, entry)
    add(groups, clip.group, entry)
    for (const text of lines(clip)) add(quotes, normalize(text), entry)
  }
  for (const film of previous) for (const clip of film.clips) remember(clip, film.id)
  return { assets, groups, quotes, remember }
}

// The total watched time in a window is piecewise linear in its source in-point.
// Sliding past each previous edge only changes the slope. This finds a least-used
// interval in O(n log n) without a frame grid or expanding long files into tiny shots.
function windowFor(s, seconds, prior, weight) {
  if (s.kind === 'image')
    return { start: 0, end: seconds, cost: prior.reduce((sum, x) => sum + weight(x), 0) }
  const width = Math.min(seconds, s.end - s.start)
  const edges = new Map()
  const delta = (t, n) => edges.set(t, (edges.get(t) ?? 0) + n)
  delta(s.start, 0)
  delta(s.end - width, 0)
  // A cut through a source utterance is more costly than a slightly reused lead-in.
  const cues = s.cues ?? []
  for (const c of cues) {
    delta(c.start, 0)
    delta(c.end, 0)
    delta(c.start - width, 0)
    delta(c.end - width, 0)
  }
  for (const entry of prior) {
    const { start, end } = entry.clip
    if (end <= s.start || start >= s.end) continue
    const w = weight(entry)
    delta(start - width, w)
    delta(start, -w)
    delta(end - width, -w)
    delta(end, w)
  }
  let last = 0,
    value = 0,
    slope = 0,
    best = Infinity,
    start = s.start
  for (const t of [...edges.keys()].sort((a, b) => a - b)) {
    if (t > s.end - width + 1e-7) break
    value += (t - last) * slope
    const cut = (x) => cues.some((c) => x > c.start + 1e-6 && x < c.end - 1e-6)
    const penalty = width * 2 * (Number(cut(t)) + Number(cut(t + width)))
    if (t >= s.start && value + penalty < best - 1e-7) {
      best = value + penalty
      start = t
    }
    last = t
    slope += edges.get(t)
  }
  return { start: round(start), end: round(start + width), cost: Math.max(0, best / width) }
}

function affinity(text, query) {
  if (!text || !query) return 0
  const a = normalize(text),
    b = normalize(query)
  if (a.length < 2 || b.length < 2) return 0
  if (a.includes(b) || b.includes(a)) return 1
  let hits = 0
  for (let i = 1; i < a.length; i++) if (b.includes(a.slice(i - 1, i + 1))) hits++
  return hits / (a.length - 1)
}

function framing(s) {
  if (said(s)) return '同期声'
  if (s.kind === 'image') return '静帧'
  const d = s.description ?? ''
  if (/特写|近景|close.up/i.test(d)) return '细节'
  if (/全景|远景|户外|landscape|outdoor/i.test(d)) return '环境'
  if (/人脸|人物|person|people|face/i.test(d)) return '人物'
  if (/运动|动作|移动|motion|action|moving/i.test(d)) return '动作'
  return '画面'
}

function choose(shots, film, slot, index, opts, retry) {
  const seconds = round(slot.end - slot.at)
  const neighbors = film.clips.filter(
    (c) => Math.abs(c.at - slot.end) < 1e-6 || Math.abs(c.at + c.duration - slot.at) < 1e-6,
  )
  const weight = (x) => (x.film === film.id ? 2.5 : 1) * (salient(slot) && salient(x.clip) ? 2 : 1)
  const opening = film.clips.find((c) => c.role === 'opening')
  const query = slot.cue || opts.brief
  let best,
    top = -Infinity
  for (const s of shots) {
    const source = index.assets.get(s.asset) ?? []
    const window = windowFor(s, seconds, source, weight)
    const { start, end } = window
    const span = round(end - start)
    const whole = start === s.start && end === s.end
    const near = (index.groups.get(s.group) ?? []).filter((x) => akin(s, x.clip))
    const complete = (s.cues ?? []).filter((c) => c.start >= start && c.end <= end && c.text)
    const quoted = s.cues?.length ? complete.map((c) => c.text) : whole ? lines(s) : []
    const repeated = quoted.reduce((n, q) => n + (index.quotes.get(normalize(q))?.length ?? 0), 0)
    const fresh = window.cost + near.reduce((sum, x) => sum + weight(x), 0) + repeated
    const cue = Math.max(affinity(s.description, query), affinity(quoted.join(' '), query))
    const type = framing(s)
    const context = opening && opening.id !== s.id ? affinity(s.description, opening.description) : 0
    let rank = (s.score ?? 0) * 8 + (s.quality ?? 0.5) * 0.6 + cue * (slot.cue ? 5 : 1)
    rank += context * 0.15
    if (source.some((x) => x.clip.id === s.id)) rank -= 0.35
    if (source.some((x) => x.film === film.id && x.clip.id === s.id)) rank -= 0.55
    rank -= (1.6 + retry * 1.8) * Math.log1p(fresh)
    rank -= (seconds - span) / seconds + (seconds - span > 0.000001 && seconds - span < 0.4 ? 1 : 0)
    if (said(s) && !quoted.length) rank -= 1.25
    for (const n of neighbors) {
      if (n.asset === s.asset || akin(n, s)) rank -= 0.45
      if (framing(n) === type) rank -= 0.12
    }
    if (salient(slot) && film.focus === type) rank += 0.4
    if (rank > top) {
      top = rank
      best = { ...s, start, end, at: slot.at, role: slot.role, duration: span }
      // Never attribute a complete sentence to an arbitrary trim.
      if (s.cues?.length) best.cues = complete
      best.quoteLines = quoted
      best.quote = quoted.join(' ')
    }
  }
  return best
}

function allocate(previous, shots, opts, offset, retry = 0) {
  const index = usageIndex(previous)
  const longest = shots.reduce((n, s) => Math.max(n, s.kind === 'image' ? Infinity : s.end - s.start), 0)
  const focus = [...new Set(shots.map(framing))]
  const films = opts.ids.map((id, i) => {
    const k = i + offset + retry
    return {
      id,
      clips: [],
      duration: round(opts.duration),
      focus: focus[k % focus.length],
      slots:
        shots.length === 1 && longest >= opts.duration
          ? [{ at: 0, end: round(opts.duration), role: 'opening' }]
          : schedule(opts, k, longest),
    }
  })
  // Everybody gets a chance at the opening, then the core, before any supporting shots.
  let active = films
  while (active.length) {
    for (const film of active) {
      const slot = film.slots[film.cursor ?? 0]
      const c = choose(shots, film, slot, index, opts, retry)
      if (!c || c.duration <= 0) throw new Error('可用镜头没有有效时长')
      film.clips.push(c)
      index.remember(c, film.id)
      slot.at = round(slot.at + c.duration)
      if (slot.at >= slot.end) film.cursor = (film.cursor ?? 0) + 1
      else slot.role = 'support'
    }
    active = active.filter((f) => (f.cursor ?? 0) < f.slots.length)
  }
  return films.map(({ id, clips, duration }) => {
    clips.sort((a, b) => a.at - b.at)
    clips.forEach((c, i) => {
      c.clipId = `c${String(i + 1).padStart(3, '0')}`
    })
    const hero = clips.find((c) => c.role === 'core')
    const angle = (
      hero?.description ||
      clips[0].description ||
      hero?.quote ||
      clips[0].quote ||
      ''
    ).slice(0, 100)
    const structure = clips.map((c) => `${c.role}/${framing(c)}`).join(' → ')
    return { id, clips, duration, angle, structure }
  })
}

const costOf = (reports) =>
  reports.reduce(
    (total, r) =>
      total +
      r.duplicate * 10 +
      r.ratio * 4 +
      Number(r.opening) * 3 +
      Number(r.core) * 2 +
      Math.max(0, r.sequence - 1) +
      r.quotes.length +
      Number(r.angle && r.structure) * 0.2,
    0,
  )

export function plan(ctx, shots, opts) {
  const ids = new Set(opts.ids)
  if (!ids.size || ids.size !== opts.ids.length || opts.ids.some((id) => !id))
    throw new Error('成片 ID 为空或重复')
  if (!Number.isFinite(opts.duration) || opts.duration < 0.001) throw new Error('无效目标时长')
  const valid = shots.filter(
    (s) =>
      s.asset &&
      !s.disabled &&
      !s.hidden &&
      (s.kind === 'image' ||
        (s.kind === 'video' &&
          Number.isFinite(s.end) &&
          s.start >= 0 &&
          Number.isFinite(s.start) &&
          s.end - s.start >= 0.001)),
  )
  if (!valid.length) throw new Error('没有可用的画面')
  const high = valid.reduce((n, s) => Math.max(n, s.score ?? 0), 0)
  // Keep unrelated footage out even when the topical material has already been used.
  const pool = valid.filter((s) => (s.score ?? 0) >= high * 0.6)
  const previous = history(ctx).filter((f) => !ids.has(f.id))
  const films = allocate(previous, pool, opts, previous.length)
  const draftReports = review(films, previous)
  let recuts = 0
  for (let i = films.length - 1; i >= 0; i--) {
    const peers = previous.concat(films.filter((_, j) => i !== j))
    let reports = review([films[i]], peers)
    for (let retry = 1; retry <= 3 && reports.some((r) => r.risk); retry++) {
      const [other] = allocate(peers, pool, { ...opts, ids: [films[i].id] }, previous.length + i, retry)
      const after = review([other], peers)
      if (costOf(after) + 1e-6 < costOf(reports)) {
        films[i] = other
        reports = after
        recuts++
      }
    }
  }
  const reports = review(films, previous)
  const warnings = reports
    .filter((r) => r.risk)
    .map(
      (r) =>
        `${r.a} / ${r.b}：${
          r.duplicate ? '实质相同，请勿作为不同作品交付' : '仍有关键内容复用'
        }，重合约 ${(r.ratio * 100).toFixed(1)}%`,
    )
  return { films, reports, draftReports, recuts, warnings }
}
