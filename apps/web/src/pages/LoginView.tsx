import { useState } from 'react'
import type { PublicUser } from '../lib/api'
import { requestPlatformLogin } from '../lib/identity'
import { Banner } from '../components/ui'

export function LoginView(_props: { onAuthed: (user: PublicUser) => void }) {
  const [notice, setNotice] = useState<string | null>(null)
  function login() {
    setNotice(null)
    if (!requestPlatformLogin()) setNotice('请从平台课件页面打开本应用后选择学生身份。')
  }
  return (
    <div className="auth-layout">
      <section className="panel auth-panel">
        <div className="eyebrow">错题本 · 费曼融合</div>
        <h2>学生登录</h2>
        <p className="hint">先选择平台学生身份，再上传、批改和保存个人错题。无需注册课件账号或输入课件密码。</p>
        <button className="btn btn-primary btn-lg btn-block" onClick={login}>学生登录</button>
        {notice && <Banner tone="warn">{notice}</Banner>}
        <Banner tone="info">本机匿名草稿与服务端已登录记录分开保存，不会自动认领。请先登录再提交；关闭身份选择框不会提交数据。</Banner>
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
  )
}
