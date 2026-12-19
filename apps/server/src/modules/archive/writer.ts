import fs from 'node:fs'
import path from 'node:path'
import { env } from '../../env'
import { logger } from '../../lib/logger'
import { newId, nowIso } from '../../lib/util'
import { localDataRoot } from '../../local-auth'
import { defaultBlobStore } from './blob-store'
import { archiveDir, archiveRoot } from './paths'
import { atomicWriteFile, dateParts, gzipBuffer, ownerHash, safeJoin, sha256Hex } from './util'

export interface ArchiveFileRef {
  path: string
  bytes: number
  sha256: string
  kind: string
  owner_id?: string
  count?: number
}

export interface ArchiveManifest {
  schema_version: 1
  generated_at: string
  lesson_id: string | null
  files: ArchiveFileRef[]
  [key: string]: unknown
}

export interface WriteAsrInput {
  ownerId: string
  audio: Buffer
  mime: string
  filename?: string
  text: string
  model: string
  provider?: string
  latencyMs?: number
  source: 'api' | 'feynman' | 'v1'
  roundId?: string | null
  sessionId?: string | null
  requestId?: string | null
  storeBlob?: boolean
}

export interface AsrArchiveRecord {
  utterance_id: string
  owner_id: string
  blob_key: string | null
  sha256: string
  bytes: number
  mime: string
  filename: string
  text: string
  model: string
  provider: string | null
  latency_ms: number | null
  source: string
  round_id: string | null
  session_id: string | null
  request_id: string | null
  created_at: string
  archived_at: string
}

export interface ApiAuditEvent {
  request_id: string
  at?: string
  key_id: string
  key_prefix: string
  owner_id: string
  route: string
  alias?: string
  role?: string
  provider?: string
  model?: string
  status: 'ok' | 'error'
  error_code?: string
  latency_ms?: number
  tokens_in?: number
  tokens_out?: number
  total_tokens?: number
  stream?: boolean
  estimated?: boolean
  [key: string]: unknown
}

function relativeToArchive(file: string): string {
  return path.relative(archiveRoot(), file).split(path.sep).join('/')
}

function appendJsonl(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(value) + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch (error) {
    logger.warn({ err: error, file }, 'archive append failed')
  }
}

/** 领域事件（账号、ASR、快照等）：只追加，不放转写原文等大字段 */
export function appendEvent(kind: string, payload: { owner_id?: string; [key: string]: unknown } = {}): void {
  if (!env.archiveMode) return
  try {
    const { ymd } = dateParts()
    const file = safeJoin(archiveDir('events'), `${ymd}.jsonl`)
    appendJsonl(file, { id: newId('evt'), kind, at: nowIso(), ...payload })
  } catch (error) {
    logger.warn({ err: error, kind }, 'archive event failed')
  }
}

/** 模型调用审计：按天追加到 audit/<ymd>.jsonl，配额统计也会回放它 */
export function appendAudit(entry: ApiAuditEvent): void {
  if (!env.archiveMode) return
  try {
    const { ymd } = dateParts()
    const file = safeJoin(archiveDir('audit'), `${ymd}.jsonl`)
    appendJsonl(file, { ...entry, at: entry.at ?? nowIso() })
  } catch (error) {
    logger.warn({ err: error }, 'archive audit failed')
  }
}

export function writeAccountSnapshot(): ArchiveFileRef | null {
  if (!env.archiveMode) return null
  const source = path.join(localDataRoot(), 'accounts.json')
  if (!fs.existsSync(source)) return null
  const raw = fs.readFileSync(source, 'utf8')
  const parsed = JSON.parse(raw) as { accounts?: unknown[] }
  const count = Array.isArray(parsed.accounts) ? parsed.accounts.length : 0
  const gz = gzipBuffer(Buffer.from(raw, 'utf8'))
  const { ym, ts } = dateParts()
  const file = safeJoin(archiveDir('accounts'), ym, `accounts-${ts}.json.gz`)
  try {
    atomicWriteFile(file, gz, 0o600)
    const sha256 = sha256Hex(gz)
    atomicWriteFile(`${file}.sha256`, `${sha256}\n`, 0o600)
    return { path: relativeToArchive(file), bytes: gz.length, sha256, kind: 'accounts', count }
  } catch (error) {
    logger.warn({ err: error }, 'archive account snapshot failed')
    return null
  }
}

export function writeUserSnapshot(ownerId: string, dataRoot: string): ArchiveFileRef | null {
  if (!env.archiveMode) return null
  const source = path.join(dataRoot, 'db.json')
  if (!fs.existsSync(source)) return null
  const raw = fs.readFileSync(source, 'utf8')
  try {
    JSON.parse(raw)
  } catch {
    logger.warn({ owner: ownerHash(ownerId) }, 'archive user snapshot skipped: db.json corrupt')
    return null
  }
  const gz = gzipBuffer(Buffer.from(raw, 'utf8'))
  const { ts } = dateParts()
  const file = safeJoin(archiveDir('users'), ownerHash(ownerId), 'snapshots', `${ts}.db.json.gz`)
  try {
    atomicWriteFile(file, gz, 0o600)
    const sha256 = sha256Hex(gz)
    atomicWriteFile(`${file}.sha256`, `${sha256}\n`, 0o600)
    return { path: relativeToArchive(file), bytes: gz.length, sha256, kind: 'user_snapshot', owner_id: ownerId }
  } catch (error) {
    logger.warn({ err: error }, 'archive user snapshot failed')
    return null
  }
}

