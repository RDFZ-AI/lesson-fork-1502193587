# 模型 API（`/v1`）与运行模式

本文档说明如何创建 API Key、通过 `/v1` 调用服务端已配置的模型（硅基流动 / 智谱），以及 `AUTH_MODE` / `MODEL_MODE` 两个运行模式开关。密钥与上游配置只在服务端 `.env` / 环境变量中维护，不会下发到浏览器或客户端。

## 1. 启动方式

**方式一：随课件应用一起提供（挂在平台前缀下）**

课件应用已注册 `/api/keys` 与 `/v1/*`，部署后在 rdfz.ai 课件地址下访问，例如：
`https://<课件域名>/lesson-app/<lessonId>/v1/chat/completions`（是否需要平台网关透传由平台侧决定）。

**方式二：独立进程（推荐给外部程序调用）**

```bash
pnpm run start:api      # 等价于 pnpm --filter @cuoti/server api
```

默认监听 `API_HOST=127.0.0.1`、`API_PORT=8788`，只暴露 `/api/keys` 与 `/v1/*`，不加载宿主 SDK、不暴露课件业务接口。对外提供 HTTPS 时请在前面加 Nginx / Caddy 反向代理，不要在公网直接暴露明文端口。

独立入口强制直连模型：`MODEL_MODE=platform` 时没有直连目标，`/v1` 请求会返回 `503 MODEL_NOT_CONFIGURED`。

## 2. 运行模式

| 环境变量 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `AUTH_MODE` | `local+platform` / `platform` | `local+platform` | `platform`：停用本地账号，`/api/auth` 写接口返回 `410 HOST_IDENTITY_REQUIRED`，业务接口只认宿主注入的学生身份（对齐平台接入模式） |
| `MODEL_MODE` | `auto` / `direct` / `platform` | `auto` | `auto`：有直连配置走直连，否则/失败且处于课件上下文时回退平台模型；`direct`：只走直连（`/v1` 始终如此）；`platform`：只走平台模型（旧 `DIRECT_MODELS=0` 等价于此） |

## 3. 逻辑模型别名

客户端只看到稳定别名，上游模型换代时无需改客户端：

| 别名 | 通道 | 默认上游 | 当前允许的接口 |
|---|---|---|---|
| `cuoti-chat` | 解题 / 对话 | 硅基流动 `DeepSeek-V4.1-Flash`（失败兜底智谱 `glm-5.3-flash`） | `/v1/chat/completions`（仅文本） |
| `cuoti-vision` | 看图对话 / 手写识别 | 智谱 `glm-5.3-flash`（失败兜底 DeepSeek） | `/v1/chat/completions`（支持 `image_url`） |
| `cuoti-ocr` | 印刷体 OCR | 硅基流动 `PaddleOCR-VL-1.5`（兜底 DeepSeek） | `/v1/ocr` |
| `cuoti-asr` | 语音转写 | 硅基流动 `XingChenASR-V3.2-Ultra` | `/v1/audio/transcriptions` |

可用 `GET /v1/models` 查看当前 Key 可用的别名（返回 `id` / `capabilities` / 上游模型名，不含上游地址与密钥）。

## 4. 创建与管理 API Key

先登录（本地账号登录后前端自动携带 Bearer 令牌；宿主模式由平台学生身份提供身份），再调用：

```bash
# 创建密钥（明文 secret 只在本次响应返回）
curl -X POST https://<api-host>/api/keys \
  -H "Authorization: Bearer <本地账号会话令牌>" \
  -H "Content-Type: application/json" \
  -d '{"name":"我的脚本","scopes":["chat","ocr","asr","usage:read"],"expires_in_days":90,"rpm":60}'
```

响应：

```json
{
  "key": {
    "key_id": "key_xxxxxxxxxxxxxxxx", "owner_id": "local:u_local_xxx", "owner_kind": "local",
    "name": "我的脚本", "prefix": "a1b2c3d4", "scopes": ["chat", "ocr", "asr", "usage:read"],
    "models": null, "rpm": 60, "tpm": 40000, "daily_tokens": 200000,
    "expires_at": "2027-03-19T00:00:00.000Z", "revoked_at": null,
    "created_at": "2026-12-19T00:00:00.000Z", "last_used_at": null
  },
  "secret": "ck_live_a1b2c3d4_<随机串>"
}
```

