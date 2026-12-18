/**
 * 题库（宿主上下文）验收 —— P1 完成后版本。
 *
 * 验证：
 *   1. 题库数据文件加载成功（937 题 + 8 道内置演示题）
 *   2. /api/meta 的统计与数据源状态
 *   3. 列表接口的 topic 过滤与分页
 *   4. /api/bank/status 可用
 *
 * 运行：pnpm run test:bank:host
 */
import { asStudent } from './lib/host-context'

let pass = 0
let fail = 0

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass++
    console.log('  ✓', name)
  } else {
    fail++
    console.log('  ✗', name, detail)
  }
}

interface Meta {
  bank?: {
    math_questions?: number
    demo_questions?: number
    exponential?: number
    logarithm?: number
    source?: { file?: string; ok?: boolean; count?: number }
  }
}
interface QuestionList {
  total?: number
  limit?: number
  offset?: number
  items?: { question_id: string; topic: string }[]
  topics?: Record<string, number>
}

async function main() {
  const result = await asStudent(
    { studentId: 'st_p1_bank', schoolId: 'sch_p1', name: 'P1 题库自检' },
    async (inject) => {
      const meta = await inject<Meta>('GET', '/api/meta')
      const page = await inject<QuestionList>('GET', '/api/bank/questions?limit=5')
      const filtered = await inject<QuestionList>('GET', '/api/bank/questions?limit=3&topic=exponential')
      const status = await inject<{ count?: number; ok?: boolean; file?: string }>('GET', '/api/bank/status')
      return { meta, page, filtered, status }
    },
  )

  console.log('== 题库加载 ==')
  const bank = result.meta.data?.bank
  check('/api/meta 返回 200', result.meta.status === 200, `实际 ${result.meta.status}`)
  check('数据文件加载成功', bank?.source?.ok === true, JSON.stringify(bank?.source ?? null))
  check('题库题数 >= 900', (bank?.source?.count ?? 0) >= 900, `实际 ${bank?.source?.count}`)
  check('内置演示题 8 道', bank?.demo_questions === 8, `实际 ${bank?.demo_questions}`)
  check(
    '专题分布可读',
    (bank?.exponential ?? 0) > 0 && (bank?.logarithm ?? 0) > 0,
    `指数 ${bank?.exponential} / 对数 ${bank?.logarithm}`,
  )

  console.log('\n== 列表接口 ==')
  check('/api/bank/questions 返回 200', result.page.status === 200, `实际 ${result.page.status}`)
  check('limit=5 生效', result.page.data?.items?.length === 5, `实际 ${result.page.data?.items?.length}`)
  check(
    'total 与题库规模一致',
    (result.page.data?.total ?? 0) >= 900,
    `实际 ${result.page.data?.total}`,
  )
  check(
    'topic 过滤生效',
    (result.filtered.data?.items ?? []).every((q) => q.topic === 'exponential'),
    `返回 ${result.filtered.data?.items?.length} 条`,
  )
  check(
    '列表带专题分布',
    Object.keys(result.filtered.data?.topics ?? {}).length > 0,
    JSON.stringify(result.filtered.data?.topics ?? null).slice(0, 100),
  )

  console.log('\n== 状态接口 ==')
  check('/api/bank/status 返回 200', result.status.status === 200, `实际 ${result.status.status}`)
  check('状态里带题数', (result.status.data?.count ?? 0) >= 900, `实际 ${result.status.data?.count}`)

  console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
  if (fail) process.exit(1)
}

await main()
