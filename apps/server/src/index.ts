import { buildApp } from './app'
import { env } from './env'
import { runtime, lessonRequests, withDataRoot, withRequestIdentity } from './host'
import { withRepository, closeRepositories } from './store/db'
import { requireUser } from './auth'
import { localUserDataRoot, resolveLocalUserFromAuthHeader } from './local-auth'
import { ApiError } from './lib/errors'
import { logger } from './lib/logger'

const app = await buildApp()

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } })
}
async function readBody(request: Request): Promise<Buffer | undefined> {
  if (!request.body) return undefined
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      request.signal.throwIfAborted()
      const item = await reader.read()
      if (item.done) break
      size += item.value.byteLength
      if (size > 16 * 1024 * 1024) {
        await reader.cancel()
        throw new ApiError(413, 'FILE_TOO_LARGE', '请求超过大小限制')
      }
      chunks.push(item.value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}
const publicGets = new Set(['/api/meta', '/api/bank/graph', '/api/bank/questions', '/api/labels', '/api/auth/me'])
const publicPosts = new Set(['/api/auth/account/check', '/api/auth/first-login', '/api/auth/login'])
runtime.startLessonApplication(async (input) => lessonRequests.run(input, async () => {
  const pathname = '/' + input.pathSegments.join('/')
  if (pathname === '/api/health' && input.request.method === 'GET') {
    return json({ ok: true, storage: 'json', mode: 'live' })
  }
  try {
    // 本地账号令牌（Authorization: Bearer）优先；没有时再用宿主注入的 student 身份。
    // AUTH_MODE=platform 时完全停用本地令牌解析，只认宿主身份。
    const localUser = env.authMode === 'local+platform'
      ? resolveLocalUserFromAuthHeader(input.request.headers.get('authorization'))
      : null
    return await withRequestIdentity(localUser, async () => {
      const dispatch = async () => {
        input.request.signal.throwIfAborted()
        const headers: Record<string, string> = {}
        input.request.headers.forEach((value, name) => {
          if (!['host', 'content-length', 'authorization'].includes(name)) headers[name] = value
        })
        const result = await app.inject({
          method: input.request.method as 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS',
          url: pathname + new URL(input.request.url).search,
          headers,
          payload: await readBody(input.request),
        })
        input.request.signal.throwIfAborted()
        const responseHeaders = new Headers()
        for (const [name, value] of Object.entries(result.headers)) {
          if (value !== undefined && !['content-length', 'transfer-encoding', 'connection'].includes(name)) {
            responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : String(value))
          }
        }
        responseHeaders.set('cache-control', 'private, no-store')
        responseHeaders.set('x-content-type-options', 'nosniff')
        return new Response(result.statusCode === 204 ? null : new Uint8Array(result.rawPayload), {
          status: result.statusCode,
          headers: responseHeaders,
        })
      }
      const isPublic =
        (input.request.method === 'GET' && publicGets.has(pathname)) ||
        (input.request.method === 'POST' && publicPosts.has(pathname))
      if (isPublic) return await dispatch()
      requireUser()
      if (localUser) {
        const root = localUserDataRoot(localUser.user_id)
        return await withDataRoot(root, () => withRepository(root, dispatch))
      }
      const root = input.context.dataScope?.dataRoot
      if (!root) throw new ApiError(403, 'DATA_SCOPE_REQUIRED', '数据操作缺少有效作用域')
      // withRepository 只在读取快照和合并落盘时获取写锁；业务与模型调用在锁外运行。
      return await withRepository(root, dispatch)
    })
  } catch (error) {
    if (error instanceof ApiError) return json({ error: { code: error.code, message: error.message, hint: error.hint ?? null } }, error.status)
    if (input.request.signal.aborted) return json({ error: { code: 'CANCELLED', message: '请求已取消' } }, 499)
    logger.error({ err: error }, 'lesson request failed')
    return json({ error: { code: 'INTERNAL', message: '服务暂时不可用，请重试' } }, 500)
  }
}))
process.once('SIGTERM', closeRepositories)
process.once('SIGINT', closeRepositories)
