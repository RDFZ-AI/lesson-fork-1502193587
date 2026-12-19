/**
 * 模型 API（/api/keys + /v1）全链路验收：不依赖 rdfz 宿主与真实模型。
 *
 * 覆盖：
 *   1. API Key 创建/列表/吊销，明文只返回一次，存储仅 hash
 *   2. /v1 鉴权：缺失/会话 JWT/吊销 → 401；scope/模型白名单 → 403；rpm 限额 → 429
 *   3. /v1/models、/v1/chat/completions（含 SSE 流）、/v1/ocr、/v1/audio/transcriptions、/v1/usage
 *   4. ASR /v1 归档与 store=0 关闭归档
 *   5. 审计文件记录 request_id/key/model/tokens，且不泄露密钥
 *   6. 独立入口（standalone）只暴露 /api/keys 与 /v1/*，不暴露业务路由
 *
 * 运行：pnpm run test:api:gateway
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

process.env.LOG_LEVEL = 'silent'

const ROOT = path.resolve(process.cwd(), '.qa', 'api-gateway')
const LOCAL = path.join(ROOT, 'local')
const ARCHIVE = path.join(ROOT, 'root')
fs.rmSync(ROOT, { recursive: true, force: true })
fs.mkdirSync(LOCAL, { recursive: true })

const upstream = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ text: '模拟语音转写' }))
    })
    return
  }
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    let payload: any = {}
    try { payload = JSON.parse(body || '{}') } catch { payload = {} }
    if (req.method === 'POST' && req.url?.endsWith('/chat/completions')) {
      if (payload.max_tokens === 1) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }))
        return
      }
      if (payload.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
        const base = { id: 'chatcmpl_fake', object: 'chat.completion.chunk', created: 1, model: payload.model }
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: '流式' }, finish_reason: null }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: '回复' }, finish_reason: null }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      const messages = Array.isArray(payload.messages) ? payload.messages : []
      const lastUser = [...messages].reverse().find((m: any) => m.role === 'user')
      const text = typeof lastUser?.content === 'string' ? lastUser.content : '（多模态）'
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `模拟回复：${text}` } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found' } }))
  })
})
await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
const upstreamPort = (upstream.address() as { port: number }).port

process.env.LOCAL_DATA_ROOT = LOCAL
process.env.ARCHIVE_ROOT = ARCHIVE
process.env.ARCHIVE_MODE = '1'
process.env.ASR_ARCHIVE = '1'
process.env.MODEL_MODE = 'direct'
process.env.AUTH_MODE = 'local+platform'
process.env.AUTH_SECRET = 'qa-api-gateway-secret'
process.env.API_KEY_PEPPER = 'qa-api-gateway-pepper'
process.env.SILICONFLOW_BASE_URL = `http://127.0.0.1:${upstreamPort}/v1`
process.env.ZHIPU_BASE_URL = `http://127.0.0.1:${upstreamPort}/api/paas/v4`
process.env.SILICONFLOW_KEY_ASR = 'qa-fake-qa-asr'
process.env.SILICONFLOW_KEY_OCR = 'qa-fake-qa-ocr'
process.env.SILICONFLOW_KEY_DEEPSEEK = 'qa-fake-qa-chat'
process.env.ZHIPU_KEY_GLM = 'qa-fake-qa-glm'
process.env.MODEL_OCR = 'PaddlePaddle/PaddleOCR-VL-1.5'
process.env.MODEL_DEEPSEEK = 'deepseek-ai/DeepSeek-V4.1-Flash'
process.env.MODEL_GLM = 'glm-5.3-flash'
process.env.MODEL_ASR = 'XingChenAGI/XingChenASR-V3.2-Ultra'
process.env.GATEWAY_MAX_RETRIES = '0'
process.env.GATEWAY_BREAKER_THRESHOLD = '1000'

const { buildApp } = await import('../apps/server/src/app')
const { firstLogin } = await import('../apps/server/src/local-auth')

const app = await buildApp({ logger: false, standalone: true })

interface Res { status: number; data: any; text: string; headers: Record<string, any> }
interface ReqOpts { raw?: Buffer; headers?: Record<string, string>; body?: unknown }
async function inject(method: string, url: string, body?: unknown, opts: ReqOpts = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  let payload: Buffer | undefined
  if (opts.raw) payload = opts.raw
  else if (body !== undefined) {
    payload = Buffer.from(JSON.stringify(body))
    headers['content-type'] ??= 'application/json'
  }
  const res = await app.inject({ method: method as never, url, payload, headers })
  const text = res.rawPayload.toString('utf8')
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  return { status: res.statusCode, data, text, headers: res.headers }
}

function multipart(fields: Record<string, string>, file: { field: string; filename: string; contentType: string; data: Buffer }) {
  const boundary = '----qaapigw' + Math.random().toString(16).slice(2)
  const chunks: Buffer[] = []
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`))
  chunks.push(file.data)
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`))
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

function wavBuffer(): Buffer {
  const sampleRate = 16000
  const samples = 4000
  const buf = Buffer.alloc(44 + samples * 2)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36)
  buf.writeUInt32LE(samples * 2, 40)
  return buf
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const n of fs.readdirSync(dir)) {
    const full = path.join(dir, n)
    if (fs.statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) }
}

async function main() {
  const auth = await firstLogin({ account: 'api_user', password: 'pass1234', display_name: 'API 同学' })
  const session = { authorization: `Bearer ${auth.access_token}` }

  // 1. 创建主密钥
  const created = await inject('POST', '/api/keys', { name: '主密钥', scopes: ['chat', 'ocr', 'asr', 'usage:read'] }, { headers: session })
  check('创建 API Key 返回一次性明文 ck_live_', created.status === 200 && typeof created.data?.secret === 'string' && created.data.secret.startsWith('ck_live_') && created.data.key?.prefix?.length === 8, JSON.stringify(created.data).slice(0, 160))
  const mainSecret: string = created.data.secret
  const mainKeyId: string = created.data.key.key_id
  const list = await inject('GET', '/api/keys', undefined, { headers: session })
  const listText = JSON.stringify(list.data)
  check('密钥列表不回显明文与 secret_hash', list.status === 200 && Array.isArray(list.data.keys) && !listText.includes(mainSecret) && !listText.includes('secret_hash'), listText.slice(0, 160))
  const storeText = fs.readFileSync(path.join(LOCAL, 'api-keys.json'), 'utf8')
  check('密钥存储文件只保存哈希不含明文', !storeText.includes(mainSecret) && storeText.includes('secret_hash') && !storeText.includes('qa-api-gateway-pepper'), '')

  // 辅助密钥
  const usageOnly = await inject('POST', '/api/keys', { name: '仅用量', scopes: ['usage:read'] }, { headers: session })
  const restricted = await inject('POST', '/api/keys', { name: '限定模型', scopes: ['chat'], models: ['cuoti-chat'] }, { headers: session })
  const limited = await inject('POST', '/api/keys', { name: '限流', scopes: ['chat'], rpm: 2 }, { headers: session })
  const toRevoke = await inject('POST', '/api/keys', { name: '待吊销', scopes: ['chat'] }, { headers: session })
  check('辅助密钥创建成功', usageOnly.status === 200 && restricted.status === 200 && limited.status === 200 && toRevoke.status === 200)

  // 2. 鉴权
  const noAuth = await inject('GET', '/v1/models')
  check('无凭证访问 /v1/models → 401 API_KEY_MISSING', noAuth.status === 401 && noAuth.data?.error?.code === 'API_KEY_MISSING', JSON.stringify(noAuth.data))
  const jwtAuth = await inject('GET', '/v1/models', undefined, { headers: session })
  check('会话 JWT 访问 /v1/models → 401 API_KEY_INVALID', jwtAuth.status === 401 && jwtAuth.data?.error?.code === 'API_KEY_INVALID', JSON.stringify(jwtAuth.data))

  // 3. 模型列表
  const bearer = { authorization: `Bearer ${mainSecret}` }
  const models = await inject('GET', '/v1/models', undefined, { headers: bearer })
  const ids = models.status === 200 ? models.data.data.map((m: any) => m.id) : []
  check('/v1/models 返回四个逻辑别名且响应带 x-request-id', models.status === 200 && ['cuoti-chat', 'cuoti-vision', 'cuoti-ocr', 'cuoti-asr'].every((id) => ids.includes(id)) && typeof models.headers['x-request-id'] === 'string', JSON.stringify(models.data).slice(0, 200))
  check('/v1/models 不泄露上游地址、密钥与真实 env 变量', !models.text.includes('127.0.0.1') && !models.text.includes('qa-fake') && !models.text.includes('SILICONFLOW'))

  // 4. 非流式 chat
  const chat = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: '你好' }] }, { headers: bearer })
  check('chat 非流式返回 OpenAI 形状与上游 usage', chat.status === 200 && chat.data?.object === 'chat.completion' && chat.data?.model === 'cuoti-chat' && chat.data?.choices?.[0]?.message?.content === '模拟回复：你好' && chat.data?.usage?.total_tokens === 18, JSON.stringify(chat.data).slice(0, 240))
  const chatReqId = chat.headers['x-request-id']
  const auditDir = path.join(ARCHIVE, 'audit')
  const auditFiles = walk(auditDir)
  const auditText = auditFiles.map((f) => fs.readFileSync(f, 'utf8')).join('')
  const auditLines = auditText.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const auditHit = auditLines.find((e: any) => e.request_id === chatReqId)
  check('审计记录 key_id/route/model/tokens', Boolean(auditHit) && auditHit.key_id === mainKeyId && auditHit.route === '/v1/chat/completions' && auditHit.model === 'deepseek-ai/DeepSeek-V4.1-Flash' && auditHit.total_tokens === 18 && auditHit.owner_id === auth.user.user_id, JSON.stringify(auditHit))
  check('审计与密钥文件不含上游密钥或明文 API Key', !auditText.includes('qa-fake') && !auditText.includes(mainSecret) && !auditText.includes('qa-api-gateway-secret'))

  // 5. 流式 chat
  const stream = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: '流式测试' }], stream: true }, { headers: bearer })
  check('chat 流式返回 SSE 增量并以 [DONE] 结束', stream.status === 200 && String(stream.headers['content-type']).includes('text/event-stream') && stream.text.includes('"delta"') && stream.text.includes('流式') && stream.text.trim().endsWith('data: [DONE]'), stream.text.slice(0, 200))

  // 6. scope / 模型白名单
  const deniedScope = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: 'hi' }] }, { headers: { authorization: `Bearer ${usageOnly.data.secret}` } })
  check('缺少 chat scope → 403 API_SCOPE_DENIED', deniedScope.status === 403 && deniedScope.data?.error?.code === 'API_SCOPE_DENIED', JSON.stringify(deniedScope.data))
  const deniedModel = await inject('POST', '/v1/chat/completions', { model: 'cuoti-vision', messages: [{ role: 'user', content: 'hi' }] }, { headers: { authorization: `Bearer ${restricted.data.secret}` } })
  check('模型不在白名单 → 403 MODEL_NOT_ALLOWED', deniedModel.status === 403 && deniedModel.data?.error?.code === 'MODEL_NOT_ALLOWED', JSON.stringify(deniedModel.data))
  const notChat = await inject('POST', '/v1/chat/completions', { model: 'cuoti-ocr', messages: [{ role: 'user', content: 'hi' }] }, { headers: bearer })
  check('OCR 别名走 chat 接口被拒（400 MODEL_NOT_CHAT）', notChat.status === 400 && notChat.data?.error?.code === 'MODEL_NOT_CHAT', JSON.stringify(notChat.data))

  // 7. 未知模型 / 视口能力
  const unknownModel = await inject('POST', '/v1/chat/completions', { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { headers: bearer })
  check('未知别名 → 404 MODEL_NOT_FOUND', unknownModel.status === 404 && unknownModel.data?.error?.code === 'MODEL_NOT_FOUND', JSON.stringify(unknownModel.data))
  const imgOnChat = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }] }, { headers: bearer })
  check('cuoti-chat 拒绝图片输入（400 VISION_NOT_SUPPORTED）', imgOnChat.status === 400 && imgOnChat.data?.error?.code === 'VISION_NOT_SUPPORTED', JSON.stringify(imgOnChat.data))

  // 8. /v1/ocr
  const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const ocrMp = multipart({}, { field: 'file', filename: 'q.png', contentType: 'image/png', data: png1x1 })
  const ocr = await inject('POST', '/v1/ocr', undefined, { raw: ocrMp.body, headers: { ...bearer, 'content-type': ocrMp.contentType } })
  check('/v1/ocr 返回服务端提示词的识别文本', ocr.status === 200 && ocr.data?.model === 'cuoti-ocr' && ocr.data?.text === '模拟回复：（多模态）' && typeof ocr.data?.request_id === 'string', JSON.stringify(ocr.data).slice(0, 200))
  const badOcr = multipart({}, { field: 'file', filename: 'note.txt', contentType: 'text/plain', data: Buffer.from('not an image') })
  const badOcrRes = await inject('POST', '/v1/ocr', undefined, { raw: badOcr.body, headers: { ...bearer, 'content-type': badOcr.contentType } })
  check('/v1/ocr 拒绝非图片（400 BAD_MIME）', badOcrRes.status === 400 && badOcrRes.data?.error?.code === 'BAD_MIME', JSON.stringify(badOcrRes.data))

  // 9. /v1/audio/transcriptions
  const wav = wavBuffer()
  const asrMp = multipart({ model: 'cuoti-asr' }, { field: 'file', filename: 'a.wav', contentType: 'audio/wav', data: wav })
  const asr = await inject('POST', '/v1/audio/transcriptions', undefined, { raw: asrMp.body, headers: { ...bearer, 'content-type': asrMp.contentType } })
  const asrRecords1 = walk(path.join(ARCHIVE, 'asr')).length
  const blobFiles1 = walk(path.join(ARCHIVE, 'blobs')).length
  check('/v1/audio/transcriptions 转写成功并归档', asr.status === 200 && asr.data?.text === '模拟语音转写' && typeof asr.data?.utterance_id === 'string' && asrRecords1 === 1 && blobFiles1 === 1, JSON.stringify(asr.data))
  const asrMpNoStore = multipart({ model: 'cuoti-asr', store: '0' }, { field: 'file', filename: 'a.wav', contentType: 'audio/wav', data: wav })
  const asrNoStore = await inject('POST', '/v1/audio/transcriptions', undefined, { raw: asrMpNoStore.body, headers: { ...bearer, 'content-type': asrMpNoStore.contentType } })
  check('store=0 时 ASR 不归档、不返回 utterance_id', asrNoStore.status === 200 && asrNoStore.data?.utterance_id === undefined && walk(path.join(ARCHIVE, 'asr')).length === asrRecords1 && walk(path.join(ARCHIVE, 'blobs')).length === blobFiles1, JSON.stringify(asrNoStore.data))
  const asrMpBadModel = multipart({ model: 'cuoti-chat' }, { field: 'file', filename: 'a.wav', contentType: 'audio/wav', data: wav })
  const asrBadModel = await inject('POST', '/v1/audio/transcriptions', undefined, { raw: asrMpBadModel.body, headers: { ...bearer, 'content-type': asrMpBadModel.contentType } })
  check('ASR 接口非 cuoti-asr 模型 → 404 MODEL_NOT_FOUND', asrBadModel.status === 404 && asrBadModel.data?.error?.code === 'MODEL_NOT_FOUND', JSON.stringify(asrBadModel.data))

  // 10. 吊销
  const revoke = await inject('DELETE', `/api/keys/${toRevoke.data.key.key_id}`, undefined, { headers: session })
  const afterRevoke = await inject('GET', '/v1/models', undefined, { headers: { authorization: `Bearer ${toRevoke.data.secret}` } })
  check('吊销后密钥立即失效（401 API_KEY_REVOKED）', revoke.status === 200 && revoke.data?.ok === true && afterRevoke.status === 401 && afterRevoke.data?.error?.code === 'API_KEY_REVOKED', JSON.stringify(afterRevoke.data))

  // 11. 限流
  const limitedHeaders = { authorization: `Bearer ${limited.data.secret}` }
  const q1 = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: 'q1' }], max_tokens: 10 }, { headers: limitedHeaders })
  const q2 = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: 'q2' }], max_tokens: 10 }, { headers: limitedHeaders })
  const q3 = await inject('POST', '/v1/chat/completions', { model: 'cuoti-chat', messages: [{ role: 'user', content: 'q3' }], max_tokens: 10 }, { headers: limitedHeaders })
  check('rpm=2 的密钥第 3 次请求 → 429 RATE_LIMITED 且带 Retry-After', q1.status === 200 && q2.status === 200 && q3.status === 429 && q3.data?.error?.code === 'RATE_LIMITED' && Number(q3.headers['retry-after']) >= 1, `${q1.status}/${q2.status}/${q3.status} retry=${q3.headers['retry-after']}`)

  // 12. usage
  const usage = await inject('GET', '/v1/usage?days=1', undefined, { headers: bearer })
  check('/v1/usage 返回请求数与 token 汇总', usage.status === 200 && usage.data?.key_id === mainKeyId && usage.data.requests >= 3 && usage.data.tokens >= 18 && usage.data.by_day && typeof usage.data.by_day === 'object', JSON.stringify(usage.data).slice(0, 200))
  const usageDenied = await inject('GET', '/v1/usage', undefined, { headers: { authorization: `Bearer ${restricted.data.secret}` } })
  check('缺少 usage:read → 403 API_SCOPE_DENIED', usageDenied.status === 403 && usageDenied.data?.error?.code === 'API_SCOPE_DENIED', JSON.stringify(usageDenied.data))

  // 13. /api/keys 不接受 API Key / 匿名
  const keysNoAuth = await inject('GET', '/api/keys')
  const keysWithApiKey = await inject('GET', '/api/keys', undefined, { headers: bearer })
  check('/api/keys 匿名或使用 API Key 均 401', keysNoAuth.status === 401 && keysWithApiKey.status === 401, `${keysNoAuth.status}/${keysWithApiKey.status}`)

  // 14. standalone 隔离
  const meta = await inject('GET', '/api/meta', undefined, { headers: session })
  check('standalone 入口不暴露业务路由（/api/meta 404）', meta.status === 404, String(meta.status))

  // 收尾时清理限流密钥使其不影响其他用例（已结束）
  await app.close()
}

try {
  await main()
} catch (error) {
  fail++
  console.error('脚本异常：', error)
} finally {
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
  if (fail) process.exit(1)
}
