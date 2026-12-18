/**
 * 验收 §10 #7「定位」：用题库满载后的相似度打分，验证新题仍能被指回自己。
 * 做法与 locate/service.ts 一致（similarity(stemText, stem_plain) 全量排序、阈值 0.62），
 * 只是把「识别结果」换成题干原文的前 80%，不依赖模型与确认流程。
 *
 * 用法：npx tsx scripts/qa-locate.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { allQuestions } from '../apps/server/src/bank/questions'
import { similarity } from '../apps/server/src/lib/similarity'

const HIT_THRESHOLD = 0.62
const bank = allQuestions()

const wanted = ['M-TRG-001', 'M-EXP-027', 'M-SLD-003', 'M-DEMO-001']
const existing = new Set(bank.map((q) => q.question_id))
const targets = wanted.filter((id) => existing.has(id))

const rows = targets.map((id) => {
  const q = bank.find((x) => x.question_id === id)!
  const probe = q.stem_plain.slice(0, Math.max(20, Math.ceil(q.stem_plain.length * 0.8)))
  const ranked = bank
    .map((c) => ({ id: c.question_id, score: Number(similarity(probe, c.stem_plain).toFixed(3)) }))
    .sort((a, b) => b.score - a.score)
  const top = ranked[0]
  return {
    target: id,
    probe_chars: probe.length,
    top1: top.id,
    score: top.score,
    hit: top.id === id && top.score >= HIT_THRESHOLD,
    runner_up: ranked[1],
  }
})

const report = {
  bank_size: bank.length,
  threshold: HIT_THRESHOLD,
  passed: rows.every((r) => r.hit),
  rows,
}
fs.writeFileSync(path.resolve('data/bank/qa-locate.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
