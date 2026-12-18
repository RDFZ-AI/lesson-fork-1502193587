/** V4 UI 冒烟：登录 → 台账 → 费曼两轮 → 截图与横向溢出检查 */

// 宿主模式下无自建登录（/api/auth/login → 410），本用例前提不存在，自动跳过
const { skipInHostMode } = await import('./lib/host-mode')
if (await skipInHostMode('qa-v4.ts')) process.exit(0)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(here, '../shots')
fs.mkdirSync(OUT, { recursive: true })
const BASE = process.env.BASE ?? 'http://127.0.0.1:8790'
const BROWSER =
  process.env.BROWSER_PATH ||
  [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].find((p) => fs.existsSync(p)) ||
  ''
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
let failed = 0
const check = (n: string, c: boolean, e = '') => {
  console.log(c ? `  ✓ ${n}` : `  ✗ ${n} ${e}`)
  if (!c) failed++
}

async function clickText(page: any, t: string) {
  return page.evaluate((s: string) => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').replace(/\s+/g, '').includes(s))
    if (!b) return false
    ;(b as HTMLButtonElement).click()
    return true
  }, t)
}

async function run(w: number, h: number, tag: string) {
  const browser = await puppeteer.launch({
    executablePath: BROWSER,
    headless: true,
    args: ['--no-first-run', '--disable-gpu', '--hide-scrollbars', `--window-size=${w},${h}`],
    defaultViewport: { width: w, height: h, isMobile: w < 768, hasTouch: w < 768 },
  })
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => r.status() === 404 && errors.push(`404 ${r.url()}`))

  await page.goto(BASE, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.auth-card', { timeout: 15000 })
  await clickText(page, '用演示账号体验')
  await page.waitForSelector('.stepper', { timeout: 20000 })

  await clickText(page, '台账')
  await page.waitForSelector('.ledger-row', { timeout: 15000 })
  const sw = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  check(`${tag} 台账无横向溢出`, sw <= 1, `${sw}px`)
  await page.screenshot({ path: path.join(OUT, `${tag}-ledger.png`) })

  const opened = await clickText(page, '讲给同学听')
  if (!opened) await clickText(page, '继续检验')
  await page.waitForSelector('.bubble-student', { timeout: 20000 })
  check(`${tag} 费曼第 1 轮出现`, true)
  await page.screenshot({ path: path.join(OUT, `${tag}-feynman-q1.png`) })

  const answer = async (text: string) => {
    const ta = await page.$('.answer-box textarea')
    if (!ta) return false
    await ta.type(text)
    await clickText(page, '发送讲解')
    await page.waitForFunction(() => !document.querySelector('.answer-box textarea'), { timeout: 30000 }).catch(() => undefined)
    return true
  }

  await answer('因为底数2比1大，指数越大这个幂就越大；0.3比0.5小，所以2的0.3次方小于2的0.5次方，a小于b。')
  await wait(800)
  await page.screenshot({ path: path.join(OUT, `${tag}-feynman-a1.png`) })
  const round2 = await page.$('.bubble-student')
  if (round2) {
    await answer('底数大于1时函数递增，指数越大结果越大；这里0.3<0.5，所以2^{0.3}<2^{0.5}，即a<b。')
    await wait(800)
    await page.screenshot({ path: path.join(OUT, `${tag}-feynman-done.png`) })
  }
  check(`${tag} 两轮无前端报错`, errors.length === 0, errors.slice(0, 3).join(' | '))
  await browser.close()
}

;(async () => {
  if (!BROWSER) {
    console.error('未找到浏览器')
    process.exit(1)
  }
  await run(1440, 1000, 'desktop')
  await run(375, 812, 'mobile')
  process.exit(failed ? 1 : 0)
})()
