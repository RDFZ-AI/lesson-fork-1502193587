import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 构建前清理：只删上一次 build-release 放进 dist 的依赖树。
 *
 * 为什么必须删：tsc-alias 会扫描 outDir 下的所有 .js，45MB 的 node_modules
 * （里面还有 junction）会让它在 Windows 上以 0xC0000409 崩溃，
 * 表现为 `pnpm build` 在 server 步骤莫名失败。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = path.join(root, 'build/server/dist/node_modules')
if (fs.existsSync(target)) {
  fs.rmSync(target, { recursive: true, force: true })
  console.log('已清理上次发布依赖：build/server/dist/node_modules')
}
