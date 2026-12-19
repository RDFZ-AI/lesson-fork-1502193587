import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { env } from '../env'
import { identityProvider } from '../identity'
import { checkAccount, firstLogin, login, logoutLocal } from '../local-auth'
import { ApiError } from '../lib/errors'

type AuthBody = {
  account?: string
  password?: string
  display_name?: string
}

/** AUTH_MODE=platform：对齐 PR #2，本地账号写接口统一 410 */
function assertLocalAuthEnabled(): void {
  if (env.authMode === 'platform') {
    throw new ApiError(410, 'HOST_IDENTITY_REQUIRED', '请直接使用 rdfz.ai 学生身份登录；首次登录与本地账号已停用')
  }
}

export default async function authRoutes(app: FastifyInstance) {
  /** 输入账号时检测：可用（首次登录） / 已存在（输入密码登录） */
  app.post('/api/auth/account/check', async (req) => {
    assertLocalAuthEnabled()
    const { account } = (req.body ?? {}) as AuthBody
    return checkAccount(account)
  })

  /** 首次登录：账号未被占用时设置密码并创建账号 */
  app.post('/api/auth/first-login', async (req) => {
    assertLocalAuthEnabled()
    const body = (req.body ?? {}) as AuthBody
    return firstLogin({ account: body.account, password: body.password, display_name: body.display_name })
  })

  /** 已有账号：输入密码登录 */
  app.post('/api/auth/login', async (req) => {
    assertLocalAuthEnabled()
    const body = (req.body ?? {}) as AuthBody
    return login({ account: body.account, password: body.password })
  })

  /** 退出登录：本地账号令牌立即失效（宿主身份由平台切换） */
  app.post('/api/auth/logout', async (req) => {
    assertLocalAuthEnabled()
    const user = requireUser(req)
    await logoutLocal(user.user_id)
    return { ok: true }
  })

  app.get('/api/auth/me', async (req) => {
    const user = identityProvider().resolve(req)
    return {
      user: user ?? null,
      auth: user ? (user.user_id.startsWith('local:') ? 'local' : 'host') : null,
    }
  })

  // 旧版独立站注册/刷新接口不再使用
  for (const action of ['register', 'refresh']) {
    app.post(`/api/auth/${action}`, async () => {
      throw new ApiError(410, 'HOST_IDENTITY_REQUIRED', '请直接输入账号登录；首次登录会自动创建账号并设置密码')
    })
  }

}
