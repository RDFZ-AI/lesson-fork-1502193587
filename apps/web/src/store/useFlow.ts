import { useCallback, useRef, useState } from 'react'
import { api, ApiError, pollTask } from '../lib/api'
import { MAX_UPLOAD_BYTES } from '../lib/image'
import type { PreparedImage } from '../lib/image'
import type {
  BBox,
  ConfirmedSolution,
  DiffItem,
  EditLog,
  ErrorLabel,
  GradeResult,
  LocateResult,
  Meta,
  RecognizeResult,
  RemovedMark,
  TaskState,
} from '../lib/types'

export interface EditableStep {
  key: string
  idx: number
  text: string
  latex: string | null
  included: boolean
  bbox: BBox | null
  conf: number
  status: 'verified' | 'conflict' | 'unreadable'
  conflict: DiffItem | null
  resolvedChoice: 'ocr' | 'vision' | 'manual' | null
}

export type Phase = 'boot' | 'upload' | 'recognizing' | 'confirming' | 'grading' | 'graded' | 'reviewed'

export interface FlowError {
  title: string
  detail?: string
  hint?: string
}

interface UploadMeta {
  image_id: string
  image_uri: string
  width: number
  height: number
  bytes: number
  sha256: string
  phash: string | null
  mime: string
  dedup_hit: boolean
  duplicate_of: string | null
  sample_id: string | null
  sample_bound?: boolean
  /** 短时签名地址，<img> 用它拉原图（不用 access token） */
  image_src?: string
}

const EMPTY: FlowState = {
  phase: 'boot',
  meta: null,
  sessionError: null,
  prepared: null,
  sampleId: null,
  isExam: false,
  uploadPct: 0,
  uploading: false,
  uploadMeta: null,
  recognition: null,
  steps: [],
  removedMarks: [],
  task: null,
  confirm: null,
  locate: null,
  grade: null,
  error: null,
  edits: [],
  stageText: '',
  redoOf: null,
  reviewResult: null,
  pendingCrop: null,
}

export interface FlowState {
  phase: Phase
  meta: Meta | null
  sessionError: string | null
  prepared: PreparedImage | null
  sampleId: string | null
  isExam: boolean
  uploadPct: number
  uploading: boolean
  uploadMeta: UploadMeta | null
  recognition: RecognizeResult | null
  steps: EditableStep[]
  removedMarks: RemovedMark[]
  task: TaskState | null
  confirm: ConfirmedSolution | null
  locate: LocateResult | null
  grade: GradeResult | null
  error: FlowError | null
  edits: EditLog[]
  stageText: string
  /** 已选好但还没框选的原图；为空表示无待处理文件 */
  pendingCrop: { file: File; isExam: boolean } | null
  /** 复做模式：不为空时，确认后提交到 ⑤ 的分步判题，而不是再次首次批改 */
  redoOf: string | null
  reviewResult: any | null
}

let seq = 0
const nextKey = () => `s${++seq}`

