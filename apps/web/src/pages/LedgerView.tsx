import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Banner, EmptyState, PanelHead, Spinner } from '../components/ui'
import { exportBundlePdf, exportFilteredPdf } from '../lib/pdf'

const STATES = [
  { key: 'mastered', label: '已掌握', tone: 'ok' as const },
  { key: 'reviewing', label: '待加强', tone: 'warn' as const },
  { key: 'pending', label: '未判定', tone: 'neutral' as const },
]

const PAGE_SIZE = 20

export function LedgerView({
  onDetail,
  onGrade,
  onFeynman,
  onRedo,
  onCopy,
}: {
  onDetail: (gradeTaskId: string) => void
  onGrade: (gradeTaskId: string) => void
  onFeynman: (gradeTaskId: string) => void
  onRedo: (gradeTaskId: string) => void
  onCopy: (gradeTaskId: string) => void
}) {
  const [data, setData] = useState<any>(null)
  const [items, setItems] = useState<any[]>([])
  const [labels, setLabels] = useState<string[]>([])
  const [state, setState] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfNotice, setPdfNotice] = useState<string | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    api
      .ledger({ labels, state: state ?? undefined, limit: PAGE_SIZE, offset: 0 })
      .then((r) => {
        if (!alive) return
        setData(r)
        setItems(r.items ?? [])
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [labels, state])

  async function loadMore() {
    setMore(true)
    try {
      const r = await api.ledger({ labels, state: state ?? undefined, limit: PAGE_SIZE, offset: items.length })
      setItems((prev) => [...prev, ...(r.items ?? [])])
      setData((prev: any) => ({ ...prev, has_more: r.has_more }))
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载更多失败')
    } finally {
      setMore(false)
    }
  }

  function toggleLabel(l: string) {
    setLabels((p) => (p.includes(l) ? p.filter((x) => x !== l) : [...p, l]))
  }

  function toggleSelect(id: string) {
    setSelected(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]))
  }

  /** 勾了就合订勾选的，没勾就按当前筛选条件取前 20 题 */
  async function exportBooks() {
    setPdfBusy(true)
    setPdfError(null)
    setPdfNotice(null)
    try {
      const outcome = selected.length
        ? await exportBundlePdf(selected)
        : await exportFilteredPdf({ labels, days: 0, limit: PAGE_SIZE })
      setPdfNotice(
        outcome.degraded
          ? '已生成可打印页面（当前环境未装 Chrome/Edge，服务端降级为 HTML），可用浏览器打印成 PDF。'
          : `已生成合订 PDF（${outcome.record.scope_count} 题${
              outcome.record.pages ? ` · ${outcome.record.pages} 页` : ''
            }），下载已开始。`,
      )
    } catch (e) {
      setPdfError(e instanceof Error ? e.message : '导出失败，请重试')
    } finally {
      setPdfBusy(false)
    }
  }

  return (
    <div className="panel">
      <PanelHead
        eyebrow="Ledger"
        title="错题台账"
        sub={data ? `共 ${data.total_all ?? data.total} 题 · 当前筛选 ${data.total_filtered ?? data.total} 题` : undefined}
      />

      <div className="ledger-stats">
        <div className="stat-card">
          <span className="stat-num">{data?.stats.due ?? '—'}</span>
          <span className="stat-label">待复习</span>
        </div>
        <div className="stat-card">
          <span className="stat-num">{data?.stats.week_new ?? '—'}</span>
          <span className="stat-label">本周新增</span>
        </div>
        <div className="stat-card">
          <span className="stat-num">{data?.stats.need_improve ?? '—'}</span>
          <span className="stat-label">待加强</span>
        </div>
      </div>

      <div className="stat-chips">
        <button className={`label-chip${labels.length === 0 ? ' on' : ''}`} onClick={() => setLabels([])}>
          全部错因
        </button>
        {data?.label_groups.map((g: any) => (
          <button
            key={g.label}
            className={`label-chip${labels.includes(g.label) ? ' on' : ''}${g.count === 0 ? ' empty' : ''}`}
            disabled={g.count === 0}
            onClick={() => toggleLabel(g.label)}
          >
            {g.label}
            <b>{g.count}</b>
          </button>
        ))}
      </div>

      <div className="row" style={{ marginBottom: 14 }}>
        <span className="hint">掌握态</span>
        {STATES.map((s) => (
          <button
            key={s.key}
            className={`btn btn-sm${state === s.key ? ' btn-primary' : ''}`}
            onClick={() => setState(state === s.key ? null : s.key)}
          >
            {s.label}
          </button>
        ))}
        <span className="hint" style={{ marginLeft: 'auto' }}>
          统计只按首错步的 primary_label 计数，次生错误不入组
        </span>
      </div>

      <div className="row" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
        <span className="hint">{selected.length ? `已选 ${selected.length} 题` : '勾选题目可合订成一份 PDF'}</span>
        {selected.length > 0 && (
          <button className="btn btn-sm" onClick={() => setSelected([])}>
            清空选择
          </button>
        )}
        <button
          className="btn btn-sm btn-primary"
          style={{ marginLeft: 'auto' }}
          onClick={() => void exportBooks()}
          disabled={pdfBusy}
        >
          {pdfBusy ? <Spinner /> : null}
          {pdfBusy ? '生成中…' : selected.length ? `合订 PDF（${selected.length} 题）` : '按筛选导出 PDF'}
        </button>
      </div>
      {pdfNotice && <Banner tone="info">{pdfNotice}</Banner>}
      {pdfError && <Banner tone="err">{pdfError}</Banner>}

      {error && <Banner tone="err">{error}</Banner>}
      {loading && !data && (
        <div className="hint">
          <Spinner /> 加载中…
        </div>
      )}
      {data && items.length === 0 && (
        <EmptyState
          title={data.total_all === 0 ? '台账还是空的' : '没有符合筛选条件的题'}
          desc={data.total_all === 0 ? '去「批改台」完成一道错题的首次批改，它会自动进入复习计划' : '试试取消筛选'}
        />
      )}

      <div className="ledger-list">
        {items.map((r: any) => {
          const st = STATES.find((s) => s.key === r.mastery)!
          return (
            <article key={r.grade_task_id} className="ledger-row">
              <div className="ledger-main">
                <div className="ledger-top">
                  <input
                    type="checkbox"
                    aria-label="选择这道题"
                    checked={selected.includes(r.grade_task_id)}
                    onChange={() => toggleSelect(r.grade_task_id)}
                  />
                  <Badge tone={st.tone}>{st.label}</Badge>
                  {r.primary_label && <Badge tone="accent">{r.primary_label}</Badge>}
                  {r.overdue && <Badge tone="err">逾期</Badge>}
                  <span className="hint" style={{ marginLeft: 'auto' }}>
                    {new Date(r.created_at).toLocaleDateString('zh-CN')} · {r.short_id}
                  </span>
                </div>
                <div className="ledger-stem">{r.stem || '（无题干摘要）'}</div>
                <div className="ledger-meta">
                  <span>{r.source_type === 'bank' ? '题库' : '模型解答'}</span>
                  {r.first_error_step != null && <span>首错步 第 {r.first_error_step} 步</span>}
                  <span>复习 {r.review_count} 次</span>
                  {r.copy_count > 0 && <span>补做 {r.copy_count} 次</span>}
                  {r.next_due_at && <span>下次 {new Date(r.next_due_at).toLocaleDateString('zh-CN')}</span>}
                  {r.mastery_reason && <span className="hint">{r.mastery_reason}</span>}
                </div>
              </div>
              <div className="ledger-actions">
                <button className="btn btn-sm" onClick={() => onDetail(r.grade_task_id)}>
                  详情
                </button>
                <button className="btn btn-sm" onClick={() => onGrade(r.grade_task_id)}>
                  看解析
                </button>
                <button className="btn btn-sm" onClick={() => onRedo(r.grade_task_id)}>
                  复做
                </button>
                <button className="btn btn-sm" onClick={() => onCopy(r.grade_task_id)}>
                  复制
                </button>
                <button className="btn btn-sm btn-primary" onClick={() => onFeynman(r.grade_task_id)}>
                  {r.mastery === 'pending' ? '讲给同学听' : '继续检验'}
                </button>
              </div>
            </article>
          )
        })}
      </div>

      {data?.has_more && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
          <button className="btn" onClick={() => void loadMore()} disabled={more}>
            {more ? <Spinner /> : null}
            {more ? '加载中…' : `加载更多（已显示 ${items.length} / ${data.total_filtered ?? data.total}）`}
          </button>
        </div>
      )}
    </div>
  )
}
