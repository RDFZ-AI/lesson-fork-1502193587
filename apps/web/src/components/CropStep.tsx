import { useCallback, useEffect, useRef, useState } from 'react'
import {
  analyzePhoto,
  cropToPrepared,
  detectContentRect,
  loadOriginal,
  PHOTO_ISSUE_TEXT,
  qualityLevels,
  rotatedSize,
  type CropRect,
  type LoadedImage,
  type PhotoQuality,
  type PreparedImage,
  type QuarterTurn,
} from '../lib/image'
import { Icon } from './Icons'
import { Spinner } from './ui'

const MIN = 0.12

function clamp01(v: number) {
  return Math.min(1, Math.max(0, v))
}

/**
 * 拍题第二步：自动框出纸张范围 + 拖拽微调 + 旋转摆正。
 * 打开即给出智能框选结果与照片质检；确认后自动上传并识别（无需再点第二次按钮）。
 */
export function CropStep({
  file,
  isExam,
  onCancel,
  onConfirm,
  onReplace,
  busy,
}: {
  file: File
  isExam: boolean
  onCancel: () => void
  onConfirm: (prepared: PreparedImage) => void
  /** 「重拍 / 换一张」：直接在框选页替换原图，不退回上传页 */
  onReplace?: (file: File, isExam: boolean) => void
  busy?: boolean
}) {
  const [loaded, setLoaded] = useState<LoadedImage | null>(null)
  const [rotation, setRotation] = useState<QuarterTurn>(0)
  const [rect, setRect] = useState<CropRect>({ x: 0.03, y: 0.03, w: 0.94, h: 0.94 })
  const [quality, setQuality] = useState<PhotoQuality | null>(null)
  const [detected, setDetected] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ mode: string; startX: number; startY: number; rect: CropRect } | null>(null)
  const retakeRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    setLoaded(null)
    setQuality(null)
    setError(null)
    setRotation(0)
    loadOriginal(file)
      .then((l) => {
        if (!alive) {
          URL.revokeObjectURL(l.url)
          return
        }
        setLoaded(l)
        // 打开即做两件事：质检（清晰/亮度/对比度）+ 自动找纸张边界
        setQuality(analyzePhoto(l.img, l.width, l.height))
        const smart = detectContentRect(l.img, l.width, l.height, 0)
        setRect(smart.rect)
        setDetected(smart.detected)
      })
      .catch(() => alive && setError('无法读取这张图片，请换一张重试'))
    return () => {
      alive = false
    }
  }, [file])

  useEffect(() => {
    if (!loaded) return
    return () => URL.revokeObjectURL(loaded.url)
  }, [loaded])

  const size = loaded ? rotatedSize(loaded.width, loaded.height, rotation) : { w: 1, h: 1 }
  const [maxW, setMaxW] = useState(720)
  useEffect(() => {
    const calc = () => {
      const aspect = size.w / Math.max(1, size.h)
      const vh = window.innerHeight
      const tall = window.innerWidth < 768 ? 0.48 : 0.54
      const widthRoom = window.innerWidth < 768 ? window.innerWidth - 28 : Math.min(window.innerWidth - 420, 860)
      setMaxW(Math.max(220, Math.min(widthRoom, vh * tall * aspect)))
    }
    calc()
    window.addEventListener('resize', calc)
    return () => window.removeEventListener('resize', calc)
  }, [size.w, size.h])

  const onPointerDown = useCallback(
    (mode: string) => (e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const box = stageRef.current?.getBoundingClientRect()
      if (!box) return
      dragRef.current = { mode, startX: e.clientX, startY: e.clientY, rect: { ...rect } }
      ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    },
    [rect],
  )

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current
    const box = stageRef.current?.getBoundingClientRect()
    if (!d || !box) return
    const dx = (e.clientX - d.startX) / box.width
    const dy = (e.clientY - d.startY) / box.height
    let { x, y, w, h } = d.rect
    if (d.mode === 'move') {
      x = clamp01(Math.min(1 - w, x + dx))
      y = clamp01(Math.min(1 - h, y + dy))
    } else {
      if (d.mode.includes('w')) {
        const nx = clamp01(Math.min(x + dx, x + w - MIN))
        w = w + (x - nx)
        x = nx
      }
      if (d.mode.includes('e')) w = Math.max(MIN, Math.min(1 - x, w + dx))
      if (d.mode.includes('n')) {
        const ny = clamp01(Math.min(y + dy, y + h - MIN))
        h = h + (y - ny)
        y = ny
      }
      if (d.mode.includes('s')) h = Math.max(MIN, Math.min(1 - y, h + dy))
    }
    setRect({ x, y, w, h })
  }, [])

  const onPointerUp = useCallback(() => {
    dragRef.current = null
  }, [])

  function rotateTo(next: QuarterTurn) {
    if (!loaded) return
    setRotation(next)
    const smart = detectContentRect(loaded.img, loaded.width, loaded.height, next)
    setRect(smart.rect)
    setDetected(smart.detected)
  }

  function smartSelect() {
    if (!loaded) return
    const smart = detectContentRect(loaded.img, loaded.width, loaded.height, rotation)
    setRect(smart.rect)
    setDetected(smart.detected)
  }

  async function confirm() {
    if (!loaded) return
    setWorking(true)
    setError(null)
    try {
      const prepared = await cropToPrepared(loaded.img, rect, rotation)
      onConfirm(prepared)
    } catch (e) {
      setError(e instanceof Error ? e.message : '裁剪失败，请重试')
    } finally {
      setWorking(false)
    }
  }

  const disabled = working || busy || !loaded
  const levels = quality ? qualityLevels(quality) : null

  return (
    <div className="crop-wrap">
      <div className="crop-topline">
        <span className="crop-tag">
          <Icon name="target" size={14} /> 框选题目
        </span>
        <span className="crop-guide">拖动方框圈住题目和解答，框外内容不会送去识别</span>
        <div className="crop-quality-chips" aria-label="照片质量">
          {isExam && <span className="q-chip q-chip-neutral">真题 / 原卷</span>}
          {levels && (
            <>
              <span className={`q-chip q-${levels.sharpness.tone}`}>清晰度 {levels.sharpness.label}</span>
              <span className={`q-chip q-${levels.brightness.tone}`}>亮度 {levels.brightness.label}</span>
              {levels.contrast.tone !== 'ok' && <span className={`q-chip q-${levels.contrast.tone}`}>对比度 {levels.contrast.label}</span>}
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="crop-error" role="alert">
          <Icon name="alert" size={15} /> {error}
        </div>
      )}

      <div className="crop-layout">
        <div className="crop-main">
          <div
            className="crop-stage"
            ref={stageRef}
            style={{ aspectRatio: `${size.w} / ${size.h}`, width: `min(100%, ${Math.round(maxW)}px)` }}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            {loaded ? (
              <img
                className="crop-img"
                src={loaded.url}
                alt="待框选的原图"
                style={{ transform: `rotate(${rotation}deg)` }}
                draggable={false}
              />
            ) : (
              <div className="crop-loading">
                <Spinner /> 正在读取图片…
              </div>
            )}

            {loaded && (
              <>
                <div
                  className="crop-shade"
                  style={{
                    clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0,
                      ${rect.x * 100}% ${rect.y * 100}%, ${rect.x * 100}% ${(rect.y + rect.h) * 100}%,
                      ${(rect.x + rect.w) * 100}% ${(rect.y + rect.h) * 100}%, ${(rect.x + rect.w) * 100}% ${rect.y * 100}%,
                      ${rect.x * 100}% ${rect.y * 100}%)`,
                  }}
                />
                <div
                  className="crop-box"
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.w * 100}%`,
                    height: `${rect.h * 100}%`,
                  }}
                  onPointerDown={onPointerDown('move')}
                >
                  <i className="crop-grid v1" />
                  <i className="crop-grid v2" />
                  <i className="crop-grid h1" />
                  <i className="crop-grid h2" />
                  <span className="crop-size-tag">
                    {(rect.w * 100).toFixed(0)}% × {(rect.h * 100).toFixed(0)}%
                  </span>
                  <span className="crop-handle nw" onPointerDown={onPointerDown('nw')} />
                  <span className="crop-handle ne" onPointerDown={onPointerDown('ne')} />
                  <span className="crop-handle sw" onPointerDown={onPointerDown('sw')} />
                  <span className="crop-handle se" onPointerDown={onPointerDown('se')} />
                </div>
              </>
            )}
          </div>

          <div className="crop-tools" role="toolbar" aria-label="框选工具">
            <button className="btn btn-sm" onClick={() => rotateTo(((rotation + 270) % 360) as QuarterTurn)} disabled={disabled}>
              <Icon name="rotateLeft" size={15} /> 左转 90°
            </button>
            <button className="btn btn-sm" onClick={() => rotateTo(((rotation + 90) % 360) as QuarterTurn)} disabled={disabled}>
              <Icon name="rotateRight" size={15} /> 右转 90°
            </button>
            <button className="btn btn-sm" onClick={() => rotateTo(((rotation + 180) % 360) as QuarterTurn)} disabled={disabled}>
              <Icon name="flip" size={15} /> 转 180°
            </button>
            <span className="crop-tools-sep" aria-hidden="true" />
            <button className="btn btn-sm" onClick={smartSelect} disabled={disabled}>
              <Icon name="sparkles" size={15} /> 智能框选
            </button>
            <button
              className="btn btn-sm"
              onClick={() => {
                setRect({ x: 0, y: 0, w: 1, h: 1 })
                setDetected(false)
              }}
              disabled={disabled}
            >
              <Icon name="crop" size={15} /> 整张
            </button>
            <span className="crop-angle">{rotation}°</span>
          </div>
        </div>

        <aside className="crop-side">
          <div className="crop-card">
            <div className="crop-card-title">
              <Icon name={quality?.level === 'good' ? 'shield' : 'info'} size={15} />
              照片检查
            </div>
            {levels ? (
              <>
                <dl className="crop-kv">
                  <dt>清晰度</dt>
                  <dd className={`tone-${levels.sharpness.tone}`}>{levels.sharpness.label}</dd>
                  <dt>亮度</dt>
                  <dd className={`tone-${levels.brightness.tone}`}>{levels.brightness.label}</dd>
                  <dt>对比度</dt>
                  <dd className={`tone-${levels.contrast.tone}`}>{levels.contrast.label}</dd>
                  <dt>分辨率</dt>
                  <dd className={`tone-${levels.resolution.tone}`}>{levels.resolution.label}</dd>
                </dl>
                {quality && quality.issues.length > 0 ? (
                  <div className="crop-issues">
                    {quality.issues.slice(0, 2).map((code) => (
                      <div key={code} className="crop-issue">
                        <Icon name="alert" size={14} /> {PHOTO_ISSUE_TEXT[code]}
                      </div>
                    ))}
                    <div className="hint">仍可继续：识别后会交给你逐条确认；偏暗/发灰的照片会自动做轻度对比度增强。</div>
                  </div>
                ) : (
                  <div className="crop-ok">
                    <Icon name="check" size={14} /> 照片清晰、光线合适，可以直接识别
                  </div>
                )}
              </>
            ) : (
              <div className="hint">正在分析照片…</div>
            )}
          </div>

          <div className="crop-card crop-card-soft">
            <div className="crop-card-title">
              <Icon name="bulb" size={15} />
              {detected ? '已自动找到纸张范围' : '拍题小贴士'}
            </div>
            <ul className="crop-tips">
              {detected ? (
                <>
                  <li>虚线框已圈住整张纸，通常无需调整</li>
                  <li>只想要其中一道题？拖四角把其它题排除在外</li>
                  <li>照片拍歪了？用左转 / 右转 90° 摆正</li>
                </>
              ) : (
                <>
                  <li>让题目占满画面，题干和自己的解答都要拍到</li>
                  <li>尽量正对纸面，避免阴影和反光</li>
                  <li>一次只拍一道题，框选会更准确</li>
                </>
              )}
            </ul>
          </div>
        </aside>
      </div>

      <div className="crop-footer">
        <div className="crop-footer-left">
          <button className="btn btn-ghost" onClick={onCancel} disabled={disabled}>
            取消
          </button>
          {onReplace && (
            <>
              <button className="btn btn-sm" onClick={() => retakeRef.current?.click()} disabled={disabled}>
                <Icon name="camera" size={15} /> 重拍
              </button>
              <button className="btn btn-sm" onClick={() => galleryRef.current?.click()} disabled={disabled}>
                <Icon name="image" size={15} /> 换一张
              </button>
              <input
                ref={retakeRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) onReplace(f, isExam)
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
                  if (f) onReplace(f, isExam)
                  e.target.value = ''
                }}
              />
            </>
          )}
        </div>
        <div className="crop-footer-right">
          <span className="crop-auto-hint">
            <Icon name="sparkles" size={14} /> 确认后自动上传并识别
          </span>
          <button className="btn btn-primary btn-lg" onClick={() => void confirm()} disabled={disabled}>
            {working || busy ? <Spinner /> : null}
            {working || busy ? '正在处理…' : '识别这道题'}
            {!(working || busy) && <Icon name="arrowRight" size={16} />}
          </button>
        </div>
      </div>
    </div>
  )
}
