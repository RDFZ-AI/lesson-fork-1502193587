# 错题本 · 费曼融合（feynman-study-wrongnotebook）现状分析

> 分析日期：2026-12-16　分析对象：仓库 V0.4.5（rdfz.ai 互动课件宿主集成版）　分析范围：功能与工作流程、视觉设计、拍题录入错题流程
> 说明：本文件为优化前的基线记录，路径与命名均指 V0.4.5 源码。

---

## 1. 一句话结论

这是一个**面向高中理科单题深度处理的 Web 应用**：把「拍照上传的错题」拆成可追溯的解题步骤，定位第一处偏离标准解的步骤，再通过艾宾浩斯复习与两轮费曼重讲验证是否真正掌握。产品闭环完整、工程约束清晰，但**前端界面停留在「把后端能力逐项摆出来」的阶段**：

- 拍题录入主链路要跨 **3 道页面闸门（框选 → 识别前预览 → 识别）**，选图后到进入确认平均需要 **4–6 次显式点击**；
- 界面主视觉是「工程控制台」语言（ConfirmedSolution、v1、phash、原始清晰度数值、Step 1b），学生要读懂系统而不是专注在题上；
- 视觉上纸感审美方向正确，但层级扁平、组件规格不统一，移动端顶栏/样本区/步骤条存在明显体验缺口。

---

## 2. 技术架构与模块地图

| 层 | 选型 | 说明 |
|---|---|---|
| 前端 | React 18 + Vite 5 + TypeScript，KaTeX | 单页应用，hash 路由；`PlatformRoot` 按宿主身份版本整树重置 |
| 后端 | Fastify 4（BFF），TypeScript | `apps/server`，源码态由 `buildApp()` 装配路由 |
| 存储 | JSON 文件（`db.json` 全量内存 + 原子落盘）+ 本地图片目录 | 按宿主 `owner_id` 隔离 |
| 身份 | 宿主注入 `sessionUser` / `dataScope` | 无自建登录；`/api/auth/*` 在宿主模式返回 410 |
| 模型 | 宿主 `platformCompletion()` | 印刷体 OCR、手写视觉、推理批改、费曼追问/评分均由平台选模 |
| 判题 | SymPy 符号等价（可选）→ LLM 降级 | 比较符方向与结论一致性另有校验 |
| PDF | 服务端 A4 模板 + 本机 Chrome/Edge 打印；失败降级可打印 HTML | `PDF_RENDERER=chrome｜html` |
| 测试/工具 | tsx + puppeteer-core + Playwright（本机） | 宿主模式脚本注入 `lessonRequests` 上下文 |

### 2.1 前端目录（优化前）

```text
apps/web/src/
├── App.tsx                     # 外壳：顶栏 4 标签 + 流程步骤条 + 路由分发
├── PlatformRoot.tsx / main.tsx # 身份订阅与入口
├── pages/
│   ├── LoginView / UploadView / RecognizeView / ConfirmView / GradeView
│   ├── LedgerView / LedgerDetailView / ReviewView / ReviewResultView
│   ├── FeynmanView / CopyView / BankView / RecordsView
├── components/
│   ├── CropStep.tsx            # 框选 + 旋转
│   ├── ImageStage.tsx          # 原图 + bbox 高亮 + 缩放
│   ├── StepCard.tsx            # 单步编辑卡（改字/改公式/拆分/合并/划掉/冲突裁定）
│   ├── SettingsPanel / Modal / Tex / ui.tsx
├── features/
│   ├── capture/CameraCapture.tsx      # 页内取景（仅触控小屏）
│   └── responsive/useLayoutTier.ts    # 布局分档
├── lib/{api,identity,image,pdf,router,types}.ts
├── store/useFlow.ts            # 流程状态机
└── styles/{tokens.css, app.css, breakpoints.css}
```

### 2.2 后端路由（优化前，接口契约保持不变）

