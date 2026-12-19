# 变更记录

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.5.8] - 2026-12-19

上游同步版：将来源仓库 `john-BJ/feynman-study-wrongnotebook-main`（`main` 分支，提交 `802864a`）全量同步至本仓库，代码树与来源仓库保持一致；本版在来源版本 `0.5.0` 基础上将版本号标记为 **V0.5.8**。

### 代码同步（来源 → 本仓库）

- **v0.5.0 体验重构（2026-12-16）**：同步「拍题录入一次确认自动识别 + 全站视觉刷新」的全部改动，详见下方 `[0.5.0]` 条目。涉及 `apps/web/src/App.tsx`、`components/CropStep.tsx`、`lib/image.ts`、`pages/{Upload,Recognize,Confirm,Grade,Login}View.tsx`、`store/useFlow.ts`、`styles/{tokens.css,theme.css}`、`components/Icons.tsx` 等前端文件。
- **宿主接入更新（2026-12-18，来源提交 `ea64855`）**：同步来源仓库的「接入 rdfz.ai 互动网页」改动——`apps/server/src/store/db.ts` 的请求快照合并写回逻辑（`withRepository` 在 SDK 短写锁内读取快照与合并落盘，业务处理、图片处理、PDF 渲染与模型调用均在锁外；主键无效/重复返回 `503 STORAGE_CORRUPT`，同一记录并发修改返回 `409 STORAGE_CONFLICT`）、`apps/server/src/index.ts` 说明调整、`AGENTS.md` 接入说明、`apps/web/src/pages/LoginView.tsx`；`rdfz-runtime/server.cjs` 与来源仓库一致。
- **以来源为准覆盖**：此前本仓库 PR #3「接入 rdfz.ai 互动网页」对 `App.tsx`、`LoginView.tsx`、`db.ts`、`AGENTS.md` 的改动被来源仓库的对应版本取代，以保证与来源仓库代码一致。
- **其他文件差异**：`LICENSE` 版权人同步为 `john-BJ`；`README.md` 同步来源仓库最新内容（新增「v0.5 体验升级」一节）。

### 新增文档与工具（随来源仓库同步）

- 文档：`docs/analysis/2026-12-16-app-analysis.md`（现状分析）、`docs/optimization/2026-12-16-capture-flow-optimization.md`（拍题录入流程优化说明）、`docs/optimization/2026-12-16-v0.5.0-changes.md`（v0.5.0 修改总结）。
- 截图：`docs/screenshots/v05-desktop-*.png`（7 张）、`docs/screenshots/v05-mobile-*.png`（5 张）。
- 脚本：`scripts/preview-mock.mjs`（`pnpm run preview:mock` 离线预览服务，Mock 全部业务接口）。

### 版本标记与文档更新（本仓库）

- 版本号 `0.5.0` → `0.5.8`：`package.json`、`apps/server/package.json`、`apps/web/package.json`。
- `README.md`：版本徽章更新为 `version-0.5.8`，「当前版本」更新为 **V0.5.8**，并新增「V0.5.8 同步说明」一节记录本次同步范围与变更摘要。
- `package.json`：清理来源仓库中重复出现的 `preview:mock` 脚本键（保留一条有效定义）。
- 本条目 `CHANGELOG.md`。

## [0.5.0] - 2026-12-16

体验重构：**拍题录入收敛为「拍 → 确认」两次决策** + 全站视觉系统刷新。仅改前端界面与交互，服务端接口、数据格式、身份与权限契约零改动。

### 拍题录入流程优化

