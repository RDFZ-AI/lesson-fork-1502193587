import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { ApiError } from '../lib/errors'

/** 当前课件宿主契约没有语音转写；文字作答和模型评分继续保留。 */
export default async function asrRoutes(app: FastifyInstance) {
  app.post('/api/asr', async (req) => {
    requireUser(req)
    throw new ApiError(503, 'ASR_UNAVAILABLE', '平台暂不提供语音转写，请使用文字作答')
  })
}
