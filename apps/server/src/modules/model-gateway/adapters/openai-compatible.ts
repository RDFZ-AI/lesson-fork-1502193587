import { ApiError } from '../../../lib/errors'
import type { ChatResult, ChatRole, ModelMessage, ProviderTarget, StreamChunk, TokenUsage } from '../types'

/** 上游错误体里提取可用信息（截断 200 字符，绝不带 key） */
export function detailOf(text: string): string {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as any
    const message = parsed?.error?.message ?? parsed?.message ?? parsed?.error
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 200)
  } catch { /* 非 JSON，直接截断 */ }
  return raw.slice(0, 200)
}

export function upstreamError(status: number, body: string): ApiError {
  const detail = detailOf(body)
  if (status === 401 || status === 403) {
    return new ApiError(502, 'MODEL_AUTH_FAILED', `模型鉴权失败（${status}）`, `请检查对应平台的 API Key 是否有效${detail ? `：${detail}` : ''}`)
  }
  if (status === 404) {
    return new ApiError(502, 'MODEL_NOT_FOUND', '模型不存在或接口不支持（404）', `请检查模型名与接口地址${detail ? `：${detail}` : ''}`)
  }
  if (status === 429 || status >= 500) {
    return new ApiError(503, 'MODEL_UPSTREAM_BUSY', `模型服务繁忙（${status}）`, detail || '请稍后重试')
  }
  return new ApiError(502, 'MODEL_UPSTREAM_ERROR', `模型请求被拒绝（${status}）`, detail || undefined)
}

export function timeoutError(ms: number): ApiError {
  return new ApiError(504, 'MODEL_UPSTREAM_TIMEOUT', `模型响应超时（${Math.round(ms / 1000)} 秒）`, '模型可能较忙或超时上限过短，请重试')
}

export interface TimeoutSignal {
  signal: AbortSignal
  didTimeout: () => boolean
  cleanup: () => void
}

/** 超时与父级信号合并：父级取消保留父级原因，超时单独标记 */
export function withTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number): TimeoutSignal {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, timeoutMs)
  const onParentAbort = () => ctrl.abort(parent?.reason)
  if (parent) {
    if (parent.aborted) ctrl.abort(parent.reason)
    else parent.addEventListener('abort', onParentAbort, { once: true })
  }
  return {
    signal: ctrl.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    },
  }
}

export function toOpenAiMessages(messages: ModelMessage[]): { role: string; content: unknown }[] {
  return messages.map((message) => {
    if (typeof message.content === 'string') return { role: message.role, content: message.content }
    return {
      role: message.role,
      content: message.content.map((part) =>
        part.type === 'text'
          ? { type: 'text', text: part.text }
          : { type: 'image_url', image_url: { url: `data:${part.image.mimeType};base64,${part.image.data}` } },
      ),
    }
  })
}

function chatBudget(target: ProviderTarget, role: ChatRole, maxTokens: number): number {
  // 智谱 GLM-5.3-Flash 始终思考，输出预算需覆盖 reasoning 才不会只剩空 content
  return target.provider === 'zhipu' ? Math.max(maxTokens, role === 'vision' ? 8000 : 4000) : maxTokens
}

function parseUsage(raw: any): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: TokenUsage = {}
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const) {
    const n = Number(raw[key])
    if (Number.isFinite(n) && n >= 0) out[key] = n
  }
  return Object.keys(out).length ? out : undefined
}

export interface ChatOnceOptions {
  maxTokens: number
  timeoutMs: number
  signal?: AbortSignal
  temperature?: number
  requestId?: string
}

