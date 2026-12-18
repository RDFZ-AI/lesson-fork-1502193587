# 拍题录入错题流程优化说明（V0.4.5 → V0.5.0）

> 日期：2026-12-16　范围：`apps/web` 前端交互与视觉（`useFlow.ts`、`image.ts`、`CropStep.tsx`、`UploadView.tsx`、`RecognizeView.tsx`、`ConfirmView.tsx` 等）
> 原则：**只优化体验与前端流水线，不改服务端接口、数据格式、身份与权限契约**；保留全部业务防线（强制确认、冲突必须裁定、≥1 步、审计日志、错误不静默）。

---

## 1. 优化目标

| 目标 | 优化前 | 优化后 |
|---|---|---|
| 减少拍照到进入确认的显式操作 | 选图 →（框选确认）→ 读预览卡 → 再点「开始双通道识别」 | 选图 → 框选确认（自动上传 + 自动识别）→ 到达确认页 |
| 框选是否省心 | 固定 84%×80% 初始框，必须手工拖 | 自动识别纸张范围；清晰照片多数 0 调整；可一键「整张 / 智能框选」 |
| 拍照质量是否可控 | 框选后无提示；清晰度原始数值在下一页且阈值几乎不触发 | 框选页即时四项体检（清晰度/亮度/对比度/分辨率）+ 可执行建议 + 过暗过灰自动增强 |
| 等待是否可预期 | 单独等待页：只有计时与一行文案，无取消 | 统一进度页：四阶段清单、百分比、用时、轮播提示、取消返回 |
| 失败是否可恢复 | 上传失败后主按钮禁用，只能换一张 | 保留本地成片，一键「重新上传并识别 / 重新识别」，不重拍 |
| 手机端主操作是否顺手 | 框选页工具/按钮在长图下反复滚动；确认页自动滚到冲突卡片 | 手机端重排为「原图 → 工具 → 主按钮 → 质检/贴士」；确认页从顶部开始 |
| 操作语言 | 工程术语（ConfirmedSolution、phash、Step 1b） | 学生任务语言（确认记录、照片检查、识别这道题） |

---

## 2. 流程对比

### 2.1 优化前（V0.4.5）

```mermaid
flowchart LR
    A[首页<br/>拍照 / 相册 / 拖拽 / 样本] --> B{来源}
    B -- 相机/相册/拖拽 --> C[框选页<br/>固定 8%/10%/84%/80% 框<br/>旋转 · 全选 · 就用这块]
    B -- 演示样本 --> E
    C --> D[上传 POST /api/uploads]
    D --> E[识别前预览卡<br/>尺寸/体积/phash/清晰度<br/>按钮：开始双通道识别]
    E --> F[识别等待页<br/>计时 + stage 一行]
    F --> G[回显确认页]
    G --> H[定位 → 批改]
    D -. 上传失败 .-> X[预览卡主按钮禁用<br/>只能换一张]
    F -. 识别失败 .-> E
```

显式点击（相机/相册路径，不含框内拖动）：**选图 → 就用这块 → 开始双通道识别 → 确认无误，进入批改** = 4 次；期间跨 3 个中间页面（框选 / 预览 / 等待）。

### 2.2 优化后（V0.5.0）

```mermaid
flowchart LR
    A[拍题首页<br/>拍照录入 / 从相册选择 / 拖拽 / 样本] --> C[框选页<br/>智能框选 + 照片检查<br/>旋转 · 整张 · 重拍 · 换一张]
    C -- 识别这道题 --> F[统一进度页<br/>上传优化 → 题干公式 → 手写步骤 → 生成确认清单<br/>百分比 · 用时 · 取消]
    F --> G[回显确认页<br/>冲突提醒条 · 去裁定 · 静态操作条]
    G --> H[定位 → 批改]
    F -. 上传/识别失败 .-> R[恢复卡片<br/>照片已保留 · 一键重试]
    R --> F
    C -. 结果不理想 .-> C
```

显式点击：**选图 → 识别这道题 → 确认无误，进入批改** = 3 次；跨 2 个中间页面（框选 / 进度）。样本路径：**点样本 → 确认无误** = 2 次。

---

