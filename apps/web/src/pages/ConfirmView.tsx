import { useEffect, useMemo, useState } from 'react'
import type { FlowApi } from '../store/useFlow'
import { ImageStage, type StageBox } from '../components/ImageStage'
import { StepCard } from '../components/StepCard'
import { Badge, Banner, PanelHead } from '../components/ui'
import { Icon } from '../components/Icons'

export function ConfirmView({ flow }: { flow: FlowApi }) {
  const { state, unresolvedConflicts, canConfirm } = flow
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const included = state.steps.filter((s) => s.included)
  const excluded = state.steps.filter((s) => !s.included)
  const conflicts = state.steps.filter((s) => s.conflict)

  useEffect(() => {
    if (activeKey) return
    const first = state.steps.find((s) => s.conflict && !s.resolvedChoice) ?? state.steps[0]
    if (first) setActiveKey(first.key)
  }, [activeKey, state.steps])

  // 进入确认页从顶部开始看（手机上避免继承框选页的滚动位置）
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  /** 只有用户主动定位（点图上的框、点「去裁定」）才滚动，进入页面时不自动跳走 */
  function selectStep(key: string, scroll = false) {
    setActiveKey(key)
    if (!scroll) return
    window.requestAnimationFrame(() => {
      document.querySelector(`[data-step-key="${key}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  const boxes: StageBox[] = useMemo(
    () =>
      state.steps
        .map((s, i) => ({ s, label: i + 1 }))
        .filter(({ s }) => s.bbox)
        .map(({ s, label }) => ({
          key: s.key,
          bbox: s.bbox!,
          status: s.status,
          label,
        })),
    [state.steps],
  )

  const imgW = state.uploadMeta?.width ?? 1000
  const imgH = state.uploadMeta?.height ?? 1400
  const titleConflict = state.steps.find((s) => s.included && s.conflict && !s.resolvedChoice)

  return (
    <>
      <div className="confirm-head">
        <div className="confirm-head-title">
          <div className="eyebrow">STEP 02 · 回显确认</div>
          <h2>核对识别结果，再进入批改</h2>
          <p>对照原图核对识别出的每一步：改文字、改公式、拆分合并、划掉写废的步骤。确认之前识别结果不生效。</p>
        </div>
        <div className="confirm-head-stats">
          <span className="confirm-stat">
            <b>{included.length}</b> 步计入
          </span>
          <span className={`confirm-stat${conflicts.length && unresolvedConflicts.length ? ' warn' : ''}`}>
            <b>{unresolvedConflicts.length}</b> 处待裁定
          </span>
        </div>
      </div>
      {titleConflict && (
        <div className="conflict-alert" role="alert">
          <Icon name="alert" size={17} />
          <span>
            第 {titleConflict.idx} 步两个识别通道读数不一致，需要你点选正确的那一条。
          </span>
          <button
            className="btn btn-sm"
            onClick={() => selectStep(titleConflict.key, true)}
          >
            去裁定
          </button>
        </div>
      )}
      <div className="confirm-grid">
        <div className="stage-col">
          <ImageStage
            src={flow.imageSrc}
            width={imgW}
            height={imgH}
            boxes={boxes}
            activeKey={activeKey}
            onSelect={(key) => selectStep(key, true)}
          />

          <div className="meta-strip" style={{ marginTop: 10 }}>
            <Badge tone={state.recognition?.meta.provider_mode === 'live' ? 'ok' : 'warn'}>
              {state.recognition?.meta.provider_mode === 'live' ? '真实模型' : '演示样本'}
            </Badge>
            <span>识别置信均值 {Math.round((state.recognition?.meta.vision_conf_avg ?? 0) * 100)}%</span>
            {state.recognition?.meta.model_trace.map((t) => (
              <span key={t.role} className="mono">
                {t.role} {t.ms}ms
              </span>
            ))}
          </div>

          {state.removedMarks.length > 0 && (
            <details className="excluded-list" style={{ marginTop: 10 }}>
              <summary>
                识别时清理的涂改 {state.removedMarks.length} 项 · 展开查看
              </summary>
              {state.removedMarks.map((m) => (
                <div key={m.idx} className="removed-item">
                  <Badge tone="neutral">
                    {m.reason === 'crossed_out' ? '划掉' : m.reason === 'draft' ? '草稿' : '页边'}
                  </Badge>
                  <span className="strike-text">{m.text}</span>
                </div>
              ))}
              <div className="hint" style={{ marginTop: 6 }}>
                这些内容不会进入批改，但留痕可追溯。
              </div>
            </details>
          )}
        </div>

        <div className="steps-col">
          <div className="steps-summary">
            <div className="steps-summary-title">
              <Icon name="listChecks" size={16} /> 识别出的步骤
            </div>
            <div className="row">
              <Badge tone="neutral">{included.length} 步计入</Badge>
              {conflicts.length > 0 && (
                <Badge tone={unresolvedConflicts.length ? 'warn' : 'ok'}>
                  {unresolvedConflicts.length ? `${unresolvedConflicts.length} 处待裁定` : '冲突已处理'}
                </Badge>
              )}
            </div>
          </div>

          {state.recognition?.meta.warnings.map((w, i) => (
            <Banner key={i} tone="warn">
              {w}
            </Banner>
          ))}

          {state.steps.map((s, i) => (
            <StepCard
              key={s.key}
              step={s}
              position={i + 1}
              active={s.key === activeKey}
              isLast={i === state.steps.length - 1}
              onFocusStep={() => selectStep(s.key)}
              onText={(v) => flow.updateText(s.key, v)}
              onLatex={(v) => flow.updateLatex(s.key, v)}
              onMove={(d) => flow.moveStep(s.key, d)}
              onSplit={(pos) => flow.splitStep(s.key, pos)}
              onMerge={() => flow.mergeStep(s.key)}
              onToggle={() => flow.toggleInclude(s.key)}
              onResolve={(c) => flow.resolveConflict(s.key, c)}
              onRemove={() => flow.removeStep(s.key)}
            />
          ))}

          <button className="btn btn-block" onClick={flow.addStep}>
            ＋ 补充一步（识别漏掉的）
          </button>

          {excluded.length > 0 && (
            <details className="excluded-list" open>
              <summary>已划掉的步骤 {excluded.length} 条 · 不计入解答，可恢复</summary>
              {excluded.map((s) => (
                <div key={s.key} className="removed-item">
                  <span className="strike-text" style={{ flex: 1 }}>
                    {s.text || '（空）'}
                  </span>
                  <button className="btn btn-sm" onClick={() => flow.toggleInclude(s.key)}>
                    恢复
                  </button>
                </div>
              ))}
            </details>
          )}

          <div>
            <div className="field-label">学生补充说明（可选）</div>
            <textarea
              className="field"
              rows={2}
              value={note}
              maxLength={500}
              placeholder="例如：第 2 步我当时想的是…"
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          <div className="actionbar">
            <div style={{ flex: 1, minWidth: 180 }}>
              <div className="hint">
                <Icon name="lock" size={13} /> 确认后将生成不可篡改的确认记录，后续批改只以这份内容为准。
              </div>
              {unresolvedConflicts.length > 0 && (
                <div className="hint" style={{ color: 'var(--warn)' }}>
                  还有 {unresolvedConflicts.length} 处冲突未裁定（第 {unresolvedConflicts.join('、')} 步）
                </div>
              )}
              {included.length === 0 && (
                <div className="hint" style={{ color: 'var(--err)' }}>
                  至少要保留 1 个步骤才能继续
                </div>
              )}
            </div>
            <button className="btn" onClick={flow.reset}>
              放弃
            </button>
            <button
              className="btn btn-primary btn-lg"
              disabled={!canConfirm}
              onClick={() => void flow.confirmSolution(note)}
            >
              确认无误，进入批改
            </button>
          </div>
        </div>
      </div>

      <div className="mobile-actionbar">
        <div className="hint">
          {unresolvedConflicts.length > 0
            ? `还有 ${unresolvedConflicts.length} 处冲突未裁定`
            : included.length === 0
              ? '至少保留 1 个步骤'
              : '确认后开始定位与批改'}
        </div>
        <button
          className="btn btn-primary"
          disabled={!canConfirm}
          onClick={() => void flow.confirmSolution(note)}
        >
          确认无误
        </button>
      </div>
    </>
  )
}
