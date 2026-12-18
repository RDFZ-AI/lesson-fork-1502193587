/**
 * BUG-06 存储写入基准：5000 条批改记录下测备注写入与合并落盘。
 * 用法：DATA_DIR=.qa/bench pnpm exec tsx scripts/bench-store.ts
 */
import fs from 'node:fs'
import { repo } from '../apps/server/src/store/db'

const N = 5000
const now = new Date().toISOString()

function seed() {
  for (let i = 0; i < N; i++) {
    repo.insertGrading(
      {
        task_id: `g_bench_${i}`,
        confirm_id: `cfm_bench_${i}`,
        owner_id: 'u_demo',
        created_at: now,
        derivation: [],
        result: {
          task_id: `g_bench_${i}`,
          node_judgement: [{ node_id: 'n1', verdict: 'wrong', evidence: 'x' }],
          overall: 'wrong',
          error_localization: {
            primary_label: '概念误用',
            first_error_step: 1,
            reason: '这是用来撑大 JSON 体积的占位说明文字，重复若干次以保证单条记录接近真实批改结果的体积。'.repeat(3),
            confidence: 0.8,
          },
          secondary_errors: [],
          answer_latex: 'b>a>c',
          method: '换元法：先比较指数，再用单调性串联结论。'.repeat(2),
          skeleton: [
            { idx: 1, goal: '比较 a 与 b', formula: '2^{0.3}<2^{0.5}', depends_on: [] },
            { idx: 2, goal: '比较 c 与 1', formula: '0.5^{0.3}<1', depends_on: [] },
            { idx: 3, goal: '串联', formula: 'b>a>c', depends_on: ['n1', 'n2'] },
          ],
          full_derivation_locked: true,
          provenance: { question_id: 'M-EXP-001', source_type: 'bank', notice: null },
          meta: { model_trace: [], low_confidence: false },
        } as any,
      },
      '比较 2^{0.3}、0.5^{0.3}、log_2 3 的大小',
    )
  }
}

function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]
}

async function main() {
  if (!fs.existsSync(`${process.env.DATA_DIR}/db.json`)) seed()
  await repo.settle()
  const size = fs.statSync(`${process.env.DATA_DIR}/db.json`).size
  console.log(`数据：${N} 条批改，db.json ${(size / 1024 / 1024).toFixed(1)}MB`)

  // 单次备注写入（接口路径：追加日志后立即返回）
  const single: number[] = []
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now()
    repo.upsertNote(`g_bench_${i}`, 'u_demo', `note-${i}`)
    single.push(performance.now() - t0)
  }
  console.log(`单次备注写入（接口路径）P95 ${p95(single).toFixed(2)}ms / max ${Math.max(...single).toFixed(2)}ms`)

  // 整库快照耗时（后台合并，不阻塞接口）
  const snap: number[] = []
  for (let i = 0; i < 3; i++) {
    const t1 = performance.now()
    await repo.settle()
    snap.push(performance.now() - t1)
  }
  console.log(`整库快照（后台）平均 ${(snap.reduce((a, b) => a + b, 0) / snap.length).toFixed(0)}ms`)

  // 20 并发写：合并成一次落盘
  const t0 = performance.now()
  await Promise.all(
    Array.from({ length: 20 }, async (_, i) => {
      repo.upsertNote(`g_bench_${100 + i}`, 'u_demo', `burst-${i}`)
    }),
  )
  await repo.settle()
  const burst = performance.now() - t0
  console.log(`20 并发写总耗时 ${burst.toFixed(1)}ms`)

  // 事件循环延迟（写盘期间）
  let maxLag = 0
  let last = performance.now()
  const timer = setInterval(() => {
    const now2 = performance.now()
    maxLag = Math.max(maxLag, now2 - last - 20)
    last = now2
  }, 20)
  repo.upsertNote('g_bench_200', 'u_demo', 'lag-probe')
  await repo.settle()
  await new Promise((r) => setTimeout(r, 60))
  clearInterval(timer)
  console.log(`写盘期间事件循环最大延迟 ${maxLag.toFixed(1)}ms`)

  repo.close()
  console.log(`\n结论：单次 P95 ${p95(single).toFixed(1)}ms，20 并发 ${burst.toFixed(1)}ms，事件循环延迟 ${maxLag.toFixed(1)}ms`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
