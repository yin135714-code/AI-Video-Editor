// Source-position edits preserve Studio's exact spelling, track order, CSS and unknown metadata.
import { parse } from 'parse5'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  readFileSync,
  writeFileSync,
  unlinkSync,
  renameSync,
  lstatSync,
  realpathSync,
  existsSync,
} from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { dir, of, safeId, hash } from './env.mjs'
import { media, sec, esc } from './film.mjs'
import { checkEvidence } from './evidence.mjs'
import { revision } from './intent.mjs'
import { history as editHistory } from './planner.mjs'
import { candidates, inspect } from './library.mjs'

const attr = (n, k) => n?.attrs?.find((a) => a.name === k)?.value
const has = (n, k) => attr(n, k) !== undefined
const inside = (time, c) => time >= c.at && time < sec(c.at + c.duration)
const visuals = (c) => c.kind === 'video' || c.kind === 'image'
const stage = (ctx, film) => join(ctx.projects, safeId(film.id))
const value = (n, k, fallback) => Number(attr(n, k) ?? fallback)
const unique = (list) => [...new Set(list)]
const locked = (track, node) => has(track, 'locked') || has(node, 'locked')
function read(folder) {
  const path = join(folder, 'film.html')
  if (lstatSync(folder).isSymbolicLink() || !lstatSync(path).isFile())
    throw Error('工程入口不能是软链接')
  return readFileSync(path, 'utf8')
}

function decodeSrc(node) {
  const raw = attr(node, 'src') ?? ''
  const [src, fragment] = raw.split('#')
  const hash = new URLSearchParams(fragment)
  const [a, b] = hash.get('t')?.split(',') ?? []
  return { src: normalize(src), start: a ? Number(a) : 0, end: b ? Number(b) : undefined }
}

// Index by both the generated asset link and the actual target. Manual replacement can retain an old clip id.
function sourceIndex(folder, film, shots) {
  const byRef = new Map(),
    byPath = new Map()
  const put = (map, key, c) => {
    if (!key) return
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(c)
  }
  for (const c of [...shots, ...film.clips]) {
    if (!visuals(c)) continue
    put(byRef, c.src?.split('#')[0], c)
    if (!c.path) continue
    put(byPath, c.path, c)
    put(byRef, 'assets/' + hash(c.path).slice(0, 24) + extname(c.path).toLowerCase(), c)
  }
  return (src) => {
    if (/^(?:\/|\.\.\/)|^[a-z]+:/i.test(src)) return []
    const refs = byRef.get(src) ?? []
    const path = join(folder, src)
    const file = lstatSync(path, { throwIfNoEntry: false })
    if (!file?.isSymbolicLink()) return refs
    try {
      const real = realpathSync.native(path)
      return byPath.get(real) ?? refs.filter((c) => c.path === real)
    } catch {
      return []
    }
  }
}

function timeline(folder, film, text, shots) {
  const doc = parse(text, { sourceCodeLocationInfo: true })
  const body = doc.childNodes
    .find((n) => n.tagName === 'html')
    .childNodes.find((n) => n.tagName === 'body')
  const sources = sourceIndex(folder, film, shots)
  const items = [],
    warnings = [],
    clips = [],
    seen = new Set()
  let length = 0,
    uncertain = false
  const prev = new Map(film.clips.map((c) => [c.clipId, c]))
  for (const track of body.childNodes.filter((n) => n.tagName === 'section')) {
    const lane = attr(track, 'id')
    for (const node of track.childNodes.filter((n) => n.tagName)) {
      const { src, start, end: trim } = decodeSrc(node)
      const id = attr(node, 'id') ?? src.split('/').at(-1)
      if (seen.has(id)) throw Error('时间线 ID 重复，暂停修改 ' + id)
      seen.add(id)
      const at = value(node, 'at', 0),
        speed = value(node, 'speed', 1)
      const type = node.tagName
      const picture = type === 'video' || type === 'img'
      const refs = picture ? sources(src) : []
      const old = prev.get(id)
      const end = trim ?? refs[0]?.sourceDuration ?? (refs[0]?.clipId ? undefined : refs[0]?.duration)
      const duration = sec((end - start) / speed)
      const item = { node, track, id, lane, at, duration, type, locked: locked(track, node) }
      items.push(item)
      if (!(duration > 0 && Number.isFinite(duration) && at >= 0 && Number.isFinite(at))) {
        uncertain = true
        warnings.push('保留未能确定时长的片段 ' + id)
        continue
      }
      length = Math.max(length, sec(at + duration))
      if (!picture) continue
      const known = refs.find((c) => c.start <= start + 1e-5 && c.end > start + 1e-5) ?? refs[0]
      if (!known || (known.kind === 'video') !== (type === 'video')) {
        warnings.push('保留未索引的手动引用，不计入镜头使用记录 ' + id)
        continue
      }
      const cues = refs
        .flatMap((c) => c.cues ?? [])
        .filter((c) => c.start >= start - 1e-5 && c.end <= end + 1e-5)
      const complete = [...new Map(cues.map((c) => [JSON.stringify(c), c])).values()]
      const quoteLines = complete.map((c) => c.text)
      const clip = {
        ...known,
        clipId: id,
        src,
        at,
        start,
        end,
        speed,
        duration,
        sourceDuration: known.sourceDuration ?? (known.clipId ? undefined : known.duration),
        role: old?.role ?? 'support',
        track: lane,
        locked: item.locked,
        style: attr(node, 'style'),
        overrides: attr(node, 'overrides'),
        muted: has(track, 'muted') || has(node, 'muted'),
        volume: value(node, 'volume', 1),
        hidden: has(track, 'hidden'),
        disabled: has(node, 'disabled'),
        reverse: has(node, 'reverse'),
        cues: complete,
        quoteLines,
        quote: quoteLines.join(' '),
      }
      if (old?.asset === clip.asset && old.exempt) clip.exempt = true
      clips.push(clip)
      item.clip = clip
    }
  }
  const state = {
    ...film,
    clips: clips.sort((a, b) => a.at - b.at),
    duration: uncertain ? Math.max(length, film.duration) : length,
    warnings: unique(warnings),
    signature: hash(text),
  }
  return { body, state, items, seen }
}

