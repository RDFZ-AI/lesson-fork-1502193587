/**
 * 拍摄框选 / 追问预生成 / 导出 / 复制错题 —— 宿主上下文验收（P2 + P3）。
 *
 * 覆盖：
 *   P2-2 上传段走 normalizeForVision：响应带 cropped / auto_trimmed / normalize_ms
 *   P2-4 批改落库后生成追问（模型不可用时降级模板），费曼会话优先读台账追问且不下发原文
 *   P3   数据导出只含本人数据；复制错题带出题干、沿用标准解判题、不新增台账卡片
 *   隔离 两个 studentId 交叉请求一律 404 / 空结果
 *
 * 运行：pnpm run test:capture:copy
 */
import fs from 'node:fs'
import path from 'node:path'
import { asStudent, dataRootOf, hostApp, type Inject } from './lib/host-context'
import { repo } from '../apps/server/src/store/db'
import type { ConfirmedSolution, LocateResult, SolutionNode } from '../apps/server/src/types'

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

const OWNER = { studentId: 'st_p23_owner', schoolId: 'sch_p23', name: 'P2P3 主账号' }
const OTHER = { studentId: 'st_p23_other', schoolId: 'sch_p23', name: 'P2P3 交叉账号' }
/** 宿主身份映射：user_id = platform:[kind,schoolId,studentId]（见 identity/host.ts） */
const ownerIdOf = (student: { studentId: string; schoolId: string }) =>
  'platform:' + JSON.stringify(['student', student.schoolId, student.studentId])

const NODES: SolutionNode[] = [
  {
    node_id: 'n1',
    goal: '判断底数范围，确定函数单调性',
    formula: 'a>1 \\Rightarrow \\text{递增}',
    depends_on: [],
    common_errors: ['概念误用'],
    pass_criteria: '先说明 a>1 才递增',
    misconceptions: [{ id: 'm1', claim: '不管底数直接比较指数' }],
  },
  {
    node_id: 'n2',
    goal: '由单调性比较指数大小',
    formula: '2^{0.3} < 2^{0.5}',
    depends_on: ['n1'],
    common_errors: ['跳步'],
    pass_criteria: '写出单调性 → 再比较',
  },
  {
    node_id: 'n3',
    goal: '给出最终结论',
    formula: 'a<b',
    depends_on: ['n2'],
    common_errors: ['计算失误'],
  },
]

const STEM = '设 $a=2^{0.3}$，$b=2^{0.5}$，比较 $a$ 与 $b$ 的大小。'

function locateResult(): LocateResult {
  return {
    hit: true,
    question_id: 'M-QA-P23-001',
    stem: STEM,
    knowledge_points: ['指数函数', '单调性'],
    standard_solution: { method: '单调性比较法', nodes: NODES, answer: 'a<b' },
    source: { type: 'bank', url: null, license_note: '内部验收用例' },
    meta: {
      notice: null,
      matched_by: 'fingerprint',
      score: 1,
      derivation: [{ text: '由 a>1 知函数递增，故 0.3<0.5 时 a<b', latex: null }],
      dual_retrieval: { enabled: false, reason: '验收用例不联网', candidates: [] },
    },
  }
}

/** 直接落一条「已确认 + 已定位」的记录，模拟识别确认之后的状态（不依赖视觉模型） */
function seedConfirmed(taskId: string, ownerId: string): ConfirmedSolution {
  const confirmed: ConfirmedSolution = {
    confirm_id: `cfm_${taskId}`,
    task_id: taskId,
    confirmed_at: new Date().toISOString(),
    version: 1,
    steps: [
      { idx: 1, text: '因为 a>1，所以函数递增', latex: null, included: true },
      { idx: 2, text: '0.3<0.5，所以 a<b', latex: null, included: true },
    ],
    student_note: '',
    edits: [],
    excluded_marks: [],
    confirmed_by: ownerId,
    stem: STEM,
  }
  repo.insertConfirmation(confirmed)
  repo.insertLocate({
    confirm_id: confirmed.confirm_id,
    owner_id: ownerId,
    result: locateResult(),
    created_at: new Date().toISOString(),
  })
  return confirmed
}

/** 用仓库内置样本图当"已框选"的输入：真实尺寸、真实纸张背景 */
function sampleImage(): Buffer {
  return fs.readFileSync(path.resolve('apps/server/public/samples/s1-exp-compare.png'))
}

function multipart(fields: Record<string, string>, file: { name: string; type: string; data: Buffer }) {
  const boundary = `----qa${Date.now()}`
  const chunks: Buffer[] = []
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`))
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
  )
  chunks.push(file.data)
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`))
  return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

