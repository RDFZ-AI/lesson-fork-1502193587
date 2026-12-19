import { useEffect, useState } from 'react'
import { api, type ApiKeySummary, type ApiScope, type ModelsHealth, type PublicUser } from '../lib/api'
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
  const [keys, setKeys] = useState<ApiKeySummary[] | null>(null)
  const [keysError, setKeysError] = useState<string | null>(null)
  const [keysBusy, setKeysBusy] = useState(false)
  const [keyName, setKeyName] = useState('')
  const [keyScopes, setKeyScopes] = useState<ApiScope[]>(['chat'])
  const [keyExpires, setKeyExpires] = useState('90')
  const [createdSecret, setCreatedSecret] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    api.listApiKeys()
      .then((data) => { if (!cancelled) { setKeys(data.keys); setKeysError(null) } })
      .catch((e) => { if (!cancelled) setKeysError(e instanceof Error ? e.message : '密钥列表加载失败') })
    return () => { cancelled = true }
  }, [open])

  function toggleScope(scope: ApiScope) {
    setKeyScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))
  }

  async function createKey() {
    const name = keyName.trim()
    if (!name) { setKeysError('请输入密钥名称'); return }
    if (!keyScopes.length) { setKeysError('至少选择一个权限'); return }
    setKeysBusy(true)
    setKeysError(null)
    try {
      const res = await api.createApiKey({ name, scopes: keyScopes, expires_in_days: Number(keyExpires) || 90 })
      setCreatedSecret(res.secret)
      setCopied(false)
      setKeyName('')
      setKeys((prev) => [res.key, ...(prev ?? [])])
    } catch (e) {
      setKeysError(e instanceof Error ? e.message : '创建密钥失败')
    } finally {
      setKeysBusy(false)
    }
  }

  async function revokeKey(keyId: string) {
    if (!window.confirm('吊销后使用该密钥的请求会立即失败，确认吊销？')) return
    setKeysError(null)
    try {
      await api.revokeApiKey(keyId)
      setKeys((prev) => (prev ?? []).map((k) => (k.key_id === keyId ? { ...k, revoked_at: new Date().toISOString() } : k)))
    } catch (e) {
      setKeysError(e instanceof Error ? e.message : '吊销密钥失败')
    }
  }

  function copySecret() {
    if (!createdSecret) return
    navigator.clipboard?.writeText(createdSecret)
      .then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
      .catch(() => { /* 剪贴板不可用时用户可手动复制 */ })
  }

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
      <section>
        <div className="spread" style={{ marginBottom: 8 }}>
          <div className="field-label">API 密钥</div>
        </div>
        <div className="hint" style={{ marginBottom: 8 }}>
          外部程序可用密钥调用已配置的模型（/v1）。密钥明文只在创建时显示一次，服务端只保存哈希。
        </div>
        {keysError && <Banner tone="err">{keysError}</Banner>}
        {createdSecret && (
          <div style={{ marginBottom: 10 }}>
            <Banner tone="warn">请立即保存以下密钥，关闭后将无法再次查看；如遗失请吊销后重新创建。</Banner>
            <div className="mono" style={{ wordBreak: 'break-all', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, margin: '8px 0' }}>{createdSecret}</div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-sm" onClick={copySecret}>{copied ? '已复制' : '复制密钥'}</button>
              <button className="btn btn-sm" onClick={() => { setCreatedSecret(null); setCopied(false) }}>我已保存</button>
            </div>
          </div>
        )}
        <div className="stack" style={{ gap: 8, marginBottom: 10 }}>
          <input className="field" placeholder="密钥名称（如：我的脚本）" value={keyName} maxLength={40} onChange={(e) => setKeyName(e.target.value)} />
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            {([['chat', '对话'], ['ocr', 'OCR'], ['asr', '语音'], ['usage:read', '用量查询']] as [ApiScope, string][]).map(([scope, label]) => (
              <label key={scope} className="row" style={{ gap: 4 }}>
                <input type="checkbox" checked={keyScopes.includes(scope)} onChange={() => toggleScope(scope)} />
                {label}
              </label>
            ))}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <input className="field" style={{ width: 150 }} placeholder="有效期（天）" value={keyExpires} maxLength={3} onChange={(e) => setKeyExpires(e.target.value)} />
            <button className="btn btn-sm" onClick={() => void createKey()} disabled={keysBusy || !keyName.trim()}>{keysBusy ? '创建中…' : '创建密钥'}</button>
          </div>
        </div>
        {keys === null && !keysError && <div className="hint">加载密钥列表…</div>}
        {keys !== null && keys.length === 0 && <div className="hint">还没有创建 API 密钥。</div>}
        {keys !== null && keys.length > 0 && (
          <div className="provider-list">{keys.map((k) => (
            <div key={k.key_id} className="provider-row">
              <div>
                <div>{k.name} <span className="hint mono">ck_live_{k.prefix}…</span></div>
                <div className="hint">
                  权限：{k.scopes.join(' / ')}{k.models ? ` · 模型：${k.models.join(', ')}` : ''} · 最近使用：{k.last_used_at ? new Date(k.last_used_at).toLocaleString() : '未使用'}
                </div>
              </div>
              {k.revoked_at
                ? <Badge tone="neutral">已吊销</Badge>
                : <button className="btn btn-sm" onClick={() => void revokeKey(k.key_id)}>吊销</button>}
            </div>
          ))}</div>
        )}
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
