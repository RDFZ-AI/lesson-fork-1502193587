import type { ConfirmedStep, SolutionNode } from '../types'
import { alignSteps } from '../grade/align'
import { canonMath, similarity } from '../lib/similarity'
import { equivalent } from './equiv'
import { call, type CallTrace } from '../gateway'

export type JudgeMode = 'rule' | 'verify' | 'compare'
export type NodeVerdict = 'correct' | 'partial' | 'wrong' | 'missing' | 'no_rubric'

export interface NodeJudgementV4 {
  node_id: string
  verdict: NodeVerdict
  evidence: string
  judge_mode: JudgeMode
}

export interface JudgeResult {
  node_judgement: NodeJudgementV4[]
  overall: 'correct' | 'partial' | 'wrong'
}

function cmpSeq(v: string): string[] {
  const t = (v || '').replace(/\\geq|≥/g, '>=').replace(/\\leq|≤/g, '<=').replace(/\\neq|≠/g, '!=')
  return t.match(/>=|<=|!=|[<>=]/g) ?? []
}

function verdictFromScore(score: number): NodeVerdict {
  if (score >= 0.85) return 'correct'
  if (score >= 0.5) return 'partial'
  return 'wrong'
}

/**
 * 节点级判题（V4 §8.4 / C1 / C4）
 *
 * 三档降级：
 *  - rule：公式串/SymPy 等价可直接判 → 不调模型
 *  - verify：有 pass_criteria 但规则判不了（说理/证明）→ 交模型按判据核验
 *  - compare：无判据或模型失败 → 只能标 no_rubric/低置信，禁止自由生成判词
 */
export async function judgeNodes(
  nodes: SolutionNode[],
  steps: ConfirmedStep[],
  opts: { stem?: string; trace?: CallTrace[] } = {},
): Promise<JudgeResult> {
  const al = alignSteps(nodes, steps)
  const out: NodeJudgementV4[] = []
  const pending: { index: number; node: SolutionNode; step: ConfirmedStep; score: number }[] = []

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    const si = al.nodeToStep[i]
    if (si == null) {
      out[i] = { node_id: node.node_id, verdict: 'missing', evidence: '该步骤未作答', judge_mode: 'rule' }
      continue
    }
    const step = steps[si]
    const studentFormula = step.latex ?? ''
    const standardFormula = node.formula ?? ''

    // 比较符方向优先严格判定，避免相似度把 > 与 < 放过
    const so = cmpSeq(studentFormula)
    const to = cmpSeq(standardFormula)
    if (so.length && to.length && so.join('') !== to.join('')) {
      out[i] = { node_id: node.node_id, verdict: 'wrong', evidence: '比较符号方向与标准解不一致', judge_mode: 'rule' }
      continue
    }

    // rule：公式等价（字符串 / SymPy）
    if (studentFormula && standardFormula) {
      const eq = await equivalent(studentFormula, standardFormula)
      if (eq.ok && eq.equivalent) {
        out[i] = {
          node_id: node.node_id,
          verdict: 'correct',
          evidence: `公式与标准解等价（${eq.method === 'sympy' ? 'SymPy 判定' : '字符串归一'}）`,
          judge_mode: 'rule',
        }
        continue
      }
      if (eq.ok && eq.equivalent === false) {
        // 明确不等价：仍要参考目标动作，不能只看公式
        out[i] = {
          node_id: node.node_id,
          verdict: 'wrong',
          evidence: `公式与标准解不等价（SymPy 判定）：${studentFormula} ≠ ${standardFormula}`,
          judge_mode: 'rule',
        }
        continue
      }
    }

    // 没有 pass_criteria → 不判分
    if (!node.pass_criteria) {
      out[i] = {
        node_id: node.node_id,
        verdict: 'no_rubric',
        evidence: '该节点缺少判据（pass_criteria），按 V4 规则不判分',
        judge_mode: 'compare',
      }
      continue
    }

    pending.push({ index: i, node, step, score: al.nodeScore[i] })
  }

  // verify：一次调用批量核验所有待判节点
  if (pending.length) {
    try {
      const payload = {
        stem: opts.stem ?? '',
        items: pending.map((p, k) => ({
          k,
          goal: p.node.goal,
          formula: p.node.formula,
          pass_criteria: p.node.pass_criteria,
          student_text: p.step.text,
          student_latex: p.step.latex ?? '',
        })),
      }
      const res = await call<{ verdicts: { k: number; verdict: string; evidence: string }[] }>(
        'reason',
        {
          payload: JSON.stringify(payload),
          prompt:
            '你是按判据逐条判题的执行器。只依据给定的 pass_criteria 判断学生对/部分对/错，' +
            '不得自由发挥判词。输出 JSON：{"verdicts":[{"k":0,"verdict":"correct|partial|wrong","evidence":"引用判据的短句"}]}。' +
            '证据不足时 verdict 用 partial 并在 evidence 写明缺什么。',
        },
        opts.trace ?? [],
      )
      const byK = new Map((res.verdicts ?? []).map((v) => [v.k, v]))
      pending.forEach((p, k) => {
        const v = byK.get(k)
        const verdict = (['correct', 'partial', 'wrong'] as const).includes(v?.verdict as any)
          ? (v!.verdict as NodeVerdict)
          : verdictFromScore(p.score)
        out[p.index] = {
          node_id: p.node.node_id,
          verdict,
          evidence: v?.evidence || `按判据核验；相似度 ${(p.score * 100).toFixed(0)}%`,
          judge_mode: 'verify',
        }
      })
    } catch {
      // 模型失败 → compare 兜底，标低置信
      pending.forEach((p) => {
        const score = similarity(p.node.formula, p.step.latex ?? p.step.text)
        out[p.index] = {
          node_id: p.node.node_id,
          verdict: verdictFromScore(score),
          evidence: `模型核验失败，回退到文本比对（低置信），相似度 ${(score * 100).toFixed(0)}%`,
          judge_mode: 'compare',
        }
      })
    }
  }

  const filled = nodes.map(
    (n, i) =>
      out[i] ?? {
        node_id: n.node_id,
        verdict: 'no_rubric' as NodeVerdict,
        evidence: '未产出判定',
        judge_mode: 'compare' as JudgeMode,
      },
  )

  const wrongCount = filled.filter((j) => j.verdict === 'wrong' || j.verdict === 'missing').length
  const partialCount = filled.filter((j) => j.verdict === 'partial' || j.verdict === 'no_rubric').length
  const overall = wrongCount > 0 ? 'wrong' : partialCount > 0 ? 'partial' : 'correct'

  return { node_judgement: filled, overall }
}

/** 便于单测/调试：纯规则判一个节点 */
export function ruleJudge(node: SolutionNode, step: ConfirmedStep | null): NodeJudgementV4 {
  if (!step) return { node_id: node.node_id, verdict: 'missing', evidence: '未作答', judge_mode: 'rule' }
  const a = canonMath(step.latex ?? '')
  const b = canonMath(node.formula ?? '')
  if (a && b && a === b) {
    return { node_id: node.node_id, verdict: 'correct', evidence: '公式一致', judge_mode: 'rule' }
  }
  return {
    node_id: node.node_id,
    verdict: 'partial',
    evidence: '规则无法判定，需要模型按判据核验',
    judge_mode: 'compare',
  }
}
