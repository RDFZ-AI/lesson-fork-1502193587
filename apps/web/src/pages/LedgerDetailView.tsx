import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Banner, PanelHead, Spinner } from '../components/ui'
import { MathMaybe, RichText, Tex } from '../components/Tex'
import { exportSinglePdf } from '../lib/pdf'

const STATE_TEXT: Record<string, { label: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  mastered: { label: '已掌握', tone: 'ok' },
  reviewing: { label: '待加强', tone: 'warn' },
  pending: { label: '未判定', tone: 'neutral' },
}

/** 台账详情：题干、知识点、首错步、骨架、复习与费曼历史、下次到期（BUG-13） */
export function LedgerDetailView({
  gradeTaskId,
  onBack,
  onGrade,
  onFeynman,
  onRedo,
  onCopy,
}: {
  gradeTaskId: string
  onBack: () => void
  onGrade: () => void
  onFeynman: () => void
  onRedo: () => void
  onCopy: () => void
}) {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfNotice, setPdfNotice] = useState<string | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    api
      .ledgerDetail(gradeTaskId)
      .then((r) => alive && setData(r))
      .catch((e) => alive && setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [gradeTaskId])

  async function exportPdf() {
    setPdfBusy(true)
    setPdfError(null)
    setPdfNotice(null)
    try {
      const outcome = await exportSinglePdf(gradeTaskId)
      setPdfNotice(
        outcome.degraded
          ? '已生成可打印页面（当前环境未装 Chrome/Edge，服务端降级为 HTML），可直接用浏览器打印成 PDF。'
          : `已生成 PDF${outcome.record.pages ? ` · ${outcome.record.pages} 页` : ''}，下载已开始。`,
      )
    } catch (e) {
      setPdfError(e instanceof Error ? e.message : '导出失败，请重试')
    } finally {
      setPdfBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="panel" style={{ textAlign: 'center', padding: 50 }}>
        <Spinner /> <span className="hint">加载详情…</span>
      </div>
    )
  }
  if (error || !data) {
    return (
      <div className="panel">
        <Banner tone="err">{error ?? '记录不存在'}</Banner>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" onClick={onBack}>
            返回台账
          </button>
          <button className="btn btn-primary" onClick={() => location.reload()}>
            重试
          </button>
        </div>
      </div>
    )
  }

  const g = data.grading
  const loc = data.locate
  const st = STATE_TEXT[data.state?.state ?? 'pending'] ?? STATE_TEXT.pending
  const label = g?.error_localization?.primary_label

  return (
    <div className="panel">
      <div className="spread" style={{ marginBottom: 10 }}>
        <PanelHead eyebrow="Detail" title="错题详情" sub={data.state?.reason} />
        <button className="btn btn-sm" onClick={onBack}>
          返回台账
        </button>
      </div>

      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <Badge tone={st.tone}>{st.label}</Badge>
        {label && <Badge tone="accent">{label}</Badge>}
        {g?.error_localization?.first_error_step != null && (
          <Badge tone="neutral">首错步 第 {g.error_localization.first_error_step} 步</Badge>
        )}
        {data.schedule?.due_at && (
          <span className="hint">下次复习 {new Date(data.schedule.due_at).toLocaleDateString('zh-CN')}</span>
        )}
      </div>

      <section className="detail-block">
        <h3>题干</h3>
        <div className="detail-stem">
          <RichText text={loc?.stem ?? '（未记录题干）'} />
        </div>
        {loc?.knowledge_points?.length > 0 && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            {loc.knowledge_points.map((k: string) => (
              <Badge key={k} tone="neutral">
                {k}
              </Badge>
            ))}
          </div>
        )}
        {loc?.source && (
          <div className="hint" style={{ marginTop: 6 }}>
            来源：
            {typeof loc.source === 'string'
              ? loc.source
              : [loc.source.type, loc.source.url].filter(Boolean).join(' · ')}
          </div>
        )}
      </section>

      <section className="detail-block">
        <h3>解题骨架</h3>
        <ol className="detail-steps">
          {(g?.skeleton ?? []).map((s: any) => (
            <li key={s.idx} className={g?.error_localization?.first_error_step === s.idx ? 'bad' : ''}>
              <div className="detail-step-goal">{s.goal}</div>
              {s.formula && (
                <div className="detail-step-formula">
                  <MathMaybe text={s.formula} />
                </div>
              )}
            </li>
          ))}
        </ol>
        {g?.answer_latex && (
          <div className="hint" style={{ marginTop: 6 }}>
            标准答案：<Tex latex={g.answer_latex} />
          </div>
        )}
      </section>

      <section className="detail-block">
        <h3>复习记录</h3>
        {(data.attempts ?? []).length === 0 ? (
          <div className="hint">还没有复做记录；到期后从「今日复习」进入。</div>
        ) : (
          <ul className="detail-list">
            {data.attempts.map((a: any) => (
              <li key={a.attempt_id}>
                {new Date(a.created_at).toLocaleString('zh-CN')} · 结果 {a.overall} · 阶段 {a.stage_after ?? '-'}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="detail-block">
        <h3>费曼检验</h3>
        {(data.feynman ?? []).length === 0 ? (
          <div className="hint">还没有做过费曼检验。</div>
        ) : (
          <ul className="detail-list">
            {data.feynman.map((s: any) => (
              <li key={s.session_id}>
                {new Date(s.created_at).toLocaleString('zh-CN')} · {s.state} · 掌握概率{' '}
                {s.mastery_probability != null ? `${Math.round(s.mastery_probability * 100)}%` : '未判定'} ·{' '}
                {s.rounds?.length ?? 0} 轮
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="detail-block">
        <h3>补做记录（复制这道题）</h3>
        {(data.copies ?? []).length === 0 ? (
          <div className="hint">还没有补做记录。点下方「复制这道题」，题干已带出，只需填新的步骤。</div>
        ) : (
          <ul className="detail-list">
            {data.copies.map((c: any) => (
              <li key={c.copy_id}>
                {new Date(c.created_at).toLocaleString('zh-CN')} · {c.steps_count} 步 · 结果 {c.overall ?? '未判定'}
                {c.primary_label ? ` · ${c.primary_label}` : ''}
                {c.first_error_step != null ? ` · 首错步 ${c.first_error_step}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="row" style={{ marginTop: 16, flexWrap: 'wrap' }}>
        <button className="btn btn-primary" onClick={onGrade}>
          看解析
        </button>
        <button className="btn" onClick={onRedo}>
          复做
        </button>
        <button className="btn" onClick={onCopy}>
          复制这道题
        </button>
        <button className="btn" onClick={onFeynman}>
          讲给同学听
        </button>
        <button className="btn" onClick={() => void exportPdf()} disabled={pdfBusy}>
          {pdfBusy ? <Spinner /> : null}
          {pdfBusy ? '生成中…' : '导出 PDF'}
        </button>
      </div>
      {pdfNotice && <Banner tone="info">{pdfNotice}</Banner>}
      {pdfError && <Banner tone="err">{pdfError}</Banner>}
    </div>
  )
}
