/**
 * 存档层与 ASR 落档验收（不依赖 rdfz 宿主 / 真实模型）。
 *
 * 覆盖：
 *   1. 本地账号首次登录
 *   2. /api/asr 转写成功后音频、归档记录、Blob、业务表同时落盘
 *   3. 相同音频二次上传 Blob 去重
 *   4. store=0 不写归档、不写 Blob、不写本地音频文件
 *   5. 非音频 MIME / 伪造音频被拒
 *   6. 账号快照、用户快照、清单与 SHA-256 校验
 *   7. /api/export 带出 asr 记录（version 2）
 *   8. readAsrUtterance 归属校验、ARCHIVE_MODE=0 安全空操作
 *
 * 运行：pnpm run test:archive
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'

const ROOT = path.resolve(process.cwd(), '.qa', 'archive')
const LOCAL = path.join(ROOT, 'local')
const ARCHIVE = path.join(ROOT, 'root')

fs.rmSync(ROOT, { recursive: true, force: true })
fs.mkdirSync(LOCAL, { recursive: true })

const upstream = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ text: '模拟转写：这是语音作答内容' }))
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
process.env.ASR_ARCHIVE_KEEP_DAYS = '180'
process.env.MODEL_MODE = 'direct'
process.env.AUTH_MODE = 'local+platform'
process.env.AUTH_SECRET = 'qa-archive-token-secret'
process.env.SILICONFLOW_KEY_ASR = 'qa-fake-qa-asr'
process.env.SILICONFLOW_KEY_DEEPSEEK = 'qa-fake-qa-chat'
process.env.MODEL_ASR = 'XingChenAGI/XingChenASR-V3.2-Ultra'
process.env.MODEL_DEEPSEEK = 'deepseek-ai/DeepSeek-V4.1-Flash'
process.env.MODEL_OCR = 'PaddlePaddle/PaddleOCR-VL-1.5'
process.env.GATEWAY_MAX_RETRIES = '0'
process.env.GATEWAY_BREAKER_THRESHOLD = '1000'

const { buildApp } = await import('../apps/server/src/app')
const { env } = await import('../apps/server/src/env')
const { lessonRequests, withDataRoot, withRequestIdentity } = await import('../apps/server/src/host')
const { localUserDataRoot } = await import('../apps/server/src/local-auth')
const { withRepository } = await import('../apps/server/src/store/db')
const archive = await import('../apps/server/src/modules/archive')

// 上游地址要在 env 加载前设置；env 模块已加载后再改对象字段以对齐实际请求
env.siliconflow.baseUrl = `http://127.0.0.1:${upstreamPort}/v1`

const app = await buildApp({ logger: false })
const anonInput = {
  request: new Request('http://localhost/'),
  context: { student: null, teacher: null },
  pathSegments: ['api'],
  runtimeServices: { chatCompletion: async () => ({ content: '' }) },
}
const inAnon = <T>(run: () => Promise<T>): Promise<T> => lessonRequests.run(anonInput as never, run)

interface User { user_id: string; email: string; display_name: string }

function inUser<T>(user: User, run: () => Promise<T>): Promise<T> {
  const root = localUserDataRoot(user.user_id)
  return inAnon(() => withRequestIdentity(user, () => withDataRoot(root, () => withRepository(root, run))))
}

interface InjectOpts { raw?: Buffer; headers?: Record<string, string> }
async function inject(method: string, url: string, body?: unknown, opts: InjectOpts = {}) {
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
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { status: res.statusCode, data }
}

function wavBuffer(seconds = 0.25): Buffer {
  const sampleRate = 16000
  const samples = Math.floor(sampleRate * seconds)
  const buf = Buffer.alloc(44 + samples * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + samples * 2, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(samples * 2, 40)
  return buf
}

function multipart(fields: Record<string, string>, file: { field: string; filename: string; contentType: string; data: Buffer }) {
  const boundary = '----qaarchive' + Math.random().toString(16).slice(2)
  const chunks: Buffer[] = []
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`))
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`))
  chunks.push(file.data)
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`))
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

function countFiles(dir: string): number {
  if (!fs.existsSync(dir)) return 0
  let n = 0
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    n += fs.statSync(full).isDirectory() ? countFiles(full) : 1
  }
  return n
}

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) }
}

async function main() {
  const account = 'archive_student'
  const first = await inAnon(() => inject('POST', '/api/auth/first-login', { account, password: 'pass1234', display_name: '存档同学' }))
  check('首次登录成功', first.status === 200 && typeof first.data?.access_token === 'string', JSON.stringify(first.data))
  const token = first.data.access_token as string
  const user = first.data.user as User
  const auth = { authorization: `Bearer ${token}` }
  const dataRoot = localUserDataRoot(user.user_id)

  const wav = wavBuffer()
  const mp1 = multipart({ purpose: 'standalone' }, { field: 'file', filename: 'answer.wav', contentType: 'audio/wav', data: wav })
  const asr1 = await inUser(user, () => inject('POST', '/api/asr', undefined, { raw: mp1.body, headers: { ...auth, 'content-type': mp1.contentType } }))
  check('ASR 上传转写成功并标记已归档', asr1.status === 200 && asr1.data.text === '模拟转写：这是语音作答内容' && asr1.data.archived === true && /^asr_[a-z0-9]+$/.test(asr1.data.utterance_id ?? ''), JSON.stringify(asr1.data))
  const uid1 = asr1.data.utterance_id as string

  const audioDir = path.join(dataRoot, 'audio')
  const audioFiles = fs.existsSync(audioDir) ? fs.readdirSync(audioDir) : []
  check('音频原文件写入 <dataRoot>/audio', audioFiles.some((f) => f.startsWith(uid1 + '.')) && fs.statSync(path.join(audioDir, audioFiles.find((f) => f.startsWith(uid1 + '.'))!)).size === wav.length, audioFiles.join(','))

  const asrRoot = path.join(ARCHIVE, 'asr')
  const recordFiles: string[] = []
  const walk = (dir: string): string[] => {
    if (!fs.existsSync(dir)) return []
    const out: string[] = []
    for (const n of fs.readdirSync(dir)) {
      const full = path.join(dir, n)
      if (fs.statSync(full).isDirectory()) out.push(...walk(full))
      else if (n.endsWith('.json')) out.push(full)
    }
    return out
  }
  recordFiles.push(...walk(asrRoot))
  const rec1 = (() => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(recordFiles[0]), uid1 + '.json'), 'utf8')) } catch { return null } })()
  check('归档 ASR 记录存在且字段完整', Boolean(rec1) && rec1.owner_id === user.user_id && rec1.text === asr1.data.text && /^[a-f0-9]{64}$/.test(rec1.sha256 ?? '') && String(rec1.blob_key ?? '').startsWith('sha256:'), JSON.stringify(rec1).slice(0, 200))

  const blobHash = String(rec1?.sha256 ?? '')
  const blobFile = path.join(ARCHIVE, 'blobs', 'sha256', blobHash.slice(0, 2), blobHash)
  check('归档 Blob 存在且内容一致', blobHash.length === 64 && fs.existsSync(blobFile) && archive.sha256Hex(fs.readFileSync(blobFile)) === blobHash)

  const eventDir = path.join(ARCHIVE, 'events')
  const eventText = fs.existsSync(eventDir) ? fs.readdirSync(eventDir).map((f) => fs.readFileSync(path.join(eventDir, f), 'utf8')).join('') : ''
  check('事件流追加 asr.archived', eventText.includes('"kind":"asr.archived"') && eventText.includes(uid1))

  // 同音频二次上传 → Blob 去重
  const blobCountBefore = countFiles(path.join(ARCHIVE, 'blobs'))
  const mp2 = multipart({ purpose: 'standalone' }, { field: 'file', filename: 'answer.wav', contentType: 'audio/wav', data: wav })
  const asr2 = await inUser(user, () => inject('POST', '/api/asr', undefined, { raw: mp2.body, headers: { ...auth, 'content-type': mp2.contentType } }))
  const blobCountAfter = countFiles(path.join(ARCHIVE, 'blobs'))
  check('相同音频二次上传归档成功且 Blob 去重', asr2.status === 200 && asr2.data.archived === true && blobCountBefore === blobCountAfter && countFiles(asrRoot) === 2, `${blobCountBefore}->${blobCountAfter}, records=${countFiles(asrRoot)}`)

  // store=0 不落档
  const recordsBefore = countFiles(asrRoot)
  const audioBefore = countFiles(audioDir)
  const mp3 = multipart({ purpose: 'standalone', store: '0' }, { field: 'file', filename: 'answer.wav', contentType: 'audio/wav', data: wav })
  const asr3 = await inUser(user, () => inject('POST', '/api/asr', undefined, { raw: mp3.body, headers: { ...auth, 'content-type': mp3.contentType } }))
  check('store=0 不写归档/Blob/本地音频但返回 utterance_id', asr3.status === 200 && asr3.data.archived === false && typeof asr3.data.utterance_id === 'string' && countFiles(asrRoot) === recordsBefore && countFiles(audioDir) === audioBefore && countFiles(path.join(ARCHIVE, 'blobs')) === blobCountAfter, JSON.stringify(asr3.data))

  // 非法音频
  const badMime = multipart({}, { field: 'file', filename: 'note.txt', contentType: 'text/plain', data: Buffer.from('hello world, not audio') })
  const r1 = await inUser(user, () => inject('POST', '/api/asr', undefined, { raw: badMime.body, headers: { ...auth, 'content-type': badMime.contentType } }))
  const fakeWav = multipart({}, { field: 'file', filename: 'fake.wav', contentType: 'audio/wav', data: Buffer.from('this is not a real wav file at all') })
  const r2 = await inUser(user, () => inject('POST', '/api/asr', undefined, { raw: fakeWav.body, headers: { ...auth, 'content-type': fakeWav.contentType } }))
  check('非音频 MIME / 伪造 WAV 被拒（400 BAD_MIME）', r1.status === 400 && r1.data?.error?.code === 'BAD_MIME' && r2.status === 400 && r2.data?.error?.code === 'BAD_MIME', `${r1.status}/${r2.status}`)

  // 快照与清单
  const accountRef = archive.writeAccountSnapshot()
  const accountGzPath = accountRef ? path.join(ARCHIVE, accountRef.path) : ''
  const accountText = accountRef && fs.existsSync(accountGzPath) ? zlib.gunzipSync(fs.readFileSync(accountGzPath)).toString('utf8') : ''
  const accountStore = JSON.parse(fs.readFileSync(path.join(LOCAL, 'accounts.json'), 'utf8'))
  const accountSnap = (() => { try { return JSON.parse(accountText) } catch { return null } })()
  check('账号快照生成且可解压校验', Boolean(accountRef) && accountSnap?.accounts?.length === accountStore.accounts.length && fs.readFileSync(accountGzPath + '.sha256', 'utf8').trim() === archive.sha256Hex(fs.readFileSync(accountGzPath)), JSON.stringify(accountRef))
  check('账号快照不含明文密码', accountText.length > 0 && !accountText.includes('pass1234') && accountSnap.accounts[0].password_hash.length === 64)

  const userRef = archive.writeUserSnapshot(user.user_id, dataRoot)
  const userGzPath = userRef ? path.join(ARCHIVE, userRef.path) : ''
  const userSnap = (() => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(userGzPath)).toString('utf8')) } catch { return null } })()
  const snapUtterances = Array.isArray(userSnap?.asr_utterances) ? userSnap.asr_utterances.length : -1
  check('用户快照含 asr_utterances 且路径按 ownerHash 隔离', Boolean(userRef) && userRef.path.startsWith(`users/${archive.ownerHash(user.user_id)}/snapshots/`) && snapUtterances >= 3 && fs.readFileSync(userGzPath + '.sha256', 'utf8').trim() === archive.sha256Hex(fs.readFileSync(userGzPath)), JSON.stringify(userRef))

  const manifest = archive.writeManifest([accountRef!, userRef!], { trigger: 'qa' })
  const manifestFile = path.join(ARCHIVE, 'manifests', `${new Date().toISOString().slice(0, 10)}.json`)
  const manifestDisk = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null
  check('清单写入并包含快照引用与 sha256', Boolean(manifest) && manifestDisk?.schema_version === 1 && manifestDisk.files.length >= 2 && manifestDisk.files.every((f: any) => /^[a-f0-9]{64}$/.test(f.sha256)), JSON.stringify(manifestDisk).slice(0, 160))

  // 导出
  const exp = await inUser(user, () => inject('GET', '/api/export', undefined, { headers: auth }))
  check('导出 version=2 且 asr 数组包含已归档转写', exp.status === 200 && exp.data.version === 2 && Array.isArray(exp.data.asr) && exp.data.asr.some((x: any) => x.utterance_id === uid1 && x.text === asr1.data.text), JSON.stringify(exp.data).slice(0, 200))

  // 归档读取与归属
  const readOwn = archive.readAsrUtterance(uid1, user.user_id)
  const readOther = archive.readAsrUtterance(uid1, 'local:u_local_other')
  const list = archive.listAsrRecords(user.user_id, { limit: 10 })
  check('readAsrUtterance 校验归属，listAsrRecords 过滤 owner', readOwn?.utterance_id === uid1 && readOther === null && list.length >= 2 && list.every((r: any) => r.owner_id === user.user_id))

  // ARCHIVE_MODE=0 安全空操作
  const backupMode = env.archiveMode
  ;(env as any).archiveMode = false
  const offSnap = archive.writeAccountSnapshot()
  const offAsr = archive.writeAsrUtterance({ ownerId: user.user_id, audio: wav, mime: 'audio/wav', text: 'x', model: 'm', source: 'api' })
  archive.appendEvent('archive.noop', { owner_id: user.user_id })
  ;(env as any).archiveMode = backupMode
  check('ARCHIVE_MODE=0 时 writer 安全空操作', offSnap === null && offAsr === null)

  // 关键：归档层不产生任何上游密钥/明文 token 泄露
  const allArchiveFiles = walk(ARCHIVE)
  const leaked = allArchiveFiles.some((f) => {
    if (f.endsWith('.gz')) return false
    const t = fs.readFileSync(f, 'utf8')
    return t.includes('qa-fake-qa-asr') || t.includes(token)
  })
  check('归档文件不含上游密钥或会话令牌', !leaked)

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
