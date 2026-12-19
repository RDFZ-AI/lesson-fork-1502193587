import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { env } from './env'
import { ApiError } from './lib/errors'
import { logger } from './lib/logger'
import { newId, nowIso } from './lib/util'
import { authSecretValue, findLocalAccount, localDataRoot, publicUserOf } from './local-auth'
import { atomicWriteFile, sha256Hex } from './modules/archive/util'
import { resolveAlias } from './modules/model-gateway/registry'
import type { PublicUser } from './types'

/**
 * 外部 API Key 管理：只保存 sha256(pepper + 完整 key) 与 8 位 prefix，
 * 明文只在创建时返回一次。存储 <LOCAL_DATA_ROOT>/api-keys.json（不进归档/日志）。
 * 使用独立轻量文件锁（wx 锁文件），不依赖宿主 SDK，独立 api-server 进程也能工作。
 */
export const API_SCOPES = ['chat', 'ocr', 'asr', 'usage:read'] as const
export type ApiScope = (typeof API_SCOPES)[number]

export interface ApiKeyRec {
  key_id: string
  owner_id: string
  owner_kind: 'local' | 'platform'
  name: string
  prefix: string
  secret_hash: string
  scopes: ApiScope[]
  models: string[] | null
  rpm: number
  tpm: number
  daily_tokens: number
  expires_at: string | null
  revoked_at: string | null
  created_at: string
  last_used_at: string | null
}

export interface PublicApiKey extends Omit<ApiKeyRec, 'secret_hash'> {
  secret?: undefined
}

export interface CreateKeyInput {
  name?: unknown
  scopes?: unknown
  models?: unknown
  expires_in_days?: unknown
  rpm?: unknown
  tpm?: unknown
  daily_tokens?: unknown
}

export interface ApiKeyStore {
  version: 1
  keys: ApiKeyRec[]
}

const KEY_RE = /^ck_live_([a-f0-9]{8})_([A-Za-z0-9_-]{20,})$/

function storeFile(): string {
  return path.join(localDataRoot(), 'api-keys.json')
}

function readStore(): ApiKeyStore {
  const file = storeFile()
  if (!fs.existsSync(file)) return { version: 1, keys: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as ApiKeyStore
    if (!parsed || !Array.isArray(parsed.keys)) throw new Error('bad shape')
    return { version: 1, keys: parsed.keys }
  } catch {
    throw new ApiError(503, 'API_KEY_STORE_CORRUPT', 'API 密钥存储文件损坏，无法读取')
  }
}

function writeStore(store: ApiKeyStore): void {
  fs.mkdirSync(localDataRoot(), { recursive: true })
  atomicWriteFile(storeFile(), JSON.stringify(store, null, 2) + '\n', 0o600)
}

async function withKeysLock<T>(run: () => T | Promise<T>): Promise<T> {
  fs.mkdirSync(localDataRoot(), { recursive: true })
  const lock = path.join(localDataRoot(), 'api-keys.lock')
  const started = Date.now()
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx', 0o600)
      fs.closeSync(fd)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      try {
        const st = fs.statSync(lock)
        if (Date.now() - st.mtimeMs > 10000) {
          fs.rmSync(lock, { force: true })
          continue
        }
      } catch { /* 锁已释放，立即重试 */ }
      if (Date.now() - started > 5000) {
        throw new ApiError(503, 'API_KEY_STORE_BUSY', '密钥存储繁忙，请稍后重试')
      }
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  try {
    return await run()
  } finally {
    fs.rmSync(lock, { force: true })
  }
}

function pepper(): string {
  return env.apiKeyPepper || authSecretValue()
}

function hashSecret(fullKey: string): string {
  return sha256Hex(`${pepper()}:${fullKey}`)
}

function toPublic(rec: ApiKeyRec): PublicApiKey {
  const { secret_hash: _hash, ...rest } = rec
  return { ...rest }
}

function intInRange(raw: unknown, fallback: number, min: number, max: number, label: string): number {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new ApiError(400, 'BAD_KEY_QUOTA', `${label}需为 ${min}–${max} 的整数`)
  }
  return n
}

function normalizeScopes(raw: unknown): ApiScope[] {
  if (raw === undefined || raw === null) return ['chat']
  if (!Array.isArray(raw) || raw.length === 0) throw new ApiError(400, 'BAD_KEY_SCOPE', 'scopes 需为非空数组')
  const out: ApiScope[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !(API_SCOPES as readonly string[]).includes(item)) {
      throw new ApiError(400, 'BAD_KEY_SCOPE', `不支持的 scope：${String(item)}`, `可选值：${API_SCOPES.join(' / ')}`)
    }
    if (!out.includes(item as ApiScope)) out.push(item as ApiScope)
  }
  return out
}

function normalizeModels(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return null
  if (!Array.isArray(raw)) throw new ApiError(400, 'BAD_KEY_MODELS', 'models 需为别名数组或 null')
  const out: string[] = []
  for (const item of raw) {
    const alias = String(item ?? '').trim()
    if (!alias) continue
    if (!resolveAlias(alias)) throw new ApiError(400, 'BAD_KEY_MODELS', `未知模型别名：${alias}`)
    if (!out.includes(alias)) out.push(alias)
  }
  return out.length ? out : null
}

