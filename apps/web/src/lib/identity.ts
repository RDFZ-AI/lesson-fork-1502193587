const root = new URL(location.href)
root.search = ''
root.hash = ''
if (/\/[^/]+\.html?$/i.test(root.pathname)) root.pathname = root.pathname.slice(0, root.pathname.lastIndexOf('/') + 1)
else if (!root.pathname.endsWith('/')) root.pathname += '/'
export const lessonRoot = root.href
export function lessonUrl(path: string): string { return new URL(path.replace(/^\/+/, ''), lessonRoot).href }

// 当前浏览器入口只使用宿主会话；移除旧凭证，不删除草稿或历史业务数据。
try { localStorage.removeItem('cuoti_auth_token') } catch { /* 隐私模式 */ }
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
// 在 React 启动和异步会话读取前监听。消息只触发重新确认会话。
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'rdfz:lesson-identity-changed') return
  if (!Object.prototype.hasOwnProperty.call(event.data, 'student')) return
  const snapshot = JSON.stringify(canonical(event.data.student ?? null))
  if (snapshot === lastSnapshot) return
  lastSnapshot = snapshot
  invalidateIdentity()
})
export type PlatformLoginSupport = 'ready' | 'missing-student-entry' | 'not-embedded' | 'unknown'
export async function platformLoginSupport(): Promise<PlatformLoginSupport> {
  try { return window.frameElement && window.parent !== window ? 'ready' : 'not-embedded' }
  catch { return 'not-embedded' }
}
/** 仅在用户主动点击登录、切换身份或受保护操作时调用。 */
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
