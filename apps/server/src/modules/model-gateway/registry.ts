import { env } from '../../env'
import type { AliasDef, ChatRole, ModelRole, ProviderTarget, PublicModelInfo } from './types'

/**
 * 别名 → 角色 → 目标链。
 * 所有目标都在调用时从 env 读取（方便测试/热改配置），env.modelMode=platform 时一律为空。
 */
function targetSiliconFlow(key: string, model: string): ProviderTarget | null {
  if (env.modelMode === 'platform' || !key || !model) return null
  return { provider: 'siliconflow', providerLabel: '硅基流动', baseUrl: env.siliconflow.baseUrl, key, model }
}

function targetZhipu(key: string, model: string): ProviderTarget | null {
  if (env.modelMode === 'platform' || !key || !model) return null
  return { provider: 'zhipu', providerLabel: '智谱', baseUrl: env.zhipu.baseUrl, key, model }
}

function compact(targets: (ProviderTarget | null)[]): ProviderTarget[] {
  const out: ProviderTarget[] = []
  for (const t of targets) {
    if (!t) continue
    if (out.some((x) => x.provider === t.provider && x.model === t.model)) continue
    out.push(t)
  }
  return out
}

function deepseekTargets(model: string): (ProviderTarget | null)[] {
  return [targetSiliconFlow(env.siliconflow.keyDeepseek, model), targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm)]
}

export function targetsForRole(role: ModelRole): ProviderTarget[] {
  switch (role) {
    case 'ocr':
      return compact([
        targetSiliconFlow(env.siliconflow.keyOcr, env.siliconflow.modelOcr),
        targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelOcrFallback),
        targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm),
      ])
    case 'ocr_fallback':
      return compact(deepseekTargets(env.siliconflow.modelOcrFallback))
    case 'vision':
      if (env.visionProvider === 'zhipu') {
        return compact([
          targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm),
          targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelDeepseek),
        ])
      }
      return compact([
        targetSiliconFlow(env.siliconflow.keyDeepseek, env.siliconflow.modelDeepseek),
        targetZhipu(env.zhipu.keyGlm, env.zhipu.modelGlm),
      ])
    case 'reason':
    case 'feynman_probe':
      return compact(deepseekTargets(env.siliconflow.modelDeepseek))
    case 'feynman':
      return compact(deepseekTargets(env.siliconflow.modelFeynman))
    case 'asr':
      return compact([targetSiliconFlow(env.siliconflow.keyAsr, env.siliconflow.modelAsr)])
  }
}

export function providerFor(role: ModelRole): ProviderTarget | null {
  return targetsForRole(role)[0] ?? null
}

export function modelForRole(role: ModelRole): string {
  return providerFor(role)?.model ?? 'platform-selected'
}

export function providerLabelForRole(role: ModelRole): string {
  return providerFor(role)?.providerLabel ?? '宿主模型服务'
}

export function asrConfigured(): boolean {
  return env.modelMode !== 'platform' && Boolean(env.siliconflow.keyAsr && env.siliconflow.modelAsr)
}

const DEFAULT_ALIASES: AliasDef[] = [
  { alias: 'cuoti-chat', role: 'reason', capabilities: ['chat'], description: '解题/对话（DeepSeek-V4.1-Flash）' },
  { alias: 'cuoti-vision', role: 'vision', capabilities: ['chat', 'vision'], description: '看图对话/手写识别（GLM-5.3-Flash）' },
  { alias: 'cuoti-ocr', role: 'ocr', capabilities: ['ocr'], description: '印刷体识别（PaddleOCR-VL 1.5）' },
  { alias: 'cuoti-asr', role: 'asr', capabilities: ['asr'], description: '语音转写（XingChenASR V3.2 Ultra）' },
]

let aliasCache: AliasDef[] | undefined
function aliases(): AliasDef[] {
  if (aliasCache) return aliasCache
  let list = DEFAULT_ALIASES
  const override = process.env.MODEL_ALIAS_JSON?.trim()
  if (override) {
    try {
      const parsed = JSON.parse(override)
      if (Array.isArray(parsed)) {
        const extra: AliasDef[] = parsed
          .filter((x: any) => x && typeof x.alias === 'string' && typeof x.role === 'string')
          .map((x: any) => ({
            alias: String(x.alias),
            role: x.role as ModelRole,
            capabilities: Array.isArray(x.capabilities) ? x.capabilities : ['chat'],
            description: String(x.description ?? ''),
          }))
        const map = new Map(list.map((a) => [a.alias, a]))
        for (const a of extra) map.set(a.alias, a)
        list = [...map.values()]
      }
    } catch {
      // 非法覆盖忽略，继续使用默认别名表
    }
  }
  aliasCache = list
  return list
}

export function resolveAlias(alias: string): AliasDef | null {
  const key = String(alias ?? '').trim()
  if (!key) return null
  return aliases().find((a) => a.alias === key) ?? null
}

export function listAliases(): AliasDef[] {
  return aliases().map((a) => ({ ...a, capabilities: [...a.capabilities] }))
}

export function publicModelList(): PublicModelInfo[] {
  return listAliases().map((a) => ({
    alias: a.alias,
    role: a.role,
    capabilities: a.capabilities,
    models: targetsForRole(a.role).map((t) => t.model),
  }))
}

export function resetAliasCache(): void {
  aliasCache = undefined
}

/** 供健康检查/调试：角色的主目标是否存在（不暴露 key） */
export function roleConfigured(role: ChatRole): boolean {
  return targetsForRole(role).length > 0
}
