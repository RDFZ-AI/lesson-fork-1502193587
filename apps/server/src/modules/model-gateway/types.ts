import type { ModelMessage } from '../../host'

export type ModelRole = 'ocr' | 'ocr_fallback' | 'vision' | 'reason' | 'feynman' | 'feynman_probe' | 'asr'
export type ChatRole = Exclude<ModelRole, 'asr'>
export type ProviderId = 'siliconflow' | 'zhipu'

export interface ProviderTarget {
  provider: ProviderId
  providerLabel: string
  baseUrl: string
  key: string
  model: string
}

export interface GatewayCallOptions {
  signal?: AbortSignal
  timeoutMs?: number
  maxTokens?: number
  temperature?: number
  allowPlatformFallback?: boolean
  requestId?: string
}

export interface TokenUsage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
}

export interface ChatResult {
  content: string
  model: string
  provider: string
  usage?: TokenUsage
}

export interface StreamChunk {
  delta: string
  raw?: unknown
}

export interface AsrInput {
  audio: Buffer
  mime: string
  filename: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface AsrResult {
  text: string
  model: string
  provider: string
}

export type AliasCapability = 'chat' | 'vision' | 'ocr' | 'asr'

export interface AliasDef {
  alias: string
  role: ModelRole
  capabilities: AliasCapability[]
  description: string
}

export interface PublicModelInfo {
  alias: string
  role: ModelRole
  capabilities: AliasCapability[]
  models: string[]
}

export type { ModelMessage }
