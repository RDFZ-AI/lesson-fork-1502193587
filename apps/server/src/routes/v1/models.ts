import type { FastifyInstance } from 'fastify'
import { apiContext } from './index'
import { assertKeyScope } from '../../api-keys'
import { publicModelList } from '../../modules/model-gateway/registry'
import { getKeyUsage } from '../../modules/model-gateway/usage'

export default async function v1ModelsRoutes(app: FastifyInstance) {
  app.get('/v1/models', async (req) => {
    const { key } = apiContext(req)
    const list = publicModelList().filter((m) => !key.models || key.models.includes(m.alias))
    return {
      object: 'list',
      data: list.map((m) => ({
        id: m.alias,
        object: 'model',
        owned_by: 'cuoti',
        capabilities: m.capabilities,
        models: m.models,
      })),
    }
  })

  app.get('/v1/usage', async (req) => {
    const { key } = apiContext(req)
    assertKeyScope(key, 'usage:read')
    const q = (req.query ?? {}) as { days?: string }
    const days = Math.min(31, Math.max(1, Number(q.days) || 1))
    const usage = getKeyUsage(key.key_id, days)
    return { key_id: key.key_id, prefix: key.prefix, days, ...usage }
  })
}
