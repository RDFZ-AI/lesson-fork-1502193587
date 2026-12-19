/**
 * ASR 音频归档保留期清理：
 * - 读取 ASR_ARCHIVE_KEEP_DAYS（0 = 永久，不清理）；
 * - 扫描 <ARCHIVE_ROOT>/asr 下所有 JSON 记录，超过保留期的记录删除记录文件并写 tombstone 事件；
 * - 仅当没有其他记录引用同一 sha256 时才删除内容寻址 Blob。
 *
 * 运行：pnpm run archive:prune [-- --dry-run]
 */
import fs from 'node:fs'
import path from 'node:path'
import type { AsrArchiveRecord } from '../apps/server/src/modules/archive'

const dryRun = process.argv.includes('--dry-run')
const { env } = await import('../apps/server/src/env')
const { archiveDir, appendEvent, defaultBlobStore } = await import('../apps/server/src/modules/archive')

if (!env.archiveMode) {
  console.error('ARCHIVE_MODE=0，归档功能未开启，未执行清理')
  process.exit(1)
}
if (env.asrKeepDays <= 0) {
  console.log('ASR_ARCHIVE_KEEP_DAYS=0：音频与转写永久保留，无需清理')
  process.exit(0)
}

const cutoff = Date.now() - env.asrKeepDays * 86400000
const asrRoot = archiveDir('asr')

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (name.endsWith('.json')) out.push(full)
  }
  return out
}

const files = walk(asrRoot)
const all: { file: string; rec: AsrArchiveRecord; expired: boolean }[] = []
for (const file of files) {
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as AsrArchiveRecord
    const at = Date.parse(rec.created_at)
    all.push({ file, rec, expired: Number.isFinite(at) && at < cutoff })
  } catch {
    console.warn(`跳过无法解析的记录：${path.relative(asrRoot, file)}`)
  }
}

const expired = all.filter((x) => x.expired)
const keepBlobKeys = new Set(all.filter((x) => !x.expired).map((x) => x.rec.blob_key).filter((k): k is string => Boolean(k)))
const blobs = defaultBlobStore()
let removedRecords = 0
let removedBlobs = 0
const triedBlob = new Set<string>()

for (const item of expired) {
  const key = item.rec.blob_key
  if (!dryRun) fs.rmSync(item.file, { force: true })
  removedRecords++
  if (key && !keepBlobKeys.has(key) && !triedBlob.has(key)) {
    triedBlob.add(key)
    if (!dryRun && blobs.has(key)) {
      blobs.delete(key)
      removedBlobs++
    } else if (dryRun && blobs.has(key)) {
      removedBlobs++
    }
  }
  if (!dryRun) {
    appendEvent('asr.pruned', {
      owner_id: item.rec.owner_id,
      utterance_id: item.rec.utterance_id,
      bytes: item.rec.bytes,
      sha256: item.rec.sha256,
      keep_days: env.asrKeepDays,
    })
  }
}

console.log(`${dryRun ? '[dry-run] ' : ''}保留期 ${env.asrKeepDays} 天，扫描记录 ${all.length} 条，过期 ${removedRecords} 条，删除 Blob ${removedBlobs} 个`)
