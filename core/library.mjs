// All coordinates in this module are seconds in the original, untrimmed media.
import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { basename, dirname, extname, join, parse, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'

const VERSION = 4
const TYPES = {
  video: 'mp4 mov m4v webm mpg mpeg mkv mts m2ts ts avi 3gp mxf flv',
  image: 'jpg jpeg webp png avif heic bmp tiff tif gif',
  audio: 'mp3 aac m4a wav aif aiff opus ogg flac caf wma',
  text: 'txt md markdown',
  subtitle: 'srt vtt ass ssa',
}
const kinds = new Map(
  Object.entries(TYPES).flatMap(([type, list]) => list.split(' ').map((ext) => ['.' + ext, type])),
)
const dbq = (ctx, sql) => ctx.db.prepare(sql)
const clip = (x) => Math.max(0, Math.min(1, x))
const rnd = (val) => Number(val.toFixed(4))
const uniq = (xs) => [...new Set(xs.filter(Boolean))]
let script
export function normalize(text) {
  const clean = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, '')
  if (!/[\u3400-\u9fff]/.test(clean)) return clean
  if (!script) {
    const { t2s } = JSON.parse(
      readFileSync(new URL('./zh-script.json', import.meta.resolve('openfilm/kernel/speech')), 'utf8'),
    )
    script = new Map(t2s.match(/../gu).map((x) => [...x]))
  }
  return [...clean].map((c) => script.get(c) || c).join('')
}
const visual = (kind) => ['video', 'image'].includes(kind)
const overlap = (a, b) => a.start < b.end && b.start < a.end
const stem = (p) => join(dirname(p), parse(p).name).normalize('NFC').toLowerCase()
const hash = (v) => createHash('sha256').update(v).digest('hex')
const stamp = (st) => [st.size, st.mtimeNs, st.ctimeNs, st.dev, st.ino].join('/')

export function initLibrary({ db }) {
  db.exec(
    [
      'CREATE TABLE IF NOT EXISTS lib_assets(asset TEXT PRIMARY KEY, version INTEGER, meta TEXT)',
      'CREATE TABLE IF NOT EXISTS lib_files(path TEXT PRIMARY KEY, stamp TEXT, asset TEXT, folder TEXT, rel TEXT, role TEXT, batch TEXT)',
      'CREATE INDEX IF NOT EXISTS lib_batch ON lib_files(batch,asset)',
      'CREATE TABLE IF NOT EXISTS lib_state(k TEXT PRIMARY KEY, v TEXT)',
      'CREATE TABLE IF NOT EXISTS lib_shots(id TEXT PRIMARY KEY, asset TEXT, start REAL, end REAL, info TEXT)',
      'CREATE INDEX IF NOT EXISTS lib_range ON lib_shots(asset,start,end)',
      'CREATE TABLE IF NOT EXISTS lib_inspections(asset TEXT,start REAL,end REAL,version INTEGER,info TEXT,PRIMARY KEY(asset,start,end,version))',
      'CREATE TABLE IF NOT EXISTS lib_proofs(asset TEXT,start REAL,end REAL,person TEXT,visible INTEGER,speaking INTEGER,quote TEXT,basis TEXT,created TEXT,PRIMARY KEY(asset,start,end,person))',
      'CREATE TABLE IF NOT EXISTS lib_transcripts(asset TEXT,model TEXT,cues TEXT,PRIMARY KEY(asset,model))',
    ].join(';\n'),
  )
}

function run(command, args, options = {}) {
  const out = spawnSync(command, args.map(String), {
    maxBuffer: 48 * 1024 ** 2,
    timeout: 180000,
    ...options,
  })
  if (out.error) throw out.error
  if (out.status !== 0)
    throw new Error(command + ' ' + (out.stderr?.toString().slice(-700) || out.signal))
  return out.stdout
}
const ff = (args) =>
  run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', ...args])
async function fingerprint(path) {
  const sha = createHash('sha256')
  for await (const bytes of createReadStream(path)) sha.update(bytes)
  return sha.digest('hex')
}

function* walk(folder, excluded) {
  for (const f of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (f.name.startsWith('.') || f.isSymbolicLink()) continue
    const path = join(folder, f.name)
    if (excluded.has(path)) continue
    if (f.isDirectory()) yield* walk(path, excluded)
    if (f.isFile() && kinds.has(extname(path).toLowerCase())) yield path
  }
}
function roleOf(path, kind, ref, meta) {
  if (ref || /参考片|参考视频|reference/i.test(path)) return 'reference'
  if (kind === 'text') return 'script'
  if (kind === 'subtitle') return 'subtitle'
  if (kind !== 'audio') return 'footage'
  if (/音效|sfx|effects|foley/i.test(path)) return 'effects'
  if (/配音|解说|旁白|录音|voice|narration/i.test(path) || meta.spoken) return 'voice'
  if (/配乐|伴奏|音乐|bgm|music/i.test(path)) return 'music'
  // No speech recognition or explicit label: keep an ambiguous recording out of the music bed.
  return meta.channels > 1 && meta.rhythmic && !meta.gaps ? 'music' : 'voice'
}

