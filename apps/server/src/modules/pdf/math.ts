/**
 * PDF 里的公式渲染：服务端把 LaTeX 转成 **MathML**，而不是 KaTeX HTML。
 *
 * 原因：KaTeX 的 HTML 输出依赖它自己的字体文件（woff2），
 * 在无头浏览器里如果没有把整套字体一起投喂，PDF 里会变成方框或错位；
 * 而 Chromium 109+ 原生支持 MathML Core，纯 <math> 标签即可正确排版，不需要任何外部资源。
 */

interface KatexLike {
  renderToString(tex: string, opts?: Record<string, unknown>): string
}

let katexPromise: Promise<KatexLike | null> | null = null

/** 惰性加载：katex 由 apps/server 声明依赖，拿不到时自动降级为等宽原文 */
async function loadKatex(): Promise<KatexLike | null> {
  katexPromise ??= import('katex')
    .then((m) => ((m as unknown as { default?: KatexLike }).default ?? (m as unknown as KatexLike)))
    .catch(() => null)
  return katexPromise
}

export function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 行内公式：返回可直接插进 HTML 的片段（MathML 或降级 code） */
export async function latexToHtml(latex: string): Promise<string> {
  const src = String(latex ?? '').trim()
  if (!src) return ''
  const katex = await loadKatex()
  if (katex) {
    try {
      return katex.renderToString(src, {
        output: 'mathml',
        throwOnError: false,
        strict: 'ignore',
        displayMode: false,
      })
    } catch {
      /* 落到纯文本降级 */
    }
  }
  return `<code class="tex-fallback">${escapeHtml(src)}</code>`
}

/**
 * 题干是「中文 + $公式$」混排：按 $...$ 切开，中文照抄、公式转 MathML。
 * 也兼容 $$...$$ 与 \(...\)、\[...\]。
 */
export async function richTextToHtml(text: string): Promise<string> {
  const raw = String(text ?? '')
  if (!raw) return ''
  const pattern = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g
  let out = ''
  let cursor = 0
  for (const match of raw.matchAll(pattern)) {
    const index = match.index ?? 0
    out += escapeHtml(raw.slice(cursor, index)).replace(/\n/g, '<br/>')
    const latex = match[1] ?? match[2] ?? match[3] ?? match[4] ?? ''
    out += await latexToHtml(latex)
    cursor = index + match[0].length
  }
  out += escapeHtml(raw.slice(cursor)).replace(/\n/g, '<br/>')
  return out
}
