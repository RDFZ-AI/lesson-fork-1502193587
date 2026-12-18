/**
 * OCR 通道验证脚本：模型替换后的准确率、性能、稳定性与异常态。
 * 用法：npm run test:ocr        （需服务已启动，默认 http://127.0.0.1:8790）
 *
 * 说明：
 * - 题干真值来自 apps/server/src/bank/samples.ts 的 stem 块；
 * - DeepSeek-OCR 不分印刷/手写，输出会带手写步骤，故用「题干召回率」（子序列覆盖）
 *   衡量"该有的字有没有"，用「前段相似度」衡量前若干字符是否读错；
 * - 另跑 2 轮模型直连，单独观察退化率与时延，不受视觉通道干扰。
 */
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { SAMPLES } from '../apps/server/src/bank/samples'
import { OCR_SYSTEM_PROMPT, isDegenerateOcrText, textToOcrOutput } from '../apps/server/src/modules/ocr-text'

const BASE = process.env.BASE ?? 'http://127.0.0.1:8790'
const SAMPLE_DIR = 'apps/server/public/samples'
const SF_BASE = process.env.SILICONFLOW_BASE_URL ?? 'https://api.siliconflow.cn/v1'
const SF_KEY = process.env.SILICONFLOW_KEY_OCR ?? ''
const MODEL = process.env.MODEL_OCR ?? 'deepseek-ai/DeepSeek-OCR'

let token = ''

async function api(p: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json')
  const res = await fetch(BASE + '/api' + p, { ...init, headers })
  const data = await res.json().catch(() => null)
  return { status: res.status, data }
}

function norm(s: string): string {
  return s
    .replace(/\\\(|\\\)|\\\[|\\\]|\$|#|`/g, '')
    .replace(/\\log_?\{?([0-9.]+)\}?/g, 'log$1')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/[（）：:，,。.、；;·\s]/g, '')
    .replace(/²/g, '2')
    .toLowerCase()
}

