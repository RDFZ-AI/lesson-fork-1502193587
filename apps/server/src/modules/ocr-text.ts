import type { OcrBlock, OcrFormula, OcrOutput } from '../types'

/**
 * DeepSeek-OCR 只返回"纯文本 / Markdown"，不返回 JSON、逐块 bbox 与置信度。
 * 这里把它的文本输出适配成 §9.1 的 OcrOutput：
 * - bbox 一律置零，并在 layout_source 标 'none'（不估算、不伪造坐标）；
 * - conf 为中性占位 0.5，并在 conf_source 标 'none'（不代表模型真实置信度）；
 * - 版面区域为空，下游按"未提供版面"降级处理。
 */

/** liveOcr 与验证脚本共用的系统提示词（改这里即可同时生效） */
export const OCR_SYSTEM_PROMPT =
  '你是试卷 OCR 引擎。只转写图片中的文字，按阅读顺序逐行输出；' +
  '不要输出 JSON、不要加标题、编号或解释，不要使用 Markdown 代码块。' +
  '数学公式用 LaTeX 行内写法 \\(...\\)。' +
  '严格逐字转写，注意区分：lg 是字母 l 加 g（不是数字 1），log 是 l-o-g。' +
  '不要输出页眉、页脚与页码。'

const HEADER_LINE = /(错题订正|第\s*\d+\s*页|^\s*数学\s*[·•]\s*|^\s*—\s*\d+\s*—\s*$)/

/** 去掉代码围栏、BOM、行首标点噪声 */
export function normalizeModelText(raw: string): string {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/```[a-zA-Z]*\s*/g, '')
    .replace(/```/g, '')
    .replace(/^[.。,，·\s]+/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
}

/**
 * 退化输出判定：DeepSeek-OCR 在部分图片上会持续输出重复符号（实测为 "}"）。
 * 这类输出必须判为无效并走上游兜底，不能当题干返回给学生。
 */
export function isDegenerateOcrText(raw: string): boolean {
  const compact = normalizeModelText(raw).replace(/\s+/g, '')
  if (compact.length < 2) return true
  if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(compact)) return true

  const counts = new Map<string, number>()
  for (const ch of compact) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  const top = Math.max(...counts.values())
  if (top / compact.length > 0.5) return true

  // 无中文且无数学常见字符，视为噪声
  if (!/[\u4e00-\u9fa5]/.test(compact) && !/[=+\-×÷<>^]/.test(compact)) return true
  return false
}

/** 提取一行里的 LaTeX 片段（支持 \(...\)、\[...\]、$...$、$$...$$） */
export function extractLatex(line: string): string[] {
  const out: string[] = []
  const patterns = [/\\\[([\s\S]+?)\\\]/g, /\\\(([\s\S]+?)\\\)/g, /\$\$([\s\S]+?)\$\$/g, /\$([^$]+?)\$/g]
  for (const re of patterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(line))) {
      const v = m[1].trim()
      if (v) out.push(v)
    }
  }
  return out
}

/** 去掉 LaTeX 定界符，保留内容（题库检索按文本匹配，保留公式本体更有利） */
function stripDelimiters(line: string): string {
  return line
    .replace(/\\\[|\\\]|\\\(|\\\)/g, '')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .trim()
}

export function textToOcrOutput(raw: string): OcrOutput {
  const lines = normalizeModelText(raw)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !HEADER_LINE.test(l))

  const stem: OcrBlock[] = []
  const formulas: OcrFormula[] = []
  const noBBox: [number, number, number, number] = [0, 0, 0, 0]

  lines.forEach((line, i) => {
    const id = `b${i + 1}`
    const plain = stripDelimiters(line)
    if (plain) {
      stem.push({ id, type: 'stem', text: plain, bbox: noBBox, conf: 0.5 })
    }
    const ltx = extractLatex(line)
    // 纯公式行（无中文、含等号/关系符）也记为公式，便于双通道互校取数
    if (!ltx.length && !/[\u4e00-\u9fa5]/.test(line) && /[=<>]/.test(line)) {
      ltx.push(plain)
    }
    ltx.forEach((latex, j) => {
      formulas.push({ id: `${id}f${j + 1}`, latex, bbox: noBBox, conf: 0.5 })
    })
  })

  return {
    stem,
    formulas,
    layout: { regions: [] },
    layout_source: 'none',
    conf_source: 'none',
  }
}
