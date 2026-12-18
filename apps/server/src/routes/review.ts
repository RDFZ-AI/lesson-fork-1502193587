import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { repo } from '../store/db'
import { ApiError, err } from '../lib/errors'
import { judgeNodes } from '../modules/judge'
import { newId, nowIso } from '../lib/util'
import type { CallTrace } from '../gateway'

const INTERVALS = [1, 2, 4, 7, 15, 30]

/** V4 §7.1：艾宾浩斯 1/2/4/7/15/30，做错重置回起点 */
export default async function reviewRoutes(app: FastifyInstance) {
  app.get('/api/review/today', async (req) => {
    const user = requireUser(req)
    const now = nowIso()
    const q = (req.query ?? {}) as { limit?: string; offset?: string }
    const limit = Math.min(50, Math.max(1, Number(q.limit ?? 20) || 20))
    const offset = Math.max(0, Number(q.offset ?? 0) || 0)
    const due = repo.listDueSchedules(user.user_id, now)
    const rows = due.map((s) => {
      const g = repo.getGrading(s.grade_task_id)
      const attempts = repo.listAttempts(user.user_id, s.grade_task_id)
      const sol = g ? repo.getConfirmation(g.confirm_id) : undefined
      const loc = sol ? repo.getLocate(sol.confirm_id) : undefined
      return {
        grade_task_id: s.grade_task_id,
        question_id: s.question_id,
        due_at: s.due_at,
        stage: s.stage,
        review_count: s.review_count,
        stem: (loc?.stem ?? '').replace(/\$/g, '').slice(0, 60),
        knowledge_points: loc?.knowledge_points ?? [],
        label: g?.result.error_localization.primary_label ?? null,
        overall: g?.result.overall ?? null,
        last_overall: attempts[0]?.overall ?? null,
        overdue: s.due_at < now,
      }
    })
    const page = rows.slice(offset, offset + limit)
    return { due_at: now, total: rows.length, items: page, has_more: offset + page.length < rows.length, intervals: INTERVALS }
  })

  /** 复做提交：只接受学生确认后的 ConfirmedSolution（与主链路同一硬约束） */
  app.post('/api/review/:grade_task_id/submit', async (req) => {
    const user = requireUser(req)
    const { grade_task_id } = req.params as { grade_task_id: string }
    const { confirm_id } = (req.body ?? {}) as { confirm_id?: string }
    if (!confirm_id) throw err.confirmRequired()

    const g = repo.getGrading(grade_task_id)
    if (!g || g.owner_id !== user.user_id) throw err.notFound('批改结果')
    const sol = repo.getConfirmation(confirm_id)
    if (!sol || sol.confirmed_by !== user.user_id) throw err.confirmRequired()
    // 串题防护：这次确认必须就是本题批改当时用的那份确认（BUG-03）
    if (g.confirm_id !== confirm_id) {
      throw new ApiError(409, 'CONFIRM_MISMATCH', '确认结果不属于本题', '请重新拍摄本题后复做')
    }

    const loc = repo.getLocate(sol.confirm_id)
    const nodes = loc?.standard_solution?.nodes ?? []
    if (!nodes.length) throw err.badRequest('该题没有标准解节点，无法分步判题', 'NO_NODES')

    const schedule = repo.getSchedule(grade_task_id)
    // 同一确认只提交一次：重复提交直接返回上次结果，不新增 attempt、不推进 stage（BUG-04）
    const prev = repo.listAttempts(user.user_id, grade_task_id).find((a) => a.confirm_id === confirm_id)
    if (prev) {
      return {
        grade_task_id, confirm_id, node_judgement: prev.node_judgement, overall: prev.overall,
        passed: prev.overall === 'correct', stage: schedule?.stage ?? 0,
        next_due_at: schedule?.due_at ?? null, intervals: INTERVALS, meta: { model_trace: [], idempotent: true },
      }
    }
    if (schedule && schedule.due_at > nowIso()) {
      throw new ApiError(409, 'NOT_DUE', '尚未到复习时间', '下次复习：' + schedule.due_at)
    }

    const steps = sol.steps.filter((s) => s.included)
    const trace: CallTrace[] = []
    const judged = await judgeNodes(nodes, steps, { stem: loc?.stem ?? undefined, trace })

    const passed = judged.overall === 'correct'
    repo.insertAttempt({
      attempt_id: newId('att'),
      owner_id: user.user_id,
      grade_task_id,
      image_id: null,
      confirm_id,
      node_judgement: judged.node_judgement,
      overall: judged.overall,
      stage_before: schedule?.stage ?? null,
      stage_after: passed ? Math.min((schedule?.stage ?? 0) + 1, INTERVALS.length - 1) : 0,
      created_at: nowIso(),
    })
    repo.advanceSchedule(grade_task_id, passed, INTERVALS)
    // 掌握态与排期必须一起落盘，避免中途失败留下半套状态（BUG-06）
    await repo.settle()

    const next = repo.getSchedule(grade_task_id)
    return {
      grade_task_id,
      confirm_id,
      node_judgement: judged.node_judgement,
      overall: judged.overall,
      passed,
      stage: next?.stage ?? 0,
      next_due_at: next?.due_at ?? null,
      intervals: INTERVALS,
      meta: { model_trace: trace },
    }
  })

  app.get('/api/review/:grade_task_id', async (req) => {
    const user = requireUser(req)
    const { grade_task_id } = req.params as { grade_task_id: string }
    const g = repo.getGrading(grade_task_id)
    if (!g || g.owner_id !== user.user_id) throw err.notFound('批改结果')
    return {
      schedule: repo.getSchedule(grade_task_id) ?? null,
      attempts: repo.listAttempts(user.user_id, grade_task_id).map((a) => ({
        attempt_id: a.attempt_id,
        overall: a.overall,
        node_judgement: a.node_judgement,
        created_at: a.created_at,
      })),
    }
  })
}
