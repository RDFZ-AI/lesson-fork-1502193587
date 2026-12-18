# OCR 通道超时排查报告

> **历史报告（2026-11-28）**：结论已落地为模型替换。`MODEL_OCR` 现为 `deepseek-ai/DeepSeek-OCR`，
> 替换后的准确率、性能与风险见 `docs/ocr-replacement-verification.md`。本文保留作为排查过程与证据记录。

- 对象：`PROVIDER_MODE=live` 下 `role=ocr`（`PaddlePaddle/PaddleOCR-VL-1.5`，硅基流动）
- 环境：Windows / Node 22.22.2 / 服务 PID 24740（2026-11-27 22:15 启动），本地 8790
- 时间：2026-11-28 22:24–22:33（UTC+8）实测
- 结论级别：直接原因**已确认**；上游排队动机**未确认**

## 一、结论摘要

1. **直接原因已确认**：该模型从本机发起的首响应耗时 **50.8–90.9 s**，而本地 OCR 超时为 **25 s**，请求必然在拿到首个响应前被 abort。超时是结果，不是原因。
2. **延迟是"模型特定"的上游问题**：同一密钥、同一网络、同一张图，`Qwen/Qwen3-VL-8B-Instruct` 1.88 s、`deepseek-ai/DeepSeek-OCR` 0.26 s、`DeepSeek-V4.1-Flash` 0.89 s；仅 PaddleOCR-VL-1.5 慢两个数量级。网络、鉴权、模型名、并发、本机资源均已排除。
3. **次生问题已确认**：即使放宽超时，该模型返回的是**普通 Markdown 文本而非 JSON**，仍会在 `parseJsonObject` / schema 校验处失败（`MODEL_BAD_OUTPUT`）；公式上标亦丢失（如 `2^{log_2 3}` 被识别为 `2log23`）。
4. **疑似但未证实**：延迟发生在首 token 之前（1 token 请求仍 74 s，模型仅 0.9B），符合上游排队/调度或按请求装载，但无队列指标与厂商侧证据。
5. 附带的实现偏差：超时 abort 抛的是 `DOMException(code=20)`，不属 `ApiError`，`retryable()` 判否，**实际只尝试 1 次**，与 `RETRY_MAX=2` 的设计意图不一致（当前反而避免了 3×25 s 的更长等待）。

## 二、关键证据

### 2.1 上游探针（全部 HTTP 200，同一 key）

| # | 模型 | 输入 / 输出上限 | TTFB | 总耗时 |
|---|---|---|---|---|
| 1 | PaddleOCR-VL-1.5 | "回复 ok" / 8 tok | 50.81 s | 50.82 s |
| 2 | PaddleOCR-VL-1.5（预热后复测） | "回复 ok" / 8 tok | 56.27 s | 56.28 s |
| 3 | PaddleOCR-VL-1.5 | "hi" / **1 tok** | 73.97 s | 73.98 s |
| 4 | PaddleOCR-VL-1.5（**绕过代理**） | "hi" / 1 tok | 90.85 s | 90.86 s |
| 5 | PaddleOCR-VL-1.5 | 133 KB 样本图 / 64 tok | 58.26 s | 58.27 s |
| 6 | **Qwen3-VL-8B**（同图对照） | 133 KB 样本图 / 64 tok | **1.88 s** | 1.89 s |
| 7 | **DeepSeek-OCR** | "hi" / 4 tok | **0.25 s** | 0.26 s |
| 8 | **DeepSeek-V4.1-Flash** | "回复 ok" / 8 tok | **0.89 s** | 0.90 s |
| 9 | PaddleOCR-VL-1.5（`stream:true`） | "回复 ok" | 70 s 内无响应头（curl `http=000`） | — |

补充：`GET /v1/models?sub_type=chat` 0.24 s 返回 60 个模型，`PaddlePaddle/PaddleOCR-VL-1.5` **在列**；TCP connect 1.17 ms（经代理）/ 66 ms（直连）。说明域名解析、TLS、鉴权、模型 ID、请求体大小均正常。

### 2.2 服务端日志（24 h 内仅 2 次 OCR 调用）

```
14:17:27Z WARN code=20 role=ocr  OCR 主通道失败，切换视觉兜底
14:17:55Z INFO role=ocr   ms=53339   gateway.call
14:18:03Z INFO role=vision ms=8049   gateway.call
14:37:47Z WARN code=20 role=ocr  OCR 主通道失败，切换视觉兜底
14:38:22Z INFO role=ocr   ms=59642   gateway.call
14:38:44Z INFO role=vision ms=22607  gateway.call
```

