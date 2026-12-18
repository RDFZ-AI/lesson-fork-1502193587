import type { FastifyRequest } from 'fastify'
import { identityProvider, setIdentityProvider } from './identity'
import { hostIdentityProvider, sessionUser } from './identity/host'
import { err } from './lib/errors'
import type { PublicUser } from './types'

/**
 * rdfz 集成仓的身份入口。
 *
 * 宿主模式下没有自建登录：账号、登录、令牌全部由 rdfz.ai 课件运行时负责，
 * 这里只把宿主注入的 student 上下文映射成 user_id（见 identity/host.ts）。
 */
export { sessionUser }

/**
 * 宿主模式下 req 可为空：身份来自 AsyncLocalStorage 中的课件上下文，
 * 与具体 HTTP 请求对象无关。保留参数是为了与独立站保持同一调用签名。
 */
export function requireUser(req?: FastifyRequest): PublicUser {
  const user = identityProvider().resolve(req as FastifyRequest)
  if (!user) throw err.unauthorized()
  return user
}

// 宿主实现；与独立站共用同一份 IdentityProvider 契约
setIdentityProvider(hostIdentityProvider)
