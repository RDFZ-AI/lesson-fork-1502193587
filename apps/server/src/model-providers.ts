import { env } from './env'
import { lessonRequests, platformCompletion, type ModelMessage } from './host'
import { ApiError } from './lib/errors'

/**
 * 直连模型供应商（硅基流动 / 智谱官方）。
 *
 * 配置了对应密钥时走直连；未配置或 DIRECT_MODELS=0 时回退到宿主平台模型
 * （rdfz 运行时注入的 runtimeServices.chatCompletion）。
 *
 * 密钥只从环境变量 / .env 读取，不写进代码与前端产物。
 */
export type ModelRole = 'ocr' | 'ocr_fallback' | 'vision' | 'reason' | 'feynman' | 'feynman_probe'

export interface ProviderTarget {
  provider: 'siliconflow' | 'zhipu'
  providerLabel: string
  baseUrl: string
  key: string
  model: string
}

function targetSiliconFlow(key: string, model: string): ProviderTarget | null {
  if (!env.directModels || !key || !model) return null
  return { provider: 'siliconflow', providerLabel: '硅基流动', baseUrl: env.siliconflow.baseUrl, key, model }
}

function targetZhipu(key: string, model: string): ProviderTarget | null {
  if (!env.directModels || !key || !model) return null
  return { provider: 'zhipu', providerLabel: '智谱', baseUrl: env.zhipu.baseUrl, key, model }
}

/** 各业务角色对应的供应商与模型 */
export function providerFor(role: ModelRole): ProviderTarget | null {
  switch (role) {
    case 'ocr':
      return targetSiliconFlow(env.siliconflow.keyOcr, env.siliconflow.modelOcr)
    case 'ocr_fallback':
      return (
        targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelOcrFallback) ??
        targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm)
      )
    case 'vision':
      if (env.visionProvider === 'zhipu') {
        return (
          targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm) ??
          targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelDeepseek)
        )
      }
      return (
        targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelDeepseek) ??
        targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm)
      )
    case 'reason':
    case 'feynman_probe':
      return (
        targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelDeepseek) ??
        targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm)
      )
    case 'feynman':
      return (
        targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelFeynman) ??
        targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm)
      )
  }
}

export function modelForRole(role: ModelRole): string {
  return providerFor(role)?.model ?? 'platform-selected'
}

export function providerLabelForRole(role: ModelRole): string {
  return providerFor(role)?.providerLabel ?? '宿主模型服务'
}

export function asrConfigured(): boolean {
  return Boolean(env.directModels && env.siliconflow.keyAsr && env.siliconflow.modelAsr)
}

function detailOf(text: string): string {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as any
    const message = parsed?.error?.message ?? parsed?.message ?? parsed?.error
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 200)
  } catch { /* 非 JSON，直接截断 */ }
  return raw.slice(0, 200)
}

function upstreamError(status: number, body: string): ApiError {
  const detail = detailOf(body)
  if (status === 401 || status === 403) {
    return new ApiError(502, 'MODEL_AUTH_FAILED', `模型鉴权失败（${status}）`, `请检查对应平台的 API Key 是否有效${detail ? `：${detail}` : ''}`)
  }
  if (status === 404) {
    return new ApiError(502, 'MODEL_NOT_FOUND', `模型不存在或接口不支持（404）`, `请检查模型名与接口地址${detail ? `：${detail}` : ''}`)
  }
  if (status === 429 || status >= 500) {
    return new ApiError(503, 'MODEL_UPSTREAM_BUSY', `模型服务繁忙（${status}）`, detail || '请稍后重试')
  }
  return new ApiError(502, 'MODEL_UPSTREAM_ERROR', `模型请求被拒绝（${status}）`, detail || undefined)
}

