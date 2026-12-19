import type { FastifyInstance } from 'fastify'
import { ApiError } from '../lib/errors'
import { SAMPLES } from '../bank/samples'
import { allQuestions, bankInfo } from '../bank/questions'
import { bankQuestionsFresh, bankTopicCounts } from '../bank/loader'
import { GRAPHS } from '../bank/graph'
import { gatewayMode } from '../gateway'
import { asrConfigured } from '../model-providers'
import { ERROR_LABELS } from '../types'

export default async function metaRoutes(app: FastifyInstance) {
  app.get('/api/meta', async () => {
    const topicCounts = bankTopicCounts()
    return {
      mode: gatewayMode(),
      is_mock: false,
      error_labels: ERROR_LABELS,
      samples: SAMPLES.map(s => ({ sample_id: s.sample_id, title: s.title, tag: s.tag, image_url: `/samples/${s.image_file}`, question_id: s.question_id })),
      bank: {
        math_questions: bankInfo().count,
        demo_questions: allQuestions().length - bankInfo().count,
        exponential: topicCounts.exponential ?? 0,
        logarithm: topicCounts.logarithm ?? 0,
        // 题库数据文件状态（导入后从这里看是否生效）
        source: { file: bankInfo().file, ok: bankInfo().ok, count: bankInfo().count, loaded_at: bankInfo().loaded_at },
      },
      features: { review_scheduling: true, feynman_followup: true, pdf_archive: true, similar_questions: false, asr: asrConfigured() },
    }
  })
  app.get('/api/bank/graph', async req => {
    const subject = ((req.query as any)?.subject ?? 'math') as 'math' | 'physics'
    const graph = GRAPHS[subject]
    if (!graph) throw new ApiError(400, 'UNKNOWN_SUBJECT', '不支持的学科', '可选值：math / physics')
    return graph
  })
  /**
   * 题库列表（只含导入题库，不含站内演示题）。topic 过滤 + 可选分页（limit/offset）。
   * 不传 limit 时保持旧行为：返回全量。
   */
  app.get('/api/bank/questions', async req => {
    const q = (req.query as any) ?? {}
    const topic = typeof q.topic === 'string' && q.topic ? q.topic : undefined
    const all = bankQuestionsFresh()
    const filtered = topic ? all.filter((x) => x.topic === topic) : all
    const total = filtered.length
    const rawLimit = Number(q.limit)
    const rawOffset = Number(q.offset)
    const hasPaging = Number.isFinite(rawLimit) && rawLimit > 0
    const limit = hasPaging ? Math.min(Math.floor(rawLimit), 200) : total
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0
    const items = hasPaging ? filtered.slice(offset, offset + limit) : filtered
    return {
      total,
      offset,
      limit: hasPaging ? limit : total,
      items,
      // 专题分布，前端筛选器直接用，避免二次请求
      topics: bankTopicCounts(),
      bank: { ok: bankInfo().ok, count: bankInfo().count, loaded_at: bankInfo().loaded_at },
    }
  })

  app.get('/api/bank/status', async () => bankInfo())
}