function seconds(t) {
  return t
    .trim()
    .replace(',', '.')
    .split(':')
    .reduce((v, part) => v * 60 + Number(part), 0)
}
function parseSubtitles(text) {
  const cues = []
  for (const m of text.matchAll(/([0-9:.,]+)\s*-->\s*([0-9:.,]+)[^\n]*\n([\s\S]*?)(?=\n\s*\n|$)/g))
    cues.push({ start: seconds(m[1]), end: seconds(m[2]), text: m[3].replace(/<[^>]*>/g, '').trim() })
  for (const line of text.split('\n')) {
    if (!/^Dialogue:/i.test(line)) continue
    const fields = line.split(',')
    cues.push({
      start: seconds(fields[1]),
      end: seconds(fields[2]),
      text: fields
        .slice(9)
        .join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, ' '),
    })
  }
  return cues.filter((c) => c.end > c.start && c.text)
}
function probe(path, kind) {
  if (kind === 'text' || kind === 'subtitle') {
    if (statSync(path).size > 8 * 1024 * 1024) throw new Error('文案或字幕超过 8 MiB')
    const text = readFileSync(path, 'utf8').replace(/\r\n?/g, '\n').trim()
    const cues = kind === 'subtitle' ? parseSubtitles(text) : []
    return {
      kind,
      text,
      cues,
      duration: Math.max(0, ...cues.map((c) => c.end)),
      width: 0,
      height: 0,
      fps: 0,
      hasAudio: false,
    }
  }
  const { streams, format } = JSON.parse(
    run('ffprobe', [
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-of',
      'json',
      '-show_streams',
      '-show_format',
      path,
    ]),
  )
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  if (!video && !audio) throw new Error('没有可读的音视频流')
  if (!video) kind = 'audio'
  const duration =
    kind === 'image' ? 5 : Number(video?.duration) || Number(format.duration) || Number(audio?.duration)
  if (!(duration > 0 && isFinite(duration))) throw new Error('时长不可用')
  let { width = 0, height = 0 } = video ?? {}
  const rot =
    video?.side_data_list?.find((s) => s.rotation != null)?.rotation ?? video?.tags?.rotate ?? 0
  if (Math.abs(Number(rot)) % 180 === 90) [width, height] = [height, width]
  const [n, d] = (video?.avg_frame_rate ?? '0/1').split('/').map(Number)
  return {
    kind,
    duration,
    width,
    height,
    fps: d ? n / d : 0,
    hasAudio: Boolean(audio),
    channels: audio?.channels ?? 0,
  }
}

async function nativeCuts(path, duration) {
  const { sceneCuts } = await import('openfilm/kernel/server/derived')
  return sceneCuts(dirname(path), basename(path), 0, duration)
}
function ranges(cuts, duration) {
  const edges = [0]
  for (const x of [...cuts].sort((a, b) => a - b)) {
    if (x - edges.at(-1) >= 0.18 && x <= duration - 0.18) edges.push(x)
  }
  edges.push(duration)
  const shots = []
  for (let i = 1; i < edges.length; i++) {
    const sceneIn = edges[i - 1],
      sceneOut = edges[i]
    // Subdivide long takes so unrelated actions in one file stay independently searchable.
    const count = Math.ceil((sceneOut - sceneIn) / 6)
    const step = (sceneOut - sceneIn) / count
    for (let j = 0; j < count; j++)
      shots.push({ sceneIn, sceneOut, start: sceneIn + j * step, end: sceneIn + (j + 1) * step })
  }
  return shots
}

function vision(ctx, frames, warnings) {
  if (process.platform !== 'darwin' || !ctx.root || !frames.length) return []
  try {
    const source = join(ctx.root, 'scripts', 'Vision.swift')
    const tools = join(ctx.home ?? ctx.cache, 'Cache', 'tools')
    mkdirSync(tools, { recursive: true })
    const binary = join(tools, 'vision-' + hash(readFileSync(source)).slice(0, 12) + '-' + process.arch)
    if (!existsSync(binary))
      run('swiftc', ['-module-cache-path', join(tools, 'swift'), source, '-o', binary], {
        timeout: 300000,
      })
    const results = JSON.parse(run(binary, [], { input: JSON.stringify(frames) }))
    const bad = results.find((r) => r.error)
    if (bad) warnings.push('部分 Vision 推断失败 ' + bad.error)
    return results
  } catch (err) {
    warnings.push('Vision 不可用，保留图像和运动特征 ' + err.message)
    return []
  }
}

const W = 48,
  H = 27,
  stride = W * H * 3
function decode(path, start, length, fine, still) {
  const trim = still ? ['-i', path, '-frames:v', '1'] : ['-ss', start, '-t', length, '-i', path]
  const vf = (!fine && !still && length >= 0.5 ? 'fps=fps=5:round=up,' : '') + 'scale=48:27:flags=area'
  return ff([
    ...trim,
    '-an',
    '-vf',
    vf,
    '-pix_fmt',
    'rgb24',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-',
  ])
}
function hue(r, g, b) {
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min
  if (max < 32) return '黑色'
  if (delta < 25) return min > 205 ? '白色' : '灰色'
  const a = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta
  const angle = (a * 60 + 360) % 360
  return angle < 15 || angle >= 342
    ? '红色'
    : angle < 45
      ? '橙色'
      : angle < 70
        ? '黄色'
        : angle < 163
          ? '绿色'
          : angle < 193
            ? '青色'
            : angle < 256
              ? '蓝色'
              : angle < 289
                ? '紫色'
                : '粉色'
}

