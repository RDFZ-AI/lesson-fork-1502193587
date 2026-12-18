import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { env } from '../env'
import { ApiError } from '../lib/errors'
import { logger } from '../lib/logger'
import { normalizeQuestion, reloadBank } from './loader'
import type { ErrorLabel, Question } from '../types'

/**
 * 题库导入服务（对齐「题库导入需求说明」§5–§9）。
 *
 * 关键不变量：
 * - 预检只读不写库；E 级错误整批拒绝，W 级记录后放行（strict 时阻断）。
 * - 提交 = 备份 → 写临时文件 → 回读校验 → 原子 rename → reload → 抽样验证；
 *   任一步失败都不切换正式文件，临时文件删除。
 * - 不物理删除题目；只按 mode 增/改，旧题不清空。
 * - 导入任务与审计日志落在 <BANK_JOB_DIR>，不碰 DATA_DIR/db.json。
 */

/* ---------------------------------- 常量 ---------------------------------- */

const TOPICS = new Set([
  'bridging', 'set', 'logic', 'quadratic', 'mean-inequality', 'function-concept',
  'function-range', 'monotonicity', 'parity', 'power-function', 'exponential',
  'logarithm', 'vector', 'triangle', 'solid-geometry',
])
const TYPES = new Set(['single_choice', 'multi_choice', 'fill_blank', 'solution', 'true_false'])
const SOURCE_TYPES = new Set(['self_built', 'textbook', 'exam', 'other'])
const LABELS = new Set<ErrorLabel>([
  '概念误用', '条件遗漏', '公式误用', '符号错误', '跳步', '计算失误', '审题偏差',
])
const LABEL_MAP: Record<string, ErrorLabel> = {
  concept_misuse: '概念误用',
  condition_omission: '条件遗漏',
  formula_misuse: '公式误用',
  sign_error: '符号错误',
  step_skip: '跳步',
  calculation_error: '计算失误',
  reading_error: '审题偏差',
}
/** 同构建脚本：首段 1–6 位（规范示例 M-TOP-001 与题库实际均为单字母 M） */
const ID_RE = /^[A-Z]{1,6}-[A-Z0-9]{2,8}-\d{3}$/
const MODES = new Set(['skip', 'update', 'upsert'])

/* ---------------------------------- 类型 ---------------------------------- */

export interface Issue {
  code: string
  question_id: string | null
  field?: string
  message: string
  item?: number
}

export interface ImportCounts {
  insert: number
  update: number
  unchanged: number
  skip: number
  failed: number
}

export interface JobRecord {
  job_id: string
  trace_id: string
  file_name: string
  file_hash: string
  schema_version: string | null
  status: 'previewed' | 'running' | 'succeeded' | 'failed' | 'rolled_back'
  mode: string | null
  operator: string
  ip: string | null
  total: number
  valid: number
  counts: ImportCounts
  backup_file: string | null
  report_file: string | null
  error: { code: string; message: string } | null
  started_at: string | null
  finished_at: string | null
  created_at: string
}

export interface PreviewResult {
  job_id: string
  trace_id: string
  file_name: string
  file_hash: string
  schema_version: string | null
  total: number
  valid: number
  errors: Issue[]
  warnings: Issue[]
  warning_counts: Record<string, number>
  duplicate_pairs: [string, string][]
  preview: { insert: number; update: number; unchanged: number; skip: number }
}

/* --------------------------------- 工具函数 -------------------------------- */

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

function sha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true })
}