- 明文格式：`ck_live_<8 位 prefix>_<随机串>`；服务端只保存 `sha256(pepper + 完整 key)` 与 prefix，**遗失无法找回**，只能吊销后重建。
- `GET /api/keys` 列出本人的密钥（永远不含明文与哈希）；`DELETE /api/keys/<key_id>` 立即吊销。
- 可选参数：`scopes`（默认 `["chat"]`，枚举 `chat / ocr / asr / usage:read`）、`models`（别名白名单，`null` 表示全部；默认只能由本人创建且不能超过服务端可用别名）、`expires_in_days`（1–365，默认 90）、`rpm`（1–600，默认 60）、`tpm`（默认 40000）、`daily_tokens`（默认 200000）。
- 前端入口：网页右上角「设置」→「API 密钥」区块，可创建、复制一次性明文、查看权限/最近使用时间、吊销。
- `/api/keys` 不接受 API Key 自身；`/v1/*` 不接受会话 JWT。

## 5. 调用示例

所有请求使用 `Authorization: Bearer ck_live_...`（或 `x-api-key: ck_live_...`）。响应头包含 `x-request-id`。

### 5.1 对话（OpenAI 兼容）

```bash
curl -X POST https://<api-host>/v1/chat/completions \
  -H "Authorization: Bearer ck_live_xxx_xxx" \
  -H "Content-Type: application/json" \
  -d '{"model":"cuoti-chat","messages":[{"role":"user","content":"只回复 pong"}],"max_tokens":32}'
```

- 请求字段：`model`（必填）、`messages`（1–40 条，`role` 取 `system/user/assistant`，`content` 为字符串或 `{type:"text",text}` / `{type:"image_url",image_url:{url:"data:image/png;base64,..."}}` 数组，总文本 ≤ 32000 字符，单次最多 4 张图且单图 ≤ 8MB）、`max_tokens`（1–8192，默认 2048）、`temperature`（0–2，默认 0.7）、`stream`（布尔）。
- 图片仅允许 `data:image/(png|jpeg|webp|gif);base64,...`（拒绝 http(s) URL，避免 SSRF），且只有 `cuoti-vision` 接受图片；`cuoti-chat` 带图片会返回 `400 VISION_NOT_SUPPORTED`。
- 非流式响应为标准 `chat.completion` 形状，含 `usage`。
- 流式（`"stream": true`）返回 `text/event-stream`：`data: {"choices":[{"delta":{"content":"..."}}]}`，结束为 `data: [DONE]`。流式场景 `usage` 为字符数估算值（约 4 字符 / token），审计中标记 `estimated: true`。

### 5.2 OCR

```bash
curl -X POST https://<api-host>/v1/ocr \
  -H "Authorization: Bearer ck_live_xxx_xxx" \
  -F "file=@question.png" \
  -F "store=0"
```

- `file`：jpeg / png / webp，≤ 10MB；`store=1` 时把原图额外存入归档 Blob（默认不存）。
- 返回 `{ "request_id", "model": "cuoti-ocr", "text", "meta": { "ms", "bytes", "mime" } }`。PaddleOCR-VL 单次常见 30–70 秒，服务端超时由 `OCR_TIMEOUT_SEC`（默认 150 秒）控制，客户端请设置足够长的超时。

### 5.3 语音转写

```bash
curl -X POST https://<api-host>/v1/audio/transcriptions \
  -H "Authorization: Bearer ck_live_xxx_xxx" \
  -F "file=@answer.webm" \
  -F "model=cuoti-asr"
```

- `file`：`webm / ogg / wav / mp3 / m4a`，≤ 10MB（校验文件头魔数，不只看 MIME）；`model` 只能为 `cuoti-asr`；`store=0` 可关闭本次音频归档（默认归档，受 `ARCHIVE_MODE` / `ASR_ARCHIVE` 控制）。
- 返回 `{ "text", "request_id", "model": "cuoti-asr", "utterance_id"? }`；音频存入 `<ARCHIVE_ROOT>/blobs/sha256/...`，转写记录写入 `<ARCHIVE_ROOT>/asr/<yyyy-mm>/<utterance_id>.json`。

### 5.4 用量

