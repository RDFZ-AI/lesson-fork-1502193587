import { ApiError } from './errors'

interface Bucket {
  hits: number[]
  fails: number
  lockedUntil: number
}

export interface LimiterOptions {
  /** 窗口内允许次数 */
  max: number
  windowMs: number
  /** 连续失败多少次锁定；0 表示不锁定 */
  lockAfter?: number
  lockMs?: number
}

/** 进程内滑动窗口限流：单实例部署足够；多实例需换共享存储 */
export class RateLimiter {
  private buckets = new Map<string, Bucket>()

  constructor(private opts: LimiterOptions) {}

  private bucket(key: string): Bucket {
    const now = Date.now()
    let b = this.buckets.get(key)
    if (!b) {
      b = { hits: [], fails: 0, lockedUntil: 0 }
      this.buckets.set(key, b)
    }
    b.hits = b.hits.filter((t) => now - t < this.opts.windowMs)
    if (this.buckets.size > 5000) {
      // 粗粒度回收，避免长跑内存膨胀
      for (const [k, v] of this.buckets) {
        if (!v.hits.length && Date.now() > v.lockedUntil) this.buckets.delete(k)
      }
    }
    return b
  }

  /** 计一次并校验；超限抛 429 + Retry-After */
  hit(key: string) {
    const b = this.bucket(key)
    const now = Date.now()
    if (b.lockedUntil > now) throw this.tooMany(Math.ceil((b.lockedUntil - now) / 1000))
    if (b.hits.length >= this.opts.max) {
      const oldest = b.hits[0]
      throw this.tooMany(Math.max(1, Math.ceil((this.opts.windowMs - (now - oldest)) / 1000)))
    }
    b.hits.push(now)
  }

  /** 只校验不计数（登录前检查是否已锁定） */
  check(...keys: string[]) {
    for (const key of keys) {
      const b = this.bucket(key)
      const now = Date.now()
      if (b.lockedUntil > now) throw this.tooMany(Math.ceil((b.lockedUntil - now) / 1000))
    }
  }

  fail(...keys: string[]) {
    const lockAfter = this.opts.lockAfter ?? 0
    for (const key of keys) {
      const b = this.bucket(key)
      b.fails++
      if (lockAfter && b.fails >= lockAfter) {
        b.lockedUntil = Date.now() + (this.opts.lockMs ?? 15 * 60 * 1000)
        b.fails = 0
      }
    }
  }

  reset(...keys: string[]) {
    for (const key of keys) {
      const b = this.buckets.get(key)
      if (b) {
        b.fails = 0
        b.lockedUntil = 0
      }
    }
  }

  private tooMany(seconds: number) {
    const e = new ApiError(429, 'RATE_LIMITED', `操作太频繁，请 ${seconds} 秒后重试`, '如非本人操作，请稍后再试')
    e.retryAfter = seconds
    return e
  }
}

/** 登录：邮箱 5 次/分 + 20 次/时，连续 10 次失败锁 15 分钟；IP 30 次/时 */
export const loginBurst = new RateLimiter({ max: 5, windowMs: 60 * 1000 })
export const loginHourly = new RateLimiter({ max: 20, windowMs: 60 * 60 * 1000, lockAfter: 10, lockMs: 15 * 60 * 1000 })
export const loginIpLimiter = new RateLimiter({ max: 30, windowMs: 60 * 60 * 1000 })

/** 注册：3 次/小时/IP */
export const registerLimiter = new RateLimiter({
  max: Number(process.env.REGISTER_RATE_PER_HOUR ?? 3) || 3,
  windowMs: 60 * 60 * 1000,
})

/** 模型与长任务：每人每小时 120 次，防止注册后刷接口 */
export const modelQuota = new RateLimiter({ max: 120, windowMs: 60 * 60 * 1000 })
