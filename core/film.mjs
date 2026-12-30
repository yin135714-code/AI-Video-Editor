import { join, extname } from 'node:path'
import {
  symlinkSync,
  lstatSync,
  realpathSync,
  existsSync,
  linkSync,
  unlinkSync,
  readFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { addLinkedPlaces, readableLink } from 'openfilm/kernel/media-links'
import { reviewOutput } from './qc.mjs'
import { dir, hash, of, probe, workers, safeId } from './env.mjs'
export const esc = (v) =>
  String(v)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
export const sec = (n) => Number(Number(n).toFixed(6))
export function media(folder, source) {
  const file = realpathSync.native(source)
  const ext = extname(file).toLowerCase()
  if (!/^\.[a-z0-9]{1,10}$/.test(ext)) throw Error('未知媒体类型')
  const name = hash(file).slice(0, 24) + ext
  const p = join(dir(join(folder, 'assets')), name)
  addLinkedPlaces([file])
  if (!lstatSync(p, { throwIfNoEntry: false })) symlinkSync(file, p)
  if (!readableLink(folder, p) || realpathSync.native(p) !== file) throw Error('素材链接冲突 ' + name)
  return 'assets/' + name
}
export const document = (w, h, tracks) =>
  '<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=' +
  w +
  ', height=' +
  h +
  '"></head>\n<body>\n' +
  tracks.join('\n') +
  '\n</body></html>\n'
export function render(ctx, id, version, { range, fps = 30, duration } = {}) {
  const folder = join(ctx.projects, safeId(id)),
    target = join(ctx.exports, id + '-' + safeId(version) + '.mp4')
  if (existsSync(target)) throw Error('已存在 ' + target)
  const signature = () => hash(readFileSync(join(folder, 'film.html')))
  const before = signature()
  const check = of(folder, 'film', 'look', '--check')
  const tmp = join(ctx.cache, 'render-' + randomUUID() + '.mp4')
  const start = Date.now()
  const log = of(
    folder,
    'film',
    'render',
    ...(range ? [range] : []),
    '--out',
    tmp,
    '--fps',
    fps,
    '--workers',
    workers,
  )
  const data = probe(tmp),
    video = data.streams.find((s) => s.codec_type === 'video'),
    seconds = +data.format.duration
  if (!video || !(seconds > 0) || (duration && Math.abs(seconds - duration) > 0.12))
    throw Error('时长或视频流异常 ' + seconds + ' / ' + duration)
  const qc = reviewOutput(tmp, data)
  if (before !== signature()) throw Error('渲染中工程已更新，请重新审片')
  linkSync(tmp, target)
  unlinkSync(tmp)
  return {
    target,
    seconds,
    qc,
    size: [video.width, video.height],
    audio: data.streams.some((s) => s.codec_type === 'audio'),
    codec: video.codec_name,
    ms: Date.now() - start,
    check,
    log,
  }
}
