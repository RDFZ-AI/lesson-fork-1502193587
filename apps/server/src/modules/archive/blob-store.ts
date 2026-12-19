import fs from 'node:fs'
import path from 'node:path'
import { ApiError } from '../../lib/errors'
import { archiveDir } from './paths'
import { atomicWriteFile, safeJoin, sha256Hex } from './util'

export interface BlobPutResult {
  key: string
  sha256: string
  bytes: number
  deduped: boolean
}

export interface BlobStore {
  put(data: Buffer, opts?: { mime?: string }): BlobPutResult
  get(key: string): Buffer
  has(key: string): boolean
  list(): string[]
  delete(key: string): void
}

const KEY_RE = /^sha256:[a-f0-9]{64}$/

export function parseBlobKey(key: string): string {
  const raw = String(key ?? '')
  if (!KEY_RE.test(raw)) throw new ApiError(400, 'BAD_BLOB_KEY', '归档对象标识不合法')
  return raw.slice('sha256:'.length)
}

/** 本地内容寻址 Blob 存储：<ARCHIVE_ROOT>/blobs/sha256/<前2位>/<完整 sha256> */
export class LocalBlobStore implements BlobStore {
  private dir(): string {
    return archiveDir('blobs')
  }

  put(data: Buffer): BlobPutResult {
    const sha256 = sha256Hex(data)
    const target = safeJoin(this.dir(), sha256.slice(0, 2), sha256)
    if (fs.existsSync(target)) {
      return { key: `sha256:${sha256}`, sha256, bytes: data.length, deduped: true }
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    atomicWriteFile(target, data, 0o600)
    return { key: `sha256:${sha256}`, sha256, bytes: data.length, deduped: false }
  }

  get(key: string): Buffer {
    const hash = parseBlobKey(key)
    const target = safeJoin(this.dir(), hash.slice(0, 2), hash)
    return fs.readFileSync(target)
  }

  has(key: string): boolean {
    try {
      const hash = parseBlobKey(key)
      return fs.existsSync(safeJoin(this.dir(), hash.slice(0, 2), hash))
    } catch {
      return false
    }
  }

  list(): string[] {
    const root = this.dir()
    const out: string[] = []
    for (const bucket of fs.readdirSync(root)) {
      const bucketDir = path.join(root, bucket)
      if (!fs.statSync(bucketDir).isDirectory()) continue
      for (const name of fs.readdirSync(bucketDir)) {
        if (/^[a-f0-9]{64}$/.test(name)) out.push(`sha256:${name}`)
      }
    }
    return out
  }

  delete(key: string): void {
    const hash = parseBlobKey(key)
    const target = safeJoin(this.dir(), hash.slice(0, 2), hash)
    fs.rmSync(target, { force: true })
  }
}

let singleton: BlobStore | undefined
export function defaultBlobStore(): BlobStore {
  singleton ??= new LocalBlobStore()
  return singleton
}

/** 对象存储适配器占位：后续接入 OSS/S3 时实现同一接口即可，业务代码不用改 */
export class S3BlobStore implements BlobStore {
  constructor(_opts?: { endpoint?: string; bucket?: string; region?: string }) {
    throw new ApiError(501, 'NOT_IMPLEMENTED', '对象存储适配器尚未实现')
  }
  put(): BlobPutResult { throw new ApiError(501, 'NOT_IMPLEMENTED', '对象存储适配器尚未实现') }
  get(): Buffer { throw new ApiError(501, 'NOT_IMPLEMENTED', '对象存储适配器尚未实现') }
  has(): boolean { return false }
  list(): string[] { return [] }
  delete(): void { /* noop */ }
}
