import { useEffect, useRef, useState } from 'react'
import { logout, restoreSession, type PublicUser } from './lib/api'
import { navigate, useRoute } from './lib/router'
import { useFlow } from './store/useFlow'
import { LoginView } from './pages/LoginView'
import { UploadView } from './pages/UploadView'
import { RecognizeView } from './pages/RecognizeView'
import { ConfirmView } from './pages/ConfirmView'
import { GradeView } from './pages/GradeView'
import { BankView } from './pages/BankView'
import { LedgerView } from './pages/LedgerView'
import { LedgerDetailView } from './pages/LedgerDetailView'
import { ReviewView } from './pages/ReviewView'
import { FeynmanView } from './pages/FeynmanView'
import { CopyView } from './pages/CopyView'
import { ReviewResultView } from './pages/ReviewResultView'
import { SettingsPanel } from './components/SettingsPanel'
import { useLayoutTier } from './features/responsive/useLayoutTier'
import { Badge, Banner, Spinner, Stepper } from './components/ui'
import { Icon, type IconName } from './components/Icons'

const STEPS = ['拍照上传', '双通道识别', '回显确认', '首次批改']

const NAV: { key: string; label: string; icon: IconName; path: string }[] = [
  { key: 'flow', label: '批改台', icon: 'pen', path: '/flow' },
  { key: 'ledger', label: '台账', icon: 'book', path: '/ledger' },
  { key: 'review', label: '今日复习', icon: 'calendar', path: '/review' },
  { key: 'bank', label: '知识脉络', icon: 'network', path: '/bank' },
]

const FOOTNOTE = '拍照录入 → 双通道识别 → 回显确认 → 定位批改 → 艾宾浩斯复习 → 费曼两轮重讲 → PDF 归档'

