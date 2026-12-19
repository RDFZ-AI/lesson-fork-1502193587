import { env } from '../../env'
import { ApiError } from '../../lib/errors'
import { probe } from './adapters/openai-compatible'
import { transcribe } from './adapters/siliconflow-asr'
import { asrConfigured, targetsForRole } from './registry'
import type { ChatRole, ModelRole } from './types'

export interface ProbeResult {
  role: ModelRole
  provider: string
  model: string
  configured: boolean
  ok: boolean
  ms: number
  error?: string
}

export interface AsrProbeResult {
  configured: boolean
  ok: boolean
  ms: number
  error?: string
  model: string
}

interface CacheEntry {
  at: number
  result: unknown
}

const cache = new Map<string, CacheEntry>()

function cached<T>(key: string, force: boolean): T | undefined {
  if (force) return undefined
  const hit = cache.get(key)
  if (!hit) return undefined
  if (Date.now() - hit.at >= env.gatewayHealthCacheMs) return undefined
  return hit.result as T
}

function remember(key: string, result: unknown): void {
  cache.set(key, { at: Date.now(), result })
}

export function invalidateHealthCache(): void {
  cache.clear()
}

/** 通道探活（带缓存）：默认只打主目标；PaddleOCR 首次可能耗时接近 1 分钟 */
export async function probeRole(role: ChatRole, opts: { force?: boolean } = {}): Promise<ProbeResult> {
  const hit = cached<ProbeResult>(`role:${role}`, Boolean(opts.force))
  if (hit) return hit
  const targets = targetsForRole(role)
  if (!targets.length) {
    const result: ProbeResult = {
      role,
      provider: '宿主模型服务',
      model: 'platform-selected',
      configured: false,
      ok: false,
      ms: 0,
      error: '未配置直连模型',
    }
    remember(`role:${role}`, result)
    return result
  }
  const target = targets[0]
  const timeoutMs = role === 'ocr' || role === 'ocr_fallback' ? Math.max(60000, env.ocrTimeoutSec * 1000) : 20000
  const r = await probe(target, timeoutMs)
  const result: ProbeResult = {
    role,
    provider: target.providerLabel,
    model: target.model,
    configured: true,
    ok: r.ok,
    ms: r.ms,
    ...(r.ok ? {} : { error: r.error ?? '连接失败' }),
  }
  remember(`role:${role}`, result)
  return result
}

function silentWav(seconds = 0.5): Buffer {
  const sampleRate = 16000
  const samples = Math.floor(sampleRate * seconds)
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
  return wav
}

/** ASR 探活：发送 0.5 秒静音 WAV（不包含用户语音），HTTP 200 即判定连通；结果缓存 */
export async function probeAsr(opts: { force?: boolean } = {}): Promise<AsrProbeResult> {
  const hit = cached<AsrProbeResult>('asr', Boolean(opts.force))
  if (hit) return hit
  if (!asrConfigured()) {
    const result: AsrProbeResult = { configured: false, ok: false, ms: 0, error: '未配置 SILICONFLOW_KEY_ASR', model: '未配置' }
    remember('asr', result)
    return result
  }
  const target = targetsForRole('asr')[0]
  const started = Date.now()
  try {
    await transcribe(target, { audio: silentWav(), mime: 'audio/wav', filename: 'probe.wav', timeoutMs: 20000 })
    const result: AsrProbeResult = { configured: true, ok: true, ms: Date.now() - started, model: target.model }
    remember('asr', result)
    return result
  } catch (error) {
    const message = error instanceof ApiError ? `${error.message}${error.hint ? `：${error.hint}` : ''}` : error instanceof Error ? error.message : '网络异常'
    const result: AsrProbeResult = { configured: true, ok: false, ms: Date.now() - started, error: message, model: target.model }
    remember('asr', result)
    return result
  }
}
