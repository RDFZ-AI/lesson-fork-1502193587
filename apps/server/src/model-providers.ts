import { ApiError } from './lib/errors'
import { lessonRequests, platformCompletion, type ModelMessage } from './host'
import {
  asrConfigured as configured,
  completeForRole as complete,
  listAliases,
  modelForRole as modelOf,
  probeAsr as probeAsrImpl,
  probeRole as probeRoleImpl,
  providerFor as providerOf,
  providerLabelForRole as providerLabelOf,
  publicModelList,
  resolveAlias,
  targetsForRole as standaloneTargets,
  transcribeForRole as standaloneTranscribe,
} from './modules/model-gateway'
import type { AsrInput, AsrResult, ChatRole, ModelRole, ProbeResult } from './modules/model-gateway'

export type { ModelRole, AsrInput, AsrResult, ProbeResult }
export { resolveAlias, listAliases, publicModelList }

// 主课件请求不能选择供应商或回退直连；独立 API 入口仍显式使用原网关。
function hosted(): boolean { return Boolean(lessonRequests.getStore()) }
export function targetsForRole(role: ModelRole) { return hosted() ? [] : standaloneTargets(role) }
export function providerFor(role: ModelRole) { return hosted() ? null : providerOf(role) }
export function modelForRole(role: ModelRole): string { return hosted() ? (role === 'asr' ? 'unavailable' : 'platform-selected') : modelOf(role) }
export function providerLabelForRole(role: ModelRole): string { return hosted() ? '宿主模型服务' : providerLabelOf(role) }
export function asrConfigured(): boolean { return !hosted() && configured() }

export interface CompleteOptionsCompat {
  signal?: AbortSignal
  allowPlatformFallback?: boolean
  temperature?: number
  requestId?: string
}
export async function completeForRole(
  role: ModelRole,
  messages: ModelMessage[],
  maxTokens: number,
  timeoutMs: number,
  opts: CompleteOptionsCompat = {},
): Promise<string> {
  if (role === 'asr') throw new ApiError(400, 'BAD_ROLE', 'asr 不支持文本对话调用')
  if (hosted()) {
    opts.signal?.throwIfAborted()
    return platformCompletion(messages, maxTokens, timeoutMs)
  }
  return complete(role, messages, maxTokens, timeoutMs, opts)
}
export async function probeRole(role: ModelRole): Promise<ProbeResult> {
  if (hosted()) {
    if (role === 'asr') return { role, provider: '宿主模型服务', model: 'unavailable', configured: false, ok: false, ms: 0, error: '平台契约不提供语音转写' }
    const started = Date.now()
    try {
      await platformCompletion([{ role: 'user', content: 'ping' }], 1, 12000)
      return { role, provider: '宿主模型服务', model: 'platform-selected', configured: true, ok: true, ms: Date.now() - started }
    } catch {
      return { role, provider: '宿主模型服务', model: 'platform-selected', configured: true, ok: false, ms: Date.now() - started, error: '平台模型暂时不可用，请稍后重试' }
    }
  }
  if (role === 'asr') {
    const r = await probeAsrImpl()
    return { role: 'asr', provider: '硅基流动', model: r.model, configured: r.configured, ok: r.ok, ms: r.ms, ...(r.error ? { error: r.error } : {}) }
  }
  return probeRoleImpl(role)
}
export async function probeAsr(): Promise<{ configured: boolean; ok: boolean; ms: number; error?: string; model: string }> {
  if (hosted()) return { configured: false, ok: false, ms: 0, model: 'unavailable', error: '平台契约不提供语音转写' }
  return probeAsrImpl()
}
export async function transcribeForRole(input: AsrInput): Promise<AsrResult> {
  if (hosted()) throw new ApiError(503, 'ASR_UNAVAILABLE', '平台暂不提供语音转写，请使用文字作答')
  return standaloneTranscribe(input)
}
export async function transcribeAudio(input: AsrInput): Promise<AsrResult> { return transcribeForRole(input) }
