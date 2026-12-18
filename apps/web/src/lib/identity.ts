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
export function requestPlatformLogin(): void {
  window.frameElement?.dispatchEvent(new CustomEvent('rdfz:lesson-identity'))
}
