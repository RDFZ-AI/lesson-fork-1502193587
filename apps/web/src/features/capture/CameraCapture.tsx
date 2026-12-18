import { useCallback, useEffect, useRef, useState } from 'react'

/** B 通道能力探测：非安全上下文、无 mediaDevices、明确桌面指针时不可用 */
export function canLiveCapture(): boolean {
  if (typeof window === 'undefined') return false
  if (!window.isSecureContext) return false
  if (!navigator.mediaDevices?.getUserMedia) return false
  // 桌面端按 Q-1 默认只走文件选择；仅触屏小屏才显示页内取景
  const touch = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches
  return touch && window.innerWidth < 1024
}

interface Props {
  open: boolean
  onClose: () => void
  onUse: (file: File) => void
}

const MAX_SHOTS = 9
const SESSION_MS = 3 * 60 * 1000

/**
 * 页内取景（B 通道，可选）：
 * - 仅具备能力的移动端出现；A 通道（input capture）始终保留；
 * - 抓帧后进入缩略图条，用户选一张继续，其余留在本地不落库（批量导入属 ⑭，尚未实现）；
 * - 卸载 / pagehide / 切后台必须释放视频流。
 */
export function CameraCapture({ open, onClose, onUse }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [shots, setShots] = useState<{ url: string; blob: Blob }[]>([])
  const [selected, setSelected] = useState(0)
  const [torch, setTorch] = useState<{ on: boolean; supported: boolean }>({ on: false, supported: false })

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setReady(false)
  }, [])

  // 开流（必须由用户手势触发；本组件只在点击后被挂载）
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(null)
    setShots([])
    setSelected(0)

    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          void videoRef.current.play().catch(() => undefined)
        }
        const track = stream.getVideoTracks()[0]
        const caps: any = track?.getCapabilities?.() ?? {}
        setTorch({ on: false, supported: Boolean(caps.torch) })
        timerRef.current = window.setTimeout(() => {
          setError('连续拍摄已超过 3 分钟，建议改用系统相机（发热与耗电）')
          stop()
        }, SESSION_MS)
      })
      .catch((e: any) => {
        const name = e?.name ?? ''
        if (name === 'NotAllowedError') setError('未获得相机权限，可改用「拍照」或相册')
        else if (name === 'NotFoundError') setError('没有可用摄像头，请改用「拍照」或相册')
        else if (name === 'NotReadableError') setError('相机被其他应用占用，请关闭后重试')
        else setError('无法启动页内取景，请改用「拍照」或相册')
      })

    return () => {
      cancelled = true
      stop()
    }
  }, [open, stop])

  // 页面隐藏 / 离开时释放摄像头，避免指示灯常亮
  useEffect(() => {
    if (!open) return
    const onHide = () => stop()
    const onVis = () => {
      if (document.visibilityState === 'hidden') stop()
    }
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onVis)
      stop()
    }
  }, [open, stop])

  // 关闭时回收缩略图 URL
  useEffect(() => {
    if (open) return
    shots.forEach((s) => URL.revokeObjectURL(s.url))
    setShots([])
  }, [open, shots])

  const shoot = () => {
    const v = videoRef.current
    if (!v || !v.videoWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
    canvas.toBlob(
      (blob) => {
        if (!blob) return
        const url = URL.createObjectURL(blob)
        setShots((prev) => {
          const next = [...prev, { url, blob }].slice(-MAX_SHOTS)
          setSelected(next.length - 1)
          return next
        })
      },
      'image/jpeg',
      0.9,
    )
  }

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track) return
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch.on }] } as any)
      setTorch((t) => ({ ...t, on: !t.on }))
    } catch {
      setTorch((t) => ({ ...t, supported: false }))
    }
  }

  if (!open) return null

  const current = shots[selected]?.blob
  const use = () => {
    if (!current) return
    onUse(new File([current], `live-${Date.now()}.jpg`, { type: 'image/jpeg' }))
  }

  return (
    <div className="modal-mask" role="dialog" aria-modal="true" aria-label="页内取景">
      <div className="modal-card camera-modal">
        <div className="camera-stage">
          <video ref={videoRef} autoPlay muted playsInline onLoadedMetadata={() => setReady(true)} />
          <div className="camera-guide" aria-hidden="true" />
          {!ready && !error && <div className="camera-tip">正在启动相机…</div>}
          {error && <div className="camera-error">{error}</div>}
        </div>

        {shots.length > 0 && (
          <div className="camera-thumbs">
            {shots.map((s, i) => (
              <button
                key={s.url}
                className={`camera-thumb${i === selected ? ' active' : ''}`}
                onClick={() => setSelected(i)}
                aria-label={`第 ${i + 1} 张`}
              >
                <img src={s.url} alt="" />
              </button>
            ))}
          </div>
        )}

        <div className="camera-bar">
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          {torch.supported && (
            <button className="btn" onClick={() => void toggleTorch()}>
              {torch.on ? '关手电' : '开手电'}
            </button>
          )}
          <button className="btn btn-primary" disabled={!ready || !!error} onClick={shoot}>
            快门
          </button>
          <button className="btn btn-primary" disabled={!current} onClick={use}>
            使用这张
          </button>
        </div>
        <div className="hint" style={{ padding: '0 14px 12px' }}>
          页内取景为辅助通道；多页批量导入（⑭）尚未实现，本轮只用所选一张，其余不落库。
        </div>
      </div>
    </div>
  )
}
