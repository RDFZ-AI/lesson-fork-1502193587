/**
 * 宿主实现专属断言：验证 HostIdentityProvider 在课件上下文中的解析规则。
 *
 * 独立站用 JWT，本仓库没有令牌与登录；身份完全来自 AsyncLocalStorage 里的
 * student 上下文。这里直接构造上下文驱动，不需要起服务。
 *
 * 运行：pnpm exec tsx scripts/qa-identity-host.ts
 */
import { identityProvider } from '../apps/server/src/identity'
import { requireUser, sessionUser } from '../apps/server/src/auth'
import { lessonRequests, type LessonRequest } from '../apps/server/src/host'

let pass = 0
let fail = 0

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass++
    console.log('  ✓', name)
  } else {
    fail++
    console.log('  ✗', name, detail)
  }
}

const baseContext = () => ({
  student: {
    kind: 'student' as const,
    studentId: 'st_001',
    name: '张三',
    schoolId: 'sch_001',
  },
  teacher: null,
  dataScope: { dataRoot: '.qa/host-identity', mode: 'shared' as const, schoolId: 'sch_001' },
})

/** 在给定上下文里执行，模拟一次课件请求 */
async function withContext<T>(
  context: ReturnType<typeof baseContext>,
  run: () => Promise<T> | T,
): Promise<T> {
  const input: LessonRequest = {
    request: new Request('http://localhost/api/auth/me'),
    context,
    pathSegments: ['api', 'auth', 'me'],
    runtimeServices: { chatCompletion: async () => ({ content: '' }) },
  }
  return lessonRequests.run(input, async () => run())
}

async function main() {
  await import('../apps/server/src/auth')
  check('已注册 provider', identityProvider().name === 'host', identityProvider().name)

  const normal = await withContext(baseContext(), () => sessionUser())
  check('普通学生可解析', Boolean(normal?.user_id), String(normal?.user_id))
  check(
    'user_id 由 kind/school/student 组成',
    normal?.user_id === 'platform:["student","sch_001","st_001"]',
    String(normal?.user_id),
  )
  check('显示使用学生姓名', normal?.display_name === '张三', String(normal?.display_name))
  check('邮箱留空（宿主无邮箱）', normal?.email === '', String(normal?.email))

  const guest = await withContext(
    { ...baseContext(), student: { ...baseContext().student, kind: 'guest' as const, name: '' } },
    () => sessionUser(),
  )
  check('访客有独立命名空间', guest?.user_id.startsWith('platform:["guest"'), String(guest?.user_id))
  check('访客无名时显示「访客」', guest?.display_name === '访客', String(guest?.display_name))

  const noStudent = await withContext(
    { ...baseContext(), student: null },
    () => sessionUser(),
  )
  check('缺少 student → null', noStudent === null, String(noStudent))

  const noScope = await withContext(
    { ...baseContext(), dataScope: undefined as never },
    () => sessionUser(),
  )
  check('缺少 dataScope → null', noScope === null, String(noScope))

  const noId = await withContext(
    { ...baseContext(), student: { ...baseContext().student, studentId: '' } },
    () => sessionUser(),
  )
  check('缺少 studentId → null', noId === null, String(noId))

  const resolved = await withContext(baseContext(), () =>
    identityProvider().resolve(undefined as never),
  )
  check('provider.resolve 与 sessionUser 一致', resolved?.user_id === normal?.user_id)

  await withContext(baseContext(), () => {
    try {
      requireUser()
      check('有上下文时 requireUser 不抛错', true)
    } catch {
      check('有上下文时 requireUser 不抛错', false)
    }
  })

  // 契约要求：无上下文也不得抛异常，必须由 requireUser 统一转 401
  try {
    requireUser()
    check('无上下文时 requireUser 抛 401', false, '未抛错')
  } catch (e) {
    const err2 = e as { status?: number; code?: string }
    check(
      '无上下文时 requireUser 抛 401',
      err2.status === 401,
      `status=${err2.status} code=${err2.code}`,
    )
  }

  console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
  if (fail) process.exit(1)
}

await main()
