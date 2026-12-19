import type { FastifyInstance } from 'fastify'
import { env } from '../../env'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/util'
import { assertKeyModel, assertKeyScope } from '../../api-keys'
import {
  completeChatForRole,
  listAliases,
  resolveAlias,
  streamForRole,
  type ChatRole,
  type ModelMessage,
  type TokenUsage,
} from '../../modules/model-gateway'
import { recordApiUsage } from '../../modules/model-gateway/usage'
import { apiContext, withRequestSignal } from './index'

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/

function bad(message: string, code = 'BAD_REQUEST'): ApiError {
  return new ApiError(400, code, message)
}

function intInRange(raw: unknown, fallback: number, min: number, max: number, label: string): number {
  if (raw === undefined || raw === null) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) throw bad(`${label} 需为 ${min}–${max} 的整数`)
  return n
}

function numInRange(raw: unknown, fallback: number, min: number, max: number, label: string): number {
  if (raw === undefined || raw === null) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${label} 需为 ${min}–${max} 的数字`)
  return n
}

function parseMessages(raw: unknown, allowVision: boolean): { messages: ModelMessage[]; textChars: number } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 40) throw bad('messages 需为 1–40 条数组')
  const messages: ModelMessage[] = []
  let textChars = 0
  let images = 0
  for (const item of raw) {
    const role = (item as any)?.role
    if (role !== 'system' && role !== 'user' && role !== 'assistant') throw bad('messages.role 只能是 system / user / assistant')
    const content = (item as any)?.content
    if (typeof content === 'string') {
      textChars += content.length
      messages.push({ role, content })
      continue
    }
    if (!Array.isArray(content) || !content.length) throw bad('messages.content 需为字符串或非空内容数组')
    const parts: Exclude<ModelMessage['content'], string> = []
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        textChars += part.text.length
        parts.push({ type: 'text', text: part.text })
      } else if (part?.type === 'image_url') {
        if (!allowVision) throw bad('当前模型不支持图片输入，请改用 cuoti-vision', 'VISION_NOT_SUPPORTED')
        const url = String(part?.image_url?.url ?? '')
        if (url.length > 8_000_000) throw bad('单张图片过大', 'IMAGE_TOO_LARGE')
        const m = DATA_URL_RE.exec(url)
        if (!m) throw bad('图片仅支持 data:image/(png|jpeg|webp|gif);base64,...', 'BAD_IMAGE')
        images++
        if (images > 4) throw bad('单次请求最多 4 张图片', 'TOO_MANY_IMAGES')
        parts.push({ type: 'image', image: { data: m[2], mimeType: m[1] } })
      } else {
        throw bad('不支持的消息内容类型')
      }
    }
    messages.push({ role, content: parts })
  }
  if (textChars > 32000) throw bad('消息总长度超过 32000 字符', 'MESSAGE_TOO_LONG')
  return { messages, textChars }
}

function normalizeUsage(raw: TokenUsage | undefined, textChars: number, contentChars: number): { usage: Required<TokenUsage>; estimated: boolean } {
  const estimated = !raw || raw.total_tokens === undefined
  const prompt_tokens = raw?.prompt_tokens ?? Math.ceil(textChars / 4)
  const completion_tokens = raw?.completion_tokens ?? Math.ceil(contentChars / 4)
  const total_tokens = raw?.total_tokens ?? prompt_tokens + completion_tokens
  return { usage: { prompt_tokens, completion_tokens, total_tokens }, estimated }
}

export default async function v1ChatRoutes(app: FastifyInstance) {
  app.post('/v1/chat/completions', async (req, reply) => {
    const { key, owner, requestId } = apiContext(req)
    assertKeyScope(key, 'chat')
    const body = (req.body ?? {}) as Record<string, unknown>
    const alias = typeof body.model === 'string' ? body.model.trim() : ''
    if (!alias) throw bad('缺少 model')
    const aliasDef = resolveAlias(alias)
    if (!aliasDef) {
      throw new ApiError(404, 'MODEL_NOT_FOUND', `未知模型别名：${alias}`, `可用：${listAliases().map((a) => a.alias).join(' / ')}`)
    }
    if (aliasDef.role === 'asr' || aliasDef.role === 'ocr') {
      throw new ApiError(400, 'MODEL_NOT_CHAT', `模型 ${alias} 不支持 chat/completions`, '请使用 /v1/ocr 或 /v1/audio/transcriptions')
    }
    assertKeyModel(key, alias)
    const allowVision = aliasDef.capabilities.includes('vision')
    const parsed = parseMessages(body.messages, allowVision)
    const maxTokens = intInRange(body.max_tokens, 2048, 1, 8192, 'max_tokens')
    const temperature = numInRange(body.temperature, 0.7, 0, 2, 'temperature')
    const stream = body.stream === true
    const role = aliasDef.role as ChatRole
    const timeoutMs = (role === 'vision' ? env.visionTimeoutSec : env.llmTimeoutSec) * 1000

    const id = newId('chatcmpl')
    const created = Math.floor(Date.now() / 1000)
    const started = Date.now()
    const signal = withRequestSignal(req, reply)

    if (!stream) {
      try {
        const result = await completeChatForRole(role, parsed.messages, maxTokens, timeoutMs, {
          allowPlatformFallback: false,
          temperature,
          signal: signal.signal,
          requestId,
        })
        const { usage, estimated } = normalizeUsage(result.usage, parsed.textChars, result.content.length)
        recordApiUsage({
          request_id: requestId,
          key_id: key.key_id,
          key_prefix: key.prefix,
          owner_id: owner.user_id,
          route: '/v1/chat/completions',
          alias,
          role,
          provider: result.provider,
          model: result.model,
          status: 'ok',
          latency_ms: Date.now() - started,
          tokens_in: usage.prompt_tokens,
          tokens_out: usage.completion_tokens,
          total_tokens: usage.total_tokens,
          stream: false,
          estimated,
        })
        return {
          id,
          object: 'chat.completion',
          created,
          model: alias,
          choices: [{ index: 0, message: { role: 'assistant', content: result.content }, finish_reason: 'stop' }],
          usage,
        }
      } catch (error) {
        const e = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL', '模型调用失败')
        recordApiUsage({
          request_id: requestId,
          key_id: key.key_id,
          key_prefix: key.prefix,
          owner_id: owner.user_id,
          route: '/v1/chat/completions',
          alias,
          role,
          status: 'error',
          error_code: e.code,
          latency_ms: Date.now() - started,
          stream: false,
        })
        throw error
      } finally {
        signal.cleanup()
      }
    }

    // 流式：SSE 直写 response，不再走 Fastify reply.send
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-request-id': requestId,
    })
    let content = ''
    let meta = { model: '', provider: '' }
    let failure: ApiError | undefined
    try {
      for await (const chunk of streamForRole(role, parsed.messages, {
        maxTokens,
        timeoutMs,
        temperature,
        allowPlatformFallback: false,
        signal: signal.signal,
        requestId,
        onMeta: (m) => { meta = m },
      })) {
        content += chunk.delta
        raw.write(
          `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: alias, choices: [{ index: 0, delta: { content: chunk.delta }, finish_reason: null }] })}\n\n`,
        )
      }
      raw.write(
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: alias, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
      )
      raw.write('data: [DONE]\n\n')
      raw.end()
    } catch (error) {
      failure = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL', '模型调用失败')
      if (!raw.writableEnded) {
        raw.write(`data: ${JSON.stringify({ error: { code: failure.code, message: failure.message } })}\n\n`)
        raw.end()
      }
    } finally {
      signal.cleanup()
      const promptTokens = Math.ceil(parsed.textChars / 4)
      const completionTokens = Math.ceil(content.length / 4)
      recordApiUsage({
        request_id: requestId,
        key_id: key.key_id,
        key_prefix: key.prefix,
        owner_id: owner.user_id,
        route: '/v1/chat/completions',
        alias,
        role,
        provider: meta.provider || undefined,
        model: meta.model || undefined,
        status: failure ? 'error' : 'ok',
        error_code: failure?.code,
        latency_ms: Date.now() - started,
        tokens_in: promptTokens,
        tokens_out: completionTokens,
        total_tokens: promptTokens + completionTokens,
        stream: true,
        estimated: true,
      })
    }
    return reply
  })
}
