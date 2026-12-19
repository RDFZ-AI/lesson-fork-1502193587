import { platformCompletion, type ModelMessage } from './host'

export type ModelRole = 'ocr' | 'ocr_fallback' | 'vision' | 'reason' | 'feynman' | 'feynman_probe'
export function modelForRole(_role: ModelRole): string { return 'platform-selected' }
export function providerLabelForRole(_role: ModelRole): string { return '宿主模型服务' }
export function asrConfigured(): boolean { return false }

/** 仅在当前有效业务请求中调用；供应商、模型及授权均由平台决定。 */
export async function completeForRole(
  _role: ModelRole,
  messages: ModelMessage[],
  maxTokens: number,
  timeoutMs: number,
): Promise<string> {
  return platformCompletion(messages, maxTokens, timeoutMs)
}
