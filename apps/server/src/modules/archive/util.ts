import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { ApiError } from '../../lib/errors'

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

export function sha256File(filePath: string): string {
  return sha256Hex(fs.readFileSync(filePath))
}

export function gzipBuffer(data: Buffer): Buffer {
  return zlib.gzipSync(data, { level: 6 })
}

export function gunzipBuffer(data: Buffer): Buffer {
  return zlib.gunzipSync(data)
}

/** 原子写文件：同目录 tmp → fsync → rename；调用方负责目录已存在 */
export function atomicWriteFile(file: string, data: Buffer | string, mode = 0o600): void {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    const fd = fs.openSync(tmp, 'wx', mode)
    try {
      fs.writeFileSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/** 归档目录/文件名用的主体哈希，避免在存档路径里暴露账号名 */
export function ownerHash(ownerId: string): string {
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new ApiError(400, 'BAD_OWNER', '账号标识不合法')
  }
  return sha256Hex(ownerId).slice(0, 24)
}

/** 拼接后必须仍在 root 内，防止路径穿越 */
export function safeJoin(root: string, ...segments: string[]): string {
  const base = path.resolve(root)
  const target = path.resolve(base, ...segments)
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new ApiError(400, 'BAD_PATH', '路径不合法')
  }
  return target
}

/** 本地日期切分：事件/审计/清单按本地日；文件名时间戳用 UTC 紧凑格式避免时区歧义 */
export function dateParts(now = new Date()): { ymd: string; ym: string; ts: string } {
  const pad = (n: number) => String(n).padStart(2, '0')
  const ymd = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const ym = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
  const compact = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const ts = `${compact}-${crypto.randomBytes(2).toString('hex')}`
  return { ymd, ym, ts }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
}
