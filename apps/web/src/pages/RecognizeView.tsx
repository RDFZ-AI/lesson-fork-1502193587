import { useEffect, useState } from 'react'
import type { FlowApi } from '../store/useFlow'
import { Icon, type IconName } from '../components/Icons'

const STEPS: { key: string; title: string; desc: string; icon: IconName }[] = [
  { key: 'upload', title: '上传并优化照片', desc: '校正方向、裁掉框外内容、压缩到合适尺寸', icon: 'upload' },
  { key: 'ocr', title: '识别题干与公式', desc: '印刷体通道读取题目，公式还原为 LaTeX', icon: 'pen' },
  { key: 'hand', title: '识别手写步骤', desc: '手写通道读出你的每一步解答', icon: 'listChecks' },
  { key: 'merge', title: '生成确认清单', desc: '两路互校，标出需要你裁定的冲突', icon: 'shield' },
]

const TIPS = [
  '公式里的上下标和负号最容易识别错，下一步请逐条核对。',
  '带涂改的步骤会被单独标出，不会直接进入批改。',
  '题目和你的解答都会识别；确认之前，识别结果不会生效。',
  '识别完成后会自动进入确认页，不需要手动刷新。',
]

export function RecognizeView({ flow }: { flow: FlowApi }) {
  const { state } = flow
  const [elapsed, setElapsed] = useState(0)
  const [tipIndex, setTipIndex] = useState(0)

  useEffect(() => {
    const timer = window.setInterval(() => setElapsed((v) => v + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    const timer = window.setInterval(() => setTipIndex((v) => (v + 1) % TIPS.length), 4200)
    return () => window.clearInterval(timer)
  }, [])

  // 上传进度 100% 只代表浏览器发完了字节，服务端还在压缩/排队，此时仍算上传阶段
  const uploading = state.uploading && !state.uploadMeta
  const stage = state.stageText || ''
  let active = 0
  if (!uploading) {
    active = 1
    if (state.task?.status === 'succeeded' || /整理|生成确认/.test(stage)) active = 3
    else if (/手写|步骤/.test(stage) || (state.task?.progress ?? 0) >= 55) active = 2
  }
  const percent = uploading
    ? Math.max(6, Math.min(24, Math.round(state.uploadPct * 0.24)))
    : state.task?.status === 'succeeded'
      ? 95
      : state.task
        ? Math.min(92, 26 + Math.round((state.task.progress || 20) * 0.66))
        : 30

  const headline = uploading
    ? '正在上传并优化照片'
    : state.task?.status === 'succeeded'
      ? '识别完成，正在整理确认清单'
      : '正在识别这道错题'
  const subline = uploading
    ? state.uploadPct >= 100
      ? '照片已上传，正在等待服务端处理…'
      : `已上传 ${state.uploadPct}% · 自动摆正并压缩，通常 1–2 秒`
    : stage || '正在识别题干、公式与手写步骤'

  return (
    <div className="panel recognize-panel" aria-live="polite">
      <div className="recognize-grid">
        <div className="recognize-visual" aria-hidden="true">
          <div className="scan-stage">
            <div className="scan-sheet">
              <i className="scan-line" />
              <div className="scan-text">
                <i style={{ width: '72%' }} />
                <i style={{ width: '88%' }} />
                <i style={{ width: '54%' }} />
                <i style={{ width: '80%' }} />
                <i style={{ width: '64%' }} />
                <i style={{ width: '42%' }} />
              </div>
              <div className="scan-focus" />
            </div>
            <span className="scan-badge scan-badge-a">
              <Icon name="pen" size={13} /> 印刷体
            </span>
            <span className="scan-badge scan-badge-b">
              <Icon name="listChecks" size={13} /> 手写
            </span>
          </div>
        </div>

        <div className="recognize-body">
          <div className="eyebrow">RECOGNIZING</div>
          <h2>{headline}</h2>
          <p className="recognize-sub">{subline}</p>

          <div className="rec-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <i style={{ width: `${percent}%` }} />
          </div>
          <div className="rec-progress-meta">
            <span>
              <Icon name="clock" size={14} /> 已用时 {elapsed}s
            </span>
            <span className="mono">{percent}%</span>
          </div>

          <ol className="rec-steps">
            {STEPS.map((s, i) => {
              const status = i < active ? 'done' : i === active ? 'active' : ''
              return (
                <li key={s.key} className={`rec-step ${status}`}>
                  <span className="rec-step-dot">{i < active ? <Icon name="check" size={13} strokeWidth={2.4} /> : i + 1}</span>
                  <div className="rec-step-text">
                    <strong>{s.title}</strong>
                    <span>{s.desc}</span>
                  </div>
                  {i === active && <span className="rec-step-live">进行中</span>}
                </li>
              )
            })}
          </ol>

          <div className="rec-tip" key={tipIndex}>
            <Icon name="bulb" size={15} /> {TIPS[tipIndex]}
          </div>

          <div className="rec-foot">
            <button className="btn btn-ghost" onClick={flow.reset}>
              <Icon name="arrowLeft" size={15} /> 取消，返回重选
            </button>
            <span className="hint">识别完成后会自动进入确认页</span>
          </div>
        </div>
      </div>
    </div>
  )
}