| 路由 | 职责 |
|---|---|
| `GET /api/meta` | 模式、七类错因、8 条演示样本、题库计数、功能开关 |
| `POST /api/uploads` | 12MB 限制、sharp 重编码去 EXIF、`normalizeForVision` 裁边/补白边、去重 |
| `GET /api/images/:id(/sign)` | 按宿主身份鉴权取图 / 取短时地址 |
| `POST /api/recognize` | 双通道识别任务（OCR + 手写视觉）→ 冲突 diff / 涂改清理 |
| `POST /api/solutions/confirm` | 生成不可篡改的 `ConfirmedSolution`（版本 + 时间戳 + 编辑日志） |
| `POST /api/locate` | 题库指纹检索；未命中显式标记「模型独立解答」 |
| `POST /api/grade`、`GET /api/gradings/:id(/derivation)` | 批改任务、首错步、握要骨架、完整推导（默认锁定，按需解锁） |
| `GET /api/ledger(/:id)` | 台账列表（掌握态三筛选 + 七类错因 + 分页 20）与详情 |
| `GET /api/review/today`、`POST /api/review/:id/submit` | 艾宾浩斯到期队列与复做按节点判题 |
| `POST /api/feynman/start`、`POST /api/feynman/:id/answer` | 固定两轮：自查讲解 → 同点重讲；仅第 2 轮结论回写掌握态 |
| `POST /api/records/:id/copy`、`POST /api/copies/:id/submit` | 复制错题：题干带出、只补新步骤、不新增台账卡 |
| `POST /api/pdf/{single,bundle}`、`GET /api/pdf/:id` | 单题/合订 PDF 归档（按 `content_hash` 复用，配额限制） |
| `/api/export`、`/api/admin/bank/*`、`/api/records` 等 | 个人数据导出、题库导入/回滚（`ADMIN_TOKEN`）、兼容旧接口 |

---

## 3. 功能地图

| 阶段 | 页面 / 组件 | 学生能做什么 | 关键约束 |
|---|---|---|---|
| ① 拍照上传 | `UploadView` + `CropStep` + `CameraCapture` | 系统相机拍照、相册选图、桌面拖拽、触屏小屏页内取景；框选范围、左/右/180° 旋转；勾选「真题/原卷」 | 单张 ≤ 12MB；选图后**必进**框选；框选确认才上传 |
| ② 双通道识别 | `useFlow` → `RecognizeView` | 等待识别；查看已耗时与 stage 文案 | 印刷体通道与手写通道并行；结果必须经 ②b 确认 |
| ②b 回显确认 | `ConfirmView` + `ImageStage` + `StepCard` | 左侧原图缩放/点框定位；右侧逐条改文字、改 LaTeX、按光标拆分、与下一步合并、上移/下移、划掉/恢复、补充步骤、裁定双通道冲突；填写补充说明 | 至少保留 1 步；所有冲突必须裁定；无「自动通过」分支 |
| ③④ 定位与批改 | `GradeView` | 看答案与方法、关键步骤骨架、首错步与错因、判定依据、次生错误；解锁完整推导；保存自由补充；导出本页 PDF；进入复做 / 费曼 | 题库未命中显式声明「模型独立解答」；置信度低时提示仅作参考 |
| ⑤ 艾宾浩斯复习 | `ReviewView` → 复做（复用 ①–②b）→ `ReviewResultView` | 查看今日到期题；复做需重新拍/选图并确认；按节点逐条判对错 | 间隔 1/2/4/7/15/30 天；做错重置回第 1 天 |
| ⑥ 费曼两轮 | `FeynmanView` | 第 1 轮用自己的话讲出错步骤；第 2 轮针对同一点换说法重讲；查看四维评分与未讲透的点 | 第 2 轮 `effective_verdict` 才回写掌握态；低置信不判定 |
| ⑦ PDF 归档 | `GradeView` / `LedgerDetailView` / `LedgerView` | 单题归档、台账勾选合订、按当前筛选导出 | 无渲染器时站内降级为可打印 HTML；不含追问原文 |
| ⑮ 错题台账 | `LedgerView` + `LedgerDetailView` | 三档掌握态筛选、七类错因筛选、统计卡、分页加载、详情、复做 / 复制 / 讲解 / 导出 | 统计只按首错步主标签计数；自由补充不入统计 |
| 知识脉络 | `BankView` | 数学 / 物理知识脉络、指数与对数题库浏览 | 物理脉络未验证时明确标注 |
| 设置与导出 | `SettingsPanel` | 查看宿主身份、测试模型连接、导出本人 JSON 数据、退出 | 不展示/不落任何模型密钥 |

