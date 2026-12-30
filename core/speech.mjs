// OpenFilm 0.6.1 audio adapter. Import only the necessary modules, never a cloud provider.
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const run = promisify(execFile)
const model = 'whisper-small'
const packageDir = fileURLToPath(new URL('../', import.meta.resolve('openfilm/kernel/speech')))
const homeOf = (ctx) => join(ctx.home, 'OpenFilmHome')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const digest = (value) => createHash('sha256').update(value).digest('hex')

function localEnv(ctx) {
  const home = homeOf(ctx)
  // Discard inherited OpenFilm paths, providers and credentials.
  return {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    LANG: process.env.LANG || 'en_US.UTF-8',
    TMPDIR: ctx.cache || join(ctx.home, 'Cache'),
    OPENFILM_HOME: home,
    OPENFILM_SHARED_HOME: home,
    OPENFILM_LIBRARY_CACHE: join(home, 'library'),
  }
}

export async function speechStatus(ctx) {
  const root = join(homeOf(ctx), 'library')
  const { files } = json(join(packageDir, 'library/local-models.json')).models.find(
    (m) => m.id === model,
  )
  const marker = model + '.' + digest(files.map((f) => f.sha256).join()).slice(0, 12) + '.ok'
  const bytes = files.reduce((n, f) => n + f.bytes, 0)
  const base = join(root, 'models', model)
  const disabled = existsSync(base + '.off')
  let state = {}
  try {
    state = json(base + '.json')
  } catch {}
  let fetching = false
  if (Number.isSafeInteger(state.pid) && state.pid > 0 && Date.now() - state.at < 7200000) {
    try {
      process.kill(state.pid, 0)
      fetching = true
    } catch {}
  }
  let downloaded = 0,
    complete = true
  for (const f of files) {
    const at = join(root, f.path)
    if (statSync(at, { throwIfNoEntry: false })?.size === f.bytes) downloaded += f.bytes
    else {
      complete = false
      if (fetching)
        downloaded += statSync(at + '.part-' + state.pid, { throwIfNoEntry: false })?.size || 0
    }
  }
  return {
    ready: !disabled && complete && existsSync(join(root, 'models', marker)),
    model,
    bytes,
    downloaded,
    disabled,
    fetching,
    error: state.error,
  }
}

export async function setupSpeech(ctx) {
  let status = await speechStatus(ctx)
  if (status.disabled) throw Error('Whisper Small 已在本机 OpenFilm 设置中停用，请先在 Studio 中启用。')
  while (status.fetching) {
    await delay(1500)
    status = await speechStatus(ctx)
  }
  if (status.ready) return status
  const env = localEnv(ctx)
  await mkdir(env.TMPDIR, { recursive: true })
  try {
    await run(process.execPath, [join(packageDir, 'src/local-models.mjs'), 'fetch', model], { env })
  } catch (e) {
    throw Error((await speechStatus(ctx)).error || e.message, { cause: e })
  }
  status = await speechStatus(ctx)
  if (!status.ready) throw Error(status.error || '本机模型文件未通过 OpenFilm 完整性校验。')
  return status
}