function toOpenAiMessages(messages: ModelMessage[]): { role: string; content: unknown }[] {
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

function timeoutError(ms: number): ApiError {
  return new ApiError(504, 'MODEL_UPSTREAM_TIMEOUT', `模型响应超时（${Math.round(ms / 1000)} 秒）`, '模型可能较忙或超时上限过短，请重试')
}

async function postJson(
  target: ProviderTarget,
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ status: number; text: string; json: any }> {
  const parentSignal = lessonRequests.getStore()?.request.signal
  parentSignal?.throwIfAborted()
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, timeoutMs)
  const onParentAbort = () => ctrl.abort(parentSignal?.reason)
  parentSignal?.addEventListener('abort', onParentAbort, { once: true })
  try {
    const res = await fetch(`${target.baseUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    if (!res.ok) throw upstreamError(res.status, text)
    let json: any = null
    if (text) {
      try { json = JSON.parse(text) } catch { throw new ApiError(502, 'MODEL_BAD_OUTPUT', '模型服务返回了无法解析的响应') }
    }
    return { status: res.status, text, json }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (parentSignal?.aborted) throw parentSignal.reason ?? new ApiError(499, 'CANCELLED', '请求已取消')
    if (timedOut) throw timeoutError(timeoutMs)
    const message = error instanceof Error ? error.message : String(error)
    throw new ApiError(502, 'MODEL_UPSTREAM_ERROR', '模型服务网络请求失败', message.slice(0, 200))
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}

/**
 * 统一模型调用入口：有直连配置走直连，否则回退宿主平台模型。
 * 返回模型输出文本；直连与平台都要求非空内容。
 */
export async function completeForRole(
  role: ModelRole,
  messages: ModelMessage[],
  maxTokens: number,
  timeoutMs: number,
): Promise<string> {
  const target = providerFor(role)
  if (!target) return platformCompletion(messages, maxTokens, timeoutMs)
  // 智谱 GLM-5.3-Flash 始终思考，输出预算需覆盖 reasoning 才不会只剩空 content
  const budget = target.provider === 'zhipu' ? Math.max(maxTokens, role === 'vision' ? 8000 : 4000) : maxTokens
  const { json } = await postJson(
    target,
    '/chat/completions',
    { model: target.model, temperature: 0, max_tokens: budget, messages: toOpenAiMessages(messages) },
    timeoutMs,
  )
  const content = json?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError(502, 'MODEL_EMPTY_OUTPUT', '模型返回空内容')
  }
  return content
}

export interface ProbeResult {
  role: ModelRole
  provider: string
  model: string
  configured: boolean
  ok: boolean
  ms: number
  error?: string
}

/** 轻量探活：只发 1 token 的请求，不送题目内容；HTTP 2xx 即判定连通（推理模型 content 可能为空） */
export async function probeRole(role: ModelRole): Promise<ProbeResult> {
  const target = providerFor(role)
  if (!target) return { role, provider: '宿主模型服务', model: 'platform-selected', configured: false, ok: false, ms: 0, error: '未配置直连模型' }
  const timeoutMs = role === 'ocr' || role === 'ocr_fallback' ? Math.max(60000, env.ocrTimeoutSec * 1000) : 20000
  const started = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`${target.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}` },
      body: JSON.stringify({ model: target.model, temperature: 0, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      signal: ctrl.signal,
    })
    const ms = Date.now() - started
    if (res.ok) return { role, provider: target.providerLabel, model: target.model, configured: true, ok: true, ms }
    const body = await res.text().catch(() => '')
    const detail = detailOf(body) || `HTTP ${res.status}`
    return { role, provider: target.providerLabel, model: target.model, configured: true, ok: false, ms, error: detail }
  } catch (error) {
    return {
      role,
      provider: target.providerLabel,
      model: target.model,
      configured: true,
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error && error.name === 'AbortError' ? `请求超时（${Math.round(timeoutMs / 1000)} 秒）` : (error instanceof Error ? error.message : '网络异常'),
    }
  } finally {
    clearTimeout(timer)
  }
}

export interface AsrInput {
  audio: Buffer
  mime: string
  filename: string
  timeoutMs?: number
}

/** 语音转写：硅基流动 /audio/transcriptions（XingChen ASR） */
export async function transcribeAudio(input: AsrInput): Promise<{ text: string }> {
  if (!asrConfigured()) {
    throw new ApiError(503, 'ASR_UNAVAILABLE', '语音转写模型未配置', '请设置 SILICONFLOW_KEY_ASR 与 MODEL_ASR')
  }
  const parentSignal = lessonRequests.getStore()?.request.signal
  const ctrl = new AbortController()
  let timedOut = false
  const timeoutMs = input.timeoutMs ?? 90000
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, timeoutMs)
  const onParentAbort = () => ctrl.abort(parentSignal?.reason)
  parentSignal?.addEventListener('abort', onParentAbort, { once: true })
  try {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(input.audio)], { type: input.mime }), input.filename || 'answer.webm')
    form.append('model', env.siliconflow.modelAsr)
    const res = await fetch(`${env.siliconflow.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.siliconflow.keyAsr}` },
      body: form,
      signal: ctrl.signal,
    })
    const text = await res.text()
    if (!res.ok) throw upstreamError(res.status, text)
    let json: any = null
    try { json = text ? JSON.parse(text) : null } catch { throw new ApiError(502, 'MODEL_BAD_OUTPUT', '语音转写返回无法解析的响应') }
    return { text: String(json?.text ?? '').trim() }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (parentSignal?.aborted) throw parentSignal.reason ?? new ApiError(499, 'CANCELLED', '请求已取消')
    if (timedOut) throw timeoutError(timeoutMs)
    throw new ApiError(502, 'ASR_UPSTREAM_ERROR', '语音转写请求失败', error instanceof Error ? error.message.slice(0, 200) : undefined)
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}

/** ASR 探活：发送 0.5 秒静音 WAV（不包含用户语音），HTTP 200 即判定连通 */
export async function probeAsr(): Promise<{ configured: boolean; ok: boolean; ms: number; error?: string; model: string }> {
  if (!asrConfigured()) return { configured: false, ok: false, ms: 0, error: '未配置 SILICONFLOW_KEY_ASR', model: '未配置' }
  const sampleRate = 16000
  const samples = sampleRate / 2
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write('WAVE', 8)
  wav.write('fmt ', 12)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  const started = Date.now()
  try {
    await transcribeAudio({ audio: wav, mime: 'audio/wav', filename: 'probe.wav', timeoutMs: 20000 })
    return { configured: true, ok: true, ms: Date.now() - started, model: env.siliconflow.modelAsr }
  } catch (error) {
    const message = error instanceof ApiError ? `${error.message}${error.hint ? `：${error.hint}` : ''}` : (error instanceof Error ? error.message : '网络异常')
    return { configured: true, ok: false, ms: Date.now() - started, error: message, model: env.siliconflow.modelAsr }
  }
}
