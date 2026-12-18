import type { FastifyInstance } from 'fastify'
import { sessionUser } from '../auth'
import { ApiError } from '../lib/errors'

export default async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/me', async () => ({ user: sessionUser() }))
  for (const action of ['register', 'login', 'refresh', 'logout']) {
    app.post(`/api/auth/${action}`, async () => {
      throw new ApiError(410, 'HOST_IDENTITY_REQUIRED', '请使用宿主身份选择框登录、切换或退出')
    })
  }
}
