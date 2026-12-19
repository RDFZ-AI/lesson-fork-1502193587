import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import jwt from 'jsonwebtoken'
import { APP_ROOT, env } from './env'
import { runtime } from './host'
import { ApiError } from './lib/errors'
import { RateLimiter } from './lib/rate-limit'
import type { PublicUser } from './types'

/**
 * 本地账号体系（首次登录设置密码）。
 *
 * rdfz 平台未提供学生身份（studentEntry 为空）时，学生可用自己的账号进入：
 *  - 输入账号先查状态：可用（首次登录） / 已存在（输入密码登录）；
 *  - 首次登录时原子占位并设置密码（scrypt 加盐哈希），密码不落明文；
 *  - 之后签发 HMAC-SHA256 JWT（localStorage 保存，Authorization: Bearer 携带）；
 *  - 每个本地账号拥有独立数据目录 <localDataRoot>/users/<user_id>。
 *
 * 账号数据存放在课件专属持久化目录（LOCAL_DATA_ROOT 优先，其次学校数据根）。
 */
export interface AccountRec {
  account: string
  account_key: string
  user_id: string
  display_name: string
  password_hash: string
  password_salt: string
  created_at: string
  last_login_at?: string
  token_version?: number
}

interface AccountStore {
  version: 1
  accounts: AccountRec[]
}

const ACCOUNT_RE = /^[\p{L}\p{N}_.@-]{2,32}$/u
const loginLimiter = new RateLimiter({ max: 20, windowMs: 10 * 60 * 1000, lockAfter: 5, lockMs: 5 * 60 * 1000 })

export function localDataRoot(): string {
  const explicit = process.env.LOCAL_DATA_ROOT?.trim()
  if (explicit) return path.resolve(APP_ROOT, explicit)
  const schoolRoot = process.env.RDFZ_SCHOOL_DATA_ROOT?.trim()
  if (schoolRoot) {
    const lessonId = (process.env.RDFZ_LESSON_ID?.trim() || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')
    return path.join(path.resolve(schoolRoot), 'lesson-local', lessonId)
  }
  return path.join(APP_ROOT, 'data', 'local')
}

export function localUserDataRoot(userId: string): string {
  const safe = userId.replace(/^local:/, '')
  if (!/^[a-zA-Z0-9_-]+$/.test(safe)) throw new ApiError(400, 'BAD_USER_ID', '账号标识不合法')
  return path.join(localDataRoot(), 'users', safe)
}

function accountsFile(): string {
  return path.join(localDataRoot(), 'accounts.json')
}

function normalizeAccount(raw: unknown): { account: string; key: string } {
  const account = String(raw ?? '').trim()
  if (!ACCOUNT_RE.test(account)) {
    throw new ApiError(400, 'BAD_ACCOUNT', '账号需为 2–32 位中文、字母、数字或 _ . @ -', '不能包含空格或特殊符号')
  }
  return { account, key: account.toLowerCase() }
}

function validatePassword(raw: unknown): string {
  const password = String(raw ?? '')
  if (password.length < 6) throw new ApiError(400, 'WEAK_PASSWORD', '密码至少 6 位')
  if (password.length > 72) throw new ApiError(400, 'BAD_PASSWORD', '密码最多 72 位')
  return password
}

function normalizeDisplayName(raw: unknown, account: string): string {
  const name = String(raw ?? '').trim()
  if (!name) return account
  if (name.length > 20) throw new ApiError(400, 'BAD_NAME', '昵称最多 20 个字')
  return name
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 32).toString('hex')
}

function verifyPassword(password: string, rec: AccountRec): boolean {
  try {
    const actual = Buffer.from(hashPassword(password, rec.password_salt), 'hex')
    const expected = Buffer.from(rec.password_hash, 'hex')
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

function readStore(): AccountStore {
  const file = accountsFile()
  if (!fs.existsSync(file)) return { version: 1, accounts: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as AccountStore
    if (!parsed || !Array.isArray(parsed.accounts)) throw new Error('bad shape')
    return { version: 1, accounts: parsed.accounts }
  } catch {
    throw new ApiError(503, 'ACCOUNT_STORE_CORRUPT', '账号数据文件损坏，无法读取')
  }
}

function writeStore(store: AccountStore): void {
  const dir = localDataRoot()
  fs.mkdirSync(dir, { recursive: true })
  const file = accountsFile()
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    const fd = fs.openSync(tmp, 'wx')
    try {
      fs.writeFileSync(fd, JSON.stringify(store, null, 2))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } catch {
    throw new ApiError(503, 'ACCOUNT_STORE_BUSY', '账号数据写入失败，请稍后重试')
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

async function withAccountsLock<T>(run: () => T | Promise<T>): Promise<T> {
  fs.mkdirSync(localDataRoot(), { recursive: true })
  return runtime.withStoreWriteLock(localDataRoot(), async () => run())
}

function tokenSecret(): string {
  if (env.authSecret) return env.authSecret
  const dir = localDataRoot()
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'auth-secret')
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file, 'utf8').trim()
    if (existing) return existing
  }
  const secret = crypto.randomBytes(48).toString('hex')
  try {
    fs.writeFileSync(file, secret + '\n', { flag: 'wx', mode: 0o600 })
    return secret
  } catch {
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''
    return existing || secret
  }
}

/** 本地账号令牌签名密钥（也是 API Key 哈希 pepper 的兜底来源） */
export function authSecretValue(): string {
  return tokenSecret()
}

/** 按 user_id（不带 local: 前缀的内部 id）查账号，用于 API Key 归属展示 */
export function findLocalAccount(userId: string): AccountRec | undefined {
  const internal = userId.replace(/^local:/, '')
  return readStore().accounts.find((item) => item.user_id === internal)
}

export function publicUserOf(rec: AccountRec): PublicUser {
  return { user_id: `local:${rec.user_id}`, email: rec.account, display_name: rec.display_name }
}

function issueToken(rec: AccountRec): { access_token: string; user: PublicUser } {
  const access_token = jwt.sign(
    { sub: rec.user_id, acc: rec.account_key, tv: Number(rec.token_version ?? 0), typ: 'access' },
    tokenSecret(),
    { expiresIn: '30d', algorithm: 'HS256' },
  )
  return { access_token, user: publicUserOf(rec) }
}

function accountKeyUserId(key: string): string {
  return 'u_local_' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)
}

