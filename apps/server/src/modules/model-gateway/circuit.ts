import { env } from '../../env'

export interface BreakerOptions {
  threshold: number
  cooldownMs: number
}

interface BreakerState {
  failures: number
  openedAt: number | null
}

/**
 * 进程内熔断器：同一 provider:model 连续失败达到阈值后打开，冷却期结束后半开放行一次
 * （半开时失败立即重新打开，成功清零）。单实例有效，多实例部署需换共享存储。
 */
export class CircuitBreaker {
  private state = new Map<string, BreakerState>()
  constructor(private opts: BreakerOptions) {}

  isOpen(key: string, now = Date.now()): boolean {
    const s = this.state.get(key)
    if (!s || s.openedAt === null) return false
    if (now - s.openedAt >= this.opts.cooldownMs) {
      // 半开：允许一次试探
      s.openedAt = null
      s.failures = Math.max(0, this.opts.threshold - 1)
      return false
    }
    return true
  }

  onSuccess(key: string): void {
    this.state.delete(key)
  }

  onFailure(key: string, now = Date.now()): void {
    const s = this.state.get(key) ?? { failures: 0, openedAt: null }
    s.failures++
    if (s.failures >= this.opts.threshold) s.openedAt = now
    this.state.set(key, s)
  }

  snapshot(): Record<string, { open: boolean; failures: number; openedAt?: number }> {
    const now = Date.now()
    const out: Record<string, { open: boolean; failures: number; openedAt?: number }> = {}
    for (const [key, s] of this.state) {
      const open = s.openedAt !== null && now - s.openedAt < this.opts.cooldownMs
      out[key] = { open, failures: s.failures, ...(s.openedAt !== null ? { openedAt: s.openedAt } : {}) }
    }
    return out
  }

  reset(): void {
    this.state.clear()
  }
}

export const breaker = new CircuitBreaker({
  threshold: env.gatewayBreakerThreshold,
  cooldownMs: env.gatewayBreakerCooldownMs,
})
