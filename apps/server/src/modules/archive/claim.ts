import fs from 'node:fs'
import path from 'node:path'
import { env } from '../../env'
import { ApiError } from '../../lib/errors'
import { logger } from '../../lib/logger'
import { nowIso } from '../../lib/util'
import { archiveDir } from './paths'
import { appendEvent } from './writer'
import { atomicWriteFile, dateParts, ownerHash, safeJoin } from './util'

/**
 * 平台账号认领本地账号归档：只记录映射与事件，不自动合并任何业务记录。
 * 必须在「本地会话 + 平台学生上下文」同时有效时由路由调用（禁止按账号名匹配）。
 */
export interface ClaimInput {
  localOwnerId: string
  platformOwnerId: string
  actorId?: string
}

export interface ArchiveClaimRecord {
  schema_version: 1
  claimed_at: string
  local_owner_id: string
  platform_owner_id: string
  claimed_by: string
}

export function claimLocalOwner(input: ClaimInput): ArchiveClaimRecord {
  if (!env.archiveMode) throw new ApiError(503, 'ARCHIVE_DISABLED', '归档功能未开启')
  const { localOwnerId, platformOwnerId, actorId } = input
  if (!localOwnerId.startsWith('local:') || !platformOwnerId.startsWith('platform:')) {
    throw new ApiError(400, 'BAD_CLAIM', '仅支持本地账号向平台学生身份认领归档')
  }
  const { ym, ts } = dateParts()
  const record: ArchiveClaimRecord = {
    schema_version: 1,
    claimed_at: nowIso(),
    local_owner_id: localOwnerId,
    platform_owner_id: platformOwnerId,
    claimed_by: actorId ?? localOwnerId,
  }
  const dir = archiveDir('claims')
  const file = safeJoin(dir, ym, `${ownerHash(platformOwnerId)}-${ts}.json`)
  atomicWriteFile(file, JSON.stringify(record, null, 2) + '\n', 0o600)
  appendEvent('archive.claimed', {
    owner_id: platformOwnerId,
    local_owner_id: localOwnerId,
    platform_owner_id: platformOwnerId,
  })
  logger.info({ platform: ownerHash(platformOwnerId), local: ownerHash(localOwnerId) }, 'archive.claimed')
  return record
}

function walkJson(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) walkJson(full, out)
    else if (name.endsWith('.json')) out.push(full)
  }
  return out
}

export function listClaims(platformOwnerId: string): ArchiveClaimRecord[] {
  const out: ArchiveClaimRecord[] = []
  for (const file of walkJson(archiveDir('claims'))) {
    try {
      const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as ArchiveClaimRecord
      if (rec?.platform_owner_id === platformOwnerId) out.push(rec)
    } catch { /* 跳过损坏记录 */ }
  }
  return out.sort((a, b) => String(b.claimed_at).localeCompare(String(a.claimed_at))).slice(0, 50)
}