## 3. 具体优化项

### 3.1 一次确认，自动上传并识别

**问题**：旧流程 `applyCrop → doUpload → phase='upload'（预览卡）→ 用户再点 startRecognize → phase='recognizing'`，中间多一道无决策价值的整屏闸门。

**改法**（`store/useFlow.ts`）：

- 新增统一编排函数 `runPipeline(prepared, { sampleId, isExam, cropped })`：
  1. 置 `phase='recognizing'`、`uploading=true`、`uploadPct=0`、`stageText='正在上传并优化照片'`；
  2. `api.upload(...)` 带 XHR 进度（上传字节进度实时写入 `uploadPct`）；
  3. 成功后取短时签名图地址，置 `uploadMeta`；
  4. 调用 `runRecognize(meta, isExam, runSeq)`：置 `stageText='正在识别题干与公式'` → `api.recognize` → `pollTask` 持续回写 `task` 与 `stageText` → `enterConfirm(task_id, runSeq)` 读取识别结果、组装 `EditableStep[]`、进入 `confirming`。
- `applyCrop(prepared)`、`pickSample(...)` 都直接走 `runPipeline`，**不再停在识别前预览卡**。
- 入口仍保留 `state.phase='upload'` 作为首页态；原来的 `doUpload`/`startRecognize` 拆分逻辑被 `runPipeline`/`runRecognize` 取代，`startRecognize` 保留为 `retryPipeline` 的兼容别名。
- 原有框选行为保持不变：上传参数 `cropped=true`（样本为 `false`）、样本走 `sampleId` 绑定校验、`dedup_hit` 复用逻辑都在服务端完成，前端只是不再多停一页。

**收益**：少一次点击、少一次页面切换、少一屏无意义信息；上传与识别在同一进度页连续呈现，不再出现“上传时已回到首页、点按钮才进入识别”的割裂。

### 3.2 识别失败/上传失败一键恢复

| 场景 | 优化前 | 优化后 |
|---|---|---|
| 选图 >12MB | 首页错误条，hint 提到不存在的「小图」模式 | 首页/框选页错误条，hint 改为「手机可在相册里裁切，或直接使用页内取景」 |
| 上传失败（网络/413） | `prepared` 有值但 `uploadMeta` 为空 → 预览卡主按钮 `disabled`，只能「换一张」 | `phase='upload'`、`prepared` 保留 → 渲染**恢复卡片**（缩略图 + 原因 + 建议 + 尺寸/体积）→ 主按钮「重新上传并识别」 |
| 识别任务失败/超时 | 回首页，预览卡可重试 | 同上；若 `uploadMeta` 已存在，主按钮变为「重新识别」，**直接复用已上传图片，不重复上传** |
| 识别结果读取失败 | 回首页 error | 同上，可「重新识别」或「换一张」 |
| 识别中想放弃 | 无入口 | 进度页「取消，返回重选」→ `reset()` |

恢复态判定：`Boolean(state.prepared) && (Boolean(state.error) || Boolean(state.uploadMeta)) && phase==='upload'`。重试入口 `flow.retryPipeline()`：

```ts
if (state.uploadMeta) { const seq = ++runSeqRef.current; await runRecognize(state.uploadMeta, state.isExam, seq); return }
await runPipeline(state.prepared, { sampleId: state.sampleId, isExam: state.isExam, cropped: state.sampleId ? false : true })
```

### 3.3 流水线代次守卫（竞态安全）

旧流程 `reset()` 后在途的 `pollTask` 回调、`startRecognize` 的 `patch` 仍会写入新状态（可能把新题直接推入 `confirming`）。

新实现引入 `runSeqRef`：

- `runPipeline` / `retryPipeline` / `runRecognize` 进入时 `++runSeqRef.current` 并捕获 `runSeq`；
- `reset()`、`startRedo()`、`hydrateFromTask()` 使 `runSeqRef.current += 1`；
- 所有异步续写前检查 `runSeqRef.current === runSeq`（`alive()`），不匹配即静默丢弃；
- XHR 进度回调同样先判 `alive()`，取消后不会把 `uploadPct` 写进下一道题。

### 3.4 智能框选（`lib/image.ts` → `detectContentRect`）

