import { useState } from 'react'
import { api, type ModelsHealth, type PublicUser } from '../lib/api'
import { Modal } from './Modal'
import { Badge, Banner, Spinner } from './ui'

export function SettingsPanel({ open, onClose, user, onLogout }: {
  open: boolean; onClose: () => void; user: PublicUser; onLogout: () => void
}) {
  const [health, setHealth] = useState<ModelsHealth | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  /** 换设备 / 换部署时把本人记录带走：只导出本人数据，不含追问原文与密钥 */
  async function exportMine() {
    setExporting(true)
    setExportError(null)
    try {
      const data = await api.exportData()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `cuoti-export-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      setExportError(e instanceof Error ? e.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  async function test() {
    setBusy(true); setError(null)
    try { setHealth(await api.modelsHealth()) }
    catch (e) { setError(e instanceof Error ? e.message : '测试失败') }
    finally { setBusy(false) }
  }
  return <Modal open={open} onClose={onClose} title="设置" subtitle="账号身份、模型连接与本轮范围">
    <div className="stack" style={{ gap: 18 }}>
      <section><div className="field-label">当前学生</div><div className="account-card">
        <div className="avatar">{user.display_name.slice(0, 1)}</div>
        <div style={{ minWidth: 0 }}><div style={{ fontWeight: 600 }}>{user.display_name}</div><div className="hint">宿主已确认的学生身份</div></div>
        <Badge tone="neutral">个人记录隔离</Badge>
      </div></section>
      <section>
        <div className="spread" style={{ marginBottom: 8 }}><div className="field-label">模型连接</div>
          <button className="btn btn-sm" onClick={() => void test()} disabled={busy}>{busy && <Spinner />}{busy ? '测试中…' : '测试连接'}</button>
        </div>
        {error && <Banner tone="err">{error}</Banner>}
        {!health && !error && <div className="hint">印刷体识别、手写识别、解题与核验、费曼评分分别接入模型。测试会发送一次 1 token 的简短探活消息，不包含题目内容。</div>}
        {health && <>
          <Banner tone={health.live_ready ? 'ok' : 'warn'}>{health.live_ready ? '模型服务已连接' : '模型连接失败，请检查 .env 或环境变量中的 API 配置'}</Banner>
          <div className="provider-list">{health.providers.map(provider => <div key={provider.role} className="provider-row">
            <div>
              <div>{provider.label}{provider.model && provider.model !== 'platform-selected' ? <span className="hint mono"> · {provider.model}</span> : null}</div>
              {provider.error && <div className="hint">{provider.error}</div>}
            </div>
            <Badge tone={provider.status === 'ok' ? 'ok' : provider.status === 'unverified' ? 'warn' : 'err'}>
              {provider.status === 'ok' ? '连通' : provider.status === 'unverified' ? '已配置' : provider.status === 'unconfigured' ? '未配置' : '连接失败'}
            </Badge>
          </div>)}</div>
        </>}
      </section>
      <section><div className="field-label">本轮范围</div><div className="hint" style={{ lineHeight: 1.8 }}>
        拍照上传、双通道识别、回显确认、题目定位、首次批改、艾宾浩斯复习、费曼重讲、错题台账及 PDF 归档。
        整卷导入和同类题推荐尚未开放。
      </div></section>
      <section>
        <div className="spread" style={{ marginBottom: 8 }}>
          <div className="field-label">我的数据</div>
          <button className="btn btn-sm" onClick={() => void exportMine()} disabled={exporting}>
            {exporting ? <Spinner /> : null}
            {exporting ? '打包中…' : '导出我的数据'}
          </button>
        </div>
        {exportError && <Banner tone="err">{exportError}</Banner>}
        <span className="hint">导出本人错题、补做、复习与讲解记录（JSON），不含追问原文与密钥。</span>
      </section>
      <section className="row" style={{ justifyContent: 'space-between' }}>
        <span className="hint">{user.user_id.startsWith('local:') ? '退出后需重新输入账号密码；已保存记录保留在服务端。' : '由宿主选择身份或退出，已保存记录保留在服务端。'}</span>
        <button className="btn" onClick={onLogout}>{user.user_id.startsWith('local:') ? '退出登录' : '切换身份或退出'}</button>
      </section>
    </div>
  </Modal>
}
