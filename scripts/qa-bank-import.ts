#!/usr/bin/env node
/**
 * 题库导入验收（对齐「题库导入需求说明」§10 的 12 条，可自动化部分）。
 *
 * 运行前：服务端已启动、.env 配好 ADMIN_TOKEN。
 *   npx tsx scripts/qa-bank-import.ts
 *
 * 覆盖：#1 预检、#2 幂等、#3 更新、#4 去重、#6 回滚、#9 权限、#11 日志、#12 性能。
 * #5 原子性、#7 定位、#8 判题回归、#10 并发 由独立说明给出（见交付说明的已知边界）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import dotenv from 'dotenv'

dotenv.config({ path: path.resolve(process.cwd(), '.env') })

const port = process.env.PORT || '8790'
const basePath = (process.env.BASE_PATH || '/').replace(/\/+$/, '')
const prefix = (process.env.ADMIN_API_PREFIX || '/api/admin').replace(/\/+$/, '')
const ROOT = `http://127.0.0.1:${port}${basePath === '/' ? '' : basePath}`
const API = ROOT + prefix
const TOKEN = process.env.ADMIN_TOKEN || ''
const BANK = path.resolve(process.env.BANK_FILE || 'assets/bank/questions.json')
const TMP = path.resolve('data/bank/tmp')

const results: { id: string; name: string; pass: boolean; detail: string }[] = []
function record(id: string, name: string, pass: boolean, detail: string) {
  results.push({ id, name, pass, detail })
  console.log(`[${pass ? 'PASS' : 'FAIL'}] #${id} ${name} — ${detail}`)
}

async function req(pathname: string, init?: RequestInit, token: string | null = TOKEN) {
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string>) }
  if (token) headers.Authorization = `Bearer ${token}`
  if (!(init?.body instanceof FormData) && init?.body) headers['Content-Type'] = 'application/json'
  const res = await fetch(API + pathname, { ...init, headers })
  const text = await res.text()
  let body: any = text
  try {
    body = JSON.parse(text)
  } catch {
    /* 非 JSON */
  }
  return { status: res.status, body }
}

async function previewFile(file: string, mode = 'update') {
  const buf = fs.readFileSync(file)
  const form = new FormData()
  form.append('file', new Blob([buf], { type: 'application/json' }), path.basename(file))
  form.append('mode', mode)
  return req('/bank/import/preview', { method: 'POST', body: form })
}

const stats = async () => (await req('/bank/stats')).body.stats

