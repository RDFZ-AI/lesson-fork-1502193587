/**
 * 登录入口兜底回归：验证「学生登录」在以下场景的行为。
 *
 *  1. missing-student-entry：平台 artifacts 的 studentEntry=null（当前线上故障）
 *     → 不再静默无反应，明确提示作者开启学生入口/学生身份；
 *  2. ready：studentEntry 非空
 *     → 正常向 iframe 派发 rdfz:lesson-identity，由平台弹身份选择框；
 *  3. not-embedded：脱离宿主独立打开
 *     → 提示从 rdfz.ai 课件页面进入。
 *
 * 前置：pnpm --filter @cuoti/web build
 * 运行：node scripts/qa-login-fallback.mjs
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.join(ROOT, 'apps/web/dist')
const LESSON_ID = 'l_test'
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json',
}
const META = {
  mode: { mode: 'live', provider: 'test', models: {} }, is_mock: false,
  error_labels: ['概念误用', '条件遗漏', '公式误用', '符号错误', '跳步', '计算失误', '审题偏差'],
  samples: [], bank: { math_questions: 0, exponential: 0, logarithm: 0 }, features: {},
}
const PARENT_HTML = `<!doctype html><html lang="zh-CN"><body style="margin:0">
<iframe id="lesson" data-lesson-id="${LESSON_ID}" src="/lesson-app/${LESSON_ID}/?v=test" style="width:100vw;height:100vh;border:0"></iframe>
<script>
  document.getElementById('lesson').addEventListener('rdfz:lesson-identity', async () => {
    window.__loginEvent = true
    await fetch('/__login')
    document.getElementById('lesson').contentWindow.postMessage({
      type: 'rdfz:lesson-identity-changed',
      student: { kind: 'student', studentId: 'st_1', name: '测试同学', schoolId: 'sch_1' },
    }, location.origin)
  })
</script>
</body></html>`

function findBrowser() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean)
  const found = candidates.find((p) => fs.existsSync(p))
  if (!found) throw new Error('未找到 Chrome/Edge，请设置 PUPPETEER_EXECUTABLE_PATH')
  return found
}

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) }
}

const distFiles = new Map()
function collect(dir, prefix = '') {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) collect(full, prefix + name + '/')
    else distFiles.set(prefix + name, full)
  }
}
collect(DIST)

let artifactMode = 'missing'
let signedIn = false
const USER = { user_id: 'platform:["student","sch_1","st_1"]', email: '', display_name: '测试同学' }
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const p = url.pathname
  if (p === '/__mode') {
    artifactMode = url.searchParams.get('m') || 'missing'
    signedIn = false
    res.writeHead(200).end('ok')
    return
  }
  if (p === '/__login') {
    signedIn = true
    res.writeHead(200).end('ok')
    return
  }
  if (p === `/lesson/l_test`) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PARENT_HTML)
    return
  }
  if (p === `/api/ensemble/lesson/${LESSON_ID}/artifacts`) {
    if (artifactMode === 'unknown') { res.writeHead(404).end('not found'); return }
    const studentEntry = artifactMode === 'ready'
      ? { classScope: [], guestEnabled: true, dataMode: 'shared' }
      : null
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      .end(JSON.stringify({ kind: 'application', src: `/lesson-app/${LESSON_ID}/`, studentEntry }))
    return
  }
  if (p === `/lesson-app/${LESSON_ID}/api/auth/me`) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      .end(JSON.stringify({ user: signedIn ? USER : null }))
    return
  }
  if (p === `/lesson-app/${LESSON_ID}/api/meta`) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(META))
    return
  }
  if (p === `/lesson-app/${LESSON_ID}/` || p === `/lesson-app/${LESSON_ID}/index.html`) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(fs.readFileSync(path.join(DIST, 'index.html')))
    return
  }
  // /lesson-app/<id>/assets/* 与根路径静态资源
  let rel = p.replace(`/lesson-app/${LESSON_ID}/`, '').replace(/^\/+/, '')
  if (!distFiles.has(rel) && p.startsWith('/')) rel = p.slice(1)
  const file = distFiles.get(rel)
  if (file) {
    res.writeHead(200, { 'content-type': MIME[path.extname(rel)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(fs.readFileSync(file))
    return
  }
  res.writeHead(404).end('not found')
})

const port = 8960 + Math.floor(Math.random() * 80)
await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${port}`
const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: 'new', args: ['--no-sandbox'] })

async function runScenario(mode, openUrl, clickLabel = '学生登录') {
  await fetch(`${base}/__mode?m=${mode}`)
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${base}${openUrl}`, { waitUntil: 'networkidle2', timeout: 60000 })
  let frame = null
  for (const f of page.frames()) {
    try {
      if (await f.evaluate(() => document.body.innerText.includes('使用 rdfz.ai 学生身份登录'))) { frame = f; break }
    } catch {}
  }
  if (!frame) throw new Error('未找到平台登录按钮所在 frame')
  const clicked = await frame.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('使用 rdfz.ai 学生身份登录'))
    if (!btn) return false
    btn.click()
    return true
  })
  if (!clicked) throw new Error('未找到平台登录按钮')
  await new Promise((r) => setTimeout(r, mode === 'ready' ? 1200 : 400))
  const afterFrame = page.frames().find((f) => f.url().includes(`/lesson-app/${LESSON_ID}`)) ?? frame
  const text = await afterFrame.evaluate(() => document.body.innerText).catch(() => '')
  const event = await page.evaluate(() => window.__loginEvent === true)
  await page.close()
  return { text, event, errors }
}

try {
  console.log('== 场景 1：平台未开启学生入口（studentEntry=null，复现线上故障） ==')
  const missing = await runScenario('missing', '/lesson/l_test')
  check('提示“尚未接入学生身份”而非静默无反应', missing.text.includes('尚未接入学生身份'), missing.text.slice(0, 260))
  check('提示中包含处理指引', missing.text.includes('工作台') && missing.text.includes('学生身份'), '')
  check('未向平台派发无效登录事件', !missing.event, String(missing.event))
  check('无页面异常', missing.errors.length === 0, missing.errors.join('; '))

  console.log('\n== 场景 2：平台已开启学生入口（studentEntry 非空） ==')
  const ready = await runScenario('ready', '/lesson/l_test')
  check('正常派发 rdfz:lesson-identity 到宿主 iframe', ready.event, String(ready.event))
  check('收到平台身份快照后自动进入拍题页并渲染', ready.text.includes('拍照录入') || ready.text.includes('从相册选择'), ready.text.slice(0, 200))
  check('不显示“未接入”告警', !ready.text.includes('尚未接入学生身份'), '')
  check('无页面异常', ready.errors.length === 0, ready.errors.join('; '))

  console.log('\n== 场景 3：未嵌入宿主直接打开 ==')
  const standalone = await runScenario('ready', `/lesson-app/${LESSON_ID}/`)
  check('提示从 rdfz.ai 课件页面进入', standalone.text.includes('未检测到 rdfz.ai 课件宿主页面'), standalone.text.slice(0, 260))
  check('无页面异常', standalone.errors.length === 0, standalone.errors.join('; '))

  console.log('\n== 场景 4：平台 artifacts 探测失败（网络/接口兼容） ==')
  const unknown = await runScenario('unknown', '/lesson/l_test')
  check('探测失败时保留原有派发行为（不误拦截）', unknown.event, String(unknown.event))
  check('无页面异常', unknown.errors.length === 0, unknown.errors.join('; '))
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
