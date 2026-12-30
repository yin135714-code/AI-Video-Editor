import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { hash, read, write, dir, safeId } from './env.mjs'
import { scan, initLibrary } from './library.mjs'
import { speechStatus, transcribe } from './speech.mjs'
import { record, history, initPlanner, audit } from './planner.mjs'
import { compose, develop } from './compose.mjs'
import { render } from './film.mjs'
import { intent } from './intent.mjs'
import { checkEvidence } from './evidence.mjs'

function planFile(ctx, id) {
  return join(dir(join(ctx.home, 'Data', 'batches', ctx.project)), safeId(id) + '.json')
}
export function prepare(ctx) {
  initLibrary(ctx)
  initPlanner(ctx)
  ctx.db.exec(`CREATE TABLE IF NOT EXISTS work(
   id TEXT PRIMARY KEY, status TEXT NOT NULL, request TEXT NOT NULL, stage TEXT, result TEXT, updated TEXT);
 CREATE TABLE IF NOT EXISTS deliveries(
   film TEXT,version TEXT,signature TEXT,report TEXT,PRIMARY KEY(film,version));
 CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY,value TEXT);`)
}
export async function exclusive(ctx, fn) {
  // A separate lock DB avoids long transactions on the catalogue. The OS releases it on process exit.
  const lock = new DatabaseSync(join(ctx.cache, 'editor.lock.sqlite'))
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE')
    } catch {
      throw Error('本项目有任务正在执行')
    }
    prepare(ctx)
    return await fn()
  } finally {
    lock.close()
  }
}
export function latest(ctx) {
  prepare(ctx)
  return ctx.db.prepare('SELECT id,status,updated FROM work ORDER BY rowid DESC LIMIT 1').get()
}
export async function index(ctx, folder, options = {}) {
  prepare(ctx)
  const state = await speechStatus(ctx)
  const opts = { reference: options.reference, vision: options.vision }
  if (state.ready && options.speech !== false)
    Object.assign(opts, { model: state.model, transcribe: (p) => transcribe(ctx, p) })
  const stats = await scan(ctx, folder, opts)
  if (!stats.shots) throw Error(stats.errors[0]?.error || '该目录没有可处理的素材')
  ctx.db
    .prepare("INSERT OR REPLACE INTO settings VALUES('source',?)")
    .run(JSON.stringify({ folder, reference: opts.reference }))
  if (!state.ready) stats.warnings.push('本地语音模型未就绪，转写未启用')
  return stats
}
export function nextIds(ctx, n) {
  const held = ctx.db
    .prepare("SELECT value FROM work,json_each(work.result,'$.ids') WHERE work.status!='done'")
    .all()
  const names = readdirSync(ctx.projects).concat(
    history(ctx).map((f) => f.id),
    held.map((h) => h.value),
  )
  let i = names.reduce((a, b) => Math.max(a, Number(/^f(\d+)$/.exec(b)?.[1] || 0)), 0)
  return Array.from({ length: n }, () => 'f' + String(++i).padStart(3, '0'))
}
function stamp(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
  return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/') : 'offline'
}
export function signature(folder) {
  const files = []
  function walk(base) {
    for (const e of readdirSync(base, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'revisions') continue
      const path = join(base, e.name)
      if (e.isDirectory()) walk(path)
      else if (
        e.isSymbolicLink() ||
        /\.(?:mp4|mov|aiff?|mp3|wav|m4a|png|jpe?g|webp|svg|cube|webm|avif|woff2?|otf|ttf)$/i.test(path)
      ) {
        files.push(path + ':' + stamp(path))
      } else if (/\.(html|css|js|mjs|vtt)$/i.test(path))
        files.push(path + ':' + hash(readFileSync(path)))
    }
  }
  walk(folder)
  return hash(files.sort().join('\n'))
}
export function loadFilm(ctx, id) {
  const film = read(join(ctx.projects, safeId(id), 'edit.json'))
  if (!film || film.id !== id) throw Error('没有本项目的剪辑记录 ' + id)
  return film
}
export function nextVersion(ctx, id) {
  const versions = readdirSync(ctx.exports).filter((p) => p.startsWith(id + '-v') && p.endsWith('.mp4'))
  const max = versions.reduce((a, p) => Math.max(a, Number(p.slice(id.length + 2, -4)) || 0), 0)
  return 'v' + String(max + 1).padStart(3, '0')
}
export function deliver(ctx, film, { allowRepeat = false, fps = 30 } = {}) {
  prepare(ctx)
  const folder = join(ctx.projects, safeId(film.id)),
    key = hash(signature(folder) + '@' + fps)
  checkEvidence(film)
  const check = audit(ctx, [film])
  if (!allowRepeat && check.some((r) => r.duplicate)) {
    write(join(folder, 'similarity.json'), check)
    return { id: film.id, held: true, check, warning: '与现有作品实质相同，保留为草稿' }
  }
  const old = ctx.db
    .prepare('SELECT * FROM deliveries WHERE film=? AND signature=? ORDER BY rowid DESC LIMIT 1')
    .get(film.id, key)
  if (old) {
    const prev = JSON.parse(old.report)
    if (existsSync(prev.target) && prev.stamp === stamp(prev.target)) {
      record(ctx, film, prev.version)
      return { ...prev, check, reused: true }
    }
  }
  const version = nextVersion(ctx, film.id)
  const result = render(ctx, film.id, version, { duration: film.duration, fps })
  const report = { ...result, id: film.id, version, check, stamp: stamp(result.target), log: undefined }
  if (hash(signature(folder) + '@' + fps) !== key) throw Error('渲染期间网页内容已变动，导出未登记')
  ctx.db.exec('SAVEPOINT deliver')
  try {
    record(ctx, film, version)
    ctx.db
      .prepare('INSERT INTO deliveries VALUES(?,?,?,?)')
      .run(film.id, version, key, JSON.stringify(report))
    ctx.db.exec('RELEASE deliver')
  } catch (e) {
    ctx.db.exec('ROLLBACK TO deliver; RELEASE deliver')
    throw e
  }
  write(join(folder, 'delivery-' + version + '.json'), report)
  return report
}
export function job(ctx, id) {
  prepare(ctx)
  const row = ctx.db.prepare('SELECT * FROM work WHERE id=?').get(id || latest(ctx)?.id || '')
  if (!row) throw Error('未找到任务')
  return { ...row, request: JSON.parse(row.request), result: JSON.parse(row.result) }
}
export function create(ctx, request) {
  prepare(ctx)
  const pending = ctx.db
    .prepare(
      "SELECT id FROM work WHERE (status IN ('running','draft') OR (status='failed' AND json_extract(result,'$.ids') IS NOT NULL)) ORDER BY rowid DESC LIMIT 1",
    )
    .get()
  if (pending && !request.independent)
    throw Error('有可恢复任务 ' + pending.id + '，使用 resume 或显式 --independent 开始新批次')
  const id = randomUUID()
  ctx.db
    .prepare('INSERT INTO work VALUES(?,?,?,?,?,?)')
    .run(id, 'running', JSON.stringify(request), 'scan', '{}', new Date().toISOString())
  return id
}
export async function advance(ctx, id, { draft = false, onStep = () => {}, sync } = {}) {
  const task = job(ctx, id)
  const { request: q, result: r } = task
  if (task.status === 'done') return r
  const save = (stage, status = 'running') => {
    ctx.db
      .prepare('UPDATE work SET status=?,stage=?,result=?,updated=? WHERE id=?')
      .run(status, stage, JSON.stringify(r), new Date().toISOString(), task.id)
    task.stage = stage
    if (status !== 'failed') onStep(stage, task.id)
  }
  try {
    delete r.error
    const prev = JSON.parse(
      ctx.db.prepare("SELECT value FROM settings WHERE name='source'").get()?.value || '{}',
    )
    const folder = r.folder || q.folder || prev.folder
    if (!folder) throw Error('第一次剪辑需提供具体素材目录')
    const active = ctx.db.prepare("SELECT v FROM lib_state WHERE k='current'").get()?.v
    if (!r.scan || (!r.ids && active !== r.scan.batch)) {
      if (!r.folder) {
        r.folder = folder
        r.reference = q.reference || (q.folder ? undefined : prev.reference)
      }
      r.scan = await index(ctx, folder, { ...q, reference: r.reference })
      save('indexed')
    }
    if (!r.ids) {
      const ids = nextIds(ctx, intent(q.brief).n)
      const { films, ...data } = await develop(ctx, ids, q.brief, q)
      for (const f of films) f.taskId = task.id
      write(planFile(ctx, task.id), films)
      Object.assign(r, data, { ids: films.map((f) => f.id), done: [], composed: [] })
      save('planned')
    }
    const films = read(planFile(ctx, task.id))
    if (!films) throw Error('缺少本次任务的批次计划，请保留未完成任务缓存')
    for (const f of films) {
      if (r.composed.includes(f.id)) continue
      const folder = join(ctx.projects, f.id)
      if (!existsSync(join(folder, 'film.html'))) await compose(ctx, f)
      else if (loadFilm(ctx, f.id).taskId !== task.id) throw Error('无法接管其他任务的工程 ' + f.id)
      r.composed.push(f.id)
      save('composed-' + f.id)
    }
    if (draft) {
      save('draft', 'draft')
      return r
    }
    for (const f of films) {
      if (r.done.some((x) => x.id === f.id)) continue
      const original = loadFilm(ctx, f.id)
      if (original.taskId !== task.id) throw Error('任务归属不符，已保留工程 ' + f.id)
      const current = sync ? sync(ctx, original) : original
      const output = deliver(ctx, current, { fps: q.fps, allowRepeat: q.allowRepeat })
      r.done.push(output)
      save('delivered-' + f.id)
    }
    save('complete', 'done')
    return r
  } catch (e) {
    r.error = e.message.replace(/([?&]key=)[^&\s]+/g, '$1***')
    save(task.stage, 'failed')
    throw e
  }
}
