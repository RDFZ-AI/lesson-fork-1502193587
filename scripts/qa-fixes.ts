/**
 * 缺陷修复回归（对应《错题本V4-缺陷修复需求单》BUG-01…BUG-16）
 * 用法：先启动 mock 服务，再 `pnpm exec tsx scripts/qa-fixes.ts`
 * 注意：会写入测试账号的台账数据；请用独立的 DATA_DIR 启动服务。
 */

// 宿主模式下无自建登录（/api/auth/login → 410），本用例前提不存在，自动跳过
const { skipInHostMode } = await import('./lib/host-mode')
if (await skipInHostMode('qa-fixes.ts')) process.exit(0)

import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8790'
let token = ''
let failed = 0
const results: { id: string; name: string; ok: boolean; note?: string }[] = []

function check(id: string, name: string, ok: boolean, note = '') {
  results.push({ id, name, ok, note })
  if (!ok) failed++
  console.log(`  ${ok ? '✓' : '✗'} [${id}] ${name}${note ? ' · ' + note : ''}`)
}

async function j(p: string, init: RequestInit = {}, useToken = true) {
  const headers = new Headers(init.headers)
  if (useToken && token) headers.set('authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json')
  const res = await fetch(`${BASE}/api${p}`, { ...init, headers })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: res.status, data, headers: res.headers }
}

/** 在 PNG 里插入一个大的 tEXt 辅助块，做出接近 12MB 上限但仍可解码的图片 */
function crc32(buf: Buffer): number {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function padPng(src: Buffer, target: number): Buffer {
  const dataLen = Math.max(16, target - src.length - 16)
  const data = Buffer.alloc(dataLen, 0x41)
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const type = Buffer.from('tEXt')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])))
  const at = src.lastIndexOf(Buffer.from('IEND')) - 4
  return Buffer.concat([src.subarray(0, at), len, type, data, crc, src.subarray(at)])
}