- 以 `ms` 反推起点，两次 WARN 均恰好落在 **+25.0 s**，与 `OCR_TIMEOUT_SEC=25` 完全吻合；每请求只有 1 条 WARN，证明**未重试**。
- `code=20` 是 `DOMException.ABORT_ERR`，即客户端主动 abort，而非上游 4xx/5xx。
- `gateway.call` 的 `ms` 在 `finally` 中统计，**含降级调用**（53.3 s ≈ 25 s OCR + 28.3 s 兜底；59.6 s ≈ 25 s + 34.6 s），不能读作 OCR 自身耗时。

### 2.3 配置与返回体

- `OCR_TIMEOUT_SEC` 未在 `.env` 设置，取默认 25 s；`LLM_TIMEOUT_SEC=120`；`RETRY_MAX=2`、退避基数 600 ms。
- 图片探针返回：`finish_reason=stop`、`completion_tokens=59`、content 71 字符、**不以 `{` 开头**，为纯 Markdown；同时 `max_tokens=1` 的文本请求仍耗时 74 s。

## 三、排查范围与判定

| 维度 | 观测 | 判定 |
|---|---|---|
| 请求链路 | 模型清单 0.24 s、connect 1.17 ms、HTTP 200 带 usage、同 key 其他模型正常 | 链路正常，**排除** |
| 超时配置 | 25 s 固定上限；上游实测 50–91 s；WARN 精确落在 +25.0 s | 配置**放大**了问题，非根因 |
| 队列与并发 | 24 h 仅 2 次调用，无并发；探针为单请求串行 | 客户端并发**排除**；上游排队**疑似** |
| 模型推理耗时 | 0.9B 模型、1 token 输出仍 74 s；对图片 58 s 返回 59 token | 延迟在首 token 前，**非解码耗时** |
| 资源瓶颈 | 服务进程 46 MB / 累计 CPU 4.4 s；主机 16 GB、空闲 448 MB、CPU 68% | 本机有压力，但同进程对照模型 0.26–1.88 s，**排除为主因** |
| 依赖服务 | 代理存在，但直连 90.85 s 更慢；智谱探活 7.6 s、实际 8–22.6 s 可用 | 代理/智谱**排除** |

## 四、根因判断与不确定性

**已确认**

1. 触发超时的直接原因是上游 `PaddleOCR-VL-1.5` 首响应 50.8–90.9 s，远超本地 25 s 上限。
2. 延迟与该模型强相关，与网络、鉴权、模型 ID、请求体大小、输出长度、并发、代理、本机资源无关。
3. 即使放宽超时，该模型当前输出不满足 JSON 契约，且公式上标丢失，**不能直接用于生产判题链路**。

**疑似（证据不足以定论）**

1. 上游免费模型排队/调度导致排队等待。支持证据：预热复测无改善（非冷启动首请求）、1 token 请求仍 74 s、同 key 其他模型毫秒级；缺口：响应头无 `x-ratelimit-*`/队列字段，无厂商侧指标。
2. 该模型按请求做版面/文档预处理管线，抬高了首 token 延迟。反证：纯文本 "hi" 同样慢，无法用版面解析解释，可信度较低。

**无法确认，需补充信息**

- 该账号的并发/RPM 配额与是否处于免费低优先级队列（控制台配额页）。
- 厂商侧队列深度、GPU 负载、是否有故障公告（status 页 / 工单回复）。
- 流式是否被支持：70 s 未返回任何响应头，无法区分"不支持"与"排队中"。
- 换网络/换地域的对照结果（本次仅本机 + 直连两条路径）。

## 五、处置建议

1. **短期**：OCR 主通道改用 `Qwen/Qwen3-VL-8B-Instruct` 或 `deepseek-ai/DeepSeek-OCR`（实测 0.26–1.88 s），保留 GLM 兜底；切换前需用 8 条样本回归题干与公式准确率。
2. **不建议**仅把 `OCR_TIMEOUT_SEC` 提到 90 s：单题识别将达 1.5–2 min，且仍会因非 JSON 输出失败。
3. **契约修复**：对该模型显式约束 `response_format`/JSON 示例，或在网关层增加"文本→结构化"的适配与校验；同时把 `AbortError` 纳入显式分类，明确超时是否重试。
4. **可观测性**：按 `role+model` 记录 TTFB 与 P95，超过 10 s 触发告警；探活阈值与真实超时解耦，避免 `/models/health` 的 12 s 探针永久误报。