---

## 4. 主流程与状态机

### 4.1 `useFlow` 阶段

```mermaid
stateDiagram-v2
    [*] --> boot
    boot --> upload: meta 加载成功/失败
    upload --> upload: pickFile → pendingCrop（框选层）
    upload --> upload: pickSample → doUpload（直接出预览卡）
    upload --> recognizing: 点「开始双通道识别」/ startRecognize
    recognizing --> confirming: 识别成功 + 读取 recognition
    recognizing --> upload: 识别失败（保留 prepared/uploadMeta）
    upload --> confirming: 复做/样本路径同样先回到 upload 预览
    confirming --> grading: confirmSolution 提交通过
    grading --> graded: grade 任务完成
    grading --> confirming: 批改失败（带 error 回确认页）
    confirming --> reviewed: 复做模式（redoOf）→ reviewSubmit
    graded --> upload: reset（再拍一道）
    reviewed --> upload: reset
```

> 关键事实：`upload` 阶段**同时承担**「首页」与「上传完成后的识别前预览卡」两种形态；`pendingCrop` 非空时在 `UploadView` 顶部直接渲染 `CropStep` 并提前 return。

### 4.2 首次处理一道错题的端到端时序（V0.4.5）

```mermaid
sequenceDiagram
    actor S as 学生
    participant U as UploadView
    participant C as CropStep
    participant F as useFlow
    participant B as BFF
    participant G as 模型/题库

    S->>U: 点「拍照」或「从相册选择」或拖入图片
    U->>F: pickFile(file, isExam)
    F-->>U: pendingCrop 非空 → 渲染 CropStep
    S->>C: 拖动/缩放固定初始框、旋转、点「就用这块」
    C->>C: cropToPrepared（旋转+裁剪+长边1800+JPEG0.88+phash+清晰度）
    C->>F: applyCrop(prepared) → doUpload
    F->>B: POST /api/uploads（XHR 进度）
    B-->>F: image_id + 尺寸/体积/哈希/去重
    F-->>U: phase=upload，渲染「识别前预览卡」（含尺寸/体积/phash/清晰度）
    S->>U: 阅读工程指标，再点「开始双通道识别」
    U->>F: startRecognize
    F->>B: POST /api/recognize → 轮询任务
    B->>G: OCR 通道 + 手写视觉通道
    F-->>S: RecognizeView（计时 + 一行 stage 文本）
    F->>B: GET /api/recognitions/:task_id
    F-->>S: ConfirmView（原图 bbox + 步骤卡）
    S->>S: 逐条核对、裁定冲突、填写说明
    S->>F: 点「确认无误，进入批改」
    F->>B: confirm → locate → grade → 轮询 → grading
    B-->>F: GradeResult
    F-->>S: GradeView（答案/骨架/首错步/完整推导锁）
```

---

## 5. 拍题录入错题流程（优化前逐段拆解）

### 5.1 选图入口（`UploadView.tsx`）

| 入口 | 行为 | 现状问题 |
|---|---|---|
| 「拍照」按钮 | 触发隐藏 `<input type="file" accept="image/*" capture="environment">`，调起系统相机 | 与「从相册选择」「页内取景」三个按钮平铺且主次接近；「拍照」为普通主色按钮，视觉权重不足 |
| 「从相册选择」 | 触发无 capture 的文件选择 | 同上 |
| 「页内取景」 | 仅当 `window.isSecureContext` 且 `navigator.mediaDevices` 存在且 `(maxTouchPoints>0 或 pointer:coarse)` 且 `innerWidth<1024` 才出现；`CameraCapture` 打开 `getUserMedia`，最多连拍 9 张、仅「使用这张」进入下一步 | 桌面端完全不可见；进入取景后不提示“将进入框选”；文案强调“⑭ 批量导入尚未实现”等工程限制 |
| 桌面拖拽 | 整个 `.dropzone` 监听 dragover/drop | 拖拽态仅改边框色；拖入后仍需经过框选与预览两道闸门 |
| 12MB 预检 | 超过直接设 error，不请求 | 文案「手机可在相册里裁切或使用“小图”模式」，指向不存在的“小图”模式 |
| 演示样本 | 右侧 8 个 `.sample-card`，点击 `pickSample` → 拉取样本图 blob → 直接 `doUpload`（**不走框选**）→ 仍是识别前预览卡 | 样本区在桌面占据右半屏、在手机占满首屏 2–3 屏；比真实拍题入口更抢眼；样本页仍要再点一次「开始双通道识别」 |

