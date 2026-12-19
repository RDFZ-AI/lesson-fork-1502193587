import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AsyncLocalStorage } from 'node:async_hooks'
import { APP_ROOT, ensureDirs } from '../env'
import { lessonRequests, runtime, currentRequest } from '../host'
import { ApiError } from '../lib/errors'
import type { ConfirmedSolution, GradeResult, LocateResult, RecognizeResult, TaskState } from '../types'

export interface UserRec {
  user_id: string; email: string; display_name: string; password_hash: string; password_salt: string; created_at: string
  token_version?: number; refresh_jti?: string | null
}
export interface ImageRec {
  image_id: string; owner_id: string; file: string; uri: string; width: number; height: number; bytes: number
  sha256: string; phash: string | null; mime: string; sample_id: string | null; is_exam_question: boolean; created_at: string
}
export interface RecognitionRec extends RecognizeResult {
  image_id: string; owner_id: string; sample_id: string | null; created_at: string
}
export interface GradingRec {
  task_id: string; confirm_id: string; owner_id: string; result: GradeResult
  derivation: { text: string; latex: string | null }[]; created_at: string
  source?: 'ocr' | 'copy'; copied_from?: string | null
}
export interface NoteRec { grade_task_id: string; owner_id: string; note: string; updated_at: string }
export interface LocateRec { confirm_id: string; owner_id: string; result: LocateResult; created_at: string }
export interface RecordSummary {
  task_id: string; created_at: string; overall: string; primary_label: string | null; first_error_step: number | null
  question_id: string | null; method: string; stem_snippet: string; source_type: string
}
export interface ReviewScheduleRec {
  grade_task_id: string; owner_id: string; question_id: string | null; stage: number; due_at: string
  last_reviewed_at: string | null; review_count: number; status: string; created_at: string
}
export interface ReviewAttemptRec {
  attempt_id: string; owner_id: string; grade_task_id: string; image_id: string | null; confirm_id: string | null
  node_judgement: { node_id: string; verdict: string; evidence: string; judge_mode?: string }[]
  overall: string; stage_before: number | null; stage_after: number | null; created_at: string
}
export interface FeynmanSessionRec {
  session_id: string; owner_id: string; grade_task_id: string; question_id: string | null; template_version: string
  state: 'pending' | 'reviewing' | 'mastered'; rounds_planned: number; rounds_done: number
  mastery_confidence: number | null; mastery_probability: number | null; memorized_recitation: boolean
  patched: boolean; created_at: string; finished_at: string | null
}
export interface FeynmanRoundRec {
  round_id: string; session_id: string; idx: number; q_text: string; q_template_id: string | null; a_text: string | null
  input_mode: 'text' | 'voice' | null; round_kind: 'ask' | 'reask'; reask_of: string | null; probe_type: string | null
  jargon_flag: boolean; score: { concept: number; condition: number; causality: number; completeness: number } | null
  verdict: string | null; effective_verdict: string | null; gap: string | null; created_at: string
  /** 语音作答对应的 ASR 转写记录 id（asr_utterances.utterance_id） */
  audio_ref?: string | null
}
export interface AsrUtteranceRec {
  utterance_id: string; owner_id: string
  text: string; model: string
  input_mode: 'voice'
  mime: string; bytes: number; sha256: string
  audio_blob_key: string | null; audio_file: string | null
  source: 'feynman' | 'standalone'
  session_id: string | null; round_id: string | null
  created_at: string; archived_at: string | null
}
export interface ReviewStateRec {
  owner_id: string; scope: 'question' | 'node'; target_id: string; state: 'pending' | 'reviewing' | 'mastered'
  mastery_confidence: number | null; consecutive_fail: number; memorized_flag: boolean; updated_at: string
}
export interface PdfRecordRec {
  pdf_id: string; owner_id: string; kind: 'single' | 'bundle'; scope: string[]; status: string; url: string | null
  pages: number | null; bytes: number | null; content_hash: string | null; template_version: string; render_version: string
  data_version: number; generated_at: string; error: string | null
}
export interface BatchRec {
  batch_id: string; owner_id: string; source_type: 'pdf' | 'images'; page_count: number; status: string; payload: any; created_at: string
}
export interface BatchCandidateRec {
  cand_id: string; batch_id: string; owner_id: string; page_idx: number; bbox: [number, number, number, number]
  question_no: string | null; stem_text: string; stem_hash: string; dup_of: string | null; ocr_conf: number; kg: string[]
  state: 'pending' | 'accepted' | 'skipped' | 'merged'; question_id: string | null; created_at: string
}
export interface CopyAttemptRec {
  copy_id: string; owner_id: string; grade_task_id: string
  question_id: string | null; stem: string; knowledge_points: string[]
  image_id: string | null; steps_count: number; grading: GradeResult | null; created_at: string
}
export interface FeynmanProbeRec {
  probe_id: string; owner_id: string; grade_task_id: string; question_id: string | null
  probe_text: string; target_error: string; key_idea: string; difficulty: 1 | 2 | 3
  probe_type: string; source: 'ai' | 'template'; template_id: string | null; created_at: string
}

