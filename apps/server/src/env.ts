import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { currentDataRoot } from './host'

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const PUBLIC_SAMPLE_DIR = path.resolve('public', 'samples')
// 题库位置：发布包内自带一份（build 时复制到入口目录），源码态用仓库根 assets/bank。
// 这样宿主只复制 build/server/dist 就能加载题库，不再依赖工作目录或外置文件。
const packagedBank = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'bank', 'questions.json')
const repoBank = path.join(APP_ROOT, 'assets', 'bank', 'questions.json')
const defaultBank = fs.existsSync(packagedBank) ? packagedBank : repoBank
export const env = {
  llmTimeoutSec: 120,
  ocrTimeoutSec: 25,
  feynmanTemplateVersion: process.env.FEYNMAN_TEMPLATE_VERSION?.trim() || 'feynman-tpl-2.0.0',
  pdfTemplateVersion: 'tpl-1.0.0',
  pdfRenderVersion: 'pdf-render-1.0.0',
  /**
   * PDF 归档渲染配置（与独立站同名同义）。
   * chrome=用本机 Chrome/Edge 出真 PDF；html=只产可打印 HTML（降级）。
   */
  pdfRenderer: (process.env.PDF_RENDERER?.trim() === 'html' ? 'html' : 'chrome') as 'html' | 'chrome',
  /** 显式指定浏览器可执行文件；空则按 Edge/Chrome 常见路径探测 */
  pdfChromePath: process.env.PDF_CHROME_PATH?.trim() || '',
  pdfFontFamily: process.env.PDF_FONT_FAMILY?.trim() || '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif',
  pdfTimeoutSec: Number(process.env.PDF_TIMEOUT_SEC ?? 30) || 30,
  pdfMaxItems: Number(process.env.PDF_MAX_ITEMS ?? 50) || 50,
  pdfQuotaPerHour: Number(process.env.PDF_QUOTA_PER_HOUR ?? 10) || 10,
  pdfIncludeImages: (process.env.PDF_INCLUDE_IMAGES?.trim() ?? '1') !== '0',
  /**
   * 题库数据文件（公共资产，不按学生分作用域）。
   * 默认落在仓库内 `assets/bank/`，随代码一起分发，换机器不再退回 8 道演示题；
   * 部署时可用 BANK_FILE 指向任意绝对路径（备份/导入/作业日志仍写 data/bank/）。
   */
  bankFile: path.resolve(APP_ROOT, process.env.BANK_FILE?.trim() || defaultBank),
  /** 题库后台管理令牌；未配置时 /api/admin/bank/* 返回 503 */
  adminToken: process.env.ADMIN_TOKEN?.trim() || '',
  /** 应用挂载基址：题图 URL 前缀。宿主默认挂在 /v4，可用 BASE_PATH 覆盖 */
  basePath: process.env.BASE_PATH?.trim() || '/v4',
  /** 题库后台接口前缀 */
  adminApiPrefix: process.env.ADMIN_API_PREFIX?.trim() || '/api/admin',
  bankBackupDir: path.resolve(APP_ROOT, process.env.BANK_BACKUP_DIR?.trim() || path.join('data', 'bank', 'backups')),
  bankImportDir: path.resolve(APP_ROOT, process.env.BANK_IMPORT_DIR?.trim() || path.join('data', 'bank', 'inbox')),
  bankJobDir: path.resolve(APP_ROOT, process.env.BANK_JOB_DIR?.trim() || path.join('data', 'bank')),
  bankMaxImportMb: Number(process.env.MAX_IMPORT_MB ?? 50) || 50,
  bankMaxImportCount: Number(process.env.MAX_IMPORT_COUNT ?? 5000) || 5000,
  bankBackupKeep: Number(process.env.BACKUP_KEEP ?? 10) || 10,
}
export function ensureDirs(directory: string) {
  for (const name of ['', 'uploads', 'tasks', 'samples', 'pdf', 'audio', 'batches']) {
    fs.mkdirSync(path.join(directory, name), { recursive: true })
  }
}
export function getUploadDir(): string {
  return path.join(currentDataRoot(), 'uploads')
}
/**
 * PDF 产物目录：按学生数据作用域隔离（<dataRoot>/pdf），
 * 文件名 <pdf_id>.pdf（真渲染）或 <pdf_id>.html（降级）。
 */
export function getPdfDir(): string {
  const dir = path.join(currentDataRoot(), 'pdf')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
