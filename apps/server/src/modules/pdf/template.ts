import { env } from '../../env'
import { escapeHtml } from './math'
import { outcomeText, type PdfItem, type PdfModel } from './model'

/**
 * PDF 的 HTML 模板：自包含（内联 CSS、MathML、图片 data URI），不引用任何外部资源。
 *
 * 布局约束：只用块级元素与表格，不用 flex/grid —— 打印引擎对这两者支持不一致，
 * 用最朴素的文档流换取「在任何浏览器打印出来都一样」。
 */

const STATE_TEXT: Record<string, string> = {
  mastered: '已掌握',
  reviewing: '待加强',
  pending: '未判定',
}

const VERDICT_TEXT: Record<string, string> = {
  mastered: '讲清楚了',
  partial: '还差一点',
  not_mastered: '没讲清',
  uncertain: '低置信，未判定',
}

const CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: ${env.pdfFontFamily};
  color: #2c2c2a; background: #fff;
  font-size: 11.5pt; line-height: 1.7;
}
h1, h2, h3 { margin: 0; font-weight: 600; letter-spacing: 0.01em; }
h1 { font-size: 20pt; }
h2 { font-size: 13pt; margin: 14pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid #d8d2c4; }
h3 { font-size: 11.5pt; margin: 10pt 0 4pt; }
.cover { padding: 22pt 18pt 14pt; background: #fbf8f1; border: 1px solid #e6dfd0; border-radius: 3pt; }
.cover .sub { color: #6b6459; font-size: 10pt; margin-top: 6pt; }
.cover .who { margin-top: 12pt; font-size: 10.5pt; color: #4a463f; }
.badge {
  display: inline-block; padding: 1pt 6pt; margin: 0 4pt 4pt 0;
  border: 1px solid #d8d2c4; border-radius: 9pt; font-size: 9pt; color: #6b6459;
}
.badge.accent { border-color: #c98a6b; color: #993c1d; background: #f6e7df; }
.stat-table { width: 100%; border-collapse: collapse; margin-top: 6pt; }
.stat-table td, .stat-table th {
  border: 1px solid #e6dfd0; padding: 5pt 7pt; font-size: 10pt; text-align: left; vertical-align: top;
}
.stat-table th { background: #f4efe4; font-weight: 600; }
.item { border-top: 1pt solid #d8d2c4; padding-top: 10pt; margin-top: 12pt; page-break-inside: auto; }
.item-head { font-size: 10pt; color: #6b6459; }
.item-head .id { color: #993c1d; font-weight: 600; }
.stem { margin: 6pt 0; font-size: 12pt; }
.stem img, .photo img { max-width: 100%; }
.photo { margin: 6pt 0; text-align: center; }
.photo img { max-height: 190pt; border: 1px solid #e6dfd0; }
.block { margin: 6pt 0 0; }
.block-title { font-size: 9.5pt; color: #8a8378; letter-spacing: 0.04em; }
.line { padding: 2pt 0; }
.line.bad { color: #a33a2a; }
.line .no { display: inline-block; width: 16pt; color: #8a8378; }
.answer { margin-top: 6pt; padding: 6pt 8pt; background: #fbf8f1; border: 1px dashed #d8d2c4; }
.tex-fallback { font-family: ui-monospace, Consolas, monospace; background: #f4efe4; padding: 0 3pt; }
math { font-size: 1.02em; }
.foot { margin-top: 16pt; padding-top: 8pt; border-top: 1px solid #d8d2c4; font-size: 9pt; color: #8a8378; }
.empty { color: #8a8378; font-size: 10pt; }
@media print { .item { page-break-inside: auto; } h2 { page-break-after: avoid; } }
`

function timeText(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { hour12: false })
}

function statTable(model: PdfModel): string {
  const labelRows = model.stats.labels.length
    ? model.stats.labels.map((l) => `<tr><td>${escapeHtml(l.label)}</td><td>${l.count} 题</td></tr>`).join('')
    : '<tr><td colspan="2" class="empty">没有统计到错因</td></tr>'
  return `<table class="stat-table">
  <tr><th style="width:52%">错因分布（按首错步主标签）</th><th>题数</th></tr>
  ${labelRows}
  <tr><th>掌握态</th><th>题数</th></tr>
  <tr><td>已掌握</td><td>${model.stats.mastery.mastered} 题</td></tr>
  <tr><td>待加强</td><td>${model.stats.mastery.reviewing} 题</td></tr>
  <tr><td>未判定</td><td>${model.stats.mastery.pending} 题</td></tr>
  <tr><td>已到期需复习</td><td>${model.stats.dueCount} 题</td></tr>
</table>`
}

function itemBlock(item: PdfItem, index: number): string {
  const steps = item.studentSteps.length
    ? item.studentSteps
        .map(
          (s) =>
            `<div class="line${item.firstErrorStep === s.idx ? ' bad' : ''}"><span class="no">${s.idx}</span>${
              s.html || escapeHtml(s.text) || '（空）'
            }</div>`,
        )
        .join('')
    : '<div class="line empty">（确认页没有保留任何步骤）</div>'

  const skeleton = item.skeleton
    .map((s) => `<div class="line"><span class="no">${s.idx}</span>${s.html || escapeHtml(s.text)}</div>`)
    .join('')

  const derivation = item.derivation.length
    ? item.derivation
        .map((s) => `<div class="line"><span class="no">${s.idx}</span>${s.html || escapeHtml(s.text)}</div>`)
        .join('')
    : '<div class="line empty">（本题没有记录完整推导）</div>'

  const feynman = item.feynman
    ? `<div class="block">
        <div class="block-title">讲解检验</div>
        <div class="line">${item.feynman.rounds} 轮 · ${
          VERDICT_TEXT[item.feynman.verdict ?? ''] ?? '未判定'
        }${item.feynman.memorized ? ' · 疑似记忆复述' : ''}</div>
        ${
          item.feynman.score
            ? `<div class="line">概念 ${item.feynman.score.concept} / 条件 ${item.feynman.score.condition} / 因果 ${item.feynman.score.causality} / 完整 ${item.feynman.score.completeness}</div>`
            : ''
        }
        ${item.feynman.gap ? `<div class="line">还没讲透：${escapeHtml(item.feynman.gap)}</div>` : ''}
      </div>`
    : ''

  const review = item.review
    ? `<div class="block">
        <div class="block-title">复习记录</div>
        <div class="line">已复习 ${item.review.count} 次 · 阶段 ${item.review.stage}${
          item.review.dueAt ? ` · 下次 ${timeText(item.review.dueAt)}` : ''
        }</div>
      </div>`
    : ''

  return `<section class="item"${index === 0 ? ' style="border-top:none;padding-top:0;margin-top:8pt"' : ''}>
  <div class="item-head">
    <span class="id">${escapeHtml(item.shortId)}</span> · 录入 ${timeText(item.createdAt)} ·
    结果 ${outcomeText(item.overall)}
    ${item.label ? ` · 主错因 ${escapeHtml(item.label)}` : ''}
    ${item.firstErrorStep != null ? ` · 首错步 第 ${item.firstErrorStep} 步` : ''}
  </div>
  <div class="stem">${item.stemHtml || escapeHtml(item.stem)}</div>
  ${item.imageDataUri ? `<div class="photo"><img src="${item.imageDataUri}" alt="学生原图" /></div>` : ''}
  <div class="block">
    <div class="block-title">学生的原始步骤</div>
    ${steps}
  </div>
  <div class="block">
    <div class="block-title">标准解骨架（${escapeHtml(item.method)}）</div>
    ${skeleton}
  </div>
  <div class="block">
    <div class="block-title">完整推导</div>
    ${derivation}
  </div>
  ${item.answerHtml ? `<div class="answer"><b>标准答案：</b>${item.answerHtml}</div>` : ''}
  ${item.basis ? `<div class="block"><div class="block-title">判定依据</div><div class="line">${escapeHtml(item.basis)}</div></div>` : ''}
  ${feynman}
  ${review}
</section>`
}

export function renderPdfHtml(model: PdfModel): string {
  const title = model.meta.kind === 'single' ? '错题诊断归档（单题）' : `错题诊断归档（${model.meta.itemCount} 题）`
  const mastery = STATE_TEXT[model.items[0]?.mastery.state ?? 'pending'] ?? '未判定'
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" /><title>${escapeHtml(title)}</title><style>${CSS}</style></head>
<body>
  <section class="cover">
    <h1>错题诊断归档</h1>
    <div class="sub">${escapeHtml(title)} · 生成于 ${timeText(model.meta.generatedAt)}</div>
    <div class="who">
      ${escapeHtml(model.meta.ownerName)}${model.meta.school ? ` · ${escapeHtml(model.meta.school)}` : ''}
      · 模板 ${escapeHtml(model.meta.templateVersion)} / 渲染 ${escapeHtml(model.meta.renderVersion)}
      ${model.meta.kind === 'single' ? ` · 当前掌握态：${mastery}` : ''}
    </div>
    <div style="margin-top:8pt">
      <span class="badge accent">共 ${model.meta.itemCount} 题</span>
      ${model.stats.mastery.mastered ? `<span class="badge">已掌握 ${model.stats.mastery.mastered}</span>` : ''}
      ${model.stats.mastery.reviewing ? `<span class="badge">待加强 ${model.stats.mastery.reviewing}</span>` : ''}
      ${model.stats.dueCount ? `<span class="badge">到期 ${model.stats.dueCount}</span>` : ''}
    </div>
  </section>

  <h2>总览</h2>
  ${statTable(model)}

  <h2>逐题详情</h2>
  ${model.items.map(itemBlock).join('\n') || '<div class="line empty">没有可导出的记录</div>'}

  <div class="foot">
    本归档只含本人数据；不含追问原文、模型密钥与服务端内部记录。
    判定依据为「标准解骨架 + 学生步骤」的逐节点比对，证据不足处已显式标注，不代表官方答案。
  </div>
</body></html>`
}
