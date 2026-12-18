import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { repo } from '../store/db'
import { ERROR_LABELS } from '../types'

type LedgerState = 'mastered' | 'reviewing' | 'pending'

/** V4 §15.5：掌握态以 review_states 为唯一数据源；无记录时才回退最近一次费曼 */
export function stateOf(gradeTaskId: string, ownerId: string): { state: LedgerState; reason: string; probability: number | null } {
  const g = repo.getGrading(gradeTaskId)
  if (!g) return { state: 'pending', reason: '无批改记录', probability: null }

  const saved = repo.getState(ownerId, 'question', gradeTaskId)
  if (saved) {
    const state: LedgerState = saved.state === 'mastered' ? 'mastered' : saved.state === 'reviewing' ? 'reviewing' : 'pending'
    return { state, reason: '最近一次检验判定', probability: saved.mastery_confidence ?? null }
  }

  const latest = repo.listSessions(ownerId, gradeTaskId)[0]
  if (!latest) return { state: 'pending', reason: '尚未开展费曼检验', probability: null }

  const rounds = repo.listRounds(latest.session_id)
  const target = latest.rounds_planned === 1 ? rounds.find((r) => r.idx === 1) : rounds.find((r) => r.idx === 2)
  if (!target) {
    return { state: 'pending', reason: latest.rounds_planned === 1 ? '单轮会话未完成' : '仅完成提问，未重讲', probability: null }
  }
  if (!target.effective_verdict) return { state: 'pending', reason: '重讲轮未评分', probability: null }
  if (target.effective_verdict === 'uncertain') {
    return { state: 'pending', reason: '低置信，未做判定', probability: latest.mastery_probability ?? null }
  }

  const p = latest.mastery_probability ?? 0
  const mastered =
    target.effective_verdict === 'mastered' && !target.jargon_flag && !latest.memorized_recitation && p >= 0.75

  if (mastered) {
    return {
      state: 'mastered',
      reason: latest.rounds_planned === 1 ? '单轮讲清且无术语代替' : '第 2 轮讲清且无术语代替',
      probability: p,
    }
  }
  if (target.jargon_flag) return { state: 'reviewing', reason: '用术语代替了解释', probability: p }
  if (latest.memorized_recitation) return { state: 'reviewing', reason: '疑似记忆复述', probability: p }
  return { state: 'reviewing', reason: '未讲清', probability: p }
}

export default async function ledgerRoutes(app: FastifyInstance) {
  app.get('/api/ledger', async (req) => {
    const user = requireUser(req)
    const q = (req.query ?? {}) as { labels?: string; state?: string; days?: string; limit?: string; offset?: string }

    const labels = String(q.labels ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => (ERROR_LABELS as string[]).includes(s))
    const stateFilter = ['mastered', 'reviewing', 'pending'].includes(String(q.state)) ? String(q.state) : null
    const days = Math.min(365, Math.max(0, Number(q.days ?? 0) || 0))
    const limit = Math.min(50, Math.max(1, Number(q.limit ?? 20) || 20))
    const offset = Math.max(0, Number(q.offset ?? 0) || 0)

    const rows = repo.listGradings(user.user_id, { labels, limit: 10000 }).map((r) => {
      const g = repo.getGrading(r.task_id)!
      const sol = repo.getConfirmation(g.confirm_id)
      const loc = sol ? repo.getLocate(sol.confirm_id) : undefined
      const schedule = repo.getSchedule(r.task_id)
      const s = stateOf(r.task_id, user.user_id)
      const pdf = repo.listPdfs(user.user_id).find((p) => p.scope.includes(r.task_id))
      return {
        grade_task_id: r.task_id,
        question_id: r.question_id,
        short_id: (r.question_id ?? r.task_id).slice(-6).toUpperCase(),
        source_type: r.source_type,
        created_at: r.created_at,
        knowledge_points: loc?.knowledge_points ?? [],
        stem: (loc?.stem ?? r.stem_snippet ?? '').replace(/\$/g, '').slice(0, 60),
        primary_label: r.primary_label,
        first_error_step: r.first_error_step,
        overall: r.overall,
        mastery: s.state,
        mastery_reason: s.reason,
        mastery_probability: s.probability,
        next_due_at: schedule?.due_at ?? null,
        review_count: schedule?.review_count ?? 0,
        overdue: Boolean(schedule && schedule.due_at < new Date().toISOString()),
        pdf_id: pdf?.pdf_id ?? null,
        pdf_status: pdf?.status ?? null,
        copy_count: repo.listCopyAttempts(user.user_id, r.task_id).length,
      }
    })

    const filtered = rows.filter((r) => {
      if (stateFilter && r.mastery !== stateFilter) return false
      if (days) {
        const cutoff = Date.now() - days * 24 * 3600 * 1000
        if (new Date(r.created_at).getTime() < cutoff) return false
      }
      return true
    })

    const now = new Date().toISOString()
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
    const dueCount = repo.listDueSchedules(user.user_id, now).length
    const weekNew = filtered.filter((r) => r.created_at >= weekAgo).length
    const needImprove = filtered.filter((r) => r.mastery === 'reviewing').length

    const groups = ERROR_LABELS.map((label) => ({
      label,
      count: filtered.filter((r) => r.primary_label === label).length,
    })).sort((a, b) => b.count - a.count)

    const page = filtered.slice(offset, offset + limit)
    return {
      items: page,
      total: filtered.length,
      has_more: offset + page.length < filtered.length,
      total_all: rows.length,
      total_filtered: filtered.length,
      filtered: filtered.length,
      stats: { due: dueCount, week_new: weekNew, need_improve: needImprove },
      label_groups: groups,
      filters: { labels, state: stateFilter, days },
    }
  })

  app.get('/api/ledger/:grade_task_id', async (req) => {
    const user = requireUser(req)
    const { grade_task_id } = req.params as { grade_task_id: string }
    const g = repo.getGrading(grade_task_id)
    if (!g || g.owner_id !== user.user_id) {
      const { err } = await import('../lib/errors')
      throw err.notFound('错题记录')
    }
    const sol = repo.getConfirmation(g.confirm_id)
    const loc = sol ? repo.getLocate(sol.confirm_id) : undefined
    const sessions = repo.listSessions(user.user_id, grade_task_id).map((s) => ({
      ...s,
      // 追问原文只留台账，不下发前端
      rounds: repo.listRounds(s.session_id).map((r) => ({ ...r, q_text: '' })),
    }))
    const copies = repo.listCopyAttempts(user.user_id, grade_task_id).map((c) => ({
      copy_id: c.copy_id,
      created_at: c.created_at,
      steps_count: c.steps_count,
      overall: c.grading?.overall ?? null,
      primary_label: c.grading?.error_localization?.primary_label ?? null,
      first_error_step: c.grading?.error_localization?.first_error_step ?? null,
    }))
    return {
      grading: g.result,
      locate: loc ? { stem: loc.stem, knowledge_points: loc.knowledge_points, source: loc.source } : null,
      schedule: repo.getSchedule(grade_task_id) ?? null,
      attempts: repo.listAttempts(user.user_id, grade_task_id),
      feynman: sessions,
      state: stateOf(grade_task_id, user.user_id),
      copies,
      copy_count: copies.length,
      pdfs: repo.listPdfs(user.user_id).filter((p) => p.scope.includes(grade_task_id)),
    }
  })
}
