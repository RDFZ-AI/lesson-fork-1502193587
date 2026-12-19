import type { FastifyRequest } from 'fastify'
import type { IdentityProvider } from '../identity'
import { env } from '../env'
import { currentRequest, currentRequestIdentity } from '../host'
import { resolveLocalUserFromAuthHeader } from '../local-auth'
import type { PublicUser } from '../types'

/**
 * rdfz 集成实现：从宿主课件运行时注入的 student 上下文取身份。
 *
 * 与独立站的关键差别：这里没有令牌、没有密码、没有注册。
 * 身份完全由宿主决定，我方只做只读映射。
 *
 * 约定（与 docs/identity-provider.md 一致）：
 *  - 解析不出返回 null，不抛异常；由 requireUser() 统一转 401；
 *  - 无副作用：不写库、不改任何状态；
 *  - 不按邮箱/姓名认领旧账号数据，避免跨学生对上历史记录。
 */
export function sessionUser(): PublicUser | null {
  try {
    const { context } = currentRequest()
    const student = context.student
    if (!student || !context.dataScope?.dataRoot || !student.studentId || !student.schoolId) return null
    // 不按邮箱、姓名或旧账号认领数据；访客与正式学生保留不同命名空间。
    return {
      user_id: 'platform:' + JSON.stringify([student.kind, student.schoolId, student.studentId]),
      email: '',
      display_name: student.name || (student.kind === 'guest' ? '访客' : '同学'),
    }
  } catch {
    // 无请求上下文或请求已取消：属于「解析不出」，按契约返回 null，由 requireUser 转 401
    return null
  }
}

export const hostIdentityProvider: IdentityProvider = {
  name: 'host',
  resolve(req?: FastifyRequest) {
    // local+platform：本地账号登录优先（兼容平台未开启学生身份的真实部署）
    // platform：对齐 PR #2，只认宿主注入的 student 上下文
    if (env.authMode === 'local+platform') {
      return currentRequestIdentity() ?? resolveLocalUserFromAuthHeader(req?.headers?.authorization) ?? sessionUser()
    }
    return sessionUser()
  },
}
