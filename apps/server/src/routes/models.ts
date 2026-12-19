import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth'
import { platformCompletion } from '../host'

export default async function modelRoutes(app: FastifyInstance) {
  app.get('/api/models/health', async (req) => {
    requireUser(req)
    const started = Date.now()
    let error: string | undefined
    try { await platformCompletion([{ role: 'user', content: 'ping' }], 1, 12000) }
    catch { error = '平台模型暂时不可用，请稍后重试' }
    const definitions = [
      { role: 'ocr', label: '印刷体识别' },
      { role: 'vision', label: '手写识别' },
      { role: 'reason', label: '解题与核验' },
      { role: 'feynman', label: '费曼评分' },
    ]
    return {
      mode: 'live',
      live_ready: !error,
      providers: definitions.map(definition => ({
        ...definition,
        model: 'platform-selected',
        configured: true,
        status: error ? 'failed' : 'ok',
        latency_ms: Date.now() - started,
        ...(error ? { error } : {}),
      })),
      checked_at: new Date().toISOString(),
    }
  })
}
