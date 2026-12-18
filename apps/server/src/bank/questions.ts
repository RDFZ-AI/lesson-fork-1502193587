import type { Question } from '../types'
import { BUILTIN_MAP, BUILTIN_QUESTIONS } from './builtin'
import { bankQuestionsFresh, bankStatus, type BankStatus } from './loader'

/**
 * 题库入口：站内演示题（builtin，M-DEMO-*）+ 导入题库（BANK_FILE，当前 937 题）。
 *
 * 注意：不要在这里导出「快照常量」——导入/回滚后题库会重载，
 * 所有调用方都必须走函数取值，否则会读到旧数据。
 */

/** 合并后的全部题目（演示题在前，保证演示样本指纹优先命中同一题） */
export function allQuestions(): Question[] {
  const bank = bankQuestionsFresh()
  if (!bank.length) return BUILTIN_QUESTIONS
  const seen = new Set(BUILTIN_QUESTIONS.map((q) => q.question_id))
  const extra = bank.filter((q) => !seen.has(q.question_id))
  return [...BUILTIN_QUESTIONS, ...extra]
}

export function questionMap(): Map<string, Question> {
  const map = new Map(BUILTIN_MAP)
  for (const q of bankQuestionsFresh()) if (!map.has(q.question_id)) map.set(q.question_id, q)
  return map
}

export function questionsByTopic(topic: string): Question[] {
  return allQuestions().filter((q) => q.topic === topic)
}

export function bankInfo(): BankStatus {
  return bankStatus()
}