type GradeFilter = { labels?: string[]; overall?: string; limit?: number; offset?: number }
const tableKeys: Record<string, string[]> = {
  users: ['user_id'], images: ['image_id'], tasks: ['task_id'], recognitions: ['task_id'],
  confirmations: ['confirm_id'], locates: ['confirm_id'], gradings: ['task_id'], notes: ['grade_task_id'],
  review_schedules: ['grade_task_id'], review_attempts: ['attempt_id'], feynman_sessions: ['session_id'],
  feynman_rounds: ['round_id'], review_states: ['owner_id', 'scope', 'target_id'], pdf_records: ['pdf_id'],
  batches: ['batch_id'], batch_candidates: ['cand_id'], copy_attempts: ['copy_id'], feynman_probes: ['probe_id'],
  asr_utterances: ['utterance_id'],
}
const tables = Object.keys(tableKeys)
function rowKey(table: string, row: any): string {
  const values = tableKeys[table].map(key => row[key])
  if (values.some(value => typeof value !== 'string' || !value)) {
    throw new ApiError(503, 'STORAGE_CORRUPT', '记录主键无效，拒绝覆盖')
  }
  return JSON.stringify(values)
}
function indexed(table: string, rows: any[]): Map<string, any> {
  const result = new Map<string, any>()
  for (const row of rows) {
    const key = rowKey(table, row)
    if (result.has(key)) throw new ApiError(503, 'STORAGE_CORRUPT', '记录主键重复，拒绝覆盖')
    result.set(key, row)
  }
  return result
}
class Repo {
  private data: any
  private baseline: any
  private file: string
  constructor(readonly directory: string, private readonly staged = false) {
    ensureDirs(directory)
    this.file = path.join(directory, 'db.json')
    this.reload()
    this.baseline = structuredClone(this.data)
  }
  reload() {
    let loaded: any = {}
    if (fs.existsSync(this.file)) {
      try { loaded = JSON.parse(fs.readFileSync(this.file, 'utf8')) }
      catch { throw new ApiError(503, 'STORAGE_CORRUPT', '数据文件损坏，拒绝覆盖') }
    }
    this.data = { version: 1, ...loaded }
    for (const table of tables) {
      if (this.data[table] === undefined) this.data[table] = []
      if (!Array.isArray(this.data[table])) throw new ApiError(503, 'STORAGE_CORRUPT', '数据表格式错误，拒绝覆盖')
    }
    const journal = path.join(this.directory, 'notes.journal')
    if (fs.existsSync(journal)) {
      for (const line of fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean)) {
        try {
          const e = JSON.parse(line)
          if (e.t !== 'note') continue
          const existing = this.getNote(e.grade_task_id)
          if (existing && existing.updated_at > e.at) continue
          const note = { grade_task_id: e.grade_task_id, owner_id: e.owner_id, note: e.note, updated_at: e.at }
          if (existing) Object.assign(existing, note)
          else this.data.notes.push(note)
        } catch { /* 保留损坏日志原件 */ }
      }
    }
  }
  private save() {
    if (this.staged) return
    const tmp = this.file + '.' + crypto.randomUUID() + '.tmp'
    try {
      const fd = fs.openSync(tmp, 'wx')
      try { fs.writeFileSync(fd, JSON.stringify(this.data)); fs.fsyncSync(fd) }
      finally { fs.closeSync(fd) }
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.bak')
      fs.renameSync(tmp, this.file)
    } catch {
      throw new ApiError(503, 'STORAGE_BUSY', '存储写入失败，请稍后重试')
    } finally { fs.rmSync(tmp, { force: true }) }
  }
  // 调用者必须已持有 SDK 短写锁。逐条比较原快照，合并到刚读取的最新数据。
  commit() {
    const latest = new Repo(this.directory)
    let changed = false
    for (const table of tables) {
      const before = indexed(table, this.baseline[table])
      const after = indexed(table, this.data[table])
      const current = indexed(table, latest.data[table])
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const oldRow = before.get(key)
        const nextRow = after.get(key)
        if (isDeepStrictEqual(oldRow, nextRow)) continue
        const currentRow = current.get(key)
        if (isDeepStrictEqual(currentRow, nextRow)) continue
        if (!isDeepStrictEqual(currentRow, oldRow)) {
          throw new ApiError(409, 'STORAGE_CONFLICT', '同一记录已被其他操作更新，请重新读取后再操作')
        }
        if (nextRow === undefined) current.delete(key)
        else current.set(key, structuredClone(nextRow))
        changed = true
      }
      latest.data[table] = [...current.values()]
    }
    if (changed) latest.save()
    this.baseline = structuredClone(this.data)
  }
  private tx<T>(run: () => T): T {
    const before = structuredClone(this.data)
    try { const result = run(); this.save(); return result }
    catch (error) { this.data = before; throw error }
  }
  private byId(table: string, key: string, id: string): any { return this.data[table].find((r: any) => r[key] === id) }
  private put(table: string, key: string, rec: any) {
    this.tx(() => {
      const i = this.data[table].findIndex((r: any) => r[key] === rec[key])
      if (i >= 0) this.data[table][i] = { ...rec }
      else this.data[table].push({ ...rec })
    })
  }
  private patch(table: string, key: string, id: string, patch: any) {
    const row = this.byId(table, key, id)
    if (row) this.tx(() => Object.assign(row, patch))
  }
  async settle(): Promise<void> { /* 请求快照由 withRepository 在响应返回前统一合并落盘。 */ }
  close() { /* 无后台写入或常驻锁。 */ }
  seedDemoUser(): UserRec {
    return this.findUserByEmail('demo@cuoti.local') ?? this.createUser({ email: 'demo@cuoti.local', display_name: '演示同学', password: 'demo1234', user_id: 'u_demo' })
  }
  findUserByEmail(email: string): UserRec | undefined { return this.data.users.find((u: UserRec) => u.email.toLowerCase() === email.toLowerCase()) }
  findUserByEmailInsensitive(email: string): UserRec | undefined { return this.findUserByEmail(email) }
  findUserById(id: string): UserRec | undefined { return this.byId('users', 'user_id', id) }
  createUser(input: { email: string; display_name: string; password: string; user_id?: string }): UserRec {
    const salt = crypto.randomBytes(16).toString('hex')
    const rec: UserRec = { user_id: input.user_id ?? `u_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      email: input.email.trim(), display_name: input.display_name.trim() || input.email.split('@')[0],
      password_hash: hashPassword(input.password, salt), password_salt: salt, created_at: nowIso() }
    this.tx(() => this.data.users.push(rec))
    return rec
  }
  countUsers(): number { return this.data.users.length }
  tokenVersion(id: string): number { return Number(this.findUserById(id)?.token_version ?? 0) }
  bumpTokenVersion(id: string): number {
    const next = this.tokenVersion(id) + 1
    if (!this.findUserById(id)) return 0
    this.patch('users', 'user_id', id, { token_version: next, refresh_jti: null }); return next
  }
  setRefreshJti(id: string, hash: string | null) { this.patch('users', 'user_id', id, { refresh_jti: hash }) }
  getRefreshJti(id: string): string | null { return this.findUserById(id)?.refresh_jti ?? null }
  insertImage(rec: ImageRec) { this.put('images', 'image_id', rec) }
  getImage(id: string): ImageRec | undefined { return this.byId('images', 'image_id', id) }
  getImageOwned(id: string, owner: string): ImageRec | undefined { return this.data.images.find((r: ImageRec) => r.image_id === id && r.owner_id === owner) }
  findDuplicate(owner: string, sha: string, phash: string | null, sample: string | null): ImageRec | undefined {
    const rows: ImageRec[] = this.data.images.filter((r: ImageRec) => r.owner_id === owner && (r.sample_id ?? '') === (sample ?? '')).sort((a: ImageRec, b: ImageRec) => b.created_at.localeCompare(a.created_at))
    return rows.find(r => r.sha256 === sha) ?? (phash ? rows.filter(r => r.phash).slice(0, 50).find(r => phashDistance(r.phash!, phash) <= 5) : undefined)
  }
  setImageExamFlag(id: string, owner: string, flag: boolean) { if (this.getImageOwned(id, owner)) this.patch('images', 'image_id', id, { is_exam_question: flag }) }
  upsertTask(task: TaskState) { this.put('tasks', 'task_id', task) }
  upsertTaskProgress(task: TaskState) {
    const row = this.byId('tasks', 'task_id', task.task_id)
    if (row) Object.assign(row, task)
  }
  getTask(id: string): TaskState | undefined { const r = this.byId('tasks', 'task_id', id); return r ? { ...r } : undefined }
  insertRecognition(rec: RecognitionRec) { this.put('recognitions', 'task_id', rec) }
  getRecognition(id: string): RecognitionRec | undefined { return this.byId('recognitions', 'task_id', id) }
  insertConfirmation(sol: ConfirmedSolution) { this.put('confirmations', 'confirm_id', sol) }
  getConfirmation(id: string): ConfirmedSolution | undefined { return this.byId('confirmations', 'confirm_id', id) }
  listConfirmationsByTask(id: string): ConfirmedSolution[] { return this.data.confirmations.filter((r: ConfirmedSolution) => r.task_id === id).sort((a: ConfirmedSolution, b: ConfirmedSolution) => a.version - b.version) }
  insertLocate(rec: LocateRec) { this.put('locates', 'confirm_id', rec) }
  getLocate(id: string): LocateResult | undefined { return this.byId('locates', 'confirm_id', id)?.result }
  insertGrading(rec: GradingRec, stemSnippet: string) {
    const r = rec.result
    this.put('gradings', 'task_id', { ...rec, overall: r.overall, primary_label: r.error_localization.primary_label,
      first_error_step: r.error_localization.first_error_step, question_id: r.provenance.question_id,
      method: r.method, stem_snippet: stemSnippet, source_type: r.provenance.source_type })
  }
  private filteredGradings(owner: string, opts: GradeFilter = {}): any[] {
    return this.data.gradings.filter((r: any) => r.owner_id === owner && (r.source ?? 'ocr') !== 'copy')
      .filter((r: any) => !opts.labels?.length || opts.labels.includes(r.primary_label))
      .filter((r: any) => !opts.overall || opts.overall === r.overall)
  }
  countGradings(owner: string, opts: GradeFilter = {}): number { return this.filteredGradings(owner, opts).length }
  getGrading(id: string): GradingRec | undefined { return this.byId('gradings', 'task_id', id) }
  findGradingByConfirm(id: string, owner: string): GradingRec | undefined { return this.data.gradings.find((r: GradingRec) => r.confirm_id === id && r.owner_id === owner) }
  listGradings(owner: string, opts: GradeFilter = {}): RecordSummary[] {
    const offset = Math.max(0, opts.offset ?? 0)
    return this.filteredGradings(owner, opts).sort((a: any, b: any) => b.created_at.localeCompare(a.created_at))
      .slice(offset, offset + Math.min(10000, opts.limit ?? 50)).map(r => ({ task_id: r.task_id, created_at: r.created_at,
        overall: r.overall, primary_label: r.primary_label, first_error_step: r.first_error_step, question_id: r.question_id,
        method: r.method, stem_snippet: r.stem_snippet, source_type: r.source_type }))
  }
  labelCounts(owner: string): { label: string; count: number }[] {
    const counts = new Map<string, number>()
    for (const r of this.filteredGradings(owner)) if (r.primary_label) counts.set(r.primary_label, (counts.get(r.primary_label) ?? 0) + 1)
    return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count)
  }
  overallCounts(owner: string): { overall: string; count: number }[] {
    const counts = new Map<string, number>()
    for (const r of this.filteredGradings(owner)) counts.set(r.overall, (counts.get(r.overall) ?? 0) + 1)
    return [...counts].map(([overall, count]) => ({ overall, count }))
  }
  getNote(id: string): NoteRec | undefined { return this.byId('notes', 'grade_task_id', id) }
  upsertNote(id: string, owner: string, note: string) { this.put('notes', 'grade_task_id', { grade_task_id: id, owner_id: owner, note, updated_at: nowIso() }) }
  ensureSchedule(id: string, owner: string, question: string | null, dueAt?: string) {
    if (this.getSchedule(id)) return
    this.put('review_schedules', 'grade_task_id', { grade_task_id: id, owner_id: owner, question_id: question,
      stage: 0, due_at: dueAt ?? new Date(Date.now() + 86400000).toISOString(), last_reviewed_at: null,
      review_count: 0, status: 'pending', created_at: nowIso() })
  }
  getSchedule(id: string): ReviewScheduleRec | undefined { return this.byId('review_schedules', 'grade_task_id', id) }
  listSchedules(owner: string): ReviewScheduleRec[] {
    return this.data.review_schedules.filter((r: ReviewScheduleRec) => r.owner_id === owner)
      .sort((a: ReviewScheduleRec, b: ReviewScheduleRec) => a.due_at.localeCompare(b.due_at))
  }
  listDueSchedules(owner: string, before: string): ReviewScheduleRec[] {
    return this.data.review_schedules.filter((r: ReviewScheduleRec) => r.owner_id === owner && r.due_at <= before && r.status !== 'paused')
      .sort((a: ReviewScheduleRec, b: ReviewScheduleRec) => a.due_at.localeCompare(b.due_at)).slice(0, 200)
  }
  advanceSchedule(id: string, passed: boolean, intervals: number[]) {
    const row = this.getSchedule(id)
    if (!row) return
    const stage = passed ? Math.min(row.stage + 1, intervals.length - 1) : 0
    this.patch('review_schedules', 'grade_task_id', id, { stage, due_at: new Date(Date.now() + intervals[stage] * 86400000).toISOString(), last_reviewed_at: nowIso(), review_count: row.review_count + 1 })
  }
  insertAttempt(rec: ReviewAttemptRec) { this.tx(() => this.data.review_attempts.push({ ...rec })) }
  listAttempts(owner: string, id: string): ReviewAttemptRec[] {
    return this.data.review_attempts.filter((r: ReviewAttemptRec) => r.owner_id === owner && r.grade_task_id === id)
      .sort((a: ReviewAttemptRec, b: ReviewAttemptRec) => b.created_at.localeCompare(a.created_at))
  }
  insertSession(rec: FeynmanSessionRec) { this.tx(() => this.data.feynman_sessions.push({ ...rec })) }
  updateSession(id: string, patch: Partial<FeynmanSessionRec>) { this.patch('feynman_sessions', 'session_id', id, patch) }
  getSession(id: string): FeynmanSessionRec | undefined { return this.byId('feynman_sessions', 'session_id', id) }
  listSessions(owner: string, id?: string): FeynmanSessionRec[] {
    const rows = this.data.feynman_sessions.filter((r: FeynmanSessionRec) => r.owner_id === owner && (!id || r.grade_task_id === id))
      .sort((a: FeynmanSessionRec, b: FeynmanSessionRec) => b.created_at.localeCompare(a.created_at))
    return id ? rows : rows.slice(0, 100)
  }
  insertRound(rec: FeynmanRoundRec) { this.tx(() => this.data.feynman_rounds.push({ ...rec })) }
  updateRound(id: string, patch: Partial<FeynmanRoundRec>) { this.patch('feynman_rounds', 'round_id', id, patch) }
  listRounds(id: string): FeynmanRoundRec[] { return this.data.feynman_rounds.filter((r: FeynmanRoundRec) => r.session_id === id).sort((a: FeynmanRoundRec, b: FeynmanRoundRec) => a.idx - b.idx) }
  insertAsrUtterance(rec: AsrUtteranceRec) { this.tx(() => this.data.asr_utterances.push({ ...rec })) }
  getAsrUtterance(id: string): AsrUtteranceRec | undefined { return this.byId('asr_utterances', 'utterance_id', id) }
  listAsrUtterances(owner: string, opts: { limit?: number } = {}): AsrUtteranceRec[] {
    const limit = Math.min(1000, Math.max(1, opts.limit ?? 100))
    return this.data.asr_utterances.filter((r: AsrUtteranceRec) => r.owner_id === owner)
      .sort((a: AsrUtteranceRec, b: AsrUtteranceRec) => b.created_at.localeCompare(a.created_at)).slice(0, limit)
  }
  upsertState(rec: ReviewStateRec) {
    this.tx(() => {
      const row = this.data.review_states.find((r: ReviewStateRec) => r.owner_id === rec.owner_id && r.scope === rec.scope && r.target_id === rec.target_id)
      if (row) Object.assign(row, rec)
      else this.data.review_states.push({ ...rec })
    })
  }
  getState(owner: string, scope: string, id: string): ReviewStateRec | undefined { return this.data.review_states.find((r: ReviewStateRec) => r.owner_id === owner && r.scope === scope && r.target_id === id) }
  listStates(owner: string): ReviewStateRec[] { return this.data.review_states.filter((r: ReviewStateRec) => r.owner_id === owner) }
  insertPdf(rec: PdfRecordRec) { this.put('pdf_records', 'pdf_id', rec) }
  getPdf(id: string, owner: string): PdfRecordRec | undefined { return this.data.pdf_records.find((r: PdfRecordRec) => r.pdf_id === id && r.owner_id === owner) }
  findPdfByHash(owner: string, hash: string): PdfRecordRec | undefined {
    return this.data.pdf_records.filter((r: PdfRecordRec) => r.owner_id === owner && r.content_hash === hash
      && (r.status === 'ok' || r.status === 'html_only'))
      .sort((a: PdfRecordRec, b: PdfRecordRec) => b.generated_at.localeCompare(a.generated_at))[0]
  }
  listPdfs(owner: string): PdfRecordRec[] { return this.data.pdf_records.filter((r: PdfRecordRec) => r.owner_id === owner).sort((a: PdfRecordRec, b: PdfRecordRec) => b.generated_at.localeCompare(a.generated_at)).slice(0, 50) }
  insertBatch(rec: BatchRec) { this.tx(() => this.data.batches.push({ ...rec })) }
  updateBatch(id: string, patch: { status?: string; payload?: any; page_count?: number }) { this.patch('batches', 'batch_id', id, patch) }
  getBatch(id: string, owner: string): BatchRec | undefined { return this.data.batches.find((r: BatchRec) => r.batch_id === id && (!owner || r.owner_id === owner)) }
  insertCandidate(rec: BatchCandidateRec) { this.tx(() => this.data.batch_candidates.push({ ...rec })) }
  listCandidates(id: string): BatchCandidateRec[] { return this.data.batch_candidates.filter((r: BatchCandidateRec) => r.batch_id === id).sort((a: BatchCandidateRec, b: BatchCandidateRec) => a.page_idx - b.page_idx || a.created_at.localeCompare(b.created_at)) }
  updateCandidate(id: string, patch: Partial<BatchCandidateRec>) {
    const row = this.byId('batch_candidates', 'cand_id', id)
    if (row) this.patch('batch_candidates', 'cand_id', id, { state: patch.state ?? row.state, question_id: patch.question_id ?? row.question_id })
  }
  insertCopyAttempt(rec: CopyAttemptRec) {
    this.tx(() => {
      const i = this.data.copy_attempts.findIndex((r: CopyAttemptRec) => r.copy_id === rec.copy_id)
      if (i >= 0) this.data.copy_attempts[i] = { ...rec }
      else this.data.copy_attempts.push({ ...rec })
    })
  }
  getCopyAttempt(id: string): CopyAttemptRec | undefined { return this.byId('copy_attempts', 'copy_id', id) }
  listCopyAttempts(owner: string, gradeTaskId: string): CopyAttemptRec[] {
    return this.data.copy_attempts.filter((r: CopyAttemptRec) => r.owner_id === owner && r.grade_task_id === gradeTaskId)
      .sort((a: CopyAttemptRec, b: CopyAttemptRec) => b.created_at.localeCompare(a.created_at))
  }
  insertProbe(rec: FeynmanProbeRec) { this.tx(() => this.data.feynman_probes.push({ ...rec })) }
  listProbes(owner: string, gradeTaskId: string): FeynmanProbeRec[] {
    return this.data.feynman_probes.filter((r: FeynmanProbeRec) => r.owner_id === owner && r.grade_task_id === gradeTaskId)
      .sort((a: FeynmanProbeRec, b: FeynmanProbeRec) => a.created_at.localeCompare(b.created_at))
  }
  hasProbes(owner: string, gradeTaskId: string): boolean {
    return this.data.feynman_probes.some((r: FeynmanProbeRec) => r.owner_id === owner && r.grade_task_id === gradeTaskId)
  }
}

const activeRepository = new AsyncLocalStorage<Repo>()
export async function withRepository<T>(directory: string, run: () => Promise<T>): Promise<T> {
  const request = currentRequest()
  request.request.signal.throwIfAborted()
  // 每个请求独占工作快照，避免模型等待期间另一请求 reload 覆盖内存。
  const store = await runtime.withStoreWriteLock(directory, async () => {
    request.request.signal.throwIfAborted()
    return new Repo(directory, true)
  })
  try {
    const result = await activeRepository.run(store, run)
    request.request.signal.throwIfAborted()
    await runtime.withStoreWriteLock(directory, async () => {
      request.request.signal.throwIfAborted()
      store.commit()
    })
    return result
  } finally { store.close() }
}
export function closeRepositories() {
  utilityRepository?.close()
  utilityRepository = undefined
}
// 独立数据工具保留原显式 DATA_DIR；宿主请求不得回退到工具目录。
let utilityRepository: Repo | undefined
function selectedRepository(): Repo {
  const active = activeRepository.getStore()
  if (active) return active
  if (lessonRequests.getStore() || process.env.RDFZ_APPLICATION_TOKEN) {
    throw new ApiError(403, 'DATA_SCOPE_REQUIRED', '数据操作缺少有效作用域')
  }
  if (!process.env.DATA_DIR) throw new Error('独立数据工具必须显式设置 DATA_DIR')
  return utilityRepository ??= new Repo(path.resolve(APP_ROOT, process.env.DATA_DIR))
}
export const repo: Repo = new Proxy(Object.create(Repo.prototype), {
  get(_target, property) {
    const selected = selectedRepository()
    const value = Reflect.get(selected, property)
    return typeof value === 'function' ? value.bind(selected) : value
  },
})
export function nowIso(): string { return new Date().toISOString() }
export function hashPassword(password: string, salt: string): string { return crypto.scryptSync(password, salt, 32).toString('hex') }
export function phashDistance(a: string, b: string): number {
  try { return (BigInt(`0x${a}`) ^ BigInt(`0x${b}`)).toString(2).replace(/0/g, '').length }
  catch { return 64 }
}