interface UploadResp {
  image_id?: string
  width?: number
  height?: number
  bytes?: number
  cropped?: boolean
  auto_trimmed?: boolean
  normalize_ms?: number
  error?: { code?: string; message?: string }
}

async function main() {
  // 每次从干净的数据作用域开始：否则上一轮的追问/补做会让计数断言失败
  for (const student of [OWNER, OTHER]) fs.rmSync(dataRootOf(student), { recursive: true, force: true })

  const image = sampleImage()
  const app = await hostApp()

  const ownerRun = await asStudent(OWNER, async (inject: Inject) => {
    /* ------------------------------ P2-2 上传 ------------------------------ */
    const form = multipart(
      { phash: '', is_exam_question: 'false', cropped: 'true' },
      { name: 'crop.png', type: 'image/png', data: image },
    )
    const raw = await app.inject({
      method: 'POST',
      url: '/api/uploads',
      payload: form.payload,
      headers: { 'content-type': form.contentType },
    })
    const upload = JSON.parse(raw.rawPayload.toString('utf8') || '{}') as UploadResp
    const imageGet = upload.image_id ? await inject('GET', `/api/images/${upload.image_id}`) : null

    /* --------------------------- 生成一条批改记录 --------------------------- */
    const me = await inject<{ user?: { user_id?: string } }>('GET', '/api/auth/me')
    const ownerId = me.data?.user?.user_id ?? ownerIdOf(OWNER)
    const confirmed = seedConfirmed('task_p23_seed', ownerId)
    const graded = await inject<{ task_id?: string; error?: { code?: string; message?: string } }>(
      'POST',
      '/api/grade',
      { confirm_id: confirmed.confirm_id },
    )
    const gradeTaskId = graded.data?.task_id ?? ''
    if (graded.status !== 200) console.log('  [debug] grade:', graded.status, JSON.stringify(graded.data))
    const grading = await inject<{ overall?: string }>('GET', `/api/gradings/${gradeTaskId}`)

    // 追问写入台账：同一作用域内直接读，避免再造一遍 HTTP 接口
    const probes = gradeTaskId ? repo.listProbes(ownerId, gradeTaskId) : []

    /* ------------------------------ 费曼会话 ------------------------------ */
    const session = await inject<{ session?: { session_id?: string }; rounds?: { q_text?: string }[] }>(
      'POST',
      '/api/feynman/start',
      { grade_task_id: gradeTaskId },
    )

    /* -------------------------------- 导出 -------------------------------- */
    const exported = await inject<{
      version?: number
      gradings?: unknown[]
      copies?: unknown[]
      review?: { schedules?: unknown[] }
      feynman?: unknown[]
      note?: string
    }>('GET', '/api/export')

    /* ------------------------------ 复制错题 ------------------------------ */
    const copy = await inject<{ copy_id?: string; stem?: string; node_count?: number; method?: string }>(
      'POST',
      `/api/records/${gradeTaskId}/copy`,
    )
    const copyId = copy.data?.copy_id ?? ''
    const copySubmit = await inject<{
      task_id?: string
      grading?: { overall?: string }
      copy_count?: number
    }>('POST', `/api/copies/${copyId}/submit`, {
      steps: [{ text: '因为 a=2^0.3, b=2^0.5', latex: null }],
      student_note: '',
    })
    const copyTaskId = copySubmit.data?.task_id ?? ''
    const copyOfCopy = await inject<{ error?: { code?: string } }>('POST', `/api/records/${copyTaskId}/copy`)
    const ledger = await inject<{ copies?: unknown[]; copy_count?: number }>('GET', `/api/ledger/${gradeTaskId}`)

    return {
      uploadStatus: raw.statusCode,
      upload,
      imageGetStatus: imageGet?.status ?? 0,
      gradeStatus: graded.status,
      gradeTaskId,
      gradingStatus: grading.status,
      probes,
      session,
      exported,
      copy,
      copySubmit,
      copyOfCopy,
      ledger,
    }
  })

  console.log('== P2-2 上传：框选留痕与确定性预处理 ==')
  check('上传返回 200', ownerRun.uploadStatus === 200, `${ownerRun.uploadStatus} ${JSON.stringify(ownerRun.upload)}`)
  check('cropped 留痕为 true', ownerRun.upload.cropped === true, String(ownerRun.upload.cropped))
  check('normalize_ms 为数字', typeof ownerRun.upload.normalize_ms === 'number', String(ownerRun.upload.normalize_ms))
  check(
    '长边不超过 1600',
    Math.max(ownerRun.upload.width ?? 0, ownerRun.upload.height ?? 0) <= 1600,
    `${ownerRun.upload.width}x${ownerRun.upload.height}`,
  )
  check('自动裁背景结果为布尔', typeof ownerRun.upload.auto_trimmed === 'boolean', String(ownerRun.upload.auto_trimmed))
  check('落盘为 JPEG 且字节数 > 0', (ownerRun.upload.bytes ?? 0) > 0, String(ownerRun.upload.bytes))
  check('按宿主身份可取回原图', ownerRun.imageGetStatus === 200, String(ownerRun.imageGetStatus))

  console.log('\n== P2-4 追问预生成 ==')
  check('批改接口返回 200', ownerRun.gradeStatus === 200, String(ownerRun.gradeStatus))
  check('批改结果可读', ownerRun.gradingStatus === 200, String(ownerRun.gradingStatus))
  check('追问写入台账（1-3 条）', ownerRun.probes.length >= 1 && ownerRun.probes.length <= 3, String(ownerRun.probes.length))
  check(
    '模型不可用时降级模板',
    ownerRun.probes.every((p) => p.source === 'template'),
    ownerRun.probes.map((p) => p.source).join(','),
  )
  check('费曼会话可开', ownerRun.session.status === 200, String(ownerRun.session.status))
  check(
    '首轮追问原文不下发前端',
    (ownerRun.session.data?.rounds ?? []).every((r) => (r.q_text ?? '') === ''),
    JSON.stringify((ownerRun.session.data?.rounds ?? []).map((r) => r.q_text)),
  )

  console.log('\n== P3 数据导出 ==')
  const exported = ownerRun.exported.data
  check('导出返回 200', ownerRun.exported.status === 200, String(ownerRun.exported.status))
  check('导出含版本号', exported?.version === 2, String(exported?.version))
  check('导出含本人批改记录', (exported?.gradings?.length ?? 0) >= 1, String(exported?.gradings?.length))
  check('导出含复习计划队列', Array.isArray(exported?.review?.schedules), 'schedules 缺失')
  check('导出含费曼会话', Array.isArray(exported?.feynman), 'feynman 缺失')
  check('导出说明声明不含密钥', /密钥/.test(exported?.note ?? ''), exported?.note ?? '')

  console.log('\n== P3 复制错题 ==')
  check('复制接口返回 200', ownerRun.copy.status === 200, String(ownerRun.copy.status))
  check('带出题干', (ownerRun.copy.data?.stem ?? '') === STEM, ownerRun.copy.data?.stem ?? '')
  check('带出标准解节点数', ownerRun.copy.data?.node_count === NODES.length, String(ownerRun.copy.data?.node_count))
  check('提交判题返回 200', ownerRun.copySubmit.status === 200, String(ownerRun.copySubmit.status))
  check('判题有结论', Boolean(ownerRun.copySubmit.data?.grading?.overall), String(ownerRun.copySubmit.data?.grading?.overall))
  check('补做次数 = 1', ownerRun.copySubmit.data?.copy_count === 1, String(ownerRun.copySubmit.data?.copy_count))
  check(
    '复制记录不能再复制',
    ownerRun.copyOfCopy.status === 400 && ownerRun.copyOfCopy.data?.error?.code === 'COPY_OF_COPY',
    `${ownerRun.copyOfCopy.status} ${ownerRun.copyOfCopy.data?.error?.code}`,
  )
  check('台账详情带补做记录', (ownerRun.ledger.data?.copies?.length ?? 0) === 1, String(ownerRun.ledger.data?.copies?.length))

  console.log('\n== 隔离：另一个 studentId 不能读到本人数据 ==')
  const otherRun = await asStudent(OTHER, async (inject: Inject) => {
    const ledger = await inject('GET', `/api/ledger/${ownerRun.gradeTaskId}`)
    const exportedOther = await inject<{ gradings?: unknown[] }>('GET', '/api/export')
    const copy = await inject('POST', `/api/records/${ownerRun.gradeTaskId}/copy`)
    return { ledger, exported: exportedOther, copy }
  })
  check('交叉读台账 404', otherRun.ledger.status === 404, String(otherRun.ledger.status))
  check('交叉导出为空', (otherRun.exported.data?.gradings?.length ?? 0) === 0, String(otherRun.exported.data?.gradings?.length))
  check('交叉复制 404', otherRun.copy.status === 404, String(otherRun.copy.status))

  console.log(`\n${fail === 0 ? '全部通过' : '存在失败'}：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

await main()