**输入**：原始 `<img>` 与尺寸、旋转角。**输出**：归一化 `CropRect` + `detected` 标志。

算法（纯客户端启发式，160px 缩略图内完成，毫秒级）：

1. 把图片缩到最长边 ≤160px，转灰度；取四周 6% 环带作为背景样本，计算 `borderMean`、`borderStd`；
2. 若 `borderMean > 150`（背景本身很亮，如扫描件/截图/浅色桌面）或 `borderStd > 46`（背景花杂）→ 不做猜测，回退「整张留 3% 安全边」（`detected=false`）；
3. 否则视为「深色桌面上的浅色纸张」：亮区阈值 `T = max(110, borderMean + max(30, 3.2×borderStd))`；
4. 统计每行/每列亮像素数，并做 3 邻域平滑（连续 3 行中至少 2 行达标才保留），取首尾得到纸张包围盒；
5. 面积占比在 8%–98.5% 之外 → 回退整张；否则四周各加 2% 安全边；
6. **旋转坐标换算**：检测总在未旋转坐标系完成，最后用 `rotateRect(rect, rotation)` 映射到「旋转后」坐标系（90°：`x'=1-(y+h), y'=x, w'=h, h'=w`；180° / 270° 类推），保证框选框与界面所见一致。

**实测**（合成实拍图：1600×1200 深色桌面 + 820×754 试卷 + 阴影）：输出 **53% × 66%**，与纸张实际占比（51% × 63% + 2% 安全边）吻合；对 8 张白底扫描样本：`borderMean≈243` → 自动回退 94%×94%，不误裁。

**框选页交互**：

- 进页即自动套用智能框选结果，同时在右侧显示「已自动找到纸张范围」并给出 3 条提示；若未检测到则显示拍题贴士；
- 工具条：左转 90° / 右转 90° / 转 180° / 智能框选 / 整张，角度显示在末尾；旋转后自动重算智能框；
- 框内显示当前占比标签 `53% × 66%`；四角手柄视觉 26px + 伪元素热区 46px；
- 新增「重拍」（`capture=environment`）与「换一张」（相册），调用 `replacePendingCrop(file, isExam)` 直接替换当前原图并重新分析，不退回首页；
- 主按钮改为「识别这道题」并附「确认后自动上传并识别」提示；`取消` 仍可退出框选。

### 3.5 照片质检与温和增强（`lib/image.ts` → `analyzePhoto` / `enhanceCanvas`）

**体检指标**（220px 缩略图内计算）：

| 指标 | 计算 | 提示阈值（按纸面文档场景校准） |
|---|---|---|
| 清晰度 | 240px 缩略图拉普拉斯方差 | ≥160 清晰；70–160 一般；<70 偏糊（建议重拍） |
| 亮度 | 平均灰度 | <70 过暗；70–92 偏暗；>248 偏亮；其余适中（白纸扫描件 230–245 属正常，不误报） |
| 对比度 | 灰度标准差 | ≥6 清楚；4.2–6 一般；<4.2 偏弱（白纸黑字天然约 6–10） |
| 分辨率 | 短边像素 | ≥800 正常；600–800 偏低；<600 过低 |

- 仅给出**可执行建议**（`PHOTO_ISSUE_TEXT`），不阻塞流程；最多列出 2 条问题 + 一行「仍可继续，偏暗/发灰的照片会自动增强」。
- 框选页顶部用轻量胶囊展示 `清晰度/亮度`（对比度非 ok 时追加），右侧卡片给出四项明细与结论。
- **自动增强**（`cropToPrepared` 在最终成片上调用 `enhanceCanvas`）：
  - 亮度直方图取 0.5% / 99.5% 分位得到 `lo/hi`；
  - 若平均亮度 >225（干净白纸扫描件）或动态范围 ≥235，**不做处理**，避免把扫描件拉出噪点；
  - 否则按强度（动态范围 <140 → 1.0；140–200 → 0.8；≥200 → 0.55）做线性对比拉伸；平均亮度 <100 时叠加 gamma `0.84–0.96` 提亮中间调；
  - 用 256 项 LUT 一次遍历写回，保留色彩关系，不改变笔画形状。