export function syncFilm(ctx, film) {
  const folder = stage(ctx, film)
  return timeline(folder, film, read(folder), candidates(ctx)).state
}

// Attribute offsets are relative to the original document. Apply from right to left, including additions.
function apply(text, edits) {
  let right = text.length
  for (const { from, to, insert } of edits.sort((a, b) => b.from - a.from || b.to - a.to)) {
    if (to > right || from > to || from < 0) throw Error('重叠修改，已取消写入')
    text = text.slice(0, from) + insert + text.slice(to)
    right = from
  }
  return text
}
function rewrite(text, node, changes) {
  const { startOffset: base, endOffset: stop, startTag: tag } = node.sourceCodeLocation
  const segment = text.slice(base, stop)
  const edits = []
  let additions = ''
  for (const [key, val] of Object.entries(changes)) {
    if (val === undefined || (String(val) === attr(node, key) && val !== null)) continue
    const loc = tag.attrs?.[key]
    const insert = val === null ? '' : key + '="' + esc(val) + '"'
    if (loc) edits.push({ from: loc.startOffset - base, to: loc.endOffset - base, insert })
    else if (insert) additions += ' ' + insert
  }
  if (additions) {
    const i = tag.endOffset - base - (text[tag.endOffset - 2] === '/' ? 2 : 1)
    edits.push({ from: i, to: i, insert: additions })
  }
  return apply(segment, edits)
}
function target(item, intent) {
  if (intent.id) return item.id.toLowerCase() === intent.id.toLowerCase()
  if (intent.at === undefined) return true
  return intent.end === undefined
    ? inside(intent.at, item)
    : item.at < intent.end && item.at + item.duration > intent.at
}
function newId(seen) {
  for (let i = 1; ; i++) {
    const id = 'c' + String(i).padStart(3, '0')
    if (!seen.has(id)) {
      seen.add(id)
      return id
    }
  }
}
// Index only the active version of other films. This film's authoritative state is the latest HTML.
function priorUsage(ctx, state) {
  const assets = new Map(),
    groups = new Map()
  const add = (map, key, entry) => {
    if (!key) return
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(entry)
  }
  const remember = (clip, weight) => {
    if (clip.hidden || clip.disabled || clip.exempt) return
    const entry = { clip, weight: weight * (['opening', 'core'].includes(clip.role) ? 1.5 : 1) }
    add(assets, clip.asset, entry)
    add(groups, clip.group, entry)
  }
  for (const film of editHistory(ctx))
    if (film.id !== state.id) for (const c of film.clips) remember(c, 1)
  for (const c of state.clips) remember(c, 2)
  return { assets, groups, remember }
}

