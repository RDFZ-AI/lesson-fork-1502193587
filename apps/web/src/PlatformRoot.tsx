import { useSyncExternalStore } from 'react'
import App from './App'
import { identityVersion, subscribeIdentity } from './lib/identity'

export default function PlatformRoot() {
  const version = useSyncExternalStore(subscribeIdentity, identityVersion, identityVersion)
  // 身份变化时销毁旧用户的表单、结果和组件请求；保持 iframe、文档 URL 和原 hash 路由。
  return <App key={version} />
}