### 5.2 框选摆正（`CropStep.tsx`）

- **初始框**：固定 `{ x: 0.08, y: 0.1, w: 0.84, h: 0.8 }`，与照片内容无关；白纸占满的扫描件会裁掉一圈内容，纸在偏侧的实拍又需要用户大幅拖动。
- **交互**：4 个角点手柄（桌面 22px、手机 26px）+ 框内拖动移动 + 九宫格辅助线；不支持边中点拉伸与双指缩放；`touch-action:none` 依赖 Pointer Events。
- **旋转**：左转 90° / 右转 90° / 转 180° 与「全选」混在同一行 `btn-sm`；旋转超过 90° 时按 `rotatedSize` 重算画布宽高比。
- **画布尺寸**：宽 `min(100%, maxW)`，`maxW = min(innerWidth-80, 58vh×aspect)`，在宽屏面板中**左对齐**，右侧留下大片空白（基线截图可见）。
- **操作**：仅「取消」与「就用这块」；想重拍/换图必须取消回到首页重走；无任何照片质量反馈（糊/暗/过曝/分辨率）。
- **输出**：`cropToPrepared` 画布旋转 → 裁剪 → 长边 ≤1800 → JPEG 0.88 → 8×8 均值哈希 phash + 拉普拉斯方差 sharpness；`prepared.originalBytes` 实际记录为输出后 blob 大小（非原图大小，字段名与语义不符）。

### 5.3 识别前预览卡（`UploadView.tsx` 的 `preview-card` 分支）

- 展示：缩略图、已压缩徽章、去重命中徽章、尺寸（宽×高）、体积（原→压缩后）、感知哈希（16 位十六进制）、清晰度原始数值；`sharpness < 40` 才提示偏糊（对 240px 缩略图上的方差而言阈值过低，几乎不触发）；`dedup_hit` 提示复用原图。
- 主操作：「开始双通道识别」（`state.uploadMeta && !uploading` 才可用）；次操作「换一张」。
- **问题**：
  1. 这是纯中间态却占一整屏，用户已经确认过框选，还要再理解一遍参数并再点一次；
  2. 展示的是工程遥测（phash / 原始数值 / 字节数），对高中生无可执行意义；
  3. **失败死角**：若 `doUpload` 失败，`phase` 仍为 `upload`、`prepared` 有值但 `uploadMeta` 为空，页面进入预览卡分支，主按钮 `disabled`，用户只能「换一张」，已裁好的照片白费；
  4. 「已压缩至长边 1800px」与实际 `LONG_EDGE=1800`、后端再 `maxLongEdge:1600` 不一致，造成理解偏差。

### 5.4 识别等待（`RecognizeView.tsx`）

- 仅一个居中面板：eyebrow「Recognizing」、标题「双通道识别中」、`已用时 Ns`、一行 `task.stage`、底部一段 ConfirmedSolution 术语提示。
- 没有进度条、没有阶段清单、没有取消/返回按钮；`elapsed` 每秒 +1 但无任何节奏反馈；用户无法判断是“在跑”还是“卡住”。
- 网络慢时没有区分“上传中”和“识别中”——因为上传发生在上一页，点按钮后才切页。

### 5.5 确认页（`ConfirmView.tsx` + `ImageStage` + `StepCard`）

