/**
 * 本地账号「首次登录」流程验收（不依赖 rdfz 宿主学生身份）。
 *
 * 覆盖：
 *   1. 输入账号检测：可用 / 已存在（被占用）
 *   2. 首次登录：校验密码强度 → 设定密码创建账号并签发令牌
 *   3. 已存在账号：错误密码 401、正确密码登录
 *   4. 重复首次登录并发占位：仅一个成功，另一个 409 ACCOUNT_OCCUPIED
 *   5. 密码 scrypt 加盐存储，不落明文
 *   6. /api/auth/me、登出后旧令牌失效
 *   7. 本地账号各自拥有独立数据目录
 *
 * 运行：pnpm exec tsx scripts/qa-local-auth-host.ts
 */
import fs from 'node:fs'
import path from 'node:path'

process.env.LOCAL_DATA_ROOT = path.resolve(process.cwd(), '.qa', 'local-auth')
process.env.DIRECT_MODELS = '0'
fs.rmSync(process.env.LOCAL_DATA_ROOT, { recursive: true, force: true })

const { buildApp } = await import('../apps/server/src/app')
const { lessonRequests, withDataRoot, withRequestIdentity } = await import('../apps/server/src/host')
const { localUserDataRoot } = await import('../apps/server/src/local-auth')
const { withRepository } = await import('../apps/server/src/store/db')

const app = await buildApp({ logger: false })

const anonInput = {
  request: new Request('http://localhost/'),
  context: { student: null, teacher: null },
  pathSegments: ['api'],
  runtimeServices: { chatCompletion: async () => ({ content: '' }) },
}

async function inject(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  const res = await app.inject({
    method: method as never,
    url,
    payload,
    headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...headers },
  })
  const text = res.rawPayload.toString('utf8')
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { status: res.statusCode, data }
}

function inAnon<T>(run: () => Promise<T>): Promise<T> {
  return lessonRequests.run(anonInput as never, run)
}

async function business(url: string, user: { user_id: string; email: string; display_name: string }, token: string) {
  const root = localUserDataRoot(user.user_id)
  return inAnon(() =>
    withRequestIdentity(user, () =>
      withDataRoot(root, () =>
        withRepository(root, () =>
          app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } }).then((res) => ({
            status: res.statusCode,
            data: res.rawPayload.length ? JSON.parse(res.rawPayload.toString('utf8')) : null,
          })),
        ),
      ),
    ),
  )
}

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) }
}