function ownerKindOf(userId: string): 'local' | 'platform' {
  return userId.startsWith('local:') ? 'local' : 'platform'
}

function ownerForRec(rec: ApiKeyRec): PublicUser {
  if (rec.owner_kind === 'local') {
    try {
      const acc = findLocalAccount(rec.owner_id)
      if (acc) return publicUserOf(acc)
    } catch { /* 账号文件不可读时退回占位身份 */ }
    return { user_id: rec.owner_id, email: '', display_name: '本地用户' }
  }
  return { user_id: rec.owner_id, email: '', display_name: '平台用户' }
}

export async function createApiKey(owner: PublicUser, input: CreateKeyInput = {}): Promise<{ key: PublicApiKey; secret: string }> {
  const name = String(input.name ?? '').trim()
  if (name.length < 1 || name.length > 40) throw new ApiError(400, 'BAD_KEY_NAME', '密钥名称需为 1–40 个字符')
  const scopes = normalizeScopes(input.scopes)
  const models = normalizeModels(input.models)
  const expiresDays = intInRange(input.expires_in_days, 90, 1, 365, '有效期天数')
  const rpm = intInRange(input.rpm, 60, 1, 600, '每分钟请求数')
  const tpm = intInRange(input.tpm, 40000, 100, 2000000, '每分钟 token 数')
  const dailyTokens = intInRange(input.daily_tokens, 200000, 100, 20000000, '每日 token 数')

  const prefix = crypto.randomBytes(4).toString('hex')
  const secretPart = crypto.randomBytes(24).toString('base64url')
  const fullKey = `ck_live_${prefix}_${secretPart}`
  const rec: ApiKeyRec = {
    key_id: newId('key'),
    owner_id: owner.user_id,
    owner_kind: ownerKindOf(owner.user_id),
    name,
    prefix,
    secret_hash: hashSecret(fullKey),
    scopes,
    models,
    rpm,
    tpm,
    daily_tokens: dailyTokens,
    expires_at: new Date(Date.now() + expiresDays * 86400000).toISOString(),
    revoked_at: null,
    created_at: nowIso(),
    last_used_at: null,
  }
  await withKeysLock(() => {
    const store = readStore()
    store.keys.push(rec)
    writeStore(store)
  })
  return { key: toPublic(rec), secret: fullKey }
}

export function listApiKeys(ownerId: string): PublicApiKey[] {
  return readStore().keys
    .filter((k) => k.owner_id === ownerId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(toPublic)
}

export async function revokeApiKey(ownerId: string, keyId: string): Promise<boolean> {
  return withKeysLock(() => {
    const store = readStore()
    const rec = store.keys.find((k) => k.key_id === keyId && k.owner_id === ownerId)
    if (!rec) return false
    if (!rec.revoked_at) {
      rec.revoked_at = nowIso()
      writeStore(store)
    }
    return true
  })
}

const lastTouch = new Map<string, number>()

async function touchLastUsed(keyId: string): Promise<void> {
  const last = lastTouch.get(keyId) ?? 0
  const now = Date.now()
  if (now - last < 60000) return
  lastTouch.set(keyId, now)
  try {
    await withKeysLock(() => {
      const store = readStore()
      const rec = store.keys.find((k) => k.key_id === keyId)
      if (!rec) return
      rec.last_used_at = nowIso()
      writeStore(store)
    })
  } catch (error) {
    logger.warn({ err: error }, 'api key last_used_at update failed')
  }
}

/** 解析并校验 API Key；只认 ck_live_ 密钥，不认会话 JWT */
export function resolveApiKey(token: string): { key: ApiKeyRec; owner: PublicUser } {
  const raw = String(token ?? '').trim()
  const m = KEY_RE.exec(raw)
  if (!m) throw new ApiError(401, 'API_KEY_INVALID', 'API Key 无效')
  const prefix = m[1]
  const store = readStore()
  const rec = store.keys.find((k) => k.prefix === prefix)
  if (!rec) throw new ApiError(401, 'API_KEY_INVALID', 'API Key 无效')
  const actual = Buffer.from(hashSecret(raw), 'hex')
  const expected = Buffer.from(rec.secret_hash, 'hex')
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new ApiError(401, 'API_KEY_INVALID', 'API Key 无效')
  }
  if (rec.revoked_at) throw new ApiError(401, 'API_KEY_REVOKED', 'API Key 已吊销')
  if (rec.expires_at && Date.parse(rec.expires_at) < Date.now()) throw new ApiError(401, 'API_KEY_EXPIRED', 'API Key 已过期')
  void touchLastUsed(rec.key_id)
  return { key: rec, owner: ownerForRec(rec) }
}

export function assertKeyScope(key: ApiKeyRec, scope: ApiScope): void {
  if (!key.scopes.includes(scope)) {
    throw new ApiError(403, 'API_SCOPE_DENIED', `该 API Key 没有 ${scope} 权限`, `当前 scope：${key.scopes.join(', ')}`)
  }
}

export function assertKeyModel(key: ApiKeyRec, alias: string): void {
  if (key.models && !key.models.includes(alias)) {
    throw new ApiError(403, 'MODEL_NOT_ALLOWED', `该 API Key 无权调用模型 ${alias}`, `允许的模型：${key.models.join(', ')}`)
  }
}

export function validateScopes(raw: unknown): ApiScope[] {
  return normalizeScopes(raw)
}
