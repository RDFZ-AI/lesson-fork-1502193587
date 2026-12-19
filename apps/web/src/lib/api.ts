import type { ConfirmedSolution, ConfirmedStep, EditLog, GradeResult, LocateResult, Meta, Question, RecognizeResult, SubjectGraph, TaskState } from './types'
import { identitySignal, identityVersion, invalidateIdentity, lessonUrl, requestPlatformLogin, subscribeIdentity } from './identity'

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public hint?: string) { super(message) }
}
export interface PublicUser { user_id: string; email: string; display_name: string }
export interface AccountCheck {
  account: string
  status: 'available' | 'exists'
  exists: boolean
  occupied: boolean
  first_login: boolean
  display_name?: string
  hint: string
}
export interface AuthSession { access_token: string; user: PublicUser }
export type ApiScope = 'chat' | 'ocr' | 'asr' | 'usage:read'
export interface ApiKeySummary {
  key_id: string; name: string; prefix: string; scopes: ApiScope[]; models: string[] | null
  rpm: number; tpm: number; daily_tokens: number
  expires_at: string | null; revoked_at: string | null; created_at: string; last_used_at: string | null
}
export interface ApiKeyCreated { key: ApiKeySummary; secret: string }

const AUTH_TOKEN_KEY = 'cuoti_auth_token'
export function getAuthToken(): string {
  try { return localStorage.getItem(AUTH_TOKEN_KEY) ?? '' } catch { return '' }
}
export function setAuthToken(token: string): void {
  try { localStorage.setItem(AUTH_TOKEN_KEY, token) } catch { /* 隐私模式等场景忽略 */ }
}
export function clearAuthToken(): void {
  try { localStorage.removeItem(AUTH_TOKEN_KEY) } catch { /* ignore */ }
}
function authHeader(): Record<string, string> {
  const token = getAuthToken()
  return token ? { authorization: `Bearer ${token}` } : {}
}
const terminalTasks = new Map<string, TaskState>()
subscribeIdentity(() => terminalTasks.clear())
async function parseError(response: Response): Promise<ApiError> {
  let code = 'HTTP_ERROR', message = `请求失败（${response.status}）`, hint: string | undefined
  try {
    const data = await response.json()
    code = data?.error?.code ?? code; message = data?.error?.message ?? message; hint = data?.error?.hint ?? undefined
  } catch { /* 非 JSON 响应 */ }
  return new ApiError(response.status, code, message, hint)
}
export async function restoreSession(): Promise<PublicUser | null> {
  const epoch = identityVersion()
  try {
    const response = await fetch(lessonUrl('api/auth/me'), {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: authHeader(),
      signal: identitySignal(),
    })
    if (!response.ok) return null
    const data = await response.json()
    const user = epoch === identityVersion() ? data.user ?? null : null
    if (!user) clearAuthToken()
    return user
  } catch { return null }
}
export async function logout(): Promise<void> {
  const token = getAuthToken()
  if (token) {
    try {
      await fetch(lessonUrl('api/auth/logout'), { method: 'POST', credentials: 'same-origin', headers: authHeader() })
    } catch { /* 网络失败也清理本地令牌 */ }
    clearAuthToken()
    invalidateIdentity()
    return
  }
  // 宿主身份由平台切换与退出
  invalidateIdentity()
  requestPlatformLogin()
}
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const epoch = identityVersion()
  const signal = identitySignal()
  const headers = new Headers(init.headers)
  for (const [name, value] of Object.entries(authHeader())) if (!headers.has(name)) headers.set(name, value)
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json')
  const response = await fetch(lessonUrl(`api${path}`), { ...init, headers, credentials: 'same-origin', cache: 'no-store', signal })
  signal.throwIfAborted()
  if (epoch !== identityVersion()) throw new ApiError(409, 'IDENTITY_CHANGED', '身份已变化，请重新操作')
  if (!response.ok) throw await parseError(response)
  if (response.status === 204) return undefined as T
  const data = await response.json()
  signal.throwIfAborted()
  if (epoch !== identityVersion()) throw new ApiError(409, 'IDENTITY_CHANGED', '身份已变化，请重新操作')
  return data as T
}
async function completeTask(path: string, body: unknown): Promise<{ task_id: string }> {
  const result = await request<{ task_id: string; task?: TaskState }>(path, { method: 'POST', body: JSON.stringify(body) })
  if (result.task) terminalTasks.set(result.task_id, result.task)
  return { task_id: result.task_id }
}
export const api = {
  meta: () => request<Meta>('/meta'),
  checkAccount: (account: string) => request<AccountCheck>('/auth/account/check', { method: 'POST', body: JSON.stringify({ account }) }),
  firstLogin: (payload: { account: string; password: string; display_name?: string }) =>
    request<AuthSession>('/auth/first-login', { method: 'POST', body: JSON.stringify(payload) }),
  login: (payload: { account: string; password: string }) =>
    request<AuthSession>('/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  listApiKeys: () => request<{ keys: ApiKeySummary[] }>('/keys'),
  createApiKey: (payload: { name: string; scopes?: ApiScope[]; models?: string[] | null; expires_in_days?: number; rpm?: number; tpm?: number; daily_tokens?: number }) =>
    request<ApiKeyCreated>('/keys', { method: 'POST', body: JSON.stringify(payload) }),
  revokeApiKey: (keyId: string) =>
    request<{ ok: boolean }>(`/keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' }),
  upload(file: Blob, filename: string, opts: { sampleId?: string | null; phash: string; isExam: boolean; cropped?: boolean }, onProgress?: (pct: number) => void): Promise<any> {
    const epoch = identityVersion(), signal = identitySignal()
    return new Promise((resolve, reject) => {
      const form = new FormData()
      if (opts.sampleId) form.append('sample_id', opts.sampleId)
      form.append('phash', opts.phash)
      form.append('is_exam_question', String(opts.isExam))
      // 客户端已框选/旋转：服务端据此留痕（不做二次裁切）
      if (opts.cropped) form.append('cropped', 'true')
      form.append('file', file, filename)
      const xhr = new XMLHttpRequest()
      xhr.open('POST', lessonUrl('api/uploads' + (opts.sampleId ? `?sample_id=${encodeURIComponent(opts.sampleId)}` : '')))
      const token = getAuthToken()
      if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`)
      const abort = () => xhr.abort()
      const cleanup = () => signal.removeEventListener('abort', abort)
      xhr.upload.onprogress = event => {
        if (epoch === identityVersion() && event.lengthComputable) onProgress?.(Math.round(event.loaded / event.total * 100))
      }
      xhr.onload = () => {
        cleanup()
        if (epoch !== identityVersion()) { reject(new ApiError(409, 'IDENTITY_CHANGED', '身份已变化')); return }
        let data: any
        try { data = JSON.parse(xhr.responseText) }
        catch { reject(new ApiError(500, 'BAD_JSON', '上传响应解析失败')); return }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data)
        else reject(new ApiError(xhr.status, data?.error?.code ?? 'UPLOAD_FAILED', data?.error?.message ?? '上传失败'))
      }
      xhr.onerror = () => { cleanup(); reject(new ApiError(0, 'NETWORK', '网络异常，上传中断')) }
      xhr.onabort = () => { cleanup(); reject(new ApiError(409, 'IDENTITY_CHANGED', '上传已取消')) }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) { cleanup(); reject(new ApiError(409, 'IDENTITY_CHANGED', '身份已变化')); return }
      xhr.send(form)
    })
  },
  recognize: (image_id: string, is_exam_question: boolean) => completeTask('/recognize', { image_id, is_exam_question }),
  task: (task_id: string) => request<TaskState>(`/tasks/${encodeURIComponent(task_id)}`),
  recognition: (task_id: string) => request<RecognizeResult>(`/recognitions/${encodeURIComponent(task_id)}`),
  confirm: (payload: { task_id: string; steps: ConfirmedStep[]; student_note: string; edits: EditLog[]; resolved_conflicts: number[] }) => request<ConfirmedSolution>('/solutions/confirm', { method: 'POST', body: JSON.stringify(payload) }),
  locate: (confirm_id: string) => request<LocateResult>('/locate', { method: 'POST', body: JSON.stringify({ confirm_id }) }),
  grade: (confirm_id: string) => completeTask('/grade', { confirm_id }),
  grading: (task_id: string) => request<GradeResult>(`/gradings/${encodeURIComponent(task_id)}`),
  derivation: (task_id: string) => request<{ derivation: { text: string; latex: string | null }[]; note: string }>(`/gradings/${encodeURIComponent(task_id)}/derivation`),
  saveNote: (task_id: string, note: string) => request<{ ok: boolean }>(`/gradings/${encodeURIComponent(task_id)}/note`, { method: 'PATCH', body: JSON.stringify({ note }) }),
  graph: (subject: 'math' | 'physics') => request<SubjectGraph>(`/bank/graph?subject=${subject}`),
  questions: () => request<{ total: number; items: Question[] }>('/bank/questions'),
  records: (params: { labels?: string[]; overall?: string } = {}) => {
    const query = new URLSearchParams()
    if (params.labels?.length) query.set('labels', params.labels.join(','))
    if (params.overall) query.set('overall', params.overall)
    return request<RecordsResponse>(`/records?${query}`)
  },
  record: (task_id: string) => request<GradeResult & { created_at: string }>(`/records/${encodeURIComponent(task_id)}`),
  modelsHealth: () => request<ModelsHealth>('/models/health'),
  ledger: (params: { labels?: string[]; state?: string; days?: number; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams()
    if (params.labels?.length) query.set('labels', params.labels.join(','))
    if (params.state) query.set('state', params.state)
    if (params.days) query.set('days', String(params.days))
    if (params.limit) query.set('limit', String(params.limit))
    if (params.offset) query.set('offset', String(params.offset))
    return request<any>(`/ledger?${query}`)
  },
  ledgerDetail: (id: string) => request<any>(`/ledger/${encodeURIComponent(id)}`),
  reviewToday: () => request<any>('/review/today'),
  reviewDetail: (id: string) => request<any>(`/review/${encodeURIComponent(id)}`),
  reviewSubmit: (id: string, confirm_id: string) => request<any>(`/review/${encodeURIComponent(id)}/submit`, { method: 'POST', body: JSON.stringify({ confirm_id }) }),
  feynmanStart: (grade_task_id: string) => request<any>('/feynman/start', { method: 'POST', body: JSON.stringify({ grade_task_id }) }),
  feynmanGet: (id: string) => request<any>(`/feynman/${encodeURIComponent(id)}`),
  feynmanByGrade: (id: string) => request<any>(`/feynman/by-grade/${encodeURIComponent(id)}`),
  feynmanAnswer: (id: string, answer: string, input_mode: 'text' | 'voice' = 'text') => request<any>(`/feynman/${encodeURIComponent(id)}/answer`, { method: 'POST', body: JSON.stringify({ answer, input_mode }) }),
  signImage: async (id: string) => {
    const result = await request<{ url: string; expires_in: number }>(`/images/${encodeURIComponent(id)}/sign`)
    return { ...result, url: lessonUrl(result.url) }
  },
  /** 复制错题：题干与标准解由服务端带出，只需补新步骤 */
  copyRecord: (taskId: string) =>
    request<{
      copy_id: string
      grade_task_id: string
      stem: string
      knowledge_points: string[]
      source: any
      method: string
      node_count: number
      notice: string
    }>(`/records/${encodeURIComponent(taskId)}/copy`, { method: 'POST' }),
  copySubmit: (copyId: string, steps: { text: string; latex: string | null }[], student_note = '') =>
    request<{ copy_id: string; grade_task_id: string; task_id: string; grading: any; copy_count: number }>(
      `/copies/${encodeURIComponent(copyId)}/submit`,
      { method: 'POST', body: JSON.stringify({ steps, student_note }) },
    ),
  exportData: () => request<any>('/export'),

  /* ------------------------------- PDF 归档 ------------------------------- */

  pdfSingle: (gradeTaskId: string) =>
    request<PdfRecordView>('/pdf/single', { method: 'POST', body: JSON.stringify({ grade_task_id: gradeTaskId }) }),

  pdfBundle: (payload: { grade_task_ids?: string[]; labels?: string[]; days?: number; limit?: number }) =>
    request<PdfRecordView>('/pdf/bundle', { method: 'POST', body: JSON.stringify(payload) }),

  pdfMeta: (pdfId: string) => request<PdfRecordView>(`/pdf/${encodeURIComponent(pdfId)}/meta`),

  pdfRetry: (pdfId: string) =>
    request<PdfRecordView>(`/pdf/${encodeURIComponent(pdfId)}/retry`, { method: 'POST', body: '{}' }),

  /**
   * 下载归档文件：必须走 fetch + blob。
   * 本仓库的身份由宿主以同源 Cookie / 请求上下文提供，`<a href>` 直接跳转不会带上必要的同源凭证，
   * 且无法复用身份变化（切账号）的中断逻辑。
   */
  async pdfDownload(pdfId: string, filename: string): Promise<void> {
    const epoch = identityVersion()
    const signal = identitySignal()
    const response = await fetch(lessonUrl(`api/pdf/${encodeURIComponent(pdfId)}`), {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: authHeader(),
      signal,
    })
    signal.throwIfAborted()
    if (epoch !== identityVersion()) throw new ApiError(409, 'IDENTITY_CHANGED', '身份已变化，请重新操作')
    if (!response.ok) throw await parseError(response)
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  },
}

