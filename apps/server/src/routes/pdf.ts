import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { env, getPdfDir } from '../env'
import { ApiError, err } from '../lib/errors'
import { repo } from '../store/db'
import { generatePdf } from '../modules/pdf/render'

/**
 * PDF 归档接口（与独立站同名同语义）。
 *
 * 宿主模式下的身份与文件读取：
 *  - 身份由宿主课件上下文提供（requireUser 不带 req 也能解析）；
 *  - 下载按当前身份重新鉴权，URL 里不带也不认任何凭证；
 *  - 产物落在当前学生的 dataRoot 下（<dataRoot>/pdf），不跨学生共享。
 */

/** 每人每小时生成次数：防止反复点按钮把内存与浏览器进程打满 */
const quota = new Map<string, { hourStart: number; count: number }>()

function hitQuota(userId: string) {
  const now = Date.now()
  const hour = 3600_000
  const row = quota.get(userId)
  if (!row || now - row.hourStart >= hour) {
    quota.set(userId, { hourStart: now, count: 1 })
    return
  }
  row.count += 1
  if (row.count > env.pdfQuotaPerHour) {
    throw new ApiError(429, 'PDF_QUOTA_EXCEEDED', '生成过于频繁，请稍后再试', `每小时最多 ${env.pdfQuotaPerHour} 份`)
  }
}

function fileOf(record: { url: string | null }): string | null {
  if (!record.url) return null
  const dir = path.resolve(getPdfDir())
  const full = path.resolve(dir, path.basename(record.url))
  return full.startsWith(dir + path.sep) && fs.existsSync(full) ? full : null
}

function view(record: {
  pdf_id: string
  status: string
  url: string | null
  pages: number | null
  bytes: number | null
  generated_at: string
  error: string | null
  kind: string
  scope: string[]
}) {
  return {
    pdf_id: record.pdf_id,
    status: record.status,
    kind: record.kind,
    scope_count: record.scope.length,
    pages: record.pages,
    bytes: record.bytes,
    generated_at: record.generated_at,
    degraded: record.status !== 'ok',
    error: record.error,
  }
}

export default async function pdfRoutes(app: FastifyInstance) {
  /** 单题导出：最常用的入口，同步生成（1–2 秒） */
  app.post('/api/pdf/single', async req => {
    const user = requireUser(req)
    hitQuota(user.user_id)
    const { grade_task_id } = (req.body ?? {}) as { grade_task_id?: string }
    if (!grade_task_id) throw err.badRequest('缺少 grade_task_id', 'MISSING_PARAM')
    const grading = repo.getGrading(String(grade_task_id))
    if (!grading || grading.owner_id !== user.user_id) throw err.notFound('错题记录')

    const record = await generatePdf({
      ownerId: user.user_id,
      ownerName: user.display_name || '同学',
      school: '',
      taskIds: [grading.task_id],
    })
    return { ...view(record), url: `/api/pdf/${record.pdf_id}` }
  })

  /** 合订：勾选若干题，或按当前筛选条件取前 N 题 */
  app.post('/api/pdf/bundle', async req => {
    const user = requireUser(req)
    hitQuota(user.user_id)
    const body = (req.body ?? {}) as {
      grade_task_ids?: string[]
      labels?: string[]
      days?: number
      limit?: number
    }
    let taskIds: string[] = []
    if (Array.isArray(body.grade_task_ids) && body.grade_task_ids.length) {
      // 显式勾选：顺序去重 + 逐条校验归属，有一条不属于本人就整体 404（不泄露存在性）
      taskIds = [...new Set(body.grade_task_ids.map(String))]
      for (const id of taskIds) {
        const grading = repo.getGrading(id)
        if (!grading || grading.owner_id !== user.user_id) throw err.notFound('错题记录')
      }
    } else {
      const limit = Math.min(env.pdfMaxItems, Math.max(1, Number(body.limit ?? 20) || 20))
      const days = Math.min(365, Math.max(0, Number(body.days ?? 0) || 0))
      const since = days ? new Date(Date.now() - days * 86400_000).toISOString() : ''
      taskIds = repo
        .listGradings(user.user_id, { labels: Array.isArray(body.labels) ? body.labels : [], limit: 10000 })
        .filter(r => !since || r.created_at >= since)
        .slice(0, limit)
        .map(r => r.task_id)
    }
    if (!taskIds.length) throw err.badRequest('没有可导出的题目', 'EMPTY_SCOPE')
    if (taskIds.length > env.pdfMaxItems) {
      throw err.badRequest(`单份归档最多 ${env.pdfMaxItems} 题`, 'TOO_MANY_ITEMS')
    }

    const record = await generatePdf({
      ownerId: user.user_id,
      ownerName: user.display_name || '同学',
      school: '',
      taskIds,
    })
    return { ...view(record), url: `/api/pdf/${record.pdf_id}` }
  })

  /** 下载：按当前宿主身份重新鉴权，不认 URL 里的任何凭证 */
  app.get('/api/pdf/:pdf_id', async (req, reply) => {
    const user = requireUser(req)
    const { pdf_id } = req.params as { pdf_id: string }
    const record = repo.getPdf(pdf_id, user.user_id)
    if (!record || record.status === 'deleted') throw err.notFound('归档文件')
    const file = fileOf(record)
    if (!file) throw err.notFound('归档文件')
    const name = `错题归档-${(record.generated_at ?? '').slice(0, 10)}.${record.status === 'ok' ? 'pdf' : 'html'}`
    reply
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
    return reply.type(record.status === 'ok' ? 'application/pdf' : 'text/html; charset=utf-8').send(fs.readFileSync(file))
  })

  /** 状态查询：前端等状态与降级说明用 */
  app.get('/api/pdf/:pdf_id/meta', async req => {
    const user = requireUser(req)
    const { pdf_id } = req.params as { pdf_id: string }
    const record = repo.getPdf(pdf_id, user.user_id)
    if (!record || record.status === 'deleted') throw err.notFound('归档文件')
    return view(record)
  })

  /** 失败重试：把同一条记录重置为渲染中，重新走一次管线 */
  app.post('/api/pdf/:pdf_id/retry', async req => {
    const user = requireUser(req)
    const { pdf_id } = req.params as { pdf_id: string }
    const record = repo.getPdf(pdf_id, user.user_id)
    if (!record || record.status === 'deleted') throw err.notFound('归档文件')
    if (record.status === 'ok') return view(record)
    hitQuota(user.user_id)
    const regenerated = await generatePdf({
      ownerId: user.user_id,
      ownerName: user.display_name || '同学',
      school: '',
      taskIds: record.scope,
    })
    return view(regenerated)
  })

  /** 软删除：只改状态，文件留给宿主的保留策略清理 */
  app.delete('/api/pdf/:pdf_id', async req => {
    const user = requireUser(req)
    const { pdf_id } = req.params as { pdf_id: string }
    const record = repo.getPdf(pdf_id, user.user_id)
    if (!record) throw err.notFound('归档文件')
    repo.insertPdf({ ...record, status: 'deleted' })
    return { ok: true, pdf_id }
  })
}
