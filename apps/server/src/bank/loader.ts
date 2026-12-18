import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { env } from '../env'
import { logger } from '../lib/logger'
import { normalize } from '../lib/similarity'
import type { ErrorLabel, Question, Topic } from '../types'

/**
 * 题库加载器：把 BANK_FILE（JSON 数组或 { items: [...] }）读成 Question[]。
 *
 * 设计口径（对齐「题库导入需求说明」§2 / §7）：
 * - 题库是**数据文件**，不是代码常量；导入走 import 服务（bank/import.ts）原子替换后调用 reload()。
 * - 加载失败不拖垮服务：降级为空题库 + 状态可查（/api/meta 与 /api/admin/bank/stats 都会暴露）。
 * - 字段规范化只做「展示层」整理：题图 URL 补 basePath、英文错因枚举映射成站点中文七类并保留原值。
 *   题干 / 答案 / 解析 / 节点公式一律不改。
 */

const LABEL_MAP: Record<string, ErrorLabel> = {
  concept_misuse: '概念误用',
  condition_omission: '条件遗漏',
  formula_misuse: '公式误用',
  sign_error: '符号错误',
  step_skip: '跳步',
  calculation_error: '计算失误',
  reading_error: '审题偏差',
}
const ZH_LABELS = new Set(Object.values(LABEL_MAP))

export interface BankStatus {
  file: string
  exists: boolean
  ok: boolean
  count: number
  bytes: number
  sha256: string | null
  mtime_ms: number | null
  loaded_at: string | null
  error: string | null
  warnings: string[]
}

interface Snapshot {
  items: Question[]
  map: Map<string, Question>
  /** 题干指纹 → 题：用于"完全相同原题"判定（B1） */
  byStemHash: Map<string, Question>
  status: BankStatus
}

let snapshot: Snapshot | null = null

/**
 * 题干指纹：归一化（全半角/空白/LaTeX 花括号）后取 sha256。
 * 只做表示层归一，不做语义改写，避免"换个数字也算同一题"。
 */
export function stemHashOf(text: string): string {
  return crypto.createHash('sha256').update(normalize(String(text ?? ''))).digest('hex')
}

function normalizeLabelList(list: unknown): ErrorLabel[] {
  if (!Array.isArray(list)) return []
  const out: ErrorLabel[] = []
  for (const raw of list) {
    const key = String(raw)
    const zh = LABEL_MAP[key] ?? (ZH_LABELS.has(key as ErrorLabel) ? (key as ErrorLabel) : null)
    if (zh && !out.includes(zh)) out.push(zh)
  }
  return out
}

