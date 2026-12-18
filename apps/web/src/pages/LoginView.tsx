import { useRef, useState } from 'react'
import { restoreSession, type PublicUser } from '../lib/api'
import { requestPlatformLogin } from '../lib/identity'
import { Banner, Spinner } from '../components/ui'

export function LoginView({ onAuthed }: { onAuthed: (user: PublicUser) => void }) {
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function login() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      const user = await restoreSession()
      if (user) onAuthed(user)
      else requestPlatformLogin()
    } finally { pending.current = false; setBusy(false) }
  }
  return <div className="auth-layout">
    <section className="panel auth-panel">
      <div className="eyebrow">错题本 · 费曼融合</div>
      <h2>确认学生身份</h2>
      <p className="hint">使用当前宿主身份进入自己的错题本。无需注册课件账号或输入课件密码。</p>
      <button className="btn btn-primary btn-lg btn-block" disabled={busy} onClick={() => void login()}>
        {busy && <Spinner />} 学生登录
      </button>
      <Banner tone="info">关闭身份选择框后仍可留在本页，之后可再次点击登录。本机匿名草稿与服务端已登录记录分开保存，不自动认领；请先登录再上传、识别或保存成绩。旧课件账号的数据不会按姓名或邮箱自动迁入。</Banner>
    </section>
    <aside className="auth-side">
      <h2>一道错题，四步走完</h2>
      <ol className="auth-steps">
        <li><b>① 拍照上传</b><span>图片校正、降采样和安全归档</span></li>
        <li><b>② 双通道识别</b><span>识别题干、公式与手写步骤</span></li>
        <li><b>②b 回显确认</b><span>逐条核对并裁定冲突</span></li>
        <li><b>③④ 定位与批改</b><span>题库优先，未命中时明确标注模型解答</span></li>
      </ol>
    </aside>
  </div>
}