- **一次确认，自动跑完上传与识别**：框选页主按钮改为「识别这道题」，确认后自动进入「上传 → 双通道识别 → 整理确认清单」的连续进度页并直达回显确认页；不再需要先经过识别前预览卡、再点一次「开始双通道识别」。
- **智能框选与照片质检**：选图后在本地按「边框亮度 vs 纸张亮区」自动圈出纸张范围（深色桌面/阴影场景实测准确，支持 0°/90°/180°/270° 坐标换算），并给出清晰度 / 亮度 / 对比度 / 分辨率四项体检与可读建议；阈值按白纸扫描件校准，不误报。
- **可撤销的温和增强**：偏暗、发灰的照片在裁切输出时做 0.5%–99.5% 直方图拉伸 + 轻度 gamma；高亮扫描件保持原样，避免拉出噪点。
- **框选页内「重拍 / 换一张」**：无需退回首页；手机端把「原图 → 工具栏 → 主按钮 → 质检/贴士」重排为一列，主操作始终在拇指区。
- **统一识别进度页**：扫描动画 + 四阶段清单（上传优化 / 题干公式 / 手写步骤 / 生成确认）+ 百分比 + 用时 + 轮播提示 + 取消返回；修复「上传字节发完但服务端仍在处理」时被误判为上传完成的问题。
- **失败不丢照片**：上传或识别失败回到首页展示恢复卡片（缩略图 + 原因 + 建议），一键「重新上传并识别 / 重新识别」；已上传成功时只重跑识别，不重复上传。
- **流水线代次守卫**：取消、重置、切换复做都会使旧请求结果失效，避免慢响应覆盖新状态。
- **确认页**：进页不再自动滚动（修复手机端直接跳到冲突步）；新增未裁定冲突提醒条与「去裁定」定位；候选长公式强制换行不溢出；移除常驻吸底操作条，避免遮挡内容；手机端操作条固定在底部标签栏上方。
- **其他**：批改页「接下来做什么」里的「导出 PDF」接到真实导出、移除置灰的「推荐同类题」占位按钮并改为说明。

### 视觉设计与交互

- **设计变量升级**（`tokens.css`）：重定纸/墨/赭石色阶，提高正文对比度与层次；统一圆角、阴影、缓动与焦点环。
- **新增主题层**（`styles/theme.css`）：在既有 `app.css` 之后统一重写顶栏、按钮、徽章、提示条、卡片、表单、步骤条、台账、详情、弹窗等；旧样式保留作基础，不破坏既有类名与测试选择器。
- **顶栏与导航**：桌面端胶囊标签带线性图标；**手机端改为底部四项标签栏**，顶栏只留品牌与头像，解决 390px 下顶部导航拥挤。
- **首页**：新增大标题引导区、双入口拍题卡（拍照录入 / 从相册选择）、拖拽提示、三条拍题要点；真题标记改为开关胶囊并补充隐私说明；演示样本改为 4 列紧凑卡片（手机横滑）。
- **图标**：新增零依赖线性 SVG 图标集（`components/Icons.tsx`），替换关键位置的 emoji/符号。
- **无障碍**：按钮与输入补充语义与 `aria-*`，图标按钮 44px 触控热区，焦点可见，尊重 `prefers-reduced-motion`。

### 工具与验证

- 新增 `scripts/preview-mock.mjs`（`pnpm run preview:mock`）：不依赖宿主与模型密钥的离线预览服务，托管 `apps/web/dist` 并 Mock 全部业务接口，便于 UI 走查与截图；`PREVIEW_DELAY_MS` 可模拟慢网络查看进度页。
- 验证：`pnpm --filter @cuoti/web build`（tsc + vite）、`pnpm --filter @cuoti/server typecheck`、`pnpm run test:capture:copy`（30/30 通过）；Playwright 在 1440×900 与 390×844 两档走通「选图 → 框选 → 自动识别 → 确认 → 批改 → 台账 → 复习」，无控制台错误、无横向溢出；合成桌面实拍图验证智能框选输出 53% × 66%。
- 文档：`docs/analysis/2026-12-16-app-analysis.md`（现状分析）、`docs/optimization/2026-12-16-capture-flow-optimization.md`（流程优化说明）、`docs/optimization/2026-12-16-v0.5.0-changes.md`（修改总结）。

## [0.4.5] - 2026-12-14

接入改造：让本仓可被 rdfz.ai 宿主托管，同时不改动任何业务行为。

### 修复：本地构建不可用

- `scripts/build-release.mjs` 不再调用 `pnpm deploy --prod`（Windows 上固定 0xC0000409 崩溃，风险 R3），改为只复制已安装的生产依赖：不跑 install、不重新解析版本、不改 lockfile。
  - 每个真实包独占 `node_modules/packages/pN/node_modules/<包名>` 槽位，依赖以相对链接建在同槽位，sharp 的 `@img/*` 与 libvips 仍然相邻；
  - Windows 使用 junction（不需要开发者模式或管理员权限）；
  - 手工递归复制替代 `fs.cpSync`：本机 Node 22 上，对“目标目录尚不存在”的 `cpSync` 会直接终止进程且没有 JS 异常，导致打包尾段静默失败。