- 两栏布局（≥1024px）：左 `ImageStage`（粘性）支持 100%–250% 三级缩放、SVG bbox 覆盖层与编号标签、图例；右步骤卡列表 + 操作条。
- 首次挂载自动选中「第一个未裁定冲突步或第 1 步」，并 `scrollIntoView({ block:'nearest' })`——**在手机上会把页面直接滚到步骤区，跳过原图与页头**。
- `StepCard` 头部 6 个 26px 图标按钮（上移/下移/拆分/合并/划掉/删除）在窄列里偏小；冲突候选卡为两列，长公式/长中文在 `grid-template-columns: 1fr 1fr` 下缺少 `min-width:0`，会溢出卡片。
- 底部 `.actionbar` 常驻吸底（`position: sticky; bottom: 12px`），长列表滚动时会盖住下方卡片文字；手机端另有固定 `.mobile-actionbar`。
- 文案含「生成 ConfirmedSolution v1，带确认时间戳；下游批改只认这份数据」等实现细节。

### 5.6 批改与后续

- `GradeView` 顶部有可用的「导出本页 PDF」，但「接下来做什么」里又放了一个置灰的「导出 PDF（下一阶段）」和置灰的「推荐同类题」，自相矛盾；`.next-steps` 整体 `opacity: .62` 让主行动按钮看起来像禁用。
- 其余页面（台账、详情、复习、费曼、知识脉络）功能完整，主要问题是视觉语言不统一、缺少移动端底部导航。

---

## 6. 视觉设计现状评估

### 6.1 做得好的地方

- **气质方向对**：暖纸底色（`#fbf8f1`）+ 墨色文字 + 赭石强调（`#993c1d`）+ 衬线标题，符合“复习资料/纸笔”心智，和同类工具形成差异。
- **信息诚实**：低置信、未命中题库、模型独立解答都有明确徽章/提示条，不伪装成官方解析。
- **公式保真**：KaTeX 渲染 + 坏公式降级；长公式容器内横向滚动。
- **无障碍有底子**：`:focus-visible` 焦点环、`prefers-reduced-motion` 降级、断点变量集中在 `breakpoints.css`。
- **响应式有分档**：768 / 1024 断点 + 触控目标 44px 规则 + 手机底部操作条。

### 6.2 主要问题（按影响排序）

| # | 问题 | 具体表现（代码/截图证据） | 影响 |
|---|---|---|---|
| V1 | **层级扁平、缺少焦点** | 首页左侧是 1 个面板 + 1 个虚线 dropzone，右侧 8 张样本卡一路排到 2–3 屏；没有主标题与视觉锚点，第一眼不知道从哪里开始最省事 | 新用户犹豫，真实拍题入口被样本区淹没 |
| V2 | **组件规格不统一** | 按钮圆角 `8px`、面板 `18px`、卡片 `12px`，阴影同一档；`btn-sm` 5×10、`icon-btn` 26px、`step-dot` 22–26px 混用；标题字号 15–19px 波动 | 页面像多个时期拼装，不像成熟产品 |
| V3 | **移动端导航拥挤** | ≤767px 隐藏 `.brand-text` 后顶栏只剩 logo + 4 个 12px 文字 tab + 头像；隐藏 `mode-chip`；没有底部导航；步骤条改成 2×2 网格占垂直空间 | 手机首屏被导航吃掉，切换主功能需回顶栏精准点击 |
| V4 | **工程语言外露** | “Step 1 / Step 1b / Step 2b / Step 3b”、“ConfirmedSolution v1”、“phash 感知哈希”、“OCR/vision ms 耗时”、“演示模式未绑定样本” | 学生需要理解系统术语，认知负担高 |
| V5 | **对比度与层次偏弱** | 正文 15px 但辅助文字 12.5px 且大量 `--ink-3/--ink-4`；卡片边框 `#e2dccc` 与底色接近；禁用态半透明；提示条与卡片对比弱 | 快速扫读困难 |
| V6 | **反馈与动效缺失** | 按钮 hover 只有变色；样本卡/步骤卡无层次阴影；等待页只有转圈；无步骤完成态动画；TTI 等待页 `正在连接服务端…` 简陋 | 操作“干涩”，缺乏确定感 |
| V7 | **组件细节缺陷** | 框选台在宽屏左对齐留白；确认页自动滚走；冲突候选溢出；批改页置灰占位按钮与可用 PDF 按钮冲突；11px 字号出现在多处（`eyebrow`、`tag`、`ambiguous`） | 信任感与精致度受损 |
| V8 | **图标缺失** | 依赖 emoji（📷、🔒）与文字符号（⊘、⇩、✂），风格不统一且跨平台渲染不一致 | 视觉噪音、按钮可读性差 |

