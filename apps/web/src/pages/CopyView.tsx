import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Banner, PanelHead, Spinner } from '../components/ui'
import { RichText } from '../components/Tex'

/**
 * 复制错题（A2）
 *
 * 题干由服务端带出（只读展示），用户只补这次的解题步骤；判题沿用本题标准解。
 * 结果作为"同一题的新作答记录"，不新增台账卡片、不新建复习计划。
 */
export function CopyView({
  gradeTaskId,
  onBack,
  onDetail,
}: {
  gradeTaskId: string
  onBack: () => void
  onDetail: (id: string) => void
}) {
  const [detail, setDetail] = useState<any>(null)
  const [steps, setSteps] = useState<string[]>([''])
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<any>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    api
      .ledgerDetail(gradeTaskId)
      .then((r) => alive && setDetail(r))
      .catch((e) => alive && setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [gradeTaskId])

  async function submit() {
    const filled = steps.map((s) => s.trim()).filter(Boolean)
    if (!filled.length) {
      setError('至少填写 1 个步骤')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const copy = await api.copyRecord(gradeTaskId)
      const res = await api.copySubmit(
        copy.copy_id,
        filled.map((text) => ({ text, latex: null })),
        note,
      )
      setResult(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="panel" style={{ textAlign: 'center', padding: 50 }}>
        <Spinner /> <span className="hint">加载题目…</span>
      </div>
    )
  }

  const stem = detail?.locate?.stem as string | null
  const kp: string[] = detail?.locate?.knowledge_points ?? []

  return (
    <div className="panel">
      <div className="spread" style={{ marginBottom: 10 }}>
        <PanelHead eyebrow="Copy" title="复制这道题 · 只补步骤" sub="题干已带出，不需要重新拍照识别" />
        <button className="btn btn-sm" onClick={onBack}>
          返回台账
        </button>
      </div>

      {error && <Banner tone="err">{error}</Banner>}

      <section className="detail-block">
        <h3>题干</h3>
        <div className="detail-stem">
          {stem ? <RichText text={stem} /> : <span className="hint">（该题没有记录题干，无法复制）</span>}
        </div>
        {kp.length > 0 && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            {kp.map((k) => (
              <Badge key={k} tone="neutral">
                {k}
              </Badge>
            ))}
          </div>
        )}
        <div className="hint" style={{ marginTop: 6 }}>
          判题沿用本题标准解（{detail?.grading?.method ?? '—'}）；复制不会新建一条错题卡片，
          只在本题下追加一次作答记录。
        </div>
      </section>

      {!result && (
        <section className="detail-block">
          <h3>这次的解题步骤</h3>
          <div className="stack" style={{ gap: 8 }}>
            {steps.map((s, i) => (
              <div key={i} className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                <span className="hint mono" style={{ width: 22, paddingTop: 10 }}>
                  {i + 1}
                </span>
                <textarea
                  className="field"
                  rows={2}
                  value={s}
                  placeholder={`第 ${i + 1} 步（可写 LaTeX，如 $x^2-1=0$）`}
                  onChange={(e) => setSteps((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                />
                <button
                  className="btn btn-sm"
                  onClick={() => setSteps((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev))}
                >
                  删除
                </button>
              </div>
            ))}
          </div>
          <button className="btn btn-block" style={{ marginTop: 8 }} onClick={() => setSteps((p) => [...p, ''])}>
            ＋ 加一步
          </button>

          <div style={{ marginTop: 12 }}>
            <div className="field-label">补充说明（可选）</div>
            <textarea
              className="field"
              rows={2}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || !stem}>
              {busy ? <Spinner /> : null}
              {busy ? '判题中…' : '提交判题'}
            </button>
          </div>
        </section>
      )}

      {result && (
        <section className="detail-block">
          <h3>判题结果</h3>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            <Badge tone={result.grading?.overall === 'correct' ? 'ok' : result.grading?.overall === 'partial' ? 'warn' : 'err'}>
              {result.grading?.overall === 'correct'
                ? '全对'
                : result.grading?.overall === 'partial'
                  ? '部分正确'
                  : result.grading?.overall === 'wrong'
                    ? '有误'
                    : '未判定'}
            </Badge>
            {result.grading?.error_localization?.primary_label && (
              <Badge tone="accent">{result.grading.error_localization.primary_label}</Badge>
            )}
            {result.grading?.error_localization?.first_error_step != null && (
              <Badge tone="neutral">首错步 第 {result.grading.error_localization.first_error_step} 步</Badge>
            )}
            <span className="hint">本题已补做 {result.copy_count} 次</span>
          </div>
          <ol className="detail-steps">
            {(result.grading?.skeleton ?? []).map((s: any) => (
              <li key={s.idx} className={result.grading?.error_localization?.first_error_step === s.idx ? 'bad' : ''}>
                <div className="hint">第 {s.idx} 步 · {s.goal}</div>
                <div className="mono">{s.formula}</div>
              </li>
            ))}
          </ol>
          {result.grading?.error_localization?.basis && (
            <div className="hint" style={{ marginTop: 8 }}>
              判定依据：{result.grading.error_localization.basis}
            </div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" onClick={onBack}>
              回台账
            </button>
            <button className="btn btn-primary" onClick={() => onDetail(result.grade_task_id)}>
              看本题详情
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
