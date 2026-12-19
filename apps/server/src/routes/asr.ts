import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { ApiError } from '../lib/errors'
import { asrConfigured, transcribeAudio } from '../model-providers'

/**
 * 语音输入：录完再转，音频不长期落盘，只回传文本。
 * 配置了硅基流动 XingChen ASR 密钥时可用；未配置返回 503。
 */
export default async function asrRoutes(app: FastifyInstance) {
  app.post('/api/asr', async (req) => {
    requireUser(req)
    if (!asrConfigured()) {
      throw new ApiError(503, 'ASR_UNAVAILABLE', '语音转写模型未配置，请使用文字作答', '需配置 SILICONFLOW_KEY_ASR 与 MODEL_ASR')
    }
    const file = await req.file({ limits: { fileSize: 10 * 1024 * 1024 } })
    if (!file) throw new ApiError(400, 'NO_FILE', '缺少音频文件')
    const audio = await file.toBuffer()
    if (!audio.length) throw new ApiError(400, 'EMPTY_FILE', '音频为空')
    if (!file.mimetype.startsWith('audio/')) throw new ApiError(400, 'BAD_MIME', '只接受音频文件')
    const started = Date.now()
    const result = await transcribeAudio({ audio, mime: file.mimetype, filename: file.filename || 'answer.webm' })
    return {
      text: result.text,
      meta: { bytes: audio.length, mime: file.mimetype, duration_hint_ms: null, ms: Date.now() - started, mock: false },
    }
  })
}
