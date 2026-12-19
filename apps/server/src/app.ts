import Fastify, { type FastifyInstance } from 'fastify'
import multipart from '@fastify/multipart'
import { ApiError } from './lib/errors'
import { logger } from './lib/logger'
import authRoutes from './routes/auth'
import metaRoutes from './routes/meta'
import flowRoutes from './routes/flow'
import recordRoutes from './routes/records'
import modelRoutes from './routes/models'
import reviewRoutes from './routes/review'
import feynmanRoutes from './routes/feynman'
import ledgerRoutes from './routes/ledger'
import asrRoutes from './routes/asr'
import exportRoutes from './routes/export'
import archiveRoutes from './routes/archive'
import pdfRoutes from './routes/pdf'
import adminBankRoutes from './routes/admin-bank'
import keysRoutes from './routes/keys'
import v1Routes from './routes/v1'

/**
 * 只负责装配 Fastify 实例：中间件、错误映射、路由。
 *
 * 与 index.ts 分开的原因：index.ts 在模块顶层就会调用
 * runtime.startLessonApplication()，import 它等于启动宿主应用。
 * 测试、脚本需要的是「同一套路由」，不是「再启动一个课件」。
 *
 * standalone=true：独立模型 API 入口（api-server.ts），只暴露 /api/keys 与 /v1/*，
 * 不注册任何依赖宿主请求上下文的业务路由。
 */
export async function buildApp(opts: { logger?: boolean | object; standalone?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === undefined ? logger : opts.logger,
    bodyLimit: 16 * 1024 * 1024,
    disableRequestLogging: true,
  })

  await app.register(multipart, { limits: { fileSize: 12 * 1024 * 1024, files: 1 } })

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ApiError) {
      if (error.retryAfter) reply.header('Retry-After', String(error.retryAfter))
      reply.code(error.status).send({ error: { code: error.code, message: error.message, hint: error.hint ?? null } })
      return
    }
    if (error.statusCode === 413) {
      reply.code(413).send({ error: { code: 'FILE_TOO_LARGE', message: '图片超过大小限制' } })
      return
    }
    logger.error({ err: error }, 'unhandled error')
    reply.code(500).send({ error: { code: 'INTERNAL', message: '服务内部错误，请重试' } })
  })

  if (opts.standalone) {
    await app.register(keysRoutes)
    await app.register(v1Routes)
    await app.ready()
    return app
  }

  await app.register(authRoutes)
  await app.register(metaRoutes)
  await app.register(flowRoutes)
  await app.register(recordRoutes)
  await app.register(modelRoutes)
  await app.register(reviewRoutes)
  await app.register(feynmanRoutes)
  await app.register(ledgerRoutes)
  await app.register(asrRoutes)
  await app.register(exportRoutes)
  await app.register(archiveRoutes)
  await app.register(pdfRoutes)
  await app.register(adminBankRoutes)
  await app.register(keysRoutes)
  await app.register(v1Routes)
  await app.ready()

  return app
}
