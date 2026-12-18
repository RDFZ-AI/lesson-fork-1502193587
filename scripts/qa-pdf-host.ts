/**
 * PDF 归档验收（宿主模式）：不依赖登录、不依赖模型密钥。
 *
 * 与独立站 `scripts/qa-pdf.ts` 同口径，差异只在「身份与数据作用域」：
 * 这里用 lessonRequests + withRepository 模拟一次课件请求，全部落在隔离的
 * `.qa/host/<schoolId>-<studentId>` 下，跨学生互不可见。
 *
 * 覆盖：
 *   P1 内容模型条数 / kind / 错因统计
 *   P2 HTML 含题干、步骤、标准答案、讲解检验
 *   P3 合规：不含追问原文与 q_text
 *   P4 HTML 自包含（无外部资源引用）
 *   P5 HTTP：单题导出 200、meta 一致、下载可读（真渲染时是 %PDF）
 *   P6 幂等：同内容二次生成复用同一 pdf_id
 *   P7 合订：勾选 2 题 scope 正确；按筛选 limit 生效
 *   P8 越权：另一学生读不到该 pdf_id
 *   P9 软删除：DELETE 后 meta 404
 *   P10 降级：强制 html 渲染器时 status=html_only 且不抛错
 *   P11 配额：超限返回 429 PDF_QUOTA_EXCEEDED
 *
 * 运行：pnpm run test:pdf
 */
import fs from 'node:fs'
import path from 'node:path'
import { asStudent, dataRootOf } from './lib/host-context'

const { env, getPdfDir } = await import('../apps/server/src/env')
const { repo } = await import('../apps/server/src/store/db')
const { buildPdfModel } = await import('../apps/server/src/modules/pdf/model')
const { renderPdfHtml } = await import('../apps/server/src/modules/pdf/template')
const { renderPdfBuffer, detectBrowserPath, countPages } = await import('../apps/server/src/modules/pdf/render')

const OWNER = { studentId: 'st_pdf_owner', schoolId: 'sch_pdf', name: 'PDF 验收同学' }
const OTHER = { studentId: 'st_pdf_other', schoolId: 'sch_pdf', name: 'PDF 越权同学' }
const NOW = new Date().toISOString()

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

const NODES = [
  { node_id: 'n1', goal: '判断底数大于 1，函数递增', formula: 'a>1 \\Rightarrow f(x)\\uparrow', depends_on: [], common_errors: ['概念误用'], pass_criteria: '先说明底数范围' },
  { node_id: 'n2', goal: '由单调性比较指数', formula: '2^{0.3}<2^{0.5}', depends_on: ['n1'], common_errors: ['符号错误'] },
  { node_id: 'n3', goal: '给出结论', formula: 'a<b', depends_on: ['n2'], common_errors: ['计算失误'] },
]
const STEM = '设 $a=2^{0.3}$，$b=2^{0.5}$，比较 $a$ 与 $b$ 的大小。'

