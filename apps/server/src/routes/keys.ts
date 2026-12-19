import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireUser } from '../auth'
import { createApiKey, listApiKeys, revokeApiKey, type CreateKeyInput } from '../api-keys'
import { resolveLocalUserFromAuthHeader } from '../local-auth'
import { ApiError } from '../lib/errors'
import type { PublicUser } from '../types'

/**
 * 会话态管理 API Key：只接受本地账号会话或宿主学生身份，不接受 API Key 自身。
 * 独立 api-server 进程里没有宿主上下文，只认本地账号 Bearer 令牌。
 */
function keyOwner(req: FastifyRequest): PublicUser {
  const local = resolveLocalUserFromAuthHeader(req.headers.authorization)
  if (local) return local
  return requireUser(req)
}

export default async function keysRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store')
  })

  app.get('/api/keys', async (req) => {
    const owner = keyOwner(req)
    return { keys: listApiKeys(owner.user_id) }
  })

  app.post('/api/keys', async (req) => {
    const owner = keyOwner(req)
    const body = (req.body ?? {}) as CreateKeyInput
    const created = await createApiKey(owner, body)
    return created
  })

  app.delete('/api/keys/:key_id', async (req) => {
    const owner = keyOwner(req)
    const { key_id } = req.params as { key_id?: string }
    if (!key_id) throw new ApiError(400, 'BAD_REQUEST', '缺少 key_id')
    const ok = await revokeApiKey(owner.user_id, key_id)
    if (!ok) throw new ApiError(404, 'NOT_FOUND', 'API Key 不存在')
    return { ok: true }
  })
}
