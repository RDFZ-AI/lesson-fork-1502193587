import { ApiError } from '../../../lib/errors'
import type { AsrInput, AsrResult, ProviderTarget } from '../types'
import { timeoutError, upstreamError, withTimeoutSignal } from './openai-compatible'

/** 语音转写：硅基流动 /audio/transcriptions（multipart） */
export async function transcribe(target: ProviderTarget, input: AsrInput): Promise<AsrResult> {
  const timeoutMs = input.timeoutMs ?? 90000
  const t = withTimeoutSignal(input.signal, timeoutMs)
  try {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(input.audio)], { type: input.mime }), input.filename || 'answer.webm')
    form.append('model', target.model)
    const res = await fetch(`${target.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${target.key}` },
      body: form,
      signal: t.signal,
    })
    const text = await res.text()
    if (!res.ok) throw upstreamError(res.status, text)
    let json: any = null
    try { json = text ? JSON.parse(text) : null } catch { throw new ApiError(502, 'MODEL_BAD_OUTPUT', '语音转写返回无法解析的响应') }
    return { text: String(json?.text ?? '').trim(), model: target.model, provider: target.providerLabel }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (input.signal?.aborted) throw new ApiError(499, 'CANCELLED', '请求已取消')
    if (t.didTimeout()) throw timeoutError(timeoutMs)
    throw new ApiError(502, 'ASR_UPSTREAM_ERROR', '语音转写请求失败', error instanceof Error ? error.message.slice(0, 200) : undefined)
  } finally {
    t.cleanup()
  }
}
