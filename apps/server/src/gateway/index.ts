import { env } from '../env'
import { ApiError } from '../lib/errors'
import { logger } from '../lib/logger'
import { currentRequest, platformCompletion } from '../host'
import { asrConfigured, modelForRole, probeAsr, probeRole, providerFor, providerLabelForRole, type ModelRole } from '../model-providers'
import { liveFeynman, liveFeynmanProbe, liveOcr, liveOcrFallback, liveReason, liveVision } from './live'
import type { OcrOutput, VisionOutput } from './mock'

export type Role = ModelRole
export interface CallTrace { role: string; model: string; ms: number }
export interface CallInput {
  imageBase64?: string; mime?: string; sampleId?: string | null; stemText?: string
  prompt?: string; payload?: string; isExamQuestion?: boolean
  /** feynman_probe：首次批改时生成追问所需的上下文（只传结构化字段） */
  probeContext?: string
}
async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    currentRequest().request.signal.throwIfAborted()
    try { return await run() }
    catch (error) {
      if (attempt >= 2 || !(error instanceof ApiError) || !['MODEL_UPSTREAM_BUSY', 'MODEL_UPSTREAM_ERROR', 'MODEL_EMPTY_OUTPUT'].includes(error.code)) throw error
      const signal = currentRequest().request.signal
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(signal.reason) }
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, 600 * 2 ** attempt)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      })
    }
  }
}
export async function call<T>(role: Role, input: CallInput, trace: CallTrace[] = []): Promise<T> {
  const started = Date.now()
  try {
    let result: unknown
    if (role === 'ocr') {
      if (!input.imageBase64 || !input.mime) throw new ApiError(400, 'MISSING_IMAGE', '缺少图片数据')
      const image = { imageBase64: input.imageBase64, mime: input.mime, timeoutMs: env.ocrTimeoutSec * 1000 }
      try { result = await withRetry(() => liveOcr(image)) }
      catch (error) {
        currentRequest().request.signal.throwIfAborted()
        if (error instanceof ApiError && error.code === 'OCR_BLANK_IMAGE') throw error
        result = await liveOcrFallback({ ...image, timeoutMs: env.llmTimeoutSec * 1000 })
      }
    } else if (role === 'vision') {
      if (!input.imageBase64 || !input.mime) throw new ApiError(400, 'MISSING_IMAGE', '缺少图片数据')
      result = await withRetry(() => liveVision({ imageBase64: input.imageBase64!, mime: input.mime!, timeoutMs: env.visionTimeoutSec * 1000 }))
    } else if (role === 'feynman_probe') {
      if (!input.probeContext) throw new ApiError(400, 'MISSING_PROBE_CONTEXT', '缺少追问上下文')
      result = await withRetry(() => liveFeynmanProbe({ payload: input.probeContext!, timeoutMs: env.llmTimeoutSec * 1000 }))
    } else if (input.prompt && input.payload) {
      result = await withRetry(() => liveFeynman({ prompt: input.prompt!, payload: input.payload!, timeoutMs: env.llmTimeoutSec * 1000 }))
    } else if (role === 'feynman') {
      throw new ApiError(400, 'MISSING_PROMPT', '缺少费曼评分参数')
    } else {
      if (!input.stemText) throw new ApiError(400, 'MISSING_STEM', '缺少题干文本')
      result = await withRetry(() => liveReason({ stemText: input.stemText!, timeoutMs: env.llmTimeoutSec * 1000 }))
    }
    return result as T
  } finally {
    const ms = Date.now() - started
    const model = modelForRole(role)
    trace.push({ role, model, ms })
    logger.info({ role, model, provider: providerLabelForRole(role), ms, mode: 'live' }, 'gateway.call')
  }
}
export function gatewayMode() {
  const direct = env.modelMode !== 'platform' && (['ocr', 'vision', 'reason', 'feynman', 'feynman_probe'] as const).some((role) => providerFor(role))
  return {
    mode: 'live',
    provider: direct ? (env.modelMode === 'direct' ? '直连模型（硅基流动 / 智谱）' : '直连模型（硅基流动 / 智谱），失败回退平台') : '宿主模型服务',
    models: {
      ocr: modelForRole('ocr'),
      vision: modelForRole('vision'),
      reason: modelForRole('reason'),
      feynman: modelForRole('feynman'),
      feynman_probe: modelForRole('feynman_probe'),
      asr: asrConfigured() ? env.siliconflow.modelAsr : 'unavailable',
    },
  }
}
export type { OcrOutput, VisionOutput }
export interface ProviderHealth {
  role: Role | 'asr'
  label: string
  model: string
  configured: boolean
  status: 'ok' | 'failed' | 'unconfigured' | 'unverified'
  latency_ms?: number
  error?: string
}
export async function healthCheck() {
  const defs: { role: ModelRole; label: string }[] = [
    { role: 'ocr', label: '印刷体识别' },
    { role: 'vision', label: '手写识别' },
    { role: 'reason', label: '解题与核验' },
    { role: 'feynman', label: '费曼评分' },
  ]
  // 未配置直连的通道统一走宿主平台模型探活一次
  let platformError: string | undefined
  let platformChecked = false
  const checkPlatform = async () => {
    if (platformChecked) return
    platformChecked = true
    try { await platformCompletion([{ role: 'user', content: 'ping' }], 1, 12000) }
    catch { platformError = '宿主模型请求失败，请稍后重试' }
  }
  const providers: ProviderHealth[] = await Promise.all(
    defs.map(async ({ role, label }): Promise<ProviderHealth> => {
      if (!providerFor(role)) {
        await checkPlatform()
        return {
          role,
          label,
          model: 'platform-selected',
          configured: true,
          status: platformError ? 'failed' : 'ok',
          error: platformError,
        }
      }
      const probe = await probeRole(role)
      return {
        role,
        label,
        model: probe.model,
        configured: probe.configured,
        status: probe.ok ? 'ok' : 'failed',
        latency_ms: probe.ms,
        error: probe.ok ? undefined : probe.error ?? '连接失败',
      }
    }),
  )
  const asr = await probeAsr()
  providers.push({
    role: 'asr',
    label: '语音转写',
    model: asr.model,
    configured: asr.configured,
    status: asr.ok ? 'ok' : asr.configured ? 'failed' : 'unconfigured',
    latency_ms: asr.ms || undefined,
    error: asr.ok ? undefined : asr.error,
  })
  return {
    mode: 'live',
    live_ready: providers.every((p) => p.status === 'ok'),
    providers,
    checked_at: new Date().toISOString(),
  }
}