// The overlap cost changes slope only at the ends of a previous use, or one clip length before.
// Include speech boundaries too, so moving a trim off a used interval need not cut a spoken line.
function windowCost(c, amount, usage, original) {
  const source = usage.assets.get(c.asset) ?? []
  const similar = usage.groups.get(c.group) ?? []
  const near = similar.reduce(
    (v, { clip, weight }) =>
      v +
      (clip !== original && (clip.asset !== c.asset || clip.id !== c.id)
        ? weight * Math.min(1, (clip.end - clip.start) / amount)
        : 0),
    0,
  )
  if (c.kind === 'image') return { start: 0, cost: near + source.reduce((v, e) => v + e.weight, 0) }
  const edges = new Map()
  const add = (t, w = 0) => edges.set(t, (edges.get(t) ?? 0) + w)
  add(c.start)
  add(c.end - amount)
  for (const { clip, weight } of source) {
    if (clip === original || clip.end <= c.start || clip.start >= c.end) continue
    add(clip.start - amount, weight)
    add(clip.start, -weight)
    add(clip.end - amount, -weight)
    add(clip.end, weight)
  }
  const cues = c.cues ?? []
  for (const q of cues) {
    add(q.start)
    add(q.start - amount)
    add(q.end)
    add(q.end - amount)
  }
  const insideLine = (t) => cues.some((q) => q.start + 1e-5 < t && t < q.end - 1e-5)
  let overlap = 0,
    slope = 0,
    last = 0,
    start = c.start,
    best = Infinity
  for (const t of [...edges.keys()].sort((x, y) => x - y)) {
    if (t > c.end - amount + 1e-5) break
    overlap += (t - last) * slope
    slope += edges.get(t)
    last = t
    if (t < c.start - 1e-5) continue
    const cuts = Number(insideLine(t)) + Number(insideLine(t + amount))
    const cost = Math.max(0, overlap / amount) + cuts * 3
    if (cost < best - 1e-6) {
      start = sec(Math.max(t, c.start))
      best = cost
    }
  }
  return { start, cost: best + 0.8 * near }
}
function fresh(shots, original, amount, selected, usage) {
  const fits = shots
    .filter(
      (c) => c.kind === original.kind && c.role !== 'reference' && (!selected || c.id === selected),
    )
    .flatMap((c) => {
      if (c.asset !== original.asset) return [c]
      if (c.kind === 'image') return []
      // Two independent actions can live inside one long take. Exclude the portion being replaced.
      return [
        { ...c, end: Math.min(c.end, original.start) },
        { ...c, start: Math.max(c.start, original.end) },
      ]
    })
    .filter((c) => c.kind === 'image' || c.end - c.start >= amount - 1e-5)
  if (!fits.length) throw Error('没有可安全替换并保持片长的同类型镜头，已保留原片段 ' + original.clipId)
  const ranked = fits.map((c) => {
    const { start, cost } = windowCost(c, amount, usage, original)
    const relevance = c.match === 'picture' || c.match === 'confirmed-visible' ? c.score : 0
    return { c, start, cost, relevance }
  })
  ranked.sort((a, b) => b.relevance - a.relevance || a.cost - b.cost || b.c.quality - a.c.quality)
  return { ...ranked[0].c, start: ranked[0].start }
}
function titleValues(node, request) {
  const entries = JSON.parse(attr(node, 'overrides') || '[]')
  if (!Array.isArray(entries)) throw Error('标题覆盖信息损坏，保留原样')
  let h = entries.find((o) => o.at === 'h1' && (!o.n || o.n === 1))
  if (!h) entries.push((h = { at: 'h1' }))
  if (h.lock) throw Error('标题元素已锁定')
  if (request.title !== undefined) {
    if (h.runs?.length) throw Error('标题有手动分字样式，保留原样')
    h.text = request.title
  }
  if (request.poster)
    h.style = {
      ...h.style,
      fontSize: 'min(12vw, 18vh)',
      fontWeight: '900',
      lineHeight: '1.06',
      letterSpacing: '-0.025em',
      padding: '0.12em 0.25em',
      backgroundColor: '#f4d346',
      color: '#151515',
    }
  return JSON.stringify(entries)
}

