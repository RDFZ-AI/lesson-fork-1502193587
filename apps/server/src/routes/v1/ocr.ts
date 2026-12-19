import sharp from 'sharp'
import type { FastifyInstance } from 'fastify'
import { env } from '../../env'
import { ApiError } from '../../lib/errors'
import { assertKeyModel, assertKeyScope } from '../../api-keys'
import { appendEvent, defaultBlobStore } from '../../modules/archive'
import { OCR_SYSTEM_PROMPT } from '../../modules/ocr-text'
import { completeForRole, modelForRole, providerLabelForRole, type ModelMessage } from '../../modules/model-gateway'
import { recordApiUsage } from '../../modules/model-gateway/usage'
import { apiContext, withRequestSignal } from './index'

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])

export default async function v1OcrRoutes(app: FastifyInstance) {
  app.post('/v1/ocr', async (req) => {
    const { key, owner, requestId } = apiContext(req)
    assertKeyScope(key, 'ocr')
    assertKeyModel(key, 'cuoti-ocr')

    let fileBuf: Buffer | null = null
    let mime = ''
    let filename = 'image.png'
    let store = '0'
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer()
        if (!fileBuf) {
          fileBuf = buf
          mime = String(part.mimetype ?? '').split(';')[0].trim().toLowerCase()
          filename = String(part.filename || 'image.png').slice(0, 120)
        }
      } else if (part.type === 'field' && part.fieldname === 'store') {
        store = String(part.value ?? '0')
      }
    }
    if (!fileBuf || !fileBuf.length) throw new ApiError(400, 'NO_FILE', '缺少图片文件')
    if (fileBuf.length > MAX_IMAGE_BYTES) throw new ApiError(413, 'FILE_TOO_LARGE', '图片超过 10MB 限制')
    if (!IMAGE_MIMES.has(mime)) throw new ApiError(400, 'BAD_MIME', '只接受 jpeg / png / webp 图片')
    try {
      await sharp(fileBuf).metadata()
    } catch {
      throw new ApiError(400, 'BAD_IMAGE', '文件内容不是有效图片')
    }

    const messages: ModelMessage[] = [
      { role: 'system', content: OCR_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: '转写图片中的印刷体文字与公式。' },
          { type: 'image', image: { data: fileBuf.toString('base64'), mimeType: mime } },
        ],
      },
    ]
    const started = Date.now()
    const signal = withRequestSignal(req)
    try {
      const text = await completeForRole('ocr', messages, 2000, env.ocrTimeoutSec * 1000, {
        allowPlatformFallback: false,
        signal: signal.signal,
        requestId,
      })
      if (store === '1' && env.archiveMode) {
        try {
          const blob = defaultBlobStore().put(fileBuf)
          appendEvent('ocr.stored', { owner_id: key.owner_id, sha256: blob.sha256, bytes: blob.bytes })
        } catch { /* 归档失败不影响 OCR 响应 */ }
      }
      const tokensIn = Math.ceil(OCR_SYSTEM_PROMPT.length / 4) + 1000
      const tokensOut = Math.ceil(text.length / 4)
      recordApiUsage({
        request_id: requestId,
        key_id: key.key_id,
        key_prefix: key.prefix,
        owner_id: owner.user_id,
        route: '/v1/ocr',
        alias: 'cuoti-ocr',
        role: 'ocr',
        provider: providerLabelForRole('ocr'),
        model: modelForRole('ocr'),
        status: 'ok',
        latency_ms: Date.now() - started,
        tokens_in: tokensIn,
        tokens_out: tokensOut,
        total_tokens: tokensIn + tokensOut,
        estimated: true,
      })
      return {
        request_id: requestId,
        model: 'cuoti-ocr',
        text,
        meta: { ms: Date.now() - started, bytes: fileBuf.length, mime },
      }
    } catch (error) {
      const e = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL', 'OCR 调用失败')
      recordApiUsage({
        request_id: requestId,
        key_id: key.key_id,
        key_prefix: key.prefix,
        owner_id: owner.user_id,
        route: '/v1/ocr',
        alias: 'cuoti-ocr',
        role: 'ocr',
        provider: providerLabelForRole('ocr'),
        model: modelForRole('ocr'),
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
