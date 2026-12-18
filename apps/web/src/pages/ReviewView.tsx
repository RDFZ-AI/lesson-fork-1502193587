import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Banner, EmptyState, PanelHead, Spinner } from '../components/ui'

export function ReviewView({
  onRedo,
  onGrade,
}: {
  onRedo: (gradeTaskId: string) => void
  onGrade: (gradeTaskId: string) => void
}) {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api
      .reviewToday()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => setLoading(false))
  }, [])

  return (
    <div className="panel">
      <PanelHead
        eyebrow="Review"
        title="今日复习"
        sub={data ? `按艾宾浩斯 1/2/4/7/15/30 天调度 · 到期 ${data.total} 题` : undefined}
      />

      <Banner tone="info">
        复做要重新拍手写过程，走与首次相同的「识别 → 确认」链路；确认后才按节点判题，错一步就重置回 1 天。
      </Banner>

      {error && <Banner tone="err">{error}</Banner>}
      {loading && !data && (
        <div className="hint">
          <Spinner /> 加载中…
        </div>
      )}

      {data && data.items.length === 0 && (
        <EmptyState
          icon="✓"
          title="今天没有到期的题"
          desc="新错题会在次日进入复习队列；去「错题台账」看看全部记录"
        />
      )}

      <div className="review-list">
        {data?.items.map((r: any) => (
          <article key={r.grade_task_id} className="review-row">
            <div className="ledger-main">
              <div className="ledger-top">
                {r.overdue ? <Badge tone="err">已逾期</Badge> : <Badge tone="warn">今日</Badge>}
                {r.label && <Badge tone="accent">{r.label}</Badge>}
                <span className="hint" style={{ marginLeft: 'auto' }}>
                  第 {r.stage + 1} 档 · 已复习 {r.review_count} 次
                </span>
              </div>
              <div className="ledger-stem">{r.stem || '（无题干摘要）'}</div>
              <div className="ledger-meta">
                <span>下次：{new Date(r.due_at).toLocaleDateString('zh-CN')}</span>
                {r.last_overall && <span>上次复做：{r.last_overall}</span>}
              </div>
            </div>
            <div className="ledger-actions">
              <button className="btn btn-sm" onClick={() => onGrade(r.grade_task_id)}>
                看解析
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => onRedo(r.grade_task_id)}>
                开始复做
              </button>
            </div>
          </article>
        ))}
      </div>

      <div className="hint" style={{ marginTop: 16 }}>
        复习间隔：{data?.intervals?.join(' / ') ?? '1 / 2 / 4 / 7 / 15 / 30'} 天；做错重置回第 1 天。
      </div>
    </div>
  )
}
