import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { resolveApiKey, type ApiKeyRec } from '../../api-keys'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/util'
import { checkKeyQuota } from '../../modules/model-gateway/usage'
import type { PublicUser } from '../../types'
import v1AudioRoutes from './audio'
import v1ChatRoutes from './chat'
import v1ModelsRoutes from './models'
import v1OcrRoutes from './ocr'

declare module 'fastify' {
  interface FastifyRequest {
    apiKey?: ApiKeyRec
    apiOwner?: PublicUser
    requestId?: string
  }
}

/** 客户端断开时中断上游请求；必须在响应未结束（writableEnded=false）时 close 才视为取消 */
export function withRequestSignal(req: FastifyRequest, reply?: FastifyReply): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController()
  const onAborted = () => ctrl.abort()
  req.raw.once('aborted', onAborted)
  const onClose = () => {
    if (reply && !reply.raw.writableEnded) ctrl.abort()
  }
  if (reply) reply.raw.once('close', onClose)
  return {
    signal: ctrl.signal,
    cleanup: () => {
      req.raw.removeListener('aborted', onAborted)
      if (reply) reply.raw.removeListener('close', onClose)
    },
  }
}

export function apiContext(req: FastifyRequest): { key: ApiKeyRec; owner: PublicUser; requestId: string } {
  if (!req.apiKey || !req.apiOwner) throw new ApiError(401, 'API_KEY_MISSING', '缺少 API Key')
  return { key: req.apiKey, owner: req.apiOwner, requestId: req.requestId ?? newId('req') }
}

export default async function v1Routes(app: FastifyInstance) {
  // onRequest：在解析请求体之前完成鉴权与限流，避免未认证的大请求占用内存
  app.addHook('onRequest', async (req, reply) => {
    const requestId = newId('req')
    req.requestId = requestId
    reply.header('x-request-id', requestId)
    const authHeader = String(req.headers.authorization ?? '')
    const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    const headerKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : ''
    const token = m ? m[1].trim() : headerKey
    if (!token) {
      throw new ApiError(401, 'API_KEY_MISSING', '缺少 API Key', '请使用 Authorization: Bearer ck_live_... 或 x-api-key 请求头')
    }
    const resolved = resolveApiKey(token)
    req.apiKey = resolved.key
    req.apiOwner = resolved.owner
    checkKeyQuota(resolved.key)
  })
  await v1ModelsRoutes(app)
  await v1ChatRoutes(app)
  await v1OcrRoutes(app)
  await v1AudioRoutes(app)
}