- `PreparedImage` 新增可选 `quality` 字段；`cropToPrepared` 的 `originalBytes` 按实际输出 blob 记录（字段语义修正）。

### 3.6 统一识别进度页（`RecognizeView.tsx`）

- 两栏结构：左侧 CSS 扫描插画（纸页 + 扫描线 + 印刷体/手写两个浮动徽章），右侧信息区；手机端折叠为单列居中。
- 四阶段清单与状态判定：

| 阶段 | 文案 | 何时为 done / active |
|---|---|---|
| 1 上传并优化照片 | 校正方向、裁掉框外内容、压缩到合适尺寸 | `uploading && !uploadMeta` 为 active；收到上传响应后 done |
| 2 识别题干与公式 | 印刷体通道读取题目，公式还原为 LaTeX | 上传完成后的默认 active |
| 3 识别手写步骤 | 手写通道读出你的每一步解答 | `stageText` 含「手写/步骤」或 `task.progress ≥ 55` 时 active |
| 4 生成确认清单 | 两路互校，标出需要你裁定的冲突 | `task.status==='succeeded'` 或 `stageText` 含「整理/生成确认」时 active |

- **修正**：进度 100% 但服务端还未响应时（XHR 上传字节已发完），不能误判为上传完成——判定改为 `state.uploading && !state.uploadMeta`；副标题相应显示「照片已上传，正在等待服务端处理…」。
- 进度条：上传阶段按 `uploadPct×0.24`，识别阶段 `26 + task.progress×0.66`，成功整理阶段 95%。
- 底部：已用时（每秒）、百分比、每 4.2 秒轮换的 4 条实用提示（带淡入动画，`prefers-reduced-motion` 关闭）、「取消，返回重选」。
- 无障碍：`aria-live="polite"`、进度条 `role="progressbar"` + `aria-valuenow`。

### 3.7 确认页体验修正（`ConfirmView.tsx`）

| 问题 | 改法 |
|---|---|
| 进页自动 `scrollIntoView`，手机直接跳过原图与页头 | 删除自动滚动 effect；只在用户主动操作时滚动：点原图 bbox、点冲突提醒条「去裁定」→ `selectStep(key, true)`（`block:'center'`）；点卡片仅高亮不滚动 |
| 框选页滚动位置被带入 | 挂载时 `window.scrollTo(0, 0)` |
| 冲突藏在卡片里，不知道有几处、在哪 | 页头统计「N 步计入 / M 处待裁定」+ 顶部 `.conflict-alert` 提醒条：「第 X 步两个识别通道读数不一致，需要你点选正确的那一条」+「去裁定」按钮；无冲突不显示 |
| 右栏旧 `PanelHead + Banner` 占用过多首屏高度 | 压缩为 `.steps-summary` 一行标题 + 徽章；移除重复说明条（核心说明并入页头副标题） |
| 长公式/长中文冲突候选在 2 列网格中溢出 | `.candidates/.candidate/.candidate .val` 加 `min-width:0`、`word-break: break-word`、`overflow-wrap:anywhere`，KaTeX 容器 `overflow-x:auto` |
| 桌面端吸底 `.actionbar` 滚动时盖住内容 | 改为普通文档流（静态）圆角操作条；仅保留手机端 `.mobile-actionbar` 固定于底部标签栏上方（`.shell` 同步加底部内边距） |
| 文案工程化 | 「生成 ConfirmedSolution v1…」→「确认后将生成不可篡改的确认记录，后续批改只以这份内容为准」；进批改按钮仍为「确认无误，进入批改」 |
| 手机端操作条与标签栏重叠 | `.mobile-actionbar { bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom)) }`，层级 55（低于标签栏 60） |

### 3.8 首页与入口（`UploadView.tsx`）

- 新增引导头图区：`STEP 01 · 拍题录入`、「拍下这道错题，剩下的交给它」、一句流程说明。
- 双入口拍题卡：
  - 主卡「拍照录入」（暖赭渐变 + 相机图标 + 副文案「打开相机，拍下题目与你的解答」+ 箭头）；
  - 次卡「从相册选择」（相册图标 +「相册照片、截图或已拍的作业」）。