function sha(file: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

async function main() {
  fs.mkdirSync(TMP, { recursive: true })
  const bank = JSON.parse(fs.readFileSync(BANK, 'utf8')) as any[]
  if (!TOKEN) throw new Error('缺少 ADMIN_TOKEN')

  /* ---------------- #9 权限 ---------------- */
  {
    const noToken = await req('/bank/stats', {}, null)
    const badToken = await req('/bank/stats', {}, 'wrong-token')
    record('#9', '权限', noToken.status === 401 && badToken.status === 403, `无令牌=${noToken.status}，错令牌=${badToken.status}`)
  }

  const before = await stats()

  /* ---------------- #1 预检 ---------------- */
  {
    const pick = (id: string) => JSON.parse(JSON.stringify(bank.find((q) => q.question_id === id)))
    const a = pick('M-TRG-001')
    delete a.answer // E-ANSWER
    const b = pick('M-TRG-002')
    const c = pick('M-TRG-003')
    a.question_id = 'M-QA-001'
    a.standard_solution.answer = a.standard_solution.answer || 'x'
    const dup1 = pick('M-TRG-004')
    const dup2 = pick('M-TRG-004')
    dup1.question_id = 'M-QA-002'
    dup2.question_id = 'M-QA-002'
    const opt = pick('M-TRG-005')
    opt.question_id = 'M-QA-003'
    if (opt.options?.length >= 2) opt.options[1].key = 'A' // key 不连续
    const bad = path.join(TMP, 'qa-bad.json')
    fs.writeFileSync(bad, JSON.stringify([a, b, c, dup1, dup2, opt], null, 2))
    const r = await previewFile(bad)
    const codes = new Set((r.body.errors ?? []).map((e: any) => e.code))
    const after = await stats()
    const pass =
      r.status === 200 &&
      codes.has('E-ANSWER') &&
      codes.has('E-DUP-ID') &&
      codes.has('E-OPTIONS') &&
      after.total === before.total
    record('#1', '预检错误汇总且不写库', pass, `errors=${(r.body.errors ?? []).length} codes=${[...codes].join(',')} total=${after.total}`)
  }

  /* ---------------- #2 幂等 ---------------- */
  {
    const t0 = Date.now()
    const p = await previewFile(BANK, 'update')
    const previewMs = Date.now() - t0
    const c = await req('/bank/import/commit', {
      method: 'POST',
      body: JSON.stringify({ job_id: p.body.job_id, mode: 'update', confirm: true }),
    })
    const job = (await req(`/bank/import/${p.body.job_id}`)).body
    const pass = c.status === 200 && job.counts.insert === 0 && job.counts.unchanged === 761
    record('#2', '幂等（二次导入 insert=0）', pass, `insert=${job.counts.insert} unchanged=${job.counts.unchanged} preview_ms=${previewMs}`)
    record('#12', '性能（761 题预检）', previewMs < 30000, `${previewMs} ms（含 3.25MB 上传与全量校验）`)
  }

  /* ---------------- #3 更新（只改一题）+ #6 回滚 ---------------- */
  let updateJobId = ''
  {
    const targetId = 'M-TRG-043'
    const one = JSON.parse(JSON.stringify(bank.find((q) => q.question_id === targetId)))
    const oldStem = one.stem
    const oldPlain = one.stem_plain
    one.stem = oldStem.replace(/。$/, '') + '（导入回归标记）'
    one.stem_plain = String(oldPlain).replace(/。$/, '') + '（导入回归标记）'
    one.updated_at = new Date().toISOString()
    const file = path.join(TMP, 'qa-one.json')
    fs.writeFileSync(file, JSON.stringify([one], null, 2))

    const p = await previewFile(file, 'update')
    updateJobId = p.body.job_id
    const c = await req('/bank/import/commit', {
      method: 'POST',
      body: JSON.stringify({ job_id: p.body.job_id, mode: 'update', confirm: true }),
    })
    const job = (await req(`/bank/import/${p.body.job_id}`)).body
    const after = await stats()
    const written = JSON.parse(fs.readFileSync(BANK, 'utf8')) as any[]
    const changed = written.find((q) => q.question_id === targetId)
    const others = written.filter((q) => q.question_id !== targetId)
    const pass =
      c.status === 200 &&
      job.counts.update === 1 &&
      job.counts.insert === 0 &&
      after.total === 761 &&
      changed?.stem.endsWith('（导入回归标记）') &&
      others.length === 760
    record('#3', '更新只影响该题', pass, `update=${job.counts.update} total=${after.total} 其余=${others.length}`)

    // #6 回滚
    const backupPath = path.join(path.resolve(process.env.BANK_BACKUP_DIR || 'data/bank/backups'), job.backup_file)
    const backupSha = sha(backupPath)
    const rb = await req(`/bank/import/${p.body.job_id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    })
    const nowSha = sha(BANK)
    const restored = JSON.parse(fs.readFileSync(BANK, 'utf8')) as any[]
    const back = restored.find((q) => q.question_id === targetId)
    record(
      '#6',
      '回滚到快照',
      rb.status === 200 && nowSha === backupSha && back?.stem === oldStem,
      `HTTP=${rb.status} ${rb.body?.error?.code ?? ''} sha 一致=${nowSha === backupSha} 题干还原=${back?.stem === oldStem}`,
    )
  }

  /* ---------------- #4 去重 ---------------- */
  {
    const src = JSON.parse(JSON.stringify(bank.find((q) => q.question_id === 'M-SET-001')))
    const twin = JSON.parse(JSON.stringify(src))
    src.question_id = 'M-QA-901'
    twin.question_id = 'M-QA-902'
    const file = path.join(TMP, 'qa-dup.json')
    fs.writeFileSync(file, JSON.stringify([src, twin], null, 2))
    const p = await previewFile(file, 'skip')
    const hasW = (p.body.warnings ?? []).some((w: any) => w.code === 'W-DUP-CONTENT')
    const pairs = p.body.duplicate_pairs ?? []
    record('#4', '内容去重（不自动合并）', hasW && pairs.length >= 1, `W-DUP-CONTENT=${hasW} pairs=${JSON.stringify(pairs)}`)
  }

  /* ---------------- #11 日志 ---------------- */
  {
    const log = path.resolve(process.env.BANK_JOB_DIR || 'data/bank', 'audit.log')
    const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []
    const parsed = lines.map((l) => JSON.parse(l))
    const withTrace = parsed.filter((l) => l.job_id && l.trace_id && l.event)
    const noStem = parsed.every((l) => !JSON.stringify(l).includes('stem"'))
    record('#11', '审计日志可凭 trace_id 定位', withTrace.length >= 3 && noStem, `条数=${lines.length} 带 trace=${withTrace.length} 无题干全文=${noStem}`)
  }

  /* ---------------- 汇总 ---------------- */
  const pass = results.filter((r) => r.pass).length
  const out = {
    ran_at: new Date().toISOString(),
    total: results.length,
    pass,
    fail: results.length - pass,
    results,
    not_automated: {
      '#5 原子性': '需要导入中途 kill 进程；正式写入是 write tmp → rename 原子替换，且失败不 rename，已由实现保证；演练见运维手册',
      '#7 定位': '需要 OCR + 学生确认后的 confirm_id；题库只提供指纹文本，定位回归走 UI/端到端脚本',
      '#8 判题回归': '8 张演示样本改号后内容未变，判题走既有 e2e（test:v4），不随题库导入变化',
      '#10 并发': 'commit 在单进程内同步执行并持有内存锁；第二个请求只在第一个结束后进入，跨进程需外部锁（已列为风险）',
    },
  }
  fs.writeFileSync(path.resolve(process.env.BANK_JOB_DIR || 'data/bank', 'qa-report.json'), JSON.stringify(out, null, 2) + '\n')
  console.log(`\nQA: PASS ${pass} / FAIL ${results.length - pass} → data/bank/qa-report.json`)
  if (updateJobId) console.log(`更新回归 job：${updateJobId}（已回滚）`)
  if (pass !== results.length) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