async function poll(taskId: string) {
  for (let i = 0; i < 200; i++) {
    const { data } = await j(`/tasks/${taskId}`)
    if (data?.status === 'succeeded' || data?.status === 'failed') return data
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('poll timeout')
}

async function upload(file: string, sampleId?: string, mime = 'image/png') {
  const buf = await fs.readFile(path.join('apps/server/public/samples', file))
  const form = new FormData()
  if (sampleId) form.append('sample_id', sampleId)
  form.append('phash', crypto.createHash('md5').update(buf).digest('hex').slice(0, 16))
  form.append('file', new Blob([buf], { type: mime }), file)
  return j('/uploads', { method: 'POST', body: form })
}

async function runFlow(sampleId: string, file: string, mutate?: (steps: any[]) => any[]) {
  const up = await upload(file, sampleId)
  if (up.status !== 200) throw new Error(`上传失败 ${up.status} ${JSON.stringify(up.data)}`)
  const t = await j('/recognize', { method: 'POST', body: JSON.stringify({ image_id: up.data.image_id }) })
  const done = await poll(t.data.task_id)
  if (done.status !== 'succeeded') throw new Error(`识别失败 ${JSON.stringify(done.error)}`)
  const rec = await j(`/recognitions/${t.data.task_id}`)
  let steps = rec.data.channel_vision.steps.map((s: any, i: number) => ({
    idx: i + 1,
    text: s.text,
    latex: s.latex,
    included: true,
  }))
  if (mutate) steps = mutate(steps)
  const conflicts = rec.data.diff.filter((d: any) => d.status === 'conflict').map((d: any) => d.step)
  const cfm = await j('/solutions/confirm', {
    method: 'POST',
    body: JSON.stringify({
      task_id: t.data.task_id,
      steps,
      student_note: 'qa-fixes',
      edits: [],
      resolved_conflicts: conflicts,
    }),
  })
  if (cfm.status !== 200) throw new Error(`确认失败 ${cfm.status} ${JSON.stringify(cfm.data)}`)
  const g = await j('/grade', { method: 'POST', body: JSON.stringify({ confirm_id: cfm.data.confirm_id }) })
  const gd = await poll(g.data.task_id)
  if (gd.status !== 'succeeded') throw new Error(`批改失败 ${JSON.stringify(gd.error)}`)
  const grade = await j(`/gradings/${g.data.task_id}`)
  return { upload: up.data, recognition: rec.data, confirm: cfm.data, taskId: g.data.task_id, grade: grade.data }
}

async function main() {
  console.log('== 认证与令牌（BUG-09/10/11/21）==')
  const login = await j('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'demo1234' }),
  })
  check('BUG-21', '登录成功', login.status === 200)
  token = login.data.access_token
  let refreshToken = login.data.refresh_token

  const badPwd = await j('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'wrong-password' }),
  })
  check('BUG-21', '错误密码返回 401', badPwd.status === 401, `实际 ${badPwd.status}`)

  const qToken = await j('/ledger?token=' + encodeURIComponent(token), {}, false)
  check('BUG-09', 'query token 不再被接受（401）', qToken.status === 401, `实际 ${qToken.status}`)

  // refresh 轮换：旧 refresh 用后即失效
  const r1 = await j('/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) }, false)
  const oldRefreshReuse = await j(
    '/auth/refresh',
    { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) },
    false,
  )
  check('BUG-10', 'refresh 可轮换', r1.status === 200)
  check('BUG-10', '旧 refresh 轮换后失效（401）', oldRefreshReuse.status === 401, `实际 ${oldRefreshReuse.status}`)
  token = r1.data.access_token
  refreshToken = r1.data.refresh_token

  // 登出后旧 access / 旧 refresh 均失效
  const beforeLogout = token
  const out = await j('/auth/logout', { method: 'POST' })
  const afterLogout = await j('/ledger')
  const logoutRefresh = await j(
    '/auth/refresh',
    { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) },
    false,
  )
  check('BUG-10', '登出接口返回 200', out.status === 200)
  check('BUG-10', '登出后旧 access 401', afterLogout.status === 401, `实际 ${afterLogout.status}`)
  check('BUG-10', '登出后旧 refresh 401', logoutRefresh.status === 401, `实际 ${logoutRefresh.status}`)

  // 重新登录拿新令牌
  const relogin = await j('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'demo1234' }),
  })
  token = relogin.data.access_token

  // 登录限流：用独立邮箱，避免锁住演示账号
  const probeEmail = `qa-limit-${Date.now()}@cuoti.local`
  let lastStatus = 0
  let retryAfter = ''
  for (let i = 0; i < 7; i++) {
    const r = await j('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: probeEmail, password: 'bad-password' }),
    })
    lastStatus = r.status
    retryAfter = r.headers.get('retry-after') ?? ''
    if (r.status === 429) break
  }
  check('BUG-11', '连续错误登录触发 429', lastStatus === 429, `实际 ${lastStatus}`)
  check('BUG-11', '429 带 Retry-After', Boolean(retryAfter), `值 ${retryAfter || '空'}`)

  // 注册：已存在与不存在邮箱响应体一致
  const existsReg = await j(
    '/auth/register',
    { method: 'POST', body: JSON.stringify({ email: 'demo@cuoti.local', password: 'whatever1', display_name: 'x' }) },
    false,
  )
  const newReg = await j(
    '/auth/register',
    {
      method: 'POST',
      body: JSON.stringify({ email: `qa-new-${Date.now()}@cuoti.local`, password: 'whatever1', display_name: 'y' }),
    },
    false,
  )
  check(
    'BUG-11',
    '注册响应体不可区分',
    existsReg.status === newReg.status && JSON.stringify(existsReg.data) === JSON.stringify(newReg.data),
    `${existsReg.status}/${newReg.status}`,
  )

  console.log('\n== 上传与图片（BUG-07/08/09/19）==')
  const token2 = token

  // SVG 拒绝
  const svg = new FormData()
  svg.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' }), 'x.svg')
  const svgRes = await j('/uploads', { method: 'POST', body: svg })
  check('BUG-08', 'SVG 被拒绝（415）', svgRes.status === 415, `实际 ${svgRes.status}`)

  // 文本改名 png
  const fake = new FormData()
  fake.append('file', new Blob(['not an image at all'], { type: 'image/png' }), 'fake.png')
  const fakeRes = await j('/uploads', { method: 'POST', body: fake })
  check('BUG-08', '文本伪装图片被拒绝（400）', fakeRes.status === 400, `实际 ${fakeRes.status}`)

  // 14MB
  const big = new FormData()
  big.append('file', new Blob([new Uint8Array(14 * 1024 * 1024)], { type: 'image/png' }), 'big.png')
  const bigRes = await j('/uploads', { method: 'POST', body: big })
  check('BUG-07', '14MB 上传返回 413', bigRes.status === 413, `实际 ${bigRes.status}`)

  // 接近上限（约 11.5MB）的有效图片应正常入库
  const pngSrc = await fs.readFile('apps/server/public/samples/s5-log-eval.png')
  const padded = padPng(pngSrc, Math.round(11.5 * 1024 * 1024))
  const nearForm = new FormData()
  nearForm.append('file', new Blob([padded], { type: 'image/png' }), 'near.png')
  const nearRes = await j('/uploads', { method: 'POST', body: nearForm })
  check(
    'BUG-07',
    '接近上限的有效图片可上传',
    nearRes.status === 200 && nearRes.data?.bytes > 0,
    `${nearRes.status} / ${Math.round(padded.length / 1024)}KB -> ${nearRes.data?.bytes ?? '-'}B`,
  )

  // 正常上传：MIME 固定 JPEG + 签名地址
  const up1 = await upload('s1-exp-compare.png', 's1')
  check('BUG-08', '上传返回 image/jpeg', up1.data?.mime === 'image/jpeg', up1.data?.mime)
  check('BUG-19', '样本绑定经哈希校验', up1.data?.sample_bound === true || up1.data?.dedup_hit === true)

  const sign = await j(`/images/${up1.data.image_id}/sign`)
  const imgRes = await fetch(`${BASE}${sign.data.url}`)
  check('BUG-09', '签名图片地址可访问', imgRes.status === 200, String(imgRes.status))
  check('BUG-08', '回显 Content-Type 为 image/jpeg', imgRes.headers.get('content-type') === 'image/jpeg')
  check('BUG-08', '带 nosniff', imgRes.headers.get('x-content-type-options') === 'nosniff')

  const tampered = sign.data.url.replace(/sig=[^&]+/, 'sig=deadbeef')
  const tampRes = await fetch(`${BASE}${tampered}`)
  check('BUG-09', '篡改签名返回 403', tampRes.status === 403, String(tampRes.status))
  const expired = sign.data.url.replace(/exp=\d+/, 'exp=1')
  const expRes = await fetch(`${BASE}${expired}`)
  check('BUG-09', '过期签名返回 403', expRes.status === 403, String(expRes.status))

  token = token2

  console.log('\n== 判题与确认（BUG-01/03/04/05）==')
  // 原始手写（方向错）→ 必须 wrong
  const wrongRun = await runFlow('s1', 's1-exp-compare.png')
  const wl = wrongRun.grade.error_localization.primary_label
  check('BUG-01', 's1 方向错误 overall=wrong', wrongRun.grade.overall === 'wrong', wrongRun.grade.overall)
  check('BUG-01', 'first_error_step=1', wrongRun.grade.error_localization.first_error_step === 1, String(wrongRun.grade.error_localization.first_error_step))
  check('BUG-01', 'primary_label 合法', ['概念误用', '符号错误'].includes(wl), String(wl))

  // 同确认重复批改 → 同一 task_id
  const dup = await j('/grade', { method: 'POST', body: JSON.stringify({ confirm_id: wrongRun.confirm.confirm_id }) })
  check('BUG-05', '同一确认重复批改返回同一 task_id', dup.data?.task_id === wrongRun.taskId, `${dup.data?.task_id}`)

  // 跨题确认 → 409
  const wrong2 = await runFlow('s2', 's2-exp-equation.png')
  const cross = await j(`/review/${wrong2.taskId}/submit`, {
    method: 'POST',
    body: JSON.stringify({ confirm_id: wrongRun.confirm.confirm_id }),
  })
  check('BUG-03', '跨题确认提交被拒绝（409）', cross.status === 409, `实际 ${cross.status} ${cross.data?.error?.code ?? ''}`)

  // 未到期 → 409
  const notDue = await j(`/review/${wrongRun.taskId}/submit`, {
    method: 'POST',
    body: JSON.stringify({ confirm_id: wrongRun.confirm.confirm_id }),
  })
  check(
    'BUG-04',
    '未到期提交被拒绝（409 NOT_DUE）',
    notDue.status === 409 && notDue.data?.error?.code === 'NOT_DUE',
    `实际 ${notDue.status} ${notDue.data?.error?.code ?? ''}`,
  )

  console.log('\n== 台账（BUG-12/16）==')
  const led = await j('/ledger')
  check('BUG-12', '缺省返回全部（total_all ≥ total_filtered）', led.data.total_all >= led.data.total_filtered)
  check('BUG-12', '返回 total_all/total_filtered', typeof led.data.total_all === 'number' && typeof led.data.total_filtered === 'number')
  check('BUG-16', '默认分页 limit=20', (led.data.items ?? []).length <= 20)
  check('BUG-16', '返回 has_more 字段', typeof led.data.has_more === 'boolean')
  const page1 = await j('/ledger?limit=1&offset=0')
  const page2 = await j('/ledger?limit=1&offset=1')
  check('BUG-16', 'offset 分页生效', page1.data.items[0]?.grade_task_id !== page2.data.items[0]?.grade_task_id)
  check('BUG-16', 'limit=1 时 has_more=true', page1.data.has_more === true && page1.data.items.length === 1)

  console.log('\n== 404 / 学科校验（BUG-23）==')
  const missingIcon = await fetch(`${BASE}/not-exist-icon.png`)
  check('BUG-23', '缺失静态资源返回 404', missingIcon.status === 404, String(missingIcon.status))
  const badSubject = await j('/bank/graph?subject=chemistry')
  check('BUG-23', '非法学科返回 400', badSubject.status === 400, `实际 ${badSubject.status}`)

  console.log('\n== 掌握态规则（BUG-02）==')
  const { execFileSync } = await import('node:child_process')
  const tmp = '.qa/state-' + Date.now()
  try {
    const out = execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/qa-state.ts'], {
      env: { ...process.env, DATA_DIR: tmp, PROVIDER_MODE: 'mock' },
      encoding: 'utf8',
    })
    check('BUG-02', '掌握态三态与单轮会话规则', out.includes('全部通过'), '')
  } catch (e) {
    check('BUG-02', '掌握态三态与单轮会话规则', false, String(e).slice(0, 120))
  }

  console.log('\n================ 汇总 ================')
  const byBug = new Map<string, { ok: number; bad: number }>()
  for (const r of results) {
    const cur = byBug.get(r.id) ?? { ok: 0, bad: 0 }
    r.ok ? cur.ok++ : cur.bad++
    byBug.set(r.id, cur)
  }
  for (const [id, v] of [...byBug.entries()].sort()) {
    console.log(`${id}: ${v.bad === 0 ? '通过' : `未通过（${v.bad} 项失败）`}  ${v.ok}/${v.ok + v.bad}`)
  }
  console.log(failed === 0 ? `\n✓ 全部 ${results.length} 条断言通过` : `\n✗ ${failed} 条断言失败`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('脚本异常：', e)
  process.exit(2)
})
