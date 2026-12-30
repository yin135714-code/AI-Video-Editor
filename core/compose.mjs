import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { dir, write, of, safeId } from './env.mjs'
import { document, media, esc, sec } from './film.mjs'
import { dimensions, intent } from './intent.mjs'
import { candidates, inspect, verify } from './library.mjs'
import { beats } from './speech.mjs'
import { plan } from './planner.mjs'

const section = (id, children) =>
  children.length ? '<section id="' + id + '">\n  ' + children.join('\n  ') + '\n</section>' : ''
const attr = (k, v) => ' ' + k + '="' + esc(v) + '"'
const clip = (tag, id, src, start, end, at, extra = '') =>
  '<' +
  tag +
  attr('id', id) +
  attr('src', src + '#t=' + sec(start) + ',' + sec(end)) +
  attr('at', sec(at)) +
  extra +
  '>' +
  (tag === 'img' ? '' : '</' + tag + '>')
const override = (o) => attr('overrides', JSON.stringify([o]))
const unique = (xs) => [...new Set(xs)]
const split = (text) =>
  (text || '')
    .split(/[\n。！？!?]+/)
    .flatMap(
      (t) =>
        t
          .trim()
          .replace(/^#+\s*/, '')
          .match(/.{1,24}/gu) || [],
    )
    .filter(Boolean)
function scriptCues(text, duration) {
  const parts = split(text),
    weight = parts.reduce((n, c) => n + c.length + 4, 0)
  let t = 0
  return parts.map((text) => {
    const start = t
    t += ((text.length + 4) / weight) * duration
    return { start, end: t, text }
  })
}
function selectedAudio(rows, kind, duration, idx, fast) {
  const audio = rows.filter((r) => r.role === kind && r.kind === 'audio' && r.end > 0)
  const rank = (a) => Math.min(1, a.end / duration) + (fast ? Number(!!a.rhythmic) * 0.2 : 0)
  audio.sort((a, b) => rank(b) - rank(a))
  const good = audio.filter((a) => rank(a) >= rank(audio[0]) - 0.15)
  return good[idx % good.length]
}
export async function develop(ctx, ids, brief, custom = {}) {
  const opts = intent(brief)
  const quote = custom.quote?.trim()
  if (quote && !custom.person) throw Error('指定原话时请同时指定已确认的发言人')
  if (quote && opts.mute) throw Error('保留指定原话与静音要求冲突')
  if (quote) Object.assign(opts, { original: true, voice: false, low: true })
  let facts
  const rows = candidates(ctx, custom.query || brief.replace(/[“《「"][^”》」"]+[”》」"]/g, ''))
  let shots = rows.filter((s) => s.role === 'footage' && ['video', 'image'].includes(s.kind))
  const scripts = unique(rows.filter((s) => s.role === 'script').map((s) => s.text)).join('\n')
  const ref = rows.find((s) => s.role === 'reference' && s.kind === 'video')
  const voice = opts.voice && selectedAudio(rows, 'voice', opts.duration || 1, 0, false)
  const subs = rows.find(
    (s) => s.role === 'subtitle' && !rows.some((v) => v.kind === 'video' && v.source === 'subtitle'),
  )
  const warnings = []
  if (custom.person) {
    facts = verify(ctx, custom.person, custom.quote).filter(
      (f) => f.visible && (!opts.original || f.speaking),
    )
    if (!facts.length) throw Error('缺少匹配的已确认出镜或发言证据，未据此剪辑')
    shots = shots.flatMap((s) =>
      facts
        .filter((f) => f.asset === s.asset && f.end > s.start && f.start < s.end)
        .map((f) => ({
          ...s,
          start: Math.max(s.start, f.start),
          end: Math.min(s.end, f.end),
          score: 1,
        })),
    )
  }
  if (custom.picks?.length) {
    const picks = custom.picks.map((id) => shots.find((s) => s.id === id))
    if (picks.includes(undefined)) throw Error('指定的镜头不在本次素材内')
    shots = picks.map((s) => ({ ...s, score: 1 }))
  }
  if (!shots.length && !scripts && !voice?.quote && !subs?.cues.length)
    throw Error('当前素材中没有可读画面或可排版的文字')
  const suitable = shots.filter(
    (s) =>
      s.kind === 'image' ||
      (s.bright > 9 && s.bright < 248) ||
      s.motion > 0.02 ||
      s.quote ||
      s.score > 0.5,
  )
  if (suitable.length) shots = suitable
  if (opts.original && shots.some((s) => s.hasAudio)) shots = shots.filter((s) => s.hasAudio)
  const speech = shots.filter((s) => s.quote && s.hasAudio)
  if (ref && opts.pace === 'normal' && ref.cuts?.length)
    opts.pace =
      ref.duration / (ref.cuts.length + 1) < 2
        ? 'fast'
        : ref.duration / (ref.cuts.length + 1) > 4
          ? 'slow'
          : 'normal'
  const available = shots.reduce((n, s) => n + (s.end - s.start), 0)
  const duration = sec(
    opts.duration ||
      voice?.duration ||
      subs?.duration ||
      ref?.duration ||
      (scripts
        ? Math.max(4, scripts.length / 5)
        : speech.length
          ? Math.min(available, Math.max(8, speech.length * 4))
          : Math.min(18, available / Math.max(1, Math.min(ids.length, available / 5)), available)) ||
      6,
  )
  const cues = quote
    ? []
    : voice?.cues?.length
      ? voice.cues
      : subs?.cues?.length
        ? subs.cues
        : scriptCues(scripts, duration)
  const size = dimensions(opts, ref || shots[0])
  const music = opts.music && selectedAudio(rows, 'music', duration, 0, opts.pace === 'fast')
  const rhythm = music ? await beats(ctx, music.path) : []
  const options = { ids, duration, brief, pace: opts.pace, beats: rhythm, cues }
  const ready = quote
    ? (await import('./evidence.mjs')).planQuote(ctx, shots, options, facts, quote, opts.duration)
    : shots.length
      ? plan(ctx, shots, options)
      : {
          films: [{ id: ids[0], duration, clips: [], angle: '文字', structure: '文案' }],
          draftReports: [],
          reports: [],
          recuts: 0,
          warnings: ids.length > 1 ? ['纯文案仅生成一条，避免相同内容重复交付'] : [],
        }
  for (const [i, f] of ready.films.entries()) {
    f.size = size
    f.intent = opts
    f.voice = voice || null
    f.music = (opts.music && selectedAudio(rows, 'music', duration, i, opts.pace === 'fast')) || null
    f.effect =
      (opts.sfx &&
        (opts.pace === 'fast' || /音效|动效|转场/.test(brief)) &&
        selectedAudio(rows, 'effects', 0.2, i, false)) ||
      null
    f.cues = cues
    f.title =
      opts.title ??
      (!opts.clean && (opts.poster || /标题|片头|花字/.test(brief))
        ? (split(scripts)[0] || cues[0]?.text || f.clips.find((c) => c.quote)?.quote || '').slice(0, 22)
        : '')
    f.direction = {
      angle: f.angle,
      structure: f.structure,
      pace: opts.pace,
      ref: ref && { asset: ref.asset, cuts: ref.cuts?.length },
      beats: rhythm.length,
      script: !!scripts,
    }
    if (!opts.mute && voice && voice.duration > duration + 0.1)
      warnings.push(f.id + ' 配音超出目标时长，需核对末句')
    if (!f.cues.length)
      f.cues = f.clips.flatMap((c) =>
        (c.cues || []).map((x) => ({
          start: x.start - c.start + c.at,
          end: x.end - c.start + c.at,
          text: x.text,
        })),
      )
    if (f.clips.some((c) => !c.hasAudio) && opts.original) warnings.push(f.id + ' 部分画面没有原声轨')
  }
  ready.warnings.push(...warnings)
  return ready
}

export function card(text, { caption = false, poster = false, full = false, length, variant = 0 }) {
  const count = [...text].length
  const unit = caption
    ? Math.min(5.4, 128 / Math.max(count, 1))
    : Math.min(poster ? 15 : 11, 145 / Math.max(1, Math.min(count, 14)))
  const fitted = caption ? unit : Math.min(unit, 74 / (Math.ceil(count / (poster ? 2 : 1)) + 0.92))
  const accent = ['#defa5f', '#79eef4', '#ffc080'][variant % 3]
  const body = full ? 'background:#11192b;' : ''
  const css =
    '*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;' +
    body +
    '}body{font-family:"PingFang SC","Helvetica Neue",sans-serif;display:flex;flex-direction:column;align-items:' +
    (caption || full ? 'center' : 'flex-start') +
    ';justify-content:' +
    (full || poster ? 'center' : 'flex-end') +
    ';padding:' +
    (caption ? '0 5vw 7vh' : '8vmin 7vw') +
    '}main{max-width:100%;color:#fafafa;will-change:opacity,transform}h1{letter-spacing:.01em;line-height:1.23;font-size:' +
    Math.max(3.8, fitted) +
    'vmin;text-wrap:balance;font-weight:800;overflow-wrap:anywhere;margin:0;padding:' +
    (caption
      ? '.22em .56em;background:rgba(9,12,21,.79);border-radius:.18em;text-align:center'
      : '.28em .45em;background:' +
        (poster ? accent : 'rgba(14,20,32,.94)') +
        ';color:' +
        (poster ? '#0b1322' : '#fff')) +
    '}i{display:block;width:34%;height:1.05vmin;background:' +
    accent +
    ';transform-origin:left}'
  return (
    '<!doctype html><meta charset="utf-8"><style>' +
    css +
    '</style><main>' +
    (caption ? '' : '<i></i>') +
    '<h1>' +
    esc(text) +
    '</h1></main><script>const m=document.querySelector("main"),bar=m.querySelector("i");window.film={frame(t){const p=Math.min(1,t/' +
    Math.min(length * 0.24, caption ? 0.12 : 0.4) +
    '),k=1-(1-p)**3;m.style.opacity=String(Math.min(1,k*1.4,Math.max(0,(' +
    length +
    '-t)/' +
    Math.min(length * 0.15, 0.15) +
    ')));m.style.transform="translateY("+((1-k)*' +
    (caption ? 1 : 5) +
    ')+"vmin)";if(bar)bar.style.transform="scaleX("+k+")"}}</script>'
  )
}
function sound(folder, source, length, id, at, gain, duck) {
  const d = sec(Math.min(source.end, length))
  const fade = id.startsWith('music')
    ? [Math.min(0.22, d * 0.15), Math.min(0.72, d * 0.25)]
    : [0.01, Math.min(0.05, d * 0.2)]
  return clip(
    'audio',
    id,
    media(folder, source.path),
    0,
    d,
    at,
    attr('volume', gain) + override({ fade, ...(duck ? { audio: { duck: 12 } } : {}) }),
  )
}
export async function compose(ctx, film) {
  const folder = dir(join(ctx.projects, safeId(film.id))),
    html = join(folder, 'film.html')
  if (existsSync(html)) throw Error('已有工程，需读取最新时间线后修改')
  const { intent: o, duration: d } = film,
    variant = Number(film.id.replace(/\D/g, '')) || 0
  const titles = [],
    caps = [],
    videos = [],
    effects = [],
    music = [],
    voice = [],
    reviews = []
  let titleEnd = 0
  if (film.title && film.clips.length) {
    titleEnd = sec(
      Math.min(
        2.8,
        d * 0.6,
        Math.max(1.6, film.title.length / 5),
        film.cues[0]?.text === film.title ? film.cues[0].end : d,
      ),
    )
    write(join(folder, 'title.html'), card(film.title, { poster: o.poster, length: titleEnd, variant }))
    titles.push(clip('iframe', 'title', 'title.html', 0, titleEnd, 0))
  }
  for (const c of film.clips) {
    const detail = await inspect(ctx, c)
    reviews.push({
      clipId: c.clipId,
      frames: detail.frames,
      samples: detail.samples,
      peak: detail.peak,
      reused: detail.reused,
      warnings: detail.warnings,
    })
    if (!detail.frames) throw Error('镜头解码失败 ' + c.clipId)
    c.src = media(folder, c.path)
    c.volume = o.mute ? 0 : film.voice && !o.original ? 0.12 : 1
    const style = 'object-fit: cover;' + (o.tint ? ' filter: ' + o.tint + ';' : '')
    videos.push(
      clip(
        c.kind === 'image' ? 'img' : 'video',
        c.clipId,
        c.src,
        c.start,
        c.end,
        c.at,
        attr('style', style) + (c.kind === 'video' ? attr('volume', c.volume) : ''),
      ),
    )
  }
  let last = 0
  for (const [i, line] of film.cues.entries()) {
    if (!o.caption && film.clips.length) break
    const start = sec(Math.max(0, line.start, last)),
      end = sec(Math.min(d, line.end))
    if (end - start < 0.05 || !line.text) continue
    if (film.title === line.text && start < titleEnd) continue
    const file = 'caption-' + (i + 1) + '.html',
      full = !film.clips.length
    write(
      join(folder, file),
      card(line.text, {
        caption: !full && !o.poster,
        poster: o.poster,
        full,
        length: sec(end - start),
        variant,
      }),
    )
    caps.push(
      clip(
        'iframe',
        'cap' + (i + 1),
        file,
        0,
        end - start,
        start,
        film.title && start < titleEnd
          ? attr('style', 'top: -' + Math.round(film.size[1] * 0.32) + 'px;')
          : '',
      ),
    )
    last = end
  }
  if (film.voice) voice.push(sound(folder, film.voice, d, 'voice1', 0, 1, false))
  if (film.music) {
    let at = 0
    while (d - at > 0.01) {
      const len = Math.min(film.music.end, d - at)
      if (len < 0.01) break
      music.push(
        sound(
          folder,
          film.music,
          len,
          'music' + (music.length + 1),
          at,
          o.low ? 0.11 : film.voice ? 0.18 : 0.31,
          !!film.voice || film.clips.some((c) => c.hasAudio),
        ),
      )
      at = sec(at + len)
    }
  }
  if (film.effect) {
    const at = film.clips.find((c) => c.role === 'core')?.at || film.clips[1]?.at || 0
    effects.push(sound(folder, film.effect, d - at, 'effect1', at, 0.32, false))
  }
  const tracks = Object.entries({ titles, captions: caps, picture: videos, voice, music, effects })
    .map(([k, v]) => section(k, v))
    .filter(Boolean)
  if (!videos.length && !caps.length) throw Error('没有可绘制的画面')
  write(join(folder, 'review.json'), reviews)
  write(join(folder, 'captions.json'), film.cues)
  write(join(folder, 'edit.json'), film)
  write(html, document(...film.size, tracks))
  of(folder, 'film', 'look', '--check')
  return reviews
}
