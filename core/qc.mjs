import { spawnSync } from 'node:child_process'
import { probe } from './env.mjs'
// Decode every frame. Report artistic choices such as black pauses instead of
// silently cutting them out of an approved timeline.
export function reviewOutput(path, data = probe(path)) {
  const audio = data.streams.some((s) => s.codec_type === 'audio')
  const video = data.streams.find((s) => s.codec_type === 'video')
  if (!video || !Number(data.format.duration)) throw Error('MP4 无有效画面')
  const cmd = [
    '-hide_banner',
    '-nostats',
    '-nostdin',
    '-v',
    'info',
    '-xerror',
    '-i',
    path,
    '-vf',
    'scale=240:-2,blackdetect=d=0.45:pic_th=0.985,freezedetect=n=-55dB:d=5',
    ...(audio ? ['-af', 'volumedetect'] : []),
    '-f',
    'null',
    '-',
  ]
  const p = spawnSync('ffmpeg', cmd, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (p.error || p.status !== 0)
    throw Error('解码检查失败 ' + (p.error?.message || p.stderr.slice(-550)))
  const black = [...p.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => [
    +m[1],
    +m[2],
  ])
  const freeze = [...p.stderr.matchAll(/freeze_start:\s*([\d.]+)/g)].map((m) => +m[1])
  const peak = audio ? Number(p.stderr.match(/max_volume:\s*(-?[\d.]+)/)?.[1]) : null
  const warnings = []
  if (black.length) warnings.push('检测到长黑场，请核对创意意图')
  if (freeze.length) warnings.push('含连续静帧超过五秒的段落')
  if (audio && peak <= -85) warnings.push('音轨接近全静音')
  return { decoded: true, black, freeze, peakDb: peak, warnings }
}