export function writeManifest(refs: ArchiveFileRef[], extra: Record<string, unknown> = {}): ArchiveManifest | null {
  if (!env.archiveMode) return null
  try {
    const { ymd } = dateParts()
    const file = safeJoin(archiveDir('manifests'), `${ymd}.json`)
    let files: ArchiveFileRef[] = []
    if (fs.existsSync(file)) {
      try {
        const old = JSON.parse(fs.readFileSync(file, 'utf8')) as { files?: ArchiveFileRef[] }
        if (Array.isArray(old.files)) files = old.files
      } catch { /* 损坏清单直接重建 */ }
    }
    const byPath = new Map(files.map((f) => [f.path, f]))
    for (const ref of refs) if (ref) byPath.set(ref.path, ref)
    const manifest: ArchiveManifest = {
      schema_version: 1,
      generated_at: nowIso(),
      lesson_id: process.env.RDFZ_LESSON_ID?.trim() || null,
      ...extra,
      files: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
    }
    atomicWriteFile(file, JSON.stringify(manifest, null, 2) + '\n', 0o600)
    return manifest
  } catch (error) {
    logger.warn({ err: error }, 'archive manifest failed')
    return null
  }
}

export function writeAsrUtterance(input: WriteAsrInput): AsrArchiveRecord | null {
  if (!env.archiveMode) return null
  try {
    const blob = input.storeBlob === false ? null : defaultBlobStore().put(input.audio)
    const sha256 = blob?.sha256 ?? sha256Hex(input.audio)
    const utterance_id = newId('asr')
    const createdAt = nowIso()
    const { ym } = dateParts()
    const record: AsrArchiveRecord = {
      utterance_id,
      owner_id: input.ownerId,
      blob_key: blob?.key ?? null,
      sha256,
      bytes: input.audio.length,
      mime: input.mime,
      filename: String(input.filename || 'audio.bin').slice(0, 120),
      text: input.text,
      model: input.model,
      provider: input.provider ?? null,
      latency_ms: input.latencyMs ?? null,
      source: input.source,
      round_id: input.roundId ?? null,
      session_id: input.sessionId ?? null,
      request_id: input.requestId ?? null,
      created_at: createdAt,
      archived_at: nowIso(),
    }
    const file = safeJoin(archiveDir('asr'), ym, `${utterance_id}.json`)
    atomicWriteFile(file, JSON.stringify(record, null, 2) + '\n', 0o600)
    appendEvent('asr.archived', {
      owner_id: input.ownerId,
      utterance_id,
      bytes: record.bytes,
      sha256: record.sha256,
      source: input.source,
      text_len: record.text.length,
    })
    return record
  } catch (error) {
    logger.warn({ err: error }, 'archive asr utterance failed')
    return null
  }
}

const UTTERANCE_ID_RE = /^asr_[a-z0-9]{8,32}$/

function walkJsonFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) walkJsonFiles(full, out)
    else if (name.endsWith('.json')) out.push(full)
  }
  return out
}

export function readAsrUtterance(utteranceId: string, ownerId?: string): AsrArchiveRecord | null {
  if (!UTTERANCE_ID_RE.test(utteranceId)) return null
  const root = archiveDir('asr')
  const months = fs.readdirSync(root).sort().reverse()
  for (const month of months) {
    const file = path.join(root, month, `${utteranceId}.json`)
    if (!fs.existsSync(file)) continue
    try {
      const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as AsrArchiveRecord
      if (ownerId && rec.owner_id !== ownerId) return null
      return rec
    } catch {
      return null
    }
  }
  return null
}

export function listAsrRecords(ownerId: string, opts: { limit?: number } = {}): AsrArchiveRecord[] {
  const root = archiveDir('asr')
  const out: AsrArchiveRecord[] = []
  for (const file of walkJsonFiles(root)) {
    try {
      const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as AsrArchiveRecord
      if (rec?.owner_id === ownerId) out.push(rec)
    } catch { /* 跳过损坏记录 */ }
  }
  return out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, Math.max(1, opts.limit ?? 100))
}

const MIME_TO_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
}

export function normalizeAudioMime(mime: string): string {
  return String(mime ?? '').split(';')[0].trim().toLowerCase()
}

export function asrExtForMime(mime: string): string {
  return MIME_TO_EXT[normalizeAudioMime(mime)] ?? 'bin'
}

/** 音频文件头魔数校验：不信任客户端声明的 MIME */
export function acceptsAsrAudio(mime: string, audio: Buffer): boolean {
  const m = normalizeAudioMime(mime)
  if (!MIME_TO_EXT[m] || !audio || audio.length < 12) return false
  const head = audio.subarray(0, 12)
  const ascii = (start: number, end: number) => head.subarray(start, end).toString('latin1')
  if (m === 'audio/webm') return audio[0] === 0x1a && audio[1] === 0x45 && audio[2] === 0xdf && audio[3] === 0xa3
  if (m === 'audio/ogg') return ascii(0, 4) === 'OggS'
  if (m === 'audio/wav' || m === 'audio/x-wav') return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE'
  if (m === 'audio/mpeg') {
    return ascii(0, 3) === 'ID3' || (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0)
  }
  if (m === 'audio/mp4') return ascii(4, 8) === 'ftyp'
  return false
}
