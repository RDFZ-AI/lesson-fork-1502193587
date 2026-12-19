# 错题本 · 费曼融合

> 拍一张错题照片，走完「识别 → 确认 → 定位 → 诊断 → 复习 → 重讲」的完整闭环。

[![version](https://img.shields.io/badge/version-0.5.8-8a4b2a)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-2f6f4e)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-3c6e9f)](package.json)

**当前版本：V0.5.8**（上游同步版：代码与来源仓库 `john-BJ/feynman-study-wrongnotebook-main` 保持一致，包含 v0.5.0 体验重构与 2026-12-18 宿主接入更新）

> **这是集成仓，不是独立站。** 本仓库面向 rdfz.ai 课件运行时：
> 身份由宿主注入（`sessionUser`），没有邮箱登录、注册与自建令牌，
> `/api/auth/{register,login,refresh,logout}` 一律返回 `410 HOST_IDENTITY_REQUIRED`。
> 独立部署版本在 `john-BJ/-` 仓库，两者共用同一份 `IdentityProvider` 契约
> （见 [docs/identity-provider.md](docs/identity-provider.md)）。

面向高中理科错题的 Web 应用。核心不是"给答案"，而是把一道错题拆成可追溯的步骤，定位**第一处偏离标准解的步骤**，再通过间隔复习与费曼式重讲验证是否真的掌握。

## V0.5.8 同步说明（2026-12-19）

- **同步来源**：`john-BJ/feynman-study-wrongnotebook-main` 仓库 `main` 分支（提交 `802864a`），本仓库代码树与该仓库保持一致。
- **同步内容**：v0.5.0 体验重构（拍题录入一次确认自动识别、智能框选与照片质检、统一识别进度页、全站视觉刷新）与 2026-12-18 宿主接入更新（`store/db.ts` 请求快照合并写回、`AGENTS.md` 接入说明、`LoginView.tsx` 等）。
- **新增文件**：`apps/web/src/components/Icons.tsx`、`apps/web/src/styles/theme.css`、`scripts/preview-mock.mjs`、`docs/analysis/` 与 `docs/optimization/` 下 3 篇文档、`docs/screenshots/v05-*.png` 12 张截图。
- **版本标记**：`package.json`、`apps/server/package.json`、`apps/web/package.json` 由 `0.5.0` 更新为 `0.5.8`；同时清理了根 `package.json` 中重复的 `preview:mock` 脚本键。
- 完整变更清单见 [CHANGELOG.md](CHANGELOG.md) 的 `[0.5.8]` 条目。

## v0.5 体验升级（2026-12-16）

- **拍题录入**：选图 → 自动智能框选 + 照片质检 → 点「识别这道题」→ 自动上传并识别 → 回显确认。取消识别前的二次点击与中间预览卡；失败保留照片，一键重试。
- **视觉刷新**：暖纸墨色设计变量重定、统一圆角/阴影/焦点态；桌面胶囊导航 + 手机底部标签栏；首页改为「拍照录入 / 从相册选择」双入口拍题卡与紧凑样本区。
- **文档**：[现状分析](docs/analysis/2026-12-16-app-analysis.md) · [拍题录入流程优化说明](docs/optimization/2026-12-16-capture-flow-optimization.md) · [v0.5.0 修改总结](docs/optimization/2026-12-16-v0.5.0-changes.md)
- **离线预览**：`pnpm --filter @cuoti/web build && pnpm run preview:mock` → <http://127.0.0.1:8790>（无需宿主与模型密钥；`PREVIEW_DELAY_MS=3000` 可观察识别进度页）。

## 项目简介

传统错题本的问题在于"抄了不看、看了不懂、懂了不牢"。本项目把一次错题处理拆成四个阶段：

1. **拍照上传**：客户端做 EXIF 方向校正与降采样，服务端去重后入库。
2. **双通道识别**：印刷体通道读题干与公式，视觉通道读手写步骤，两路结果互校。
3. **强制确认**：识别结果必须经学生逐条确认才进入下游，服务端不存在"置信度高就跳过"的分支。
4. **定位与诊断**：在题库中定位题目与知识点；命中则给出标准解与首错步，未命中则显式标注"模型独立解答"。

在此之上补齐了 **⑤ 艾宾浩斯复习**、**⑥ 费曼两轮重讲**、**⑮ 错题台账**，形成可回访的学习闭环。

## 使用场景

| 场景 | 用法 |
|---|---|
| 日常错题整理 | 手机拍一张错题，完成识别与确认，自动进入复习队列 |
| 考前复盘 | 台账按错因/掌握态筛选，优先处理「待加强」与逾期题 |
| 口头检验 | 在批改页点「讲给同学听」，用两轮费曼重讲验证是否真懂 |
| 错因统计 | 按七类错因查看分布，定位高频失误类型（如公式误用、跳步） |
| 私有化部署 | 构建独立后台包，放到校内服务器/子目录，模型密钥只留在服务端 |

适合高中理科（当前题库聚焦数学的指数/对数）单题深度处理；不适合整卷扫描、题库管理后台等批量场景。

## 设计约束

- **不确定即标注**：低置信、未检索到、无法判定都是合法输出；证据不足时给依据、不下结论。
- **不编造**：无判据的节点标 `no_rubric`；题库未命中时标 `provenance`，不伪装成官方解析。
- **错因单一**：主标签固定七选一（概念误用 / 条件遗漏 / 公式误用 / 符号错误 / 跳步 / 计算失误 / 审题偏差），自由补充仅本人可见、不入统计。
- **公式保真**：统一输出 LaTeX，交 KaTeX 渲染；坏公式降级为源码 + 提示，不使页面崩溃。
- **密钥只存服务端**：前端不直连模型，统一经 BFF → 网关调用。

## 功能

| 阶段 | 能力 | 说明 |
|---|---|---|
| ① 拍照 | 相册/相机上传、拖拽、**框选摆正** | 单张 ≤12MB；选图后拖动方框只圈住本题，可左/右/180° 旋转；服务端按 EXIF 摆正、裁背景、居中补白边、长边 1600 |
| 页内取景（B） | 触屏小屏可选通道 | `getUserMedia` + canvas 抓帧；能力不可用则隐藏；离开页面释放视频流 |
| 设备适配 | 一套代码三档布局 | 断点 768/1024 + pointer + 触控点；手机底部操作条、44px 触控目标 |
| ② 识别 | 双通道并行 | 印刷体 + 手写两路，冲突按 bbox 重叠互校；宿主模型的 JSON 输出做围栏剥离与截断修复 |
| ②b 确认 | 强制回显确认 | 服务端三重校验（`CONFIRM_REQUIRED` / `CONFLICT_UNRESOLVED` / `STALE_CONFIRM`） |
| ③ 定位 | 题库检索 + 未命中自解 | 命中给知识点与标准解；未命中标注"模型独立解答"并可继续 |
| ④ 批改 | 答案 / 方法 / 3–7 步骨架 / 首错步 / 主标签 | 完整推导默认收起，确认后解锁；同批生成费曼追问（AI 优先、模板兜底，原文不下发） |
| ⑤ 复习 | 艾宾浩斯 1/2/4/7/15/30 | 做错重置；复做复用「识别→确认」链路；节点级 `rule / verify / compare` 三档判题 |
| ⑥ 费曼 | 固定 2 轮：自查讲解 → 同点重讲 | 追问原文只进台账、不下发前端；模板只填槽、术语闸门、四维评分；仅第 2 轮 `effective_verdict` 回写掌握态 |
| 题库 | 数据文件 + 导入/回滚 | `BANK_FILE` 存放（当前 937 题），预检/提交/回滚全程可审计；`/api/admin/bank/*` 用 `ADMIN_TOKEN` 鉴权 |
| 复制错题 | 同题新作答 | 题干带出、只补步骤、沿用本题标准解；不新增台账卡片与复习计划 |
| 数据导出 | 带走自己的记录 | `GET /api/export`，只导本人数据；图片仍按宿主身份鉴权，导出不含追问原文与密钥 |
| ⑦ PDF 归档 | 单题导出 / 勾选合订 | 服务端渲染 A4 归档：封面 + 错因与掌握态统计 + 逐题（原图缩略、学生步骤、首错步高亮、标准骨架、完整推导、答案、判定依据、讲解结论、复习记录）+ 免责声明；公式转 MathML，不依赖 KaTeX 字体；同内容按 `content_hash` 复用，不重复渲染；无渲染器时降级为可打印 HTML |
| ⑮ 台账 | 三态 + 七类错因筛选 | 已掌握 / 待加强 / 未判定；支持复习、检验、详情联动、补做记录 |
| 语音 | 录音转写 | `MediaRecorder` ≤60s → ASR → 回填可编辑文本 |
| 身份 | 宿主注入，无自建账号 | 所有查询按 `owner_id`（`platform:[kind,schoolId,studentId]`）隔离 |
| PWA | 应用外壳缓存 | Service Worker 只缓存静态外壳，`/api` 一律绕过 |

**尚未实现**：⑭ 整卷批量导入、双路检索互校、家长/学生多档案、F1 跨端同步（协议依赖 `questions` 表与可吊销 refresh，见「已知限制」）。同类题推荐入口在界面中置灰，不以静态页充数。

## 与独立站的能力对齐（P0–P3）

按《A → B 能力迁移方案》分四批移植，每批一个独立 commit，可单独 `git revert`。

| 批次 | 内容 | 状态 |
|---|---|---|
| P0 | `buildApp()` 与启动解耦；`scripts/lib/host-context.ts`（`asStudent` 造宿主上下文 + 数据作用域） | ✅ 已完成 |
| P1 | 题库数据化（`BANK_FILE`）、批量导入/回滚、`/api/admin/bank/*`、937 题入库 | ✅ 已完成 |
| P2 | 拍摄框选（`CropStep` + `cropToPrepared`）、服务端 `normalizeForVision`、视觉 JSON 加固、费曼追问预生成 | ✅ 已完成 |
| P3 | 数据导出（`/api/export`）、复制错题（`/api/records/:id/copy` + `/api/copies/:id/submit`） | ✅ 已完成 |
| P4 | PDF 归档：`modules/pdf/{math,model,template,render}` + `routes/pdf.ts`；批改页 / 台账详情 / 台账合订三处入口 | ✅ 已完成（v0.4.4） |

**明确不迁移**（与宿主身份模型冲突）：

| 能力 | 原因 |
|---|---|
| 图片 HMAC 签名 | 宿主每请求鉴权，签名链接会变成可绕过的身份凭证；本仓库 `signImagePath` 保持返回 `/api/images/:id` |
| 自建模型网关/密钥 | 模型选择、超时、重试由宿主 `platformCompletion()` 决定，本仓库不持有任何模型密钥 |
| 未命中联网取证 / 自解自检 | 宿主环境通常禁止出网，且需要外部搜索 key |
| 用户协议勾选 | 账号与合规由宿主负责，本仓库只保留 `docs/legal/terms-v1.md` 备查 |

> 双仓同步约定：每批迁移后更新本表与 [docs/identity-provider.md](docs/identity-provider.md) 的「已对齐能力」清单，避免业务漂移。

## v0.4 平台接入改造

| 项 | 变化 |
|---|---|
| 存储 | JSON 文件（`data/db.json`）：全量内存 + 追加日志 + 临时文件原子改名；判题回写、复习重置等多记录操作单批次落盘 |
| 依赖 | 移除 `better-sqlite3` 原生模块；运行时依赖全部为纯 JS 或官方预编译（sharp） |
| 构建 | `pnpm run build` 一次产出前端静态目录与独立后台包 `build/server/`；后台由 tsc 编译，源码树外 `node` 可启动 |
| 包管理 | npm workspaces → pnpm workspaces；CI 使用 `pnpm install --frozen-lockfile` |
| 配置 | `PORT` 默认 8790；`HOSTNAME` 作为 `HOST` 别名（仅可绑定地址生效）；`BASE_PATH` 联动页面、API、静态资源与 PWA |
| 迁移 | `scripts/export-sqlite-to-json.mjs` 只读导出旧库，原 `app.db` 保留 |

## v0.3 迭代内容（F2 / F3）

| 项 | 状态 | 落地 |
|---|---|---|
| F2 智能自适应 | 已实现 | `features/responsive/useLayoutTier.ts` + `styles/breakpoints.css`；断点/pointer/触控点判定，手机底部操作条、44px 触控目标 |
| F3 页内取景（B 通道） | 已实现（单张） | `features/capture/CameraCapture.tsx`；仅触屏小屏显示，能力不可用自动隐藏，卸载/切后台释放视频流，3 分钟上限 |
| F1 跨端同步 | 未实现 | 依赖 `questions` 表与可吊销 refresh；本轮不修改认证模型，避免半套同步破坏判题快照 |

F3 的多页连续拍摄需要 ⑭ 批量导入承载；在 ⑭ 落地前，取景队列只使用所选一张，其余不落库。

## 界面

| 确认页（桌面） | 批改页（桌面） |
|---|---|
| ![确认页](docs/screenshots/confirm-desktop.png) | ![批改页](docs/screenshots/grade-desktop.png) |

| 台账（桌面） | 费曼重讲（桌面） |
|---|---|
| ![台账](docs/screenshots/ledger-desktop.png) | ![费曼](docs/screenshots/feynman-desktop.png) |

<p align="center">
  <img src="docs/screenshots/confirm-mobile.png" width="260" alt="确认页移动端" />
  <img src="docs/screenshots/ledger-mobile.png" width="260" alt="台账移动端" />
</p>

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 18 + Vite 5 + TypeScript，KaTeX 渲染公式 |
| 后端 | Fastify 4（BFF + 静态托管），TypeScript |
| 存储 | JSON 文件（全量内存 + 临时文件原子改名），图片落本地目录 |
| 模型 | 硅基流动（DeepSeek-OCR / DeepSeek / ASR）+ 智谱（GLM-5.3-Flash） |
| 判题 | SymPy 符号等价判定（可选依赖），失败降级 LLM |
| 测试 | tsx 脚本 + puppeteer-core（复用系统 Edge/Chrome） |

## 快速开始

**环境要求**：Node.js ≥ 20；可选 Python 3 + SymPy（用于答案等价判定）。

```bash
git clone git@github.com:john-BJ/-.git cuoti-feynman
cd cuoti-feynman
pnpm install --frozen-lockfile                 # 严格按锁文件安装
cp .env.example .env   # 不填密钥则自动进入演示模式
pnpm run dev            # 前端 5173 + BFF 8790
```

打开 <http://localhost:5173>，使用演示账号：

```
demo@cuoti.local / demo1234
```

生产模式（单进程同时托管 API 与前端）：

```bash
pnpm run build
pnpm start              # http://127.0.0.1:8790
```

### 独立后台包

一次 `pnpm run build` 产出：

- `apps/web/dist`：前端静态产物
- `build/server/`：独立后台（`dist/` + 运行时 `package.json` + `public/`，含样本与全部静态资源）

```bash
cd build/server
pnpm install --prod
node dist/index.js        # 只读运行时依赖，不依赖源码树
```

子目录部署：构建与启动使用同一个 `BASE_PATH`，Nginx 参考 `nginx/routes.conf`。

```bash
# Linux / macOS
BASE_PATH=/v4 pnpm run build && BASE_PATH=/v4 pnpm start

# Windows PowerShell
$env:BASE_PATH='v4'; pnpm run build; pnpm start

# Git Bash 不要写前导斜杠（会被转成 Windows 路径）
BASE_PATH=v4 pnpm run build && BASE_PATH=v4 pnpm start
```

### SQLite → JSON 导出（一次性）

```bash
node scripts/export-sqlite-to-json.mjs --db data/app.db --out data/db.json
```

只读源库，不改动 `app.db`；已存在目标需加 `--force`。工具不随独立包发布。

### 接入真实模型

1. 在 `.env` 填入 `SILICONFLOW_KEY_OCR`、`SILICONFLOW_KEY_DEEPSEEK`、`ZHIPU_KEY_GLM`（ASR 另需 `SILICONFLOW_KEY_ASR`）。
2. 重启服务，登录后在「设置 → 模型连接」点一次测试，确认五个通道状态。
3. `PROVIDER_MODE=auto` 时有密钥即走真实模型；`mock` 强制演示样本；`live` 强制真实通道。

未配置密钥时，上传演示样本可完整走通全流程；非样本图片会明确提示"演示模式未绑定样本"。

### SymPy（可选）

```bash
python -m pip install sympy antlr4-python3-runtime==4.11
```

未安装时等价判定自动降级为 LLM，不影响主流程。

## 使用说明

1. **上传**：点「拍照」或拖入图片；可勾选"本题来自真题/考试原卷"，勾选后仅作为来源标记，图片与文本仍会发送至第三方模型处理。
2. **识别与确认**：等待双通道识别完成，逐条核对题干与手写步骤；有冲突必须裁定，未确认不能进入下一步。
3. **定位与批改**：确认后自动检索题库；查看首错步、错因标签与完整推导。
4. **复习**：批改完成即进入艾宾浩斯队列（次日首次复习）；「今日复习」中可原地复做。
5. **费曼**：在批改页点「讲给同学听」，两轮后给出掌握判定并回写台账。
6. **台账**：按错因、掌握态筛选，查看统计与单题详情。

## 目录结构

> 仓库没有独立旧站：`apps/web` 即当前主应用。迭代说明 §3.1 的 `/v4/` 入口以 `nginx/routes.conf` 的路径前缀 + `src/features/` 分层落地，不复制旧组件（避免双维护）。

```text
.
├── apps/
│   ├── server/                 # Fastify BFF
│   │   ├── public/samples/     # 8 张演示样本（标注真值）
│   │   └── src/
│   │       ├── bank/           # 题库、知识脉络、样本定义
│   │       ├── gateway/        # 模型网关（mock / live、重试、脱敏、探活）
│   │       ├── grade/          # 批改与步骤对齐
│   │       ├── locate/         # 题目定位与未命中自解
│   │       ├── merge/          # 双通道互校
│   │       ├── modules/        # 等价判定、判题、费曼、OCR 适配
│   │       ├── routes/         # auth / flow / records / review / feynman / ledger / asr / models / meta
│   │       └── store/          # JSON 存储访问层（保持原同步接口）
│   └── web/                    # React SPA
│       ├── public/             # favicon、manifest、Service Worker
│       └── src/
│           ├── components/     # 图像框选、步骤卡、设置面板等
│           ├── features/       # 本轮迭代：capture（页内取景）/ responsive（布局分档）
│           ├── pages/          # 登录 / 上传 / 识别 / 确认 / 批改 / 台账 / 复习 / 费曼
│           ├── store/          # 流程状态机
│           └── styles/         # 设计变量、页面样式、断点规范
├── build/server/               # 构建产物（gitignore）：独立后台包
├── docs/                       # 设计与验证文档 + 截图
├── nginx/routes.conf           # / 与 /v4/ 灰度分流、/api 反代
├── scripts/                    # 样本生成、端到端与 UI 走查、OCR 验证、数据导出
├── .env.example
├── .github/workflows/ci.yml
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE
├── package.json                # pnpm workspaces 根
├── pnpm-workspace.yaml
└── pnpm-lock.yaml
```

## 接入 rdfz.ai（构建与运行）

本仓是 rdfz.ai 课件应用（shared 模式）：身份、数据作用域与模型均由宿主注入，仓库不自建登录、不直连供应商。接入只涉及**构建产物布局与启动配置**，业务路由、页面与数据格式不变。

### 产物布局

`pnpm run build` 产出 `build/server/dist`，该目录自包含，平台整体复制即可：

| 内容 | 说明 |
|---|---|
| `index.js` | 服务入口，调用 `runtime.startLessonApplication(handler)` |
| `rdfz-runtime/server.cjs` | 平台提供的宿主 SDK（本仓不含实现，仅随包分发） |
| `node_modules/` | 只复制已安装的生产依赖：不跑 install、不重新解析版本、不改 lockfile；真实包名 + 同槽位相对链接，保证 sharp 能找到相邻的 `@img/*` 与 libvips |
| `assets/bank/questions.json` | 随包题库；宿主运行时默认读它 |
| `package.json` | 入口包元信息（`type: module`） |

前端 `apps/web/dist`（含 `samples/`）由平台复制到 `public/`，入口目录复制到 `server/`。

### 宿主运行所需环境变量

| 变量 | 说明 |
|---|---|
| `PORT` | 宿主下发的监听端口（只绑 `127.0.0.1`） |
| `RDFZ_LESSON_ID` | 课件 ID；对外前缀为 `/lesson-app/<id>/` |
| `RDFZ_APPLICATION_TOKEN` | 宿主与应用的共享令牌；缺失时应用拒绝启动，所有请求须带 `x-rdfz-application-token` |
| `RDFZ_OPUS_ROOT` | 课件资源根 |
| `RDFZ_SCHOOL_DATA_ROOT` | 学校数据根；学生数据落在其下 |
| `RDFZ_APPLICATION_HEALTH_PATH` | 健康检查相对路径（如 `/api/health`），宿主拼接前缀后探测 |

### 本地验证接入

```bash
pnpm run build
pnpm run verify:rdfz
```

`verify:rdfz` 检查发布目录结构、从产物中加载 `sharp` 与 SDK，再用临时 `RDFZ_*` 环境启动应用并断言：健康检查 200、缺少令牌 403、前缀外路径 404。全部通过即说明发布包可被宿主托管。

> Windows 的 Git Bash 会把 `/api/health` 这类值改写成盘符路径；验证脚本用 `child_process` 直接传 env，绕开该问题。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8790` / `127.0.0.1` | 服务监听地址 |
| `HOSTNAME` | 空 | `HOST` 的别名；仅当值为可绑定地址（`0.0.0.0` 等）时优先，容器默认主机名不参与 |
| `BASE_PATH` | `/` | 部署基址；同时驱动 Vite base、API 前缀、静态资源与 PWA scope |
| `DATA_DIR` | `data` | JSON 数据库、上传原图、任务快照 |
| `JWT_SECRET` | 空 | 生产必须设置 |
| `PROVIDER_MODE` | `auto` | `auto` / `mock` / `live` |
| `LLM_TIMEOUT_SEC` | `120` | 文本/视觉模型超时 |
| `OCR_TIMEOUT_SEC` | `25` | 印刷体通道超时 |
| `MODEL_OCR` | `deepseek-ai/DeepSeek-OCR` | 印刷体模型；换模型只改这一行 |
| `MODEL_GLM` | `GLM-5.3-Flash` | 手写识别模型 |
| `MODEL_DEEPSEEK` | `deepseek-ai/DeepSeek-V4.1-Flash` | 批改/推理模型 |
| `MODEL_ASR` | `XingChenAGI/XingChenASR-V3.2-Ultra` | 语音转写 |
| `MODEL_EXAM_POLICY` | `block` | 真题不送生成式模型 |
| `FEYNMAN_TEMPLATE_VERSION` | `feynman-tpl-2.0.0` | 与问句一起落库 |
| `BANK_FILE` | `assets/bank/questions.json` | 题库数据文件（公共资产，随代码入库，不按学生分作用域）；缺失时降级为 8 道内置演示题 |
| `PDF_RENDERER` | `chrome` | `chrome`=用本机 Chrome/Edge 出真 PDF；`html`=只产可打印 HTML |
| `PDF_CHROME_PATH` | 空 | 显式指定浏览器可执行文件；空则按 Edge/Chrome 常见路径探测 |
| `PDF_FONT_FAMILY` | 微软雅黑 / 苹方 / Noto | 归档正文字体族 |
| `PDF_TIMEOUT_SEC` | `30` | 单次渲染超时 |
| `PDF_MAX_ITEMS` | `50` | 单份合订最多题数 |
| `PDF_QUOTA_PER_HOUR` | `10` | 每人每小时生成次数上限 |
| `PDF_INCLUDE_IMAGES` | `1` | 是否内嵌学生原图缩略图（`0` 关闭） |
| `ADMIN_TOKEN` | 空 | `/api/admin/bank/*` 的调用令牌；未配置时该组接口返回 503 |
| `BANK_IMPORT_DIR` | `data/bank/inbox` | 题库导入的路径白名单，导入文件必须在此目录内 |
| `BANK_BACKUP_DIR` | `data/bank/backups` | 导入前自动备份的落点 |
| `BACKUP_KEEP` | `10` | 备份保留份数 |
| `MAX_IMPORT_MB` / `MAX_IMPORT_COUNT` | `50` / `5000` | 单次导入的体积与题数上限 |
| `BASE_PATH` | `/v4` | 课件挂载基址；驱动前端 base 与题图 URL 前缀 |
| `LOG_LEVEL` | `info` | 日志级别 |
| `RDFZ_LESSON_ID` / `RDFZ_APPLICATION_TOKEN` | 由宿主注入 | 课件 ID 与共享令牌；缺失时应用不启动 |
| `RDFZ_OPUS_ROOT` / `RDFZ_SCHOOL_DATA_ROOT` | 由宿主注入 | 课件资源根与学校数据根 |
| `RDFZ_APPLICATION_HEALTH_PATH` | `/api/health` | 健康检查相对路径（平台拼前缀后探测） |

配置示例（本地演示模式，不调用模型）：

```dotenv
PORT=8790
HOST=127.0.0.1
DATA_DIR=data
BASE_PATH=/
PROVIDER_MODE=mock
JWT_SECRET=dev-only-change-me
```

接入真实模型时至少补 `SILICONFLOW_KEY_OCR`、`SILICONFLOW_KEY_DEEPSEEK`、`ZHIPU_KEY_GLM`；子目录部署再加 `BASE_PATH=/v4`。

完整模板见 [`.env.example`](.env.example)。密钥只从服务端读取，`pnpm run check:secrets` 会扫描构建产物。

## 测试与校验

```bash
pnpm run typecheck      # TypeScript
pnpm run build          # 服务端类型检查 + 前端构建
pnpm run check:secrets  # 扫描构建产物中的密钥与上游域名

pnpm run test:e2e       # ①→④ 主链路，8 条样本（需先启动服务）
pnpm run test:users     # 多用户隔离
pnpm run test:ui        # 1440 / 375 两档 UI 走查
pnpm run test:errors    # 异常态
pnpm run test:v4        # 台账 + 费曼两轮
pnpm run test:ocr       # OCR 准确率、耗时、退化率与异常态
pnpm run test:fixes     # 缺陷回归（BUG-01…BUG-25，37 条断言）
pnpm run test:review    # 复习到期与幂等（自启隔离实例）
pnpm run test:full      # 8 条样本 ①→⑥ 全流程
pnpm run test:bench     # 5000 条数据下的写入基准

# 宿主模式（无登录）：直接注入 lessonRequests 上下文 + 数据作用域
pnpm run test:identity:host    # 身份契约在宿主下的 13 条断言
pnpm run test:bank:host        # 题库加载、列表、状态（12 条）
pnpm run test:bank:import      # 导入预检/提交/回滚（9 条）
pnpm run test:capture:copy     # 框选预处理、追问预生成、导出、复制错题、交叉隔离（30 条）
pnpm run test:pdf              # PDF 归档：内容/合规/自包含/幂等/合订/越权/降级/配额（32 条）

# 接入自检（需先 pnpm build）
pnpm run verify:rdfz            # 发布布局、sharp/SDK 加载、启动与健康检查（15 条）
```

CI（GitHub Actions）在每次 push / PR 时执行 `pnpm install --frozen-lockfile → typecheck → build → check:secrets`；需要模型密钥的用例不在 CI 中运行。

## v0.4.1 缺陷修复

按《错题本 V4 缺陷修复需求单》修复 25 条缺陷，逐条说明见 [CHANGELOG](CHANGELOG.md#041---2026-12-06)。要点：

- 判题：比较符方向严格比对 + 结论一致性校验（BUG-01）；掌握态以 `review_states` 为唯一来源、支持单轮（BUG-02）；复做串题 409（BUG-03）；复习未到期 409 + 同确认幂等（BUG-04/05）。
- 存储：写入合并 + 原子改名 + `db.json.bak` + 失败退避 503 + 进程锁；备注改追加日志，接口返回即耐久（BUG-06）。
- 安全：图片 5 分钟 HMAC 签名（不再用 `?token=`）、`token_version` 吊销与 refresh 轮换、登录/注册限流、CORS 白名单与 CSP（BUG-09/10/11/20/21）。
- 上传：`sharp` 重编码 JPEG、拒绝 SVG/HEIC、超限 413、样本哈希校验（BUG-07/08/19）。
- 体验：台账详情页 + 只读批改、hash 路由与刷新复原、PWA 图标与版本化缓存、错误态与空态分离、分页加载（BUG-12/13/14/16/17/18/22/24/25）。

## 已知限制

1. **OCR 精度**：DeepSeek-OCR 对上下标与 `lg/log` 易误读，且不返回 bbox；双通道互校会降级为"仅手写"。必须保留人工确认。详见 [OCR 替换验证](docs/ocr-replacement-verification.md)。
2. **题库规模**：内置 8 道演示题，用于跑通闭环，不是完整题库。
3. **单档案**：暂不支持家长/学生多档案切换。
4. **未实现**：⑭ 整卷批量导入、双路检索互校、F1 跨端同步、同类题推荐。
4b. **PDF 依赖本机浏览器**：`PDF_RENDERER=chrome` 时需要 Chrome/Edge；找不到时降级为可打印 HTML（`status=html_only`），界面会明示。产物落在各学生数据作用域的 `<dataRoot>/pdf/` 下，归档不含追问原文与模型密钥。
5. **F1 未落地的原因**：同步协议需要 `questions.row_version/updated_at` 作为下行变更源，而题库是代码常量；设备远程登出需要可吊销的 refresh，当前是无状态 JWT。两者都会改动认证与题库模型，超出本轮「不改主逻辑」的边界。
6. **连拍只取一张**：F3 的页内取景可连拍并选一张继续，多页批量提交要等 ⑭ 落地；未选中的帧只留在内存，不落库。
7. **样本覆盖**：自动化验证基于合成图，真实拍照的倾斜、阴影、折痕尚未纳入回归。
8. **整库快照仍在主线程**：5000 条 / 7.7MB 下快照约 21–33ms，写盘期间事件循环最大延迟 21ms；如需更低抖动可拆 worker（未做）。
9. **翻页造数**：`limit/offset/has_more` 已验证，502 条 × 26 页的端到端造数未执行。

## 文档

- [费曼追问模板](docs/feynman-templates.md)：T0–T5 模板、槽位与术语闸门
- [题库数据规范](docs/question-bank-data-spec.md)：字段、枚举、命名与批量生成校验规则
- [OCR 通道超时排查](docs/ocr-channel-timeout-analysis.md)：PaddleOCR-VL 时延取证（历史）
- [OCR 模型替换验证](docs/ocr-replacement-verification.md)：准确率、性能、风险
- [变更记录](CHANGELOG.md)

## 贡献

欢迎提交 Issue 与 PR。开发约定、提交规范与自检清单见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE) © 2026 错题本 · 费曼融合 contributors
