import { ApiError } from './lib/errors'
import { logger } from './lib/logger'
import { newId, nowIso } from './lib/util'
import { repo } from './store/db'
import { currentRequest } from './host'
import type { TaskState } from './types'

export interface TaskCtx { task_id: string; setStage: (stage: string, progress: number) => void }
function toErrorPayload(error: unknown): NonNullable<TaskState['error']> {
  if (error instanceof ApiError) return { code: error.code, message: error.message, hint: error.hint }
  return { code: 'INTERNAL', message: '处理失败，请重试' }
}
export async function startTask(kind: TaskState['kind'], ownerId: string, work: (ctx: TaskCtx) => Promise<void>): Promise<TaskState> {
  const signal = currentRequest().request.signal
  signal.throwIfAborted()
  const task: TaskState = { task_id: newId('task'), kind, owner_id: ownerId, status: 'queued', stage: '排队中', progress: 0,
    error: null, created_at: nowIso(), updated_at: nowIso(), usage: { calls: [], total_ms: 0 } }
  repo.upsertTask(task)
  const started = Date.now()
  const ctx: TaskCtx = {
    task_id: task.task_id,
    setStage(stage, progress) {
      signal.throwIfAborted()
      task.stage = stage
      task.progress = Math.max(task.progress, Math.min(99, progress))
      task.updated_at = nowIso()
      repo.upsertTaskProgress(task)
    },
  }
  try {
    task.status = 'running'; task.stage = '开始处理'; task.progress = 5
    repo.upsertTaskProgress(task)
    await work(ctx)
    signal.throwIfAborted()
    task.status = 'succeeded'; task.stage = '完成'; task.progress = 100
  } catch (error) {
    task.status = 'failed'; task.stage = '失败'; task.error = toErrorPayload(error)
    logger.warn({ task_id: task.task_id, kind, code: task.error.code }, 'task failed')
  } finally {
    task.usage.total_ms = Date.now() - started
    task.updated_at = nowIso()
    repo.upsertTask(task)
    await repo.settle()
  }
  return task
}
export function publicTask(task: TaskState) {
  return { task_id: task.task_id, kind: task.kind, status: task.status, stage: task.stage, progress: task.progress,
    error: task.error, created_at: task.created_at, updated_at: task.updated_at, usage: task.usage }
}
