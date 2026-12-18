import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { env, getPdfDir } from '../../env'
import { logger } from '../../lib/logger'
import { repo, type PdfRecordRec } from '../../store/db'
import { newId, nowIso } from '../../lib/util'
import { buildPdfModel, pdfDir, type PdfModel } from './model'
import { renderPdfHtml } from './template'

/**
 * PDF 渲染与落盘。
 *
 * 两个设计取舍（与《执行说明书》S1-3 的差异，已与独立站保持一致）：
 *  1. 渲染器用**动态 import** 的 puppeteer-core + 本机浏览器，不写进 apps/server 的 dependencies：
 *     宿主构建环境不一定装得上完整 Chromium；动态加载既不给安装包加体积，也不动 pnpm-lock；
 *  2. 找不到浏览器 / 超时 / 报错 → **降级产出可打印 HTML**（status=html_only），不抛 500。
 *     学生仍然能下载、能打印成 PDF，只是少了服务端排版。
 */

export interface RenderResult {
  buffer: Buffer
  status: 'ok' | 'html_only'
  error: string | null
}

/** 跨平台找浏览器：显式配置 > BROWSER_PATH > 常见安装位置（Windows / macOS） */
export function detectBrowserPath(): string | null {
  const configured = env.pdfChromePath || process.env.BROWSER_PATH || ''
  if (configured && fs.existsSync(configured)) return configured
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA ?? ''}/Google/Chrome/Application/chrome.exe`,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

export function countPages(buffer: Buffer): number | null {
  try {
    const text = buffer.toString('latin1')
    const pages = text.match(/\/Type\s*\/Page[^s]/g)
    return pages?.length ?? null
  } catch {
    return null
  }
}

/** 真实渲染：Chromium 打印为 PDF；失败返回降级结果 */
export async function renderPdfBuffer(html: string): Promise<RenderResult> {
  if (env.pdfRenderer === 'html') {
    return { buffer: Buffer.from(html, 'utf8'), status: 'html_only', error: '已配置 PDF_RENDERER=html' }
  }
  const executablePath = detectBrowserPath()
  if (!executablePath) {
    return { buffer: Buffer.from(html, 'utf8'), status: 'html_only', error: '未找到本机 Chrome/Edge' }
  }
  let browser: { close(): Promise<void> } | null = null
  try {
    const puppeteer = await import('puppeteer-core')
    const launched = await puppeteer.launch({
      executablePath,
      headless: true,
      args: ['--no-first-run', '--disable-gpu', '--disable-dev-shm-usage'],
    })
    browser = launched
    const page = await launched.newPage()
    page.setDefaultTimeout(env.pdfTimeoutSec * 1000)
    await page.setContent(html, { waitUntil: 'load' })
    const buffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: false,
      margin: { top: '14mm', right: '12mm', bottom: '14mm', left: '12mm' },
    })
    return { buffer: Buffer.from(buffer), status: 'ok', error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.warn({ err: message }, 'pdf render failed, degrade to printable html')
    return { buffer: Buffer.from(html, 'utf8'), status: 'html_only', error: message.slice(0, 200) }
  } finally {
    // 无论成功失败都必须关掉浏览器，否则多次点击会堆一堆 Chromium 进程
    await browser?.close().catch(() => undefined)
  }
}

/** 同一学生的生成请求串行化，避免并发拉起多个浏览器实例 */
const pending = new Map<string, Promise<PdfRecordRec>>()

/**
 * 内容指纹：用于「同一份内容不重复渲染」。
 * 必须剔除生成时间——否则每次调用都会因为 generatedAt 变化而算出新 hash，幂等失效。
 */
export function contentHashOf(model: PdfModel): string {
  const stable = { ...model, meta: { ...model.meta, generatedAt: '' } }
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex')
}

function writeAtomic(target: string, buffer: Buffer) {
  const tmp = `${target}.${crypto.randomUUID()}.tmp`
  fs.writeFileSync(tmp, buffer)
  fs.renameSync(tmp, target)
}

export interface GenerateInput {
  ownerId: string
  ownerName: string
  school: string
  taskIds: string[]
}

export async function generatePdf(input: GenerateInput): Promise<PdfRecordRec> {
  const previous = pending.get(input.ownerId)
  if (previous) await previous.catch(() => undefined)

  const run = doGenerate(input)
  pending.set(input.ownerId, run)
  try {
    return await run
  } finally {
    if (pending.get(input.ownerId) === run) pending.delete(input.ownerId)
  }
}

async function doGenerate(input: GenerateInput): Promise<PdfRecordRec> {
  const model = await buildPdfModel(input)
  const hash = contentHashOf(model)

  // 幂等：同一份内容（题集相同、数据未变）直接复用既有文件，不重复渲染
  const existing = repo.findPdfByHash(input.ownerId, hash)
  if (existing && (existing.status === 'ok' || existing.status === 'html_only')) {
    if (existing.url && fs.existsSync(path.join(getPdfDir(), path.basename(existing.url)))) return existing
  }

  const pdfId = newId('pdf')
  const dir = pdfDir()
  const html = renderPdfHtml(model)
  const rendered = await renderPdfBuffer(html)

  const ext = rendered.status === 'ok' ? 'pdf' : 'html'
  const filename = `${pdfId}.${ext}`
  writeAtomic(path.join(dir, filename), rendered.buffer)

  const rec: PdfRecordRec = {
    pdf_id: pdfId,
    owner_id: input.ownerId,
    kind: model.meta.kind,
    scope: input.taskIds,
    status: rendered.status,
    url: `/pdf/${filename}`,
    pages: rendered.status === 'ok' ? countPages(rendered.buffer) : null,
    bytes: rendered.buffer.length,
    content_hash: hash,
    template_version: env.pdfTemplateVersion,
    render_version: env.pdfRenderVersion,
    data_version: 1,
    generated_at: nowIso(),
    error: rendered.error,
  }
  repo.insertPdf(rec)
  return rec
}