export interface PdfRecordView {
  pdf_id: string
  status: 'ok' | 'html_only' | 'rendering' | 'failed' | 'deleted'
  kind: 'single' | 'bundle'
  scope_count: number
  pages: number | null
  bytes: number | null
  generated_at: string
  degraded: boolean
  error: string | null
}
export interface RecordItem {
  task_id: string; created_at: string; overall: 'correct' | 'partial' | 'wrong' | 'unjudged'; primary_label: string | null
  first_error_step: number | null; question_id: string | null; method: string; stem_snippet: string; source_type: string
}
export interface RecordsResponse {
  items: RecordItem[]; total: number; label_stats: { label: string; count: number }[]
  overall_stats: { overall: string; count: number }[]; filters: { labels: string[]; overall: string | null; limit: number }
}
export interface ModelsHealth {
  mode: 'mock' | 'live'; live_ready: boolean; checked_at: string
  providers: { role: string; label: string; model: string; configured: boolean; status: 'ok' | 'unconfigured' | 'failed' | 'mock' | 'unverified'; latency_ms?: number; error?: string }[]
}
/** 新任务在提交请求返回前已完成；保留旧调用方使用的接口，并兼容读取历史任务。 */
export async function pollTask(task_id: string, onTick: (task: TaskState) => void, intervalMs = 550): Promise<TaskState> {
  const epoch = identityVersion(), started = Date.now()
  for (;;) {
    identitySignal().throwIfAborted()
    if (epoch !== identityVersion()) throw new ApiError(409, 'IDENTITY_CHANGED', '身份已变化')
    const task = terminalTasks.get(task_id) ?? await api.task(task_id)
    onTick(task)
    if (task.status === 'succeeded' || task.status === 'failed') { terminalTasks.delete(task_id); return task }
    if (Date.now() - started > 180000) throw new ApiError(504, 'POLL_TIMEOUT', '历史任务未完成，请重新发起处理')
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}
export const assetUrl = lessonUrl
