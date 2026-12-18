import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { repo } from '../store/db'
import { newId, nowIso } from '../lib/util'
import { gradeConfirmed } from '../grade/service'
import { ERROR_LABELS, type ConfirmedSolution, type ConfirmedStep } from '../types'

export default async function recordRoutes(app: FastifyInstance) {
  /** 我的错题：按错因标签/结果筛选（标签来自锁定七类，多选筛选不等于单题多标签） */
  app.get('/api/records', async (req) => {
    const user = requireUser(req)
    const q = (req.query ?? {}) as { labels?: string; overall?: string; limit?: string; offset?: string }

    const labels = String(q.labels ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => (ERROR_LABELS as string[]).includes(s))
    const overall = ['correct', 'partial', 'wrong', 'unjudged'].includes(String(q.overall))
      ? String(q.overall)
      : undefined
    const limit = Math.min(50, Math.max(1, Number(q.limit ?? 20) || 20))
    const offset = Math.max(0, Number(q.offset ?? 0) || 0)

    const items = repo.listGradings(user.user_id, { labels, overall, limit, offset })
    const labelStats = repo.labelCounts(user.user_id)
    const overallStats = repo.overallCounts(user.user_id)
    const total = repo.countGradings(user.user_id, { labels, overall })

    return {
      items,
      total,
      has_more: offset + items.length < total,
      label_stats: ERROR_LABELS.map((label) => ({
        label,
        count: labelStats.find((s) => s.label === label)?.count ?? 0,
      })),
      overall_stats: overallStats,
      filters: { labels, overall: overall ?? null, limit, offset },
    }
  })

  /** 单条记录详情：直接复用批改结果接口，这里只做存在性校验 */
  app.get('/api/records/:task_id', async (req) => {
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const g = repo.getGrading(task_id)
    if (!g || g.owner_id !== user.user_id) {
      const { err } = await import('../lib/errors')
      throw err.notFound('记录')
    }
    const note = repo.getNote(task_id)
    return { ...g.result, student_free_note: note?.note ?? '', created_at: g.created_at, confirm_id: g.confirm_id }
  })

  /* ------------------------------ 复制错题（A2） ------------------------------ */

  /**
   * 复制一道错题：题干与标准解从原批改记录直接带出，用户只需补新的解题步骤。
   * 不重新 OCR、不重新生成标准解；结果作为"同一题的新作答记录"，不新增台账卡片、不新建复习计划。
   */
  app.post('/api/records/:task_id/copy', async (req) => {
    const { err } = await import('../lib/errors')
    const user = requireUser(req)
    const { task_id } = req.params as { task_id: string }
    const g = repo.getGrading(task_id)
    if (!g || g.owner_id !== user.user_id) throw err.notFound('错题记录')
    if ((g.source ?? 'ocr') === 'copy') throw err.badRequest('复制记录不能再复制，请从原题进入', 'COPY_OF_COPY')

    const origin = repo.getConfirmation(g.confirm_id)
    const loc = origin ? repo.getLocate(origin.confirm_id) : undefined
    const nodes = loc?.standard_solution?.nodes ?? []
    if (!loc?.stem || !nodes.length) throw err.badRequest('该题缺少题干或标准解，无法复制', 'COPY_NOT_AVAILABLE')

    const copy = {
      copy_id: newId('cp'),
      owner_id: user.user_id,
      grade_task_id: task_id,
      question_id: g.result.provenance.question_id,
      stem: loc.stem,
      knowledge_points: loc.knowledge_points ?? [],
      image_id: null as string | null,
      steps_count: 0,
      grading: null,
      created_at: nowIso(),
    }
    repo.insertCopyAttempt(copy)
    return {
      copy_id: copy.copy_id,
      grade_task_id: task_id,
      stem: copy.stem,
      knowledge_points: copy.knowledge_points,
      source: loc.source,
      method: loc.standard_solution?.method ?? '',
      node_count: nodes.length,
      notice: '题干已带出，只需填写这次的解题步骤；判题沿用本题标准解',
    }
  })

  /** 复制题提交新步骤：只收步骤，不需要识别任务 */
  app.post('/api/copies/:copy_id/submit', async (req) => {
    const { err } = await import('../lib/errors')
    const user = requireUser(req)
    const { copy_id } = req.params as { copy_id: string }
    const body = (req.body ?? {}) as { steps?: Partial<ConfirmedStep>[]; student_note?: string }
    const copy = repo.getCopyAttempt(copy_id)
    if (!copy || copy.owner_id !== user.user_id) throw err.notFound('复制记录')

    const steps: ConfirmedStep[] = (Array.isArray(body.steps) ? body.steps : [])
      .map((s, i) => ({
        idx: i + 1,
        text: String(s?.text ?? '').slice(0, 2000),
        latex: s?.latex ? String(s.latex).slice(0, 2000) : null,
        included: s?.included !== false,
      }))
      .filter((s) => (s.text || s.latex) && s.included)
    if (!steps.length) throw err.badRequest('至少填写 1 个步骤', 'EMPTY_SOLUTION')

    const g = repo.getGrading(copy.grade_task_id)
    if (!g || g.owner_id !== user.user_id) throw err.notFound('原错题记录')
    const origin = repo.getConfirmation(g.confirm_id)
    const loc = origin ? repo.getLocate(origin.confirm_id) : undefined
    const std = loc?.standard_solution
    if (!std?.nodes?.length) throw err.badRequest('该题缺少标准解，无法判题', 'NO_STANDARD_SOLUTION')

    const fake: ConfirmedSolution = {
      confirm_id: copy.copy_id,
      task_id: copy.grade_task_id,
      confirmed_at: nowIso(),
      version: 1,
      steps,
      student_note: String(body.student_note ?? '').slice(0, 1000),
      edits: [],
      excluded_marks: [],
      confirmed_by: user.user_id,
      stem: copy.stem,
      source: 'copy',
    }

    const task_id = newId('gr')
    const result = gradeConfirmed({
      confirmed: fake,
      grade_task_id: task_id,
      nodes: std.nodes,
      answer: std.answer,
      method: std.method,
      question_id: g.result.provenance.question_id,
      source_type: g.result.provenance.source_type,
      notice: '复制错题：沿用本题标准解判题',
      trace: [],
      oracle: null,
      origSteps: undefined,
    })

    // 同一题的新作答：写入批改记录（source=copy，台账列表不计卡片），并回填复制记录
    repo.insertGrading(
      {
        task_id,
        confirm_id: copy.copy_id,
        owner_id: user.user_id,
        result,
        derivation: loc?.meta.derivation ?? [],
        created_at: nowIso(),
        source: 'copy',
        copied_from: copy.grade_task_id,
      },
      copy.stem.slice(0, 90),
    )
    repo.insertCopyAttempt({ ...copy, steps_count: steps.length, grading: result })
    await repo.settle()

    return {
      copy_id: copy.copy_id,
      grade_task_id: copy.grade_task_id,
      task_id,
      grading: result,
      copy_count: repo.listCopyAttempts(user.user_id, copy.grade_task_id).length,
    }
  })
}
