import sharp from 'sharp'

export interface NormalizeResult {
  buffer: Buffer
  /** 是否裁掉了多余背景 */
  trimmed: boolean
  width: number
  height: number
  /** 处理耗时（毫秒） */
  ms: number
}

/**
 * 识别前的确定性预处理：只做"裁背景 + 居中 + 限长边"，不做角度猜测。
 *
 * 为什么不在服务端自动纠偏：
 *  - 投影/主轴类估计在真实照片（桌面背景、阴影、汉字多向笔画）上误判率高，
 *    把正图转歪的代价远大于不转；
 *  - 方向与摆正由拍摄页的框选 + 旋转按钮交给学生本人决定，结果确定、可回退。
 */
export async function normalizeForVision(
  input: Buffer,
  opts: { maxLongEdge?: number; quality?: number } = {},
): Promise<NormalizeResult> {
  const started = Date.now()
  const maxLongEdge = opts.maxLongEdge ?? 1600
  const quality = opts.quality ?? 88

  let base = sharp(input).rotate() // 只按 EXIF 摆正
  let trimmed = false
  try {
    const flat = await base.toBuffer({ resolveWithObject: true })
    const cut = await sharp(flat.data).trim({ threshold: 18 }).toBuffer({ resolveWithObject: true })
    if (cut.info.width < flat.info.width * 0.98 || cut.info.height < flat.info.height * 0.98) {
      trimmed = true
      base = sharp(cut.data)
    } else {
      base = sharp(flat.data)
    }
  } catch {
    /* 裁背景失败就保留原图 */
  }

  const sized = await base
    .resize({ width: maxLongEdge, height: maxLongEdge, fit: 'inside', withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true })
  const padX = Math.max(4, Math.round(sized.info.width * 0.02))
  const padY = Math.max(4, Math.round(sized.info.height * 0.02))
  const out = await sharp(sized.data)
    .extend({ top: padY, bottom: padY, left: padX, right: padX, background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true })

  return {
    buffer: out.data,
    trimmed,
    width: out.info.width,
    height: out.info.height,
    ms: Date.now() - started,
  }
}
