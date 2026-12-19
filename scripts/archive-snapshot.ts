/**
 * 归档快照 CLI：账号快照 + 每个本地用户 db.json 快照 + 当日清单。
 * 同时归档账号不会删除/修改业务数据；输出清单路径与汇总。
 *
 * 运行：pnpm run archive:snapshot
 * 环境变量：ARCHIVE_ROOT（默认 data/archive 或学校数据卷下 lesson-archive/<lessonId>）
 */
import fs from 'node:fs'
import path from 'node:path'

const { env } = await import('../apps/server/src/env')
if (!env.archiveMode) {
  console.error('ARCHIVE_MODE=0，归档功能未开启，未生成快照')
  process.exit(1)
}
const { localDataRoot } = await import('../apps/server/src/local-auth')
const { writeAccountSnapshot, writeUserSnapshot, writeManifest, appendEvent, archiveDir } = await import(
  '../apps/server/src/modules/archive'
)

const refs = []
const accountRef = writeAccountSnapshot()
if (accountRef) refs.push(accountRef)

const usersDir = path.join(localDataRoot(), 'users')
let userDirs = 0
if (fs.existsSync(usersDir)) {
  for (const name of fs.readdirSync(usersDir)) {
    const dir = path.join(usersDir, name)
    if (!fs.statSync(dir).isDirectory()) continue
    userDirs++
    const ref = writeUserSnapshot(`local:${name}`, dir)
    if (ref) refs.push(ref)
  }
}

const manifest = writeManifest(refs, { trigger: 'cli' })
appendEvent('archive.snapshot', {
  trigger: 'cli',
  accounts: accountRef?.count ?? 0,
  users: refs.filter((r) => r.kind === 'user_snapshot').length,
  files: refs.length,
})

const totalBytes = refs.reduce((sum, r) => sum + r.bytes, 0)
console.log(`归档根目录：${env.archiveRoot}`)
console.log(`账号快照：${accountRef ? `${accountRef.count} 个账号 → ${accountRef.path}` : '无 accounts.json，跳过'}`)
console.log(`用户数据目录：${userDirs} 个，生成快照 ${refs.filter((r) => r.kind === 'user_snapshot').length} 个`)
console.log(`写入文件：${refs.length} 个，共 ${totalBytes} 字节`)
console.log(`清单：${manifest ? path.join(archiveDir('manifests'), `${new Date().toISOString().slice(0, 10)}.json`) : '未生成（归档关闭）'}`)
