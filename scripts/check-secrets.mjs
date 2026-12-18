/**
 * 构建产物密钥扫描：
 * - apps/web/dist 与独立包 public/：全量规则（密钥 + 上游域名 + 变量名）
 * - build/server/dist：只扫"真密钥"规则，避免把服务端代码里的合法域名/变量名当泄漏
 * 用法：pnpm run build && pnpm run check:secrets
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const targets = [
  { dir: path.resolve(here, '../apps/web/dist'), scope: 'static' },
  { dir: path.resolve(here, '../build/server/public'), scope: 'static' },
  { dir: path.resolve(here, '../build/server/dist'), scope: 'server' },
].filter((t) => fs.existsSync(t.dir))

const PATTERNS = [
  { name: 'sk- 风格密钥', re: /sk-[A-Za-z0-9_-]{16,}/g, scope: 'all' },
  { name: '32 位以上连续十六进制（疑似密钥）', re: /\b[a-f0-9]{32,}\b/gi, scope: 'all' },
  { name: 'Bearer 硬编码', re: /Bearer\s+[A-Za-z0-9._-]{20,}/g, scope: 'all' },
  { name: 'SILICONFLOW / ZHIPU 变量名', re: /SILICONFLOW_KEY|ZHIPU_KEY/g, scope: 'static' },
  { name: 'api.siliconflow.cn', re: /api\.siliconflow\.cn/g, scope: 'static' },
  { name: 'open.bigmodel.cn', re: /open\.bigmodel\.cn/g, scope: 'static' },
]

if (!targets.length) {
  console.error('✗ 未找到构建产物，请先执行 pnpm run build')
  process.exit(1)
}

function walk(dir) {
  const out = []
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

let hits = 0
let scanned = 0

for (const target of targets) {
  for (const file of walk(target.dir)) {
    if (!/\.(js|mjs|css|html|json|map)$/.test(file)) continue
    scanned++
    const text = fs.readFileSync(file, 'utf8')
    for (const { name, re, scope } of PATTERNS) {
      if (scope === 'static' && target.scope === 'server') continue
      const m = text.match(re)
      if (m) {
        hits++
        console.error(`✗ ${path.relative(here, file)} 命中「${name}」×${m.length}：${m[0].slice(0, 24)}…`)
      }
    }
  }
}

if (hits === 0) {
  console.log(`✓ 已扫描 ${targets.length} 个目录 / ${scanned} 个产物文件，未发现模型密钥或上游域名`)
  process.exit(0)
}
console.error(`\n✗ 共 ${hits} 处命中，禁止交付`)
process.exit(1)
