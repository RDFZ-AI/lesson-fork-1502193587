import { call, type CallTrace } from '../../gateway'
import { repo, type FeynmanProbeRec } from '../../store/db'
import { newId, nowIso } from '../../lib/util'
import type { ErrorLabel, GradeResult, SolutionNode } from '../../types'
import { LABEL_TO_PROBE, normalizeSlots, renderWithFallback } from './templates'

/**
 * 费曼追问生成（下一迭代 C1）
 *
 * 口径：
 * - 触发时机：首次批改落库时（与批改同一写入批次），不是"点讲给同学听"时；
 * - 生成方式：优先 AI（role=feynman_probe）；模型不可用/输出不合格时退回模板，并标 source=template；
 * - 存储：写入 feynman_probes，归属 grade_task_id；原文只服务端可见，API 一律不下发；
 * - 内容要求：直击本次错误点、该步关键思路与本题难点（喂给生成器的上下文里已带首错步、错因、判据）。
 */
export interface ProbeContext {
  ownerId: string
  gradeTaskId: string
  questionId: string | null
  stem: string
  grading: GradeResult
  nodes: SolutionNode[]
}

export async function ensureProbes(ctx: ProbeContext, trace: CallTrace[]): Promise<FeynmanProbeRec[]> {
  if (repo.hasProbes(ctx.ownerId, ctx.gradeTaskId)) return repo.listProbes(ctx.ownerId, ctx.gradeTaskId)

  const created = await generate(ctx, trace)
  for (const p of created) repo.insertProbe(p)
  return created
}

async function generate(ctx: ProbeContext, trace: CallTrace[]): Promise<FeynmanProbeRec[]> {
  const el = ctx.grading.error_localization
  const label = (el.primary_label ?? null) as ErrorLabel | null
  const badNode =
    ctx.nodes.find((n) => el.first_error_step != null && n.goal === el.expected_action) ??
    ctx.nodes[Math.max(0, (el.first_error_step ?? 1) - 1)] ??
    ctx.nodes[0]

  const payload = JSON.stringify({
    stem: String(ctx.stem ?? '').slice(0, 600),
    first_error_step: el.first_error_step,
    student_action: String(el.student_action ?? '').slice(0, 200),
    expected_action: String(el.expected_action ?? '').slice(0, 200),
    expected_formula: String(el.expected_formula ?? '').slice(0, 200),
    primary_label: label,
    basis: String(el.basis ?? '').slice(0, 200),
    node: badNode
      ? {
          goal: badNode.goal,
          formula: badNode.formula,
          pass_criteria: badNode.pass_criteria ?? null,
          misconceptions: (badNode.misconceptions ?? []).map((m) => m.claim),
        }
      : null,
  })

  try {
    const out = await call<{
      probes: { probe_text: string; target_error: string; key_idea: string; difficulty: number; probe_type: string }[]
    }>('feynman_probe', { probeContext: payload }, trace)
    const rows = Array.isArray(out?.probes) ? out.probes : []
    if (rows.length) {
      return rows.slice(0, 3).map((p) => ({
        probe_id: newId('fp'),
        owner_id: ctx.ownerId,
        grade_task_id: ctx.gradeTaskId,
        question_id: ctx.questionId,
        probe_text: String(p.probe_text ?? '').slice(0, 120),
        target_error: String(p.target_error ?? label ?? '跳步'),
        key_idea: String(p.key_idea ?? badNode?.pass_criteria ?? '').slice(0, 200),
        difficulty: (Math.min(3, Math.max(1, Number(p.difficulty) || 2)) as 1 | 2 | 3),
        probe_type: String(p.probe_type ?? 'causality'),
        source: 'ai',
        template_id: null,
        created_at: nowIso(),
      }))
    }
  } catch {
    /* 生成失败不阻断批改：退回模板并标注 */
  }
  return templateProbes(ctx, label, badNode)
}

/** 模板兜底：用现有模板填槽生成，内容同样只进台账，不直接展示 */
function templateProbes(ctx: ProbeContext, label: ErrorLabel | null, node: SolutionNode | undefined): FeynmanProbeRec[] {
  const el = ctx.grading.error_localization
  const mutation = node?.mutation_candidates?.[0]
  const slots = normalizeSlots({
    goal: node?.goal ?? el.expected_action ?? '这道题的关键一步',
    formula: node?.formula ?? el.expected_formula ?? '',
    student_action: el.student_action ?? '',
    expected_action: el.expected_action ?? '',
    misconception: node?.misconceptions?.[0]?.claim ?? '',
    mutation_from: mutation?.from ?? '题里的条件',
    mutation_to: mutation?.to ?? '换一个数',
    answer: ctx.grading.answer_latex,
  })
  const rendered = renderWithFallback(
    label ? ['A3_CAUSAL', 'A1_COUNTER', 'A2_BOUNDARY', 'A4_TRANSFER', 'T0_FALLBACK'] : ['T0_FALLBACK'],
    slots,
  )
  return [
    {
      probe_id: newId('fp'),
      owner_id: ctx.ownerId,
      grade_task_id: ctx.gradeTaskId,
      question_id: ctx.questionId,
      probe_text: rendered.text.slice(0, 120),
      target_error: label ?? '跳步',
      key_idea: (node?.pass_criteria ?? node?.goal ?? '').slice(0, 200),
      difficulty: 2,
      probe_type: probeOf(rendered.templateId),
      source: 'template',
      template_id: rendered.templateId,
      created_at: nowIso(),
    },
  ]
}

function probeOf(templateId: string): string {
  const map: Record<string, string> = {
    A1_COUNTER: 'counterexample',
    A2_BOUNDARY: 'boundary',
    A3_CAUSAL: 'causality',
    A4_TRANSFER: 'transfer',
  }
  return map[templateId] ?? 'causality'
}

export const __labelToProbe = LABEL_TO_PROBE
