import type { ErrorLabel } from '../../types'

/**
 * 费曼追问模板库（V4 §8.7，自行设计版，版本 feynman-tpl-2.0.0）
 *
 * 硬要求：第一人称、≤60 字、至少含 1 个来自本题的 verbatim 取数、
 * 禁考官句式（请解释/请说明/请指出/请回答）、模型只填槽不写句子。
 */

export type ProbeType = 'counterexample' | 'boundary' | 'causality' | 'transfer'
export type TemplateKind = 'ask' | 'reask' | 'fallback'

export interface TemplateSlots {
  goal: string
  formula: string
  student_action: string
  expected_action: string
  misconception: string
  mutation_from: string
  mutation_to: string
  prior_answer: string
  confusion_phrase: string
  jargon_word: string
  answer: string
}

export interface TemplateDef {
  id: string
  kind: TemplateKind
  probe: ProbeType | null
  /** 槽位按顺序拼装；可选槽用 () 包裹 */
  body: string
  /** 该模板依赖的槽位，渲染时必须非空 */
  requires: (keyof TemplateSlots)[]
}

export const FORBIDDEN_PHRASES = ['请解释', '请说明', '请指出', '请回答']
export const MAX_QUESTION_CHARS = 60

/** 七类错因 → 提问方向 */
export const LABEL_TO_PROBE: Record<ErrorLabel, ProbeType> = {
  概念误用: 'counterexample',
  条件遗漏: 'boundary',
  公式误用: 'causality',
  符号错误: 'causality',
  跳步: 'causality',
  计算失误: 'transfer',
  审题偏差: 'boundary',
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'A1_COUNTER',
    kind: 'ask',
    probe: 'counterexample',
    body: '我没太懂「{goal}」。我按「{misconception}」想的，这样为什么不行？',
    requires: ['goal', 'misconception'],
  },
  {
    id: 'A2_BOUNDARY',
    kind: 'ask',
    probe: 'boundary',
    body: '如果题里把 {mutation_from} 换成 {mutation_to}，「{goal}」还成立吗？我拿不准。',
    requires: ['goal', 'mutation_from', 'mutation_to'],
  },
  {
    id: 'A3_CAUSAL',
    kind: 'ask',
    probe: 'causality',
    body: '我没跟上「{goal}」这一步。你说「{student_action}」，怎么就推到「{formula}」了？',
    requires: ['goal', 'student_action', 'formula'],
  },
  {
    id: 'A4_TRANSFER',
    kind: 'ask',
    probe: 'transfer',
    body: '我换个数字就懵了：把 {mutation_from} 换成 {mutation_to}，「{goal}」还一样做吗？',
    requires: ['goal', 'mutation_from', 'mutation_to'],
  },
  {
    id: 'T5_REASK',
    kind: 'reask',
    probe: null,
    body: '刚才你说「{prior_answer}」，我还是没懂{confusion_phrase}。就这一点再讲一遍行吗？{jargon_word}',
    requires: ['goal', 'prior_answer'],
  },
  {
    id: 'T0_FALLBACK',
    kind: 'fallback',
    probe: null,
    body: '我没学过这道题。你能用大白话讲讲「{goal}」为什么要这么做吗？',
    requires: ['goal'],
  },
]

const TEMPLATE_MAP = new Map(TEMPLATES.map((t) => [t.id, t]))

