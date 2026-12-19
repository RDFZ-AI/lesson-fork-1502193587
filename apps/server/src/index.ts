import { buildApp } from './app'
import { runtime, lessonRequests } from './host'
import { withRepository, closeRepositories } from './store/db'
import { requireUser, sessionUser } from './auth'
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
const publicGets = new Set(['/api/meta', '/api/bank/graph', '/api/bank/questions', '/api/labels'])
runtime.startLessonApplication(async (input) => lessonRequests.run(input, async () => {
  const pathname = '/' + input.pathSegments.join('/')
  if (pathname === '/api/health' && input.request.method === 'GET') {
    return json({ ok: true, storage: 'json', mode: 'live' })
  }
  try {
    if (pathname === '/api/auth/me' && input.request.method === 'GET') {
      const user = sessionUser()
      return json({ user, auth: user ? 'host' : null })
    }
    // 宿主入口显式使用平台身份。独立账号、外部 API 和全局题库维护
    // 保留原模块，但不能从课件入口绕过请求身份及数据作用域。
    if (pathname.startsWith('/api/auth/') || pathname === '/api/keys' || pathname.startsWith('/api/keys/') || pathname === '/api/admin' || pathname.startsWith('/api/admin/') || pathname === '/api/archive/claim') {
      throw new ApiError(410, 'HOST_IDENTITY_REQUIRED', '此入口由平台管理身份，不提供本地账号、密钥或全局管理操作')
    }
    const dispatch = async () => {
      input.request.signal.throwIfAborted()
      const headers: Record<string, string> = {}
      input.request.headers.forEach((value, name) => {
        if (!['host', 'content-length', 'authorization', 'x-api-key'].includes(name)) headers[name] = value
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
    if (input.request.method === 'GET' && publicGets.has(pathname)) return await dispatch()
    requireUser()
    const root = input.context.dataScope?.dataRoot
    if (!root) throw new ApiError(403, 'DATA_SCOPE_REQUIRED', '数据操作缺少有效作用域')
    // 模型和其他耗时处理在写锁外，只有快照读取及最终合并持短锁。
    return await withRepository(root, dispatch)
  } catch (error) {
    if (error instanceof ApiError) return json({ error: { code: error.code, message: error.message, hint: error.hint ?? null } }, error.status)
    if (input.request.signal.aborted) return json({ error: { code: 'CANCELLED', message: '请求已取消' } }, 499)
    logger.error({ err: error }, 'lesson request failed')
    return json({ error: { code: 'INTERNAL', message: '服务暂时不可用，请重试' } }, 500)
  }
}))
process.once('SIGTERM', closeRepositories)
process.once('SIGINT', closeRepositories)
