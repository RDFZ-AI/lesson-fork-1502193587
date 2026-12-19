import { useEffect, useRef, useState } from 'react'
import { api, ApiError, setAuthToken, type AccountCheck, type PublicUser } from '../lib/api'
import { platformLoginSupport, requestPlatformLogin } from '../lib/identity'
import { Banner, Spinner } from '../components/ui'

type CheckState = 'idle' | 'checking' | 'available' | 'exists' | 'error'

export function LoginView({ onAuthed }: { onAuthed: (user: PublicUser) => void }) {
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [checkState, setCheckState] = useState<CheckState>('idle')
  const [checkData, setCheckData] = useState<AccountCheck | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [platformBusy, setPlatformBusy] = useState(false)
  const seq = useRef(0)

  async function checkNow(value: string): Promise<AccountCheck | null> {
    const current = ++seq.current
    setCheckState('checking')
    setFormError(null)
    try {
      const result = await api.checkAccount(value)
      if (current !== seq.current) return null
      setCheckData(result)
      setCheckState(result.status === 'exists' ? 'exists' : 'available')
      return result
    } catch (e) {
      if (current !== seq.current) return null
      setCheckData(null)
      setCheckState('error')
      setFormError(e instanceof Error ? e.message : '账号检测失败，请重试')
      return null
    }
  }

  // 输入账号时自动检测：是否已存在或已被占用（防抖 450ms）
  useEffect(() => {
    const value = account.trim()
    if (value.length < 2) {
      seq.current++
      setCheckData(null)
      setCheckState('idle')
      setFormError(null)
      return
    }
    setCheckState('checking')
    const current = ++seq.current
    const timer = setTimeout(() => {
      api
        .checkAccount(value)
        .then((result) => {
          if (current !== seq.current) return
          setCheckData(result)
          setCheckState(result.status === 'exists' ? 'exists' : 'available')
          setFormError(null)
        })
        .catch((e) => {
          if (current !== seq.current) return
          setCheckData(null)
          setCheckState('error')
          setFormError(e instanceof Error ? e.message : '账号检测失败，请重试')
        })
    }, 450)
    return () => clearTimeout(timer)
  }, [account])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const value = account.trim()
    if (value.length < 2) {
      setFormError('请输入 2–32 位账号')
      return
    }
    setBusy(true)
    setFormError(null)
    setNotice(null)
    try {
      let state = checkState
      let data = checkData
      if (state === 'idle' || state === 'error' || state === 'checking' || !data || data.account.toLowerCase() !== value.toLowerCase()) {
        const fresh = await checkNow(value)
        if (!fresh) return
        state = fresh.status === 'exists' ? 'exists' : 'available'
        data = fresh
      }
      if (state === 'available') {
        if (password.length < 6) {
          setFormError('首次登录需设置至少 6 位密码')
          return
        }
        if (password !== confirm) {
          setFormError('两次输入的密码不一致')
          return
        }
        try {
          const session = await api.firstLogin({ account: value, password, display_name: displayName.trim() || undefined })
          setAuthToken(session.access_token)
          onAuthed(session.user)
        } catch (err) {
          const e2 = err as ApiError
          if (e2.status === 409 || e2.code === 'ACCOUNT_OCCUPIED' || e2.code === 'ACCOUNT_EXISTS') {
            setFormError('该账号刚被占用，请直接输入密码登录，或更换其他账号。')
            setCheckState('exists')
            setCheckData({ ...(data ?? { account: value, status: 'exists', exists: true, occupied: true, first_login: false, hint: '' }), status: 'exists', exists: true, occupied: true, first_login: false })
          } else {
            setFormError(e2.message || '首次登录失败，请重试')
          }
        }
        return
      }
      if (!password) {
        setFormError('请输入密码')
        return
      }
      try {
        const session = await api.login({ account: value, password })
        setAuthToken(session.access_token)
        onAuthed(session.user)
      } catch (err) {
        const e2 = err as ApiError
        if (e2.status === 404) {
          setFormError('该账号尚未注册，请更换账号或重新检测。')
          setCheckState('idle')
          setCheckData(null)
        } else {
          setFormError(e2.message || '登录失败，请重试')
        }
      }
    } finally {
      setBusy(false)
    }
  }

  async function platformLogin() {
    if (platformBusy) return
    setPlatformBusy(true)
    setNotice(null)
    try {
      const support = await platformLoginSupport()
      if (support === 'not-embedded') {
        setNotice('未检测到 rdfz.ai 课件宿主页面。请从 rdfz.ai 的互动网页页面打开本应用后再使用平台身份登录。')
        return
      }
      if (support === 'missing-student-entry') {
        setNotice('当前互动网页在 rdfz.ai 尚未接入学生身份（未开启学生入口）。可继续使用上方账号密码登录；如需平台身份登录，请课件作者在 rdfz.ai 工作台为本互动网页完成学生设置/学生身份接入后重试。')
        return
      }
      if (!requestPlatformLogin()) {
        setNotice('当前页面不在可登录的宿主环境中，无法打开身份选择框。请直接使用上方账号密码登录。')
      }
    } finally {
      setPlatformBusy(false)
    }
  }

  const isFirstLogin = checkState === 'available'
  const isExisting = checkState === 'exists'

  return (
    <div className="auth-layout">
      <section className="panel auth-panel">
        <div className="eyebrow">错题本 · 费曼融合</div>
        <h2>账号登录</h2>
        <p className="hint">输入账号后自动检测是否已存在：新账号在首次登录时设置密码；已有账号直接输入密码登录。</p>

        <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
          <label className="field-block">
            <span className="field-label">账号</span>
            <input
              className="field"
              value={account}
              maxLength={32}
              autoComplete="username"
              placeholder="学号或自定义账号（2–32 位）"
              onChange={(e) => setAccount(e.target.value)}
            />
          </label>

          {checkState === 'checking' && (
            <div className="hint">
              <Spinner /> 正在检测账号是否已存在或已被占用…
            </div>
          )}
          {isFirstLogin && checkData && (
            <Banner tone="info">账号「{checkData.account}」可用且未被占用，首次登录请设置密码。</Banner>
          )}
          {isExisting && checkData && (
            <Banner tone="info">
              账号「{checkData.account}」已存在{checkData.display_name ? `（${checkData.display_name}）` : ''}，请输入密码登录。
            </Banner>
          )}

          {isFirstLogin && (
            <>
              <label className="field-block">
                <span className="field-label">昵称（可选）</span>
                <input
                  className="field"
                  value={displayName}
                  maxLength={20}
                  placeholder="怎么称呼你"
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </label>
              <label className="field-block">
                <span className="field-label">设置密码</span>
                <input
                  className="field"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  maxLength={72}
                  placeholder="首次登录设置密码（至少 6 位）"
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <label className="field-block">
                <span className="field-label">确认密码</span>
                <input
                  className="field"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  maxLength={72}
                  placeholder="再次输入密码"
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </label>
            </>
          )}

          {isExisting && (
            <label className="field-block">
              <span className="field-label">密码</span>
              <input
                className="field"
                type="password"
                autoComplete="current-password"
                value={password}
                maxLength={72}
                placeholder="请输入密码"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}

          {formError && <Banner tone="err">{formError}</Banner>}

          <button
            className="btn btn-primary btn-lg btn-block"
            type="submit"
            disabled={busy || checkState === 'checking' || account.trim().length < 2}
          >
            {busy && <Spinner />}
            {busy ? '处理中…' : isFirstLogin ? '首次登录并设置密码' : isExisting ? '登录' : '继续'}
          </button>
        </form>

        {notice && <Banner tone="warn">{notice}</Banner>}
        <Banner tone="info">
          账号与密码仅用于本课件个人错题记录，每个账号数据相互隔离；本机匿名草稿不会自动认领。
        </Banner>

        <div className="auth-divider"><span>或</span></div>
        <button className="btn btn-block" onClick={() => void platformLogin()} disabled={busy || platformBusy}>
          {platformBusy && <Spinner />} 使用 rdfz.ai 学生身份登录
        </button>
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
