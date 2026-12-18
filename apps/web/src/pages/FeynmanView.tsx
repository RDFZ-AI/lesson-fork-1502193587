import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { Badge, Banner, PanelHead, Spinner } from '../components/ui'

interface Round {
  round_id: string; idx: number; q_text: string; q_template_id: string | null; a_text: string | null
  input_mode: string | null; round_kind: 'ask' | 'reask'; probe_type: string | null; jargon_flag: boolean
  score: any; verdict: string | null; effective_verdict: string | null; gap: string | null
}
const VERDICT_TEXT: Record<string, string> = { mastered: '讲清楚了', partial: '还差一点', not_mastered: '没讲清', uncertain: '低置信，未判定' }
export function FeynmanView({ gradeTaskId, onBack }: { gradeTaskId: string; onBack: () => void }) {
  const [view, setView] = useState<any>(null)
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  async function load(force = false) {
    setLoading(true); setError(null)
    try {
      if (!force) {
        const history = await api.feynmanByGrade(gradeTaskId)
        if (history?.latest) { setView(history.latest); return }
      }
      setView(await api.feynmanStart(gradeTaskId))
    } catch (e) { setError(e instanceof Error ? e.message : '无法开始费曼检验') }
    finally { setLoading(false) }
  }
  useEffect(() => { void load(false) }, [gradeTaskId])
  async function submit() {
    if (!view?.session || !answer.trim()) return
    setBusy(true); setError(null)
    try {
      setView(await api.feynmanAnswer(view.session.session_id, answer.trim(), 'text'))
      setAnswer('')
    } catch (e) { setError(e instanceof Error ? e.message : '提交失败') }
    finally { setBusy(false) }
  }
  const rounds: Round[] = view?.rounds ?? []
  const current: Round | null = view?.current ?? null
  const finished = Boolean(view?.finished)
  const session = view?.session
  return <div className="panel feynman-panel">
    <div className="spread" style={{ marginBottom: 8 }}>
      <PanelHead eyebrow="Feynman" title="自查讲解" sub="用大白话把出错的那一步讲清楚；系统只在后台核对要点，不展示追问原文" />
      <button className="btn btn-sm" onClick={onBack}>返回详情</button>
    </div>
    <Banner tone="info">{view?.plan_note ?? '固定 2 轮：第 1 轮你自己讲这一步，第 2 轮针对同一个点补漏重讲。'}
      {session?.template_version && <span className="mono"> · {session.template_version}</span>}
    </Banner>
    {error && <Banner tone="err">{error}</Banner>}
    {loading && !view && <div className="hint"><Spinner /> 正在准备…</div>}
    <div className="chat">
      {rounds.map(r => <div key={r.round_id} className="chat-round">
        <div className="round-tag">
          {r.round_kind === 'ask' ? `第 ${r.idx} 轮 · 自查讲解` : `第 ${r.idx} 轮 · 换个说法重讲`}
          {r.probe_type && <Badge tone="neutral">{probeLabel(r.probe_type)}</Badge>}
          {r.jargon_flag && <Badge tone="warn">用术语代替了解释</Badge>}
        </div>
        <div className="bubble bubble-student"><div className="bubble-name">本轮要求</div><div className="bubble-text">{roundPrompt(r)}</div></div>
        {r.a_text ? <div className="bubble bubble-me">
          <div className="bubble-name">我</div><div className="bubble-text">{r.a_text}</div>
          {r.score && <div className="score-grid">
            {[['概念', r.score.concept], ['条件', r.score.condition], ['因果', r.score.causality], ['完整', r.score.completeness]].map(([key, value]) =>
              <span key={key as string} className="score-cell">{key} <b>{value}</b></span>)}
            <Badge tone={r.effective_verdict === 'mastered' ? 'ok' : r.effective_verdict === 'partial' ? 'warn' : 'err'}>{VERDICT_TEXT[r.effective_verdict ?? ''] ?? '未判定'}</Badge>
          </div>}
          {r.gap && <div className="bubble-gap">还没讲透：{r.gap}</div>}
        </div> : <div className="answer-box">
          <textarea className="field" rows={4} value={answer} placeholder="用你自己的话讲：这一步为什么这么做？依据哪个条件？容易错在哪？" onChange={e => setAnswer(e.target.value)} />
          <div className="row"><button className="btn btn-primary" onClick={() => void submit()} disabled={busy || !answer.trim()}>
            {busy && <Spinner />}{busy ? '评分中…' : '发送讲解'}
          </button></div>
        </div>}
      </div>)}
    </div>
    {finished && session && <div className={`feynman-result${session.state === 'mastered' ? ' ok' : ''}`}>
      <h3>{session.state === 'mastered' ? '讲清楚了' : '还没讲清，等你回来再补'}</h3>
      <div className="row">
        <Badge tone={session.state === 'mastered' ? 'ok' : 'warn'}>{session.state === 'mastered' ? '已掌握' : '待加强'}</Badge>
        {session.patched && <Badge tone="ok">第 1 轮没讲清 → 第 2 轮补上了</Badge>}
        {session.memorized_recitation && <Badge tone="warn">疑似记忆复述</Badge>}
        {session.mastery_probability != null && <span className="hint">掌握概率 {Math.round(session.mastery_probability * 100)}%</span>}
      </div>
      <div className="hint" style={{ marginTop: 8 }}>只有第 2 轮的结论会写回掌握态；低置信时不做判定，也不会被算成“没掌握”。</div>
      <div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={onBack}>回台账</button><button className="btn btn-primary" onClick={() => void load(true)}>再检验一次</button></div>
    </div>}
    {!finished && current && <div className="hint" style={{ marginTop: 12 }}>提示：用大白话讲，别用「单调性」这类词；同学会揪住你没讲清的那一点再问一次。</div>}
  </div>
}
function probeLabel(value: string): string {
  return ({ counterexample: '反例', boundary: '边界', causality: '因果', transfer: '迁移' } as Record<string, string>)[value] ?? value
}

/** 追问原文只存台账、不对用户展示：界面统一用固定要求文案 */
function roundPrompt(r: Round): string {
  return r.round_kind === 'ask'
    ? '用你自己的话讲清这道题里你出错的那一步：为什么这么做、依赖哪个条件、容易错在哪。'
    : '刚才那一点还没讲透，换个说法再讲一遍：先说条件和因果，再给结论，别用术语代替解释。'
}
