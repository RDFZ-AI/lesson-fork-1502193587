import type { FastifyRequest } from 'fastify'
import type { PublicUser } from './types'

/**
 * 身份契约：业务层只认「当前请求是谁」，不关心这个身份是怎么来的。
 *
 * 独立站：JWT（邮箱密码登录 → access token）
 * rdfz 集成：宿主注入（rdfz.ai 课件运行时给 student 上下文，无自建令牌）
 *
 * 两边共用同一份接口文件，实现各自注册；业务路由、台账、批改、题库都不改。
 * 详见 docs/identity-provider.md。
 */
export interface IdentityProvider {
  /** 身份来源标识，用于启动日志与 /api/meta 展示 */
  readonly name: string
  /** 从请求解析当前用户；无法识别返回 null，由调用方转 401 */
  resolve(req: FastifyRequest): PublicUser | null
}

let provider: IdentityProvider | null = null

/** 服务启动时必须调用一次；重复调用以最后一次为准（便于测试替换） */
export function setIdentityProvider(next: IdentityProvider): void {
  provider = next
}

export function identityProvider(): IdentityProvider {
  if (!provider) {
    throw new Error('IdentityProvider 未注册：启动时必须调用 setIdentityProvider()')
  }
  return provider
}

export function hasIdentityProvider(): boolean {
  return provider !== null
}
