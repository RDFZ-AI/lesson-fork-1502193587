/**
 * 题库导入验收（宿主版，用 inject 走后台接口，不依赖真实服务与登录）。
 *
 * 覆盖：预检 → 提交 → 数量变化 → 回滚 → 权限。
 * 全部在隔离目录 `.qa/bank-import/` 内进行，**不碰** assets/bank/questions.json。
 *
 * 运行：pnpm run test:bank:import
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const DIR = path.resolve(ROOT, '.qa', 'bank-import')
const BANK = path.join(DIR, 'questions.json')
const SRC = path.resolve(ROOT, 'assets', 'bank', 'questions.json')
const INBOX = path.join(DIR, 'inbox')
const SAMPLE = path.join(INBOX, 'sample.json')
const TOKEN = 'test-admin-token'

// env.ts 在模块加载时求值，必须先设环境变量再 import 业务代码
fs.rmSync(DIR, { recursive: true, force: true })
fs.mkdirSync(INBOX, { recursive: true })
if (!fs.existsSync(SRC)) {
  console.error('缺少源题库：assets/bank/questions.json（先执行 P1 数据落地）')
  process.exit(1)
}
fs.copyFileSync(SRC, BANK)

process.env.BANK_FILE = BANK
process.env.BANK_JOB_DIR = path.join(DIR, 'jobs')
process.env.BANK_BACKUP_DIR = path.join(DIR, 'backups')
process.env.BANK_IMPORT_DIR = INBOX
process.env.ADMIN_TOKEN = TOKEN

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

/** 用一道已有题做模板，造「1 道新题 + 1 道重复题」 */
function makeSample() {
  const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'))
  const items: any[] = raw.items ?? raw
  const base = items[0]
  const fresh = { ...base, question_id: 'M-EXP-901', stem: 'P1 导入测试题（可回滚）', stem_plain: 'P1 导入测试题（可回滚）' }
  const dup = { ...base }
  fs.writeFileSync(SAMPLE, JSON.stringify({ items: [fresh, dup] }, null, 2))
  return { freshId: 'M-P1-TEST-001' }
}

async function main() {
  makeSample()
  const { asStudent } = await import('./lib/host-context')
  const auth = { authorization: `Bearer ${TOKEN}` }

  const out = await asStudent({ studentId: 'st_p1_import', schoolId: 'sch_p1' }, async (inject) => {
    const before = await inject<{ bank: { count: number } }>('GET', '/api/admin/bank/stats', undefined, { headers: auth })
    const denied = await inject('GET', '/api/admin/bank/stats')
    const preview = await inject<any>('POST', '/api/admin/bank/import/preview', { path: SAMPLE, mode: 'skip' }, { headers: auth })
    const commit = await inject<any>(
      'POST',
      '/api/admin/bank/import/commit',
      { job_id: preview.data?.job_id, mode: 'skip', confirm: true },
      { headers: auth },
    )
    const after = await inject<{ total: number }>('GET', '/api/bank/questions?limit=1')
    const rollback = await inject<any>(
      'POST',
      `/api/admin/bank/import/${preview.data?.job_id}/rollback`,
      { confirm: true },
      { headers: auth },
    )
    const restored = await inject<{ bank: { count: number } }>('GET', '/api/admin/bank/stats', undefined, { headers: auth })
    return { before, denied, preview, commit, after, rollback, restored }
  })

  console.log('== 权限 ==')
  check('无令牌访问后台被拒', out.denied.status === 401 || out.denied.status === 403, `实际 ${out.denied.status}`)

  console.log('\n== 预检 ==')
  const p = out.preview.data
  check('stats 可读', out.before.status === 200, `实际 ${out.before.status}`)
  check('preview 返回 200', out.preview.status === 200, `实际 ${out.preview.status}`)
  check('预检无错误', p?.ok === true, JSON.stringify(p?.errors ?? null).slice(0, 160))
  check(
    '重复题被跳过而非重复插入',
    (p?.preview?.insert ?? 0) === 1 && (p?.preview?.skip ?? 0) + (p?.preview?.unchanged ?? 0) >= 1,
    JSON.stringify(p?.preview ?? null),
  )

  console.log('\n== 提交 ==')
  check('commit 返回 200', out.commit.status === 200, `实际 ${out.commit.status}`)
  check(
    '题库数量 +1',
    (out.after.data?.total ?? 0) === (out.before.data?.bank?.count ?? 0) + 1,
    `before=${out.before.data?.bank?.count} after=${out.after.data?.total}`,
  )

  console.log('\n== 回滚 ==')
  check('rollback 返回 200', out.rollback.status === 200, `实际 ${out.rollback.status}`)
  check(
    '回滚后数量恢复',
    (out.restored.data?.bank?.count ?? -1) === (out.before.data?.bank?.count ?? -2),
    `恢复后=${out.restored.data?.bank?.count} 原=${out.before.data?.bank?.count}`,
  )

  console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
  if (fail) process.exit(1)
}

await main()