---

## 7. 优化机会清单（进入设计与实现）

| 优先级 | 方向 | 具体动作 | 预期收益 |
|---|---|---|---|
| P0 | 消除识别前闸门 | 框选确认后自动上传 + 自动识别，直达确认页；去掉识别前预览卡（仅失败时作为恢复卡出现） | 主链路减少 2 次点击 / 1 个整屏等待；上传失败不再死角 |
| P0 | 框选智能化 | 本地自动识别纸张范围作为初始框；四项照片质检与可执行建议；框选页内直接重拍/换图；手机端把 CTA 提到原图之后 | 多数照片 0 调整；偏糊/偏暗可提前重拍 |
| P0 | 统一进度页 | 上传 + 识别合并为一页四阶段清单 + 百分比 + 用时 + 轮播提示 + 取消返回 | 等待可控、可预期，不再是黑盒 |
| P0 | 失败恢复 | 保留本地成片；一键「重新上传并识别 / 重新识别」；流水线代次守卫防旧响应污染 | 弱网成功率与可恢复性显著提高 |
| P1 | 设计变量升级 | 重定纸/墨/赭石色阶、圆角、阴影、焦点环、间距；新增 `theme.css` 统一组件皮肤 | 全站观感一致、对比度提升 |
| P1 | 导航重塑 | 桌面胶囊标签 + 线性图标；手机底部四项标签栏；品牌标题在手机保留 | 移动端首屏更干净、主功能随手可达 |
| P1 | 首页重构 | 主标题 + 双入口拍题卡（拍照录入 / 从相册选择）+ 三条拍题要点 + 紧凑样本区（4 列/手机横滑） | 5 秒内知道下一步；样本不再抢戏 |
| P1 | 确认/批改修正 | 取消进页自动滚动、增加冲突提醒条与「去裁定」、候选卡换行、静态操作条、接线导出 PDF、去掉置灰占位按钮 | 去掉明显毛刺，行动路径一致 |
| P2 | 文案去工程化 | Step 1 → STEP 01、ConfirmedSolution → 确认记录、phash/ms 等移入非主视区或移除 | 学生只面对任务语言 |
| P2 | 后续路线 | 多张连拍队列（⑭ 批量导入）、边角自动检测模型化、真机拍照回归样本集、前端单测 | 下一版本能力扩展 |

---

## 8. 关键代码索引（优化前）

| 主题 | 文件 | 说明 |
|---|---|---|
| 入口/导航/步骤条 | `apps/web/src/App.tsx` | `STEPS`、`stepIndex`、tabs、`GradePage` 直达复原 |
| 流程状态机 | `apps/web/src/store/useFlow.ts` | `EMPTY`、`doUpload`、`pickFile`、`applyCrop`、`startRecognize`、`confirmSolution` |
| 图片预处理 | `apps/web/src/lib/image.ts` | `loadOriginal`、`rotatedSize`、`cropToPrepared`、`computePhash`、`computeSharpness` |
| 拍题首页 | `apps/web/src/pages/UploadView.tsx` | dropzone、三个入口 input、预览卡、样本网格 |
| 框选页 | `apps/web/src/components/CropStep.tsx` | 固定初始 rect、指针拖拽、旋转、确认 |
| 识别等待 | `apps/web/src/pages/RecognizeView.tsx` | 计时 + stage |
| 确认页 | `apps/web/src/pages/ConfirmView.tsx`、`components/ImageStage.tsx`、`components/StepCard.tsx` | 自动滚动、冲突裁定、步骤编辑 |
| 批改页 | `apps/web/src/pages/GradeView.tsx` | `next-steps` 占位按钮 |
| 样式 | `apps/web/src/styles/{tokens.css,app.css,breakpoints.css}` | 设计变量、2444 行组件样式、断点规范 |
