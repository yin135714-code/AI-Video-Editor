import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { home, root, cli, init, of, run, context, hash, write, safeId } from './env.mjs'
import { advance, create, exclusive, index, job, latest, loadFilm, deliver, prepare } from './jobs.mjs'
import { search, confirm, verify, inspect } from './library.mjs'
import { history, audit } from './planner.mjs'
import { revise, syncFilm } from './revise.mjs'
import { setupSpeech, speechStatus } from './speech.mjs'
import { render } from './film.mjs'
import { relink } from './relink.mjs'
import { revision } from './intent.mjs'
import { launch } from 'openfilm/browser'

const help = `AI-Video-Editor  ·  本机剪辑
  bash scripts/editor.sh "/素材子目录" "剪两条不同的 15 秒竖屏快剪" --project demo
  bash scripts/editor.sh --project demo "再剪一条不同的"
  bash scripts/editor.sh --project demo --film f001 "第 2 秒到第 4 秒换成近景"
  bash scripts/editor.sh --project demo studio f001
  bash scripts/editor.sh --project demo search "从左向右移动"
  bash scripts/editor.sh doctor
  不带命令进入本机对话。用 --draft 生成草稿，用 resume 继续。详见 README.md。`
const string = [
  'project',
  'folder',
  'reference',
  'film',
  'job',
  'fps',
  'query',
  'picks',
  'shot',
  'person',
  'quote',
  'asset',
  'start',
  'end',
  'basis',
  'range',
  'limit',
]
const flags = [
  'draft',
  'no-vision',
  'no-speech',
  'independent',
  'allow-repeat',
  'visible',
  'speaking',
  'json',
  'help',
  'details',
  'no-browser',
]
const input = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries([
    ...string.map((k) => [k, { type: 'string' }]),
    ...flags.map((k) => [k, { type: 'boolean' }]),
  ]),
})
const v = input.values,
  pos = input.positionals
