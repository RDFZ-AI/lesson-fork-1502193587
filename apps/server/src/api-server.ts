import { buildApp } from './app'
import { env } from './env'
import { logger } from './lib/logger'

/**
 * 独立模型 API 入口：只暴露 /api/keys（会话管理密钥）与 /v1/*（API Key 调用模型）。
 * 不加载宿主 SDK、不启动课件应用；MODEL_MODE=platform 时会自动回退平台模型，但 /v1 强制直连，
 * 因此 platform 模式下若没有直连配置，/v1 请求会返回 503 MODEL_NOT_CONFIGURED。
 */
if (env.modelMode === 'platform') {
  logger.warn('MODEL_MODE=platform：独立 api-server 的 /v1 仍强制直连，未配置直连模型时请求会返回 503')
}
const app = await buildApp({ standalone: true })
await app.listen({ host: env.apiHost, port: env.apiPort })
logger.info({ host: env.apiHost, port: env.apiPort, modelMode: env.modelMode, authMode: env.authMode }, 'api-server listening')

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    app.close().finally(() => process.exit(0))
  })
}
