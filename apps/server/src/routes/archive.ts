import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { env } from '../env'
import { sessionUser } from '../identity/host'
import { resolveLocalUserFromAuthHeader } from '../local-auth'
import { ApiError } from '../lib/errors'
import { archiveDir, listAsrRecords, type AsrArchiveRecord } from '../modules/archive'
import { claimLocalOwner, listClaims } from '../modules/archive/claim'

function latestManifest(): { generated_at: string; files: number; schema_version: number } | null {
  const dir = archiveDir('manifests')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  if (!files.length) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8'))
    return {
      generated_at: String(parsed?.generated_at ?? ''),
      files: Array.isArray(parsed?.files) ? parsed.files.length : 0,
      schema_version: Number(parsed?.schema_version ?? 1),
    }
  } catch {
    return null
  }
}

export default async function archiveRoutes(app: FastifyInstance) {
  /** 本人归档概览：ASR 转写数量/字节数、认领记录、最近清单摘要 */
  app.get('/api/archive/summary', async (req) => {
    const user = requireUser(req)
    const records = env.archiveMode ? listAsrRecords(user.user_id, { limit: 1000 }) : []
    return {
      archive_enabled: env.archiveMode,
      owner_id: user.user_id,
      asr: {
        count: records.length,
        bytes: records.reduce((sum: number, r: AsrArchiveRecord) => sum + (Number(r.bytes) || 0), 0),
        latest_created_at: records[0]?.created_at ?? null,
      },
      claims: env.archiveMode ? listClaims(user.user_id) : [],
      latest_manifest: env.archiveMode ? latestManifest() : null,
    }
  })

  /** 导出本人 ASR 归档记录清单（原始音频字节由服务端归档目录保存，不随 JSON 返回） */
  app.get('/api/archive/export', async (req) => {
    const user = requireUser(req)
    const records = env.archiveMode ? listAsrRecords(user.user_id, { limit: 1000 }) : []
    return {
      exported_at: new Date().toISOString(),
      owner_id: user.user_id,
      archive_enabled: env.archiveMode,
      asr_records: records,
      note: '原始音频与图片归档由服务端管理，不随本次 JSON 导出；本地账号归档认领需同时具备本地会话与平台学生身份。',
    }
  })

  /**
   * 平台账号认领本地账号归档：必须同时携带本地账号 Bearer 令牌并处于平台学生上下文。
   * 只落一条认领映射与事件，不自动搬运/合并任何业务数据。
   */
  app.post('/api/archive/claim', async (req) => {
    const local = resolveLocalUserFromAuthHeader(req.headers.authorization)
    if (!local) throw new ApiError(401, 'LOCAL_SESSION_REQUIRED', '认领归档需要先登录本地账号')
    const platform = sessionUser()
    if (!platform || !platform.user_id.startsWith('platform:')) {
      throw new ApiError(400, 'PLATFORM_CONTEXT_REQUIRED', '认领归档需要在 rdfz.ai 平台学生身份下发起')
    }
    const body = (req.body ?? {}) as { local_user_id?: string }
    if (body.local_user_id && body.local_user_id !== local.user_id) {
      throw new ApiError(403, 'CLAIM_FORBIDDEN', '只能认领当前本地账号自己的归档')
    }
    const claim = claimLocalOwner({ localOwnerId: local.user_id, platformOwnerId: platform.user_id, actorId: local.user_id })
    return { ok: true, claim }
  })
}