export interface AccountCheckResult {
  account: string
  status: 'available' | 'exists'
  exists: boolean
  occupied: boolean
  first_login: boolean
  display_name?: string
  hint: string
}

/** 输入账号时调用：判断账号是否已存在/被占用；可用则首次登录时设置密码 */
export function checkAccount(rawAccount: unknown): AccountCheckResult {
  const { account, key } = normalizeAccount(rawAccount)
  const rec = readStore().accounts.find((item) => item.account_key === key)
  if (rec) {
    return {
      account: rec.account,
      status: 'exists',
      exists: true,
      occupied: true,
      first_login: false,
      display_name: rec.display_name,
      hint: '该账号已存在，请输入密码登录',
    }
  }
  return {
    account,
    status: 'available',
    exists: false,
    occupied: false,
    first_login: true,
    hint: '该账号尚未注册且未被占用，首次登录时设置密码',
  }
}

/** 首次登录：原子占位账号并设置密码，成功后直接登录 */
export async function firstLogin(input: { account?: unknown; password?: unknown; display_name?: unknown }) {
  const { account, key } = normalizeAccount(input.account)
  const password = validatePassword(input.password)
  const displayName = normalizeDisplayName(input.display_name, account)
  return withAccountsLock(() => {
    const store = readStore()
    if (store.accounts.some((item) => item.account_key === key)) {
      throw new ApiError(409, 'ACCOUNT_OCCUPIED', '该账号已被占用，请直接输入密码登录或更换账号')
    }
    const salt = crypto.randomBytes(16).toString('hex')
    const rec: AccountRec = {
      account,
      account_key: key,
      user_id: accountKeyUserId(key),
      display_name: displayName,
      password_hash: hashPassword(password, salt),
      password_salt: salt,
      created_at: new Date().toISOString(),
      last_login_at: new Date().toISOString(),
      token_version: 0,
    }
    store.accounts.push(rec)
    writeStore(store)
    return issueToken(rec)
  })
}

/** 已存在账号：校验密码后登录 */
export async function login(input: { account?: unknown; password?: unknown }) {
  const { key } = normalizeAccount(input.account)
  const password = String(input.password ?? '')
  if (!password) throw new ApiError(400, 'MISSING_PASSWORD', '请输入密码')
  loginLimiter.check(key)
  const existing = readStore().accounts.find((item) => item.account_key === key)
  if (!existing) {
    throw new ApiError(404, 'ACCOUNT_NOT_FOUND', '该账号尚未注册', '请使用首次登录并设置密码')
  }
  if (!verifyPassword(password, existing)) {
    loginLimiter.fail(key)
    throw new ApiError(401, 'BAD_CREDENTIALS', '账号或密码不正确')
  }
  loginLimiter.reset(key)
  return withAccountsLock(() => {
    const store = readStore()
    const rec = store.accounts.find((item) => item.account_key === key)
    if (!rec) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', '该账号尚未注册')
    if (!verifyPassword(password, rec)) throw new ApiError(401, 'BAD_CREDENTIALS', '账号或密码不正确')
    rec.last_login_at = new Date().toISOString()
    writeStore(store)
    return issueToken(rec)
  })
}

/** 退出登录：递增 token_version，使该账号旧令牌立即失效 */
export async function logoutLocal(userId: string): Promise<void> {
  if (!userId.startsWith('local:')) return
  await withAccountsLock(() => {
    const store = readStore()
    const rec = store.accounts.find((item) => item.user_id === userId.slice('local:'.length))
    if (!rec) return
    rec.token_version = Number(rec.token_version ?? 0) + 1
    writeStore(store)
  })
}

export function verifyLocalToken(token: string): PublicUser | null {
  try {
    const payload = jwt.verify(token, tokenSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload
    if (payload.typ !== 'access' || typeof payload.sub !== 'string') return null
    const rec = readStore().accounts.find((item) => item.user_id === payload.sub)
    if (!rec) return null
    if (Number(payload.tv ?? 0) !== Number(rec.token_version ?? 0)) return null
    return publicUserOf(rec)
  } catch {
    return null
  }
}

export function resolveLocalUserFromAuthHeader(header: string | null | undefined): PublicUser | null {
  const match = /^Bearer\s+(.+)$/i.exec(String(header ?? '').trim())
  if (!match) return null
  return verifyLocalToken(match[1].trim())
}
