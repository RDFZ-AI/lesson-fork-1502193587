import { api, type PdfRecordView } from './api'

/**
 * PDF 导出的小封装：把「生成 → 等状态 → 下载」三步收成一个 Promise，
 * 让三个入口（批改页 / 台账详情 / 台账合订）共用一份逻辑。
 */

export interface PdfOutcome {
  record: PdfRecordView
  /** true 表示宿主环境没有可用渲染器，给的是可打印 HTML */
  degraded: boolean
  filename: string
}

async function waitReady(record: PdfRecordView): Promise<PdfRecordView> {
  let current = record
  for (let i = 0; i < 12 && current.status === 'rendering'; i++) {
    await new Promise(resolve => setTimeout(resolve, 600))
    current = await api.pdfMeta(current.pdf_id)
  }
  return current
}

function nameOf(record: PdfRecordView, fallback: string): string {
  const suffix = record.status === 'ok' ? 'pdf' : 'html'
  return `${fallback}.${suffix}`
}

async function finish(record: PdfRecordView, label: string): Promise<PdfOutcome> {
  if (record.status === 'failed') {
    throw new Error(record.error || '归档生成失败，请重试')
  }
  const filename = nameOf(record, label)
  await api.pdfDownload(record.pdf_id, filename)
  return { record, degraded: record.status !== 'ok', filename }
}

/** 单题导出 */
export async function exportSinglePdf(taskId: string): Promise<PdfOutcome> {
  const ready = await waitReady(await api.pdfSingle(taskId))
  return finish(ready, `错题归档-${taskId.slice(-6)}`)
}

/** 勾选合订 */
export async function exportBundlePdf(taskIds: string[]): Promise<PdfOutcome> {
  const ready = await waitReady(await api.pdfBundle({ grade_task_ids: taskIds }))
  return finish(ready, `错题归档-${taskIds.length}题`)
}

/** 按当前筛选条件批量导出（不勾选时用） */
export async function exportFilteredPdf(filter: {
  labels?: string[]
  days?: number
  limit?: number
}): Promise<PdfOutcome> {
  const ready = await waitReady(await api.pdfBundle(filter))
  return finish(ready, `错题归档-${ready.scope_count}题`)
}
