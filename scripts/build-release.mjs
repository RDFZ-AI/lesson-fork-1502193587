import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 组装 rdfz.ai 宿主可托管的发布目录（build/server/dist）。
 *
 * 为什么不再用 `pnpm deploy --prod`：
 * 它在 Windows 上会以 0xC0000409 崩溃（已知风险 R3），本地无法出包，也就无法验证接入。
 * 这里改为「只复制已安装的精确依赖」：不运行 install、不重新解析版本、不改 lockfile。
 *
 * 布局要点：
 *  - 每个真实包独占一个槽位 packages/pN/node_modules/<真实包名>；
 *  - 该包的依赖以相对符号链接建在**同一个** node_modules 里，
 *    这样 sharp 这类原生包仍能按相邻路径找到 @img/sharp-* 与 libvips 动态库；
 *  - Windows 用 junction（无需开发者模式/管理员权限，符号链接需要）；
 *  - 同时把 rdfz-runtime/server.cjs 与 assets/bank/questions.json 放进入口目录，
 *    使发布包自包含：宿主只需复制该目录即可运行。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = path.join(root, 'build/server/dist')
const web = path.join(root, 'apps/web/dist')
const sourcePackage = path.join(root, 'apps/server')
const sdkSource = path.join(root, 'rdfz-runtime/server.cjs')
const bankSource = path.join(root, 'assets/bank/questions.json')

for (const file of [path.join(server, 'index.js'), path.join(web, 'index.html'), sdkSource]) {
  if (!fs.existsSync(file)) throw new Error(`缺少发布输入：${path.relative(root, file)}`)
}

const pkg = JSON.parse(fs.readFileSync(path.join(sourcePackage, 'package.json'), 'utf8'))
const modules = path.join(server, 'node_modules')
fs.rmSync(modules, { recursive: true, force: true })
fs.rmSync(path.join(root, 'build/release-dependencies'), { recursive: true, force: true })
fs.mkdirSync(path.join(modules, 'packages'), { recursive: true })


/**
 * 手工递归复制。
 * 不用 fs.cpSync：本机（Node 22 / Windows）上它对「复制到尚不存在的目标目录」
 * 会以 0xC0000409 直接终止进程且没有任何 JS 异常，构建因此在打包尾段静默失败。
 * 目录只有几 MB～几十 MB，手工遍历足够快，行为也可预期。
 */
function copyTree(from, to, { skipNodeModules = false } = {}) {
  const stat = fs.statSync(from)
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true })
    for (const name of fs.readdirSync(from)) {
      if (skipNodeModules && name === 'node_modules') continue
      copyTree(path.join(from, name), path.join(to, name), { skipNodeModules })
    }
    return
  }
  if (stat.isFile()) fs.copyFileSync(from, to)
}

const copied = new Map()
let slots = 0

/** 从 from 目录逐级向上找已安装的包；找不到返回 undefined（optional 依赖依赖此语义） */
function resolveInstalled(from, name) {
  let directory = from
  for (;;) {
    const candidate = path.join(directory, 'node_modules', ...name.split('/'))
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate)
    const parent = path.dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

function linkPackage(parent, name, target) {
  const link = path.join(parent, ...name.split('/'))
  fs.mkdirSync(path.dirname(link), { recursive: true })
  if (fs.existsSync(link)) {
    if (fs.realpathSync(link) !== fs.realpathSync(target)) throw new Error(`发布依赖冲突：${name}`)
    return
  }
  // junction 的 target 由 Node 自动转成绝对路径；Windows 上创建 junction 不需要额外权限
  fs.symlinkSync(path.relative(path.dirname(link), target), link, process.platform === 'win32' ? 'junction' : 'dir')
}

function copyPackage(source) {
  source = fs.realpathSync(source)
  if (copied.has(source)) return copied.get(source)
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'))
  const slotModules = path.join(modules, 'packages', `p${slots++}`, 'node_modules')
  const target = path.join(slotModules, ...manifest.name.split('/'))
  // 先登记再递归：peer 依赖成环时不会无限展开
  copied.set(source, target)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  // 嵌套 node_modules 单独复制会打乱依赖解析，统一由 copyDependencies 重建
  copyTree(source, target, { skipNodeModules: true })
  copyDependencies(source, slotModules, manifest)
  return target
}

function copyDependencies(source, targetModules, manifest) {
  const required = manifest.dependencies || {}
  const optional = manifest.optionalDependencies || {}
  const peers = manifest.peerDependencies || {}
  const names = new Set([...Object.keys(required), ...Object.keys(optional), ...Object.keys(peers)])
  for (const name of names) {
    const installed = resolveInstalled(source, name)
    if (!installed) {
      const isOptional = Object.hasOwn(optional, name)
      if (!isOptional && Object.hasOwn(required, name)) {
        throw new Error(`已安装依赖不完整：${manifest.name || 'server'} -> ${name}`)
      }
      continue
    }
    linkPackage(targetModules, name, copyPackage(installed))
  }
}

copyDependencies(sourcePackage, modules, pkg)

fs.writeFileSync(path.join(server, 'package.json'), JSON.stringify({
  name: pkg.name,
  version: pkg.version,
  private: true,
  type: 'module',
  dependencies: pkg.dependencies,
}, null, 2) + '\n')

fs.mkdirSync(path.join(server, 'rdfz-runtime'), { recursive: true })
fs.copyFileSync(sdkSource, path.join(server, 'rdfz-runtime/server.cjs'))
if (fs.existsSync(bankSource)) {
  fs.mkdirSync(path.join(server, 'assets/bank'), { recursive: true })
  fs.copyFileSync(bankSource, path.join(server, 'assets/bank/questions.json'))
}
copyTree(path.join(root, 'apps/server/public/samples'), path.join(web, 'samples'))

console.log(`发布目录已就绪：${path.relative(root, server)}（${copied.size} 个依赖包）`)