- 新增 `scripts/clean-build.mjs`：构建前删除上次的 `build/server/dist/node_modules`。该目录（约 45MB、含链接）会让 `tsc-alias` 在 Windows 上以 0xC0000409 崩溃，表现为 `pnpm build` 在 server 阶段莫名失败。
- 根 `build` 脚本固定为 `clean-build → web build → server build → build-release`。

### 修复：源码态读不到宿主 SDK

- `apps/server/src/host.ts` 兼容两种布局：优先入口同目录的 `rdfz-runtime/server.cjs`（发布包），回退仓库根目录（源码与测试），缺失时给出可读错误。此前源码态任何触碰运行时（如宿主写锁）的脚本都会 `MODULE_NOT_FOUND`。

### 变更：题库随发布包分发

- `apps/server/src/env.ts` 的题库默认位置改为“打包位置优先”（`<入口目录>/assets/bank/questions.json`），否则回退仓库 `assets/bank`；`BANK_FILE` 仍可显式覆盖。发布包因此自包含，宿主不必外置题库。

### 新增：接入自检

- `scripts/verify-rdfz.mjs`（`pnpm run verify:rdfz`，15 条断言）：发布目录结构、从产物加载 sharp 与 SDK、以临时 `RDFZ_*` 环境启动应用，断言健康检查 200、缺少令牌 403、前缀外路径 404。
- 通过 `child_process` 直接传 env，避开 Git Bash 把 `/api/health` 改写成盘符路径的问题。

### 影响范围

- 只涉及构建/发布与启动路径；业务路由、接口契约、页面、数据格式、身份与权限均未改动。
- 未修改 `rdfz-runtime/server.cjs`（平台 SDK），未引入新依赖，lockfile 无变更。
- 验证：`verify:rdfz` 15/15、`test:pdf` 32、`test:capture:copy` 30、`test:bank:host` 12、`test:bank:import` 9、`test:identity` 6、`test:identity:host` 13、`qa-locate`（`bank_size 945`）、`typecheck` / `web tsc` / `check:secrets` 全绿；`pnpm build` 在 Windows 本地成功产出可托管目录。

## [0.4.4] - 2026-12-13

与独立站 `v0.4.4` 的能力同步版：**新增 PDF 归档**，实现与独立站同源同语义，其余能力保持不变。

### 新增：PDF 归档

- **服务端**：新增 `apps/server/src/modules/pdf/`
  - `math.ts`：LaTeX → **MathML**（`katex` 的 `output:'mathml'`），不依赖 KaTeX 字体文件，无头浏览器里公式不走样；katex 不可用时降级等宽原文。
  - `model.ts`：把批改记录装配成纯数据（封面信息、错因与掌握态统计、逐题步骤/骨架/推导/讲解结论/复习记录），原图缩略图压到 900px 内嵌。
  - `template.ts`：自包含 A4 HTML（内联 CSS/MathML/data URI 图片，无外部资源），只用块级元素与表格保证打印一致。
  - `render.ts`：动态 `import('puppeteer-core')` + 本机浏览器打印；找不到浏览器/超时/报错一律降级为可打印 HTML（`status=html_only`），不抛 500；`content_hash` 剔除 `generatedAt` 后计算，同内容复用同一 `pdf_id`。
- **接口**：新增 `routes/pdf.ts`，注册 `POST /api/pdf/single`、`POST /api/pdf/bundle`、`GET /api/pdf/:id`（下载）、`GET /api/pdf/:id/meta`、`POST /api/pdf/:id/retry`、`DELETE /api/pdf/:id`（软删）。下载按宿主身份重新鉴权，URL 不携带凭证；每人每小时 `PDF_QUOTA_PER_HOUR`（默认 10）次，同一学生的生成请求串行化。
- **前端**：批改页「导出本页 PDF」、台账详情「导出 PDF」、台账勾选「合订 PDF（N 题）」/未勾选时「按筛选导出 PDF」；下载走 `fetch` 取 blob（宿主身份下 `<a href>` 不带同源凭证）。设置面板与本轮范围说明同步为已开放。
- **数据作用域**：产物按学生隔离，落在 `<dataRoot>/pdf/`（新增 `getPdfDir()`）；`findPdfByHash` 同时认 `ok` 与 `html_only`，降级模式下重复点击也不反复重渲染。
- **依赖**：`katex` 正式声明进 `apps/server`（此前只在 web，pnpm 不做跨包提升，CI 干净环境会解析失败），锁文件同步 +3 行。

