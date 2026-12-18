/**
 * BUG-02 掌握态规则单测：在独立 DATA_DIR 中直接驱动存储，验证三态与单轮会话。
 * 由 qa-fixes.ts 以子进程方式调用（避免与运行中的服务争用同一数据目录）。
 */
import { repo } from '../apps/server/src/store/db'
import { stateOf } from '../apps/server/src/routes/ledger'

const now = new Date().toISOString()
const owner = 'u_demo'

function seedGrading(taskId: string) {
  repo.insertGrading(
    {
      task_id: taskId,
      confirm_id: `cfm_${taskId}`,
      owner_id: owner,
      created_at: now,
      derivation: [],
      result: {
        task_id: taskId,
        node_judgement: [{ node_id: 'n1', verdict: 'wrong', evidence: 'x' }],
        overall: 'wrong',
        error_localization: { primary_label: '概念误用', first_error_step: 1, reason: 'x', confidence: 0.8 },
        secondary_errors: [],
        answer_latex: 'x',
        method: 'm',
        skeleton: [],
        full_derivation_locked: true,
        provenance: { question_id: null, source_type: 'model_solution', notice: null },
        meta: { model_trace: [], low_confidence: false },
      } as any,
    },
    'stmt',
  )
}

function state(rec: any) {
  repo.upsertState({
    owner_id: owner,
    scope: 'question',
    target_id: rec.task,
    state: rec.state,
    mastery_confidence: rec.p ?? null,
    consecutive_fail: 0,
    memorized_flag: false,
    updated_at: now,
  })
  return stateOf(rec.task, owner)
}

let failed = 0
function check(name: string, ok: boolean, extra = '') {
  if (!ok) failed++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? ' · ' + extra : ''}`)
}

// 1) 首次批改判错，但 review_states 已写 mastered → 台账必须是已掌握
seedGrading('g_mastered')
const m = state({ task: 'g_mastered', state: 'mastered', p: 0.9 })
check('错题经检验后 mastered（不看首次批改）', m.state === 'mastered', m.state)

// 2) 低置信 → 未判定
seedGrading('g_pending')
const p = state({ task: 'g_pending', state: 'pending', p: null })
check('低置信保持 pending', p.state === 'pending', p.state)

// 3) 未讲清 → 待加强
seedGrading('g_reviewing')
const r = state({ task: 'g_reviewing', state: 'reviewing', p: 0.5 })
check('未讲清为 reviewing', r.state === 'reviewing', r.state)

// 4) 无 review_states、但有单轮会话且 mastered → 推导 mastered
seedGrading('g_single')
repo.insertSession({
  session_id: 's_single',
  owner_id: owner,
  grade_task_id: 'g_single',
  template_version: 'feynman-tpl-2.0.0',
  rounds_planned: 1,
  rounds_done: 1,
  state: 'mastered',
  mastery_probability: 0.9,
  memorized_recitation: false,
  patched: false,
  created_at: now,
  updated_at: now,
} as any)
repo.insertRound({
  round_id: 'r_single',
  session_id: 's_single',
  idx: 1,
  round_kind: 'ask',
  q_template_id: 'T1',
  q_text: 'q',
  a_text: 'a',
  input_mode: 'text',
  score: null,
  verdict: 'mastered',
  effective_verdict: 'mastered',
  jargon_flag: false,
  gap: null,
  created_at: now,
} as any)
const s = stateOf('g_single', owner)
check('单轮会话可判 mastered', s.state === 'mastered', s.state)

repo.close()
console.log(failed === 0 ? '\n✓ 掌握态规则全部通过' : `\n✗ ${failed} 条失败`)
process.exit(failed === 0 ? 0 : 1)
