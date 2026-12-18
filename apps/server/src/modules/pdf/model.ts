import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { env, getPdfDir, getUploadDir } from '../../env'
import { repo } from '../../store/db'
import { richTextToHtml } from './math'

/**
 * PDF 的内容模型：只负责把「一条批改记录的可见部分」装配成纯数据。
 *
 * 口径（与 /api/export 一致）：
 *  - 只含本人数据；
 *  - **不读 feynman_probes**：追问原文属于内部评分依据，不进 PDF；
 *  - 不写模型密钥、不写模型 trace。
 */

export interface PdfStepView {
  idx: number
  text: string
  html: string
}

export interface PdfItem {
  taskId: string
  shortId: string
  createdAt: string
  questionId: string | null
  stem: string
  stemHtml: string
  overall: string
  label: string | null
  firstErrorStep: number | null
  basis: string
  method: string
  answerHtml: string
  studentSteps: PdfStepView[]
  skeleton: PdfStepView[]
  derivation: PdfStepView[]
  mastery: { state: string; reason: string; probability: number | null }
  feynman: {
    rounds: number
    verdict: string | null
    score: { concept: number; condition: number; causality: number; completeness: number } | null
    gap: string | null
    memorized: boolean
  } | null
  review: { stage: number; count: number; dueAt: string | null } | null
  imageDataUri: string | null
}

export interface PdfModel {
  meta: {
    ownerName: string
    school: string
    generatedAt: string
    kind: 'single' | 'bundle'
    itemCount: number
    templateVersion: string
    renderVersion: string
  }
  stats: {
    labels: { label: string; count: number }[]
    mastery: { mastered: number; reviewing: number; pending: number }
    dueCount: number
    reviewedTotal: number
  }
  items: PdfItem[]
}

const OUTCOME_TEXT: Record<string, string> = {
  correct: '全对',
  partial: '部分正确',
  wrong: '有误',
  unjudged: '未判定',
}

export function outcomeText(overall: string): string {
  return OUTCOME_TEXT[overall] ?? '未判定'
}

/** 原图缩略图：压到 900px 宽再内嵌，避免一份 PDF 动辄几十 MB */
async function thumbOf(ownerId: string, taskId: string): Promise<string | null> {
  if (!env.pdfIncludeImages) return null
  try {
    const rec = repo.getRecognition(taskId)
    if (!rec) return null
    const image = repo.getImageOwned(rec.image_id, ownerId)
    if (!image) return null
    // 宿主模式下图片按数据作用域存放，必须走 getUploadDir() 而不是固定常量
    const dir = path.resolve(getUploadDir())
    const full = path.resolve(dir, image.file)
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) return null
    const buf = await sharp(full)
      .resize({ width: 900, withoutEnlargement: true })
      .jpeg({ quality: 72, mozjpeg: true })
      .toBuffer()
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

export interface BuildPdfInput {
  ownerId: string
  ownerName: string
  school: string
  taskIds: string[]
}

export async function buildPdfModel(input: BuildPdfInput): Promise<PdfModel> {
  const items: PdfItem[] = []
  for (const taskId of input.taskIds) {
    const grading = repo.getGrading(taskId)
    if (!grading || grading.owner_id !== input.ownerId) continue
    const result = grading.result
    const confirm = repo.getConfirmation(grading.confirm_id)
    const locate = repo.getLocate(grading.confirm_id)
    const stem = (locate?.stem ?? confirm?.stem ?? '').trim() || '（本题没有记录题干）'

    const studentSteps = (confirm?.steps ?? [])
      .filter((s) => s.included)
      .map((s) => ({ idx: s.idx, text: s.text, html: '' }))
    const skeleton = result.skeleton.map((s) => ({ idx: s.idx, text: `${s.goal}｜${s.formula}`, html: '' }))
    const derivation = (grading.derivation ?? []).map((d, i) => ({
      idx: i + 1,
      text: d.text,
      html: '',
    }))

    const session = repo.listSessions(input.ownerId, taskId)[0]
    const rounds = session ? repo.listRounds(session.session_id) : []
    const lastRound = rounds.filter((r) => r.a_text).slice(-1)[0]
    const savedState = repo.getState(input.ownerId, 'question', taskId)
    const schedule = repo.getSchedule(taskId)

    items.push({
      taskId,
      shortId: (result.provenance.question_id ?? taskId).slice(-6).toUpperCase(),
      createdAt: grading.created_at,
      questionId: result.provenance.question_id,
      stem,
      stemHtml: await richTextToHtml(stem),
      overall: result.overall,
      label: result.error_localization.primary_label,
      firstErrorStep: result.error_localization.first_error_step,
      basis: result.error_localization.basis,
      method: result.method,
      answerHtml: await richTextToHtml(result.answer_latex ?? ''),
      studentSteps: await Promise.all(studentSteps.map(async (s) => ({ ...s, html: await richTextToHtml(s.text) }))),
      skeleton: await Promise.all(
        skeleton.map(async (s) => ({ ...s, html: await richTextToHtml(s.text.replace('｜', ' · ')) })),
      ),
      derivation: await Promise.all(derivation.map(async (d) => ({ ...d, html: await richTextToHtml(d.text) }))),
      mastery: {
        state: savedState?.state ?? session?.state ?? 'pending',
        reason: savedState ? '最近一次检验判定' : session ? '费曼检验结论' : '尚未开展讲解检验',
        probability: savedState?.mastery_confidence ?? session?.mastery_probability ?? null,
      },
      feynman: session
        ? {
            rounds: rounds.length,
            verdict: lastRound?.effective_verdict ?? null,
            score: lastRound?.score ?? null,
            gap: lastRound?.gap ?? null,
            memorized: session.memorized_recitation,
          }
        : null,
      review: schedule
        ? { stage: schedule.stage, count: schedule.review_count, dueAt: schedule.due_at }
        : null,
      imageDataUri: await thumbOf(input.ownerId, taskId),
    })
  }

  const labelCount = new Map<string, number>()
  for (const item of items) {
    if (item.label) labelCount.set(item.label, (labelCount.get(item.label) ?? 0) + 1)
  }
  const mastery = { mastered: 0, reviewing: 0, pending: 0 }
  for (const item of items) {
    if (item.mastery.state === 'mastered') mastery.mastered++
    else if (item.mastery.state === 'reviewing') mastery.reviewing++
    else mastery.pending++
  }
  const dueNow = new Date().toISOString()

  return {
    meta: {
      ownerName: input.ownerName,
      school: input.school,
      generatedAt: new Date().toISOString(),
      kind: items.length > 1 ? 'bundle' : 'single',
      itemCount: items.length,
      templateVersion: env.pdfTemplateVersion,
      renderVersion: env.pdfRenderVersion,
    },
    stats: {
      labels: [...labelCount].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
      mastery,
      dueCount: items.filter((i) => i.review?.dueAt && i.review.dueAt <= dueNow).length,
      reviewedTotal: items.reduce((sum, i) => sum + (i.review?.count ?? 0), 0),
    },
    items,
  }
}

/** PDF 文件落盘目录（供渲染器与下载接口复用） */
export function pdfDir(): string {
  const dir = getPdfDir()
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
