/** 客户端图片预处理：EXIF 方向校正 → 长边降采样 → JPEG 重编码 → 感知哈希 / 清晰度自检 */

export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024

const LONG_EDGE = 1800
const HASH_SIZE = 8

export interface PreparedImage {
  blob: Blob
  width: number
  height: number
  url: string
  phash: string
  sharpness: number
  originalBytes: number
  name: string
  /** 最终成片的清晰度/亮度/对比度评估（用于确认前的质量提示） */
  quality?: PhotoQuality
}

/** 拍题质量评估：只用相对宽松的阈值给建议，不阻塞流程 */
export interface PhotoQuality {
  /** 平均亮度 0–255 */
  brightness: number
  /** 亮度标准差，越大对比越强 */
  contrast: number
  /** 拉普拉斯方差，越小越糊 */
  sharpness: number
  /** 分辨率（短边像素） */
  shortEdge: number
  /** 低分辨率 / 偏暗 / 偏亮 / 对比度低 / 可能模糊 */
  issues: PhotoIssueCode[]
  level: 'good' | 'notice'
}

export type PhotoIssueCode = 'dark' | 'bright' | 'low_contrast' | 'blurry' | 'low_res'

export const PHOTO_ISSUE_TEXT: Record<PhotoIssueCode, string> = {
  dark: '环境偏暗，文字对比可能不足',
  bright: '画面偏亮或反光，公式容易发虚',
  low_contrast: '明暗对比偏弱，铅笔字可能看不清',
  blurry: '清晰度偏低，上下标容易识别错',
  low_res: '分辨率偏低，建议离题目近一点重拍',
}

export function qualityLevels(q: Pick<PhotoQuality, 'sharpness' | 'brightness' | 'contrast' | 'shortEdge'>): {
  sharpness: { label: string; tone: 'ok' | 'warn' | 'err' }
  brightness: { label: string; tone: 'ok' | 'warn' | 'err' }
  contrast: { label: string; tone: 'ok' | 'warn' | 'err' }
  resolution: { label: string; tone: 'ok' | 'warn' | 'err' }
} {
  return {
    sharpness:
      q.sharpness >= 160
        ? { label: '清晰', tone: 'ok' }
        : q.sharpness >= 70
          ? { label: '一般', tone: 'warn' }
          : { label: '偏糊', tone: 'err' },
    // 纸面扫描件天然高亮（均值 230–245）是正常现象，只有接近纯白过曝才提示
    brightness:
      q.brightness < 70
        ? { label: '过暗', tone: 'err' }
        : q.brightness < 92
          ? { label: '偏暗', tone: 'warn' }
          : q.brightness > 248
            ? { label: '偏亮', tone: 'warn' }
            : { label: '适中', tone: 'ok' },
    // 白纸黑字的亮度标准差本来就小（约 6–10），阈值按文档场景校准
    contrast:
      q.contrast >= 6 ? { label: '清楚', tone: 'ok' } : q.contrast >= 4.2 ? { label: '一般', tone: 'warn' } : { label: '偏弱', tone: 'err' },
    resolution:
      q.shortEdge >= 800
        ? { label: `${q.shortEdge}px`, tone: 'ok' }
        : q.shortEdge >= 600
          ? { label: `${q.shortEdge}px`, tone: 'warn' }
          : { label: `${q.shortEdge}px`, tone: 'err' },
  }
}

/** 对任意可绘制对象做拍题质检（内部缩到短边 ≤ 220px，毫秒级） */
export function analyzePhoto(source: Drawable, width: number, height: number): PhotoQuality {
  const scale = Math.min(1, 220 / Math.max(width || 1, height || 1))
  const w = Math.max(8, Math.round((width || 1) * scale))
  const h = Math.max(8, Math.round((height || 1) * scale))
  const canvas = drawTo(source, w, h)
  const data = canvas.getContext('2d')!.getImageData(0, 0, w, h).data
  const gray = new Float32Array(w * h)
  let sum = 0
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const g = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    gray[p] = g
    sum += g
  }
  const brightness = sum / gray.length
  let variance = 0
  for (let i = 0; i < gray.length; i++) variance += (gray[i] - brightness) ** 2
  const contrast = Math.sqrt(variance / gray.length)
  // 拉普拉斯方差：在归一化后的 240 级缩略图上计算，阈值与视觉效果对齐
  const sharpness = computeSharpnessLocal(gray, w, h)
  const shortEdge = Math.min(width, height)
  const issues: PhotoIssueCode[] = []
  if (brightness < 70) issues.push('dark')
  if (brightness > 248) issues.push('bright')
  if (contrast < 6) issues.push('low_contrast')
  if (sharpness < 70) issues.push('blurry')
  if (shortEdge < 600) issues.push('low_res')
  return {
    brightness: Math.round(brightness),
    contrast: Math.round(contrast),
    sharpness: Math.round(sharpness),
    shortEdge,
    issues,
    level: issues.length ? 'notice' : 'good',
  }
}