### 能力开关与文档

- `meta.features.pdf_archive` 由 `false` 改为 `true`。
- README：版本与功能表更新（新增 ⑦ PDF 归档行）、能力对齐表补 P4、环境变量补 `PDF_*`、测试命令补 `test:pdf`、已知限制补「PDF 依赖本机浏览器 + 降级说明」。
- `docs/identity-provider.md` 的「已对齐能力清单」补 PDF 一行。

### 测试

- 新增 `scripts/qa-pdf-host.ts`（`pnpm run test:pdf`，32 条断言）：内容模型、HTML 内容、合规（不含追问原文）、自包含、HTTP 单题导出与下载、幂等、合订与筛选、越权、软删除、降级、配额、产物按作用域落盘。
- 回归：`test:pdf` 32/32、`test:capture:copy` 30/30、`test:bank:host` 12/12、`test:bank:import` 9/9、`test:identity` 6/6、`test:identity:host` 13/13、`qa-locate`（`bank_size 945`）、`typecheck` / `web tsc` / 双端 build / `check:secrets` 全绿。

### 与独立站的差异

- **不迁移**：`websearch.ts` / `agent.ts`（宿主不出网、不持密钥，题库未命中只给模型自解）；`TermsGate`（合规由宿主负责）。
- **渲染器**：与独立站一致采用动态 import，不写进 `apps/server` 依赖；宿主环境没装浏览器时自动降级，功能可用只是少了服务端排版。
- **版本标记**：本仓独立打 `v0.4.4`，与独立站 `v0.4.4` 同号但各自建 tag，代码不同源。

## [0.4.3] - 2026-12-12

与独立站 `v0.4.3` 的能力同步版：按《A → B 能力迁移方案》完成 P2（拍摄、视觉、费曼）与 P3（导出、复制），题库（P1）已在上一版落地。

### 新增

- **拍摄框选（P2）**：`components/CropStep.tsx`；选图后先框选再上传——拖动方框、四角缩放、左/右/180° 旋转、全选；画布高度限制 58vh，手机与桌面都不遮挡按钮。`lib/image.ts` 增加 `loadOriginal` / `rotatedSize` / `cropToPrepared`（裁切 + 旋转 + 降采样 + 重算 phash 与清晰度）。上传表单新增 `cropped` 字段。
- **服务端确定性预处理（P2）**：新增 `lib/normalize.ts::normalizeForVision`——只做 EXIF 摆正 → 裁背景 → 居中补 2% 白边 → 长边 1600，**不做角度猜测**（投影法在真实照片上误判率高，摆正交给拍摄页）。上传响应回 `cropped` / `auto_trimmed` / `normalize_ms` 便于排查。
- **费曼追问预生成（P2）**：新增 `modules/feynman/probe.ts`；首次批改落库时同批生成追问写入 `feynman_probes`（`source=ai`），模型不可用或输出不合格时退回模板（`source=template`），失败不影响批改。网关新增 `feynman_probe` 角色，走宿主 `platformCompletion`。
- **数据导出（P3）**：新增 `routes/export.ts`，`GET /api/export` 只导出本人数据（批改、补做、复习、讲解），说明文案声明不含追问原文与模型密钥；设置面板增加「导出我的数据」。
- **复制错题（P3）**：`POST /api/records/:task_id/copy` 带出题干与标准解，`POST /api/copies/:copy_id/submit` 只收步骤并沿用本题标准解判题；`source=copy` 的记录不新增台账卡片、不新建复习计划，只在详情页「补做记录」里出现；复制记录再复制返回 `400 COPY_OF_COPY`。新增 `CopyView` 与 `#/copy/:id` 路由。

### 变更