/** 最长公共子序列：衡量真值被覆盖了多少（允许中间插入手写内容） */
function lcs(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (!m || !n) return 0
  let prev = new Array(n + 1).fill(0)
  for (let i = 1; i <= m; i++) {
    const cur = new Array(n + 1).fill(0)
    for (let j = 1; j <= n; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    prev = cur
  }
  return prev[n]
}

function lev(a: string, b: string): number {
  const m = a.length
  const n = b.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[n]
}

const recall = (truth: string, out: string) => {
  const t = norm(truth)
  return t.length ? lcs(t, norm(out)) / t.length : 0
}
const prefixSim = (truth: string, out: string) => {
  const t = norm(truth)
  const o = norm(out).slice(0, Math.ceil(t.length * 1.2))
  return t.length && o.length ? 1 - lev(t, o) / Math.max(t.length, o.length) : 0
}
const pct = (v: number) => `${(v * 100).toFixed(1)}%`

async function upload(buf: Buffer, name: string, mime = 'image/png') {
  const form = new FormData()
  form.append('phash', `verify${Date.now().toString(16)}${Math.floor(Math.random() * 1e6).toString(16)}`)
  form.append('file', new Blob([buf], { type: mime }), name)
  return api('/uploads', { method: 'POST', body: form })
}

async function recognize(imageId: string) {
  const t0 = Date.now()
  const t = await api('/recognize', {
    method: 'POST',
    body: JSON.stringify({ image_id: imageId, is_exam_question: false }),
  })
  if (t.status !== 200) return { status: `http_${t.status}`, ms: Date.now() - t0, error: t.data, taskId: '' }
  for (let i = 0; i < 90; i++) {
    const s = await api('/tasks/' + t.data.task_id)
    if (s.data.status === 'succeeded' || s.data.status === 'failed') {
      return { status: s.data.status, ms: Date.now() - t0, error: s.data.error, taskId: t.data.task_id }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  return { status: 'timeout', ms: Date.now() - t0, error: 'poll_timeout', taskId: t.data.task_id }
}

async function directOcr(file: string) {
  const b64 = fs.readFileSync(path.join(SAMPLE_DIR, file)).toString('base64')
  const t0 = Date.now()
  try {
    const res = await fetch(`${SF_BASE.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${SF_KEY}` },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        max_tokens: 2000,
        messages: [
          { role: 'system', content: OCR_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: '转写图片中的印刷体文字与公式。' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45000),
    })
    const j: any = await res.json().catch(() => null)
    const text = String(j?.choices?.[0]?.message?.content ?? '')
    return { ok: res.ok, ms: Date.now() - t0, text, degenerate: isDegenerateOcrText(text) }
  } catch (e: any) {
    return { ok: false, ms: Date.now() - t0, text: '', degenerate: true, err: e.name }
  }
}

async function main() {
  console.log(`\n== 0. 适配层纯函数 ==`)
  const unit: [string, boolean][] = [
    ['} } } } } }', true],
    ['}', true],
    ['', true],
    ['计算 lg25+lg4+2^{log_2 3}。', false],
    ['lg25+lg4=lg100=2', false],
  ]
  let unitOk = 0
  for (const [t, want] of unit) {
    const got = isDegenerateOcrText(t)
    if (got === want) unitOk++
    console.log(`  ${got === want ? '✓' : '✗'} 退化判定 ${JSON.stringify(t).slice(0, 26)} -> ${got}`)
  }
  const a = textToOcrOutput('计算 \\(lg25+lg4\\)。\n\\(lg100=2\\)')
  const shapeOk =
    a.stem.length === 2 &&
    a.formulas.length === 2 &&
    a.layout_source === 'none' &&
    a.stem.every((b) => b.bbox.every((v) => v === 0))
  if (shapeOk) unitOk++
  console.log(
    `  ${shapeOk ? '✓' : '✗'} 契约适配 stem=${a.stem.length} formulas=${a.formulas.length} bbox=zero layout=${a.layout_source}`,
  )

  const login = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'demo@cuoti.local', password: 'demo1234' }),
  })
  if (login.status !== 200) throw new Error(`登录失败 ${login.status}，请先启动服务`)
  token = login.data.access_token
  const meta = await api('/meta')
  console.log(`\n== 1. 运行配置 ==\n  mode=${meta.data.mode.mode} ocr=${meta.data.mode.models.ocr}`)

  console.log(`\n== 2. 业务链路（8 条样本）==`)
  const rows: any[] = []
  for (const s of SAMPLES) {
    const truth = (s.page.blocks.find((b) => b.role === 'stem')?.lines || []).join('')
    const up = await upload(fs.readFileSync(path.join(SAMPLE_DIR, s.image_file)), s.image_file)
    if (up.status !== 200) {
      rows.push({ id: s.sample_id, ok: false, note: `上传 ${up.status}` })
      console.log(`  ${s.sample_id} ✗ 上传 ${up.status}`)
      continue
    }
    const t = await recognize(up.data.image_id)
    if (t.status !== 'succeeded') {
      rows.push({ id: s.sample_id, ok: false, note: `任务${t.status}` })
      console.log(`  ${s.sample_id} ✗ 任务 ${t.status} ${JSON.stringify(t.error).slice(0, 50)}`)
      continue
    }
    const rec = (await api('/recognitions/' + t.taskId)).data
    const stemText = (rec.channel_ocr.stem || []).map((b: any) => b.text).join('')
    const trace = rec.meta.model_trace || []
    const ocrMs = trace.find((x: any) => x.role === 'ocr')?.ms ?? -1
    const visionMs = trace.find((x: any) => x.role === 'vision')?.ms ?? -1
    const r = {
      id: s.sample_id,
      ok: true,
      totalMs: t.ms,
      ocrMs,
      visionMs,
      fallback: rec.meta.ocr_fallback ?? null,
      layout: rec.meta.ocr_layout,
      formulas: rec.channel_ocr.formulas.length,
      rec: recall(truth, stemText),
      pre: prefixSim(truth, stemText),
      chars: stemText.length,
      truthChars: truth.length,
      out: stemText.replace(/\s+/g, ' ').slice(0, 64),
    }
    rows.push(r)
    console.log(
      `  ${s.sample_id} ✓ 总${String(t.ms).padStart(6)}ms OCR ${String(ocrMs).padStart(4)}ms 视觉 ${String(visionMs).padStart(5)}ms 召回 ${pct(r.rec)} 前段 ${pct(r.pre)} 兜底=${r.fallback ?? '-'}`,
    )
    console.log(`       ${r.out}`)
  }

  console.log(`\n== 3. 模型直连稳定性（2 轮 × 8 条，仅 OCR）==`)
  const direct: any[] = []
  for (let round = 1; round <= 2; round++) {
    for (const s of SAMPLES) {
      const truth = (s.page.blocks.find((b) => b.role === 'stem')?.lines || []).join('')
      const d = await directOcr(s.image_file)
      direct.push({ ...d, id: s.sample_id, rec: recall(truth, d.text) })
      console.log(
        `  第${round}轮 ${s.sample_id} ${d.ok ? 'ok' : 'ERR'} ${String(d.ms).padStart(5)}ms ${d.degenerate ? '退化' : '正常'} 召回 ${pct(recall(truth, d.text))}`,
      )
    }
  }

  console.log(`\n== 4. 异常态 ==`)
  // 4.1 空白图：应标记 blank，不得让模型编造题干
  let blankOk = false
  {
    const sharp = (await import('sharp')).default
    const white = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#ffffff' } }).png().toBuffer()
    const up = await upload(white, 'white.png')
    const t = up.status === 200 ? await recognize(up.data.image_id) : ({ status: 'upload_failed', ms: 0 } as any)
    if (t.status === 'succeeded') {
      const rec = (await api('/recognitions/' + t.taskId)).data
      blankOk = rec.meta.ocr_fallback === 'blank' && rec.channel_ocr.stem.length === 0
      console.log(
        `  空白图: ${t.status} 兜底=${rec.meta.ocr_fallback} 题干块=${rec.channel_ocr.stem.length} -> ${blankOk ? '已拦截' : '未拦截'}`,
      )
    } else {
      console.log(`  空白图: ${t.status}`)
    }
  }
  // 4.2 文本伪装 png：应 400
  let badOk = false
  {
    const up = await upload(Buffer.from('not an image'), 'bad.png')
    badOk = up.status === 400
    console.log(`  伪装图片: HTTP ${up.status} -> ${badOk ? '已拒绝' : '未拒绝'}`)
  }
  // 4.3 模型探活
  {
    const h = await api('/models/health')
    const ocr = h.data?.providers?.find((p: any) => p.role === 'ocr')
    console.log(`  探活: ${ocr?.status} ${ocr?.latency_ms ?? '-'}ms ${ocr?.error ?? ''}`)
  }

  const okRows = rows.filter((r) => r.ok)
  const primary = okRows.filter((r) => !r.fallback)
  const avgRec = primary.length ? primary.reduce((s, r) => s + r.rec, 0) / primary.length : 0
  const avgPre = primary.length ? primary.reduce((s, r) => s + r.pre, 0) / primary.length : 0
  const totalTimes = okRows.map((r) => r.totalMs).sort((x, y) => x - y)
  const ocrTimes = okRows
    .map((r) => r.ocrMs)
    .filter((v) => v > 0)
    .sort((x, y) => x - y)
  const p = (arr: number[], q: number) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * q))] : 0)
  const degRate = direct.filter((d) => d.degenerate).length / Math.max(direct.length, 1)

  console.log(`\n== 5. 汇总 ==`)
  console.log(`  链路成功 ${okRows.length}/${rows.length}；主通道可用 ${primary.length}；走兜底 ${okRows.length - primary.length}`)
  console.log(`  主通道题干召回 ${pct(avgRec)}；前段相似度 ${pct(avgPre)}`)
  console.log(`  OCR 单通道 P50 ${p(ocrTimes, 0.5)}ms / P95 ${p(ocrTimes, 0.95)}ms`)
  console.log(`  端到端 P50 ${p(totalTimes, 0.5)}ms / P95 ${p(totalTimes, 0.95)}ms`)
  console.log(`  直连退化率 ${pct(degRate)}（${direct.filter((d) => d.degenerate).length}/${direct.length}）`)
  console.log(
    `  适配层用例 ${unitOk}/${unit.length + 1}；空白图拦截 ${blankOk ? '通过' : '未通过'}；伪装图拒绝 ${badOk ? '通过' : '未通过'}`,
  )

  const pass = rows.every((r) => r.ok) && unitOk === unit.length + 1 && blankOk && badOk
  console.log(`\n结论：${pass ? '链路可用，准确率与风险见报告' : '存在未通过项'}`)
  process.exit(pass ? 0 : 1)
}

main().catch((e) => {
  console.error('验证脚本异常:', e.message)
  process.exit(1)
})