export default function App() {
  useLayoutTier()
  const flow = useFlow()
  const { state } = flow
  const route = useRoute()
  const [user, setUser] = useState<PublicUser | null>(null)
  const [ready, setReady] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const booted = useRef(false)

  useEffect(() => {
    if (booted.current) return
    booted.current = true
    restoreSession()
      .then((u) => setUser(u))
      .finally(() => setReady(true))
    void flow.bootstrap()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 批改完成后把 task_id 写进 URL：刷新/分享都能回到这道题（BUG-17）
  useEffect(() => {
    if (state.phase === 'graded' && state.grade?.task_id && route.name === 'flow') {
      navigate(`/grade/${state.grade.task_id}`, { silent: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, state.grade?.task_id])

  // 确认页有未提交编辑时，切换视图先确认（BUG-17）
  const confirmDirty = state.phase === 'confirming'
  const guard = (fn: () => void) => {
    if (confirmDirty && !window.confirm('确认页还有未提交的修改，离开将丢失。确定离开？')) return
    fn()
  }

  useEffect(() => {
    if (!confirmDirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [confirmDirty])

  function handleLogout() {
    void logout()
    flow.reset()
    setUser(null)
    setSettingsOpen(false)
    navigate('/flow', { replace: true })
  }

  const tab = route.name === 'ledger-detail' ? 'ledger' : route.name === 'grade' ? 'flow' : route.name

  const stepIndex =
    state.phase === 'upload'
      ? 0
      : state.phase === 'recognizing'
        ? 1
        : state.phase === 'confirming'
          ? 2
          : state.phase === 'grading' || state.phase === 'graded' || state.phase === 'reviewed'
            ? 3
            : 0

  if (!ready) {
    return (
      <div className="boot-screen">
        <Spinner /> <span className="hint">正在连接服务端…</span>
      </div>
    )
  }

  if (!user) {
    return (
      <>
        <header className="topbar">
          <div className="brand">
            <span className="brand-mark">错</span>
            <div className="brand-text">
              <h1>错题本</h1>
              <p>费曼学习法 · 错题闭环</p>
            </div>
          </div>
          <span className={`mode-chip${state.meta?.is_mock ? '' : ' live'}`} style={{ marginLeft: 'auto' }}>
            <i className="dot" />
            {state.meta ? (state.meta.is_mock ? '演示模式' : '真实模型') : '连接中'}
          </span>
        </header>
        <main className="shell">
          <LoginView onAuthed={setUser} />
        </main>
        <footer className="footnote">{FOOTNOTE}</footer>
      </>
    )
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">错</span>
          <div className="brand-text">
            <h1>错题本</h1>
            <p>费曼学习法 · 错题闭环</p>
          </div>
        </div>

        <nav className="tabs desktop-tabs" role="tablist" aria-label="主导航">
          {NAV.map((item) => (
            <button
              key={item.key}
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => guard(() => navigate(item.path))}
            >
              <Icon name={item.icon} size={15} />
              {item.label}
            </button>
          ))}
        </nav>

        <span className={`mode-chip${state.meta?.is_mock ? '' : ' live'}`} title={state.meta?.mode.provider}>
          <i className="dot" />
          {state.meta ? (state.meta.is_mock ? '演示模式' : '真实模型') : '连接中'}
        </span>

        <button className="user-chip" onClick={() => setSettingsOpen(true)} title="账号与设置" aria-label="账号与设置">
          <span className="avatar-sm">{user.display_name.slice(0, 1)}</span>
          <span className="user-name">{user.display_name}</span>
        </button>
      </header>

      <nav className="mobile-tabbar" role="tablist" aria-label="主导航">
        {NAV.map((item) => (
          <button
            key={item.key}
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => guard(() => navigate(item.path))}
          >
            <span className="mobile-tab-icon">
              <Icon name={item.icon} size={20} />
            </span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <main className="shell">
        {state.sessionError && <Banner tone="err">服务端连接失败：{state.sessionError}</Banner>}

        {route.name === 'bank' && <BankView />}

        {route.name === 'ledger' && (
          <LedgerView
            onDetail={(id) => navigate(`/ledger/${id}`)}
            onGrade={(id) => navigate(`/grade/${id}`)}
            onFeynman={(id) => navigate(`/feynman/${id}`)}
            onRedo={(id) => {
              flow.startRedo(id)
              navigate('/flow')
            }}
            onCopy={(id) => navigate(`/copy/${id}`)}
          />
        )}

        {route.name === 'ledger-detail' && (
          <LedgerDetailView
            gradeTaskId={route.id}
            onBack={() => navigate('/ledger')}
            onGrade={() => navigate(`/grade/${route.id}`)}
            onFeynman={() => navigate(`/feynman/${route.id}`)}
            onRedo={() => {
              flow.startRedo(route.id)
              navigate('/flow')
            }}
            onCopy={() => navigate(`/copy/${route.id}`)}
          />
        )}

        {route.name === 'copy' && (
          <CopyView
            gradeTaskId={route.id}
            onBack={() => navigate(`/ledger/${route.id}`)}
            onDetail={() => navigate(`/ledger/${route.id}`)}
          />
        )}

        {route.name === 'review' && (
          <ReviewView
            onGrade={(id) => navigate(`/grade/${id}`)}
            onRedo={(id) => {
              flow.startRedo(id)
              navigate('/flow')
            }}
          />
        )}

        {route.name === 'feynman' && (
          <FeynmanView gradeTaskId={route.id} onBack={() => navigate(`/ledger/${route.id}`)} />
        )}

        {route.name === 'grade' && (
          <GradePage
            id={route.id}
            flow={flow}
            onBack={() => navigate('/ledger')}
            onFeynman={(id) => navigate(`/feynman/${id}`)}
            onRedo={(id) => {
              flow.startRedo(id)
              navigate('/flow')
            }}
          />
        )}

        {route.name === 'flow' && (
          <>
            {state.redoOf && (
              <Banner tone="info">
                <Badge tone="accent">复做模式</Badge> 这次是复习复做：识别确认后按<b>节点逐条判题</b>，不再做首次批改。
                <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={flow.reset}>
                  退出复做
                </button>
              </Banner>
            )}
            <Stepper steps={STEPS} current={stepIndex} />

            {state.phase === 'boot' && (
              <div className="panel" style={{ textAlign: 'center', padding: 60 }}>
                <Spinner /> <span className="hint">正在加载…</span>
              </div>
            )}

            {state.phase === 'upload' && <UploadView flow={flow} />}
            {state.phase === 'recognizing' && <RecognizeView flow={flow} />}

            {state.phase === 'grading' && (
              <div className="panel progress-wrap" style={{ textAlign: 'center' }}>
                <div className="progress-hero">
                  <div className="eyebrow">{state.redoOf ? 'Review' : 'Grading'}</div>
                  <h2>{state.redoOf ? '复做判题中' : '批改中'}</h2>
                  <p>{state.stageText || '正在处理'}</p>
                </div>
                <div className="bar">
                  <i style={{ width: `${state.task?.progress ?? 20}%` }} />
                </div>
                <div className="hint">
                  <Spinner /> 已确认版本 v{state.confirm?.version ?? 1}，请保持页面打开
                </div>
              </div>
            )}

            {state.phase === 'confirming' && <ConfirmView flow={flow} />}
            {state.phase === 'graded' && state.grade && (
              <GradeView
                flow={flow}
                onFeynman={(id) => navigate(`/feynman/${id}`)}
                onRedo={(id) => {
                  flow.startRedo(id)
                  navigate('/flow')
                }}
              />
            )}
            {state.phase === 'reviewed' && (
              <ReviewResultView flow={flow} onBack={() => navigate('/review')} />
            )}
          </>
        )}
      </main>

      <footer className="footnote">{FOOTNOTE}</footer>

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        user={user}
        onLogout={handleLogout}
      />
    </div>
  )
}

/** 直达/刷新进入批改结果：先按 task_id 复原，再复用同一个只读批改视图 */
function GradePage({
  id,
  flow,
  onBack,
  onFeynman,
  onRedo,
}: {
  id: string
  flow: ReturnType<typeof useFlow>
  onBack: () => void
  onFeynman: (id: string) => void
  onRedo: (id: string) => void
}) {
  const loaded = flow.state.grade?.task_id === id
  useEffect(() => {
    if (!loaded) void flow.hydrateFromTask(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  if (!loaded) {
    return (
      <div className="panel" style={{ textAlign: 'center', padding: 50 }}>
        {flow.state.error ? (
          <Banner tone="err">{flow.state.error.detail ?? flow.state.error.title}</Banner>
        ) : (
          <>
            <Spinner /> <span className="hint">正在加载批改结果…</span>
          </>
        )}
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button className="btn" onClick={onBack}>
            回台账
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <button className="btn btn-sm" onClick={onBack}>
          ← 返回台账
        </button>
        <span className="hint">这是已保存的批改记录，仅供回看。</span>
      </div>
      <GradeView flow={flow} onFeynman={onFeynman} onRedo={onRedo} />
    </>
  )
}