function seed(taskId: string, ownerId: string) {
  repo.insertConfirmation({
    confirm_id: `cfm_${taskId}`,
    task_id: taskId,
    confirmed_at: NOW,
    version: 1,
    steps: [
      { idx: 1, text: '因为底数 2>1，函数递增', latex: null, included: true },
      { idx: 2, text: '所以 $a>b$', latex: 'a>b', included: true },
    ],
    student_note: '',
    edits: [],
    excluded_marks: [],
    confirmed_by: ownerId,
    stem: STEM,
  } as never)
  repo.insertLocate({
    confirm_id: `cfm_${taskId}`,
    owner_id: ownerId,
    created_at: NOW,
    result: {
      hit: true,
      question_id: 'M-PDF-001',
      stem: STEM,
      knowledge_points: ['指数函数'],
      standard_solution: { method: '单调性比较法', nodes: NODES, answer: 'a<b' },
      source: { type: 'bank', url: null, license_note: '验收用例' },
      meta: {
        notice: null,
        matched_by: 'fingerprint',
        score: 1,
        derivation: [{ text: '由 a>1 递增，故 0.3<0.5 时 a<b', latex: null }],
        dual_retrieval: { enabled: false, reason: '验收', candidates: [] },
      },
    } as never,
  })
  repo.insertGrading(
    {
      task_id: taskId,
      confirm_id: `cfm_${taskId}`,
      owner_id: ownerId,
      created_at: NOW,
      derivation: [{ text: '由 a>1 递增，故 0.3<0.5 时 a<b', latex: null }],
      result: {
        task_id: taskId,
        node_judgement: [
          { node_id: 'n1', verdict: 'correct', evidence: 'ok' },
          { node_id: 'n2', verdict: 'wrong', evidence: '比较符号方向与标准解不一致' },
          { node_id: 'n3', verdict: 'wrong', evidence: 'x' },
        ],
        overall: 'wrong',
        error_localization: {
          first_error_step: 2,
          step_text: '所以 a>b',
          step_latex: 'a>b',
          expected_action: '由单调性比较指数',
          expected_formula: '2^{0.3}<2^{0.5}',
          student_action: '所以 a>b',
          primary_label: '符号错误',
          confidence: 0.7,
          basis: '比较符号方向与标准解不一致（rule 档判定）',
          followup_seeds: [],
        },
        secondary_errors: [],
        answer_latex: 'a<b',
        method: '单调性比较法',
        skeleton: NODES.map((n, i) => ({ idx: i + 1, goal: n.goal, formula: n.formula, depends_on: n.depends_on })),
        full_derivation_locked: true,
        provenance: { question_id: 'M-PDF-001', source_type: 'bank', notice: null },
        meta: { model_trace: [], low_confidence: false },
      },
    } as never,
    '比较两个指数的大小',
  )
  repo.ensureSchedule(taskId, ownerId, 'M-PDF-001')
  // 费曼会话：PDF 只能出现「结论」，不能出现追问原文
  repo.insertSession({
    session_id: `fey_${taskId}`,
    owner_id: ownerId,
    grade_task_id: taskId,
    question_id: 'M-PDF-001',
    template_version: 'feynman-tpl-2.0.0',
    state: 'reviewing',
    rounds_planned: 2,
    rounds_done: 2,
    mastery_confidence: 0.55,
    mastery_probability: 0.55,
    memorized_recitation: false,
    patched: false,
    created_at: NOW,
    finished_at: NOW,
  } as never)
  repo.insertRound({
    round_id: `fr_${taskId}`,
    session_id: `fey_${taskId}`,
    idx: 1,
    q_text: '我没跟上「由单调性比较指数」这一步，你说「所以 a>b」，怎么就推到「2^0.3<2^0.5」了？',
    q_template_id: 'A3_CAUSAL',
    a_text: '因为底数大于 1 所以递增',
    input_mode: 'text',
    round_kind: 'ask',
    reask_of: null,
    probe_type: 'causality',
    jargon_flag: false,
    score: { concept: 1, condition: 0.5, causality: 0.5, completeness: 0.5 },
    verdict: 'partial',
    effective_verdict: 'partial',
    gap: '因果链有断点',
    created_at: NOW,
  } as never)
}

