import fs from 'node:fs'
import path from 'node:path'
import { env } from '../../env'
import { currentDataRoot, lessonRequests } from '../../host'
import { ApiError } from '../../lib/errors'

export type ArchiveDirKind = 'accounts' | 'users' | 'blobs' | 'asr' | 'events' | 'audit' | 'manifests' | 'claims'

export function archiveRoot(): string {
  // 每次业务调用读取当前作用域，不能缓存首次请求的学生或班级。
  if (lessonRequests.getStore()) return path.join(currentDataRoot(), 'archive')
  return path.resolve(env.archiveRoot)
}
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
