import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { modelQuota } from '../lib/rate-limit'
import { repo } from '../store/db'
import { err } from '../lib/errors'
import type { CallTrace } from '../gateway'
import { getSessionView, startSession, submitRound } from '../modules/feynman/service'

export default async function feynmanRoutes(app: FastifyInstance) {
  app.post('/api/feynman/start', async (req) => {
    const user = requireUser(req)
    modelQuota.hit(user.user_id)
    const { grade_task_id } = (req.body ?? {}) as { grade_task_id?: string }
    if (!grade_task_id) throw err.badRequest('缺少 grade_task_id', 'MISSING_PARAM')
    try {
      return startSession(user.user_id, grade_task_id)
    } catch (e) {
      if ((e as Error).message === 'GRADING_NOT_FOUND') throw err.notFound('批改结果')
      throw e
    }
  })

  app.get('/api/feynman/by-grade/:grade_task_id', async (req) => {
    const user = requireUser(req)
    const { grade_task_id } = req.params as { grade_task_id: string }
    const sessions = repo.listSessions(user.user_id, grade_task_id)
    return { sessions, latest: sessions[0] ? getSessionView(user.user_id, sessions[0].session_id) : null }
  })

  app.get('/api/feynman/:session_id', async (req) => {
    const user = requireUser(req)
    const { session_id } = req.params as { session_id: string }
    try {
      return getSessionView(user.user_id, session_id)
    } catch {
      throw err.notFound('费曼会话')
    }
  })

  app.post('/api/feynman/:session_id/answer', async (req) => {
    const user = requireUser(req)
    modelQuota.hit(user.user_id)
    const { session_id } = req.params as { session_id: string }
    const { answer, input_mode, utterance_id } = (req.body ?? {}) as { answer?: string; input_mode?: 'text' | 'voice'; utterance_id?: string }
    if (!answer || !String(answer).trim()) throw err.badRequest('讲解内容不能为空', 'EMPTY_ANSWER')
    const trace: CallTrace[] = []
    try {
      const res = await submitRound(
        user.user_id,
        session_id,
        String(answer),
        input_mode === 'voice' ? 'voice' : 'text',
        trace,
        { utteranceId: typeof utterance_id === 'string' && utterance_id ? utterance_id : null },
      )
      return { ...res, meta: { model_trace: trace, low_confidence: res.session.mastery_probability === null } }
    } catch (e) {
      const msg = (e as Error).message
      if (msg === 'SESSION_NOT_FOUND') throw err.notFound('费曼会话')
      if (msg === 'SESSION_FINISHED') throw err.badRequest('该会话已结束', 'SESSION_FINISHED')
      if (msg === 'NO_PENDING_ROUND') throw err.badRequest('当前没有待作答的轮次', 'NO_PENDING_ROUND')
      if (msg === 'UTTERANCE_NOT_FOUND') throw err.notFound('语音记录')
      throw e
    }
  })
}
