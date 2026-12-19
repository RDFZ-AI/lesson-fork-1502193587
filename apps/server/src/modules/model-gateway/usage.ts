import fs from 'node:fs'
import path from 'node:path'
import type { ApiKeyRec } from '../../api-keys'
import { ApiError } from '../../lib/errors'
import { appendAudit, type ApiAuditEvent } from '../archive'
import { archiveDir } from '../archive/paths'
import { dateParts } from '../archive/util'

/**
 * /v1 配额与用量：
 * - 每分钟请求数 / token 数：进程内滑动窗口（单实例有效）；
 * - 每日 token：回放当日 audit/<ymd>.jsonl 汇总（ARCHIVE_MODE=0 时无审计文件，跨重启不保留）。
 */
const requestWindows = new Map<string, number[]>()
const tokenWindows = new Map<string, { at: number; tokens: number }[]>()
const dailyCache = new Map<string, { at: number; requests: number; tokens: number }>()

function quotaError(code: string, message: string, hint: string, retryAfter: number): ApiError {
  const e = new ApiError(429, code, message, hint)
  e.retryAfter = retryAfter
  return e
}

function ymdOf(date: Date): string {
  return dateParts(date).ymd
}

function readDayUsage(keyId: string, ymd: string): { requests: number; tokens: number } {
  const file = path.join(archiveDir('audit'), `${ymd}.jsonl`)
  if (!fs.existsSync(file)) return { requests: 0, tokens: 0 }
  let requests = 0
  let tokens = 0
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      let e: any
      try { e = JSON.parse(line) } catch { continue }
      if (e?.key_id !== keyId) continue
      requests++
      const total = Number(e.total_tokens)
      if (Number.isFinite(total) && total > 0) tokens += total
      else tokens += (Number(e.tokens_in) || 0) + (Number(e.tokens_out) || 0)
    }
  } catch { /* 读失败按 0 处理 */ }
  return { requests, tokens }
}

function todayUsage(keyId: string): { requests: number; tokens: number } {
  const ymd = ymdOf(new Date())
  const cacheKey = `${ymd}:${keyId}`
  const hit = dailyCache.get(cacheKey)
  if (hit && Date.now() - hit.at < 5000) return hit
  const fresh = readDayUsage(keyId, ymd)
  dailyCache.set(cacheKey, { at: Date.now(), ...fresh })
  return fresh
}

export function checkKeyQuota(key: ApiKeyRec): void {
  const now = Date.now()
  const wins = (requestWindows.get(key.key_id) ?? []).filter((t) => now - t < 60000)
  if (wins.length >= key.rpm) {
    const retryAfter = Math.max(1, Math.ceil((60000 - (now - wins[0])) / 1000))
    requestWindows.set(key.key_id, wins)
    throw quotaError('RATE_LIMITED', '请求过于频繁，请稍后重试', `每分钟最多 ${key.rpm} 次`, retryAfter)
  }
  const tw = (tokenWindows.get(key.key_id) ?? []).filter((x) => now - x.at < 60000)
  const usedMinute = tw.reduce((s, x) => s + x.tokens, 0)
  if (usedMinute >= key.tpm) {
    const oldest = tw[0]?.at ?? now
    tokenWindows.set(key.key_id, tw)
    throw quotaError('RATE_LIMITED', 'token 用量达到每分钟上限', `每分钟最多 ${key.tpm} tokens`, Math.max(1, Math.ceil((60000 - (now - oldest)) / 1000)))
  }
  const usedToday = todayUsage(key.key_id).tokens
  if (usedToday >= key.daily_tokens) {
    throw quotaError('QUOTA_EXCEEDED', '今日 token 配额已用尽', `每日最多 ${key.daily_tokens} tokens`, 60)
  }
  wins.push(now)
  requestWindows.set(key.key_id, wins)
  tokenWindows.set(key.key_id, tw)
}

export function recordApiUsage(event: ApiAuditEvent): void {
  const at = event.at ?? new Date().toISOString()
  const full: ApiAuditEvent = { ...event, at }
  appendAudit(full)
  const tokens = Number(event.total_tokens) || 0
  if (tokens > 0) {
    const now = Date.now()
    const tw = (tokenWindows.get(event.key_id) ?? []).filter((x) => now - x.at < 60000)
    tw.push({ at: now, tokens })
    tokenWindows.set(event.key_id, tw)
  }
  dailyCache.delete(`${event.at ? ymdOf(new Date(event.at)) : ymdOf(new Date())}:${event.key_id}`)
}

export function getKeyUsage(keyId: string, days = 1): { requests: number; tokens: number; by_day: Record<string, { requests: number; tokens: number }> } {
  const n = Math.min(31, Math.max(1, Math.floor(days || 1)))
  const by_day: Record<string, { requests: number; tokens: number }> = {}
  let requests = 0
  let tokens = 0
  for (let i = 0; i < n; i++) {
    const ymd = ymdOf(new Date(Date.now() - i * 86400000))
    const day = readDayUsage(keyId, ymd)
    by_day[ymd] = day
    requests += day.requests
    tokens += day.tokens
  }
  return { requests, tokens, by_day }
}
