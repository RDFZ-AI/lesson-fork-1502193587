import { ApiError } from './lib/errors'
import type { ModelMessage } from './host'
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
  targetsForRole,
  transcribeForRole,
} from './modules/model-gateway'
import type { AsrInput, AsrResult, ChatRole, ModelRole, ProbeResult } from './modules/model-gateway'

/**
 * 兼容门面：保留旧导出名与签名，内部全部转发到 modules/model-gateway。
 * gateway/*、routes/asr.ts、routes/meta.ts 依赖这些导出名，不要删除。
 */
export type { ModelRole, AsrInput, AsrResult, ProbeResult }
export { targetsForRole, resolveAlias, listAliases, publicModelList, transcribeForRole }

export function providerFor(role: ModelRole) {
  return providerOf(role)
}

export function modelForRole(role: ModelRole): string {
  return modelOf(role)
}

export function providerLabelForRole(role: ModelRole): string {
  return providerLabelOf(role)
}

export function asrConfigured(): boolean {
  return configured()
}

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
  return complete(role as ChatRole, messages, maxTokens, timeoutMs, opts)
}

export async function probeRole(role: ModelRole): Promise<ProbeResult> {
  if (role === 'asr') {
    const r = await probeAsrImpl()
    return {
      role: 'asr',
      provider: '硅基流动',
      model: r.model,
      configured: r.configured,
      ok: r.ok,
      ms: r.ms,
      ...(r.error ? { error: r.error } : {}),
    }
  }
  return probeRoleImpl(role as ChatRole)
}

export async function probeAsr(): Promise<{ configured: boolean; ok: boolean; ms: number; error?: string; model: string }> {
  return probeAsrImpl()
}

/** 与旧 transcribeAudio 签名兼容：返回 { text, model, provider } */
export async function transcribeAudio(input: AsrInput): Promise<AsrResult> {
  return transcribeForRole(input)
}