const say = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o, null, v.json ? 0 : 2))
const hide = (s) => String(s).replace(/([?&]key=)[^&\s]+/g, '$1***')
const folderPath = (s) => realpathSync.native(resolve(s.replace(/^~\//, homedir() + '/')))
const projectFor = (p) => 'p-' + hash(p).slice(0, 12)
const commandSet = new Set(
  'cut scan relink search inspect confirm verify history usage audit revise studio render preview resume status'.split(
    ' ',
  ),
)
function activeFilm(ctx, id) {
  const name = id || v.film || history(ctx).at(-1)?.id
  if (!name) throw Error('请指定要打开的成片编号')
  return loadFilm(ctx, safeId(name))
}
function openStudio(ctx, id) {
  const film = activeFilm(ctx, id)
  const answer = of(join(ctx.projects, film.id), 'open', '.')
  const url = answer.match(/http:\/\/127\.0\.0\.1:\d+\/open\?[^\s]+/)?.[0]
  if (!v['no-browser'] && url && process.platform === 'darwin') run('open', [url])
  say({
    id: film.id,
    project: ctx.project,
    studio: url ? new URL(url).origin : '已切换到本机 Studio',
    folder: join(ctx.projects, film.id),
  })
}
function view(r) {
  if (v.json) return say(r)
  say({
    project: r.project,
    ids: r.ids,
    scan: r.scan,
    recuts: r.recuts,
    warnings: r.warnings,
    results: r.done.map(({ id, target, held, seconds, ms, warning, check, qc }) => ({
      id,
      target,
      held,
      seconds,
      ms,
      warning,
      qc: qc?.warnings,
      maxOverlap: Math.max(0, ...check.map((c) => c.ratio)),
    })),
  })
}
async function doctor() {
  const info = { node: process.version, home, root }
  const db = new DatabaseSync(':memory:')
  info.sqlite = db.prepare('SELECT sqlite_version() version').get().version
  db.close()
  for (const tool of ['ffmpeg', 'ffprobe', 'swiftc']) {
    try {
      info[tool] = run(tool, [tool === 'swiftc' ? '--version' : '-version']).split('\n')[0]
    } catch {
      info[tool] = '缺失'
    }
  }
  info.openfilm = of(root, '--version')
  info.openfilmHome = process.env.OPENFILM_HOME
  try {
    const b = await launch()
    try {
      info.chromium = b.version()
    } finally {
      await b.close()
    }
  } catch {
    info.chromium = '缺失'
  }
  info.speech = await speechStatus({ home })
  info.vision = info.swiftc !== '缺失' && process.platform === 'darwin'
  info.ok =
    [info.ffmpeg, info.ffprobe, info.chromium].every((x) => x !== '缺失') &&
    info.openfilm.includes('0.6.1')
  say(info)
  if (!info.ok) process.exitCode = 1
}
async function execute(ctx, action, args, folder) {
  prepare(ctx)
  const text = args.join(' ').trim()
  const get = () => activeFilm(ctx, args[0])
  const fps = v.fps === undefined ? 30 : Number(v.fps)
  if (!(fps > 0 && Number.isFinite(fps))) throw Error('帧率无效')
  const request = {
    folder,
    reference: v.reference,
    vision: !v['no-vision'],
    speech: !v['no-speech'],
    independent: v.independent,
    allowRepeat: v['allow-repeat'],
    fps,
    brief: text,
    person: v.person,
    quote: v.quote,
    query: v.query,
    picks: v.picks?.split(','),
  }
  const briefInfo = { project: ctx.project }
  if (action === 'studio') return openStudio(ctx, args[0])
  if (action === 'status') {
    if (!latest(ctx)) return say({ ...briefInfo, status: 'empty' })
    const j = job(ctx, v.job)
    return say({
      ...briefInfo,
      job: j.id,
      status: j.status,
      stage: j.stage,
      films: j.result.ids,
      error: j.result.error,
    })
  }
  if (action === 'search' || action === 'inspect') {
    const hits = search(
      ctx,
      action === 'search' ? text : '',
      action === 'search' ? Number(v.limit || 12) : Number.MAX_SAFE_INTEGER,
    )
    if (action === 'inspect') {
      const s = hits.find((x) => x.id === (v.shot || args[0]))
      if (!s) throw Error('未知镜头')
      return say(
        await inspect(ctx, {
          asset: s.asset,
          start: v.start === undefined ? s.start : +v.start,
          end: v.end === undefined ? s.end : +v.end,
        }),
      )
    }
    return say(
      hits.map(
        ({
          id,
          asset,
          kind,
          role,
          relative,
          description,
          start,
          end,
          quote,
          match,
          score,
          source,
          thumb,
        }) => ({
          id,
          asset,
          kind,
          role,
          start,
          end,
          match,
          score,
          source,
          ...(v.details ? { relative, description: description?.slice(0, 200), quote, thumb } : {}),
        }),
      ),
    )
  }
  if (action === 'verify') return say(verify(ctx, v.person || text, v.quote))
  if (action === 'history')
    return say(
      history(ctx).map(({ id, duration, version, updated, clips }) => ({
        id,
        duration,
        version,
        updated,
        shots: clips.length,
      })),
    )
  if (action === 'usage')
    return say(
      ctx.db
        .prepare('SELECT * FROM edit_frequency ORDER BY last_used DESC LIMIT ?')
        .all(Number(v.limit || 25)),
    )
  if (action === 'audit') return say(audit(ctx, history(ctx)))
  return exclusive(ctx, async () => {
    if (action === 'confirm')
      return say(
        confirm(ctx, {
          person: v.person,
          asset: v.asset,
          start: +v.start,
          end: +v.end,
          visible: v.visible,
          speaking: v.speaking,
          basis: v.basis,
          quote: v.quote,
        }),
      )
    if (action === 'relink') {
      const id = args[0] || v.film
      if (!id || !folder) throw Error('请提供成片 ID 和 --folder 新目录')
      const stats = await index(ctx, folder, request)
      return say({ stats, ...relink(ctx, id) })
    }
    if (action === 'scan')
      return say({ ...briefInfo, ...(await index(ctx, folder || folderPath(args[0]), request)) })
    if (action === 'preview' || action === 'render') {
      const f = syncFilm(ctx, get())
      if (action === 'preview') {
        if (v.range && !/^\d+(\.\d+)?-\d+(\.\d+)?$/.test(v.range)) throw Error('局部范围用 起秒-止秒')
        return say(render(ctx, f.id, 'preview-' + Date.now(), { range: v.range, fps }))
      }
      return say(deliver(ctx, f, { allowRepeat: v['allow-repeat'], fps }))
    }
    const edits = revision(text)
    const edit =
      action === 'revise' ||
      (action === 'cut' &&
        !folder &&
        (v.film ||
          /^(?:请|帮我)?(?:把)?(?:第.*秒|音乐|配乐|标题|换成|改成|保留.*原声|[cC]\d+)/.test(text)) &&
        (edits.volume !== undefined ||
          edits.replace ||
          edits.title !== undefined ||
          edits.poster ||
          edits.original))
    if (edit) {
      const f = await revise(ctx, activeFilm(ctx, v.film), text, { shot: v.shot })
      write(join(ctx.projects, f.id, 'edit.json'), f)
      const result = v.draft ? { draft: true } : deliver(ctx, f, { fps, allowRepeat: v['allow-repeat'] })
      return say({
        ...briefInfo,
        ...result,
        changed: f.revision.changed,
        snapshot: f.revision.snapshot,
        history: hide(f.revision.history),
        warnings: f.warnings,
      })
    }
    if (!text && action !== 'resume') throw Error('请描述剪辑需求')
    const id = action === 'resume' ? v.job || args[0] || latest(ctx)?.id : create(ctx, request)
    const result = await advance(ctx, id, {
      draft: v.draft,
      sync: syncFilm,
      onStep: (s, id) => {
        if (!v.json) console.error(ctx.project, id.slice(0, 8), s)
      },
    })
    view({ ...result, ...briefInfo })
  })
}
async function consoleChat() {
  const io = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const raw = v.folder || (await io.question('素材文件夹（已有项目可直接回车） › '))
    const path = raw
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/\\([ ()#&])/g, '$1')
    const folder = path && folderPath(path)
    const id = v.project || (folder ? projectFor(folder) : await io.question('项目编号 › '))
    const ctx = context(id)
    say('项目 ' + id + '  ·  输入剪辑要求，输入 退出 结束。')
    let first = folder || undefined
    for (;;) {
      const line = (await io.question('剪辑 › ')).trim()
      if (/^(exit|quit|退出)$/.test(line)) break
      if (!line) continue
      const [cmd, ...rest] = line.split(/\s+/)
      try {
        const action = commandSet.has(cmd)
          ? cmd
          : line === '继续'
            ? 'resume'
            : line === '打开'
              ? 'studio'
              : 'cut'
        await execute(ctx, action, action === 'cut' ? [line] : rest, first)
        if (action === 'cut' || action === 'scan') first = undefined
      } catch (e) {
        console.error(hide(e.message))
      }
    }
    ctx.db.close()
  } finally {
    io.close()
  }
}
async function main() {
  init()
  if (v.help || pos[0] === 'help') return say(help)
  if (pos[0] === 'doctor') return doctor()
  if (pos[0] === 'setup-speech') return say(await setupSpeech({ home }))
  if (pos[0] === 'mcp') {
    const t = spawnSync(process.execPath, [cli, 'mcp'], { stdio: 'inherit', cwd: home })
    process.exitCode = t.status ?? 1
    return
  }
  if (!pos.length) {
    if (process.stdin.isTTY) return consoleChat()
    return say(help)
  }
  const action = commandSet.has(pos[0]) ? pos.shift() : 'cut'
  let folder = v.folder
  if (!folder && ['scan', 'cut'].includes(action) && pos[0] && /^(?:\/|~\/|\.\.?\/)/.test(pos[0]))
    folder = pos.shift()
  if (!folder && action === 'scan' && pos[0]) folder = pos.shift()
  if (folder) folder = folderPath(folder)
  const project = v.project || (folder ? projectFor(folder) : undefined)
  if (!project) throw Error('请提供素材子目录或 --project 项目编号。不会猜测客户或跨项目读取。')
  const ctx = context(project)
  try {
    await execute(ctx, action, pos, folder)
  } finally {
    ctx.db.close()
  }
}
main().catch((e) => {
  console.error(hide(e.message))
  process.exitCode = 1
})
