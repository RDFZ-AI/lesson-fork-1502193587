import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { repo } from '../store/db'

/**
 * 数据导出（下一迭代 F2）
 *
 * 目的：换设备 / 换部署时用户能带走自己的记录，避免"只有服务端一份"的风险。
 * 口径：只导出本人数据；图片给宿主鉴权的取图地址（不含签名密钥）；追问原文不导出。
 */
export default async function exportRoutes(app: FastifyInstance) {
  app.get('/api/export', async (req) => {
    const user = requireUser(req)
    const gradings = repo.listGradings(user.user_id, { limit: 10000 }).map((r) => {
      const g = repo.getGrading(r.task_id)
      return {
        ...r,
        result: g?.result ?? null,
        derivation: g?.derivation ?? [],
        created_at: g?.created_at ?? r.created_at,
      }
    })
    const schedules = repo.listSchedules(user.user_id)

    return {
      exported_at: new Date().toISOString(),
      version: 2,
      user: { user_id: user.user_id, email: user.email, display_name: user.display_name },
      gradings,
      asr: repo.listAsrUtterances(user.user_id, { limit: 1000 }),
      copies: gradings
        .map((g) => repo.listCopyAttempts(user.user_id, g.task_id))
        .flat()
        .map((c) => ({
          copy_id: c.copy_id,
          grade_task_id: c.grade_task_id,
          stem: c.stem,
          steps_count: c.steps_count,
          overall: c.grading?.overall ?? null,
          created_at: c.created_at,
        })),
      review: {
        // 只导出本人到期队列，不含他人的调度
        schedules: schedules.length ? schedules : [],
        attempts: gradings.flatMap((g) => repo.listAttempts(user.user_id, g.task_id)),
      },
      feynman: gradings.flatMap((g) =>
        repo.listSessions(user.user_id, g.task_id).map((s) => ({
          session: s,
          // 追问原文属于内部评分依据，不随导出外泄
          rounds: repo.listRounds(s.session_id).map((r) => ({ ...r, q_text: '' })),
        })),
      ),
      note: '图片以 /api/images/<image_id> 按当前身份鉴权拉取；本次导出含 ASR 转写记录（不含原始音频文件）；追问原文内部评分依据不随导出外泄；不含模型密钥。',
    }
  })
}
