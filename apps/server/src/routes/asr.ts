import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { ApiError } from '../lib/errors'

export default async function asrRoutes(app: FastifyInstance) {
  app.post('/api/asr', async req => {
    requireUser(req)
    throw new ApiError(503, 'ASR_UNAVAILABLE', '平台暂未提供语音转写，请使用文字作答')
  })
}
