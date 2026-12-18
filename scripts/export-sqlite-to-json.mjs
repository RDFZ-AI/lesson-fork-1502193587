/**
 * 一次性导出：SQLite（app.db）→ JSON（db.json）
 * 只读源库，不改动原文件；不随独立包发布。
 *
 * 用法：
 *   node scripts/export-sqlite-to-json.mjs --db data/app.db --out data/db.json
 *   node scripts/export-sqlite-to-json.mjs --db data/app.db --out data/db.json --force
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const getArg = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const dbPath = path.resolve(getArg('--db', 'data/app.db'))
const outPath = path.resolve(getArg('--out', 'data/db.json'))
const force = args.includes('--force')

if (!fs.existsSync(dbPath)) {
  console.error(`✗ 源库不存在：${dbPath}`)
  process.exit(1)
}
if (fs.existsSync(outPath) && !force) {
  console.error(`✗ 目标已存在：${outPath}\n  确认覆盖请加 --force（原文件不会被删除）`)
  process.exit(1)
}

const db = new DatabaseSync(dbPath, { readOnly: true })

function hasTable(name) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)
  return Boolean(row)
}

function rows(name) {
  if (!hasTable(name)) return []
  return db.prepare(`SELECT * FROM ${name}`).all()
}

const parse = (v, fallback = null) => {
  if (v === null || v === undefined || v === '') return fallback
  try {
    return JSON.parse(v)
  } catch {
    return fallback
  }
}
const bool = (v) => v === 1 || v === true

const out = {
  version: 1,
  users: rows('users'),
  images: rows('images').map((r) => ({ ...r, is_exam_question: bool(r.is_exam_question) })),
  tasks: rows('tasks').map((r) => {
    const { error_json, usage_json, ...rest } = r
    return { ...rest, error: parse(error_json), usage: parse(usage_json, {}) }
  }),
  recognitions: rows('recognitions').map((r) => {
    const payload = parse(r.payload_json, {})
    return { ...payload, task_id: payload.task_id ?? r.task_id, image_id: r.image_id, owner_id: r.owner_id, sample_id: r.sample_id, created_at: r.created_at }
  }),
  confirmations: rows('confirmations').map((r) => parse(r.payload_json, {})),
  locates: rows('locates').map((r) => ({ confirm_id: r.confirm_id, owner_id: r.owner_id, result: parse(r.payload_json, {}), created_at: r.created_at })),
  gradings: rows('gradings').map((r) => ({
    task_id: r.task_id,
    confirm_id: r.confirm_id,
    owner_id: r.owner_id,
    result: parse(r.payload_json, {}),
    derivation: parse(r.derivation_json, []),
    created_at: r.created_at,
  })),
  notes: rows('notes'),
  review_schedules: rows('review_schedules'),
  review_attempts: rows('review_attempts').map((r) => {
    const { node_judgement_json, ...rest } = r
    return { ...rest, node_judgement: parse(node_judgement_json, []) }
  }),
  feynman_sessions: rows('feynman_sessions').map((r) => ({
    ...r,
    memorized_recitation: bool(r.memorized_recitation),
    patched: bool(r.patched),
  })),
  feynman_rounds: rows('feynman_rounds').map((r) => {
    const { score_json, ...rest } = r
    return { ...rest, jargon_flag: bool(r.jargon_flag), score: parse(score_json) }
  }),
  review_states: rows('review_states').map((r) => ({ ...r, memorized_flag: bool(r.memorized_flag) })),
  pdf_records: rows('pdf_records').map((r) => {
    const { scope_json, ...rest } = r
    return { ...rest, scope: parse(scope_json, {}) }
  }),
  batches: rows('batches').map((r) => {
    const { payload_json, ...rest } = r
    return { ...rest, payload: parse(payload_json, {}) }
  }),
  batch_candidates: rows('batch_candidates').map((r) => {
    const { bbox_json, kg_json, ...rest } = r
    return { ...rest, bbox: parse(bbox_json, []), kg: parse(kg_json, {}) }
  }),
}

fs.mkdirSync(path.dirname(outPath), { recursive: true })
const tmp = `${outPath}.tmp`
fs.writeFileSync(tmp, JSON.stringify(out))
fs.renameSync(tmp, outPath)

console.log('✓ 导出完成（源库未改动）')
console.log(`  ${dbPath} → ${outPath}`)
for (const [k, v] of Object.entries(out)) {
  if (Array.isArray(v) && v.length) console.log(`  ${k}: ${v.length}`)
}
db.close()