export function useFlow() {
  const [state, setState] = useState<FlowState>(EMPTY)
  const preparedRef = useRef<PreparedImage | null>(null)
  const stepsRef = useRef<EditableStep[]>([])
  stepsRef.current = state.steps
  /** 流水线代次：取消 / 重置 / 重新提交都会 +1，旧请求回来后不再写入状态 */
  const runSeqRef = useRef(0)

  /** 审计日志里记录的是「识别时的步骤序号」，与界面位置解耦，重排后仍可追溯 */
  const idxOf = (key: string) => stepsRef.current.find((s) => s.key === key)?.idx ?? 0

  const patch = useCallback((p: Partial<FlowState>) => {
    setState((s) => ({ ...s, ...p }))
  }, [])

  const pushEdit = useCallback((e: Omit<EditLog, 'at'>) => {
    setState((s) => ({ ...s, edits: [...s.edits, { ...e, at: new Date().toISOString() }] }))
  }, [])

  const bootstrap = useCallback(async () => {
    try {
      const meta = await api.meta()
      setState((s) => ({ ...s, meta, phase: s.phase === 'boot' ? 'upload' : s.phase }))
    } catch (e) {
      const msg = e instanceof Error ? e.message : '无法连接服务端'
      setState((s) => ({ ...s, sessionError: msg, phase: 'upload' }))
    }
  }, [])

  const clearError = useCallback(() => patch({ error: null }), [patch])

  /* ------------------------------ 识别流水线 ------------------------------ */

  /** 读取识别结果并进入确认页；taskId 已成功完成 */
  const enterConfirm = useCallback(
    async (taskId: string, runSeq: number) => {
      const alive = () => runSeqRef.current === runSeq
      patch({ stageText: '正在整理确认清单' })
      try {
        const rec = await api.recognition(taskId)
        if (!alive()) return
        const steps: EditableStep[] = rec.channel_vision.steps.map((s) => ({
          key: nextKey(),
          idx: s.idx,
          text: s.text,
          latex: s.latex,
          included: true,
          bbox: s.bbox,
          conf: s.conf,
          status: s.status,
          conflict: rec.diff.find((d) => d.step === s.idx && d.status === 'conflict') ?? null,
          resolvedChoice: null,
        }))
        patch({
          phase: 'confirming',
          recognition: rec,
          steps,
          removedMarks: rec.channel_vision.removed_marks,
          error: null,
          stageText: '',
          uploading: false,
          uploadPct: 100,
        })
      } catch (e) {
        if (!alive()) return
        const err = e as ApiError
        patch({
          phase: 'upload',
          uploading: false,
          error: { title: '识别结果读取失败', detail: err.message, hint: err.hint ?? '可以点「重新识别」再试一次' },
        })
      }
    },
    [patch],
  )

  /** 提交图片的识别任务 → 等待完成 → 进入确认页（失败回到上传页并保留照片用于重试） */
  const runRecognize = useCallback(
    async (meta: UploadMeta, isExam: boolean, runSeq: number) => {
      const alive = () => runSeqRef.current === runSeq
      patch({
        phase: 'recognizing',
        uploading: false,
        uploadPct: 100,
        task: null,
        stageText: '正在识别题干与公式',
        error: null,
        recognition: null,
        steps: [],
        removedMarks: [],
        confirm: null,
        locate: null,
        grade: null,
        edits: [],
      })
      try {
        const { task_id } = await api.recognize(meta.image_id, isExam)
        if (!alive()) return
        const done = await pollTask(task_id, (t) => {
          if (!alive()) return
          setState((s) => ({ ...s, task: t, stageText: t.stage || s.stageText }))
        })
        if (!alive()) return
        if (done.status === 'failed') {
          patch({
            phase: 'upload',
            uploading: false,
            task: done,
            error: {
              title: '识别没有完成',
              detail: done.error?.message ?? '未知错误',
              hint: done.error?.hint ?? '照片还在，点「重新识别」即可，不用重拍',
            },
          })
          return
        }
        setState((s) => ({ ...s, task: done }))
        await enterConfirm(task_id, runSeq)
      } catch (e) {
        if (!alive()) return
        const err = e as ApiError
        patch({
          phase: 'upload',
          uploading: false,
          error: {
            title: '识别任务中断',
            detail: err.message,
            hint: err.hint ?? '照片还在，点「重新识别」即可，不用重拍',
          },
        })
      }
    },
    [enterConfirm, patch],
  )

  /** 一条龙：上传（带进度）→ 自动识别 → 确认页。框选确认后无需再点第二次按钮 */
  const runPipeline = useCallback(
    async (prepared: PreparedImage, opts: { sampleId: string | null; isExam: boolean; cropped: boolean }) => {
      const runSeq = ++runSeqRef.current
      const alive = () => runSeqRef.current === runSeq
      preparedRef.current = prepared
      patch({
        phase: 'recognizing',
        prepared,
        sampleId: opts.sampleId,
        isExam: opts.isExam,
        uploading: true,
        uploadPct: 0,
        uploadMeta: null,
        error: null,
        task: null,
        stageText: '正在上传并优化照片',
        pendingCrop: null,
        recognition: null,
        steps: [],
        removedMarks: [],
        confirm: null,
        locate: null,
        grade: null,
        edits: [],
      })
      let meta: UploadMeta
      try {
        meta = (await api.upload(
          prepared.blob,
          prepared.name,
          { sampleId: opts.sampleId, phash: prepared.phash, isExam: opts.isExam, cropped: opts.cropped },
          (pct) => {
            if (alive()) patch({ uploadPct: pct })
          },
        )) as UploadMeta
      } catch (e) {
        if (!alive()) return
        const err = e as ApiError
        patch({
          phase: 'upload',
          uploading: false,
          error: {
            title: '照片上传失败',
            detail: err.message,
            hint:
              err.code === 'FILE_TOO_LARGE'
                ? '请换一张更小的照片（单张 ≤ 12MB）'
                : '照片已保留在本地，点「重新上传并识别」即可重试',
          },
        })
        return
      }
      if (!alive()) return
      try {
        const signed = await api.signImage(meta.image_id)
        meta.image_src = signed.url
      } catch {
        meta.image_src = ''
      }
      if (!alive()) return
      patch({ uploadMeta: meta, uploading: false, uploadPct: 100 })
      await runRecognize(meta, opts.isExam, runSeq)
    },
    [patch, runRecognize],
  )

  /* ------------------------------ 选图 / 上传 ------------------------------ */

  const pickFile = useCallback(
    async (file: File, isExam: boolean) => {
      patch({ error: null })
      // 原图就超过 12MB 时直接提示，不发起请求（BUG-07）
      if (file.size > MAX_UPLOAD_BYTES) {
        patch({
          error: {
            title: '原图超过 12MB',
            detail: '请压缩或重新拍摄后再上传',
            hint: '手机可在相册里裁切，或直接使用页内取景',
          },
        })
        return
      }
      // 先进入框选步骤：用户确认范围并摆正后才上传（见 applyCrop）
      if (preparedRef.current) URL.revokeObjectURL(preparedRef.current.url)
      preparedRef.current = null
      patch({ pendingCrop: { file, isExam }, error: null, uploadMeta: null, prepared: null, uploadPct: 0, uploading: false })
    },
    [patch],
  )

  /** 框选页里「重拍 / 换一张」：直接替换待框选的原图，不退回上传页 */
  const replacePendingCrop = useCallback(
    (file: File, isExam: boolean) => {
      if (file.size > MAX_UPLOAD_BYTES) {
        patch({
          error: {
            title: '原图超过 12MB',
            detail: '请压缩或重新拍摄后再上传',
            hint: '手机可在相册里裁切，或直接使用页内取景',
          },
        })
        return
      }
      patch({ pendingCrop: { file, isExam }, error: null, uploadMeta: null, prepared: null, uploadPct: 0, uploading: false })
    },
    [patch],
  )

  /** 框选完成 → 裁切 / 旋转 / 增强 → 自动上传并识别 */
  const applyCrop = useCallback(
    async (prepared: PreparedImage) => {
      const isExam = state.pendingCrop?.isExam ?? state.isExam
      await runPipeline(prepared, { sampleId: null, isExam, cropped: true })
    },
    [runPipeline, state.pendingCrop, state.isExam],
  )

  const cancelCrop = useCallback(() => {
    patch({ pendingCrop: null, prepared: null, error: null })
  }, [patch])

  const pickSample = useCallback(
    async (sampleId: string, imageUrlPath: string, isExam: boolean) => {
      patch({ error: null })
      try {
        // 样本图已是服务端裁好的原图：直接原样上传，不做客户端重编码，
        // 否则字节变了会被服务端的样本哈希校验拒绝绑定（BUG-19）
        const res = await fetch(imageUrlPath)
        if (!res.ok) throw new Error('样本图片加载失败')
        const blob = await res.blob()
        const prepared: PreparedImage = {
          blob,
          name: `${sampleId}.png`,
          url: URL.createObjectURL(blob),
          width: 0,
          height: 0,
          sharpness: 0,
          originalBytes: blob.size,
          // 仅用于去重提示，不参与服务端样本绑定（绑定向来以 sha256 为准）
          phash: Array.from(sampleId)
            .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
            .join('')
            .slice(0, 16)
            .padEnd(16, '0'),
        }
        preparedRef.current = prepared
        await runPipeline(prepared, { sampleId, isExam, cropped: false })
      } catch (e) {
        patch({
          phase: 'upload',
          uploading: false,
          error: {
            title: '演示样本加载失败',
            detail: e instanceof Error ? e.message : '未知错误',
            hint: '请确认服务正常后重试，或改为上传自己的照片',
          },
        })
      }
    },
    [patch, runPipeline],
  )

  const setExamFlag = useCallback((v: boolean) => patch({ isExam: v }), [patch])

  /** 失败后一键重试：上传成功过就直接重新识别，否则用保留在本地的最初成片重跑整条流水线 */
  const retryPipeline = useCallback(async () => {
    if (state.uploadMeta) {
      const runSeq = ++runSeqRef.current
      await runRecognize(state.uploadMeta, state.isExam, runSeq)
      return
    }
    if (!state.prepared) return
    await runPipeline(state.prepared, {
      sampleId: state.sampleId,
      isExam: state.isExam,
      cropped: state.sampleId ? false : true,
    })
  }, [runPipeline, runRecognize, state.prepared, state.sampleId, state.isExam, state.uploadMeta])

  /* -------------------------------- 识别 -------------------------------- */

  /** 兼容旧入口：等价于重试当前照片的识别 */
  const startRecognize = retryPipeline

  /* ------------------------------ 步骤编辑 ------------------------------ */

  const setSteps = useCallback((fn: (prev: EditableStep[]) => EditableStep[]) => {
    setState((s) => ({ ...s, steps: fn(s.steps) }))
  }, [])

  const updateText = useCallback(
    (key: string, text: string) => {
      setSteps((prev) => prev.map((s) => (s.key === key ? { ...s, text } : s)))
      pushEdit({ action: 'edit_text', target: idxOf(key), detail: text.slice(0, 40) })
    },
    [pushEdit, setSteps],
  )

  const updateLatex = useCallback(
    (key: string, latex: string) => {
      setSteps((prev) =>
        prev.map((s) =>
          s.key === key
            ? {
                ...s,
                latex: latex.trim() ? latex : null,
                resolvedChoice: s.conflict && latex.trim() ? 'manual' : s.resolvedChoice,
              }
            : s,
        ),
      )
      pushEdit({ action: 'edit_latex', target: idxOf(key), detail: latex.slice(0, 40) })
    },
    [pushEdit, setSteps],
  )

  const moveStep = useCallback(
    (key: string, dir: -1 | 1) => {
      setState((s) => {
        const i = s.steps.findIndex((x) => x.key === key)
        const j = i + dir
        if (i < 0 || j < 0 || j >= s.steps.length) return s
        const next = [...s.steps]
        ;[next[i], next[j]] = [next[j], next[i]]
        return { ...s, steps: next }
      })
      pushEdit({ action: 'reorder', target: idxOf(key), detail: dir === -1 ? '上移' : '下移' })
    },
    [pushEdit],
  )

  const splitStep = useCallback(
    (key: string, position: number) => {
      setState((s) => {
        const i = s.steps.findIndex((x) => x.key === key)
        if (i < 0) return s
        const cur = s.steps[i]
        const cut = Math.max(1, Math.min(position, cur.text.length - 1))
        if (cur.text.length < 2) return s
        const first: EditableStep = { ...cur, text: cur.text.slice(0, cut).trim(), key: cur.key }
        const second: EditableStep = {
          ...cur,
          key: nextKey(),
          text: cur.text.slice(cut).trim() || '（补写步骤）',
          latex: null,
          conf: cur.conf,
          conflict: null,
          resolvedChoice: null,
        }
        const next = [...s.steps]
        next.splice(i, 1, first, second)
        return { ...s, steps: next }
      })
      pushEdit({ action: 'split', target: idxOf(key), detail: `在第 ${position} 字处拆分` })
    },
    [pushEdit],
  )

  const mergeStep = useCallback(
    (key: string) => {
      setState((s) => {
        const i = s.steps.findIndex((x) => x.key === key)
        if (i < 0 || i >= s.steps.length - 1) return s
        const a = s.steps[i]
        const b = s.steps[i + 1]
        const merged: EditableStep = {
          ...a,
          text: `${a.text}；${b.text}`,
          latex: a.latex ?? b.latex,
          conflict: a.conflict ?? b.conflict,
          conf: Math.min(a.conf, b.conf),
        }
        const next = [...s.steps]
        next.splice(i, 2, merged)
        return { ...s, steps: next }
      })
      pushEdit({ action: 'merge', target: idxOf(key), detail: '与下一步合并' })
    },
    [pushEdit],
  )

  const toggleInclude = useCallback(
    (key: string) => {
      let nowIncluded = true
      setState((s) => ({
        ...s,
        steps: s.steps.map((x) => {
          if (x.key !== key) return x
          nowIncluded = !x.included
          return { ...x, included: !x.included }
        }),
      }))
      pushEdit({
        action: nowIncluded ? 'restore' : 'strike',
        target: idxOf(key),
        detail: nowIncluded ? '恢复该步骤' : '标记为划掉（不计入解答）',
      })
    },
    [pushEdit],
  )

  const resolveConflict = useCallback(
    (key: string, choice: 'ocr' | 'vision') => {
      setSteps((prev) =>
        prev.map((s) => {
          if (s.key !== key || !s.conflict) return s
          const value = choice === 'ocr' ? s.conflict.ocr : s.conflict.vision
          return {
            ...s,
            latex: value ?? s.latex,
            resolvedChoice: choice,
          }
        }),
      )
      pushEdit({
        action: 'resolve_conflict',
        target: idxOf(key),
        detail: choice === 'ocr' ? '采纳印刷/公式通道读数' : '采纳手写通道读数',
      })
    },
    [pushEdit, setSteps],
  )

  const addStep = useCallback(() => {
    setSteps((prev) => [
      ...prev,
      {
        key: nextKey(),
        idx: prev.length + 1,
        text: '',
        latex: null,
        included: true,
        bbox: null,
        conf: 1,
        status: 'verified',
        conflict: null,
        resolvedChoice: null,
      },
    ])
    pushEdit({ action: 'edit_text', target: 0, detail: '手动补充步骤' })
  }, [pushEdit, setSteps])

  const removeStep = useCallback(
    (key: string) => {
      setSteps((prev) => prev.filter((s) => s.key !== key))
      pushEdit({ action: 'strike', target: idxOf(key), detail: '删除空步骤' })
    },
    [pushEdit, setSteps],
  )

  /* -------------------------------- 确认 -------------------------------- */

  const unresolvedConflicts = state.steps
    .filter((s) => s.included && s.conflict && !s.resolvedChoice)
    .map((s) => s.idx)

  const canConfirm = state.steps.some((s) => s.included) && unresolvedConflicts.length === 0

  const confirmSolution = useCallback(
    async (studentNote: string) => {
      if (!state.recognition) return
      const payload = {
        task_id: state.recognition.task_id,
        steps: state.steps.map((s, i) => ({
          idx: i + 1,
          text: s.text,
          latex: s.latex,
          included: s.included,
        })),
        student_note: studentNote,
        edits: state.edits,
        resolved_conflicts: state.steps.filter((s) => s.conflict && s.resolvedChoice).map((s) => s.idx),
      }
      patch({ phase: 'grading', stageText: '正在提交确认结果', error: null, grade: null, locate: null })
      try {
        const confirm = await api.confirm(payload)
        if (state.redoOf) {
          patch({ confirm, stageText: '按节点判题' })
          const reviewResult = await api.reviewSubmit(state.redoOf, confirm.confirm_id)
          patch({ phase: 'reviewed', reviewResult })
          return
        }
        patch({ confirm, stageText: '题库检索中' })
        const locate = await api.locate(confirm.confirm_id)
        patch({ locate, stageText: '生成批改报告' })
        const { task_id } = await api.grade(confirm.confirm_id)
        const done = await pollTask(task_id, (t) => setState((s) => ({ ...s, task: t, stageText: t.stage })))
        if (done.status === 'failed') {
          patch({
            phase: 'confirming',
            error: {
              title: '批改失败',
              detail: done.error?.message ?? '未知错误',
              hint: done.error?.hint,
            },
          })
          return
        }
        const grade = await api.grading(task_id)
        patch({ phase: 'graded', grade, task: done })
      } catch (e) {
        const err = e as ApiError
        patch({
          phase: 'confirming',
          error: { title: '批改流程中断', detail: err.message, hint: err.hint },
        })
      }
    },
    [patch, state.edits, state.recognition, state.redoOf, state.steps],
  )

  /* -------------------------------- 重置 -------------------------------- */

  const startRedo = useCallback((gradeTaskId: string) => {
    runSeqRef.current += 1
    if (preparedRef.current) URL.revokeObjectURL(preparedRef.current.url)
    preparedRef.current = null
    setState((s) => ({ ...EMPTY, meta: s.meta, phase: 'upload', redoOf: gradeTaskId }))
  }, [])

  /** 刷新/直达链接时按 task_id 复原批改页（BUG-17） */
  const hydrateFromTask = useCallback(
    async (taskId: string) => {
      runSeqRef.current += 1
      patch({ phase: 'grading', stageText: '正在加载批改结果', error: null })
      try {
        const [rec, detail] = await Promise.all([api.record(taskId), api.ledgerDetail(taskId)])
        setState((s) => ({
          ...EMPTY,
          meta: s.meta,
          phase: 'graded',
          grade: rec,
          locate: detail?.locate
            ? ({
                hit: true,
                question_id: rec.provenance?.question_id ?? null,
                stem: detail.locate.stem ?? null,
                knowledge_points: detail.locate.knowledge_points ?? [],
                standard_solution: null,
                source: detail.locate.source,
                meta: {
                  notice: null,
                  matched_by: 'fingerprint',
                  score: 1,
                  derivation: [],
                  dual_retrieval: { enabled: false, reason: 'saved', candidates: [] },
                },
              } as unknown as LocateResult)
            : null,
          confirm: {
            confirm_id: (rec as any).confirm_id,
            version: 1,
            confirmed_at: (rec as any).created_at,
          } as unknown as ConfirmedSolution,
        }))
      } catch (e) {
        patch({
          phase: 'upload',
          error: { title: '无法打开该批改记录', detail: e instanceof Error ? e.message : '记录不存在或已删除' },
        })
      }
    },
    [patch],
  )

  const reset = useCallback(() => {
    runSeqRef.current += 1
    if (preparedRef.current) URL.revokeObjectURL(preparedRef.current.url)
    preparedRef.current = null
    setState((s) => ({ ...EMPTY, meta: s.meta, phase: 'upload' }))
  }, [])

  const imageSrc = state.uploadMeta
    ? state.uploadMeta.image_src || ''
    : state.prepared?.url ?? ''

  return {
    state,
    imageSrc,
    unresolvedConflicts,
    canConfirm,
    bootstrap,
    pickFile,
    pickSample,
    setExamFlag,
    startRecognize,
    retryPipeline,
    replacePendingCrop,
    updateText,
    updateLatex,
    moveStep,
    splitStep,
    mergeStep,
    toggleInclude,
    resolveConflict,
    addStep,
    removeStep,
    confirmSolution,
    reset,
    clearError,
    startRedo,
    hydrateFromTask,
    applyCrop,
    cancelCrop,
  }
}

export type FlowApi = ReturnType<typeof useFlow>
export type { ErrorLabel }
