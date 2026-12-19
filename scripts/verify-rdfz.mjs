/**
 * rdfz.ai 接入验证（本地，不依赖平台）。
 *
 * 校验四件事：
 *   1. 发布目录结构完整（入口、SDK、题库、依赖）；
 *   2. 发布目录里的原生依赖能加载（sharp / libvips）；
 *   3. 宿主 SDK 能启动应用，并在 /lesson-app/<lessonId>/ 前缀下响应；
 *   4. 健康检查按宿主协议返回 200，且无令牌时返回 403。
 *
 * 用 Node 的 child_process 直接传 env（不经 shell）：Git Bash 会把 `/api/health`
 * 这类值当成路径改写成 `D:/.../api/health`，导致探针永远命中不了。
 *
 * 运行：pnpm run verify:rdfz（需先 pnpm build）
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'build/server/dist')
const sandbox = path.join(root, '.qa/rdfz')
const lessonId = 'localcheck'
const token = 'local-verify-token'
const port = 8700 + Math.floor(Math.random() * 200)

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) {
    pass++
    console.log('  ✓', name)
  } else {
    fail++
    console.log('  ✗', name, detail)
  }
}

if (!fs.existsSync(path.join(dist, 'index.js'))) {
  console.error('缺少发布产物：请先执行 pnpm build')
  process.exit(1)
}

console.log('== 1. 发布目录结构 ==')
for (const [label, file] of [
  ['服务入口 index.js', path.join(dist, 'index.js')],
  ['入口 package.json', path.join(dist, 'package.json')],
  ['宿主 SDK rdfz-runtime/server.cjs', path.join(dist, 'rdfz-runtime/server.cjs')],
  ['随包题库 assets/bank/questions.json', path.join(dist, 'assets/bank/questions.json')],
  ['API 独立入口 api-server.js', path.join(dist, 'api-server.js')],
  ['依赖 fastify', path.join(dist, 'node_modules/fastify/package.json')],
  ['依赖 sharp', path.join(dist, 'node_modules/sharp/package.json')],
  ['依赖 katex', path.join(dist, 'node_modules/katex/package.json')],
]) {
  check(label, fs.existsSync(file), file)
}

console.log('\n== 2. 原生依赖加载 ==')
try {
  const { createRequire } = await import('node:module')
  const requireFromDist = createRequire(path.join(dist, 'index.js'))
  const sharp = requireFromDist('sharp')
  check('sharp 可加载', Boolean(sharp.versions?.vips), JSON.stringify(sharp.versions ?? {}))
  check('libvips 版本可读', Boolean(sharp.versions?.vips), sharp.versions?.vips ?? '')
  const sdk = requireFromDist(path.join(dist, 'rdfz-runtime/server.cjs'))
  check('SDK 导出 startLessonApplication', typeof sdk.startLessonApplication === 'function', typeof sdk.startLessonApplication)
} catch (error) {
  check('原生依赖加载', false, error instanceof Error ? error.message : String(error))
}

console.log('\n== 3. 启动应用并探活 ==')
fs.rmSync(sandbox, { recursive: true, force: true })
fs.mkdirSync(path.join(sandbox, 'opus'), { recursive: true })
fs.mkdirSync(path.join(sandbox, 'school'), { recursive: true })

const child = spawn(process.execPath, ['index.js'], {
  cwd: dist,
  env: {
    ...process.env,
    PORT: String(port),
    RDFZ_LESSON_ID: lessonId,
    RDFZ_APPLICATION_TOKEN: token,
    RDFZ_OPUS_ROOT: path.join(sandbox, 'opus'),
    RDFZ_SCHOOL_DATA_ROOT: path.join(sandbox, 'school'),
    RDFZ_APPLICATION_HEALTH_PATH: '/api/health',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let childLog = ''
child.stdout?.on('data', chunk => { childLog += String(chunk) })
child.stderr?.on('data', chunk => { childLog += String(chunk) })

const base = `http://127.0.0.1:${port}/lesson-app/${lessonId}`
async function waitReady(timeoutMs = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${base}/api/health`, { headers: { 'x-rdfz-application-token': token } })
      if (res.status) return res.status
    } catch { /* 还没监听 */ }
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  return 0
}

try {
  const status = await waitReady()
  check('应用在宿主端口启动', status !== 0, `status=${status}`)
  const health = await fetch(`${base}/api/health`, { headers: { 'x-rdfz-application-token': token } })
  const body = await health.text()
  check('健康检查 200', health.status === 200, String(health.status))
  check('健康检查返回 ok', body.includes('"ok":true'), body.slice(0, 120))
  const denied = await fetch(`${base}/api/health`)
  check('缺少宿主令牌返回 403', denied.status === 403, String(denied.status))
  const prefixed = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { 'x-rdfz-application-token': token } })
  check('前缀外的路径不暴露', prefixed.status === 404, String(prefixed.status))
} finally {
  child.kill()
  await new Promise(resolve => setTimeout(resolve, 300))
}

fs.rmSync(sandbox, { recursive: true, force: true })
if (fail && childLog) console.log('\n--- 应用输出 ---\n' + childLog.split('\n').slice(-15).join('\n'))
console.log(`\n${fail === 0 ? '接入验证通过' : '接入验证失败'}：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