// Perceptual difference signature and a coarse colour profile. Colour prevents flat frames colliding.
function picture(buf) {
  const pixels = W * H,
    colors = new Map()
  let total = 0,
    energy = 0,
    edge = 0,
    r = 0,
    g = 0,
    b = 0,
    weight = 0,
    cx = 0,
    cy = 0
  const gray = new Float32Array(pixels)
  const bg = [0, 1, 2].map(
    (c) => (buf[c] + buf[(W - 1) * 3 + c] + buf[(pixels - W) * 3 + c] + buf[(pixels - 1) * 3 + c]) / 4,
  )
  for (let p = 0; p < pixels; p++) {
    const k = p * 3,
      x = p % W,
      y = Math.floor(p / W),
      v = buf[k] * 0.299 + buf[k + 1] * 0.587 + buf[k + 2] * 0.114
    gray[p] = v
    total += v
    energy += v * v
    if (x > 0) edge += Math.abs(v - gray[p - 1])
    if (y > 0) edge += Math.abs(v - gray[p - W])
    r += buf[k]
    g += buf[k + 1]
    b += buf[k + 2]
    const color = hue(buf[k], buf[k + 1], buf[k + 2])
    colors.set(color, (colors.get(color) || 0) + 1)
    const w = Math.max(
      0,
      Math.abs(buf[k] - bg[0]) + Math.abs(buf[k + 1] - bg[1]) + Math.abs(buf[k + 2] - bg[2]) - 85,
    )
    weight += w
    cx += x * w
    cy += y * w
  }
  let bits = 0n
  for (let y = 1; y < H - 2; y += 3)
    for (let x = 1; x < 41; x += 5) {
      const k = y * W + x
      bits = (bits << 1n) | BigInt(gray[k] > gray[k + 5] + 4)
    }
  const palette = [...colors.entries()]
    .sort((a, b) => b[1] - a[1])
    .filter(([, n]) => n / pixels > 0.1)
    .map(([name]) => name)
  const mean = total / pixels
  return {
    bright: rnd(mean),
    contrast: rnd(Math.sqrt(Math.max(0, energy / pixels - mean * mean))),
    detail: rnd(edge / (2 * pixels)),
    palette,
    bits: bits.toString(16).padStart(16, '0'),
    rgb: [r, g, b].map((x) => Math.round(x / pixels)),
    xy: weight > 2000 ? [cx / weight / W, cy / weight / H] : null,
  }
}

function movement(buf, start, end) {
  const n = Math.floor(buf.length / stride)
  if (!n) throw new Error('该时间段没有解码出视频帧')
  let sum = 0,
    max = 0,
    peakAt = start,
    left = 0,
    right = 0,
    active = 0
  const middle = picture(buf.subarray(Math.floor(n / 2) * stride))
  const points = []
  for (let i = 0; i < n; i++) {
    if (i % Math.max(1, Math.floor(n / 12)) === 0 || i === n - 1) {
      const p = picture(buf.subarray(i * stride)).xy
      if (p) points.push(p)
    }
    if (!i) continue
    let distance = 0
    const off = i * stride
    for (let k = off; k < off + stride; k += 3)
      distance +=
        Math.abs(buf[k] - buf[k - stride]) +
        Math.abs(buf[k + 1] - buf[k + 1 - stride]) +
        Math.abs(buf[k + 2] - buf[k + 2 - stride])
    const delta = distance / (stride * 255)
    if (delta > 0.003) active++
    if (delta > max) {
      max = delta
      peakAt = start + ((end - start) * i) / n
    }
    if (i <= 2) left = Math.max(left, delta)
    if (i >= n - 2) right = Math.max(right, delta)
    sum += delta
  }
  const tags = []
  if (points.length > 2) {
    for (const [axis, positive, negative] of [
      [0, '向右移动', '向左移动'],
      [1, '向下移动', '向上移动'],
    ]) {
      const diff = points.at(-1)[axis] - points[0][axis]
      const travel = points.slice(1).reduce((v, p, i) => v + Math.abs(p[axis] - points[i][axis]), 0)
      if (Math.abs(diff) > 0.1 && Math.abs(diff) > 0.6 * travel)
        tags.push(diff > 0 ? positive : negative)
    }
  }
  const motion = rnd(clip((sum / Math.max(1, n - 1)) * 10))
  if (n > 2) tags.push(motion < 0.01 && !tags.length ? '静止' : motion > 0.4 ? '快速运动' : '运动')
  return {
    frames: n,
    active,
    motion,
    peakAt: rnd(peakAt),
    peak: rnd(max),
    inMotion: rnd(left),
    outMotion: rnd(right),
    tags,
    middle,
  }
}

