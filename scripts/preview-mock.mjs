/**
 * 本地视觉预览用的离线 Mock 服务（仅用于 UI 走查 / 截图，不参与生产构建与测试）。
 *
 *   pnpm --filter @cuoti/web build
 *   node scripts/preview-mock.mjs          # http://127.0.0.1:8790
 *
 * 不依赖任何第三方包：托管 apps/web/dist 静态资源 + 一组固定的 /api 响应，
 * 让「拍照 → 框选 → 识别 → 确认 → 批改 → 台账 → 费曼」全流程无需宿主即可点通。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DIST = path.join(ROOT, 'apps/web/dist')
const SAMPLES = path.join(ROOT, 'apps/server/public/samples')
const PORT = Number(process.env.PREVIEW_PORT || process.env.PORT || 8790)
const DELAY_MS = Number(process.env.PREVIEW_DELAY_MS || 0)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

const USER = { user_id: 'u_preview', email: 'preview@local', display_name: '张艺腾' }
const LABELS = ['概念误用', '条件遗漏', '公式误用', '符号错误', '跳步', '计算失误', '审题偏差']
const SAMPLES_META = [
  ['s1', '指数函数比大小 · 公式抄错（双通道冲突）', '冲突 · 概念误用'],
  ['s2', '指数方程换元 · 涂改后漏解', '涂改 · 低置信 · 跳步'],
  ['s3', '指数函数定点 · 平移方向记反', '概念误用'],
  ['s4', '指数型复合函数值域 · 漏掉 y>0', '切片冲突 · 条件遗漏'],
  ['s5', '对数运算求值 · 全对样本', '全对'],
  ['s6', '对数定义域 · 解集取错区间', '符号错误'],
  ['s7', '对数式表示 · 系数与指数混淆', '字符冲突 · 低置信 · 公式误用'],
  ['s8', '对数比大小 · 扫描残缺（题库未命中）', '未检索到 · 审题偏差'],
]
const CURRENT_IMAGE = { id: 'img_preview', file: 's3-exp-anchor.png', w: 1000, h: 920 }

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}
function json(res, value, status = 200) {
  const buf = Buffer.from(JSON.stringify(value))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(buf)
}

const recognition = {
  task_id: 'task_rec_preview',
  image_uri: `/api/images/${CURRENT_IMAGE.id}`,
  channel_ocr: {
    stem: [{ id: 'b1', type: 'text', text: '函数 y=a^{x-1}+2（a>0，a≠1）的图象恒过定点 ____。', bbox: [60, 120, 880, 120], conf: 0.96 }],
    formulas: [{ id: 'f1', latex: 'y=a^{x-1}+2', bbox: [170, 135, 260, 46], conf: 0.95 }],
    layout: { regions: [{ kind: 'stem', bbox: [50, 110, 900, 130] }] },
  },
  channel_vision: {
    steps: [
      { idx: 1, text: '由 y=a^x 向左平移 1 个单位，再向上平移 2 个单位得到', latex: null, bbox: [70, 150, 880, 84], readable: true, conf: 0.71, status: 'conflict' },
      { idx: 2, text: '令 x=0，得 y=a^{-1}+2', latex: 'y=a^{-1}+2', bbox: [70, 250, 620, 64], readable: true, conf: 0.94, status: 'verified' },
      { idx: 3, text: '所以定点为 (0,3)', latex: '(0,3)', bbox: [70, 360, 540, 62], readable: true, conf: 0.88, status: 'verified' },
      { idx: 4, text: '故当 x=1 时 y=3，定点是 (1,3)', latex: '(1,3)', bbox: [70, 470, 560, 62], readable: true, conf: 0.57, status: 'verified' },
    ],
    removed_marks: [{ idx: 0, reason: 'draft', text: 'y=a^x 恒过 (0,1)', bbox: null }],
  },
  diff: [
    { level: 'slice', step: 1, ocr: '由 y=a^x 向右平移 1 个单位，再向上平移 2 个单位得到', vision: '由 y=a^x 向左平移 1 个单位，再向上平移 2 个单位得到', status: 'conflict' },
  ],
  meta: {
    provider_mode: 'live',
    ocr_conf_avg: 0.955,
    vision_conf_avg: 0.775,
    low_confidence: false,
    warnings: ['第 1 步「向左 / 向右」两通道读数不一致，需要你裁定后再批改'],
    model_trace: [
      { role: 'ocr', model: 'platform-selected', ms: 980 },
      { role: 'vision', model: 'platform-selected', ms: 1230 },
    ],
    oracle: null,
  },
}

const grade = {
  task_id: 'grade_preview_001',
  node_judgement: [
    { node_id: 'n1', verdict: 'correct', evidence: '识别到平移变换思路，方向描述有误' },
    { node_id: 'n2', verdict: 'wrong', evidence: '代入 x=0 而不是 x=1，定点求错' },
    { node_id: 'n3', verdict: 'wrong', evidence: '最终定点应为 (1,3)' },
  ],
  overall: 'wrong',
  error_localization: {
    first_error_step: 2,
    step_text: '令 x=0，得 y=a^{-1}+2',
    step_latex: 'y=a^{-1}+2',
    expected_action: '令指数 x-1=0，即 x=1，得 y=a^0+2=3',
    expected_formula: 'x-1=0\\Rightarrow x=1,\\ y=1+2=3',
    student_action: '直接令 x=0',
    primary_label: '概念误用',
    confidence: 0.86,
    basis: '定点问题应令指数部分为 0 消去参数 a，你把 x=0 当作定点横坐标，导致结果偏到 (0,3)。',
    followup_seeds: ['为什么令指数为 0 能消去 a？', '平移方向与 x-1 的符号有什么关系？'],
  },
  secondary_errors: [{ step: 1, label: '概念误用' }],
  answer_latex: '(1,3)',
  method: '平移变换法',
  skeleton: [
    { idx: 1, goal: '把解析式改写成 y=a^{x-1}+2，看清平移方式', formula: 'y=a^{x-1}+2', depends_on: [] },
    { idx: 2, goal: '令指数 x-1=0，消去参数 a', formula: 'x-1=0\\Rightarrow x=1', depends_on: ['n1'] },
    { idx: 3, goal: '代回求 y，写出定点坐标', formula: 'y=a^0+2=3\\Rightarrow (1,3)', depends_on: ['n2'] },
  ],
  full_derivation_locked: true,
  provenance: { question_id: 'M-EXP-003', source_type: 'bank', notice: null },
  meta: {
    model_trace: [
      { role: 'reason', model: 'platform-selected', ms: 1640 },
      { role: 'feynman_probe', model: 'platform-selected', ms: 720 },
    ],
    low_confidence: false,
  },
  student_free_note: '',
}

const locate = {
  hit: true,
  question_id: 'M-EXP-003',
  stem: '函数 y=a^{x-1}+2（a>0，a≠1）的图象恒过定点 ____。',
  knowledge_points: ['指数函数', '平移变换', '定点问题'],
  standard_solution: { method: '平移变换法', nodes: grade.skeleton, answer: '(1,3)' },
  source: { type: 'bank', url: null, license_note: '自建题库 · 教研组整理' },
  meta: {
    notice: null,
    matched_by: 'fingerprint',
    score: 0.964,
    derivation: [
      { text: '先把解析式写成 y=a^{x-1}+2，指数部分为 x-1。', latex: null },
      { text: '令指数为 0，参数 a 消失：', latex: 'x-1=0\\Rightarrow x=1' },
      { text: '代回原式：', latex: 'y=a^0+2=3' },
    ],
    dual_retrieval: { enabled: false, reason: '单路指纹检索命中（宿主环境未开启联网互校）', candidates: [{ source: 'bank', question_id: 'M-EXP-003', score: 0.964 }] },
  },
}

const NOW = new Date()
const iso = (daysAgo = 0) => new Date(NOW.getTime() - daysAgo * 86400000).toISOString()
const isoIn = (days = 1) => new Date(NOW.getTime() + days * 86400000).toISOString()

const ledgerRows = [
  {
    grade_task_id: 'grade_preview_001', question_id: 'M-EXP-003', short_id: 'P003', source_type: 'bank',
    created_at: iso(0), knowledge_points: ['指数函数', '平移变换', '定点问题'],
    stem: '函数 y=a^{x-1}+2（a>0，a≠1）的图象恒过定点 ____。', primary_label: '概念误用', first_error_step: 2,
    overall: 'wrong', mastery: 'reviewing', mastery_reason: '尚未开展费曼检验', mastery_probability: null,
    next_due_at: isoIn(1), review_count: 0, overdue: false, pdf_id: null, pdf_status: null, copy_count: 0,
  },
  {
    grade_task_id: 'grade_preview_002', question_id: 'M-EXP-001', short_id: 'P001', source_type: 'bank',
    created_at: iso(2), knowledge_points: ['指数函数', '单调性'],
    stem: '已知 a=2^{0.3}, b=2^{0.5}, c=0.5^{0.3}，则 a、b、c 的大小关系是（ ）', primary_label: '公式误用', first_error_step: 1,
    overall: 'wrong', mastery: 'mastered', mastery_reason: '第 2 轮讲清且无术语代替', mastery_probability: 0.84,
    next_due_at: isoIn(4), review_count: 2, overdue: false, pdf_id: null, pdf_status: null, copy_count: 1,
  },
  {
    grade_task_id: 'grade_preview_003', question_id: 'M-LOG-002', short_id: 'P006', source_type: 'bank',
    created_at: iso(5), knowledge_points: ['对数函数', '定义域'],
    stem: '函数 y=log_2(3-x) 的定义域是 ____。', primary_label: '符号错误', first_error_step: 2,
    overall: 'wrong', mastery: 'pending', mastery_reason: '尚未开展费曼检验', mastery_probability: null,
    next_due_at: iso(-1), review_count: 1, overdue: true, pdf_id: null, pdf_status: null, copy_count: 0,
  },
  {
    grade_task_id: 'grade_preview_004', question_id: null, short_id: 'P008', source_type: 'model_solution',
    created_at: iso(6), knowledge_points: [],
    stem: '对数比大小：比较 log_0.3 2 与 log_2 0.3 的大小。', primary_label: '审题偏差', first_error_step: 1,
    overall: 'wrong', mastery: 'reviewing', mastery_reason: '用术语代替了解释', mastery_probability: 0.52,
    next_due_at: iso(0), review_count: 0, overdue: false, pdf_id: null, pdf_status: null, copy_count: 0,
  },
]

function ledgerResponse(query) {
  const state = query.get('state')
  const labels = (query.get('labels') || '').split(',').map((s) => s.trim()).filter(Boolean)
  const limit = Number(query.get('limit') || 20)
  const offset = Number(query.get('offset') || 0)
  const filtered = ledgerRows.filter((r) => (!state || r.mastery === state) && (!labels.length || labels.includes(r.primary_label)))
  return {
    items: filtered.slice(offset, offset + limit),
    total: filtered.length,
    has_more: offset + limit < filtered.length,
    total_all: ledgerRows.length,
    total_filtered: filtered.length,
    filtered: filtered.length,
    stats: { due: 2, week_new: 4, need_improve: filtered.filter((r) => r.mastery === 'reviewing').length },
    label_groups: LABELS.map((label) => ({ label, count: filtered.filter((r) => r.primary_label === label).length })).sort((a, b) => b.count - a.count),
    filters: { labels, state: state || null, days: 0 },
  }
}

function ledgerDetail(id) {
  const row = ledgerRows.find((r) => r.grade_task_id === id) || ledgerRows[0]
  return {
    grading: { ...grade, task_id: (ledgerRows.find((r) => r.grade_task_id === id) || ledgerRows[0]).grade_task_id },
    locate: { stem: row.stem, knowledge_points: row.knowledge_points, source: { type: row.source_type === 'bank' ? 'bank' : 'model_solution', url: null, license_note: row.source_type === 'bank' ? '自建题库 · 教研组整理' : '模型独立解答' } },
    schedule: { due_at: row.next_due_at, review_count: row.review_count, stage: 0 },
    attempts: row.review_count ? [{ attempt_id: 'att_1', created_at: iso(1), overall: 'correct', stage_after: 1 }] : [],
    feynman: row.mastery === 'mastered' ? [{ session_id: 'sess_1', created_at: iso(1), state: 'mastered', mastery_probability: 0.84, rounds: [{}, {}] }] : [],
    state: { state: row.mastery, reason: row.mastery_reason, probability: row.mastery_probability },
    copies: row.copy_count ? [{ copy_id: 'copy_1', created_at: iso(1), steps_count: 3, overall: 'correct', primary_label: null, first_error_step: null }] : [],
    copy_count: row.copy_count,
    pdfs: [],
  }
}

function feynmanSession(gradeId) {
  return {
    session_id: 'fs_preview', grade_task_id: gradeId, state: 'in_progress', template_version: 'feynman-tpl-2.0.0',
    rounds_planned: 2, mastery_probability: null, memorized_recitation: false, patched: false,
    plan_note: '固定 2 轮：第 1 轮你自己讲这一步，第 2 轮针对同一个点补漏重讲。',
    rounds: [
      {
        round_id: 'r1', idx: 1, round_kind: 'ask', probe_type: null, jargon_flag: false,
        q_text: '', a_text: '因为要消掉参数 a，指数等于 0 时 a^0=1 就与 a 无关了，所以令 x-1=0。',
        score: { concept: 4, condition: 3, causality: 4, completeness: 3 },
        effective_verdict: 'partial', verdict: 'partial', gap: '还没有说清为什么定点横坐标必须是 1，而不是别的数',
      },
      { round_id: 'r2', idx: 2, round_kind: 'reask', probe_type: 'causality', jargon_flag: false, q_text: '', a_text: null, score: null, effective_verdict: null, verdict: null, gap: null },
    ],
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)
  const pathname = decodeURIComponent(url.pathname)
  const method = req.method || 'GET'

  if (pathname.startsWith('/api/')) {
    const raw = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readBody(req)
    let body = {}
    try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {} } catch { body = {} }

    if (pathname === '/api/health') return json(res, { ok: true, storage: 'json', mode: 'preview' })
    if (pathname === '/api/auth/me') return json(res, { user: USER })
    if (pathname === '/api/meta') {
      return json(res, {
        mode: { mode: 'live', provider: '宿主模型服务', models: { ocr: 'platform-selected', vision: 'platform-selected', reason: 'platform-selected', feynman: 'platform-selected', feynman_probe: 'platform-selected' } },
        is_mock: false,
        error_labels: LABELS,
        samples: SAMPLES_META.map(([id, title, tag], i) => ({ sample_id: id, title, tag, image_url: `/samples/${['s1-exp-compare', 's2-exp-equation', 's3-exp-anchor', 's4-exp-range', 's5-log-eval', 's6-log-domain', 's7-log-express', 's8-log-compare'][i]}.png`, question_id: `M-${String(i + 1).padStart(3, '0')}` })),
        bank: { math_questions: 937, exponential: 420, logarithm: 517 },
        features: { review_scheduling: true, feynman_followup: true, pdf_archive: true, similar_questions: false, asr: false },
      })
    }
    if (pathname === '/api/uploads' && method === 'POST') {
      if (DELAY_MS) await wait(DELAY_MS)
      return json(res, {
        image_id: CURRENT_IMAGE.id, image_uri: `/api/images/${CURRENT_IMAGE.id}`, width: CURRENT_IMAGE.w, height: CURRENT_IMAGE.h,
        bytes: 84210, sha256: 'preview', phash: '9f2c4ab1e0d3c7aa', mime: 'image/jpeg', dedup_hit: false, duplicate_of: null,
        sample_id: null, sample_bound: false, cropped: url.searchParams.get('cropped') === 'true', auto_trimmed: false, normalize_ms: 42,
      })
    }
    if (pathname === `/api/images/${CURRENT_IMAGE.id}/sign`) return json(res, { url: `/api/images/${CURRENT_IMAGE.id}`, expires_in: 0 })
    if (pathname.startsWith('/api/images/')) {
      const file = path.join(SAMPLES, CURRENT_IMAGE.file)
      if (!fs.existsSync(file)) { res.writeHead(404).end(); return }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' })
      return res.end(fs.readFileSync(file))
    }
    if (pathname === '/api/recognize' && method === 'POST') {
      if (DELAY_MS) await wait(DELAY_MS)
      const task = { task_id: 'task_rec_preview', kind: 'recognize', status: 'succeeded', stage: '识别完成，等待确认', progress: 100, error: null, result_ready: true }
      return json(res, { task_id: task.task_id, task })
    }
    if (pathname.startsWith('/api/tasks/')) {
      return json(res, { task_id: pathname.split('/').pop(), kind: 'recognize', status: 'succeeded', stage: '完成', progress: 100, error: null, result_ready: true })
    }
    if (pathname.startsWith('/api/recognitions/')) return json(res, recognition)
    if (pathname === '/api/solutions/confirm' && method === 'POST') {
      return json(res, {
        confirm_id: 'confirm_preview_001', task_id: recognition.task_id, confirmed_at: new Date().toISOString(), version: 1,
        steps: (body.steps || []).map((s, i) => ({ idx: i + 1, text: s.text, latex: s.latex ?? null, included: s.included !== false })),
        student_note: body.student_note || '', edits: body.edits || [], excluded_marks: [], confirmed_by: USER.user_id,
      })
    }
    if (pathname === '/api/locate' && method === 'POST') return json(res, locate)
    if (pathname === '/api/grade' && method === 'POST') {
      const task = { task_id: 'task_grade_preview', kind: 'grade', status: 'succeeded', stage: '批改完成', progress: 100, error: null, result_ready: true }
      return json(res, { task_id: task.task_id, task })
    }
    if (pathname.startsWith('/api/gradings/') && pathname.endsWith('/derivation')) {
      return json(res, { derivation: locate.meta.derivation, note: '由自建题库标准解展开' })
    }
    if (pathname.startsWith('/api/gradings/')) return json(res, grade)
    if (pathname.startsWith('/api/records/')) return json(res, { ...grade, created_at: iso(0) })
    if (pathname === '/api/ledger') return json(res, ledgerResponse(url.searchParams))
    if (pathname.startsWith('/api/ledger/')) return json(res, ledgerDetail(pathname.split('/').pop()))
    if (pathname === '/api/review/today') {
      return json(res, {
        total: 2, intervals: [1, 2, 4, 7, 15, 30],
        items: [
          { grade_task_id: 'grade_preview_003', label: '符号错误', overdue: true, stage: 1, review_count: 1, stem: ledgerRows[2].stem, due_at: iso(-1), last_overall: 'wrong' },
          { grade_task_id: 'grade_preview_004', label: '审题偏差', overdue: false, stage: 0, review_count: 0, stem: ledgerRows[3].stem, due_at: iso(0), last_overall: null },
        ],
      })
    }
    if (pathname.startsWith('/api/feynman/by-grade/')) {
      const id = pathname.split('/').pop()
      return json(res, { latest: null, grade_task_id: id })
    }
    if (pathname === '/api/feynman/start' && method === 'POST') return json(res, { ...feynmanSession(body.grade_task_id || 'grade_preview_001'), finished: false, current: null, session: { session_id: 'fs_preview', template_version: 'feynman-tpl-2.0.0', rounds_planned: 2 } })
    if (pathname.match(/^\/api\/feynman\/[^/]+\/answer$/) && method === 'POST') {
      const s = feynmanSession('grade_preview_001')
      s.finished = true
      s.state = 'mastered'
      s.mastery_probability = 0.82
      s.patched = true
      s.rounds[1].a_text = body.answer || '令 x-1=0 是因为要让 a 的指数为 0，这样 a^0=1 与 a 无关；此时 x=1，代回得 y=3。'
      s.rounds[1].score = { concept: 5, condition: 4, causality: 5, completeness: 4 }
      s.rounds[1].effective_verdict = 'mastered'
      s.current = null
      s.session = { ...s.session, session_id: 'fs_preview', state: 'mastered', mastery_probability: 0.82, patched: true, memorized_recitation: false }
      return json(res, s)
    }
    if (pathname === '/api/models/health') {
      return json(res, {
        mode: 'live', live_ready: true, checked_at: new Date().toISOString(),
        providers: [
          { role: 'ocr', label: '印刷体识别', model: 'platform-selected', configured: true, status: 'ok', latency_ms: 420 },
          { role: 'vision', label: '手写识别', model: 'platform-selected', configured: true, status: 'ok', latency_ms: 530 },
          { role: 'reason', label: '解题与核验', model: 'platform-selected', configured: true, status: 'ok', latency_ms: 610 },
          { role: 'feynman', label: '费曼评分', model: 'platform-selected', configured: true, status: 'ok', latency_ms: 480 },
        ],
      })
    }
    if (pathname === '/api/export') return json(res, { exported_at: new Date().toISOString(), user: USER })
    if (pathname.startsWith('/api/pdf/')) {
      if (pathname === '/api/pdf/single' || pathname === '/api/pdf/bundle') {
        return json(res, { pdf_id: 'pdf_preview', status: 'ok', kind: 'single', scope_count: 1, pages: 2, bytes: 42000, generated_at: new Date().toISOString(), degraded: false, error: null })
      }
      return json(res, { pdf_id: 'pdf_preview', status: 'ok', kind: 'single', scope_count: 1, pages: 2, bytes: 42000, generated_at: new Date().toISOString(), degraded: false, error: null })
    }
    if (pathname === '/api/bank/graph') {
      const subject = url.searchParams.get('subject') || 'math'
      return json(res, {
        subject, title: subject === 'math' ? '数学 · 函数主线' : '物理 · 力学与电磁学', source: '人教 A 版（2019）', verified: subject === 'math',
        lines: [{
          line: subject === 'math' ? '函数主线' : '电磁学主线', desc: '概念 → 图象 → 性质 → 应用',
          chapters: [{
            chapter: subject === 'math' ? '指数函数与对数函数' : '静电场', book: '必修第一册',
            concepts: subject === 'math' ? ['指数运算', '指数函数图象', '对数运算', '对数函数', '函数零点'] : ['库仑定律', '电场强度', '电势能'],
            formulas: subject === 'math' ? ['a^{m+n}=a^m a^n', '\\log_a(MN)=\\log_a M+\\log_a N'] : ['F=k\\frac{q_1q_2}{r^2}'],
            methods: ['数形结合', '分类讨论'],
            traps: subject === 'math' ? ['忽略底数 a>0 且 a≠1', 'log 真数必须大于 0'] : ['场强方向判断反向'],
          }],
        }],
      })
    }
    if (pathname === '/api/bank/questions') {
      return json(res, {
        total: 2, items: [
          { question_id: 'M-EXP-003', topic: 'exponential', chapter: '指数函数', stem: '函数 $y=a^{x-1}+2$（$a>0$，$a\\neq1$）的图象恒过定点 ____。', knowledge_points: ['指数函数', '平移变换'], standard_solution: locate.standard_solution, difficulty: 2, source: { license_note: '自建题库 · 教研组整理' }, analysis: '令指数为 0 消去参数。' },
          { question_id: 'M-LOG-002', topic: 'logarithm', chapter: '对数函数', stem: '函数 $y=\\log_2(3-x)$ 的定义域是 ____。', knowledge_points: ['对数函数', '定义域'], standard_solution: { method: '定义域法', answer: '(-\\infty,3)', nodes: [{ node_id: 'n1', goal: '真数大于 0', formula: '3-x>0', depends_on: [], common_errors: ['符号错误'] }] }, difficulty: 1, source: { license_note: '自建题库 · 教研组整理' } },
        ],
      })
    }
    return json(res, { error: { code: 'PREVIEW_NO_ROUTE', message: `预览 Mock 未实现：${method} ${pathname}` } }, 404)
  }

  // 静态资源
  if (method !== 'GET' && method !== 'HEAD') { res.writeHead(405).end(); return }
  let file
  if (pathname.startsWith('/samples/')) {
    file = path.join(SAMPLES, path.basename(pathname))
  } else {
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
    file = path.resolve(DIST, rel)
    if (!file.startsWith(DIST)) { res.writeHead(400).end(); return }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html')
  }
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' })
  if (method === 'HEAD') { res.end(); return }
  fs.createReadStream(file).pipe(res)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[preview-mock] http://127.0.0.1:${PORT}`)
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.warn('[preview-mock] 未找到 apps/web/dist，请先运行 pnpm --filter @cuoti/web build')
  }
})
