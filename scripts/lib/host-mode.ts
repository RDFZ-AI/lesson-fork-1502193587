/**
 * 测试脚本的运行模式守卫。
 *
 * 本仓库是 rdfz 宿主集成版：没有邮箱登录、没有令牌，`/api/auth/login`
 * 一律返回 410 HOST_IDENTITY_REQUIRED。因此所有「先登录拿 token」的用例
 * 在这里不适用——不是失败，是前提不存在。
 *
 * 处理原则：显式跳过并打印原因，退出码 0；不能静默通过，也不能报红。
 */
const BASE = process.env.BASE ?? 'http://127.0.0.1:8790'

export type RunMode = 'host' | 'standalone' | 'unreachable'

export async function detectMode(): Promise<RunMode> {
  try {
    const res = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    return res.status === 410 ? 'host' : 'standalone'
  } catch {
    return 'unreachable'
  }
}

/**
 * 宿主模式下打印跳过原因并返回 true，调用方应 `process.exit(0)`。
 * 服务不可达时返回 false，让用例自己跑出真实的连接错误。
 */
export async function skipInHostMode(name: string): Promise<boolean> {
  const mode = await detectMode()
  if (mode === 'host') {
    console.log(`\n[跳过] ${name}`)
    console.log('原因：当前是 rdfz 宿主集成实例（/api/auth/login → 410 HOST_IDENTITY_REQUIRED），')
    console.log('      本用例依赖独立站的邮箱登录与令牌，前提不存在。')
    console.log('      身份相关断言请跑：pnpm run test:identity / test:identity:host')
    return true
  }
  return false
}
