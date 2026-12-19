import { env } from '../../env'
import { lessonRequests, platformCompletion } from '../../host'
import { ApiError } from '../../lib/errors'
import { logger } from '../../lib/logger'
import { transcribe } from './adapters/siliconflow-asr'
import { chatOnce, chatStream } from './adapters/openai-compatible'
import { breaker } from './circuit'
import { targetsForRole } from './registry'
import type { AsrInput, AsrResult, ChatResult, ChatRole, ModelMessage, ProviderTarget, StreamChunk } from './types'

export interface CompleteOptions {
  signal?: AbortSignal
  allowPlatformFallback?: boolean
  temperature?: number
  requestId?: string
}

export interface StreamOptions extends CompleteOptions {
  maxTokens?: number
  timeoutMs?: number
  onMeta?: (meta: { model: string; provider: string }) => void
}

const RETRYABLE = new Set(['MODEL_UPSTREAM_BUSY', 'MODEL_UPSTREAM_ERROR', 'MODEL_EMPTY_OUTPUT', 'MODEL_UPSTREAM_TIMEOUT'])

function hasLessonContext(): boolean {
  return Boolean(lessonRequests.getStore())
}

function isRetryable(error: unknown): boolean {
  return error instanceof ApiError && RETRYABLE.has(error.code)
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new ApiError(499, 'CANCELLED', '请求已取消')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    if (signal?.aborted) { clearTimeout(timer); reject(signal.reason ?? new ApiError(499, 'CANCELLED', '请求已取消')); return }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function notConfiguredError(): ApiError {
  return new ApiError(
    503,
    'MODEL_NOT_CONFIGURED',
    env.modelMode === 'platform' ? '当前为平台模型模式，没有可用的直连模型' : '模型通道未配置',
    '请检查 .env 或环境变量中的 SILICONFLOW_KEY_* / ZHIPU_KEY_GLM 与 MODEL_MODE',
  )
}

function targetKey(target: ProviderTarget): string {
  return `${target.provider}:${target.model}`
}

/**
 * 统一模型调用入口（返回完整结果，含真实模型名与 usage）：按角色目标链依次尝试
 * （重试 → 熔断 → 兜底），不读取宿主请求上下文里的 signal；平台回退只在 auto/platform 且处于课件上下文时发生。
 */
export async function completeChatForRole(
  role: ChatRole,
  messages: ModelMessage[],
  maxTokens: number,
  timeoutMs: number,
  opts: CompleteOptions = {},
): Promise<ChatResult> {
  const targets = targetsForRole(role)
  const allowPlatform = opts.allowPlatformFallback !== false
  if (!targets.length) {
    if (allowPlatform && hasLessonContext() && (env.modelMode === 'platform' || env.modelMode === 'auto')) {
      const content = await platformCompletion(messages, maxTokens, timeoutMs)
      return { content, model: 'platform-selected', provider: '宿主模型服务' }
    }
    throw notConfiguredError()
  }

  let lastError: unknown
  for (const target of targets) {
    const bkey = targetKey(target)
    if (breaker.isOpen(bkey)) continue
    for (let attempt = 0; attempt <= env.gatewayMaxRetries; attempt++) {
      const started = Date.now()
      try {
        const result = await chatOnce(target, role, messages, {
          maxTokens,
          timeoutMs,
          signal: opts.signal,
          temperature: opts.temperature,
          requestId: opts.requestId,
        })
        breaker.onSuccess(bkey)
        logger.info(
          { role, model: target.model, provider: target.providerLabel, ms: Date.now() - started, attempt, mode: env.modelMode, request_id: opts.requestId },
          'gateway.complete',
        )
        return result
      } catch (error) {
        if (error instanceof ApiError && error.status === 499) throw error
        lastError = error
        if (!isRetryable(error) || attempt >= env.gatewayMaxRetries) {
          breaker.onFailure(bkey)
          break
        }
        await sleepWithSignal(600 * 2 ** attempt, opts.signal)
      }
    }
  }

  if (allowPlatform && env.modelMode === 'auto' && hasLessonContext()) {
    try {
      const content = await platformCompletion(messages, maxTokens, timeoutMs)
      return { content, model: 'platform-selected', provider: '宿主模型服务' }
    } catch (error) {
      logger.warn({ err: error, role }, 'gateway.platform_fallback_failed')
    }
  }
  if (lastError instanceof ApiError) throw lastError
  throw new ApiError(503, 'MODEL_UPSTREAM_BUSY', '模型服务暂时不可用，请稍后重试')
}

/** 业务侧兼容入口：只返回模型输出文本 */
export async function completeForRole(
  role: ChatRole,
  messages: ModelMessage[],
  maxTokens: number,
  timeoutMs: number,
  opts: CompleteOptions = {},
): Promise<string> {
  const result = await completeChatForRole(role, messages, maxTokens, timeoutMs, opts)
  return result.content
}

/** 流式调用：首个 chunk 前失败可切下一个目标；已产出后失败直接抛错 */
export async function* streamForRole(
  role: ChatRole,
  messages: ModelMessage[],
  opts: StreamOptions = {},
): AsyncGenerator<StreamChunk> {
  const targets = targetsForRole(role)
  if (!targets.length) throw notConfiguredError()
  let lastError: unknown
  for (const target of targets) {
    const bkey = targetKey(target)
    if (breaker.isOpen(bkey)) continue
    const started = Date.now()
    let produced = false
    try {
      for await (const chunk of chatStream(target, role, messages, {
        maxTokens: opts.maxTokens ?? 2048,
        timeoutMs: opts.timeoutMs ?? env.llmTimeoutSec * 1000,
        signal: opts.signal,
        temperature: opts.temperature,
      })) {
        if (!produced) {
          produced = true
          breaker.onSuccess(bkey)
          opts.onMeta?.({ model: target.model, provider: target.providerLabel })
          logger.info(
            { role, model: target.model, provider: target.providerLabel, ms: Date.now() - started, mode: env.modelMode, request_id: opts.requestId, stream: true },
            'gateway.stream',
          )
        }
        yield chunk
      }
      if (!produced) breaker.onSuccess(bkey)
      return
    } catch (error) {
      if (error instanceof ApiError && error.status === 499) throw error
      breaker.onFailure(bkey)
      if (produced) throw error
      lastError = error
    }
  }
  if (lastError instanceof ApiError) throw lastError
  throw new ApiError(503, 'MODEL_UPSTREAM_BUSY', '模型服务暂时不可用，请稍后重试')
}

/** 语音转写：只走直连 asr 目标链，不回落平台 */
export async function transcribeForRole(input: AsrInput, _opts: { requestId?: string } = {}): Promise<AsrResult> {
  const targets = targetsForRole('asr')
  if (!targets.length) {
    throw new ApiError(503, 'ASR_UNAVAILABLE', '语音转写模型未配置', '请设置 SILICONFLOW_KEY_ASR 与 MODEL_ASR')
  }
  let lastError: unknown
  for (const target of targets) {
    const bkey = targetKey(target)
    if (breaker.isOpen(bkey)) continue
    const maxRetries = Math.min(1, env.gatewayMaxRetries)
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const started = Date.now()
      try {
        const result = await transcribe(target, input)
        breaker.onSuccess(bkey)
        logger.info({ role: 'asr', model: target.model, provider: target.providerLabel, ms: Date.now() - started, attempt }, 'gateway.asr')
        return result
      } catch (error) {
        if (error instanceof ApiError && error.status === 499) throw error
        lastError = error
        if (!isRetryable(error) || attempt >= maxRetries) {
          breaker.onFailure(bkey)
          break
        }
        await sleepWithSignal(600 * 2 ** attempt, input.signal)
      }
    }
  }
  if (lastError instanceof ApiError) throw lastError
  throw new ApiError(503, 'ASR_UPSTREAM_ERROR', '语音转写服务暂时不可用，请稍后重试')
}

export function getBreakerSnapshot() {
  return breaker.snapshot()
}

export function resetGatewayState(): void {
  breaker.reset()
}
