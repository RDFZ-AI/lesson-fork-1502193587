/**
 * 身份契约测试：验证 IdentityProvider 的注册、替换与解析规则。
 *
 * 这是两个仓库共用的验收基线——
 *   独立站（jwt）      ：跑「注册 / JWT 规则 / 吊销 / 可替换」四组
 *   rdfz 集成（host）  ：跑「注册 / 可替换」两组，JWT 组自动跳过
 * 宿主实现的专属断言（AsyncLocalStorage 上下文）见 qa-identity-host.ts。
 *
 * 运行：DATA_DIR=.qa/identity PROVIDER_MODE=mock pnpm exec tsx scripts/qa-identity.ts
 */
import { hasIdentityProvider, identityProvider, setIdentityProvider } from '../apps/server/src/identity'
import { repo } from '../apps/server/src/store/db'
import type { PublicUser } from '../apps/server/src/types'

let pass = 0
let fail = 0

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass++
    console.log('  ✓', name)
  } else {
    fail++
    console.log('  ✗', name, detail)
  }
}

/** 只构造 resolve() 用到的字段，不伪造整个 FastifyRequest */
const reqWith = (authorization?: string) =>
  ({ headers: authorization ? { authorization } : {} }) as never

async function main() {
  // 触发注册：两个仓库都在 auth.ts 末尾调用 setIdentityProvider(...)
  await import('../apps/server/src/auth')
  const original = hasIdentityProvider() ? identityProvider() : null
  const mode = original?.name ?? '(未注册)'

  console.log('== 注册 ==')
  check('启动后已注册 provider', hasIdentityProvider())
  check('provider 有名称', Boolean(mode) && mode !== '(未注册)', mode)

  if (mode === 'jwt') {
    console.log('\n== JWT 解析规则 ==')
    const email = `identity-${Date.now()}@test.local`
    const created = repo.createUser({ email, display_name: '身份测试', password: 'pass1234' })
    const user: PublicUser = {
      user_id: created.user_id,
      email: created.email,
      display_name: created.display_name,
    }
    const auth = await import('../apps/server/src/auth')
    const { access_token, refresh_token } = auth.signTokens(user)

    check('缺少 Authorization → null', original!.resolve(reqWith()) === null)
    check('非 Bearer 前缀 → null', original!.resolve(reqWith(`Basic ${access_token}`)) === null)
    check('损坏令牌 → null', original!.resolve(reqWith('Bearer not-a-jwt')) === null)
    check(
      'refresh 令牌不能当 access 用',
      original!.resolve(reqWith(`Bearer ${refresh_token}`)) === null,
    )
    const resolved = original!.resolve(reqWith(`Bearer ${access_token}`))
    check('有效 access → 解析出同一用户', resolved?.user_id === user.user_id, String(resolved?.user_id))

    console.log('\n== 吊销 ==')
    auth.logout(user.user_id)
    check(
      'logout 后旧 access 立即失效',
      original!.resolve(reqWith(`Bearer ${access_token}`)) === null,
    )
    const fresh = auth.signTokens(user)
    check(
      '重新登录后新 access 可用',
      original!.resolve(reqWith(`Bearer ${fresh.access_token}`))?.user_id === user.user_id,
    )
  } else {
    console.log('\n（宿主模式：跳过 JWT 解析与吊销，改由 qa-identity-host.ts 验证）')
  }

  console.log('\n== 可替换性（两种部署都依赖此扩展点）==')
  const seen: string[] = []
  setIdentityProvider({
    name: 'stub',
    resolve(req) {
      const h = (req as never as { headers: Record<string, string> }).headers
      seen.push(String(h['x-student-id'] ?? ''))
      return { user_id: 'platform:["student","s1","st1"]', email: '', display_name: '宿主学生' }
    },
  })
  check('替换后 provider 名称生效', identityProvider().name === 'stub')
  const stubReq = ({ headers: { 'x-student-id': 'st1' } }) as never
  check('替代实现能返回身份', identityProvider().resolve(stubReq)?.display_name === '宿主学生')
  check('替代实现能读到请求头', seen[0] === 'st1', seen.join(','))

  // 还原，避免影响同进程内后续断言
  if (original) setIdentityProvider(original)
  check('可还原默认实现', identityProvider().name === original?.name)

  console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
  if (fail) process.exit(1)
}

await main()