- **视觉通道 JSON 加固**：`parseJsonObject` 改为「围栏剥离 → 首个 `{` 切片 → 截断括号补齐」三级尝试，宿主模型输出被 `max_tokens` 截断时不再整单失败；手写识别提示词补齐「按文字实际方向阅读」「禁止在 steps 里嵌套 steps」。
- **追问原文不下发**：费曼会话与台账详情返回的 `q_text` 一律置空，前端改为固定要求文案（「本轮要求」）；追问原文只在服务端作为评分依据与台账留痕。
- `GradingRec` 增加 `source` / `copied_from`；`ConfirmedSolution` 增加 `stem` / `redo_of` / `source`（可选，向后兼容旧数据）。
- **测试基建**：`scripts/lib/host-context.ts` 的 `inject` 在无 body 时不再声明 `content-type: application/json`（否则 Fastify 以「空 JSON body」400 拒绝）。

### 测试

- 新增 `scripts/qa-capture-copy-host.ts`（`pnpm run test:capture:copy`，30 条断言）：上传留痕与预处理、追问降级模板、导出字段、复制判题、复制记录不可再复制、跨 studentId 交叉隔离。

### 验收

`typecheck` / `web tsc` / `check:secrets` / `qa-bank-host 12` / `qa-bank-import-host 9` / `qa-identity 6` / `qa-identity-host 13` / `qa-locate`（`bank_size 945`）/ `qa-capture-copy-host 30` 全绿；`web build` 与 `server build` 通过（Windows 下不跑 `pnpm deploy`，见风险 R3）。

## [0.4.1-rdfz.1] - 2026-12-12

首个独立发布的 rdfz 集成版，由原仓库 PR #4（V0.4.1 基线）拆出，独立成仓便于按宿主需求演进。

### 重构

- **抽出身份契约 `IdentityProvider`**（`apps/server/src/identity.ts`），与独立站共用同一份接口：
  - `HostIdentityProvider`（`identity/host.ts`）：从课件上下文 `context.student` 映射 `user_id`，不按邮箱/姓名认领旧数据；
  - `requireUser()` 改为经 provider 解析，解析失败统一 `401`；无请求上下文时返回 `null` 而不是抛异常。
- `host.ts` 的宿主 SDK 改为**惰性加载**：模块被 import 不再立即读取 `rdfz-runtime/server.cjs`，测试与 CLI 可直接运行。

### 修复

- CI 类型检查失败（`apps/server/src/index.ts`）：`HTTPMethods` 联合类型不匹配、`app.inject` 返回值被解析成链式交叉类型；改为按 light-my-request 实际结构断言 `statusCode/rawPayload`。

### 测试

- 新增 `scripts/qa-identity.ts`（通用契约，6 条断言）：注册、可替换；宿主模式自动跳过 JWT 组。
- 新增 `scripts/qa-identity-host.ts`（宿主专属，13 条断言）：正常学生、访客命名空间、缺 student/dataScope/studentId、`requireUser` 401。
- 依赖邮箱登录的 9 个用例（`e2e`/`e2e-users`/`qa-fixes` 等）加入**宿主模式守卫**：检测到 `/api/auth/login` 返回 410 时打印原因并跳过，退出码 0。
- 测试默认端口统一为 `8790`，与文档一致。

## [0.4.1] - 2026-12-06

按《错题本 V4 缺陷修复需求单》修复 25 条缺陷（P0 3 条、P1 13 条、P2 9 条）。

### 判题与掌握态（P0）

- **BUG-01** 比较符归一化后严格比对（`> < ≥ ≤ ≠ =`），方向不一致直接判 `wrong`；新增“结论一致性”校验：标准答案与学生结论都投影到变量关系（`b>a>1>c` 与 `b>a>c` 视为同一结论），方向不符时不得判 `correct`。
- **BUG-02** 掌握态以 `review_states` 为唯一数据源，支持单轮会话（`rounds_planned=1`）；台账/详情/筛选复用同一 `stateOf`。
- **BUG-03** 复做串题防护改为校验「批改记录的 `confirm_id` 是否本次提交」，不一致返回 `409 CONFIRM_MISMATCH`。

### 数据一致性（P1）

