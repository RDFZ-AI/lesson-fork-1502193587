import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { currentDataRoot } from './host'

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 本地/自托管：从仓库根或当前工作目录加载 .env（真实环境变量优先，不覆盖）。
for (const file of [path.join(APP_ROOT, '.env'), path.join(process.cwd(), '.env')]) {
  if (fs.existsSync(file)) {
    dotenv.config({ path: file, override: false })
    break
  }
}
function envStr(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim()
}
function envSec(name: string, fallback: number): number {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}
/** 兼容旧开关：MODEL_MODE 优先；DIRECT_MODELS=0 等价 MODEL_MODE=platform */
function resolveModelMode(): 'auto' | 'direct' | 'platform' {
  const raw = envStr('MODEL_MODE')
  if (raw === 'auto' || raw === 'direct' || raw === 'platform') return raw
  return envStr('DIRECT_MODELS', '1') === '0' ? 'platform' : 'auto'
}
/** 归档默认目录：有学校数据根时放学校数据卷下，否则 data/archive */
function defaultArchiveRoot(): string {
  const schoolRoot = envStr('RDFZ_SCHOOL_DATA_ROOT')
  if (schoolRoot) {
    const lessonId = (envStr('RDFZ_LESSON_ID') || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')
    return path.resolve(schoolRoot, 'lesson-archive', lessonId)
  }
  return path.join(APP_ROOT, 'data', 'archive')
}
const modelMode = resolveModelMode()
export const PUBLIC_SAMPLE_DIR = path.resolve('public', 'samples')
// 题库位置：发布包内自带一份（build 时复制到入口目录），源码态用仓库根 assets/bank。
// 这样宿主只复制 build/server/dist 就能加载题库，不再依赖工作目录或外置文件。
const packagedBank = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'bank', 'questions.json')
const repoBank = path.join(APP_ROOT, 'assets', 'bank', 'questions.json')
const defaultBank = fs.existsSync(packagedBank) ? packagedBank : repoBank
export const env = {
  llmTimeoutSec: envSec('LLM_TIMEOUT_SEC', 120),
  // PaddleOCR-VL 单次请求常见 30–70s，超时过短会误判失败
  ocrTimeoutSec: envSec('OCR_TIMEOUT_SEC', 150),
  visionTimeoutSec: envSec('VISION_TIMEOUT_SEC', 150),
  /** 直连模型总开关：等价于 modelMode !== 'platform'（保留给旧代码引用） */
  directModels: modelMode !== 'platform',
  /** 模型模式：auto（有直连走直连，否则/失败回退平台）| direct（只走直连）| platform（只走平台模型） */
  modelMode,
  /** 身份模式：local+platform（默认，保留本地账号）| platform（仅 rdfz.ai 学生身份） */
  authMode: (envStr('AUTH_MODE') === 'platform' ? 'platform' : 'local+platform') as 'platform' | 'local+platform',
  /** 数据存档 */
  archiveMode: envStr('ARCHIVE_MODE', '1') !== '0',
  archiveRoot: path.resolve(APP_ROOT, envStr('ARCHIVE_ROOT') || defaultArchiveRoot()),
  asrArchive: envStr('ASR_ARCHIVE', '1') !== '0',
  asrKeepDays: Math.max(0, Number(envStr('ASR_ARCHIVE_KEEP_DAYS', '180')) || 0), // 0 = 永久
  /** 外部模型 API 独立入口 */
  apiHost: envStr('API_HOST', '127.0.0.1'),
  apiPort: envSec('API_PORT', 8788),
  /** API Key 哈希 pepper；留空时用 authSecretValue() 兜底 */
  apiKeyPepper: envStr('API_KEY_PEPPER'),
  /** 模型网关策略 */
  gatewayHealthCacheMs: envSec('GATEWAY_HEALTH_CACHE_MS', 60000),
  gatewayMaxRetries: Math.max(0, Number(envStr('GATEWAY_MAX_RETRIES', '1')) || 0),
  gatewayBreakerThreshold: envSec('GATEWAY_BREAKER_THRESHOLD', 5),
  gatewayBreakerCooldownMs: envSec('GATEWAY_BREAKER_COOLDOWN_MS', 30000),
  /** 本地账号令牌签名密钥；留空时使用 <LOCAL_DATA_ROOT>/auth-secret 落盘随机串 */
  authSecret: envStr('AUTH_SECRET') || envStr('JWT_SECRET'),
  siliconflow: {
    baseUrl: envStr('SILICONFLOW_BASE_URL', 'https://api.siliconflow.cn/v1'),
    keyAsr: envStr('SILICONFLOW_KEY_ASR'),
    keyOcr: envStr('SILICONFLOW_KEY_OCR'),
    keyDeepseek: envStr('SILICONFLOW_KEY_DEEPSEEK'),
    modelOcr: envStr('MODEL_OCR', 'PaddlePaddle/PaddleOCR-VL-1.5'),
    modelOcrFallback: envStr('MODEL_OCR_FALLBACK', envStr('MODEL_DEEPSEEK', 'deepseek-ai/DeepSeek-V4.1-Flash')),
    modelDeepseek: envStr('MODEL_DEEPSEEK', 'deepseek-ai/DeepSeek-V4.1-Flash'),
    modelFeynman: envStr('MODEL_FEYNMAN', envStr('MODEL_DEEPSEEK', 'deepseek-ai/DeepSeek-V4.1-Flash')),
    modelAsr: envStr('MODEL_ASR', 'XingChenAGI/XingChenASR-V3.2-Ultra'),
  },
  zhipu: {
    baseUrl: envStr('ZHIPU_BASE_URL', 'https://open.bigmodel.cn/api/paas/v4'),
    keyGlm: envStr('ZHIPU_KEY_GLM'),
    modelGlm: envStr('MODEL_GLM', 'glm-5.3-flash'),
  },
  /** 手写识别视觉通道：zhipu（GLM，默认）| siliconflow（DeepSeek 多模态） */
  visionProvider: (envStr('VISION_PROVIDER', 'zhipu') === 'siliconflow' ? 'siliconflow' : 'zhipu') as 'zhipu' | 'siliconflow',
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
/** 语音原文件目录：按数据作用域隔离（<dataRoot>/audio），转写记录里保存相对文件名 */
export function getAudioDir(): string {
  const dir = path.join(currentDataRoot(), 'audio')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