async function main() {
  const account = 'Student_01'
  const other = 'student_02'

  const c1 = await inAnon(() => inject('POST', '/api/auth/account/check', { account }))
  check('新账号检测为可用（未存在/未被占用）', c1.status === 200 && c1.data.status === 'available' && c1.data.first_login === true && c1.data.exists === false && c1.data.occupied === false, JSON.stringify(c1.data))

  const badAccount = await inAnon(() => inject('POST', '/api/auth/account/check', { account: 'a' }))
  check('非法账号被拒绝（400 BAD_ACCOUNT）', badAccount.status === 400 && badAccount.data.error.code === 'BAD_ACCOUNT', JSON.stringify(badAccount.data))

  const weak = await inAnon(() => inject('POST', '/api/auth/first-login', { account, password: '123' }))
  check('首次登录弱密码被拒绝（400 WEAK_PASSWORD）', weak.status === 400 && weak.data.error.code === 'WEAK_PASSWORD', JSON.stringify(weak.data))

  const first = await inAnon(() => inject('POST', '/api/auth/first-login', { account, password: 'pass1234', display_name: '小明' }))
  check('首次登录成功并返回令牌', first.status === 200 && typeof first.data.access_token === 'string' && first.data.user?.user_id?.startsWith('local:'), JSON.stringify(first.data))
  const token = first.data.access_token as string
  const user = first.data.user

  // 密码不落明文
  const storeFile = path.join(process.env.LOCAL_DATA_ROOT!, 'accounts.json')
  const storeText = fs.readFileSync(storeFile, 'utf8')
  const store = JSON.parse(storeText)
  check('账号数据已落盘', Array.isArray(store.accounts) && store.accounts.length === 1)
  check('密码未以明文保存', !storeText.includes('pass1234') && store.accounts[0].password_hash.length === 64 && store.accounts[0].password_salt.length === 32)

  const c2 = await inAnon(() => inject('POST', '/api/auth/account/check', { account: 'student_01' }))
  check('再次检测为已存在/已被占用（大小写不敏感）', c2.status === 200 && c2.data.status === 'exists' && c2.data.exists === true && c2.data.occupied === true && c2.data.first_login === false, JSON.stringify(c2.data))

  const dupFirst = await inAnon(() => inject('POST', '/api/auth/first-login', { account, password: 'another123' }))
  check('已存在账号再次首次登录被拒（409 ACCOUNT_OCCUPIED）', dupFirst.status === 409 && dupFirst.data.error.code === 'ACCOUNT_OCCUPIED', JSON.stringify(dupFirst.data))

  const wrong = await inAnon(() => inject('POST', '/api/auth/login', { account, password: 'wrongpass' }))
  check('错误密码登录被拒（401 BAD_CREDENTIALS）', wrong.status === 401 && wrong.data.error.code === 'BAD_CREDENTIALS', JSON.stringify(wrong.data))

  const login = await inAnon(() => inject('POST', '/api/auth/login', { account: 'STUDENT_01', password: 'pass1234' }))
  check('已存在账号密码登录成功', login.status === 200 && typeof login.data.access_token === 'string' && login.data.user.user_id === user.user_id, JSON.stringify(login.data))

  const me = await inAnon(() => inject('GET', '/api/auth/me', undefined, { authorization: `Bearer ${login.data.access_token}` }))
  check('/api/auth/me 返回本地账号身份', me.status === 200 && me.data.user?.user_id === user.user_id && me.data.auth === 'local', JSON.stringify(me.data))

  const recordsA = await business('/api/records', user, login.data.access_token)
  check('本地账号可访问业务接口（/api/records 200）', recordsA.status === 200 && typeof recordsA.data?.total === 'number', JSON.stringify(recordsA.data).slice(0, 120))

  // 第二个账号
  const first2 = await inAnon(() => inject('POST', '/api/auth/first-login', { account: other, password: 'pass5678' }))
  check('第二个账号首次登录成功且 user_id 不同', first2.status === 200 && first2.data.user.user_id !== user.user_id, JSON.stringify(first2.data))
  check('两个账号数据目录相互独立', localUserDataRoot(user.user_id) !== localUserDataRoot(first2.data.user.user_id))

  const recordsB = await business('/api/records', first2.data.user, first2.data.access_token)
  check('第二账号业务接口可用且记录为空', recordsB.status === 200 && recordsB.data.total === 0, JSON.stringify(recordsB.data).slice(0, 120))

  // 并发首次登录同一账号：只有一个占位成功
  const raceAccount = 'race_user'
  const races = await Promise.all([
    inAnon(() => inject('POST', '/api/auth/first-login', { account: raceAccount, password: 'racepass1' })),
    inAnon(() => inject('POST', '/api/auth/first-login', { account: raceAccount, password: 'racepass2' })),
  ])
  const okCount = races.filter((r) => r.status === 200).length
  const occupiedCount = races.filter((r) => r.status === 409 && r.data.error?.code === 'ACCOUNT_OCCUPIED').length
  check('并发首次登录同一账号仅一个成功', okCount === 1 && occupiedCount === 1, JSON.stringify(races.map((r) => r.status)))

  // 登出后旧令牌失效
  const logout = await inAnon(() => inject('POST', '/api/auth/logout', undefined, { authorization: `Bearer ${login.data.access_token}` }))
  check('登出成功', logout.status === 200 && logout.data.ok === true, JSON.stringify(logout.data))
  const meAfter = await inAnon(() => inject('GET', '/api/auth/me', undefined, { authorization: `Bearer ${login.data.access_token}` }))
  check('登出后旧令牌失效', meAfter.status === 200 && meAfter.data.user === null, JSON.stringify(meAfter.data))

  const loginAgain = await inAnon(() => inject('POST', '/api/auth/login', { account, password: 'pass1234' }))
  check('登出后可重新登录', loginAgain.status === 200 && typeof loginAgain.data.access_token === 'string')

  console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
  await app.close()
  if (fail) process.exit(1)
}

await main()