function computeSharpnessLocal(gray: Float32Array, w: number, h: number): number {
  const vals: number[] = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      vals.push(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w])
    }
  }
  if (!vals.length) return 0
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length
  return vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length
}

/* ------------------------- 智能框选（拍题页） ------------------------- */

export interface SmartCropResult {
  rect: CropRect
  /** true = 成功从深色桌面/阴影里找出纸张范围；false = 整页近似铺满，退回轻微留边 */
  detected: boolean
}

/** 把未旋转坐标系下的归一化矩形变换到「旋转 rotation 度后」的坐标系 */
export function rotateRect(rect: CropRect, rotation: QuarterTurn): CropRect {
  const { x, y, w, h } = rect
  if (rotation === 90) return { x: 1 - (y + h), y: x, w: h, h: w }
  if (rotation === 180) return { x: 1 - (x + w), y: 1 - (y + h), w, h }
  if (rotation === 270) return { x: y, y: 1 - (x + w), w: h, h: w }
  return rect
}

/**
 * 自动找纸张范围：把图片缩到 ≤ 160px，按「边框平均亮度 vs 内部亮区」分割。
 * 适用于最常见的拍题场景——深色桌面上的浅色纸张；截图/扫描件则直接留 3% 安全边。
 * 判定在未旋转坐标下完成，再按 rotation 换算到旋转后的坐标系（保证与框选框一致）。
 * 纯客户端启发式，不追求完美，用户随时可手动微调或点「整张」。
 */
export function detectContentRect(source: Drawable, width: number, height: number, rotation: QuarterTurn = 0): SmartCropResult {
  const fallback = () => ({ rect: rotateRect({ x: 0.03, y: 0.03, w: 0.94, h: 0.94 }, rotation), detected: false })
  const w0 = width || 1
  const h0 = height || 1
  const scale = Math.min(1, 160 / Math.max(w0, h0))
  const w = Math.max(16, Math.round(w0 * scale))
  const h = Math.max(16, Math.round(h0 * scale))
  const canvas = drawTo(source, w, h)
  const data = canvas.getContext('2d')!.getImageData(0, 0, w, h).data
  const gray = new Float32Array(w * h)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]

  // 1) 四周 6% 边缘取样，判断背景明暗
  const band = Math.max(2, Math.round(Math.min(w, h) * 0.06))
  let borderSum = 0
  let borderN = 0
  let borderSq = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= band && x < w - band && y >= band && y < h - band) continue
      const g = gray[y * w + x]
      borderSum += g
      borderSq += g * g
      borderN++
    }
  }
  const borderMean = borderSum / Math.max(1, borderN)
  const borderStd = Math.sqrt(Math.max(0, borderSq / Math.max(1, borderN) - borderMean * borderMean))

  // 背景不够暗、或本身花杂 → 不冒险裁，回退整页
  if (borderMean > 150 || borderStd > 46) return fallback()

  // 2) 以「明显亮于背景」为纸张像素：阈值 = max(110, 背景均值 + 3.2×背景波动)
  const threshold = Math.max(110, borderMean + Math.max(30, borderStd * 3.2))
  const rowCount = new Float32Array(h)
  const colCount = new Float32Array(w)
  let totalBright = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (gray[y * w + x] > threshold) {
        rowCount[y]++
        colCount[x]++
        totalBright++
      }
    }
  }
  const total = w * h
  if (totalBright < total * 0.08) return fallback()

  const trim = (counts: Float32Array, len: number, minRun: number) => {
    const active = Array.from(counts).map((c) => c > minRun)
    // 轻微平滑：连续 3 行里至少 2 行为真才保留，避免孤立噪点把框撑大
    const smooth = active.map((v, i) => {
      const prev = active[Math.max(0, i - 1)]
      const next = active[Math.min(len - 1, i + 1)]
      return (prev ? 1 : 0) + (v ? 1 : 0) + (next ? 1 : 0) >= 2
    })
    let start = 0
    while (start < len && !smooth[start]) start++
    let end = len - 1
    while (end > start && !smooth[end]) end--
    return { start, end }
  }
  const rows = trim(rowCount, h, Math.max(1, w * 0.06))
  const cols = trim(colCount, w, Math.max(1, h * 0.06))
  const bw = cols.end - cols.start + 1
  const bh = rows.end - rows.start + 1
  const area = (bw * bh) / total
  if (area < 0.08 || area > 0.985) return fallback()

  // 3) 留 2% 安全边，避免把纸张边缘的字切掉
  const padX = bw * 0.02
  const padY = bh * 0.02
  const x0 = Math.max(0, cols.start - padX) / w
  const y0 = Math.max(0, rows.start - padY) / h
  const x1 = Math.min(w, cols.end + 1 + padX) / w
  const y1 = Math.min(h, rows.end + 1 + padY) / h
  return { rect: rotateRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, rotation), detected: true }
}

