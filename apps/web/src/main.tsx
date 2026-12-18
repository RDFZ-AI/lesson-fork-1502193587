import React from 'react'
import ReactDOM from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles/tokens.css'
import './styles/app.css'
import './styles/breakpoints.css'
import './styles/theme.css'
import PlatformRoot from './PlatformRoot'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><PlatformRoot /></React.StrictMode>,
)
// 平台入口不注册离线外壳，避免身份同步及服务响应被旧 Service Worker 缓存。