// File-level caching is handled by the library. These checkpoints additionally let a long
// recording survive interruption without repeating its successfully decoded sections.
async function checkpoints(ctx, path) {
  const file = resolve(path),
    s = await stat(file, { bigint: true })
  if (!s.isFile()) throw Error('需指定本机音视频文件')
  const key = digest(
    ['openfilm-0.6.1-v1', ctx.project, file, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('\0'),
  )
  const db = ctx.db
  db?.exec('CREATE TABLE IF NOT EXISTS audio_cache (key TEXT PRIMARY KEY, data TEXT NOT NULL)')
  return async (part, fn) => {
    const id = key + ':' + part
    const found = db?.prepare('SELECT data FROM audio_cache WHERE key=?').get(id)
    if (found) return JSON.parse(found.data)
    const data = await fn()
    db?.prepare('INSERT OR IGNORE INTO audio_cache VALUES (?,?)').run(id, JSON.stringify(data))
    return data
  }
}

const localInput = (file) => [
  '-nostdin',
  '-v',
  'error',
  '-protocol_whitelist',
  'file,pipe',
  '-i',
  resolve(file),
]
const audio = ['-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-af', 'aresample=async=1:first_pts=0']

// Cut ships its beat detector as TypeScript inside node_modules. Only this pure
// function is required. Do not load the Studio UI, modify plugins, or read project JS.
let detector
async function beatDetector() {
  if (detector) return detector
  const src = await readFile(join(packageDir, 'plugins/cut/src/lib/music-beats.ts'), 'utf8')
  const from = src.indexOf('export function musicBeats(')
  const to = src.indexOf('export function isBeat(', from)
  if (from < 0 || to <= from) throw Error('OpenFilm Cut 节拍接口已变更，请核对锁定版本。')
  const js = stripTypeScriptTypes(src.slice(from, to))
  const mod = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
  return (detector = mod.musicBeats)
}

export async function beats(ctx, path) {
  const cached = await checkpoints(ctx, path)
  return cached('beats', async () => {
    const { peakCounter } = await import('openfilm/kernel/server/derived')
    const counter = peakCounter(40),
      detect = await beatDetector()
    const child = spawn(
      'ffmpeg',
      [...localInput(path), ...audio, '-ar', '24000', '-f', 's16le', 'pipe:1'],
      {
        env: localEnv(ctx),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let err = ''
    child.stderr.on('data', (chunk) => {
      err = (err + chunk).slice(-2000)
    })
    child.stdout.on('data', (chunk) => counter.add(chunk))
    await new Promise((ok, fail) => {
      child.once('error', fail)
      child.once('close', (code) => (code === 0 ? ok() : fail(Error(err || '本机波形读取失败'))))
    })
    const { peaks, peakMs, duration } = counter.done()
    return detect(peaks, peakMs, 0, 1000 * duration).map((ms) => ms / 1000)
  })
}

export async function speechActivity(ctx, path, duration) {
  if (!Number.isFinite(duration) || duration <= 0) throw Error('无法确定原声时长。')
  const { speechIn } = await import('openfilm/kernel/speech')
  const spans = await speechIn(ctx.cache, resolve(path), { ranges: [[0, duration]] })
  return spans.map(([a, b]) => [Math.max(0, a), Math.min(duration, b)]).filter(([a, b]) => b > a)
}

// Skip non-speech, leave room around the voice, and limit decoded PCM to ~17 MB.
function windows(spans, duration) {
  const list = []
  for (const [a, b] of spans) {
    const start = Math.max(0, a - 0.35),
      end = Math.min(duration, b + 0.45)
    const last = list.at(-1)
    if (last && (start <= last[1] || (start - last[1] < 2 && end - last[0] < 240)))
      last[1] = Math.max(last[1], end)
    else list.push([start, end])
  }
  const out = []
  for (const [a, b] of list) {
    for (let t = a; t < b; t += 240) out.push([t, Math.min(t + 240, b)])
  }
  return out
}

async function listen(ctx, path, start, end) {
  const dir = await mkdtemp(join(ctx.cache, 'whisper-'))
  const pcm = join(dir, 'speech.f32'),
    env = localEnv(ctx)
  try {
    await run(
      'ffmpeg',
      [
        '-ss',
        String(start),
        ...localInput(path),
        '-t',
        String(end - start),
        ...audio,
        '-ar',
        '16000',
        '-f',
        'f32le',
        pcm,
      ],
      { env },
    )
    const seconds = (await stat(pcm)).size / 64000
    if (seconds < 0.05) return []
    const { stdout } = await run(
      process.execPath,
      [join(packageDir, 'src/local-run.mjs'), 'asr', model, pcm],
      { env, maxBuffer: 16 << 20, timeout: 30 * 60 * 1000 },
    ).catch((e) => {
      let reason
      try {
        reason = JSON.parse(e.stdout.trim().split('\n').at(-1)).error
      } catch {}
      throw Error(reason || e.message, { cause: e })
    })
    const { text, words, error } = JSON.parse(stdout.trim().split('\n').at(-1))
    if (error) throw Error(error)
    const { spokenLines } = await import('openfilm/kernel/server/transcripts')
    const timed = words.map((w) => ({ token: w.token, startSec: w.start, endSec: w.end }))
    const lines = spokenLines(text, timed, Math.round(seconds * 1000))
    const at = (ms) => Math.round(1000 * start + ms) / 1000
    return lines
      .map((l) => ({ start: at(l.startMs), end: Math.min(end, at(l.endMs)), text: l.text }))
      .filter((l) => l.end > l.start)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function transcribe(ctx, path, { force = false } = {}) {
  const cached = await checkpoints(ctx, path)
  const { stdout } = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-select_streams',
      'a:0',
      '-show_entries',
      'format=duration:stream=duration',
      '-of',
      'json',
      resolve(path),
    ],
    { env: localEnv(ctx) },
  )
  const { streams, format } = JSON.parse(stdout)
  if (!streams?.length) return []
  const duration = Number(format.duration) || Number(streams[0].duration)
  if (!(duration > 0) || !Number.isFinite(duration)) throw Error('无法确定音频时长。')
  await mkdir(ctx.cache, { recursive: true })
  const spans = force ? [[0, duration]] : await speechActivity(ctx, path, duration)
  if (!spans.length) return []
  if (!(await speechStatus(ctx)).ready) throw Error('本机 Whisper Small 尚未就绪，请先初始化语音模型。')
  const rows = []
  for (const [a, b] of windows(spans, duration)) {
    const lines = await cached([model, a, b].join(':'), () => listen(ctx, path, a, b))
    rows.push(...lines)
  }
  return rows
}