function sound(path, start, length) {
  const bytes = ff([
    '-ss',
    start,
    '-t',
    length,
    '-i',
    path,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '8000',
    '-f',
    's16le',
    '-',
  ])
  const envelope = [],
    silences = []
  let peak = 0,
    pause = 0,
    total = 0
  for (let begin = 0; begin < bytes.length; begin += 1600) {
    const to = Math.min(bytes.length, begin + 1600)
    let energy = 0
    for (let i = begin; i < to; i += 2) {
      const s = bytes.readInt16LE(i) / 32768
      peak = Math.max(peak, Math.abs(s))
      energy += s * s
    }
    total += energy
    const rms = Math.sqrt((energy * 2) / (to - begin))
    envelope.push(rnd(rms))
    if (rms < 0.009) pause++
    if (rms >= 0.009 || to === bytes.length) {
      const b = begin / 16000 + (rms < 0.009 ? (to - begin) / 16000 : 0)
      if (pause >= 3)
        silences.push({ start: rnd(start + Math.max(0, b - pause * 0.1)), end: rnd(start + b) })
      pause = 0
    }
  }
  const accents = envelope.flatMap((v, i) =>
    v > 0.03 && v > 1.5 * envelope[i - 1] && v >= envelope[i + 1] ? [rnd(start + 0.1 * i)] : [],
  )
  return {
    samples: bytes.length / 2,
    peak: rnd(peak),
    rms: rnd(Math.sqrt(total / Math.max(1, bytes.length / 2))),
    silences,
    accents,
  }
}

function distance(a, b) {
  if (a.rgb.some((v, i) => Math.abs(v - b.rgb[i]) > 24)) return Infinity
  let xor = BigInt('0x' + a.bits) ^ BigInt('0x' + b.bits),
    count = 0
  while (xor) {
    xor &= xor - 1n
    count++
  }
  return count
}

function grouping(ctx) {
  // Partition the search by average RGB before comparing binary descriptors.
  const bins = new Map()
  const add = (feature, group) => {
    const key = feature.rgb.map((v) => v >> 5).join()
    if (!bins.has(key)) bins.set(key, [])
    bins.get(key).push({ feature, group })
  }
  for (const r of dbq(
    ctx,
    "SELECT json_extract(info,'$.feature') AS f, json_extract(info,'$.group') AS g FROM lib_shots WHERE json_type(info,'$.feature')='object'",
  ).iterate())
    add(JSON.parse(r.f), r.g)
  return (f) => {
    const [x, y, z] = f.rgb.map((v) => v >> 5)
    for (let a = x - 1; a <= x + 1; a++)
      for (let b = y - 1; b <= y + 1; b++)
        for (let c = z - 1; c <= z + 1; c++) {
          const match = bins.get([a, b, c].join())?.find((r) => distance(f, r.feature) <= 5)
          if (match) return match.group
        }
    const group = 'visual-' + hash(JSON.stringify(f)).slice(0, 16)
    add(f, group)
    return group
  }
}
function thumbPath(ctx, path, meta, range, id) {
  const { start, end } = range
  const tmp = join(ctx.cache, 'thumbs', String(VERSION))
  mkdirSync(tmp, { recursive: true })
  const thumb = join(tmp, id + '.jpg')
  const middle =
    meta.kind === 'image' ? 0 : Math.max(start, Math.min((start + end) / 2, end - 1 / (meta.fps || 25)))
  if (!existsSync(thumb))
    ff([
      '-ss',
      middle,
      '-i',
      path,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:640:force_original_aspect_ratio=decrease',
      '-update',
      '1',
      '-n',
      thumb,
    ])
  if (!existsSync(thumb)) throw Error('该片段没有可用缩略图')
  return thumb
}
function analyzePicture(ctx, path, meta, range, id, groupFor) {
  const { start, end } = range
  const still = meta.kind === 'image'
  const thumb = thumbPath(ctx, path, meta, range, id)
  const frames = decode(path, start, end - start, false, still)
  const analysis = movement(frames, start, end)
  const { bright, contrast, detail, palette, bits, rgb } = analysis.middle
  const quality = rnd(
    0.4 * clip(contrast / 54) +
      0.3 * clip(detail / 13) +
      0.3 * clip((128 - Math.abs(bright - 128)) / 80),
  )
  const feature = { bits, rgb }
  const tags = [
    ...palette,
    ...analysis.tags,
    bright < 38 ? '偏暗' : bright > 222 ? '高亮' : '',
    detail > 16 ? '细节丰富' : '',
  ]
  return {
    thumb,
    quality,
    feature,
    group: groupFor(feature),
    tags: uniq(tags),
    motion: analysis.motion,
    peakAt: analysis.peakAt,
    bright,
    contrast,
    detail,
  }
}