/** 槽位裁剪：保证问句总长可控，且留出 verbatim 片段 */
function clip(s: string, max: number): string {
  const t = (s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/** 步骤目标常带括号补充，问句里去掉以免出现半截括号 */
function cleanGoal(s: string): string {
  return (s ?? '').replace(/[（(][^）)]*[）)]/g, '').replace(/[，。；;、]+$/, '').trim()
}

export function normalizeSlots(raw: Partial<TemplateSlots>): TemplateSlots {
  return {
    goal: clip(cleanGoal(raw.goal ?? ''), 22),
    formula: clip(raw.formula ?? '', 26),
    student_action: clip(raw.student_action ?? '', 18),
    expected_action: clip(raw.expected_action ?? '', 22),
    misconception: clip(raw.misconception ?? '直接代公式就行', 22),
    mutation_from: clip(raw.mutation_from ?? '这个条件', 10),
    mutation_to: clip(raw.mutation_to ?? '另一个数', 10),
    prior_answer: clip(raw.prior_answer ?? '', 12),
    confusion_phrase: clip(raw.confusion_phrase ?? '这一步的因果关系', 10),
    jargon_word: raw.jargon_word ? `别用「${clip(raw.jargon_word, 6)}」这个词，用大白话说。` : '',
    answer: clip(raw.answer ?? '', 20),
  }
}

export function renderTemplate(id: string, slots: TemplateSlots): { text: string; templateId: string; missing: string[] } {
  const tpl = TEMPLATE_MAP.get(id) ?? TEMPLATE_MAP.get('T0_FALLBACK')!
  const missing = tpl.requires.filter((k) => !slots[k])
  const text = tpl.body.replace(/\{(\w+)\}/g, (_, k: keyof TemplateSlots) => (slots[k] ?? '').toString())
  return { text, templateId: tpl.id, missing }
}

export interface ValidationResult {
  ok: boolean
  reasons: string[]
}

/** 槽位校验（§8.7.2）：长度、人称、禁句式、verbatim 取数 */
export function validateQuestion(text: string, slots: TemplateSlots): ValidationResult {
  const reasons: string[] = []
  if (!text.includes('我')) reasons.push('缺少第一人称')
  if ([...text].length > MAX_QUESTION_CHARS) reasons.push(`超过 ${MAX_QUESTION_CHARS} 字`)
  for (const p of FORBIDDEN_PHRASES) if (text.includes(p)) reasons.push(`出现考官句式「${p}」`)

  const candidates = [slots.goal, slots.student_action, slots.formula, slots.misconception, slots.mutation_to, slots.prior_answer]
    .filter((s) => s && s.length >= 2)
  if (!candidates.some((s) => text.includes(s))) reasons.push('缺少本题 verbatim 取数')

  return { ok: reasons.length === 0, reasons }
}

/**
 * 渲染 + 校验 + 降级链：首选 → 同方向次选 → T0。
 * 永远有兜底，永远不给学生看半成品。
 */
export function renderWithFallback(
  preferred: string[],
  slots: TemplateSlots,
): { text: string; templateId: string; degraded: boolean; reasons: string[] } {
  const reasons: string[] = []
  for (const id of preferred) {
    const r = renderTemplate(id, slots)
    if (r.missing.length) {
      reasons.push(`${id} 缺槽位 ${r.missing.join(',')}`)
      continue
    }
    const v = validateQuestion(r.text, slots)
    if (v.ok) return { text: r.text, templateId: r.templateId, degraded: reasons.length > 0, reasons }
    reasons.push(`${id} 校验失败：${v.reasons.join('；')}`)
  }
  const fallback = renderTemplate('T0_FALLBACK', slots)
  const v = validateQuestion(fallback.text, slots)
  return {
    text: fallback.text,
    templateId: fallback.templateId,
    degraded: true,
    reasons: v.ok ? reasons : [...reasons, '兜底模板也未通过校验'],
  }
}

/** 第一轮模板候选：按错因方向取首选，缺槽位时退到同方向其它模板 */
export function askCandidates(label: ErrorLabel | null): string[] {
  if (!label) return ['T0_FALLBACK']
  const probe = LABEL_TO_PROBE[label]
  const byProbe = TEMPLATES.filter((t) => t.kind === 'ask' && t.probe === probe).map((t) => t.id)
  const others = TEMPLATES.filter((t) => t.kind === 'ask' && t.probe !== probe).map((t) => t.id)
  return [...byProbe, ...others, 'T0_FALLBACK']
}

/** 第二轮模板：固定 T5（重讲），无法渲染时退 T0 */
export function reaskCandidates(): string[] {
  return ['T5_REASK', 'T0_FALLBACK']
}

/** 最弱维度 → 一句"我没懂什么" */
export function confusionPhrase(weak: keyof Omit<TemplateSlots, 'confusion_phrase'> | string): string {
  switch (weak) {
    case 'concept':
      return '这一步到底用了什么概念'
    case 'condition':
      return '这个条件为什么必须满足'
    case 'completeness':
      return '这一步还差哪些动作'
    default:
      return '它是怎么推到下一步的'
  }
}
