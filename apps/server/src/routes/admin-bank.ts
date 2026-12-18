import crypto from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { env } from '../env'
import { ApiError } from '../lib/errors'
import { bankInfo } from '../bank/questions'
import { bankStats, commit, getJob, listJobs, preview, rollback } from '../bank/import'

/**
 * 题库管理接口（需求 §9，前缀 <ADMIN_API_PREFIX>，默认 /api/admin）。
 *
 * 鉴权：Authorization: Bearer <ADMIN_TOKEN>（临时方案，需求 §8.3 允许；
 * 站点暂无角色体系，JWT 用户不视为管理员）。未配置 ADMIN_TOKEN 时整体 503。
 */

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function requireAdmin(req: FastifyRequest): string {
  if (!env.adminToken) {
    throw new ApiError(503, 'ADMIN_DISABLED', '管理接口未启用（未配置 ADMIN_TOKEN）', '在 .env 配置 ADMIN_TOKEN 后重启')
  }
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) throw new ApiError(401, 'UNAUTHORIZED', '缺少 Bearer 令牌')
  const token = header.slice(7).trim()
  if (!safeEqual(token, env.adminToken)) throw new ApiError(403, 'FORBIDDEN', '无管理员权限')
  return 'admin'
}

export default async function adminBankRoutes(app: FastifyInstance) {
  const P = env.adminApiPrefix === '/' ? '' : env.adminApiPrefix

  /** 题库状态与统计：题量、专题/难度/题型分布、错因 top、最近导入任务 */
  app.get(`${P}/bank/stats`, async (req) => {
    requireAdmin(req)
    return { bank: bankInfo(), stats: bankStats() }
  })

  /** 任务列表（最近 20 条） */
  app.get(`${P}/bank/import`, async (req) => {
    requireAdmin(req)
    return { items: listJobs(20) }
  })

  /** 预检：multipart.file 或 JSON { path } */
  app.post(`${P}/bank/import/preview`, async (req) => {
    const operator = requireAdmin(req)
    const ip = req.ip ?? null
    const contentType = String(req.headers['content-type'] ?? '')

    let buffer: Buffer | undefined
    let fileName: string | undefined
    let filePath: string | undefined
    let mode: string | undefined
    let strict = false

    if (contentType.includes('multipart/form-data')) {
      const file = await req.file({ limits: { fileSize: env.bankMaxImportMb * 1024 * 1024 } })
      if (!file) throw new ApiError(400, 'BAD_REQUEST', '缺少 file 字段')
      buffer = await file.toBuffer()
      fileName = file.filename
      mode = typeof (file.fields as any)?.mode === 'object' ? String(((file.fields as any).mode as any).value) : undefined
      const s = (file.fields as any)?.strict
      strict = Boolean(s && typeof s === 'object' && String(s.value) === 'true')
    } else {
      const body = (req.body ?? {}) as { path?: string; mode?: string; strict?: boolean }
      if (body.path) filePath = body.path
      mode = body.mode
      strict = Boolean(body.strict)
    }

    const result = preview({ buffer, fileName, filePath, mode, strict, operator, ip })
    // 预检始终 200（需求 §9.1 的响应体自带 errors/warnings）；
    // E 级错误时 commit 会因无暂存而拒绝，不会写入任何数据。
    return { ok: result.errors.length === 0, ...result }
  })

  /** 提交（异步语义：这里同步执行完再返回，小体量足够；状态仍可查） */
  app.post(`${P}/bank/import/commit`, async (req) => {
    const operator = requireAdmin(req)
    const body = (req.body ?? {}) as { job_id?: string; mode?: string; confirm?: boolean }
    if (!body.job_id) throw new ApiError(400, 'BAD_REQUEST', '缺少 job_id')
    return commit(body.job_id, String(body.mode ?? ''), body.confirm === true, operator)
  })

  /** 查询任务 */
  app.get(`${P}/bank/import/:jobId`, async (req) => {
    requireAdmin(req)
    const jobId = String((req.params as { jobId?: string }).jobId ?? '')
    return getJob(jobId)
  })

  /** 回滚 */
  app.post(`${P}/bank/import/:jobId/rollback`, async (req) => {
    const operator = requireAdmin(req)
    const jobId = String((req.params as { jobId?: string }).jobId ?? '')
    const body = (req.body ?? {}) as { confirm?: boolean }
    return rollback(jobId, body.confirm === true, operator)
  })
}