function unchanged(folder, signature) {
  if (hash(read(folder)) !== signature)
    throw Error('检测到 Studio 或其他任务的并发修改，已停止写入，请按最新时间线重试')
}
function replaceFile(folder, text, expected) {
  const temp = join(folder, '.revision-' + randomUUID() + '.tmp')
  writeFileSync(temp, text, { flag: 'wx' })
  try {
    unchanged(folder, expected)
    renameSync(temp, join(folder, 'film.html'))
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

async function reviseLocked(ctx, film, brief, opts, folder) {
  const request = revision(
    brief.replace(/(第|[\d零一二两三四五六七八九十百.])\s+(?=[\d零一二两三四五六七八九十百.秒])/g, '$1'),
  )
  const audioPhrase = brief.split(/[，。！？,!?]/).find((p) => /音乐|配乐|BGM/i.test(p))
  if (audioPhrase) request.volume = revision(audioPhrase).volume
  request.id = opts.clipId ?? request.id
  if (opts.shot) request.replace = true
  if (request.end !== undefined && !(request.end > request.at)) throw Error('返修区间必须从早到晚')
  if (request.replace && !request.id && request.at === undefined)
    throw Error('替换镜头需要镜头 ID 或成片时间点')
  if (/打开|恢复|开启/.test(brief) && /原声|现场|同期声/.test(brief)) request.original = true
  const name = 'before-' + Date.now() + '-' + randomUUID().slice(0, 8)
  read(folder) // Reject a redirected entry point before invoking Studio.
  const history = of(folder, 'film', 'history', 'save', name)
  // OpenFilm settles pending hand edits while saving history. Read its settled document afterwards.
  const text = read(folder)
  const shots = candidates(ctx, brief)
  const { state, body, items, seen } = timeline(folder, film, text, shots)
  const snapshot = dir(join(dir(join(folder, 'revisions')), name))
  writeFileSync(join(snapshot, 'film.html'), text, { flag: 'wx' })
  writeFileSync(join(snapshot, 'state.json'), JSON.stringify({ history, brief, film: state }, null, 2), {
    flag: 'wx',
  })
  const warnings = state.warnings.slice()
  const edits = [],
    changed = [],
    reviews = []
  const usage = request.replace ? priorUsage(ctx, state) : null
  const selected = items.filter((i) => target(i, request))
  const visualTargets = selected.filter(
    (i) =>
      i.clip &&
      (request.id ||
        i.lane === 'picture' ||
        (!items.some((x) => x.lane === 'picture') && film.clips.some((c) => c.clipId === i.id))),
  )
  if (request.replace) {
    if (!visualTargets.length) throw Error('目标时间没有可识别的画面，已保留工程')
    if (visualTargets.some((i) => i.locked || i.clip.hidden || i.clip.disabled))
      throw Error('目标画面已锁定、隐藏或停用，已保留工程')
    if (selected.some((i) => i.lane === 'picture' && ['video', 'img'].includes(i.type) && !i.clip))
      throw Error('指定范围含未知画面，已保留工程')
  }
  if (request.end !== undefined && request.end > state.duration + 1e-5)
    throw Error('返修区间超过成片时长')
  if (request.volume !== undefined && !selected.some((i) => i.lane === 'music'))
    warnings.push('当前范围内没有配乐')
  if (request.original && !visualTargets.some((i) => i.clip.hasAudio))
    warnings.push('当前范围内没有可恢复的原声')
  let hasTitle = false
  for (const item of selected) {
    const { node, track, lane, id, clip: c } = item
    const isTitle = item.type === 'iframe' && (id === 'title' || (request.id && lane === 'titles'))
    if (isTitle) hasTitle = true
    const music = lane === 'music' && item.type === 'audio' && request.volume !== undefined
    const original = visualTargets.includes(item) && c.kind === 'video' && request.original
    const replace = visualTargets.includes(item) && request.replace
    const title = isTitle && (request.title !== undefined || request.poster)
    if (!(music || original || replace || title)) continue
    if (item.locked) {
      warnings.push('跳过锁定片段 ' + id)
      continue
    }
    const changes = {}
    if (music) changes.volume = sec(value(node, 'volume', 1) * request.volume)
    if (original) {
      if (has(track, 'muted')) {
        if (request.id || request.at !== undefined)
          throw Error('整条画面轨处于静音，局部恢复会影响其他镜头')
        if (!edits.some((e) => e.track === track)) {
          const a = track.sourceCodeLocation.startTag.attrs.muted
          edits.push({ track, from: a.startOffset, to: a.endOffset, insert: '' })
        }
      }
      changes.muted = null
      if (value(node, 'volume', 1) === 0 || (film.voice && value(node, 'volume', 1) === 0.12))
        changes.volume = 1
    }
    if (title) changes.overrides = titleValues(node, request)
    let result
    if (replace) {
      if (has(node, 'speed-curve')) throw Error('目标画面有变速曲线，已保留手动设置')
      const at = c.at,
        out = sec(c.at + c.duration)
      const left = request.end === undefined ? at : Math.max(at, request.at)
      const right = request.end === undefined ? out : Math.min(out, request.end)
      if (right <= left) throw Error('指定镜头与返修时间不重合')
      const amount = sec((right - left) * c.speed)
      const pick = fresh(shots, c, amount, opts.shot, usage)
      if (!opts.shot && /近景|特写|远景|中景|人物|动作|红色|蓝色/.test(brief) && !pick.score)
        warnings.push('缺少完全匹配的视觉证据，已选择其他可用画面 ' + id)
      const start = pick.kind === 'image' ? 0 : pick.start,
        end = sec(start + amount)
      const info = await inspect(ctx, { asset: pick.asset, start, end })
      if (!info.frames) throw Error('替代片段解码失败')
      reviews.push({ id, shot: pick.id, frames: info.frames, samples: info.samples })
      usage.remember({ ...pick, start, end, role: c.role }, 2)
      const ref = media(folder, pick.path)
      const partial = (a, b) => {
        const x = sec(c.reverse ? c.end - (b - at) * c.speed : c.start + (a - at) * c.speed)
        const y = sec(c.reverse ? c.end - (a - at) * c.speed : c.start + (b - at) * c.speed)
        return rewrite(text, node, { id: newId(seen), at: a, src: c.src + '#t=' + x + ',' + y })
      }
      const pieces = []
      if (left > at) pieces.push(partial(at, left))
      pieces.push(
        rewrite(text, node, {
          ...changes,
          src: ref + '#t=' + sec(start) + ',' + end,
          at: left === at ? undefined : left,
        }),
      )
      if (right < out) pieces.push(partial(right, out))
      result = pieces.join('\n  ')
      if (items.some((i) => i.lane === 'captions' && i.at < right && i.at + i.duration > left))
        warnings.push('已保留该段现有字幕，请复核与新画面的对应关系')
    } else result = rewrite(text, node, changes)
    const { startOffset: from, endOffset: to } = node.sourceCodeLocation
    if (result !== text.slice(from, to)) {
      edits.push({ from, to, insert: result })
      changed.push(id)
    }
  }
  if (!hasTitle && (request.poster || request.title !== undefined)) {
    if (items.some((i) => i.id === 'title') || request.id || request.at !== undefined)
      throw Error('选中范围未找到可修改的标题')
    if (body.childNodes.some((n) => attr(n, 'id') === 'titles' && has(n, 'locked')))
      throw Error('标题轨已锁定')
    const label = request.title || state.title || state.cues?.[0]?.text
    if (!label) throw Error('没有可用的标题文字，原工程保持不变')
    const { card } = await import('./compose.mjs')
    const at = body.sourceCodeLocation?.startTag?.endOffset
    if (!card || !at) throw Error('当前工程没有可安全编辑的标题层')
    const page = 'title-' + randomUUID().slice(0, 8) + '.html'
    const length = sec(Math.min(2.8, state.duration))
    writeFileSync(join(folder, page), card(label, { poster: request.poster, length }), { flag: 'wx' })
    const lane =
      seen.has('titles') || body.childNodes.some((n) => attr(n, 'id') === 'titles')
        ? 'newTitles'
        : 'titles'
    const insert =
      '\n<section id="' +
      lane +
      '"><iframe id="title" src="' +
      page +
      '#t=0,' +
      length +
      '"></iframe></section>'
    edits.push({ from: at, to: at, insert })
    changed.push('title')
  }
  if (!edits.length) throw Error(warnings.join('；') || '没有发生修改，请指定镜头、标题或需要调整的声音')
  const proposed = apply(text, edits)
  const next = timeline(folder, state, proposed, shots).state
  if (Math.abs(next.duration - state.duration) > 0.001) throw Error('局部返修意外改变片长，已取消写入')
  checkEvidence(next)
  replaceFile(folder, proposed, state.signature)
  try {
    of(folder, 'film', 'look', '--check')
    unchanged(folder, next.signature)
  } catch (e) {
    if (hash(read(folder)) === next.signature) replaceFile(folder, text, next.signature)
    throw e
  }
  if (changed.includes('title') && request.title !== undefined) next.title = request.title
  next.warnings = unique([...warnings, ...next.warnings])
  next.revision = { snapshot, history, brief, changed, reviews }
  return next
}

export async function revise(ctx, film, brief, opts = {}) {
  const folder = stage(ctx, film)
  read(folder)
  // Direct module callers may operate outside the project job queue. Release automatically on process exit.
  const lock = new DatabaseSync(join(ctx.cache, 'revise-' + safeId(film.id) + '.sqlite'))
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE')
    } catch {
      throw Error('本片正在返修，请等待当前任务结束')
    }
    return await reviseLocked(ctx, film, brief, opts, folder)
  } finally {
    lock.close()
  }
}
