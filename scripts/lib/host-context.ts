import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../apps/server/src/app'
import { lessonRequests } from '../../apps/server/src/host'
import { withRepository } from '../../apps/server/src/store/db'

/**
 * 宿主上下文测试工具：在脚本里模拟一次 rdfz 课件请求。
 *
 * 为什么需要它：本仓库在宿主模式下没有登录，所有端到端用例的
 * 「拿 token」前置都不成立。要验收业务能力，只能自己造出
 * lessonRequests 上下文 + 数据作用域，再直接 inject 到 Fastify。
 *
 * 真实请求链路是：
 *   startLessonApplication → lessonRequests.run → withStoreWriteLock → withRepository → inject
 * 这里省掉 withStoreWriteLock（它是宿主的跨进程锁），因为测试是串行的。
 */
export interface StudentInput {
  kind?: 'student' | 'guest'
  studentId: string
  schoolId: string
  name?: string
}

export interface InjectResult<T = unknown> {
  status: number
  data: T | null
  headers: Record<string, string | string[] | undefined>
}

export type Inject = <T = unknown>(
  method: string,
  url: string,
  body?: unknown,
  init?: { headers?: Record<string, string> },
) => Promise<InjectResult<T>>

let appPromise: Promise<FastifyInstance> | null = null

/** 复用同一个 Fastify 实例：注册一次路由即可，避免每个用例重复 ready */
export function hostApp(): Promise<FastifyInstance> {
  appPromise ??= buildApp({ logger: false })
  return appPromise
}

/** 数据目录与生产一致：<cwd>/.qa/host/<schoolId>-<studentId>，互不干扰 */
export function dataRootOf(student: StudentInput): string {
  return path.resolve(process.cwd(), '.qa', 'host', `${student.schoolId}-${student.studentId}`)
}

export async function asStudent<T>(student: StudentInput, run: (inject: Inject) => Promise<T>): Promise<T> {
  const app = await hostApp()
  const kind = student.kind ?? 'student'
  const dataRoot = dataRootOf(student)

  const context = {
    student: {
      kind,
      studentId: student.studentId,
      name: student.name ?? (kind === 'guest' ? '' : '测试同学'),
      schoolId: student.schoolId,
    },
    teacher: null,
    dataScope: { dataRoot, mode: 'shared' as const, schoolId: student.schoolId },
  }
  const input = {
    request: new Request('http://localhost/api/health'),
    context,
    pathSegments: ['api', 'health'],
    runtimeServices: { chatCompletion: async () => ({ content: '' }) },
  }

  return lessonRequests.run(input as never, () =>
    withRepository(dataRoot, async () => {
      const inject: Inject = async (method, url, body, init) => {
        const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
        const res = await app.inject({
          method: method as never,
          url,
          payload,
          // 无 body 时不声明 JSON：否则 Fastify 会以「空 JSON body」400 拒绝
          headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...(init?.headers ?? {}) },
        })
        const text = res.rawPayload.toString('utf8')
        let data: unknown = null
        if (text) {
          try {
            data = JSON.parse(text)
          } catch {
            data = text
          }
        }
        return { status: res.statusCode, data: data as never, headers: res.headers }
      }
      return run(inject)
    }),
  )
}
