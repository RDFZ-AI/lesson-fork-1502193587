import type { FastifyInstance } from 'fastify'
import { env } from '../../env'
import { ApiError } from '../../lib/errors'
import { assertKeyModel, assertKeyScope } from '../../api-keys'
import { acceptsAsrAudio, normalizeAudioMime, writeAsrUtterance } from '../../modules/archive'
import { transcribeForRole } from '../../modules/model-gateway'
import { recordApiUsage } from '../../modules/model-gateway/usage'
import { apiContext, withRequestSignal } from './index'

const MAX_AUDIO_BYTES = 10 * 1024 * 1024

export default async function v1AudioRoutes(app: FastifyInstance) {
  app.post('/v1/audio/transcriptions', async (req) => {
    const { key, owner, requestId } = apiContext(req)
    assertKeyScope(key, 'asr')

    let audio: Buffer | null = null
    let mime = ''
    let filename = 'audio.webm'
    const fields: { model?: string; store?: string } = {}
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer()
        if (!audio) {
          audio = buf
          mime = normalizeAudioMime(part.mimetype)
          filename = String(part.filename || 'audio.webm').slice(0, 120)
        }
      } else if (part.type === 'field') {
        if (part.fieldname === 'model') fields.model = String(part.value ?? '')
        if (part.fieldname === 'store') fields.store = String(part.value ?? '')
      }
    }
    const requestedModel = fields.model?.trim() || 'cuoti-asr'
    if (requestedModel !== 'cuoti-asr') {
      throw new ApiError(404, 'MODEL_NOT_FOUND', `未知模型：${requestedModel}`, '语音接口只支持 cuoti-asr')
    }
    assertKeyModel(key, 'cuoti-asr')
    if (!audio || !audio.length) throw new ApiError(400, 'NO_FILE', '缺少音频文件')
    if (audio.length > MAX_AUDIO_BYTES) throw new ApiError(413, 'FILE_TOO_LARGE', '音频超过 10MB 限制')
    if (!acceptsAsrAudio(mime, audio)) {
      throw new ApiError(400, 'BAD_MIME', '只接受 webm / ogg / wav / mp3 / m4a 音频文件')
    }

    const started = Date.now()
    const signal = withRequestSignal(req)
    try {
      const result = await transcribeForRole(
        { audio, mime, filename, signal: signal.signal },
        { requestId },
      )
      const ms = Date.now() - started
      const shouldArchive = env.archiveMode && env.asrArchive && fields.store !== '0'
      const archived = shouldArchive
        ? writeAsrUtterance({
            ownerId: key.owner_id,
            audio,
            mime,
            filename,
            text: result.text,
            model: result.model,
            provider: result.provider,
            latencyMs: ms,
            source: 'v1',
            requestId,
          })
        : null
      recordApiUsage({
        request_id: requestId,
        key_id: key.key_id,
        key_prefix: key.prefix,
        owner_id: owner.user_id,
        route: '/v1/audio/transcriptions',
        alias: 'cuoti-asr',
        role: 'asr',
        provider: result.provider,
        model: result.model,
        status: 'ok',
        latency_ms: ms,
      })
      return {
        text: result.text,
        request_id: requestId,
        model: 'cuoti-asr',
        ...(archived ? { utterance_id: archived.utterance_id } : {}),
      }
    } catch (error) {
      const e = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL', '语音转写失败')
      recordApiUsage({
        request_id: requestId,
        key_id: key.key_id,
        key_prefix: key.prefix,
        owner_id: owner.user_id,
        route: '/v1/audio/transcriptions',
        alias: 'cuoti-asr',
        role: 'asr',
        status: 'error',
        error_code: e.code,
        latency_ms: Date.now() - started,
      })
      throw error
    } finally {
      signal.cleanup()
    }
  })
}
