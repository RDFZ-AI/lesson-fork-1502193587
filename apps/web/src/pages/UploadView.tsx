import { useRef, useState } from 'react'
import type { FlowApi } from '../store/useFlow'
import { describeBytes } from '../lib/image'
import { Banner, PanelHead, Spinner } from '../components/ui'
import { Icon } from '../components/Icons'
import { CameraCapture, canLiveCapture } from '../features/capture/CameraCapture'
import { CropStep } from '../components/CropStep'
import { assetUrl } from '../lib/api'

const TIPS = [
  { icon: 'camera' as const, title: '拍全题目和解答', desc: '题干、选项和已写的步骤都入镜' },
  { icon: 'bulb' as const, title: '正对纸面，避开阴影', desc: '光线均匀、画面不歪最利于识别' },
  { icon: 'crop' as const, title: '自动裁切与摆正', desc: '选图后可微调范围，框外内容不识别' },
]

export function UploadView({ flow }: { flow: FlowApi }) {
  const { state } = flow
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [liveOpen, setLiveOpen] = useState(false)
  const [liveOk] = useState(canLiveCapture)

  // 选好图先框选：自动圈出纸张、可手动微调，确认后自动上传并识别
  if (state.pendingCrop) {
    return (
      <section className="panel crop-panel">
        {state.error && (
          <Banner tone="err">
            <strong>{state.error.title}</strong>
            {state.error.detail && <div style={{ marginTop: 2 }}>{state.error.detail}</div>}
            {state.error.hint && <div className="hint" style={{ marginTop: 4 }}>{state.error.hint}</div>}
          </Banner>
        )}
        <CropStep
          file={state.pendingCrop.file}
          isExam={state.pendingCrop.isExam}
          busy={state.uploading}
          onCancel={flow.cancelCrop}
          onReplace={(f, isExam) => flow.replacePendingCrop(f, isExam)}
          onConfirm={(prepared) => void flow.applyCrop(prepared)}
        />
      </section>
    )
  }

  // 失败恢复态：照片已经在本机（或已上传），无需重拍，一键重试
  const recovering = Boolean(state.prepared) && (Boolean(state.error) || Boolean(state.uploadMeta))

  return (
    <div className="upload-page">
      <section className="capture-hero">
        <div className="capture-hero-head">
          <div className="eyebrow">STEP 01 · 拍题录入</div>
          <h1>拍下这道错题，剩下的交给它</h1>
          <p>题干和自己的解答一起拍进来。框选确认后自动上传、识别、批改，一道题约 30 秒。</p>
        </div>

        {state.error && !recovering && (
          <Banner tone="err">
            <strong>{state.error.title}</strong>
            {state.error.detail && <div style={{ marginTop: 2 }}>{state.error.detail}</div>}
            {state.error.hint && <div className="hint" style={{ marginTop: 4 }}>{state.error.hint}</div>}
          </Banner>
        )}

        {recovering ? (
          <div className="recovery-card">
            <div className="recovery-thumb">
              {state.prepared && <img src={state.prepared.url} alt="待识别照片预览" />}
            </div>
            <div className="recovery-body">
              <div className="recovery-tag">
                <Icon name="shield" size={14} /> 照片已保留，不用重拍
              </div>
              <h2>{state.error ? state.error.title : '照片已就绪'}</h2>
              {state.error?.detail && <p className="recovery-detail">{state.error.detail}</p>}
              {state.error?.hint && <p className="hint">{state.error.hint}</p>}
              {state.uploadMeta?.dedup_hit && (
                <p className="hint">这张图与之前的记录重复，已复用原图，不会重复归档。</p>
              )}
              {state.prepared && (
                <div className="recovery-meta">
                  {state.prepared.width > 0 && (
                    <span>
                      {state.prepared.width} × {state.prepared.height}
                    </span>
                  )}
                  <span>{describeBytes(state.prepared.blob.size)}</span>
                  {state.uploadMeta && <span>已上传</span>}
                </div>
              )}
              <div className="row" style={{ marginTop: 14 }}>
                <button className="btn btn-primary btn-lg" onClick={() => void flow.retryPipeline()}>
                  <Icon name="refresh" size={16} />
                  {state.uploadMeta ? '重新识别' : '重新上传并识别'}
                </button>
                <button className="btn" onClick={flow.reset}>
                  换一张照片
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div
              className={`capture-zone${dragging ? ' dragging' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                const f = e.dataTransfer.files?.[0]
                if (f) void flow.pickFile(f, state.isExam)
              }}
            >
              <div className="capture-tiles">
                <button className="capture-tile capture-tile-primary" onClick={() => cameraRef.current?.click()}>
                  <span className="capture-tile-icon">
                    <Icon name="camera" size={26} />
                  </span>
                  <span className="capture-tile-text">
                    <strong>拍照录入</strong>
                    <small>打开相机，拍下题目与你的解答</small>
                  </span>
                  <Icon name="arrowRight" size={18} className="capture-tile-arrow" />
                </button>
                <button className="capture-tile" onClick={() => galleryRef.current?.click()}>
                  <span className="capture-tile-icon">
                    <Icon name="image" size={24} />
                  </span>
                  <span className="capture-tile-text">
                    <strong>从相册选择</strong>
                    <small>相册照片、截图或已拍的作业</small>
                  </span>
                  <Icon name="arrowRight" size={18} className="capture-tile-arrow" />
                </button>
              </div>
              <div className="capture-drop-note">
                <Icon name="upload" size={14} />
                电脑上也可以把图片直接拖到这里
                <span className="dot-sep">·</span>
                JPG / PNG / WebP
                <span className="dot-sep">·</span>
                单张 ≤ 12MB
                {liveOk && (
                  <>
                    <span className="dot-sep">·</span>
                    <button className="link-btn" onClick={() => setLiveOpen(true)}>
                      页内取景拍照
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="capture-options">
              <label className="toggle-chip">
                <input
                  type="checkbox"
                  checked={state.isExam}
                  onChange={(e) => flow.setExamFlag(e.target.checked)}
                />
                <span className="toggle-chip-box" aria-hidden="true">
                  <Icon name="check" size={12} strokeWidth={2.6} />
                </span>
                <span>
                  本题来自<strong>真题 / 考试原卷</strong>
                </span>
              </label>
              <span className="hint capture-privacy">
                仅作来源标记；图片与识别文本会交给模型服务处理，用于和题库比对。
              </span>
            </div>

            <input
              ref={cameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void flow.pickFile(f, state.isExam)
                e.target.value = ''
              }}
            />
            <input
              ref={galleryRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void flow.pickFile(f, state.isExam)
                e.target.value = ''
              }}
            />
          </>
        )}

        <div className="photo-tips">
          {TIPS.map((t) => (
            <div key={t.title} className="photo-tip">
              <span className="photo-tip-icon">
                <Icon name={t.icon} size={17} />
              </span>
              <div>
                <strong>{t.title}</strong>
                <span>{t.desc}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <CameraCapture
        open={liveOpen}
        onClose={() => setLiveOpen(false)}
        onUse={(f) => {
          setLiveOpen(false)
          void flow.pickFile(f, state.isExam)
        }}
      />

      <section className="panel samples-panel">
        <div className="samples-head">
          <PanelHead
            eyebrow="Demo Set"
            title={state.meta?.is_mock ? '演示样本（8 条）' : '没有现成的题？用样本试一遍'}
            sub={
              state.meta?.is_mock
                ? '当前未配置模型密钥，识别结果来自标注样本'
                : '8 道标注样本覆盖双通道冲突、涂改、低置信与题库未命中，点一下即可体验完整流程'
            }
          />
        </div>
        {state.meta?.is_mock && (
          <Banner tone="info">
            演示模式：8 条样本覆盖手写、公式、涂改、低置信、双通道冲突、题库未命中。填入{' '}
            <code className="mono">.env</code> 密钥后自动切到真实模型。
          </Banner>
        )}
        <div className="sample-grid">
          {state.meta?.samples.map((s, i) => (
            <button
              key={s.sample_id}
              className="sample-card"
              disabled={state.uploading}
              onClick={() => void flow.pickSample(s.sample_id, assetUrl(s.image_url), state.isExam)}
            >
              <div className="thumb">
                <img src={assetUrl(s.image_url)} alt={s.title} loading="lazy" />
                <span className="sample-index">{String(i + 1).padStart(2, '0')}</span>
              </div>
              <div className="meta">
                <span className="name">{s.title}</span>
                <span className="tag">{s.tag}</span>
              </div>
            </button>
          ))}
          {!state.meta && (
            <div className="hint">
              <Spinner /> 正在加载样本…
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
