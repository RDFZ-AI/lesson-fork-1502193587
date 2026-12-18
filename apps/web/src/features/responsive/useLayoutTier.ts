import { useEffect, useState } from 'react'

export type LayoutTier = 'phone' | 'tablet' | 'desktop'
export type PointerKind = 'coarse' | 'fine'
export type PerfTier = 'low' | 'mid' | 'high'

export interface LayoutInfo {
  tier: LayoutTier
  pointer: PointerKind
  touch: boolean
  perf: PerfTier
}

/**
 * 设备判定：断点为主，pointer / 触控点为辅，UA 不参与布局。
 * 性能分档只降级不升级（内存/核数拿不到时按中档）。
 */
function detect(): LayoutInfo {
  if (typeof window === 'undefined') {
    return { tier: 'desktop', pointer: 'fine', touch: false, perf: 'mid' }
  }
  const w = window.innerWidth
  const tier: LayoutTier = w < 768 ? 'phone' : w < 1024 ? 'tablet' : 'desktop'
  const pointer: PointerKind = window.matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine'
  const touch = navigator.maxTouchPoints > 0

  const mem = (navigator as any).deviceMemory as number | undefined
  const cores = navigator.hardwareConcurrency || 0
  let perf: PerfTier = 'mid'
  if ((mem && mem <= 4) || (cores > 0 && cores <= 4)) perf = 'low'
  else if ((mem ?? 0) >= 8 && cores >= 8) perf = 'high'

  return { tier, pointer, touch, perf }
}

export function useLayoutTier(): LayoutInfo {
  const [info, setInfo] = useState<LayoutInfo>(detect)

  useEffect(() => {
    const update = () => setInfo(detect())
    const mqs = [
      window.matchMedia('(max-width: 767px)'),
      window.matchMedia('(max-width: 1023px)'),
      window.matchMedia('(pointer: coarse)'),
    ]
    mqs.forEach((m) => m.addEventListener('change', update))
    window.addEventListener('resize', update, { passive: true })
    window.addEventListener('orientationchange', update)
    return () => {
      mqs.forEach((m) => m.removeEventListener('change', update))
      window.removeEventListener('resize', update)
      window.removeEventListener('orientationchange', update)
    }
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.tier = info.tier
    root.dataset.pointer = info.pointer
    root.dataset.perf = info.perf
    root.dataset.touch = info.touch ? '1' : '0'
  }, [info])

  return info
}