function normalizeFigureUrl(url: string): string {
  const raw = String(url ?? '').trim()
  if (!raw) return raw
  if (/^https?:\/\//i.test(raw)) return raw
  const bp = env.basePath === '/' ? '' : env.basePath
  const name = raw.split('/').pop() ?? ''
  if (!name) return raw
  // 题图统一走后端静态目录（/figures/<file>）
  return `${bp}/figures/${name}`
}

export function normalizeQuestion(input: Question, warnings: string[]): Question {
  const q = { ...input }
  const qid = q.question_id

  q.figures = (q.figures ?? []).map((f) => ({ ...f, url: normalizeFigureUrl(f.url) }))

  if (Array.isArray(q.error_labels)) {
    const raw = q.error_labels as unknown[]
    const zh = normalizeLabelList(raw)
    if (JSON.stringify(raw) !== JSON.stringify(zh)) {
      q.error_labels_raw = raw.map(String)
      warnings.push(`${qid}: error_labels 已由英文枚举映射为中文七类`)
    }
    q.error_labels = zh
  }

  if (q.standard_solution?.nodes) {
    q.standard_solution = {
      ...q.standard_solution,
      nodes: q.standard_solution.nodes.map((n) => {
        const node = { ...n }
        const raw = n.common_errors as unknown
        if (Array.isArray(raw)) {
          node.common_errors = normalizeLabelList(raw)
        }
        return node
      }),
    }
  }

  return q
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function readBankFile(): Snapshot {
  const file = env.bankFile
  const status: BankStatus = {
    file,
    exists: fs.existsSync(file),
    ok: false,
    count: 0,
    bytes: 0,
    sha256: null,
    mtime_ms: null,
    loaded_at: new Date().toISOString(),
    error: null,
    warnings: [],
  }
  if (!status.exists) {
    status.error = 'BANK_FILE 不存在'
    return { items: [], map: new Map(), byStemHash: new Map(), status }
  }

  try {
    const buf = fs.readFileSync(file)
    status.bytes = buf.length
    status.sha256 = sha256(buf)
    status.mtime_ms = fs.statSync(file).mtimeMs
    const parsed: unknown = JSON.parse(buf.toString('utf8'))
    const list = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown }).items
    if (!Array.isArray(list)) throw new Error('顶层必须是数组或 { items: [...] }')

    const items: Question[] = []
    const map = new Map<string, Question>()
    const byStemHash = new Map<string, Question>()
    for (const raw of list) {
      const q = normalizeQuestion(raw as Question, status.warnings)
      if (!q?.question_id) {
        status.warnings.push('存在缺少 question_id 的条目，已跳过')
        continue
      }
      if (map.has(q.question_id)) {
        status.warnings.push(`${q.question_id} 重复，保留首条`)
        continue
      }
      map.set(q.question_id, q)
      items.push(q)
      const h = stemHashOf(q.stem_plain || q.stem || '')
      if (h && !byStemHash.has(h)) byStemHash.set(h, q)
    }
    status.ok = true
    status.count = items.length
    logger.info({ file, count: items.length, bytes: status.bytes }, '题库已加载')
    return { items, map, byStemHash, status }
  } catch (e) {
    status.error = (e as Error).message
    logger.error({ err: e, file }, '题库加载失败，降级为空题库')
    return { items: [], map: new Map(), byStemHash: new Map(), status }
  }
}

function current(): Snapshot {
  if (snapshot) return snapshot
  snapshot = readBankFile()
  return snapshot
}

/** 题库题（不含站内演示题） */
export function bankQuestions(): Question[] {
  return current().items
}

/** "完全相同原题"：题干指纹精确命中（B1） */
export function findExactQuestion(stemText: string): Question | undefined {
  const h = stemHashOf(stemText)
  if (!h) return undefined
  return current().byStemHash.get(h)
}

/** 题库状态（供 /api/meta 与 /api/admin/bank/stats） */
export function bankStatus(): BankStatus {
  return current().status
}

/** 强制重新加载（导入/回滚成功后调用） */
export function reloadBank(): BankStatus {
  snapshot = readBankFile()
  return snapshot.status
}

/** 文件在外部被替换（例如运维直接 scp）时按 mtime 自动感知 */
export function bankQuestionsFresh(): Question[] {
  const s = current()
  try {
    if (s.status.exists && fs.existsSync(env.bankFile)) {
      const mtime = fs.statSync(env.bankFile).mtimeMs
      if (s.status.mtime_ms !== mtime) {
        logger.info({ from: s.status.mtime_ms, to: mtime }, '检测到 BANK_FILE 变化，重新加载')
        reloadBank()
        return bankQuestions()
      }
    }
  } catch {
    /* 读 stat 失败就沿用内存快照 */
  }
  return s.items
}

/** 题库专题分布统计 */
export function bankTopicCounts(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const q of bankQuestions()) {
    const t = String(q.topic)
    out[t] = (out[t] ?? 0) + 1
  }
  return out
}

export function isKnownTopic(topic: string): topic is Topic {
  return TOPIC_VALUES.has(topic)
}

const TOPIC_VALUES = new Set<string>([
  'bridging', 'set', 'logic', 'quadratic', 'mean-inequality', 'function-concept',
  'function-range', 'monotonicity', 'parity', 'power-function', 'exponential',
  'logarithm', 'vector', 'triangle', 'solid-geometry',
])

export const BANK_FILE_PATH = () => path.resolve(env.bankFile)
