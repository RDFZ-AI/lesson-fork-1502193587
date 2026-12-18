/**
 * BUG-04 幂等回归：需要把复习计划改成“已到期”，因此自己拉起/重启一个隔离实例。
 * 用法：pnpm exec tsx scripts/qa-review.ts
 */

// 宿主模式下无自建登录（/api/auth/login → 410），本用例前提不存在，自动跳过
const { skipInHostMode } = await import('./lib/host-mode')
if (await skipInHostMode('qa-review.ts')) process.exit(0)

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const PORT = Number(process.env.QA_PORT ?? 8792)
const DATA_DIR = process.env.QA_DATA ?? '.qa/review'
const BASE = `http://127.0.0.1:${PORT}`
let token = ''
let failed = 0

function check(name: string, ok: boolean, note = '') {
  if (!ok) failed++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${note ? ' · ' + note : ''}`)
}

async function j(p: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json')
  const res = await fetch(`${BASE}/api${p}`, { ...init, headers })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: res.status, data }
}

async function waitHealth(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`)
      if (r.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

function startServer(): ChildProcess {
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'apps/server/src/index.ts'], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR, PROVIDER_MODE: 'mock', HOST: '127.0.0.1' },
    stdio: 'ignore',
    detached: false,
  })
  return child
}

async function stopServer(child: ChildProcess) {
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.kill('SIGTERM')
    setTimeout(() => {
      if (!child.killed) child.kill('SIGKILL')
      resolve()
    }, 5000)
  })
}

async function poll(taskId: string) {
  for (let i = 0; i < 200; i++) {
    const { data } = await j(`/tasks/${taskId}`)
    if (data?.status === 'succeeded' || data?.status === 'failed') return data
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('poll timeout')
}

async function createGrading() {
  const login = await j('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'demo1234' }),
  })
  token = login.data.access_token

  const buf = fs.readFileSync(path.join('apps/server/public/samples/s5-log-eval.png'))
  const form = new FormData()
  form.append('sample_id', 's5')
  form.append('phash', 'idem' + Date.now().toString(16).slice(-8))
  form.append('file', new Blob([buf], { type: 'image/png' }), 's5.png')
  const up = await j('/uploads', { method: 'POST', body: form })
  const t = await j('/recognize', { method: 'POST', body: JSON.stringify({ image_id: up.data.image_id }) })
  const done = await poll(t.data.task_id)
  if (done.status !== 'succeeded') throw new Error('识别失败')
  const rec = await j(`/recognitions/${t.data.task_id}`)
  const steps = rec.data.channel_vision.steps.map((s: any, i: number) => ({
    idx: i + 1,
    text: s.text,
    latex: s.latex,
    included: true,
  }))
  const conflicts = rec.data.diff.filter((d: any) => d.status === 'conflict').map((d: any) => d.step)
  const cfm = await j('/solutions/confirm', {
    method: 'POST',
    body: JSON.stringify({
      task_id: t.data.task_id,
      steps,
      student_note: 'qa-review',
      edits: [],
      resolved_conflicts: conflicts,
    }),
  })
  const g = await j('/grade', { method: 'POST', body: JSON.stringify({ confirm_id: cfm.data.confirm_id }) })
  const gd = await poll(g.data.task_id)
  if (gd.status !== 'succeeded') throw new Error('批改失败')
  return { taskId: g.data.task_id as string, confirmId: cfm.data.confirm_id as string }
}

async function main() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
  let child = startServer()
  if (!(await waitHealth())) throw new Error('服务未启动')
  const { taskId, confirmId } = await createGrading()
  console.log(`✓ 已生成待复习题 ${taskId}`)

  // 把到期时间改到过去（直接改 JSON，然后重启服务加载）
  await stopServer(child)
  const file = path.join(DATA_DIR, 'db.json')
  const db = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!db.gradings?.some((g: any) => g.task_id === taskId)) {
    throw new Error('重启后批改记录不在 db.json 中：落盘未完成')
  }
  const past = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  for (const s of db.review_schedules) s.due_at = past
  fs.writeFileSync(file, JSON.stringify(db))

  child = startServer()
  if (!(await waitHealth())) throw new Error('重启失败')

  // 重新登录（token 版本随进程重启仍在文件里，可直接复用）
  const login = await j('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'demo1234' }),
  })
  token = login.data.access_token

  const today = await j('/review/today')
  check('到期后出现在今日复习', today.data.total === 1, String(today.data.total))

  const first = await j(`/review/${taskId}/submit`, {
    method: 'POST',
    body: JSON.stringify({ confirm_id: confirmId }),
  })
  check('到期后提交成功（200）', first.status === 200, `实际 ${first.status} ${first.data?.error?.code ?? ''}`)

  const second = await j(`/review/${taskId}/submit`, {
    method: 'POST',
    body: JSON.stringify({ confirm_id: confirmId }),
  })
  check('同一确认重复提交返回上次结果', second.status === 200 && second.data?.meta?.idempotent === true)
  check('重复提交不推进 stage', second.data?.stage === first.data?.stage, `${first.data?.stage} → ${second.data?.stage}`)

  const detail = await j(`/review/${taskId}`)
  check('只产生 1 条 attempt', (detail.data?.attempts ?? []).length === 1, String(detail.data?.attempts?.length))

  await stopServer(child)
  console.log(failed === 0 ? '\n✓ 幂等与到期校验全部通过' : `\n✗ ${failed} 条失败`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch(async (e) => {
  console.error('脚本异常：', e)
  process.exit(2)
})