/**
 * 温和的自动增强：按亮度直方图做 0.5%–99.5% 的对比度拉伸，
 * 偏暗照片再叠一层轻度 gamma。只修正曝光/对比，不改笔画形状，避免影响 OCR。
 */
function enhanceCanvas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  const { width: w, height: h } = canvas
  if (!w || !h) return
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  const hist = new Uint32Array(256)
  const step = Math.max(4, Math.floor(d.length / 4 / 60000) * 4)
  let count = 0
  let lumSum = 0
  for (let i = 0; i < d.length; i += step) {
    const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])
    hist[l]++
    lumSum += l
    count++
  }
  const mean = lumSum / Math.max(1, count)
  const pick = (ratio: number) => {
    const target = count * ratio
    let acc = 0
    for (let v = 0; v < 256; v++) {
      acc += hist[v]
      if (acc >= target) return v
    }
    return 255
  }
  let lo = pick(0.005)
  let hi = pick(0.995)
  const span = hi - lo
  // 白纸扫描件整体已很亮、动态范围也足够 → 不动，避免把干净试卷拉出噪点
  if (mean > 225 || span >= 235) return
  if (span < 36) return
  // 限制强度：最多拉到 1.5 倍对比，gamma 最暗 0.82
  const strength = span >= 200 ? 0.55 : span >= 140 ? 0.8 : 1
  const lo2 = lo
  const hi2 = hi
  const gamma = mean < 100 ? 0.84 + (mean / 100) * 0.12 : 1
  const lut = new Uint8ClampedArray(256)
  for (let v = 0; v < 256; v++) {
    const t = Math.min(1, Math.max(0, (v - lo2) / (hi2 - lo2)))
    const stretched = 255 * (lo2 / 255 + t * ((hi2 - lo2) / 255))
    const mixed = v + (stretched - v) * strength
    lut[v] = 255 * Math.pow(Math.min(1, Math.max(0, mixed / 255)), gamma)
  }
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]]
    d[i + 1] = lut[d[i + 1]]
    d[i + 2] = lut[d[i + 2]]
  }
  ctx.putImageData(img, 0, 0)
}

type Drawable = ImageBitmap | HTMLImageElement | HTMLCanvasElement

async function loadDrawable(file: File): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      // imageOrientation: from-image 让浏览器按 EXIF 方向解码（替代手写 EXIF 解析）
      return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    } catch {
      /* Safari 老版本不支持该参数，走 <img> 兜底 */
    }
  }
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}

function sizeOf(d: Drawable): { w: number; h: number } {
  if (d instanceof HTMLImageElement) return { w: d.naturalWidth, h: d.naturalHeight }
  return { w: d.width, h: d.height }
}

function drawTo(d: Drawable, w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(d, 0, 0, w, h)
  return canvas
}

function toBlob(canvas: HTMLCanvasElement, quality = 0.88): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片编码失败'))), 'image/jpeg', quality)
  })
}

/** 8×8 均值哈希 → 16 位十六进制（64bit） */
function computePhash(d: Drawable): string {
  const canvas = drawTo(d, HASH_SIZE, HASH_SIZE)
  const data = canvas.getContext('2d')!.getImageData(0, 0, HASH_SIZE, HASH_SIZE).data
  const grays: number[] = []
  for (let i = 0; i < data.length; i += 4) {
    grays.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])
  }
  const avg = grays.reduce((a, b) => a + b, 0) / grays.length
  let bits = ''
  for (const g of grays) bits += g > avg ? '1' : '0'
  let hex = ''
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  return hex
}

