/**
 * ①→⑥ 全流程回归：8 张样本逐条走完 拍照→识别→确认→定位→批改→费曼两轮。
 * 演示模式下费曼评分为中性占位，结论可能是"低置信"，这里只断言流程闭合与状态机正确。
 * 用法：BASE=http://127.0.0.1:8790 pnpm exec tsx scripts/qa-full-loop.ts
 */

// 宿主模式下无自建登录（/api/auth/login → 410），本用例前提不存在，自动跳过
const { skipInHostMode } = await import('./lib/host-mode')
if (await skipInHostMode('qa-full-loop.ts')) process.exit(0)

import fs from 'node:fs/promises'
import crypto from 'node:crypto'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8790'
const FILES = [
  's1-exp-compare.png',
  's2-exp-equation.png',
  's3-exp-anchor.png',
  's4-exp-range.png',
  's5-log-eval.png',
  's6-log-domain.png',
  's7-log-express.png',
  's8-log-compare.png',
]

let token = ''
let failed = 0
function check(name: string, ok: boolean, note = '') {
  if (!ok) failed++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${note ? ' · ' + note : ''}`)
}

async function j(p: string, init: RequestInit = {}) {
  const h = new Headers(init.headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof FormData)) h.set('content-type', 'application/json')
  const r = await fetch(`${BASE}/api${p}`, { ...init, headers: h })
  const text = await r.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: r.status, data }
}

async function poll(taskId: string) {
  for (let i = 0; i < 240; i++) {
    const { data } = await j(`/tasks/${taskId}`)
    if (data?.status === 'succeeded' || data?.status === 'failed') return data
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('poll timeout')
}

async function one(file: string) {
  const sampleId = file.split('-')[0]
  console.log(`\n— ${file}`)
  const buf = await fs.readFile(`apps/server/public/samples/${file}`)
  const form = new FormData()
  form.append('sample_id', sampleId)
  form.append('phash', crypto.createHash('md5').update(buf).digest('hex').slice(0, 16))
  form.append('file', new Blob([buf], { type: 'image/png' }), file)
  const up = await j('/uploads', { method: 'POST', body: form })
  if (up.status !== 200) {
    check('上传', false, JSON.stringify(up.data))
    return
  }

  const t = await j('/recognize', { method: 'POST', body: JSON.stringify({ image_id: up.data.image_id }) })
  const done = await poll(t.data.task_id)
  check('② 识别成功', done.status === 'succeeded', done.error?.message ?? '')
  if (done.status !== 'succeeded') return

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
      student_note: 'full-loop',
      edits: [],
      resolved_conflicts: conflicts,
    }),
  })
  check('②b 确认成功', cfm.status === 200)
  if (cfm.status !== 200) return

  const g = await j('/grade', { method: 'POST', body: JSON.stringify({ confirm_id: cfm.data.confirm_id }) })
  const gd = await poll(g.data.task_id)
  check('④ 批改成功', gd.status === 'succeeded', gd.error?.message ?? '')
  if (gd.status !== 'succeeded') return

  const sched = await j(`/review/${g.data.task_id}`)
  check('⑤ 已进入复习计划', Boolean(sched.data?.schedule?.due_at), sched.data?.schedule?.due_at ?? '')

  const s1 = await j('/feynman/start', { method: 'POST', body: JSON.stringify({ grade_task_id: g.data.task_id }) })
  if (s1.status !== 200) {
    check('⑥ 开始费曼', false, JSON.stringify(s1.data))
    return
  }
  const sessionId = s1.data.session.session_id
  const roundsPlanned = s1.data.session.rounds_planned ?? 2
  for (let i = 0; i < roundsPlanned; i++) {
    const a = await j(`/feynman/${sessionId}/answer`, {
      method: 'POST',
      body: JSON.stringify({ answer: '因为底数大于1时函数递增，指数大的幂更大，所以这里左边小于右边。', input_mode: 'text' }),
    })
    if (a.status !== 200) {
      check(`⑥ 第 ${i + 1} 轮作答`, false, JSON.stringify(a.data))
      return
    }
  }
  const view = await j(`/feynman/${sessionId}`)
  check('⑥ 会话闭合', view.data?.finished === true, `rounds=${view.data?.rounds?.length}`)
  const state = await j('/ledger?limit=50')
  const row = (state.data.items ?? []).find((x: any) => x.grade_task_id === g.data.task_id)
  check('⑮ 台账有记录且带掌握态', Boolean(row?.mastery), row?.mastery ?? '')
}

async function main() {
  const login = await j('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'demo1234' }),
  })
  if (login.status !== 200) throw new Error('登录失败')
  token = login.data.access_token
  for (const f of FILES) await one(f)
  console.log(failed === 0 ? '\n✓ 8 条样本 ①→⑥ 全部闭合' : `\n✗ ${failed} 条断言失败`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(2)
})