```bash
curl "https://<api-host>/v1/usage?days=7" -H "Authorization: Bearer ck_live_xxx_xxx"
```

返回该 Key 最近 N 天（1–31，默认 1）的请求数与 token 汇总；需要 `usage:read` scope。用量从 `<ARCHIVE_ROOT>/audit/<yyyy-mm-dd>.jsonl` 回放统计，`ARCHIVE_MODE=0` 时没有审计文件，跨重启不保留历史统计。

## 6. 错误码

| HTTP | code | 触发场景 |
|---|---|---|
| 400 | `BAD_REQUEST` / `BAD_IMAGE` / `VISION_NOT_SUPPORTED` / `MODEL_NOT_CHAT` / `MESSAGE_TOO_LONG` / `BAD_MIME` | 请求体、图片、音频、模型与接口不匹配 |
| 401 | `API_KEY_MISSING` / `API_KEY_INVALID` / `API_KEY_REVOKED` / `API_KEY_EXPIRED` | 缺少/伪造/已吊销/过期的 API Key（会话 JWT 传入 `/v1` 也是 `API_KEY_INVALID`） |
| 403 | `API_SCOPE_DENIED` / `MODEL_NOT_ALLOWED` | Key 缺少 scope，或调用不在 `models` 白名单内的别名 |
| 404 | `MODEL_NOT_FOUND` / `NOT_FOUND` | 未知别名 / 不存在的密钥 |
| 429 | `RATE_LIMITED` / `QUOTA_EXCEEDED` | 每分钟请求数、每分钟 token、每日 token 超限；响应带 `Retry-After`（秒） |
| 502 / 503 / 504 | `MODEL_AUTH_FAILED` / `MODEL_NOT_FOUND` / `MODEL_UPSTREAM_BUSY` / `MODEL_UPSTREAM_TIMEOUT` / `MODEL_NOT_CONFIGURED` / `ASR_UNAVAILABLE` / `ASR_UPSTREAM_ERROR` | 上游模型错误或未配置（错误信息已脱敏，不包含上游密钥与地址） |

错误响应统一为 `{ "error": { "code", "message", "hint" } }`。

## 7. 限流、熔断与配额说明

- **每分钟请求 / token**：进程内滑动窗口（单实例有效；多实例部署需改造为共享存储如 Redis）。
- **每日 token**：按当日审计文件汇总；`ARCHIVE_MODE=0` 时跨重启不保留。
- **上游兜底**：同一角色按目标链依次尝试（主目标失败重试 ≤ `GATEWAY_MAX_RETRIES` 次后切下一个目标）；连续失败达到 `GATEWAY_BREAKER_THRESHOLD` 次后熔断 `GATEWAY_BREAKER_COOLDOWN_MS`，冷却后半开试探一次；`/v1` 不回退平台模型。
- **探活缓存**：`/api/models/health` 的通道探活结果缓存 `GATEWAY_HEALTH_CACHE_MS`（默认 60 秒），避免频繁触发 PaddleOCR 的慢探活。

## 8. 数据存档联动

- ASR 音频与转写、账号快照、用户 `db.json` 快照、模型调用审计统一写入 `ARCHIVE_ROOT`（默认：有 `RDFZ_SCHOOL_DATA_ROOT` 时为 `<school>/lesson-archive/<lessonId>`，否则 `data/archive`）。目录布局与一次性快照命令见 `docs/模型网关与数据存档-实施清单.md`：
  - `pnpm run archive:snapshot`：账号快照 + 本地用户数据快照 + 当日清单（SHA-256）。
  - `pnpm run archive:prune -- --dry-run` / `pnpm run archive:prune`：按 `ASR_ARCHIVE_KEEP_DAYS`（默认 180，0 为永久）清理过期 ASR 记录与无引用 Blob。
- `/api/archive/summary`、`/api/archive/export` 返回当前身份的归档概览/ASR 记录清单；`POST /api/archive/claim` 需同时具备本地账号会话与平台学生上下文，只记录认领映射，不自动合并业务数据。
- 归档文件不含明文密码、JWT、会话令牌、上游密钥或 API Key 原文；`ARCHIVE_ROOT` 不可指向静态资源目录。
- `/api/asr`（课件内语音输入）与 `/v1/audio/transcriptions` 均会在归档开启时落档，`store=0` 可对单次请求关闭归档。
