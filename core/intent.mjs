// Small offline grammar for routine commands. Codex can refine choices via shot IDs.
const digits = '零一二三四五六七八九'
export function num(word) {
  if (!word) return undefined
  word = word.replaceAll('两', '二')
  if (word === '几') return 3
  if (Number.isFinite(+word)) return +word
  let a = 0,
    v = 0
  for (const x of word) {
    if (digits.includes(x)) v = digits.indexOf(x)
    else {
      a += (v || 1) * ({ 十: 10, 百: 100, 千: 1000 }[x] || 0)
      v = 0
    }
  }
  return a + v
}
const count = /([\d零一二两三四五六七八九十百千几]+)\s*(?:条|支|部|个视频|版|段视频)/
const time = /([\d.零一二两三四五六七八九十百千]+)\s*(小时|分(?:钟)?|秒|s\b|min\b)/gi
export function intent(brief) {
  const explicit = brief.match(
    /(?:标题|片名|片头|花字|大字|题目|写上|打上)(?:用|为|是|叫|写|改成)?\s*[：:]?\s*[“「『"《]([^”」』"》]+)[”」』"》]/,
  )?.[1]
  const size = brief.match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i)
  const ratio = brief.match(/(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/)
  const times = [...brief.replace(/[“《「"][^”》」"]+[”》」"]/g, '').matchAll(time)]
  const duration = times.length
    ? times.reduce((n, [, v, u]) => n + num(v) * (/小时/.test(u) ? 3600 : /分|min/i.test(u) ? 60 : 1), 0)
    : /半分钟/.test(brief)
      ? 30
      : undefined
  const n = num(brief.match(count)?.[1]) ?? 1
  const ar = ratio
    ? +ratio[1] / +ratio[2]
    : /竖[版屏向]/.test(brief)
      ? 9 / 16
      : /方形|方版/.test(brief)
        ? 1
        : /横[版屏向]/.test(brief)
          ? 16 / 9
          : null
  if (
    !Number.isSafeInteger(n) ||
    n < 1 ||
    (duration !== undefined && !(duration > 0 && Number.isFinite(duration))) ||
    (ratio && !(ar > 0 && Number.isFinite(ar)))
  )
    throw Error('请核对数量、时长或画幅')
  const mute = /静音|无声|不要声音|纯画面/.test(brief)
  const clean = /纯画面|不要文字|不加字(?!幕)|不要包装|无字版/.test(brief)
  const poster = /大字报|快讯|大字版/.test(brief)
  return {
    brief,
    n,
    duration,
    ar,
    size: size?.slice(1).map(Number),
    mute,
    clean,
    poster,
    title: clean ? '' : explicit,
    caption: !clean && !/(?:不要|不加|去掉|无)字幕/.test(brief),
    music: !mute && !/(?:不要|不加|去掉|无|关闭)(?:背景)?(?:音乐|配乐)|只[用留]原声/.test(brief),
    sfx: !mute && !/(不要|不加|去掉|无)音效/.test(brief),
    voice: !mute && !/(不要|去掉|无)配音|只[用留]原声/.test(brief),
    original: /原声|现场声|同期声|口播|发言/.test(brief),
    pace: /快剪|快节奏|卡点|动感|快讯/.test(brief)
      ? 'fast'
      : /慢节奏|舒缓|慢一点|慢剪/.test(brief)
        ? 'slow'
        : 'normal',
    tint: /黑白/.test(brief)
      ? 'grayscale(1)'
      : /暖色|复古/.test(brief)
        ? 'sepia(0.2) saturate(1.08)'
        : /鲜艳|高饱和/.test(brief)
          ? 'saturate(1.2)'
          : '',
    low: /轻一点|音乐小|配乐小/.test(brief),
  }
}
export function dimensions(opts, s) {
  const even = (v) => 2 * Math.max(1, Math.round(v / 2))
  if (opts.size) return opts.size.map(even)
  const ar = opts.ar || s?.width / s?.height || 16 / 9
  const long = /4k/i.test(opts.brief)
    ? 3840
    : /720p/i.test(opts.brief)
      ? 1280
      : /1080p/i.test(opts.brief)
        ? 1920
        : Math.min(1920, Math.max(640, s?.width || 0, s?.height || 0))
  return (ar >= 1 ? [long, long / ar] : [long * ar, long]).map(even)
}
export function revision(text) {
  const times = [...text.matchAll(time)]
  const range = text.match(
    /(?:第)?([\d.零一二两三四五六七八九十百]+)秒?\s*(?:到|至|[-~—])\s*第?([\d.零一二两三四五六七八九十百]+)秒/,
  )
  const at = range
    ? num(range[1])
    : times.length
      ? num(times[0][1]) * (times[0][2].startsWith('分') ? 60 : 1)
      : undefined
  const id = text.match(/\b(c\d+|title\d*|music\d*)\b/i)?.[1]
  return {
    id,
    at,
    end: range ? num(range[2]) : undefined,
    volume: /音乐|配乐|BGM/i.test(text)
      ? /去掉|静音|关掉/.test(text)
        ? 0
        : /大|响|提高/.test(text)
          ? 1.45
          : /轻|小|低|弱/.test(text)
            ? 0.55
            : undefined
      : undefined,
    original: /保留.*(?:现场|同期|原声)/.test(text),
    replace: /换|替|改成.*景/.test(text) && !/(标题|文字|风格|大字报)/.test(text),
    title: text.match(/(?:标题|花字|片名).*?[“「"《]([^”」"》]+)[”」"》]/)?.[1],
    poster: /大字报|快讯/.test(text),
  }
}
