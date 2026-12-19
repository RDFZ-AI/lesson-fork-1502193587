/**
 * 运行模式开关验收（AUTH_MODE / MODEL_MODE）：
 * 父进程为每种模式起独立子进程（隔离 env 与模块缓存），验证 PR #2 的平台行为可用开关吸收、
 * 默认模式与直连/回退行为不回归。
 *
 * 运行：pnpm run test:modes
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const isChild = process.argv.includes('--child')
const CASE_NAME = process.env.MODE_CASE ?? ''

function blankKeys(): Record<string, string> {
  return {
    SILICONFLOW_KEY_ASR: '',
    SILICONFLOW_KEY_OCR: '',
    SILICONFLOW_KEY_DEEPSEEK: '',
    ZHIPU_KEY_GLM: '',
  }
}

async function runChild() {
  const base = path.resolve(process.cwd(), '.qa', 'mode-switch', CASE_NAME)
  fs.rmSync(base, { recursive: true, force: true })
  fs.mkdirSync(path.join(base, 'local'), { recursive: true })
  let pass = 0
  let fail = 0
  const check = (name: string, ok: boolean, detail = '') => {
    if (ok) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) }
  }
  const anonInput = () => ({
    request: new Request('http://localhost/'),
    context: { student: null, teacher: null },
    pathSegments: ['api'],
    runtimeServices: { chatCompletion: async () => ({ content: '' }) },
  })
  const hostInput = (dataRoot: string, studentId: string, chatCompletion?: (input: any) => Promise<{ content: string }>) => ({
    request: new Request('http://localhost/'),
    context: {
      student: { kind: 'student', studentId, name: '模式测试学生', schoolId: 'school1' },
      teacher: null,
      dataScope: { dataRoot, mode: 'shared', schoolId: 'school1' },
    },
    pathSegments: ['api'],
    runtimeServices: { chatCompletion: chatCompletion ?? (async () => ({ content: '' })) },
  })

  if (CASE_NAME === 'default_mode') {
    const { env } = await import('../apps/server/src/env')
    const { buildApp } = await import('../apps/server/src/app')
    const { lessonRequests } = await import('../apps/server/src/host')
    check('默认 AUTH_MODE=local+platform', env.authMode === 'local+platform', env.authMode)
    check('默认 MODEL_MODE=auto（DIRECT_MODELS 未关闭）', env.modelMode === 'auto', env.modelMode)
    const app = await buildApp({ logger: false })
    const res = await lessonRequests.run(anonInput() as never, async () => {
      await Promise.resolve()
      return app.inject({
        method: 'POST',
        url: '/api/auth/first-login',
        payload: Buffer.from(JSON.stringify({ account: 'mode_user', password: 'pass1234' })),
        headers: { 'content-type': 'application/json' },
      })
    })
    const data = JSON.parse(res.body)
    check('默认模式本地账号首次登录 200', res.statusCode === 200 && typeof data.access_token === 'string', res.body.slice(0, 120))
    await app.close()
  } else if (CASE_NAME === 'platform_auth') {
    const { env } = await import('../apps/server/src/env')
    check('env.authMode=platform', env.authMode === 'platform', env.authMode)
    const { buildApp } = await import('../apps/server/src/app')
    const { lessonRequests } = await import('../apps/server/src/host')
    const { withRepository } = await import('../apps/server/src/store/db')
    const app = await buildApp({ logger: false })
    const post = (url: string, body: unknown) =>
      lessonRequests.run(anonInput() as never, async () => {
        await Promise.resolve()
        return app.inject({
          method: 'POST',
          url,
          payload: Buffer.from(JSON.stringify(body)),
          headers: { 'content-type': 'application/json' },
        })
      })
    const fl = await post('/api/auth/first-login', { account: 'abc', password: 'pass1234' })
    check('首次登录返回 410 HOST_IDENTITY_REQUIRED', fl.statusCode === 410 && JSON.parse(fl.body).error?.code === 'HOST_IDENTITY_REQUIRED', fl.body.slice(0, 160))
    const ck = await post('/api/auth/account/check', { account: 'abc' })
    check('账号检测返回 410 HOST_IDENTITY_REQUIRED', ck.statusCode === 410 && JSON.parse(ck.body).error?.code === 'HOST_IDENTITY_REQUIRED', ck.body.slice(0, 160))
    const me = await lessonRequests.run(anonInput() as never, async () => {
      await Promise.resolve()
      return app.inject({ method: 'GET', url: '/api/auth/me' })
    })
    const meBody = JSON.parse(me.body)
    check('匿名 /api/auth/me 返回空身份', me.statusCode === 200 && meBody.user === null && meBody.auth === null, me.body.slice(0, 120))

    const dataRoot = path.join(base, 'host-data')
    fs.mkdirSync(dataRoot, { recursive: true })
    const rec = await lessonRequests.run(hostInput(dataRoot, 's101') as never, async () => {
      await Promise.resolve()
      return withRepository(dataRoot, async () => {
        await Promise.resolve()
        return app.inject({ method: 'GET', url: '/api/records' })
      })
    })
    check('宿主学生上下文可访问业务接口 /api/records 200', rec.statusCode === 200 && JSON.parse(rec.body).total === 0, rec.body.slice(0, 160))
    await app.close()
  } else if (CASE_NAME === 'platform_model') {
    const { env } = await import('../apps/server/src/env')
    const { gatewayMode } = await import('../apps/server/src/gateway/index')
    const { asrConfigured, targetsForRole } = await import('../apps/server/src/model-providers')
    check('env.modelMode=platform', env.modelMode === 'platform', env.modelMode)
    const gm = gatewayMode()
    check('gatewayMode.models.ocr=platform-selected 且 provider 为宿主模型服务', gm.models.ocr === 'platform-selected' && gm.provider === '宿主模型服务', JSON.stringify(gm))
    check('asrConfigured=false 且无直连目标', asrConfigured() === false && targetsForRole('ocr').length === 0 && targetsForRole('asr').length === 0)
    const { buildApp } = await import('../apps/server/src/app')
    const { lessonRequests } = await import('../apps/server/src/host')
    const app = await buildApp({ logger: false })
    const dataRoot = path.join(base, 'host-data')
    fs.mkdirSync(dataRoot, { recursive: true })
    const res = await lessonRequests.run(hostInput(dataRoot, 's102') as never, async () => {
      await Promise.resolve()
      return app.inject({ method: 'POST', url: '/api/asr' })
    })
    check('/api/asr 返回 503 ASR_UNAVAILABLE', res.statusCode === 503 && JSON.parse(res.body).error?.code === 'ASR_UNAVAILABLE', res.body.slice(0, 160))
    await app.close()
  } else if (CASE_NAME === 'direct_model') {
    const http = await import('node:http')
    let seenAuth = ''
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        seenAuth = String(req.headers.authorization ?? '')
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ choices: [{ message: { content: 'direct-ok' } }], usage: { total_tokens: 3 } }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    process.env.SILICONFLOW_BASE_URL = `http://127.0.0.1:${port}/v1`
    process.env.ZHIPU_BASE_URL = `http://127.0.0.1:${port}/api/paas/v4`
    const { env } = await import('../apps/server/src/env')
    const { providerFor, modelForRole, completeForRole, targetsForRole } = await import('../apps/server/src/model-providers')
    check('env.modelMode=direct 且 ocr 主目标为 PaddleOCR-VL-1.5', env.modelMode === 'direct' && providerFor('ocr')?.model === 'PaddlePaddle/PaddleOCR-VL-1.5', JSON.stringify(providerFor('ocr')))
    check('vision 主目标为 glm-5.3-flash', modelForRole('vision') === 'glm-5.3-flash', modelForRole('vision'))
    check('ocr 目标链含主目标与兜底', targetsForRole('ocr').length >= 2 && targetsForRole('ocr')[0].model === 'PaddlePaddle/PaddleOCR-VL-1.5', targetsForRole('ocr').map((t) => t.model).join(','))
    const text = await completeForRole('reason', [{ role: 'user', content: 'hi' }], 20, 5000, { allowPlatformFallback: false })
    check('无宿主上下文时直连调用成功且携带服务端密钥', text === 'direct-ok' && seenAuth === 'Bearer qa-fake-mode-chat', `${text} / ${seenAuth}`)
    await new Promise<void>((resolve) => server.close(() => resolve()))
  } else if (CASE_NAME === 'auto_fallback') {
    const { env } = await import('../apps/server/src/env')
    const { completeForRole, targetsForRole } = await import('../apps/server/src/model-providers')
    const { lessonRequests } = await import('../apps/server/src/host')
    check('env.modelMode=auto 且无直连目标', env.modelMode === 'auto' && targetsForRole('reason').length === 0, `${env.modelMode} / ${targetsForRole('reason').length}`)
    const dataRoot = path.join(base, 'data')
    fs.mkdirSync(dataRoot, { recursive: true })
    let platformCalls = 0
    const ctx = hostInput(dataRoot, 's103', async () => { platformCalls++; return { content: 'platform-ok' } })
    const text = await lessonRequests.run(ctx as never, () => completeForRole('reason', [{ role: 'user', content: 'hi' }], 20, 5000))
    check('auto 模式在课件上下文回退平台模型', text === 'platform-ok' && platformCalls === 1, `${text} calls=${platformCalls}`)
    let err: any = null
    try {
      await lessonRequests.run(ctx as never, () => completeForRole('reason', [{ role: 'user', content: 'hi' }], 20, 5000, { allowPlatformFallback: false }))
    } catch (e) { err = e }
    check('禁止平台回退（/v1 语义）时返回 503 MODEL_NOT_CONFIGURED', err?.status === 503 && err?.code === 'MODEL_NOT_CONFIGURED', `${err?.status} ${err?.code}`)
  } else {
    console.error('未知子用例：', CASE_NAME)
    process.exitCode = 1
    return
  }

  console.log(`[${CASE_NAME}] 通过 ${pass}，失败 ${fail}`)
  if (fail) process.exitCode = 1
}

async function runParent() {
  const root = process.cwd()
  const tsxCli = path.resolve(root, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  const script = path.resolve(root, 'scripts', 'qa-mode-switch.ts')
  const cases: { name: string; env: Record<string, string> }[] = [
    { name: 'default_mode', env: { AUTH_MODE: '', MODEL_MODE: '', DIRECT_MODELS: '1', ...blankKeys() } },
    { name: 'platform_auth', env: { AUTH_MODE: 'platform', MODEL_MODE: 'platform', ...blankKeys() } },
    { name: 'platform_model', env: { AUTH_MODE: 'platform', MODEL_MODE: 'platform', ...blankKeys() } },
    {
      name: 'direct_model',
      env: {
        AUTH_MODE: 'local+platform', MODEL_MODE: 'direct',
        SILICONFLOW_KEY_DEEPSEEK: 'qa-fake-mode-chat',
        SILICONFLOW_KEY_OCR: 'qa-fake-mode-ocr',
        SILICONFLOW_KEY_ASR: 'qa-fake-mode-asr',
        ZHIPU_KEY_GLM: 'qa-fake-mode-glm',
      },
    },
    { name: 'auto_fallback', env: { AUTH_MODE: 'local+platform', MODEL_MODE: 'auto', ...blankKeys() } },
  ]
  let passed = 0
  let failed = 0
  for (const c of cases) {
    const output = await new Promise<{ code: number; text: string }>((resolve) => {
      const child = spawn(process.execPath, [tsxCli, script, '--child'], {
        cwd: root,
        env: {
          ...process.env,
          ...c.env,
          MODE_CASE: c.name,
          LOG_LEVEL: 'silent',
          LOCAL_DATA_ROOT: path.join(root, '.qa', 'mode-switch', c.name, 'local'),
          ARCHIVE_ROOT: path.join(root, '.qa', 'mode-switch', c.name, 'archive'),
          AUTH_SECRET: 'qa-mode-secret',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let text = ''
      child.stdout?.on('data', (d) => { text += String(d) })
      child.stderr?.on('data', (d) => { text += String(d) })
      child.on('close', (code) => resolve({ code: code ?? 1, text }))
    })
    console.log(`\n== ${c.name} ==`)
    console.log(output.text.split('\n').filter((l) => l.trim() && !l.startsWith('> ')).join('\n').trimEnd())
    if (output.code === 0) passed++
    else failed++
  }
  try { fs.rmSync(path.join(root, '.qa', 'mode-switch'), { recursive: true, force: true }) } catch { /* ignore */ }
  console.log(`\n模式用例：通过 ${passed}，失败 ${failed}`)
  if (failed) process.exit(1)
}

if (isChild) await runChild()
else await runParent()