function atomicWrite(file: string, content: string) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp.${process.pid}`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, file)
}

function maskIp(ip: string | null): string | null {
  if (!ip) return null
  const clean = ip.replace(/^::ffff:/, '')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return clean.replace(/\.\d+$/, '.x')
  return clean.split(':').slice(0, 3).join(':') + ':x'
}

function normText(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, '')
}

/** 内容指纹：stem_plain | answer | method | 各节点 formula（§6.1） */
export function contentHashOf(q: Question): string {
  const nodes = (q.standard_solution?.nodes ?? []).map((n) => normText(n.formula)).join('|')
  return sha256(
    [normText(q.stem_plain), normText(q.answer ?? q.standard_solution?.answer), normText(q.standard_solution?.method), nodes].join('|'),
  )
}

/* --------------------------------- 任务存储 -------------------------------- */

const jobsFile = () => path.join(env.bankJobDir, 'import-jobs.json')
const stagingDir = () => path.join(env.bankJobDir, 'staging')
const reportsDir = () => path.join(env.bankJobDir, 'imports')
const auditFile = () => path.join(env.bankJobDir, 'audit.log')

let jobs: JobRecord[] | null = null
let activeJob: string | null = null

function loadJobs(): JobRecord[] {
  if (jobs) return jobs
  try {
    const raw = JSON.parse(fs.readFileSync(jobsFile(), 'utf8')) as JobRecord[]
    jobs = Array.isArray(raw) ? raw : []
  } catch {
    jobs = []
  }
  // 进程重启遗留的 running 任务：标记失败，避免永久占用并发锁
  for (const j of jobs) {
    if (j.status === 'running') {
      j.status = 'failed'
      j.error = { code: 'INTERRUPTED', message: '服务重启，任务中断' }
      j.finished_at = nowIso()
    }
  }
  return jobs
}

function saveJobs() {
  atomicWrite(jobsFile(), JSON.stringify(loadJobs(), null, 2) + '\n')
}

export function appendAudit(evt: Record<string, unknown>) {
  ensureDir(env.bankJobDir)
  const line = JSON.stringify({ ts: nowIso(), ...evt }) + '\n'
  fs.appendFileSync(auditFile(), line)
}

export function listJobs(limit = 20): JobRecord[] {
  return [...loadJobs()].reverse().slice(0, limit)
}

export function getJob(jobId: string): JobRecord {
  const j = loadJobs().find((x) => x.job_id === jobId)
  if (!j) throw new ApiError(404, 'JOB_NOT_FOUND', '导入任务不存在', `job_id=${jobId}`)
  return j
}

function nextJobId(): string {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const today = loadJobs().filter((j) => j.job_id.includes(`_${stamp}_`)).length
  return `imp_${stamp}_${String(today + 1).padStart(3, '0')}`
}

/* --------------------------------- 输入读取 -------------------------------- */

function resolveImportPath(input: string): string {
  const abs = path.resolve(input)
  const root = path.resolve(env.bankImportDir)
  const rel = path.relative(root, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ApiError(400, 'PATH_NOT_ALLOWED', '只能读取 BANK_IMPORT_DIR 下的文件', `允许目录：${root}`)
  }
  if (!fs.existsSync(abs)) throw new ApiError(400, 'BAD_JSON', '指定的文件不存在', abs)
  return abs
}

function readInput(opts: { buffer?: Buffer; fileName?: string; filePath?: string }): { buf: Buffer; name: string } {
  if (opts.buffer) {
    const maxBytes = env.bankMaxImportMb * 1024 * 1024
    if (opts.buffer.length > maxBytes) {
      throw new ApiError(413, 'FILE_TOO_LARGE', `文件超过 ${env.bankMaxImportMb}MB 上限`)
    }
    return { buf: opts.buffer, name: opts.fileName ?? 'upload.json' }
  }
  if (opts.filePath) {
    const abs = resolveImportPath(opts.filePath)
    const st = fs.statSync(abs)
    if (st.size > env.bankMaxImportMb * 1024 * 1024) {
      throw new ApiError(413, 'FILE_TOO_LARGE', `文件超过 ${env.bankMaxImportMb}MB 上限`)
    }
    return { buf: fs.readFileSync(abs), name: path.basename(abs) }
  }
  throw new ApiError(400, 'BAD_REQUEST', '必须提供 file 或 path 之一')
}

/* --------------------------------- 校验 ----------------------------------- */

interface ParseCtx {
  errors: Issue[]
  warnings: Issue[]
  warningCounts: Record<string, number>
  ids: Map<string, number>
  hashes: Map<string, string>
}

function push(list: Issue[], ctx: ParseCtx, issue: Issue) {
  list.push(issue)
  if (list === ctx.warnings) ctx.warningCounts[issue.code] = (ctx.warningCounts[issue.code] ?? 0) + 1
}

function E(ctx: ParseCtx, code: string, qid: string | null, message: string, field?: string, item?: number) {
  push(ctx.errors, ctx, { code, question_id: qid, message, field, item })
}

function W(ctx: ParseCtx, code: string, qid: string | null, message: string, field?: string, item?: number) {
  push(ctx.warnings, ctx, { code, question_id: qid, message, field, item })
}

function asLabels(input: unknown): ErrorLabel[] {
  const out: ErrorLabel[] = []
  if (!Array.isArray(input)) return out
  for (const raw of input) {
    const key = String(raw)
    const zh = LABEL_MAP[key] ?? (LABELS.has(key as ErrorLabel) ? (key as ErrorLabel) : null)
    if (zh && !out.includes(zh)) out.push(zh)
  }
  return out
}

function isIso(s: unknown): boolean {
  return typeof s === 'string' && !Number.isNaN(Date.parse(s))
}

/**
 * 校验并规范化一条题。返回 null 表示该条不可入库。
 * 校验先跑全量、统一汇总（§5.3 最后一条要求）。
 */
function validateOne(raw: unknown, item: number, ctx: ParseCtx): Question | null {
  if (!raw || typeof raw !== 'object') {
    E(ctx, 'E-SCHEMA-VERSION', null, '条目不是对象', undefined, item)
    return null
  }
  const q = raw as Record<string, unknown>
  const qid = typeof q.question_id === 'string' ? q.question_id.trim().toUpperCase() : ''

  if (!qid) {
    E(ctx, 'E-MISSING-ID', null, '缺少 question_id', 'question_id', item)
    return null
  }
  if (!ID_RE.test(qid)) E(ctx, 'E-BAD-ID', qid, `${qid} 不符合 ID 规则`, 'question_id', item)
  if (ctx.ids.has(qid)) E(ctx, 'E-DUP-ID', qid, `${qid} 在本批第 ${ctx.ids.get(qid)} 条已出现`, 'question_id', item)
  else ctx.ids.set(qid, item)

  if (q.schema_version !== '1.2') {
    E(ctx, 'E-SCHEMA-VERSION', qid, `schema_version 必须为 1.2（实际 ${String(q.schema_version)}）`, 'schema_version', item)
  }
  if (q.subject !== 'math') E(ctx, 'E-SUBJECT', qid, '当前仅支持 math', 'subject', item)
  if (typeof q.topic !== 'string' || !TOPICS.has(q.topic)) {
    E(ctx, 'E-TOPIC', qid, `topic=${String(q.topic)} 不在专题枚举`, 'topic', item)
  }
  const chapter = typeof q.chapter === 'string' ? q.chapter : ''
  if (chapter.length < 2 || chapter.length > 40) E(ctx, 'E-CHAPTER', qid, 'chapter 需 2–40 字', 'chapter', item)

  const kp = Array.isArray(q.knowledge_points) ? q.knowledge_points : []
  if (!kp.length || kp.length > 5 || kp.some((k) => typeof k !== 'string' || !k.trim())) {
    E(ctx, 'E-KP', qid, 'knowledge_points 需 1–5 个非空字符串', 'knowledge_points', item)
  }

  if (typeof q.question_type !== 'string' || !TYPES.has(q.question_type)) {
    E(ctx, 'E-TYPE', qid, `question_type=${String(q.question_type)} 非法`, 'question_type', item)
  }

  const stem = typeof q.stem === 'string' ? q.stem : ''
  if (stem.length < 10 || stem.length > 800) E(ctx, 'E-STEM', qid, 'stem 需 10–800 字', 'stem', item)
  const plain = typeof q.stem_plain === 'string' ? q.stem_plain : ''
  if (!plain) E(ctx, 'E-STEM', qid, 'stem_plain 为空', 'stem_plain', item)
  else if (plain.includes('$')) E(ctx, 'E-STEM', qid, 'stem_plain 不允许含 $', 'stem_plain', item)

  const options = Array.isArray(q.options) ? (q.options as { key?: unknown; text?: unknown }[]) : []
  const answer = typeof q.answer === 'string' ? q.answer.trim() : ''
  const isChoice = q.question_type === 'single_choice' || q.question_type === 'multi_choice'
  if (isChoice) {
    const keys = options.map((o) => String(o?.key ?? ''))
    const expect = keys.map((_, i) => String.fromCharCode(65 + i))
    if (options.length < 2 || options.length > 8) E(ctx, 'E-OPTIONS', qid, '选择题选项需 2–8 个', 'options', item)
    else if (keys.join('') !== expect.join('')) E(ctx, 'E-OPTIONS', qid, `选项 key 需从 A 连续（实际 ${keys.join('')}）`, 'options', item)
    else if (options.some((o) => typeof o.text !== 'string' || !o.text.trim())) {
      E(ctx, 'E-OPTIONS', qid, '存在空选项文本', 'options', item)
    }
    if (!answer) E(ctx, 'E-ANSWER', qid, 'answer 为空', 'answer', item)
    else {
      const letters = answer.split('').filter((c) => /[A-Z]/.test(c))
      if (letters.some((c) => !keys.includes(c))) E(ctx, 'E-ANSWER', qid, `答案 ${answer} 不在选项内`, 'answer', item)
      if (q.question_type === 'single_choice' && letters.length !== 1) E(ctx, 'E-ANSWER', qid, '单选题答案必须是一个字母', 'answer', item)
      if (q.question_type === 'multi_choice') {
        const sorted = [...letters].sort().join('')
        if (sorted !== letters.join('')) E(ctx, 'E-ANSWER', qid, '多选答案需字母升序', 'answer', item)
      }
    }
  } else {
    if (options.length) E(ctx, 'E-OPTIONS', qid, '非选择题 options 必须为空', 'options', item)
    if (!answer) E(ctx, 'E-ANSWER', qid, 'answer 为空', 'answer', item)
  }

  const analysis = typeof q.analysis === 'string' ? q.analysis : ''
  if (analysis.length < 30) E(ctx, 'E-ANALYSIS', qid, 'analysis 少于 30 字', 'analysis', item)

  const labels = asLabels(q.error_labels)
  if (!labels.length || labels.length > 3) E(ctx, 'E-LABELS', qid, 'error_labels 需 1–3 个七类错因', 'error_labels', item)

  const diff = q.difficulty
  if (diff !== 1 && diff !== 2 && diff !== 3) E(ctx, 'E-DIFFICULTY', qid, 'difficulty 只能是 1/2/3', 'difficulty', item)

  const source = (q.source ?? {}) as Record<string, unknown>
  if (!SOURCE_TYPES.has(String(source.type))) E(ctx, 'E-SOURCE', qid, 'source.type 非法', 'source.type', item)
  if (!('url' in source)) E(ctx, 'E-SOURCE', qid, 'source.url 必须显式给出（无则 null）', 'source.url', item)
  else if (source.url !== null && !/^https:\/\//.test(String(source.url))) {
    E(ctx, 'E-SOURCE', qid, 'source.url 必须 https 或 null', 'source.url', item)
  }
  const lic = typeof source.license_note === 'string' ? source.license_note : ''
  if (lic.length < 5 || lic.length > 120) E(ctx, 'E-SOURCE', qid, 'license_note 需 5–120 字', 'source.license_note', item)
  if (q.is_exam_question === true && !source.url) {
    W(ctx, 'W-EXAM-URL', qid, '真题未给出 source.url，仅作提示', 'source.url', item)
  }

  const sol = (q.standard_solution ?? {}) as Record<string, unknown>
  const nodes = Array.isArray(sol.nodes) ? (sol.nodes as Record<string, unknown>[]) : []
  if (sol.answer !== q.answer) E(ctx, 'E-SOLUTION', qid, 'standard_solution.answer 与顶层 answer 不一致', 'standard_solution.answer', item)
  if (nodes.length < 3 || nodes.length > 7) E(ctx, 'E-SOLUTION', qid, 'nodes 需 3–7 个', 'standard_solution.nodes', item)
  else {
    const ids = nodes.map((n) => String(n.node_id ?? ''))
    const expect = nodes.map((_, i) => `n${i + 1}`)
    if (ids.join(',') !== expect.join(',')) E(ctx, 'E-SOLUTION', qid, `node_id 需 n1…n${nodes.length} 连续（实际 ${ids.join(',')}）`, 'standard_solution.nodes', item)
  }

  const deriv = Array.isArray(q.full_derivation) ? (q.full_derivation as Record<string, unknown>[]) : []
  if (deriv.length < 3 || deriv.length > 12) E(ctx, 'E-DERIVATION', qid, 'full_derivation 需 3–12 段', 'full_derivation', item)
  else if (deriv.some((d) => !d || (!d.text && !d.latex))) {
    E(ctx, 'E-DERIVATION', qid, '存在空推导段', 'full_derivation', item)
  }

  if (!isIso(q.created_at) || !isIso(q.updated_at)) {
    E(ctx, 'E-TIME', qid, 'created_at / updated_at 需为 ISO 8601', 'created_at', item)
  } else if (Date.parse(String(q.updated_at)) < Date.parse(String(q.created_at))) {
    E(ctx, 'E-TIME', qid, 'updated_at 早于 created_at', 'updated_at', item)
  }

  const figures = Array.isArray(q.figures) ? q.figures : []
  if (stem.includes('如图') && !figures.length) E(ctx, 'E-FIGURE', qid, '题干含“如图”但 figures 为空', 'figures', item)

  const tags = Array.isArray(q.tags) ? q.tags.map((t) => String(t)) : []
  if (tags.length > 8) E(ctx, 'E-TAGS', qid, 'tags 最多 8 个', 'tags', item)
  if (tags.some((t) => /[A-Z\s]/.test(t))) {
    W(ctx, 'W-TAG-STYLE', qid, '标签含大写或空格，已按规范清洗', 'tags', item)
  }

  if (ctx.errors.some((e) => e.question_id === qid && e.item === item)) return null

  // 规范化（错因映射、题图 URL、tags 清洗）
  const normalized = normalizeQuestion(
    { ...(q as unknown as Question), question_id: qid, error_labels: labels, tags: tags.map((t) => t.trim().toLowerCase().replace(/\s+/g, '-')) },
    [],
  )

  const hash = contentHashOf(normalized)
  const prev = ctx.hashes.get(hash)
  if (prev) W(ctx, 'W-DUP-CONTENT', qid, `与 ${prev} 内容指纹相同（不自动合并）`, undefined, item)
  else ctx.hashes.set(hash, qid)

  return normalized
}

/* --------------------------------- 预检 ----------------------------------- */

function currentBankMap(): Map<string, Question> {
  const map = new Map<string, Question>()
  try {
    const raw = JSON.parse(fs.readFileSync(env.bankFile, 'utf8')) as unknown
    const list = Array.isArray(raw) ? raw : (raw as { items?: unknown[] }).items
    if (Array.isArray(list)) {
      for (const q of list) {
        const id = (q as Question)?.question_id
        if (id) map.set(String(id), q as Question)
      }
    }
  } catch {
    /* 现有库不存在或损坏：按空库处理（预检会算出 insert=全部） */
  }
  return map
}

export function preview(opts: {
  buffer?: Buffer
  fileName?: string
  filePath?: string
  mode?: string
  strict?: boolean
  operator: string
  ip?: string | null
}): PreviewResult {
  const { buf, name } = readInput(opts)
  const fileHash = sha256(buf)
  const jobId = nextJobId()
  const traceId = crypto.randomUUID()

  let parsed: unknown
  try {
    parsed = JSON.parse(buf.toString('utf8'))
  } catch (e) {
    throw new ApiError(400, 'BAD_JSON', '文件不是合法 JSON', (e as Error).message)
  }
  const list = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown[] })?.items
  if (!Array.isArray(list)) {
    throw new ApiError(400, 'BAD_JSON', '顶层必须是数组或 { items: [...] }')
  }
  if (list.length > env.bankMaxImportCount) {
    throw new ApiError(413, 'FILE_TOO_LARGE', `单批最多 ${env.bankMaxImportCount} 题（实际 ${list.length}）`)
  }

  const ctx: ParseCtx = {
    errors: [],
    warnings: [],
    warningCounts: {},
    ids: new Map(),
    hashes: new Map(),
  }
  const items: Question[] = []
  list.forEach((raw, i) => {
    const item = i + 1
    const q = validateOne(raw, item, ctx)
    if (q) items.push(q)
  })

  // 难度分布 W-DIFF-SKEW（1:2:1，±30%）
  if (items.length >= 10) {
    const d = [1, 2, 3].map((k) => items.filter((q) => q.difficulty === k).length / items.length)
    const target = [0.25, 0.5, 0.25]
    if (d.some((v, i) => Math.abs(v - target[i]) > target[i] * 0.3 + 0.1)) {
      W(ctx, 'W-DIFF-SKEW', null, `难度分布 ${d.map((v) => (v * 100).toFixed(0) + '%').join('/')} 偏离 25/50/25`)
    }
  }

  const existing = currentBankMap()
  const previewCounts = { insert: 0, update: 0, unchanged: 0, skip: 0 }
  const duplicatePairs: [string, string][] = []
  for (const q of items) {
    const old = existing.get(q.question_id)
    if (!old) previewCounts.insert++
    else if (contentHashOf(old) === contentHashOf(q)) previewCounts.unchanged++
    else previewCounts.update++
  }
  for (const [hash, qid] of ctx.hashes) {
    const twin = items.find((q) => contentHashOf(q) === hash && q.question_id !== qid)
    if (twin) duplicatePairs.push([qid, twin.question_id])
  }

  const strict = Boolean(opts.strict)
  const blocking = ctx.errors.length + (strict ? ctx.warnings.length : 0)

  const schemaVersion = list.length && typeof (list[0] as Record<string, unknown>)?.schema_version === 'string'
    ? String((list[0] as Record<string, unknown>).schema_version)
    : null

  // 暂存规范化结果（commit 不再要求重传文件）
  ensureDir(stagingDir())
  if (!blocking) {
    atomicWrite(path.join(stagingDir(), `${jobId}.json`), JSON.stringify(items, null, 2) + '\n')
  }

  const job: JobRecord = {
    job_id: jobId,
    trace_id: traceId,
    file_name: name,
    file_hash: fileHash,
    schema_version: schemaVersion,
    status: 'previewed',
    mode: opts.mode && MODES.has(opts.mode) ? opts.mode : null,
    operator: opts.operator,
    ip: maskIp(opts.ip ?? null),
    total: list.length,
    valid: items.length,
    counts: { ...previewCounts, failed: list.length - items.length },
    backup_file: null,
    report_file: null,
    error: null,
    started_at: null,
    finished_at: null,
    created_at: nowIso(),
  }
  loadJobs().push(job)
  saveJobs()

  appendAudit({
    level: blocking ? 'warn' : 'info',
    event: 'bank.import.preview',
    job_id: jobId,
    trace_id: traceId,
    operator: opts.operator,
    ip: job.ip,
    file_name: name,
    file_hash: fileHash,
    counts: { total: list.length, valid: items.length, errors: ctx.errors.length, warnings: ctx.warnings.length },
    duration_ms: 0,
  })

  if (blocking) {
    logger.warn({ jobId, errors: ctx.errors.length, warnings: ctx.warnings.length }, '题库预检未通过')
    return {
      job_id: jobId,
      trace_id: traceId,
      file_name: name,
      file_hash: fileHash,
      schema_version: schemaVersion,
      total: list.length,
      valid: items.length,
      errors: ctx.errors,
      warnings: ctx.warnings,
      warning_counts: ctx.warningCounts,
      duplicate_pairs: duplicatePairs,
      preview: previewCounts,
    }
  }

  return {
    job_id: jobId,
    trace_id: traceId,
    file_name: name,
    file_hash: fileHash,
    schema_version: schemaVersion,
    total: list.length,
    valid: items.length,
    errors: ctx.errors,
    warnings: ctx.warnings,
    warning_counts: ctx.warningCounts,
    duplicate_pairs: duplicatePairs,
    preview: previewCounts,
  }
}

/* --------------------------------- 提交 ----------------------------------- */

function backupCurrent(): { file: string; hash: string } {
  ensureDir(env.bankBackupDir)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')
  const name = `questions.${stamp}.json`
  const target = path.join(env.bankBackupDir, name)
  const content = fs.existsSync(env.bankFile) ? fs.readFileSync(env.bankFile) : Buffer.from('[]\n')
  fs.writeFileSync(target, content)
  return { file: name, hash: sha256(content) }
}

function pruneBackups() {
  try {
    const files = fs
      .readdirSync(env.bankBackupDir)
      .filter((f) => /^questions\..+\.json$/.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(env.bankBackupDir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const extra of files.slice(env.bankBackupKeep)) {
      // 不物理删除历史快照（需求 §11.5）；超出保留份数只记录，交给运维确认
      logger.warn({ file: extra.f }, '快照份数超过 BACKUP_KEEP，未自动删除')
    }
  } catch {
    /* 目录为空等 */
  }
}

export function commit(jobId: string, mode: string, confirm: boolean, operator: string): { job_id: string; status: string } {
  if (confirm !== true) throw new ApiError(400, 'CONFIRM_REQUIRED', '必须显式传 confirm=true 才能提交')
  if (!MODES.has(mode)) throw new ApiError(400, 'BAD_REQUEST', 'mode 只能是 skip / update / upsert')
  if (activeJob) throw new ApiError(409, 'IMPORT_IN_PROGRESS', '已有导入任务在执行', `当前任务 ${activeJob}`)

  const job = getJob(jobId)
  if (job.status === 'succeeded' || job.status === 'rolled_back') {
    throw new ApiError(409, 'JOB_NOT_ROLLBACKABLE', '该任务已结束，请重新预检', `status=${job.status}`)
  }
  const staging = path.join(stagingDir(), `${jobId}.json`)
  if (!fs.existsSync(staging)) {
    throw new ApiError(400, 'BAD_REQUEST', '预检结果不存在或已被清理，请重新预检')
  }
  const incoming = JSON.parse(fs.readFileSync(staging, 'utf8')) as Question[]
  if (!incoming.length) throw new ApiError(422, 'NOTHING_TO_IMPORT', '本次没有可导入的题目')

  activeJob = jobId
  const started = Date.now()
  job.status = 'running'
  job.mode = mode
  job.operator = operator
  job.started_at = nowIso()
  saveJobs()

  const counts: ImportCounts = { insert: 0, update: 0, unchanged: 0, skip: 0, failed: 0 }
  let backup: { file: string; hash: string } | null = null
  try {
    // 1) 备份
    backup = backupCurrent()
    job.backup_file = backup.file
    pruneBackups()

    // 2) 合并（不物理删除；update 保留运行态字段）
    const existing = currentBankMap()
    const merged = new Map<string, Question>(existing)
    for (const q of incoming) {
      const old = existing.get(q.question_id)
      if (!old) {
        merged.set(q.question_id, q)
        counts.insert++
        continue
      }
      const same = contentHashOf(old) === contentHashOf(q)
      if (same) {
        counts.unchanged++
        if (mode === 'upsert') merged.set(q.question_id, { ...q, review_status: old.review_status ?? q.review_status })
        continue
      }
      if (mode === 'skip') {
        counts.skip++
        continue
      }
      merged.set(q.question_id, { ...q, review_status: old.review_status ?? q.review_status })
      counts.update++
    }

    const payload = [...merged.values()].sort((a, b) => (a.question_id < b.question_id ? -1 : 1))
    if (!payload.length) throw new ApiError(422, 'NOTHING_TO_IMPORT', '合并后题库为空')

    // 3) 写临时文件并回读校验
    ensureDir(path.dirname(env.bankFile))
    const tmp = `${env.bankFile}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n')
    const check = JSON.parse(fs.readFileSync(tmp, 'utf8')) as Question[]
    if (check.length !== payload.length) throw new Error(`临时集合条数不一致 ${check.length} != ${payload.length}`)
    const idSet = new Set(check.map((q) => q.question_id))
    if (idSet.size !== check.length) throw new Error('临时集合存在重复 question_id')

    // 4) 原子替换 + 重载
    fs.renameSync(tmp, env.bankFile)
    const status = reloadBank()
    if (!status.ok) throw new Error(`重载失败：${status.error}`)

    // 5) 抽样验证（前 10 条逐字段比对关键字段）
    const written = JSON.parse(fs.readFileSync(env.bankFile, 'utf8')) as Question[]
    const actual = new Map(written.map((q) => [q.question_id, q]))
    const sample = incoming.slice(0, 10)
    for (const q of sample) {
      const got = actual.get(q.question_id)
      if (!got || got.stem !== q.stem || got.answer !== q.answer || got.analysis !== q.analysis) {
        throw new Error(`抽样验证失败 ${q.question_id}`)
      }
    }

    job.status = 'succeeded'
    job.counts = counts
    job.finished_at = nowIso()
    job.error = null

    // 6) 报告
    ensureDir(reportsDir())
    const report = {
      job_id: jobId,
      trace_id: job.trace_id,
      file_name: job.file_name,
      file_hash: job.file_hash,
      mode,
      operator,
      counts,
      total_after: status.count,
      backup_file: backup.file,
      backup_sha256: backup.hash,
      bank_sha256: status.sha256,
      verified_sample: sample.map((q) => q.question_id),
      started_at: job.started_at,
      finished_at: job.finished_at,
      duration_ms: Date.now() - started,
    }
    job.report_file = `${jobId}.json`
    atomicWrite(path.join(reportsDir(), `${jobId}.json`), JSON.stringify(report, null, 2) + '\n')

    saveJobs()
    appendAudit({
      level: 'info',
      event: 'bank.import.commit',
      job_id: jobId,
      trace_id: job.trace_id,
      operator,
      file_hash: job.file_hash,
      mode,
      counts,
      total_after: status.count,
      duration_ms: Date.now() - started,
    })
    logger.info({ jobId, counts, total: status.count }, '题库导入完成')
    return { job_id: jobId, status: 'succeeded' }
  } catch (e) {
    const msg = (e as Error).message
    job.status = 'failed'
    job.finished_at = nowIso()
    job.error = { code: e instanceof ApiError ? e.code : 'INTERNAL', message: msg }
    job.counts = counts
    saveJobs()
    appendAudit({
      level: 'error',
      event: 'bank.import.commit',
      job_id: jobId,
      trace_id: job.trace_id,
      operator,
      mode,
      counts,
      error: msg,
      duration_ms: Date.now() - started,
    })
    logger.error({ err: e, jobId }, '题库导入失败')
    if (e instanceof ApiError) throw e
    throw new ApiError(500, 'INTERNAL', '导入失败，正式题库未被切换', msg)
  } finally {
    try {
      fs.rmSync(`${env.bankFile}.tmp.${process.pid}`, { force: true })
    } catch {
      /* 已 rename 成功则不存在 */
    }
    activeJob = null
  }
}

