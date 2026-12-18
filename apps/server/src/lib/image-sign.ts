/** 平台附件每次下载均按请求中的学生身份授权，不签发可替代身份的链接。 */
export const IMAGE_SIG_TTL_SEC = 0
export function signImagePath(imageId: string, _userId: string): string {
  return `/api/images/${encodeURIComponent(imageId)}`
}
export function verifyImageSig(_imageId: string, _sig: string, _expRaw: string, _userRaw: string): null {
  return null
}