async function analyze(ctx, path, asset, kind, opts, stats, groups) {
  const meta = probe(path, kind)
  const cuts =
    meta.kind === 'video'
      ? opts.scenes
        ? await opts.scenes(path)
        : await nativeCuts(path, meta.duration)
      : []
  meta.cuts = cuts
  if (meta.hasAudio) {
    const profile = sound(path, 0, Math.min(30, meta.duration))
    meta.gaps = profile.silences.length
    meta.rhythmic = profile.accents.length > Math.min(30, meta.duration) * 1.2
    meta.rms = profile.rms
    meta.accents = profile.accents
    meta.silences = profile.silences
  }
  const windows = visual(meta.kind) ? ranges(cuts, meta.duration) : [{ start: 0, end: meta.duration }]
  const sections = []
  for (let i = 0; i < windows.length; i += 16) {
    const rows = windows.slice(i, i + 16).map((r) => {
      const id = 's-' + hash([asset, r.start, r.end].join('/')).slice(0, 20)
      const info = visual(meta.kind)
        ? analyzePicture(ctx, path, meta, r, id, groups())
        : { group: 'source-' + asset, quality: 1, tags: [], motion: 0 }
      return { ...r, id, ...info }
    })
    const frames = rows.map((r) => r.thumb).filter(Boolean)
    const labels = opts.vision === false ? [] : vision(ctx, frames, stats.warnings)
    if (frames.length && labels.length === frames.length && !labels.some((l) => l.error))
      meta.vision = true
    for (const [j, r] of rows.entries()) {
      const item = labels[j] ?? {}
      // A featureless swatch can elicit confident scene labels. Keep only its measured colour.
      if (r.detail < 0.5 && r.contrast < 2) {
        item.labels = []
        item.cues = []
        item.confidence = []
      }
      r.labels = (item.labels ?? []).map((label, k) => ({ label, confidence: rnd(item.confidence[k]) }))
      r.tags = uniq([...r.tags, ...(item.cues || []), ...(item.labels || [])])
      r.ocr = item.ocr ?? ''
      r.description = meta.text ?? r.tags.join(' · ')
      sections.push(r)
    }
  }
  if (visual(meta.kind)) meta.visionRequested = opts.vision !== false
  ctx.db.exec('SAVEPOINT save_asset')
  try {
    dbq(ctx, 'INSERT OR REPLACE INTO lib_assets VALUES(?,?,?)').run(asset, VERSION, JSON.stringify(meta))
    dbq(ctx, 'DELETE FROM lib_shots WHERE asset=?').run(asset)
    const save = dbq(ctx, 'INSERT INTO lib_shots VALUES(?,?,?,?,?)')
    for (const section of sections)
      save.run(section.id, asset, section.start, section.end, JSON.stringify(section))
    ctx.db.exec('RELEASE save_asset')
  } catch (e) {
    ctx.db.exec('ROLLBACK TO save_asset; RELEASE save_asset')
    throw e
  }
  return meta
}

