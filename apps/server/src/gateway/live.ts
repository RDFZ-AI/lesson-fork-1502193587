import sharp from 'sharp'
import { ApiError } from '../lib/errors'
import { lessonRequests, type ModelMessage } from '../host'
import { completeForRole } from '../model-providers'
import { ERROR_LABELS } from '../types'
import { OCR_SYSTEM_PROMPT, isDegenerateOcrText, normalizeModelText, textToOcrOutput } from '../modules/ocr-text'
import type { ErrorLabel, OcrBlock, OcrFormula, RemovedMark, SolutionNode, VisionStep } from '../types'
import type { OcrOutput, VisionOutput } from './mock'

const reqSignal = () => lessonRequests.getStore()?.request.signal
const JSON_ONLY = '只输出一个 JSON 对象，不要输出解释、不要使用 Markdown 代码块。'
type ImageInput = { imageBase64: string; mime: string; timeoutMs: number }
function imageMessage(input: ImageInput, text: string): ModelMessage {
  return { role: 'user', content: [{ type: 'text', text }, { type: 'image', image: { data: input.imageBase64, mimeType: input.mime } }] }
}
/** 截断修复：补齐未闭合的字符串与括号，仅用于"输出被 max_tokens 截断"这一类情况 */
function balanceJson(src: string): string {
  let out = src
  let inStr = false
  let esc = false
  const stack: string[] = []
  for (const ch of out) {
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{' || ch === '[') stack.push(ch)
    else if (ch === '}' || ch === ']') stack.pop()
  }
  if (inStr) out += '"'
  while (stack.length) out += stack.pop() === '{' ? '}' : ']'
  return out
}

/**
 * 宿主模型的输出格式不稳定（围栏、前后缀说明、被 max_tokens 截断），
 * 这里依次尝试：纯 JSON 片段 → 从首个 { 起做截断修复 → 整段截断修复。
 */
function parseJsonObject(text: string): any {
  const raw = String(text ?? '')
    .replace(/^\s*```(?:json)?/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  const candidates = [
    start >= 0 && end > start ? raw.slice(start, end + 1) : '',
    start >= 0 ? balanceJson(raw.slice(start)) : '',
    balanceJson(raw),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { return JSON.parse(candidate) } catch { /* 试下一个 */ }
  }
  throw new ApiError(502, 'MODEL_BAD_OUTPUT', '模型输出 JSON 解析失败')
}
function num(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}
function bboxOf(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length < 4) return null
  return [num(value[0], 0), num(value[1], 0), num(value[2], 0), num(value[3], 0)]
}
function structuredOcrOrNull(text: string): OcrOutput | null {
  if (!text.includes('{') || !text.includes('}')) return null
  try {
    const raw = parseJsonObject(text)
    if (!Array.isArray(raw?.stem) || !Array.isArray(raw?.formulas)) return null
    const stem: OcrBlock[] = []
    const formulas: OcrFormula[] = []
    raw.stem.forEach((b: any, i: number) => {
      const bbox = bboxOf(b?.bbox)
      if (bbox) stem.push({ id: String(b?.id ?? `b${i + 1}`), type: 'stem', text: String(b?.text ?? ''), bbox, conf: num(b?.conf, 0.5) })
    })
    raw.formulas.forEach((f: any, i: number) => {
      const bbox = bboxOf(f?.bbox)
      if (bbox) formulas.push({ id: String(f?.id ?? `f${i + 1}`), latex: String(f?.latex ?? ''), bbox, conf: num(f?.conf, 0.5) })
    })
    if (!stem.length && !formulas.length) return null
    return { stem, formulas, layout: { regions: [] }, layout_source: 'model', conf_source: 'model' }
  } catch { return null }
}
async function assertNotBlank(imageBase64: string): Promise<void> {
  const { data, info } = await sharp(Buffer.from(imageBase64, 'base64')).greyscale()
    .resize({ width: 400, withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true })
  let dark = 0
  for (const value of data) if (value < 200) dark++
  if (dark / (info.width * info.height) < 0.0015) {
    throw new ApiError(400, 'OCR_BLANK_IMAGE', '图片近乎空白，没有可识别的印刷体内容', '请重新拍摄：让题目占满画面、避免逆光或纯白纸张')
  }
}
export async function liveOcr(input: ImageInput): Promise<OcrOutput> {
  await assertNotBlank(input.imageBase64)
  const content = await completeForRole('ocr', [
    { role: 'system', content: OCR_SYSTEM_PROMPT },
    imageMessage(input, '转写图片中的印刷体文字与公式。'),
  ], 2000, input.timeoutMs, { signal: reqSignal() })
  const text = normalizeModelText(content)
  const structured = structuredOcrOrNull(text)
  if (structured) return structured
  if (isDegenerateOcrText(text)) throw new ApiError(502, 'OCR_DEGENERATE', 'OCR 输出退化（重复符号），判定为无效识别', '已自动切换视觉兜底；若持续出现，请稍后重试')
  const out = textToOcrOutput(text)
  if (!out.stem.length && !out.formulas.length) throw new ApiError(502, 'OCR_EMPTY_OUTPUT', 'OCR 未识别出题干或公式')
  return out
}
const VISION_SYSTEM =
  '你是手写解题过程识别引擎。图片可能整体被旋转（0/90/180/270 度），请按文字实际方向阅读，不要按画面方向。' +
  '逐行切片学生的书写步骤，保留原始写法，不要纠正错误、不要补全步骤。' +
  '被划掉/涂改的内容放进 removed_marks，不要混入 steps。只输出一个 JSON 对象，禁止在 steps 里再嵌套 steps。' + JSON_ONLY

const VISION_USER =
  '按此 schema 输出：{"steps":[{"idx":1,"text":"","latex":"","bbox":[x,y,w,h],"readable":true,"conf":0.8,' +
  '"status":"verified"}],"removed_marks":[{"idx":1,"reason":"crossed_out","text":"","bbox":[x,y,w,h]}]}。' +
  '公式用 LaTeX；看不清的步骤 readable=false、conf<0.4。'

export async function liveVision(input: ImageInput): Promise<VisionOutput> {
  const content = await completeForRole('vision', [
    { role: 'system', content: VISION_SYSTEM },
    imageMessage(input, VISION_USER),
  ], 8000, input.timeoutMs, { signal: reqSignal() })
  const raw = parseJsonObject(content)
  if (!Array.isArray(raw?.steps)) throw new ApiError(502, 'MODEL_BAD_OUTPUT', '手写识别输出缺少 steps 数组')
  const steps: VisionStep[] = raw.steps.map((s: any, i: number) => {
    const readable = s?.readable !== false
    const conf = num(s?.conf, readable ? 0.75 : 0.3)
    return { idx: i + 1, text: String(s?.text ?? ''), latex: typeof s?.latex === 'string' && s.latex.trim() ? s.latex : null,
      bbox: bboxOf(s?.bbox), readable, conf, status: !readable ? 'unreadable' : conf < 0.6 ? 'conflict' : 'verified' }
  })
  const removed_marks: RemovedMark[] = Array.isArray(raw?.removed_marks) ? raw.removed_marks.map((r: any, i: number) => ({
    idx: i + 1, reason: r?.reason === 'draft' || r?.reason === 'margin' ? r.reason : 'crossed_out', text: String(r?.text ?? ''), bbox: bboxOf(r?.bbox),
  })) : []
  return { steps, removed_marks }
}
export async function liveReason(input: { stemText: string; timeoutMs: number }): Promise<{
  solution: { method: string; nodes: SolutionNode[]; answer: string }; derivation: { text: string; latex: string | null }[]
}> {
  const content = await completeForRole('reason', [
    { role: 'system', content: '你是高中数学解题助手。只根据题目已知条件作答；证据不足时把 confidence 设为 0.3 并在 basis 说明缺什么，禁止编造条件。' + JSON_ONLY },
    { role: 'user', content: `题目：${input.stemText}\n\n按此 schema 输出：{"method":"","answer":"LaTeX","nodes":[{"node_id":"n1","goal":"","formula":"LaTeX","depends_on":[],"common_errors":["概念误用"]}],"derivation":[{"text":"","latex":""}],"confidence":0.8,"basis":""}。nodes 3-7 个，common_errors 只能取：` + ERROR_LABELS.join('、') + '。' },
  ], 4000, input.timeoutMs, { signal: reqSignal() })
  const raw = parseJsonObject(content)
  if (!Array.isArray(raw?.nodes) || !raw.nodes.length) throw new ApiError(502, 'MODEL_BAD_OUTPUT', '解题输出缺少 nodes')
  const nodes: SolutionNode[] = raw.nodes.slice(0, 7).map((n: any, i: number) => ({ node_id: String(n?.node_id ?? `n${i + 1}`),
    goal: String(n?.goal ?? ''), formula: String(n?.formula ?? ''), depends_on: Array.isArray(n?.depends_on) ? n.depends_on.map(String) : [],
    common_errors: Array.isArray(n?.common_errors) ? n.common_errors.filter((x: string) => (ERROR_LABELS as string[]).includes(x)).slice(0, 2) : [] }))
  nodes.forEach(n => { if (!n.common_errors.length) n.common_errors = ['跳步'] as ErrorLabel[] })
  return { solution: { method: String(raw?.method ?? '模型独立解答'), nodes, answer: String(raw?.answer ?? '') },
    derivation: Array.isArray(raw?.derivation) ? raw.derivation.map((d: any) => ({ text: String(d?.text ?? ''), latex: typeof d?.latex === 'string' ? d.latex : null })) : [] }
}
export async function liveFeynman(input: { prompt: string; payload: string; timeoutMs: number }): Promise<any> {
  return parseJsonObject(await completeForRole('feynman', [
    { role: 'system', content: input.prompt }, { role: 'user', content: input.payload },
  ], 2000, input.timeoutMs, { signal: reqSignal() }))
}

/**
 * 费曼追问生成：首次批改时生成，存入 feynman_probes，默认不对用户展示原文。
 * 只接收结构化上下文，不传图片、不传账号信息。
 */
const PROBE_SYSTEM =
  '你在为一道错题设计"追问"，用途是检验学生是否真的理解，而不是让学生复述答案。' +
  '追问要直击：①本次错误所在步骤的错因；②这一步的关键思路；③本题难点。' +
  '每条 ≤60 字、第一人称、口语化，禁止"请解释/请说明/请指出/请回答"。' +
  '同时给出 target_error（七类错因之一）、key_idea（这一步为什么必须这么做）、difficulty（1-3）。' + JSON_ONLY

export async function liveFeynmanProbe(input: { payload: string; timeoutMs: number }): Promise<{
  probes: { probe_text: string; target_error: string; key_idea: string; difficulty: number; probe_type: string }[]
}> {
  const content = await completeForRole('feynman_probe', [
    { role: 'system', content: PROBE_SYSTEM },
    {
      role: 'user',
      content:
        `上下文：${input.payload}\n\n按此 schema 输出：{"probes":[{"probe_text":"","target_error":"概念误用",` +
        '"key_idea":"","difficulty":2,"probe_type":"causality"}]}。probe_type 取：counterexample/boundary/causality/transfer；' +
        'target_error 只能取：' + ERROR_LABELS.join('、') + '。最多 3 条。',
    },
  ], 2000, input.timeoutMs, { signal: reqSignal() })
  const raw = parseJsonObject(content)
  const rows = Array.isArray(raw?.probes) ? raw.probes : []
  const probes = rows
    .map((p: any) => ({
      probe_text: String(p?.probe_text ?? '').trim(),
      target_error: String(p?.target_error ?? '').trim(),
      key_idea: String(p?.key_idea ?? '').trim(),
      difficulty: Math.min(3, Math.max(1, Number(p?.difficulty) || 2)),
      probe_type: String(p?.probe_type ?? 'causality'),
    }))
    .filter((p: { probe_text: string }) => p.probe_text)
    .slice(0, 3)
  if (!probes.length) throw new ApiError(502, 'MODEL_BAD_OUTPUT', '追问生成结果为空')
  return { probes }
}
export async function liveOcrFallback(input: ImageInput): Promise<OcrOutput> {
  const content = await completeForRole('ocr_fallback', [
    { role: 'system', content: '你是试卷版面与公式 OCR 引擎。只识别印刷体题干与公式，不识别手写。只输出 JSON。无法辨认处把 conf 设为 0.3 以下，禁止猜测补全。' },
    imageMessage(input, '输出 {"stem":[{"id":"b1","type":"stem","text":"","bbox":[x,y,w,h],"conf":0.9}],"formulas":[{"id":"f1","latex":"","bbox":[x,y,w,h],"conf":0.9}],"layout":{"regions":[]}}'),
  ], 4000, input.timeoutMs, { signal: reqSignal() })
  const parsed = structuredOcrOrNull(content)
  if (!parsed) throw new ApiError(502, 'OCR_FALLBACK_EMPTY', '视觉兜底也未识别出题干')
  return { ...parsed, fallback: 'glm' }
}
