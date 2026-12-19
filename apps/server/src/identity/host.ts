import type { IdentityProvider } from '../identity'
import { currentRequest } from '../host'
import type { PublicUser } from '../types'

/** 每个请求仅从宿主上下文映射身份，不认领原本地账号记录。 */
export function sessionUser(): PublicUser | null {
  try {
    const { context } = currentRequest()
    const student = context.student
    if (!student || !context.dataScope?.dataRoot || !student.studentId || !student.schoolId) return null
    return {
      user_id: 'platform:' + JSON.stringify([student.kind, student.schoolId, student.studentId]),
      email: '',
      display_name: student.name || (student.kind === 'guest' ? '访客' : '同学'),
    }
  } catch {
    return null
  }
}
export const hostIdentityProvider: IdentityProvider = {
  name: 'host',
  resolve() { return sessionUser() },
}