- **BUG-04** 未到期返回 `409 NOT_DUE`；同一 `confirm_id` 重复提交返回上次结果，不新增 attempt、不推进 stage。
- **BUG-05** `POST /api/grade` 以 `confirm_id` 幂等，重复调用返回同一 `task_id`。
- **BUG-06** 存储写入合并：内存变更 → `setImmediate` 合并落盘；快照前备份 `db.json.bak`；失败指数退避并返回 `503 STORAGE_BUSY`；备注改追加日志（`notes.journal`）保证接口返回即耐久；任务进度仅内存更新；`DATA_DIR` 进程锁；退出前 flush。
- **BUG-07** 服务端按 `content-length` + 流式截断双重校验，超限 `413 FILE_TOO_LARGE`；前端原图 >12MB 直接提示。
- **BUG-08** 上传一律 `sharp` 解码并重编码 JPEG（长边 1800，q88）；仅接受 JPEG/PNG/WebP，SVG/HEIC `415`；回显固定 `image/jpeg` + `nosniff`。
- **BUG-09** 取消 `?token=` 通用凭证；图片改用 5 分钟 HMAC 签名地址（绑定 image_id + user），过期/篡改 `403`。
- **BUG-10** 新增 `token_version` 与 `POST /api/auth/logout`；refresh 轮换（旧 refresh 立即失效）；access 缩短至 30 分钟；生产环境缺 `JWT_SECRET` 拒绝启动。
- **BUG-11** 登录 5 次/分 + 20 次/时 + 10 次失败锁 15 分钟，超限 `429` 带 `Retry-After`；注册 3 次/时（`REGISTER_RATE_PER_HOUR` 可配），响应体对已注册/未注册完全一致。
- **BUG-12** 台账 `days` 缺省 0（不限），统计与分组基于全量，新增 `total_all/total_filtered`。
- **BUG-15** 移除真题 451 分支（`MODEL_EXAM_POLICY` 默认 `allow`），文案改为“仍会发送至第三方模型”。
- **BUG-19** `sample_id` 白名单 + 样本文件 sha256 校验；样本走原图直传，避免客户端重编码导致绑定失效。

### 列表、路由与体验（P2）

- **BUG-13** 新增台账详情页（`#/ledger/:id`）与只读批改页（`#/grade/:id`）；删除未挂载的 `RecordsView`。
- **BUG-14** 补齐 192/512/maskable 图标；SW 导航 network-first、哈希资源 cache-first、缓存名带构建版本、离线回退随 scope；更新后提示刷新。
- **BUG-16** 台账/复习/记录统一 `limit`（默认 20，≤50）+ `offset` + `has_more`，前端“加载更多”。
- **BUG-17** hash 路由（`#/flow`、`#/ledger/:id`、`#/grade/:id`、`#/review`、`#/feynman/:id`、`#/bank`）；批改完成写 URL，刷新可复原；确认页有未提交编辑时切换视图/关闭页面会二次确认。
- **BUG-18** 费曼页先查 `by-grade`，有会话直接展示结论，只有“再检验一次”才新建。
- **BUG-20** CORS 改 `CORS_ORIGINS` 白名单；补 CSP（含 `font-src data:`）、`X-Frame-Options`、`Referrer-Policy`、`nosniff`，HTTPS 下加 HSTS。
- **BUG-21** 凭据错误返回 `401 BAD_CREDENTIALS`。
- **BUG-22** 解锁失败与“确实为空”分开，失败可重试；备注保存失败保留输入并提示。
- **BUG-23** 缺失静态资源与未知非根路径返回 404；非法 `subject` 返回 `400 UNKNOWN_SUBJECT`。
- **BUG-24** 台账行内不再重复徽章；操作按钮横排换行。
- **BUG-25** 文案/版本/能力开关对齐：五通道、JSON 存储、`review_scheduling` 与 `feynman_followup` 置真。

### 测试

- 新增 `scripts/qa-fixes.ts`（37 条断言）、`qa-review.ts`（到期与幂等，自启隔离实例）、`qa-state.ts`（掌握态规则）、`qa-full-loop.ts`（8 样本 ①→⑥）、`bench-store.ts`（5000 条写入基准）。
- `e2e-users.ts` 适配注册受理态契约；`qa-ui.ts` 适配台账详情与只读批改页。

### 已知缺口