- 拖拽提示行：桌面直接拖入 · JPG/PNG/WebP · 单张 ≤12MB · 页内取景（仅能力可用时以文字链出现）。
- 真题标记改为开关胶囊 `本题来自 真题 / 考试原卷`，旁边保留隐私说明（「仅作来源标记；图片与识别文本会交给模型服务处理，用于和题库比对」）。
- 三条拍题要点（拍全题目和解答 / 正对纸面避开阴影 / 自动裁切与摆正）。
- 演示样本区：标题「没有现成的题？用样本试一遍」，4 列紧凑卡（桌面）/ 横向滑动（手机），缩略图 16:9，左上角序号角标；点击后同样自动上传 + 识别（少一次点击）。
- 失败恢复卡片（见 3.2）。
- 文案去工程化：移除 `演示模式：…填入 .env 密钥后自动切换到真实模型` 之外的开发提示（该提示仅在 `meta.is_mock` 为真时保留），样本说明改为用户语言。

### 3.9 批改页与其他流程修正（`GradeView.tsx` 等）

- 「接下来做什么」中的「导出 PDF」**接到真实 `exportPdf()`**，并显示生成中状态；移除置灰的「推荐同类题」占位按钮，改为一行说明「同类题推荐仍在准备中，暂未开放」。
- 去掉 `.next-steps` 的 `opacity: .62`，主行动按钮恢复可点的视觉权重。
- 底部闭环说明改为「本次闭环已完成：…确认版本 v1…」，保留服务端实际版本号。
- 确认页/批改页/台账的按钮层级、卡片圆角、徽章与阴影由 `theme.css` 统一（见修改总结）。

---

## 4. 关键状态与判定表

| 状态 | 判定 | 界面 |
|---|---|---|
| 首页正常态 | `phase='upload' && !pendingCrop && !recovering` | 拍题卡 + 要点 + 样本 |
| 框选态 | `pendingCrop != null` | 框选页（含 `state.error` 横幅） |
| 上传中 | `phase='recognizing' && uploading && !uploadMeta` | 进度页 step1 active，副标题显示上传百分比/等待服务端 |
| 识别中 | `phase='recognizing' && uploadMeta` | 进度页 step1 done，step2/3 按阶段推进 |
| 整理中 | `task.status==='succeeded'` 或阶段文案含整理 | 进度页 step4 active |
| 识别结果确认 | `phase='confirming'` | 确认页（可从顶开始） |
| 失败恢复 | `phase='upload' && prepared && (error 或 uploadMeta)` | 恢复卡片 |
| 批改中 | `phase='grading'` | 进度面板（保留原文案与进度条） |

---

## 5. 验证记录

| 验证项 | 方法 | 结果 |
|---|---|---|
| 类型检查 + 构建 | `pnpm --filter @cuoti/web build`（`tsc --noEmit && vite build`） | 通过 |
| 服务端类型检查 | `pnpm --filter @cuoti/server typecheck` | 通过 |
| 宿主回归（与本次改动无关但确认基线） | `pnpm run test:capture:copy` | 30 通过 / 0 失败 |
| 桌面主链路（1440×900，Playwright） | 选图 → 框选页 → 识别这道题 → 自动识别 → 确认页 → 裁定冲突 → 批改页 | 到达 `confirm-grid` 与批改页，0 控制台错误、无横向溢出（`scrollWidth === innerWidth`） |
| 手机主链路（390×844，触屏模拟） | 同上；检查页面顺序、底部标签栏、操作条不重叠 | 框选顺序为原图→工具→主按钮→质检/贴士；确认页 `scrollY=0` 起始；无横向溢出 |
| 智能框选 | 合成实拍图（深色桌面 + 纸张 + 阴影）上传 | 框选 `53% × 66%`，`detected` 生效 |
| 白底扫描样本 | 8 张样本体检 | `borderMean≈243` 回退 94%×94%；亮度/清晰度/对比度均不误报 |
| 进度页 | `PREVIEW_DELAY_MS=5000` 延迟 Mock，在 1.6s 处截图 | 上传阶段 step1 active 时副标题与百分比正确；桌面/手机布局正常 |
