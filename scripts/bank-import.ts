#!/usr/bin/env node
/**
 * 题库导入 CLI（走管理接口，不在本地直接改文件）。
 *
 * 用法：
 *   npx tsx scripts/bank-import.ts stats
 *   npx tsx scripts/bank-import.ts preview --file assets/bank/questions.json [--mode update]
 *   npx tsx scripts/bank-import.ts commit  --job imp_20261206_001 --mode update
 *   npx tsx scripts/bank-import.ts status  --job imp_20261206_001
 *   npx tsx scripts/bank-import.ts rollback --job imp_20261206_001
 *
 * 依赖 .env 的 ADMIN_TOKEN / PORT / BASE_PATH（token 只从环境读取，不接受命令行明文，
 * 避免出现在 shell 历史与进程列表里）。
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'

dotenv.config({ path: path.resolve(process.cwd(), '.env') })

const args = process.argv.slice(2)
const cmd = args[0]
function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const has = (name: string) => args.includes(`--${name}`)

const port = process.env.PORT || '8790'
const basePath = (process.env.BASE_PATH || '/').replace(/\/+$/, '')
const prefix = (process.env.ADMIN_API_PREFIX || '/api/admin').replace(/\/+$/, '')
const root = `http://127.0.0.1:${port}${basePath === '/' ? '' : basePath}${prefix}`
const token = process.env.ADMIN_TOKEN

if (!token) {
  console.error('缺少 ADMIN_TOKEN：请在 .env 配置后再运行')
  process.exit(1)
}

async function call(pathname: string, init?: RequestInit) {
  const res = await fetch(root + pathname, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(init?.headers ?? {}) },
  })
  const text = await res.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    /* 非 JSON */
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`) as Error & { body?: unknown }
    err.body = body
    throw err
  }
  return body as any
}

function print(obj: unknown) {
  console.log(JSON.stringify(obj, null, 2))
}

async function main() {
  if (!cmd || cmd === 'help') {
    console.log('用法: stats | preview --file <json> [--mode update] | commit --job <id> --mode <m> | status --job <id> | rollback --job <id>')
    return
  }

  if (cmd === 'stats') {
    print(await call('/bank/stats'))
    return
  }

  if (cmd === 'preview') {
    const file = flag('file')
    if (!file) throw new Error('preview 需要 --file <json>')
    const buf = fs.readFileSync(path.resolve(file))
    const form = new FormData()
    form.append('file', new Blob([buf], { type: 'application/json' }), path.basename(file))
    if (flag('mode')) form.append('mode', String(flag('mode')))
    if (has('strict')) form.append('strict', 'true')
    const r = await call('/bank/import/preview', { method: 'POST', body: form })
    console.log(
      `job=${r.job_id} total=${r.total} valid=${r.valid} E=${r.errors.length} W=${r.warnings.length} ` +
        `preview=${JSON.stringify(r.preview)}`,
    )
    if (r.errors.length) {
      console.log('前 10 条错误：')
      for (const e of r.errors.slice(0, 10)) console.log(`  ${e.code} ${e.question_id ?? '-'} ${e.field ?? ''} ${e.message}`)
    }
    if (r.warning_counts && Object.keys(r.warning_counts).length) console.log('警告汇总：', JSON.stringify(r.warning_counts))
    if (!r.errors.length) console.log(`后续: commit --job ${r.job_id} --mode ${flag('mode') ?? 'update'}`)
    return
  }

  if (cmd === 'commit') {
    const job = flag('job')
    const mode = flag('mode') ?? 'update'
    if (!job) throw new Error('commit 需要 --job <id>')
    const r = await call('/bank/import/commit', {
      method: 'POST',
      body: JSON.stringify({ job_id: job, mode, confirm: true }),
    })
    print(r)
    const st = await call(`/bank/import/${job}`)
    print({ status: st.status, counts: st.counts, backup_file: st.backup_file, finished_at: st.finished_at })
    return
  }

  if (cmd === 'status') {
    const job = flag('job')
    if (!job) throw new Error('status 需要 --job <id>')
    print(await call(`/bank/import/${job}`))
    return
  }

  if (cmd === 'rollback') {
    const job = flag('job')
    if (!job) throw new Error('rollback 需要 --job <id>')
    const r = await call(`/bank/import/${job}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    })
    print(r)
    return
  }

  throw new Error(`未知命令 ${cmd}`)
}

main().catch((e: any) => {
  console.error(e.message, e.body ? JSON.stringify(e.body, null, 2) : '')
  process.exit(1)
})