/** 非流式 chat/completions：不依赖宿主请求上下文 */
export async function chatOnce(
  target: ProviderTarget,
  role: ChatRole,
  messages: ModelMessage[],
  opts: ChatOnceOptions,
): Promise<ChatResult> {
  const t = withTimeoutSignal(opts.signal, opts.timeoutMs)
  try {
    const res = await fetch(`${target.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}` },
      body: JSON.stringify({
        model: target.model,
        temperature: opts.temperature ?? 0,
        max_tokens: chatBudget(target, role, opts.maxTokens),
        messages: toOpenAiMessages(messages),
      }),
      signal: t.signal,
    })
    const text = await res.text()
    if (!res.ok) throw upstreamError(res.status, text)
    let json: any = null
    if (text) {
      try { json = JSON.parse(text) } catch { throw new ApiError(502, 'MODEL_BAD_OUTPUT', '模型服务返回了无法解析的响应') }
    }
    const content = json?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      throw new ApiError(502, 'MODEL_EMPTY_OUTPUT', '模型返回空内容')
    }
    return { content, model: target.model, provider: target.providerLabel, usage: parseUsage(json?.usage) }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (opts.signal?.aborted) throw new ApiError(499, 'CANCELLED', '请求已取消')
    if (t.didTimeout()) throw timeoutError(opts.timeoutMs)
    throw new ApiError(502, 'MODEL_UPSTREAM_ERROR', '模型服务网络请求失败', error instanceof Error ? error.message.slice(0, 200) : undefined)
  } finally {
    t.cleanup()
  }
}

export interface ChatStreamOptions {
  maxTokens: number
  timeoutMs: number
  signal?: AbortSignal
  temperature?: number
}

/** 流式 chat/completions：解析 OpenAI 兼容 SSE，逐个产出 delta 文本 */
export async function* chatStream(
  target: ProviderTarget,
  role: ChatRole,
  messages: ModelMessage[],
  opts: ChatStreamOptions,
): AsyncGenerator<StreamChunk> {
  const t = withTimeoutSignal(opts.signal, opts.timeoutMs)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const res = await fetch(`${target.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${target.key}` },
      body: JSON.stringify({
        model: target.model,
        temperature: opts.temperature ?? 0,
        max_tokens: chatBudget(target, role, opts.maxTokens),
        messages: toOpenAiMessages(messages),
        stream: true,
      }),
      signal: t.signal,
    })
    if (!res.ok) {
      const body = await res.text()
      throw upstreamError(res.status, body)
    }
    if (!res.body) throw new ApiError(502, 'MODEL_BAD_OUTPUT', '模型服务未返回流式响应')
    reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let sep = buffer.indexOf('\n\n')
      while (sep >= 0) {
        const block = buffer.slice(0, sep)
        buffer = buffer.slice(sep + 2)
        for (const line of block.split('\n')) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) continue
          const data = trimmed.slice(5).trim()
          if (!data) continue
          if (data === '[DONE]') return
          try {
            const json = JSON.parse(data) as any
            const delta = json?.choices?.[0]?.delta?.content
            if (typeof delta === 'string' && delta) yield { delta }
          } catch { /* 忽略无法解析的 SSE 行 */ }
        }
        sep = buffer.indexOf('\n\n')
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (opts.signal?.aborted) throw new ApiError(499, 'CANCELLED', '请求已取消')
    if (t.didTimeout()) throw timeoutError(opts.timeoutMs)
    throw new ApiError(502, 'MODEL_UPSTREAM_ERROR', '模型流式请求失败', error instanceof Error ? error.message.slice(0, 200) : undefined)
  } finally {
    t.cleanup()
    try { await reader?.cancel() } catch { /* ignore */ }
  }
}

/** 轻量探活：只发 1 token 的请求，2xx 即判定连通（推理模型 content 可能为空） */
export async function probe(target: ProviderTarget, timeoutMs: number): Promise<{ ok: boolean; ms: number; error?: string }> {
  const started = Date.now()
  const t = withTimeoutSignal(undefined, timeoutMs)
  try {
    const res = await fetch(`${target.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}` },
      body: JSON.stringify({ model: target.model, temperature: 0, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      signal: t.signal,
    })
    const ms = Date.now() - started
    if (res.ok) return { ok: true, ms }
    const body = await res.text().catch(() => '')
    return { ok: false, ms, error: detailOf(body) || `HTTP ${res.status}` }
  } catch (error) {
    return {
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error && error.name === 'AbortError' ? `请求超时（${Math.round(timeoutMs / 1000)} 秒）` : (error instanceof Error ? error.message : '网络异常'),
    }
  } finally {
    t.cleanup()
  }
}
