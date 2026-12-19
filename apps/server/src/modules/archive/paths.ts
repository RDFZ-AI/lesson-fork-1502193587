import fs from 'node:fs'
import path from 'node:path'
import { env } from '../../env'
import { ApiError } from '../../lib/errors'

export type ArchiveDirKind = 'accounts' | 'users' | 'blobs' | 'asr' | 'events' | 'audit' | 'manifests' | 'claims'

export function archiveRoot(): string {
  return path.resolve(env.archiveRoot)
}

/** 归档目录不可落在静态资源目录下（避免归档文件被直接访问） */
function assertSafeRoot(root: string): void {
  const parts = path.resolve(root).split(path.sep).map((p) => p.toLowerCase())
  const hasStatic = parts.includes('public') || (parts.includes('apps') && parts.includes('web') && parts.includes('dist'))
  if (hasStatic || parts.includes('..')) {
    throw new ApiError(500, 'ARCHIVE_PATH_UNSAFE', '归档目录不能位于静态资源目录内')
  }
}

export function archiveDir(kind: ArchiveDirKind): string {
  const root = archiveRoot()
  assertSafeRoot(root)
  const dir = kind === 'blobs' ? path.join(root, 'blobs', 'sha256') : path.join(root, kind)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