/** 拉普拉斯方差：值越低越糊（阈值仅作提示，不阻塞流程） */
function computeSharpness(d: Drawable): number {
  const { w, h } = sizeOf(d)
  const scale = Math.min(1, 240 / Math.max(w, h))
  const cw = Math.max(8, Math.round(w * scale))
  const ch = Math.max(8, Math.round(h * scale))
  const canvas = drawTo(d, cw, ch)
  const data = canvas.getContext('2d')!.getImageData(0, 0, cw, ch).data
  const gray = new Float32Array(cw * ch)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
  }
  const vals: number[] = []
  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const i = y * cw + x
      vals.push(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - cw] - gray[i + cw])
    }
  }
  if (!vals.length) return 0
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length
  return vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  const drawable = await loadDrawable(file)
  const { w, h } = sizeOf(drawable)
  if (!w || !h) throw new Error('无法读取图片尺寸')

  const scale = Math.min(1, LONG_EDGE / Math.max(w, h))
  const tw = Math.max(1, Math.round(w * scale))
  const th = Math.max(1, Math.round(h * scale))

  const canvas = drawTo(drawable, tw, th)
  const blob = await toBlob(canvas)

  return {
    blob,
    width: tw,
    height: th,
    url: URL.createObjectURL(blob),
    phash: computePhash(drawable),
    sharpness: Math.round(computeSharpness(drawable)),
    originalBytes: file.size,
    name: file.name || 'capture.jpg',
  }
}

export const SHARPNESS_HINT = 40

export function describeBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/* ------------------------- 框选 / 旋转（拍摄页） ------------------------- */

export interface CropRect {
  /** 归一化坐标，相对“已旋转后”的图像 */
  x: number
  y: number
  w: number
  h: number
}

export type QuarterTurn = 0 | 90 | 180 | 270

export interface LoadedImage {
  img: HTMLImageElement
  url: string
  width: number
  height: number
}

/** 读取原始图片（不重编码），用于框选预览 */
export async function loadOriginal(file: File): Promise<LoadedImage> {
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  await img.decode()
  return { img, url, width: img.naturalWidth, height: img.naturalHeight }
}

/** 按 90° 倍数旋转后的画布尺寸 */
export function rotatedSize(w: number, h: number, rotation: QuarterTurn): { w: number; h: number } {
  return rotation === 90 || rotation === 270 ? { w: h, h: w } : { w, h }
}

function drawRotated(img: HTMLImageElement, rotation: QuarterTurn): HTMLCanvasElement {
  const { w, h } = rotatedSize(img.naturalWidth, img.naturalHeight, rotation)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.rotate((rotation * Math.PI) / 180)
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
  ctx.restore()
  return canvas
}

/**
 * 裁切 + 旋转 + 降采样 + 重算 phash/清晰度。
 * rect 为归一化坐标（相对旋转后的图），undefined 表示整图。
 */
export async function cropToPrepared(
  img: HTMLImageElement,
  rect: CropRect | undefined,
  rotation: QuarterTurn,
): Promise<PreparedImage> {
  const full = drawRotated(img, rotation)
  const r = rect ?? { x: 0, y: 0, w: 1, h: 1 }
  const sx = Math.round(Math.max(0, r.x) * full.width)
  const sy = Math.round(Math.max(0, r.y) * full.height)
  const sw = Math.max(8, Math.round(Math.min(1 - r.x, r.w) * full.width))
  const sh = Math.max(8, Math.round(Math.min(1 - r.y, r.h) * full.height))

  const cropped = document.createElement('canvas')
  cropped.width = sw
  cropped.height = sh
  cropped.getContext('2d', { willReadFrequently: true })!.drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh)

  const scale = Math.min(1, 1800 / Math.max(sw, sh))
  const tw = Math.max(1, Math.round(sw * scale))
  const th = Math.max(1, Math.round(sh * scale))
  const out = document.createElement('canvas')
  out.width = tw
  out.height = th
  out.getContext('2d', { willReadFrequently: true })!.drawImage(cropped, 0, 0, tw, th)
  // 轻度自动增强：偏暗/发灰的试卷拉回可读对比，再生成最终 JPEG
  enhanceCanvas(out)

  const blob = await toBlob(out)
  return {
    blob,
    width: tw,
    height: th,
    url: URL.createObjectURL(blob),
    // phash / 清晰度 / 质检都基于最终成片，避免“裁完哈希还是原图”
    phash: computePhash(out),
    sharpness: Math.round(computeSharpness(out)),
    quality: analyzePhoto(out, tw, th),
    originalBytes: blob.size,
    name: 'crop.jpg',
  }
}