/* --------------------------------- 回滚 ----------------------------------- */

export function rollback(jobId: string, confirm: boolean, operator: string): { job_id: string; status: string; restored_from: string } {
  if (confirm !== true) throw new ApiError(400, 'CONFIRM_REQUIRED', '必须显式传 confirm=true 才能回滚')
  if (activeJob) throw new ApiError(409, 'IMPORT_IN_PROGRESS', '已有导入任务在执行', `当前任务 ${activeJob}`)
  const job = getJob(jobId)
  if (job.status !== 'succeeded' || !job.backup_file) {
    throw new ApiError(409, 'JOB_NOT_ROLLBACKABLE', '该任务不可回滚', `status=${job.status}`)
  }
  const backupPath = path.join(env.bankBackupDir, job.backup_file)
  if (!fs.existsSync(backupPath)) {
    throw new ApiError(409, 'JOB_NOT_ROLLBACKABLE', '快照文件已不存在', backupPath)
  }

  activeJob = jobId
  try {
    const content = fs.readFileSync(backupPath)
    const parsed = JSON.parse(content.toString('utf8')) as unknown
    if (!Array.isArray(parsed)) throw new Error('快照不是数组')
    const tmp = `${env.bankFile}.tmp.${process.pid}`
    fs.writeFileSync(tmp, content)
    fs.renameSync(tmp, env.bankFile)
    const status = reloadBank()
    if (!status.ok) throw new Error(`回滚后重载失败：${status.error}`)

    job.status = 'rolled_back'
    job.finished_at = nowIso()
    saveJobs()
    appendAudit({
      level: 'warn',
      event: 'bank.import.rollback',
      job_id: jobId,
      trace_id: job.trace_id,
      operator,
      restored_from: job.backup_file,
      total_after: status.count,
    })
    return { job_id: jobId, status: 'rolled_back', restored_from: job.backup_file }
  } finally {
    activeJob = null
  }
}

