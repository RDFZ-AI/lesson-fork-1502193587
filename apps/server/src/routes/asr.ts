import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { env, getAudioDir } from '../env'
import { ApiError } from '../lib/errors'
import { newId, nowIso } from '../lib/util'
import { appendEvent, acceptsAsrAudio, asrExtForMime, normalizeAudioMime, writeAsrUtterance } from '../modules/archive'
import { atomicWriteFile } from '../modules/archive/util'
import { asrConfigured, transcribeAudio } from '../model-providers'
import { repo } from '../store/db'

const MAX_AUDIO_BYTES = 10 * 1024 * 1024

/**
 * 语音输入：录完再转，转写记录与音频进入存档（可用 store=0 或 ASR_ARCHIVE=0 关闭）。
 * 未配置硅基流动 XingChen ASR 密钥时返回 503。
 */
export default async function asrRoutes(app: FastifyInstance) {
  app.post('/api/asr', async (req) => {
    const user = requireUser(req)
    if (!asrConfigured()) {
      throw new ApiError(503, 'ASR_UNAVAILABLE', '语音转写模型未配置，请使用文字作答', '需配置 SILICONFLOW_KEY_ASR 与 MODEL_ASR')
    }
    const fields: { purpose?: string; session_id?: string; round_id?: string; store?: string } = {}
    let audio: Buffer | null = null
    let mime = ''
    let filename = 'answer.webm'
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer()
        if (!audio) {
          audio = buf
          mime = normalizeAudioMime(part.mimetype)
          filename = String(part.filename || 'answer.webm').slice(0, 120)
        }
      } else if (part.type === 'field') {
        const name = part.fieldname
        if (name === 'purpose' || name === 'session_id' || name === 'round_id' || name === 'store') {
          fields[name] = String(part.value ?? '')
        }
      }
    }
    if (!audio || !audio.length) throw new ApiError(400, 'NO_FILE', '缺少音频文件')
    if (audio.length > MAX_AUDIO_BYTES) throw new ApiError(413, 'FILE_TOO_LARGE', '音频超过 10MB 限制')
    if (!acceptsAsrAudio(mime, audio)) {
      throw new ApiError(400, 'BAD_MIME', '只接受 webm / ogg / wav / mp3 / m4a 音频文件')
    }
    const purpose = fields.purpose === 'feynman' ? 'feynman' : 'standalone'
    const sessionId = fields.session_id?.trim() || null
    const roundId = fields.round_id?.trim() || null
    if (purpose === 'feynman' && sessionId) {
      const session = repo.getSession(sessionId)
      if (!session || session.owner_id !== user.user_id) throw new ApiError(404, 'NOT_FOUND', '费曼会话不存在')
    }
    const started = Date.now()
    let result: { text: string; model: string; provider: string }
    try {
      result = await transcribeAudio({ audio, mime, filename })
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'ASR_UPSTREAM_ERROR'
      appendEvent('asr.failed', { owner_id: user.user_id, error_code: code, source: purpose })
      throw error
    }
    const ms = Date.now() - started
    const shouldArchive = env.archiveMode && env.asrArchive && fields.store !== '0'
    const archive = shouldArchive
      ? writeAsrUtterance({
          ownerId: user.user_id,
          audio,
          mime,
          filename,
          text: result.text,
          model: result.model,
          provider: result.provider,
          latencyMs: ms,
          source: purpose === 'feynman' ? 'feynman' : 'api',
          sessionId,
          roundId,
        })
      : null
    const utterance_id = archive?.utterance_id ?? newId('asr')
    let audioFile: string | null = null
    if (shouldArchive) {
      const ext = asrExtForMime(mime)
      const name = `${utterance_id}.${ext}`
      try {
        atomicWriteFile(path.join(getAudioDir(), name), audio, 0o600)
        audioFile = name
      } catch {
        audioFile = null
      }
    }
    repo.insertAsrUtterance({
      utterance_id,
      owner_id: user.user_id,
      text: result.text,
      model: result.model,
      input_mode: 'voice',
      mime,
      bytes: audio.length,
      sha256: archive?.sha256 ?? '',
      audio_blob_key: archive?.blob_key ?? null,
      audio_file: audioFile,
      source: purpose === 'feynman' ? 'feynman' : 'standalone',
      session_id: sessionId,
      round_id: roundId,
      created_at: nowIso(),
      archived_at: archive?.archived_at ?? null,
    })
    return {
      text: result.text,
      utterance_id,
      archived: Boolean(archive),
      meta: { bytes: audio.length, mime, duration_hint_ms: null, ms, mock: false, model: result.model },
    }
  })
}