- 5000 条 / 7.7MB 下，备注接口 P95 11.9ms、20 并发 92.6ms、写盘期间事件循环最大延迟 21ms；整库快照仍在主线程（后台任务），未拆 worker。
- 502 条记录的 26 页翻页未做端到端造数验证，只验证了 `limit/offset/has_more` 语义。
- 断网下的解锁失败提示、iOS Safari / Android Chrome / 微信内真机 PWA 安装未在真机验证。

## [0.4.0] - 2026-12-05

### 变更

- 存储层由 SQLite 改为 JSON 文件：全量内存 + 临时文件原子改名；多记录写操作单批次落盘，保持原有同步接口不变。
- 移除 `better-sqlite3` 及建表 SQL，运行时依赖全部为纯 JS 或官方预编译二进制。
- 构建改为 `tsc + tsc-alias`：一次 `pnpm run build` 产出前端静态目录与独立后台包 `build/server/`，可在源码树外 `node dist/index.js` 启动。
- 包管理迁移到 pnpm workspaces；CI 改为 `pnpm install --frozen-lockfile`。
- 新增 `BASE_PATH` 部署基址，联动 Vite base、Fastify 前缀、前端 API、静态资源、manifest 与 Service Worker。
- `PORT` 默认 8790；`HOSTNAME` 作为 `HOST` 别名（仅显式可绑定地址生效）。
- 新增 `scripts/export-sqlite-to-json.mjs`，只读导出旧库，支持一次迁移。

### 校验

- `typecheck`、`build`、`check:secrets`、`test:e2e`、`test:users`、`test:errors`、`test:v4`、`test:ui` 全部通过。
- 独立后台包在 `/v4` 基址下验证：health、页面、assets、manifest、样本图均 200。

## [0.3.0] - 2026-11-29

### 新增

- F2 智能自适应：`useLayoutTier`（断点 + pointer + 触控点 + 性能分档）、`styles/breakpoints.css`（44px 触控、手机底部操作条）。
- F3 页内取景（B 通道）：`getUserMedia` 取景、canvas 抓帧、手电开关、3 分钟上限、离开页面释放视频流；仅触屏小屏显示，失败自动隐藏。
- `nginx/routes.conf`：`/` 与 `/v4/` 灰度分流、`/api` 反代。

### 未完成

- F1 跨端同步：缺少 `questions.row_version/updated_at` 变更源，且 refresh 为无状态 JWT、无法按设备吊销；需先改认证与题库模型，本轮不冒险落地。

### 校验

- `npm run build`、`npm run check:secrets` 通过。
- 375 / 1440 两档：无横向溢出；375 显示页内取景入口，1440 隐藏。

## [0.2.0] - 2026-11-29

### 新增

- ⑤ 艾宾浩斯复习：1/2/4/7/15/30 调度、做错重置、今日清单、原地复做。
- 节点级判题：`pass_criteria` 前置，`rule / verify / compare` 三档降级，记录 `judge_mode`，无判据标 `no_rubric`。
- ⑥ 费曼两轮：模板只填槽、听众视角、术语闸门、四维评分、`effective_verdict` 回写。
- ⑮ 错题台账：三态、七类错因筛选、统计条、复习/检验/详情联动。
- 语音作答：`MediaRecorder` 录音 ≤60s → ASR → 回填可编辑文本。
- SymPy 等价判定，失败降级 LLM。
- 模型五通道探活；OCR 输出适配层；空白图与退化输出拦截。
- PWA 应用外壳缓存（`/api` 不缓存）。

### 变更

- 印刷体通道由 PaddleOCR-VL-1.5 替换为 DeepSeek-OCR（首响应从 50–91s 降至 0.3–1.0s）。
- 上传增加图片内容校验，拒绝"文本改名 .png"。

### 修复

- 识别结果退化（重复 `}`）时不再进入下游，自动切换视觉兜底。
- 空白图片不再触发模型编造题干。

### 文档

- 新增 `docs/ocr-replacement-verification.md`、`CONTRIBUTING.md`、`CHANGELOG.md`。
- README 重写为仓库首页，补充截图、目录结构、使用说明与已知限制。

## [0.1.0] - 2026-11-27

### 新增

- ① 拍照上传、② 双通道识别、②b 强制确认、③ 题库定位、④ 首次批改。
- 多用户邮箱登录与数据隔离；SQLite（WAL）存储。
- 8 条标注演示样本与题库/知识脉络。
