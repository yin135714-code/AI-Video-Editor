// Local, deterministic camera substitutes. Nothing is fetched from the network.
import { join } from 'node:path'
import { writeFileSync, mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { launch } from 'openfilm/browser'
import { dir, home, init, run } from '../core/env.mjs'
init()
const folder = join(dir(join(home, 'Cache/test')), '光的练习 & 01 #' + Date.now())
mkdirSync(folder)
console.log(folder)
const browser = await launch()
try {
  const page = await browser.newPage()
  await page.setContent('<canvas width="960" height="540"></canvas>')
  for (let k = 0; k < 12; k++) {
    const child = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-f',
        'image2pipe',
        '-framerate',
        '24',
        '-vcodec',
        'mjpeg',
        '-i',
        'pipe:0',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '16',
        '-n',
        join(folder, '现场 (' + (k + 1) + ') #.mp4'),
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
    const done = once(child, 'close')
    for (let f = 0; f < 84; f++) {
      const jpg = await page.evaluate(
        ([k, f]) => {
          const c = document.querySelector('canvas'),
            g = c.getContext('2d'),
            t = f / 24,
            T = Math.PI * 2
          const [paper, ink, accent] = [
            ['#0d223b', '#82e2ef', '#f95943'],
            ['#ffc64a', '#152046', '#fb4636'],
            ['#046052', '#e2ff85', '#ff805b'],
            ['#ffc7c2', '#e84727', '#4a2161'],
            ['#372767', '#e1c1ff', '#ff995e'],
            ['#f7f4e5', '#1c42c8', '#191917'],
            ['#bc392b', '#ffda99', '#3a1640'],
            ['#171a22', '#e5fb54', '#a099fb'],
            ['#b1dadd', '#12473e', '#ed4848'],
            ['#3445cb', '#f3eece', '#fc7056'],
            ['#ebdec2', '#322839', '#e3602a'],
            ['#280c3b', '#ff66a3', '#fad86a'],
          ][k]
          g.reset()
          g.fillStyle = paper
          g.fillRect(0, 0, 960, 540)
          function disk(x, y, r, col) {
            g.beginPath()
            g.arc(x, y, r, 0, T)
            g.fillStyle = col
            g.fill()
          }
          g.save()
          g.translate(537, 268)
          if (k % 4 === 0) {
            for (let i = 0; i < 26; i++) {
              const a = i * 0.28 + t * 1.3,
                s = 48 + i * 9
              disk(Math.cos(a) * s, Math.sin(a) * s, 4 + i * 1.38, i % 7 === 0 ? accent : ink)
            }
            disk(0, 0, 43, accent)
          } else if (k % 4 === 1) {
            g.rotate(k * 0.35)
            for (let j = -4; j < 5; j++)
              for (let i = -4; i < 5; i++) {
                const u = Math.sin(t * 3 + i * 0.5 + j * 0.7)
                g.save()
                g.translate(i * 74, j * 74)
                g.rotate(u * 1.25)
                g.fillStyle = i === j ? accent : ink
                g.fillRect(-28, -12, 56, 24)
                g.restore()
              }
          } else if (k % 4 === 2) {
            disk(Math.sin(t * 2) * 195, -30, 178, accent)
            for (let i = 0; i < 38; i++) {
              g.lineWidth = 6
              g.strokeStyle = ink
              g.beginPath()
              for (let x = -600; x < 480; x += 3)
                g.lineTo(x, 95 + Math.sin(x * 0.008 + t * 1.6 + i * 0.07) * 84 + i * 9)
              g.stroke()
            }
          } else {
            for (let i = 0; i < 16; i++) {
              g.rotate(0.04 + 0.05 * Math.sin(t * 2 + i * 0.3))
              g.fillStyle = i === 10 ? accent : i % 2 ? paper : ink
              const r = 325 - 18 * i
              g.fillRect(-r, -r, r * 2, r * 2)
            }
          }
          g.restore()
          g.fillStyle = paper
          g.fillRect(0, 0, 161, 540)
          g.fillStyle = ink
          g.font = 'bold 16px Menlo'
          g.fillText('STUDY', 32, 47)
          g.font = 'bold 73px Helvetica'
          g.fillText(String(k + 1).padStart(2, '0'), 29, 127)
          g.fillRect(34, 157, 86, 2)
          g.fillStyle = accent
          g.fillRect(34, 157, Math.min(86, (86 * t) / 3.4), 3)
          g.fillStyle = ink
          g.font = 'bold 13px Menlo'
          g.fillText('FORM / 24', 33, 504)
          return c.toDataURL('image/jpeg', 0.94).split(',')[1]
        },
        [k, f],
      )
      if (!child.stdin.write(Buffer.from(jpg, 'base64'))) await once(child.stdin, 'drain')
    }
    child.stdin.end()
    if ((await done)[0]) throw Error('样本编码失败')
  }
} finally {
  await browser.close()
}
// Synthetic drum pulses exercise beat alignment and mixing. No recorded music.
const wave = Buffer.alloc(48000 * 14 * 2)
let state = 45
for (let i = 0; i < wave.length / 2; i++) {
  const t = i / 48000,
    b = t % 0.5,
    a = t % 0.25
  state = (state * 16807) % 2147483647
  const hit = 0.48 * Math.sin(6.2831853 * (55 * b - 1.12 * Math.exp(-40 * b))) * Math.exp(-13 * b)
  const noise = (state / 2147483647 - 0.5) * Math.exp(-62 * a) * (0.12 + 0.18 * (Math.floor(t * 2) % 2))
  const tone =
    0.15 *
    Math.sin(6.2831853 * [110, 165, 220, 247, 330, 220, 147, 165][Math.floor(t * 2) % 8] * b) *
    Math.exp(-7 * b)
  wave.writeInt16LE(Math.floor(32000 * (hit + noise + tone)), i * 2)
}
const raw = join(folder, '.pulse.pcm')
writeFileSync(raw, wave)
run('ffmpeg', [
  '-v',
  'error',
  '-f',
  's16le',
  '-ar',
  '48000',
  '-ac',
  '1',
  '-i',
  raw,
  join(folder, '音乐 pulse.wav'),
])
run('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'anoisesrc=color=pink:duration=0.31',
  '-af',
  'afade=t=in:d=0.08,afade=t=out:st=0.08:d=0.23',
  join(folder, '音效 sweep.wav'),
])
console.log('ready')
