import type { FastifyInstance } from 'fastify'
import { identityProvider } from '../identity'
import { ApiError } from '../lib/errors'

export default async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/me', async req => {
    const user = identityProvider().resolve(req)
    return { user: user ?? null, auth: user ? 'host' : null }
  })
  for (const action of ['account/check', 'first-login', 'login', 'logout', 'register', 'refresh']) {
    app.post(`/api/auth/${action}`, async () => {
      throw new ApiError(410, 'HOST_IDENTITY_REQUIRED', '请通过平台学生登录入口选择、切换或退出身份')
    })
  }
}