const active = "batch=(SELECT v FROM lib_state WHERE k='current')"
export async function scan(ctx, folder, opts = {}) {
  initLibrary(ctx)
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('请指定素材子目录')
  folder = realpathSync(resolve(folder.replace(/^~\//, homedir() + '/')))
  if (
    ['/', '/Volumes', homedir(), ctx.root, ctx.home].includes(folder) ||
    /^\/Volumes\/[^/]+$/.test(folder)
  )
    throw new Error('请指定具体素材子目录，避免扫描整个用户目录或磁盘')
  const stats = {
    added: 0,
    changed: 0,
    reused: 0,
    relinked: 0,
    transcribed: 0,
    shots: 0,
    errors: [],
    warnings: [],
  }
  const excluded = new Set([ctx.root, ctx.home, ctx.cache].filter(Boolean))
  const batch = randomUUID()
  const started = performance.now()
  const model = String(opts.model ?? 'whisper')
  let groups
  const pending = []
  for (const path of walk(folder, excluded)) {
    const rel = relative(folder, path)
    try {
      const stat = statSync(path, { bigint: true })
      if (stat.blocks === 0n && stat.size > 65536n) throw new Error('文件不在本地，已跳过云端占位符')
      const key = stamp(stat)
      const previous = dbq(ctx, 'SELECT asset,stamp FROM lib_files WHERE path=?').get(path)
      const asset = previous?.stamp === key ? previous.asset : await fingerprint(path)
      const stored = dbq(ctx, 'SELECT meta FROM lib_assets WHERE asset=? AND version=?').get(
        asset,
        VERSION,
      )
      let meta = stored && JSON.parse(stored.meta)
      if (!meta || (visual(meta.kind) && opts.vision !== false && !meta.visionRequested)) {
        meta = await analyze(
          ctx,
          path,
          asset,
          kinds.get(extname(path).toLowerCase()),
          opts,
          stats,
          () => (groups ??= grouping(ctx)),
        )
        if (previous) stats.changed++
        else stats.added++
      } else {
        if (visual(meta.kind)) {
          const missing = dbq(
            ctx,
            "SELECT id,start,end,json_extract(info,'$.thumb') thumb FROM lib_shots WHERE asset=?",
          )
          for (const r of missing.all(asset))
            if (!existsSync(r.thumb)) {
              const thumb = thumbPath(ctx, path, meta, r, r.id)
              dbq(ctx, "UPDATE lib_shots SET info=json_set(info,'$.thumb',?) WHERE id=?").run(
                thumb,
                r.id,
              )
              stats.restored = (stats.restored ?? 0) + 1
            }
        }
        stats.reused++
        if (previous?.asset !== asset) stats.relinked++
      }
      const ref = [opts.reference].flat().some((p) => p && resolve(folder, p) === path)
      let role = roleOf(rel, meta.kind, ref, meta)
      if (opts.transcribe && meta.hasAudio && role !== 'effects' && role !== 'music') {
        if (!dbq(ctx, 'SELECT 1 FROM lib_transcripts WHERE asset=? AND model=?').get(asset, model)) {
          try {
            const cues = await opts.transcribe(path)
            if (!Array.isArray(cues)) throw new Error('转写未返回时间轴')
            const valid = cues.filter(
              (c) => c.start >= 0 && c.end > c.start && c.start < meta.duration && c.text?.trim(),
            )
            dbq(ctx, 'INSERT OR REPLACE INTO lib_transcripts VALUES(?,?,?)').run(
              asset,
              model,
              JSON.stringify(valid),
            )
            stats.transcribed++
          } catch (e) {
            stats.warnings.push(rel + ' 转写未完成 ' + e.message)
          }
        }
      }
      if (stamp(statSync(path, { bigint: true })) !== key)
        throw new Error('分析期间文件已变化，请重新索引')
      pending.push([path, key, asset, folder, rel, role, batch])
    } catch (e) {
      stats.errors.push({ file: rel, error: e.message })
    }
  }
  // Publish the new source set atomically. An interrupted scan can reuse all completed assets.
  ctx.db.exec('SAVEPOINT publish_files')
  try {
    const save = dbq(ctx, 'INSERT OR REPLACE INTO lib_files VALUES(?,?,?,?,?,?,?)')
    for (const values of pending) save.run(...values)
    dbq(ctx, "INSERT OR REPLACE INTO lib_state VALUES('current',?)").run(batch)
    ctx.db.exec('RELEASE publish_files')
  } catch (e) {
    ctx.db.exec('ROLLBACK TO publish_files; RELEASE publish_files')
    throw e
  }
  stats.shots = dbq(
    ctx,
    'SELECT count(*) n FROM lib_shots WHERE asset IN (SELECT asset FROM lib_files WHERE ' + active + ')',
  ).get().n
  stats.warnings = uniq(stats.warnings)
  return { ...stats, batch, elapsedMs: Math.round(performance.now() - started) }
}

// Keep the image, OCR, literal speech and confirmed identities as independent evidence channels.
const terms = [
  '红色 红色 red',
  '蓝色 蓝色 blue',
  '绿色 绿色 green',
  '白色 白色 white',
  '粉色 粉色 pink',
  '黑色 黑色 black',
  '橙色 橙色 orange',
  '黄色 黄色 yellow',
  '紫色 紫色 purple',
  '青色 青色 cyan',
  '灰色 灰色 gray',
  '向右移动 向右 右移 从左到右 往右',
  '向左移动 向左 左移 从右到左 往左',
  '向上移动 向上 上移 上升',
  '向下移动 向下 下移 下落',
  '快速运动 快速 高速',
  '静止 静态 静止 不动',
  '人物 人物 人脸 人像 出镜 person people face portrait human',
  '举手 举起手 抬手 举手 举臂',
  '近景 近景 特写 closeup',
  '远景 远景 全景',
  '中景 中景',
  '多人 多人 人群 crowd group',
  '汽车 汽车 轿车 车辆 car vehicle automobile',
  '飞机 飞机 airplane aircraft',
  'train 火车 列车',
  'boat 船只 船舶',
  '猫 猫咪 小猫 cat kitten',
  '狗 狗狗 小狗 dog puppy',
  'bird 小鸟 鸟类',
  'horse 马匹 骑马',
  'animal 动物',
  '海边 海边 海洋 大海 海浪 海滩 beach sea ocean surf',
  '山 山脉 山峰 山景 mountain',
  'sky 天空 蓝天',
  '户外 户外 室外 outdoor outdoors',
  '室内 室内 indoor indoors',
  'forest 森林 树林',
  'tree 树木 绿树',
  'flower 鲜花 花朵',
  'grass 草地 草坪',
  'water 水面 河水 湖水',
  'sunset 落日 傍晚 夕阳',
  'night 夜晚 夜景',
  '城市 城市 街道 street city urban',
  'building 建筑 高楼',
  'road 道路 马路 公路',
  'room 房间 房屋',
  '食物 食物 美食 food meal',
  '餐厅 餐厅 餐馆 restaurant',
  'coffee 咖啡',
  'phone 手机 电话',
  '运动 运动 移动',
  'running 跑步 奔跑',
  'walking 走路 行走',
  'bicycle 自行车 骑车',
  'sport 体育 运动员',
  'smile 微笑 笑脸',
  'dance 跳舞 舞蹈',
  'child 儿童 孩子',
  'baby 婴儿 宝宝',
  'music 音乐 乐器',
].map((s) => s.split(' '))
function semantic(query) {
  const q = normalize(query)
  const words = terms.filter((xs) => xs.some((w) => q.includes(w)))
  for (const m of String(query)
    .toLowerCase()
    .matchAll(/[a-z]{3,}/g))
    if (!words.some((xs) => xs.includes(m[0]))) words.push([m[0]])
  return { words, q }
}
function scoreIt(row, { words, q }) {
  if (!q) return { score: 0, match: '' }
  const { tags, description, quote, ocr, people } = row
  const peopleMatched = people.filter((p) => q.includes(normalize(p.person)))
  const voice = /说|发言|讲话|台词|口述|原话|对白|原声/.test(q)
  const requested = q.match(/(?:说了|说过|发言是|原话是|说)(.{2,})/u)?.[1]
  const byName = peopleMatched.some((p) =>
    voice ? p.speaking && (!requested || normalize(p.quote).includes(requested)) : p.visible,
  )
  const media = visual(row.kind)
  const tokens = tags.flatMap((t) => [normalize(t), ...t.toLowerCase().split(/\s+/)])
  const hits = words.filter((xs) => xs.some((t) => tokens.includes(t))).length
  const speech = normalize(quote)
  const onScreen = normalize(ocr)
  const stripped = q.replace(
    /找出|找到|说过|说了|出现|画面|原话|镜头|字幕|对白|片段|帮我|一下|的|有|里|在|说/g,
    '',
  )
  const literal = (t) =>
    !!t &&
    (t.includes(q) || (stripped.length >= 2 && t.includes(stripped)) || (t.length >= 2 && q.includes(t)))
  const img = media && (literal(normalize(description)) || hits)
  const shown = literal(onScreen),
    said = literal(speech)
  if (byName) return { score: 1, match: voice ? 'confirmed-speaker' : 'confirmed-visible' }
  if (peopleMatched.length) return { score: 0, match: '' }
  if (said && voice) return { score: 1, match: 'speech' }
  if (img) return { score: hits ? rnd(hits / words.length) : 1, match: 'picture' }
  if (shown) return { score: /文字|屏幕|写着/.test(q) ? 1 : 0.66, match: 'ocr' }
  if (said) return { score: 0.45, match: 'speech' }
  if (!media && literal(normalize(description))) return { score: 0.25, match: row.kind }
  return { score: 0, match: '' }
}

export function candidates(ctx, query = '') {
  initLibrary(ctx)
  const q = semantic(query)
  const files = dbq(
    ctx,
    'SELECT f.*,a.meta FROM lib_files f JOIN lib_assets a USING(asset) WHERE ' +
      active +
      ' ORDER BY f.path',
  ).all()
  const subs = new Map()
  for (const f of files) {
    f.meta = JSON.parse(f.meta)
    if (f.meta.kind === 'subtitle') subs.set(stem(f.path), f.meta.cues)
  }
  const seen = new Set(),
    rows = []
  for (const { path, rel, asset, role, meta } of files) {
    if (seen.has(asset)) continue
    seen.add(asset)
    const proofs = dbq(ctx, 'SELECT * FROM lib_proofs WHERE asset=?').all(asset)
    const transcript = dbq(
      ctx,
      'SELECT cues FROM lib_transcripts WHERE asset=? ORDER BY rowid DESC LIMIT 1',
    ).get(asset)
    const sidecar = subs.get(stem(path))
    const speech = transcript && JSON.parse(transcript.cues)
    // Container audio can end up to a frame later than the picture. Only bridge rounding gaps.
    const cues = (speech?.length ? speech : (meta.cues ?? sidecar ?? [])).map((c) =>
      meta.kind === 'video' && c.end > meta.duration && c.end <= meta.duration + 0.05
        ? { ...c, end: meta.duration }
        : c,
    )
    const source = speech?.length ? 'whisper' : sidecar || meta.kind === 'subtitle' ? 'subtitle' : ''
    const verified = proofs.map((p) => ({ ...p, quote: validQuote(p.quote, cues, p) ? p.quote : '' }))
    for (const shot of dbq(ctx, 'SELECT info FROM lib_shots WHERE asset=? ORDER BY start').iterate(
      asset,
    )) {
      const info = JSON.parse(shot.info)
      const details = dbq(
        ctx,
        'SELECT info FROM lib_inspections WHERE asset=? AND start<? AND end>? AND version=?',
      )
        .all(asset, info.end, info.start, VERSION)
        .flatMap((d) => JSON.parse(d.info).segments.flatMap((s) => s.evidence ?? []))
        .filter((o) => o.at >= info.start && o.at < info.end)
      if (details.length) {
        info.tags = uniq([
          ...info.tags,
          ...details.flatMap((o) => [...(o.labels ?? []), ...(o.cues ?? [])]),
        ])
        info.ocr = uniq([info.ocr, ...details.map((o) => o.ocr)]).join(' ')
        info.description = info.tags.join(' · ')
      }
      const parts = cues.filter((c) => overlap(c, info))
      const people = verified.filter((c) => overlap(c, info))
      const row = {
        ...meta,
        ...info,
        path,
        asset,
        relative: rel,
        role,
        source,
        cues: parts,
        people,
        quote: parts.map((c) => c.text).join(' '),
      }
      rows.push({ ...row, ...scoreIt(row, q) })
    }
  }
  return query ? rows.sort((a, b) => b.score - a.score || b.quality - a.quality) : rows
}
export function search(ctx, query, limit = 20) {
  return candidates(ctx, query)
    .filter((r) => !query || r.score > 0)
    .slice(0, Math.max(0, limit))
}

function validQuote(quote, cues, range) {
  if (!normalize(quote)) return false
  const lines = cues.filter((c) => c.start >= range.start - 0.05 && c.end <= range.end + 0.05)
  const text = uniq(lines.map((c) => JSON.stringify(c)))
    .map((s) => JSON.parse(s).text)
    .join(' ')
  return normalize(text).includes(normalize(quote))
}
export function confirm(ctx, evidence) {
  initLibrary(ctx)
  const { asset, start, end, visible = false, speaking = false } = evidence
  const person = evidence.person?.trim(),
    basis = evidence.basis?.trim(),
    quote = evidence.quote?.trim() ?? ''
  if (
    !person ||
    !basis ||
    (!visible && !speaking) ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start
  )
    throw new Error('需要人物、时间范围、已确认资料依据与出镜或发言状态')
  const rows = candidates(ctx).filter((r) => r.asset === asset && overlap(r, evidence))
  if (
    !rows.length ||
    end > rows[0].duration + 0.001 ||
    (visible && !visual(rows[0].kind)) ||
    (speaking && !rows[0].hasAudio)
  )
    throw new Error('请核对素材、时间和声画轨')
  if (quote && !speaking) throw new Error('只出镜不能证明本人发言')
  const cues = rows.flatMap((r) => r.cues.filter((c) => c.start >= start - 0.05 && c.end <= end + 0.05))
  if (quote && !validQuote(quote, cues, evidence))
    throw new Error('指定原话无法由区间内的完整转写或已对齐字幕核对')
  dbq(ctx, 'INSERT OR REPLACE INTO lib_proofs VALUES(?,?,?,?,?,?,?,?,?)').run(
    asset,
    start,
    end,
    person,
    Number(!!visible),
    Number(!!speaking),
    quote,
    basis,
    new Date().toISOString(),
  )
  return verify(ctx, person, quote)
}
export function verify(ctx, person, quote = '') {
  initLibrary(ctx)
  if (!person?.trim()) return []
  const q = normalize(quote)
  const proofs = dbq(
    ctx,
    'SELECT * FROM lib_proofs WHERE person=? AND asset IN (SELECT asset FROM lib_files WHERE ' +
      active +
      ') ORDER BY start',
  ).all(person.trim())
  if (!proofs.length) return []
  const rows = candidates(ctx)
  return proofs
    .map((r) => {
      const cues = rows.filter((c) => c.asset === r.asset && overlap(c, r)).flatMap((c) => c.cues)
      return {
        ...r,
        visible: Boolean(r.visible),
        speaking: Boolean(r.speaking),
        quote: validQuote(r.quote, cues, r) ? r.quote : '',
      }
    })
    .filter((r) => !q || (r.speaking && normalize(r.quote).includes(q)))
}

// Decode every frame (including fast actions) and the entire mono sound, in bounded chunks.
// The cache is keyed by source fingerprint and the requested interval, never by timeline position.
export async function inspect(ctx, shot) {
  initLibrary(ctx)
  const { asset } = shot
  const file = dbq(
    ctx,
    'SELECT f.path,f.stamp,a.meta FROM lib_files f JOIN lib_assets a USING(asset) WHERE ' +
      active +
      ' AND f.asset=?',
  ).get(asset)
  if (!file || stamp(statSync(file.path, { bigint: true })) !== file.stamp)
    throw new Error('原片不在线或已变化，请重新关联')
  const meta = JSON.parse(file.meta)
  const { path } = file
  const start = shot.start ?? 0,
    end = meta.kind === 'image' ? meta.duration : Math.min(shot.end ?? meta.duration, meta.duration)
  if (!(start >= 0 && end > start && Number.isFinite(end))) throw new Error('精查区间无效')
  const old = dbq(
    ctx,
    'SELECT info FROM lib_inspections WHERE asset=? AND start=? AND end=? AND version=?',
  ).get(asset, start, end, VERSION)
  if (old) return { ...JSON.parse(old.info), reused: true }
  const report = {
    asset,
    start,
    end,
    frames: 0,
    samples: 0,
    segments: [],
    silences: [],
    accents: [],
    peak: 0,
    warnings: [],
  }
  for (let t = start; t < end - 1e-6; t += 8) {
    const out = Math.min(t + 8, end)
    const part = { start: t, end: out }
    if (visual(meta.kind)) {
      const frames = decode(path, t, out - t, true, meta.kind === 'image')
      part.visual = movement(frames, t, out)
      report.frames += part.visual.frames
      // On a selected moving take, inspect the bookends and strongest motion in addition to the centre.
      if (meta.vision && meta.kind === 'video' && out - t > 0.35 && part.visual.active > 1) {
        const times = uniq(
          [t + (out - t) * 0.1, part.visual.peakAt, t + (out - t) * 0.9].map((x) =>
            rnd(Math.max(t, Math.min(x, out - 1 / (meta.fps || 25)))),
          ),
        )
        const thumbs = times.map((x) =>
          thumbPath(
            ctx,
            path,
            meta,
            { start: x, end: x },
            'detail-' + hash(asset + '-' + x).slice(0, 24),
          ),
        )
        const details = vision(ctx, thumbs, report.warnings)
        part.evidence = times.map((at, i) => ({ at, thumb: thumbs[i], ...details[i] }))
      }
    }
    if (meta.hasAudio) {
      part.audio = sound(path, t, out - t)
      report.samples += part.audio.samples
      report.silences.push(...part.audio.silences)
      report.accents.push(...part.audio.accents)
      report.peak = Math.max(report.peak, part.audio.peak)
    }
    report.segments.push(part)
  }
  dbq(ctx, 'INSERT OR REPLACE INTO lib_inspections VALUES(?,?,?,?,?)').run(
    asset,
    start,
    end,
    VERSION,
    JSON.stringify(report),
  )
  return { ...report, reused: false }
}