/* --------------------------------- 统计 ----------------------------------- */

export function bankStats() {
  const items = (() => {
    try {
      const raw = JSON.parse(fs.readFileSync(env.bankFile, 'utf8')) as unknown
      const list = Array.isArray(raw) ? raw : (raw as { items?: unknown[] }).items
      return Array.isArray(list) ? (list as Question[]) : []
    } catch {
      return [] as Question[]
    }
  })()
  const count = (fn: (q: Question) => string | number) =>
    items.reduce<Record<string, number>>((acc, q) => {
      const k = String(fn(q))
      acc[k] = (acc[k] ?? 0) + 1
      return acc
    }, {})
  const top = (map: Record<string, number>, n = 10) =>
    Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, v]) => ({ key: k, count: v }))

  const labelCount: Record<string, number> = {}
  for (const q of items) for (const l of q.error_labels ?? []) labelCount[l] = (labelCount[l] ?? 0) + 1
  const tagCount: Record<string, number> = {}
  for (const q of items) for (const t of q.tags ?? []) tagCount[t] = (tagCount[t] ?? 0) + 1

  return {
    file: env.bankFile,
    total: items.length,
    bytes: fs.existsSync(env.bankFile) ? fs.statSync(env.bankFile).size : 0,
    sha256: fs.existsSync(env.bankFile) ? sha256(fs.readFileSync(env.bankFile)) : null,
    by_topic: count((q) => q.topic),
    by_difficulty: count((q) => q.difficulty),
    by_type: count((q) => q.question_type ?? 'unknown'),
    figures: items.reduce((n, q) => n + (q.figures?.length ?? 0), 0),
    exam_questions: items.filter((q) => q.is_exam_question).length,
    top_error_labels: top(labelCount, 7),
    top_tags: top(tagCount, 5),
    recent_jobs: listJobs(10),
    active_job: activeJob,
  }
}
