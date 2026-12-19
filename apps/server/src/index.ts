import { buildApp } from './app'
import { runtime, lessonRequests } from './host'
import { withRepository, closeRepositories } from './store/db'
import { requireUser } from './auth'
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
runtime.startLessonApplication(async (input) => lessonRequests.run(input, async () => {
  const pathname = '/' + input.pathSegments.join('/')
  if (pathname === '/api/health' && input.request.method === 'GET') {
    return json({ ok: true, storage: 'json', mode: 'live' })
  }
  try {
    // 本部署只提供学生业务。旧账号 API 不加载独立账号模块，也不读取旧账号目录。
    if (pathname.startsWith('/api/auth/') && pathname !== '/api/auth/me') {
      throw new ApiError(410, 'HOST_IDENTITY_REQUIRED', '请通过平台学生登录入口选择、切换或退出身份')
    }
    // 原全局题库维护工具不作为学生 API 发布；教师结果界面尚未实现。
    if (pathname !== '/api/auth/me' && !publicGets.has(pathname) && !/^\/api\/(?:uploads|images|recognize|tasks|recognitions|solutions|locate|grade|gradings|records|copies|ledger|review|feynman|export|pdf|models|asr)(?:\/|$)/.test(pathname)) {
      return json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404)
    }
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
    if (input.request.method === 'GET' && publicGets.has(pathname)) return await dispatch()
    requireUser()
    const root = input.context.dataScope?.dataRoot
    if (!root) throw new ApiError(403, 'DATA_SCOPE_REQUIRED', '数据操作缺少有效作用域')
    // 业务及模型运行在锁外；withRepository 只在读取和最终合并本地快照时加锁。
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
