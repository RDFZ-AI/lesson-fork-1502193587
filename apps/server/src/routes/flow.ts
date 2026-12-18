import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { requireUser } from '../auth'
import { SAMPLES } from '../bank/samples'
import { PUBLIC_SAMPLE_DIR, getUploadDir } from '../env'
import { ApiError, err } from '../lib/errors'
import { newId, nowIso } from '../lib/util'
import { repo, type ImageRec, type RecognitionRec } from '../store/db'
import { call, type CallTrace, type OcrOutput, type VisionOutput } from '../gateway'
import { logger } from '../lib/logger'
import { modelQuota } from '../lib/rate-limit'
import { normalizeForVision } from '../lib/normalize'
import { applyDiffToSteps, avgConf, buildDiff } from '../merge/diff'
import { publicTask, startTask } from '../tasks'
import { locateQuestion } from '../locate/service'
import { gradeConfirmed } from '../grade/service'
import { ensureProbes } from '../modules/feynman/probe'
import { ERROR_LABELS, type ConfirmedSolution, type ConfirmedStep, type GradeResult, type LocateResult, type RecognizeResult } from '../types'

export default async function flowRoutes(app: FastifyInstance) {
  app.post('/api/uploads/presign', async req => {
    requireUser(req)
    return { mode: 'local_proxy', upload_url: '/api/uploads', fields: { sample_id: '', phash: '', is_exam_question: 'false' }, expires_in: 600, note: '附件经课件鉴权接口上传' }
  })
  app.post('/api/uploads', async req => {
    const user = requireUser(req)
    const declared = Number(req.headers['content-length'] ?? 0)
    if (declared > 12 * 1024 * 1024 + 65536) throw new ApiError(413, 'FILE_TOO_LARGE', '图片超过 12MB 限制')
    const file = await req.file({ limits: { fileSize: 12 * 1024 * 1024 } })
    if (!file) throw err.badRequest('缺少图片文件', 'NO_FILE')
    const buf = await file.toBuffer()
    if (file.file.truncated) throw new ApiError(413, 'FILE_TOO_LARGE', '图片超过 12MB 限制')
    if (!buf.length) throw err.badRequest('图片为空', 'EMPTY_FILE')
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) throw new ApiError(415, 'UNSUPPORTED_IMAGE', '不支持该图片格式', '请转成 JPG 或 PNG 后上传')
    const fields = file.fields as Record<string, { value?: unknown } | undefined>
    const query = req.query as Record<string, unknown>
    const sampleRaw = fields.sample_id?.value ?? query?.sample_id
    let sampleId = typeof sampleRaw === 'string' && sampleRaw ? sampleRaw : null
    if (sampleId) {
      const sample = SAMPLES.find(s => s.sample_id === sampleId)
      if (!sample) throw err.badRequest('样本不存在', 'BAD_SAMPLE')
      const samplePath = path.join(PUBLIC_SAMPLE_DIR, sample.image_file)
      const hash = fs.existsSync(samplePath) ? crypto.createHash('sha256').update(fs.readFileSync(samplePath)).digest('hex') : ''
      if (!hash || hash !== crypto.createHash('sha256').update(buf).digest('hex')) sampleId = null
    }
    const rawHash = fields.phash?.value
    const phash = typeof rawHash === 'string' && /^[0-9a-f]{8,32}$/i.test(rawHash) ? rawHash : null
    const isExam = String(fields.is_exam_question?.value ?? 'false') === 'true'
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
    const duplicate = sampleId ? repo.findDuplicate(user.user_id, sha256, phash, sampleId) : undefined
    const response = (image: ImageRec, dedup: boolean) => ({ image_id: image.image_id, image_uri: image.uri,
      width: image.width, height: image.height, bytes: image.bytes, sha256: image.sha256, phash: image.phash,
      mime: image.mime, dedup_hit: dedup, duplicate_of: dedup ? image.image_id : null,
      sample_id: image.sample_id, sample_bound: Boolean(image.sample_id) })
    if (duplicate) return response(duplicate, true)
    // 统一用 sharp 解码并重编码为 JPEG：既校验内容真是图片，也抹掉 EXIF 与潜在载荷；
    // 再走一次确定性预处理（裁背景 + 居中 + 补白边），不猜角度——角度由拍摄页的框选/旋转决定
    let jpeg: Buffer
    let width = 0
    let height = 0
    let autoTrimmed = false
    let normalizeMs = 0
    try {
      const meta = await sharp(buf, { failOn: 'error' }).rotate().metadata()
      if (!meta.width || !meta.height) throw new Error('no dimensions')
      const norm = await normalizeForVision(buf, { maxLongEdge: 1600, quality: 88 })
      jpeg = norm.buffer
      width = norm.width
      height = norm.height
      autoTrimmed = norm.trimmed
      normalizeMs = norm.ms
    } catch { throw err.badRequest('文件内容不是有效图片', 'BAD_IMAGE') }
    const image_id = newId('img')
    const filename = `${image_id}.jpg`
    const directory = getUploadDir()
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(path.join(directory, filename), jpeg)
    const rec: ImageRec = { image_id, owner_id: user.user_id, file: filename, uri: `/api/images/${image_id}`,
      width, height, bytes: jpeg.length, sha256, phash, mime: 'image/jpeg', sample_id: sampleId,
      is_exam_question: isExam, created_at: nowIso() }
    repo.insertImage(rec)
    return {
      ...response(rec, false),
      // 客户端框选 / 服务端自动裁边 的留痕，便于排查"识别到的不是框里那块"
      cropped: String(fields.cropped?.value ?? '') === 'true',
      auto_trimmed: autoTrimmed,
      normalize_ms: normalizeMs,
    }
  })
  app.get('/api/images/:image_id/sign', async req => {
    const user = requireUser(req)
    const { image_id } = req.params as { image_id: string }
    if (!repo.getImageOwned(image_id, user.user_id)) throw err.notFound('图片')
    // 保留前端接口形状；下载时仍由当前宿主身份重新授权，不再接受 URL 中的用户或签名作为身份。
    return { url: `/api/images/${encodeURIComponent(image_id)}`, expires_in: 0 }
  })
  app.get('/api/images/:image_id', async (req, reply) => {
    const user = requireUser(req)
    const { image_id } = req.params as { image_id: string }
    const image = repo.getImageOwned(image_id, user.user_id)
    if (!image) throw err.notFound('图片')
    const directory = path.resolve(getUploadDir())
    const full = path.resolve(directory, image.file)
    if (!full.startsWith(directory + path.sep) || !fs.existsSync(full)) throw err.notFound('图片文件')
    return reply.type('image/jpeg').header('cache-control', 'private, no-store').send(fs.readFileSync(full))
  })
  app.post('/api/recognize', async req => {
    const user = requireUser(req)
    modelQuota.hit(user.user_id)
    const body = (req.body ?? {}) as { image_id?: string; is_exam_question?: boolean }
    const image = repo.getImageOwned(String(body.image_id ?? ''), user.user_id)
    if (!image) throw err.notFound('图片')
    if (typeof body.is_exam_question === 'boolean' && image.is_exam_question !== body.is_exam_question) {
      repo.setImageExamFlag(image.image_id, user.user_id, body.is_exam_question)
      image.is_exam_question = body.is_exam_question
    }
    const trace: CallTrace[] = []
    const task = await startTask('recognize', user.user_id, async ctx => {
      const directory = path.resolve(getUploadDir())
      const full = path.resolve(directory, image.file)
      if (!full.startsWith(directory + path.sep)) throw err.notFound('图片文件')
      const imageBase64 = fs.readFileSync(full).toString('base64')
      ctx.setStage('版面切分', 12)
      let ocr: OcrOutput
      try {
        ocr = await call<OcrOutput>('ocr', { imageBase64, mime: image.mime, sampleId: image.sample_id, isExamQuestion: image.is_exam_question }, trace)
      } catch (error) {
        const code = error instanceof ApiError ? error.code : ''
        logger.warn({ task_id: ctx.task_id, code }, 'ocr channel unavailable')
        ocr = { stem: [], formulas: [], layout: { regions: [] }, fallback: code === 'OCR_BLANK_IMAGE' ? 'blank' : 'unavailable' }
      }
      ctx.setStage('手写识别与切片', 52)
      const vision = await call<VisionOutput>('vision', { imageBase64, mime: image.mime, sampleId: image.sample_id, isExamQuestion: image.is_exam_question }, trace)
      ctx.setStage('双通道互校', 82)
      const diff = buildDiff(ocr.formulas, vision.steps)
      const steps = applyDiffToSteps(vision.steps, diff)
      const visionAvg = avgConf(steps.map(s => s.conf))
      const warnings: string[] = []
      if (ocr.fallback === 'glm') warnings.push('印刷体通道不可用，已用视觉模型兜底（单通道降级），题干与公式请重点核对')
      if (ocr.fallback === 'unavailable') warnings.push('印刷体通道不可用，本次没有识别题干：请对照原图人工补录，或稍后重试')
      if (ocr.fallback === 'blank') warnings.push('图片近乎空白，未做印刷体识别：请重新拍摄，让题目占满画面')
      if (ocr.layout_source === 'none') warnings.push('印刷体通道未返回版面坐标，框选与双通道互校已降级为仅手写通道')
      if (ocr.conf_source === 'none') warnings.push('印刷体通道未返回逐块置信度，ocr_conf_avg 仅为占位值，不代表真实置信度')
      if (steps.some(s => s.conf < 0.6)) warnings.push('存在置信度低于 0.6 的步骤，已标记为待确认')
      if (diff.some(d => d.status === 'conflict')) warnings.push('双通道存在读数冲突，需在确认页裁定')
      const result: RecognizeResult = { task_id: ctx.task_id, image_uri: `/api/images/${image.image_id}`,
        channel_ocr: { stem: ocr.stem, formulas: ocr.formulas, layout: ocr.layout },
        channel_vision: { steps, removed_marks: vision.removed_marks }, diff,
        meta: { provider_mode: 'live', ocr_conf_avg: avgConf(ocr.formulas.map(f => f.conf)), vision_conf_avg: visionAvg,
          low_confidence: visionAvg < 0.7 || steps.some(s => s.conf < 0.6), warnings, model_trace: trace,
          ocr_fallback: ocr.fallback ?? null, ocr_layout: ocr.layout_source ?? 'model', ocr_conf_source: ocr.conf_source ?? 'model', oracle: null } }
      const rec: RecognitionRec = { ...result, image_id: image.image_id, owner_id: user.user_id, sample_id: image.sample_id, created_at: nowIso() }
      repo.insertRecognition(rec)
      ctx.setStage('整理结果', 95)
    })
    return { task_id: task.task_id, task: publicTask(task) }
  })
  app.get('/api/tasks/:task_id', async req => {
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const task = repo.getTask(task_id)
    if (!task || task.owner_id !== user.user_id) throw err.notFound('任务')
    return { ...publicTask(task), result_ready: task.status === 'succeeded' && Boolean(repo.getRecognition(task_id) || repo.getGrading(task_id)) }
  })
  app.get('/api/recognitions/:task_id', async req => {
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const rec = repo.getRecognition(task_id)
    if (!rec || rec.owner_id !== user.user_id) throw err.notFound('识别结果')
    const { owner_id, ...rest } = rec
    return rest
  })
  app.post('/api/solutions/confirm', async req => {
    const user = requireUser(req)
    const body = (req.body ?? {}) as { task_id?: string; steps?: ConfirmedStep[]; student_note?: string; edits?: ConfirmedSolution['edits']; resolved_conflicts?: number[] }
    const rec = repo.getRecognition(String(body.task_id ?? ''))
    if (!rec || rec.owner_id !== user.user_id) throw err.notFound('识别结果')
    const steps = Array.isArray(body.steps) ? body.steps : []
    if (!steps.length || !steps.some(s => s.included)) throw err.badRequest('至少保留 1 个有效步骤', 'EMPTY_SOLUTION')
    const cleanSteps: ConfirmedStep[] = steps.map((s, i) => {
      const text = String(s.text ?? '').slice(0, 2000)
      const latex = s.latex ? String(s.latex).slice(0, 2000) : null
      if (!text && !latex) throw err.badRequest(`第 ${i + 1} 步内容为空`, 'EMPTY_STEP')
      return { idx: i + 1, text, latex, included: Boolean(s.included) }
    })
    const resolved = new Set((body.resolved_conflicts ?? []).map(Number))
    const unresolved = rec.diff.filter(d => d.status === 'conflict').map(d => d.step).filter(i => !resolved.has(i))
    if (unresolved.length) throw new ApiError(409, 'CONFLICT_UNRESOLVED', `第 ${unresolved.join('、')} 步的双通道冲突尚未裁定`, '每个冲突项必须选择其中一个候选或自行改写后才能确认')
    const solution: ConfirmedSolution = { confirm_id: newId('cfm'), task_id: rec.task_id, confirmed_at: nowIso(),
      version: repo.listConfirmationsByTask(rec.task_id).length + 1, steps: cleanSteps,
      student_note: String(body.student_note ?? '').slice(0, 1000), edits: Array.isArray(body.edits) ? body.edits.slice(0, 200) : [],
      excluded_marks: rec.channel_vision.removed_marks, confirmed_by: user.user_id }
    repo.insertConfirmation(solution)
    return solution
  })
  app.get('/api/solutions/:confirm_id', async req => {
    const user = requireUser(req)
    const { confirm_id } = req.params as { confirm_id: string }
    const solution = repo.getConfirmation(confirm_id)
    if (!solution || solution.confirmed_by !== user.user_id) throw err.notFound('确认结果')
    return solution
  })
  async function ensureLocate(solution: ConfirmedSolution, owner: string): Promise<LocateResult> {
    const cached = repo.getLocate(solution.confirm_id)
    if (cached) return cached
    const rec = repo.getRecognition(solution.task_id)
    if (!rec || rec.owner_id !== owner) throw err.notFound('识别结果')
    const image = repo.getImage(rec.image_id)
    const result = await locateQuestion(rec, image?.sample_id ?? null, [])
    repo.insertLocate({ confirm_id: solution.confirm_id, owner_id: owner, result, created_at: nowIso() })
    return result
  }
  app.post('/api/locate', async req => {
    const user = requireUser(req)
    const { confirm_id } = (req.body ?? {}) as { confirm_id?: string }
    const solution = repo.getConfirmation(String(confirm_id ?? ''))
    if (!solution || solution.confirmed_by !== user.user_id) throw err.notFound('确认结果')
    const result = await ensureLocate(solution, user.user_id)
    return { ...result, meta: { ...result.meta, derivation: [] } }
  })
  app.post('/api/grade', async req => {
    const user = requireUser(req)
    modelQuota.hit(user.user_id)
    const { confirm_id } = (req.body ?? {}) as { confirm_id?: string }
    const solution = repo.getConfirmation(String(confirm_id ?? ''))
    if (!solution || solution.confirmed_by !== user.user_id) throw err.confirmRequired()
    const latest = Math.max(...repo.listConfirmationsByTask(solution.task_id).map(s => s.version))
    if (solution.version !== latest) throw new ApiError(409, 'STALE_CONFIRM', '该确认版本已被新的确认覆盖，请使用最新版本批改')
    const previous = repo.findGradingByConfirm(solution.confirm_id, user.user_id)
    if (previous) {
      const previousTask = repo.getTask(previous.task_id)
      return { task_id: previous.task_id, task: previousTask ? publicTask(previousTask) : undefined }
    }
    const located = await ensureLocate(solution, user.user_id)
    const standard = located.standard_solution
    if (!standard) throw new ApiError(502, 'NO_STANDARD_SOLUTION', '题库与模型均未给出可用解答')
    const trace: CallTrace[] = []
    const task = await startTask('grade', user.user_id, async ctx => {
      const rec = repo.getRecognition(solution.task_id)
      ctx.setStage('读取确认结果', 25)
      const result: GradeResult = gradeConfirmed({ confirmed: solution, grade_task_id: ctx.task_id, nodes: standard.nodes,
        answer: standard.answer, method: standard.method, question_id: located.question_id,
        source_type: located.source.type === 'bank' ? 'bank' : 'model_solution', notice: located.meta.notice,
        trace, oracle: rec?.meta.oracle ?? null, origSteps: rec?.channel_vision.steps.map(s => ({ idx: s.idx, text: s.text, latex: s.latex })) })
      ctx.setStage('生成批改报告', 80)
      repo.insertGrading({ task_id: ctx.task_id, confirm_id: solution.confirm_id, owner_id: user.user_id,
        result, derivation: located.meta.derivation ?? [], created_at: nowIso(),
        source: 'ocr', copied_from: null }, (located.stem ?? '').slice(0, 90))
      repo.ensureSchedule(ctx.task_id, user.user_id, located.question_id)
      // 追问在"首次录入"这一步生成并写入台账；失败静默降级模板，不阻断批改
      ctx.setStage('生成费曼追问', 88)
      try {
        await ensureProbes(
          {
            ownerId: user.user_id,
            gradeTaskId: ctx.task_id,
            questionId: located.question_id,
            stem: located.stem ?? '',
            grading: result,
            nodes: standard.nodes,
          },
          trace,
        )
      } catch (error) {
        logger.warn({ err: error, task: ctx.task_id }, '费曼追问生成失败，已跳过（不影响批改）')
      }
      await repo.settle()
    })
    return { task_id: task.task_id, task: publicTask(task) }
  })
  app.get('/api/gradings/:task_id', async req => {
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const grading = repo.getGrading(task_id)
    if (!grading || grading.owner_id !== user.user_id) throw err.notFound('批改结果')
    return { ...grading.result, student_free_note: repo.getNote(task_id)?.note ?? '' }
  })
  app.get('/api/gradings/:task_id/derivation', async req => {
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const grading = repo.getGrading(task_id)
    if (!grading || grading.owner_id !== user.user_id) throw err.notFound('批改结果')
    return { task_id, unlocked_at: nowIso(), derivation: grading.derivation, note: '完整推导仅本次展示，不改变首错步与主错因标签' }
  })
  app.patch('/api/gradings/:task_id/note', async req => {
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const grading = repo.getGrading(task_id)
    if (!grading || grading.owner_id !== user.user_id) throw err.notFound('批改结果')
    const text = String(((req.body ?? {}) as { note?: string }).note ?? '').slice(0, 500)
    repo.upsertNote(task_id, user.user_id, text)
    return { ok: true, note: text, persisted: true, visibility: 'self_only', counted_in_stats: false }
  })
  app.get('/api/labels', async () => ({ labels: ERROR_LABELS }))
}