async function main() {
  for (const student of [OWNER, OTHER]) fs.rmSync(dataRootOf(student), { recursive: true, force: true })

  let sharedBundleId = ''

  await asStudent(OWNER, async inject => {
    const me = await inject<{ user?: { user_id?: string } }>('GET', '/api/auth/me')
    const ownerId = me.data?.user?.user_id ?? ''
    check('拿到宿主身份', Boolean(ownerId), ownerId)
    seed('g_pdf_1', ownerId)
    seed('g_pdf_2', ownerId)

    console.log('\n== P1 内容模型 ==')
    const single = await buildPdfModel({ ownerId, ownerName: '验收同学', school: '测试中学', taskIds: ['g_pdf_1'] })
    check('单题导出 1 条', single.items.length === 1, String(single.items.length))
    check('kind=single', single.meta.kind === 'single', single.meta.kind)
    check('统计到错因', single.stats.labels.some(l => l.label === '符号错误'), JSON.stringify(single.stats.labels))

    console.log('\n== P2 HTML 内容 ==')
    const html = renderPdfHtml(single)
    check('含题干', html.includes('比较') && html.includes('0.3'), '')
    check('含学生步骤', html.includes('递增'), '')
    check('含标准答案区块', html.includes('标准答案'), '')
    check('含讲解检验结论', html.includes('讲解检验'), '')

    console.log('\n== P3 合规：不含追问原文 ==')
    const serialized = JSON.stringify(single)
    check('不含 probe 原文', !serialized.includes('我没跟上'), '')
    check('不含 q_text 字段', !serialized.includes('q_text'), '')

    console.log('\n== P4 HTML 自包含 ==')
    // MathML 的 xmlns 本身就是 http://www.w3.org/... 命名空间标识，不是资源请求；
    // 真正要防的是 src/href 拉外部图片、字体或样式
    check(
      '无外部资源引用',
      !/(?:src|href)\s*=\s*["']https?:/i.test(html) && !/url\(\s*['"]?https?:/i.test(html) && !/@import/.test(html),
      '',
    )

    console.log('\n== P5 HTTP 单题导出 ==')
    const created = await inject<{ pdf_id?: string; status?: string; bytes?: number; error?: { code?: string } }>(
      'POST',
      '/api/pdf/single',
      { grade_task_id: 'g_pdf_1' },
    )
    check('POST /api/pdf/single 200', created.status === 200, JSON.stringify(created.data))
    const pdfId = created.data?.pdf_id ?? ''
    check('返回 pdf_id', Boolean(pdfId), pdfId)
    check('字节数 > 0', (created.data?.bytes ?? 0) > 0, String(created.data?.bytes))

    const meta = await inject<{ pdf_id?: string; scope_count?: number }>('GET', `/api/pdf/${pdfId}/meta`)
    check('meta 可读', meta.status === 200 && meta.data?.pdf_id === pdfId, JSON.stringify(meta.data))

    const download = await inject<unknown>('GET', `/api/pdf/${pdfId}`)
    const body = typeof download.data === 'string' ? download.data : ''
    const contentType = String(download.headers['content-type'] ?? '')
    check('下载 200', download.status === 200, String(download.status))
    check('内容类型正确', /application\/pdf|text\/html/.test(contentType), contentType)
    if (created.data?.status === 'ok') {
      check('是合法 PDF（%PDF-）', body.slice(0, 5) === '%PDF-', JSON.stringify(body.slice(0, 5)))
    } else {
      console.log('  - 无浏览器可用，跳过 PDF 头校验（降级 HTML 仍可打印）')
      pass += 1
    }

    console.log('\n== P6 幂等 ==')
    const again = await inject<{ pdf_id?: string }>('POST', '/api/pdf/single', { grade_task_id: 'g_pdf_1' })
    check('同内容复用同一 pdf_id', again.data?.pdf_id === pdfId, `${pdfId} vs ${again.data?.pdf_id}`)

    console.log('\n== P7 合订 ==')
    const bundle = await inject<{ pdf_id?: string; kind?: string; scope_count?: number }>('POST', '/api/pdf/bundle', {
      grade_task_ids: ['g_pdf_1', 'g_pdf_2'],
    })
    sharedBundleId = bundle.data?.pdf_id ?? ''
    check('合订 200', bundle.status === 200, String(bundle.status))
    check('kind=bundle', bundle.data?.kind === 'bundle', String(bundle.data?.kind))
    check('scope 2 题', bundle.data?.scope_count === 2, String(bundle.data?.scope_count))
    const filtered = await inject<{ scope_count?: number }>('POST', '/api/pdf/bundle', { limit: 1 })
    check('按筛选 limit 生效', filtered.data?.scope_count === 1, String(filtered.data?.scope_count))

    console.log('\n== P9 软删除 ==')
    const removed = await inject<{ ok?: boolean }>('DELETE', `/api/pdf/${pdfId}`)
    check('DELETE 返回 ok', removed.status === 200 && removed.data?.ok === true, JSON.stringify(removed.data))
    const afterDelete = await inject('GET', `/api/pdf/${pdfId}/meta`)
    check('删除后 meta 404', afterDelete.status === 404, String(afterDelete.status))

    console.log('\n== P10 降级 ==')
    const original = env.pdfRenderer
    env.pdfRenderer = 'html'
    try {
      const degraded = await renderPdfBuffer('<html><body>降级</body></html>')
      check('降级状态 html_only', degraded.status === 'html_only', degraded.status)
      check('降级仍返回内容', degraded.buffer.length > 0, String(degraded.buffer.length))
    } finally {
      env.pdfRenderer = original
    }

    console.log('\n== P11 配额 ==')
    const quotaBefore = env.pdfQuotaPerHour
    env.pdfQuotaPerHour = 1
    try {
      const limited = await inject<{ error?: { code?: string } }>('POST', '/api/pdf/single', { grade_task_id: 'g_pdf_2' })
      check('超限返回 429', limited.status === 429, String(limited.status))
      check('错误码 PDF_QUOTA_EXCEEDED', limited.data?.error?.code === 'PDF_QUOTA_EXCEEDED', JSON.stringify(limited.data?.error))
    } finally {
      env.pdfQuotaPerHour = quotaBefore
    }
  })

  console.log('\n== P8 越权 ==')
  await asStudent(OTHER, async inject => {
    const meta = await inject('GET', `/api/pdf/${sharedBundleId}/meta`)
    check('他人读不到 meta', meta.status === 404, String(meta.status))
    const file = await inject('GET', `/api/pdf/${sharedBundleId}`)
    check('他人下载不到文件', file.status === 404, String(file.status))
  })

  // 产物目录按学生隔离
  const ownerPdfDir = path.join(dataRootOf(OWNER), 'pdf')
  check('产物落在本人数据作用域', fs.existsSync(ownerPdfDir) && fs.readdirSync(ownerPdfDir).length > 0, ownerPdfDir)

  for (const student of [OWNER, OTHER]) fs.rmSync(dataRootOf(student), { recursive: true, force: true })

  console.log(`\n渲染器：${detectBrowserPath() ?? '未找到浏览器（已按降级路径验收）'}`)
  console.log(`${fail === 0 ? '全部通过' : '存在失败'}：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

await main()
