const root = new URL(location.href)
root.search = ''
root.hash = ''
if (/\/[^/]+\.html?$/i.test(root.pathname)) root.pathname = root.pathname.slice(0, root.pathname.lastIndexOf('/') + 1)
else if (!root.pathname.endsWith('/')) root.pathname += '/'
export const lessonRoot = root.href
export function lessonUrl(path: string): string { return new URL(path.replace(/^\/+/, ''), lessonRoot).href }
let version = 0
let controller = new AbortController()
let lastSnapshot: string | undefined
const listeners = new Set<() => void>()
export const identityVersion = () => version
export const identitySignal = () => controller.signal
export function subscribeIdentity(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function invalidateIdentity() {
  version++
  controller.abort()
  controller = new AbortController()
  for (const listener of listeners) listener()
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]))
  return value
}
// 模块在 React 启动与会话读取之前安装监听器；消息只同步会话，不触发登录。
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'rdfz:lesson-identity-changed') return
  if (!Object.prototype.hasOwnProperty.call(event.data, 'student')) return
  const snapshot = JSON.stringify(canonical(event.data.student ?? null))
  if (snapshot === lastSnapshot) return
  lastSnapshot = snapshot
  invalidateIdentity()
})
export type PlatformLoginSupport = 'ready' | 'missing-student-entry' | 'not-embedded' | 'unknown'

/**
 * 检查当前平台页面是否可能响应「学生登录」。
 *
 * 平台只有在课件的 presentation.studentEntry 非空时才会挂载宿主身份桥并监听
 * iframe 上的 rdfz:lesson-identity；此时课件接口 /api/student-entry/<id> 也会正常工作。
 * 若该策略为空（平台提示「课件未接入平台学生身份」），点击登录分发的事件没有任何监听者，
 * 页面会表现为按钮无反应。这里只读取同源公开的 artifacts 端点做判断，无法确认时不阻断原有分发。
 */
export async function platformLoginSupport(): Promise<PlatformLoginSupport> {
  let frame: HTMLIFrameElement | null = null
  try { frame = window.frameElement as HTMLIFrameElement | null } catch { frame = null }
  if (!frame || window.parent === window) return 'not-embedded'
  const lessonId =
    (frame as HTMLIFrameElement & { dataset?: DOMStringMap }).dataset?.lessonId ||
    /\/lesson-app\/([^/]+)/.exec(location.pathname)?.[1] ||
    ''
  if (!lessonId) return 'unknown'
  try {
    const response = await fetch(new URL(`/api/ensemble/lesson/${encodeURIComponent(lessonId)}/artifacts`, location.origin), {
      cache: 'no-store',
      credentials: 'same-origin',
    })
    if (!response.ok) return 'unknown'
    const data = (await response.json()) as { studentEntry?: unknown } | null
    if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'studentEntry')) return 'unknown'
    return data.studentEntry == null ? 'missing-student-entry' : 'ready'
  } catch {
    return 'unknown'
  }
}

export function requestPlatformLogin(): boolean {
  try {
    const frame = window.frameElement
    if (!frame) return false
    frame.dispatchEvent(new CustomEvent('rdfz:lesson-identity'))
    return true
  } catch {
    return false
  }
}
