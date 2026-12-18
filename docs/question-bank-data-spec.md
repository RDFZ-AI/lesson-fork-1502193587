# 错题本题库数据规范（v1.2）

> 用途：交给其他 AI 批量生成题库内容时的**唯一字段口径**。本文只定义结构与规则，不包含任何真实题目。
> 适用系统：本仓库 `v4`（React + Fastify + SQLite）。字段名以本规范为准，导入前不得改名。
>
> v1.1 变更（2026-12-05）：`topic` 由 2 个扩到 15 个，覆盖高一暑假/寒假讲义全部讲次。
> v1.2 变更（2026-12-05）：新增可选字段 `figures`，允许图象题/带图题；W7 由“禁止无图”改为“有图必附、无图必文字化”。`schema_version` 升为 `"1.2"`，其余字段与 v1.1 完全兼容。

## 0. 先读这三条

1. **一题一对象**：每个题目是一个 JSON 对象；批量交付为 JSON 数组，UTF-8 无 BOM。
2. **只写内容，不写运行态**：`review_status`、`created_at`、`updated_at` 允许填写，但导入后由系统接管；学生个人的错题原因、掌握态**不属于题库**。
3. **真题必须标记**：生成时不得猜测或补全。

## 1. 顶层字段

| 字段                  | 含义        | 类型      | 必填   | 格式 / 取值范围                                              | 示例                               |
| ------------------- | --------- | ------- | ---- | ------------------------------------------------------ | -------------------------------- |
| `schema_version`    | 规范版本      | string  | 是    | 固定 `"1.2"`                                             | `"1.2"`                          |
| `question_id`       | 题目编号，全局唯一 | string  | 是    | `^[A-Z]{2,6}-[A-Z0-9]{2,8}-\d{3}$`，全大写                 | `"M-TOP-001"`                    |
| `subject`           | 学科        | string  | 是    | 枚举：`math`（当前系统仅支持）；`physics`/`chemistry`/`biology` 为预留 | `"math"`                         |
| `topic`             | 专题        | string  | 是    | 小写 kebab-case；枚举见 §4.4（15 个）                          | `"logarithm"`                    |
| `chapter`           | 教材章节      | string  | 是    | 与教材目录一致，中文，2–40 字                                      | `"第四章 指数函数与对数函数"`                |
| `knowledge_points`  | 知识点       | array   | 是    | 1–5 个字符串；用教材节点名，不用自造简称                                 | `["对数运算", "换底公式"]`               |
| `question_type`     | 题型        | string  | 是    | 枚举见 §4.1                                               | `"solution"`                     |
| `stem`              | 题干（富文本）   | string  | 是    | Markdown + LaTeX；行内 `$...$`，独立公式 `$$...$$`；10–800 字    | `"（题干文本，公式写作 $x^{2}$）"`          |
| `stem_plain`        | 题干纯文本     | string  | 是    | 不含 Markdown/`$`；上标 `^{}`、下标 `_{}`；用于试卷图渲染              | `"（题干纯文本，x^{2}）"`                |
| `figures`           | 题图        | array   | 否    | 0–4 张；见 §3.4；题干出现“如图”时必须非空                        | 见 §3.4                           |
| `options`           | 选项列表      | array   | 条件必填 | 选择题必填（2–8 项）；非选择题为 `[]`                                | 见 §2                             |
| `answer`            | 正确答案      | string  | 是    | LaTeX 或纯文本；多选按字母升序拼接；多空用 `；` 分隔                        | `"A"` / `"AC"` / `"$x=1$；$x=2$"` |
| `analysis`          | 解析（给人看）   | string  | 是    | Markdown + LaTeX；30–1200 字；须与 `answer` 一致              | `"（解析文本，含关键步骤与结论）"`              |
| `error_labels`      | 该题常见错因    | array   | 是    | 七选一标签的子集，1–3 个；枚举见 §4.2                                | `["formula_misuse"]`             |
| `difficulty`        | 难度        | integer | 是    | `1` 易 / `2` 中 / `3` 难                                  | `2`                              |
| `tags`              | 标签        | array   | 是    | 0–8 个；小写 kebab-case；不含空格与中文标点                          | `["logarithm", "domain"]`        |
| `source`            | 来源        | object  | 是    | 见 §3.1；禁止空壳                                            | 见 §3.1                           |
| `is_exam_question`  | 是否真题/考试原卷 | boolean | 是    | `true` 时不送生成式模型                                        | `false`                          |
| `standard_solution` | 结构化标准解    | object  | 是    | 见 §3.2；判题依赖，不可缺                                        | 见 §3.2                           |
| `full_derivation`   | 完整推导      | array   | 是    | 3–12 段；每段 `{text, latex}`                              | 见 §3.3                           |
| `review_status`     | 默认复习状态    | string  | 否    | 枚举见 §4.3；导入后由系统维护，生成时固定 `new`                          | `"new"`                          |
| `created_at`        | 创建时间      | string  | 是    | ISO 8601 带时区，`YYYY-MM-DDTHH:mm:ss+08:00`               | `"2026-12-05T10:00:00+08:00"`    |
| `updated_at`        | 更新时间      | string  | 是    | 同上；`>= created_at`                                     | `"2026-12-05T10:00:00+08:00"`    |

### 字段归属（避免把运行态写进题库）

| 字段                                | 归属     | 说明                     |
| --------------------------------- | ------ | ---------------------- |
| `question_id` … `full_derivation` | 题库（内容） | 由内容生成方填写               |
| `review_status`                   | 运行态    | 导入后由复习调度维护，生成方只填 `new` |
| `created_at` / `updated_at`       | 元数据    | 生成方填生成时间，导入时可被系统覆盖     |
| 学生实际错因、掌握度、复习次数                   | 运行态    | **不在题库中**，由批改与复习记录产生   |

## 2. 选项对象（`options[]`）

| 字段     | 含义   | 类型     | 必填  | 格式 / 取值                             | 示例                      |
| ------ | ---- | ------ | --- | ----------------------------------- | ----------------------- |
| `key`  | 选项字母 | string | 是   | 大写 `A`–`H`，从 `A` 连续编号，不跳号           | `"A"`                   |
| `text` | 选项内容 | string | 是   | Markdown + LaTeX；1–200 字；不含 `A.` 前缀 | `"（选项文本，公式写作 $x^{2}$）"` |

规则：选择题至少 2 项；正确答案必须在 `options` 的 `key` 中；非选择题 `options=[]`，`answer` 直接给结果。

## 3. 对象字段

### 3.1 `source`

| 字段             | 含义   | 类型             | 必填  | 格式 / 取值                                      | 示例              |
| -------------- | ---- | -------------- | --- | -------------------------------------------- | --------------- |
| `type`         | 来源类型 | string         | 是   | `self_built` / `textbook` / `exam` / `other` | `"self_built"`  |
| `url`          | 来源链接 | string \| null | 是   | 无则 `null`；有则 `https://` 开头                   | `null`          |
| `license_note` | 授权说明 | string         | 是   | 5–120 字；自拟写"自拟题"，教材写版本与页码                    | `"自拟题，未使用外部素材"` |

`type=exam` 或来源为考试原卷时，`is_exam_question` 必须为 `true`。

### 3.2 `standard_solution`

| 字段       | 含义   | 类型     | 必填  | 格式 / 取值             | 示例        |
| -------- | ---- | ------ | --- | ------------------- | --------- |
| `method` | 解法名称 | string | 是   | 4–40 字              | `"换元法"`   |
| `nodes`  | 解题节点 | array  | 是   | 3–7 个，见下表           | 见下        |
| `answer` | 标准答案 | string | 是   | 必须与顶层 `answer` 完全一致 | `"$x=1$"` |

`nodes[]`：

| 字段                    | 含义     | 类型     | 必填  | 格式 / 取值                   |
| --------------------- | ------ | ------ | --- | ------------------------- |
| `node_id`             | 节点编号   | string | 是   | `n1`…`n7`，从 1 连续          |
| `goal`                | 该步目标   | string | 是   | 8–40 字，动词开头               |
| `formula`             | 该步核心式子 | string | 是   | LaTeX，不含 `$`              |
| `depends_on`          | 依赖节点   | array  | 是   | 前序 `node_id`；首节点 `[]`     |
| `common_errors`       | 常见错误标签 | array  | 是   | §4.2 枚举子集，1–2 个           |
| `pass_criteria`       | 判分依据   | string | 是   | 10–80 字，写"写对什么算过"         |
| `misconceptions`      | 典型误解   | array  | 否   | `[{id, claim}]`，最多 3 条    |
| `mutation_candidates` | 变式槽    | array  | 否   | `[{op, from, to}]`，最多 3 条 |

### 3.3 `full_derivation[]`

| 字段      | 含义   | 类型             | 必填  | 格式 / 取值                  | 示例         |
| ------- | ---- | -------------- | --- | ------------------------ | ---------- |
| `text`  | 推导段落 | string         | 是   | 10–300 字；一段一个意思          | `"（推导说明）"` |
| `latex` | 对应公式 | string \| null | 是   | LaTeX，不含 `$`；无公式填 `null` | `"x=1"`    |

### 3.4 `figures[]`（v1.2 新增，可选）

| 字段      | 含义   | 类型     | 必填  | 格式 / 取值                                      |
| ------- | ---- | ------ | --- | -------------------------------------------- |
| `url`   | 图片地址 | string | 是   | `https://` 开头，或相对 JSON 所在目录的路径（如 `figures/M-SOL-003.png`） |
| `alt`   | 图片说明 | string | 是   | 5–60 字，描述图里画了什么（图形、标注、关键点），供无障碍与检索            |
| `caption` | 图注   | string | 否   | 0–40 字，展示在图下方                                 |

规则：
1. 题干出现“如图 / 图中 / 下图”时，`figures` 必须非空，否则按 H13 拒收。
2. 图只承载形状、位置、遮挡关系这类**不可文字化**的信息；角度、长度、垂直平行等条件必须写进 `stem` 或 `analysis`，不得只靠读图。
3. 图片放 JSON 同目录的 `figures/` 子目录，命名 `{question_id}.png`；`url` 用相对路径，导入时随 JSON 一起上传。
4. 每张图必须有 `alt`，`alt` 不得为空或只写“图”。

## 4. 枚举字典

### 4.1 `question_type`

| 值               | 含义    | 对 `options` 的要求                      |
| --------------- | ----- | ------------------------------------ |
| `single_choice` | 单选    | 2–8 项，`answer` 为单个字母                 |
| `multi_choice`  | 多选    | 2–8 项，`answer` 为字母升序拼接               |
| `fill_blank`    | 填空    | `[]`，多空用 `；` 分隔                      |
| `solution`      | 解答/计算 | `[]`，`answer` 给最终结果                  |
| `true_false`    | 判断    | `[]`，`answer` 为 `"true"` / `"false"` |

### 4.2 `error_labels` / `common_errors`

固定七选一体系，**不得新增值**：

| 值                    | 中文   |
| -------------------- | ---- |
| `concept_misuse`     | 概念误用 |
| `condition_omission` | 条件遗漏 |
| `formula_misuse`     | 公式误用 |
| `sign_error`         | 符号错误 |
| `step_skip`          | 跳步   |
| `calculation_error`  | 计算失误 |
| `reading_error`      | 审题偏差 |

### 4.3 `review_status`

| 值           | 含义  | 生成时是否可用 |
| ----------- | --- | ------- |
| `new`       | 未开始 | ✅ 唯一允许  |
| `learning`  | 学习中 | ❌ 运行态   |
| `reviewing` | 复习中 | ❌ 运行态   |
| `mastered`  | 已掌握 | ❌ 运行态   |

### 4.4 `topic`（v1.1 全量枚举）

一个 `topic` 对应讲义的一个连续单元，同一单元跨两讲的合并为一个 topic。新增专题必须先改本节并升 `schema_version`，再在 v4 `types.ts` 与导入器白名单登记；不得在数据里直接写枚举外的值。

| 值                  | 含义                     | 对应讲次（赵礼显 2026 届）        |
| ------------------ | ---------------------- | ---------------------- |
| `bridging`         | 初高衔接（代数变形、根式、因式分解）    | 暑假 1–2                 |
| `set`              | 集合概念与运算               | 暑假 3                   |
| `logic`            | 常用逻辑用语（充分必要、量词）       | 暑假 4                   |
| `quadratic`        | 三个二次（二次方程、不等式、函数）     | 暑假 5                   |
| `mean-inequality`  | 均值不等式                 | 暑假 6                   |
| `function-concept` | 函数的定义与表示              | 暑假 7                   |
| `function-range`   | 值域（求法与题型）             | 暑假 8                   |
| `monotonicity`     | 函数单调性                 | 暑假 9                   |
| `parity`           | 函数奇偶性                 | 暑假 10                  |
| `power-function`   | 幂函数                   | 暑假 11                  |
| `exponential`      | 指数运算与指数函数             | 暑假 12–13               |
| `logarithm`        | 对数运算与对数函数             | 暑假 14–15               |
| `vector`           | 平面向量（线性运算、基本定理、数量积）   | 寒假 1–3                 |
| `triangle`         | 解三角形（正弦、余弦定理及综合）      | 寒假 4–6                 |
| `solid-geometry`   | 立体几何（位置关系、平行、垂直、表面积体积） | 寒假 7–10                |

## 5. 字段命名规则

| 规则   | 说明                                                              |
| ---- | --------------------------------------------------------------- |
| 命名风格 | `snake_case`，全小写；禁止驼峰、连字符、中文键名                                  |
| 语义   | 用业务语义，不用缩写（`knowledge_points` 不写 `kp`）                          |
| 布尔   | `is_` / `has_` 前缀，值只能是 `true` / `false`                         |
| 数组   | 复数名词（`options`、`tags`、`nodes`）                                  |
| 枚举值  | 小写 `snake_case`（`single_choice`）；标签用 `kebab-case`（`log-domain`） |
| ID   | `question_id` 全大写；`node_id` 为 `n1`…；同一文件内不得重复                   |
| 时间   | 统一 `created_at` / `updated_at`，ISO 8601 带时区，不用时间戳数字             |
| 禁止字段 | 不允许自造字段；确需扩展先改本规范并升 `schema_version`                            |

`question_id` 建议结构：`{学科码}-{专题码}-{三位序号}`，学科码如 `M`（数学）、`P`（物理），专题码 2–8 位，序号从 `001` 起。

## 6. 内容一致性要求

1. **题干三处一致**：`stem`、`stem_plain`、`analysis` 描述的题目必须相同；`stem_plain` 只去掉 Markdown/`$`，不改写措辞。
2. **答案一致**：顶层 `answer` 与 `standard_solution.answer` 必须逐字符一致（含 LaTeX）。
3. **选项一致**：选择题 `answer` 的字母必须存在于 `options`；干扰项不得与正确项等价。
4. **解析可推导**：`analysis` 与 `full_derivation` 的结论必须能推出 `answer`，不得出现"显然可得"式跳步。
5. **节点可判分**：每个 `node.goal` 必须对应 `pass_criteria`；无判据的步骤不得进入 `nodes`。
6. **错因不臆测**：`error_labels` 只标该题**常见**错因，不写具体学生的实际错因；数量 1–3 个。
7. **难度自洽**：`difficulty=1` 节点数 3–4；`=2` 为 4–6；`=3` 为 5–7；与解析长度不矛盾。
8. **公式规范**：只用 LaTeX；行内 `$...$`，独立 `$$...$$`；不用 `\(...\)`、不用 Unicode 上下标（`²`、`₂`）；花括号成对。
9. **单位与符号**：全篇统一（如 `\mathrm{cm}` 或 `\text{cm}` 二选一）；中文标点只出现在中文文本中，公式内用英文符号。
10. **真题标记**：来源为考试原卷必须 `is_exam_question=true`，且解析不得声称"官方答案"。
11. **无重复**：`question_id` 全局唯一；题干归一化后（去空格/标点）不得与其他题重复。
12. **无隐私与侵权**：不得包含真实姓名、学校、考号；引用教材需在 `license_note` 写明版本页码。

## 7. 校验规则

### 7.1 必过（Hard，任一失败即整条拒收）

| #   | 规则                                                               | 判定        |
| --- | ---------------------------------------------------------------- | --------- |
| H1  | JSON 可解析，顶层为对象，批量文件为数组                                           | 解析失败即拒收   |
| H2  | `schema_version="1.2"`                                           | 不等即拒收     |
| H13 | 题干含“如图/图中/下图”时 `figures` 非空，且每张图有 `alt`                   | 缺图即拒收     |
| H3  | 必填字段齐全（§1 标记"是"）                                                 | 缺一即拒收     |
| H4  | `question_id` 匹配正则且文件内唯一                                         | 重复/格式错即拒收 |
| H5  | `subject` / `question_type` / `error_labels` / `difficulty` 在枚举内 | 越界即拒收     |
| H6  | 选择题 `options` 2–8 项，`key` 从 `A` 连续                               | 跳号/不足即拒收  |
| H7  | 选择题 `answer` 的每个字母都在 `options[].key` 中                           | 不存在即拒收    |
| H8  | `standard_solution.nodes` 3–7 个，`node_id` 从 `n1` 连续              | 不满足即拒收    |
| H9  | 顶层 `answer` === `standard_solution.answer`                       | 不一致即拒收    |
| H10 | 时间符合 ISO 8601 带时区，且 `updated_at >= created_at`                   | 不满足即拒收    |
| H11 | `is_exam_question` 为布尔值；`source.type=exam` 时必须为 `true`           | 冲突即拒收     |
| H12 | 文本中无 `<script`、无 `javascript:`、无 HTML 标签                         | 命中即拒收     |

### 7.2 建议（Warn，记录但不阻断）

| #   | 规则                                         |
| --- | ------------------------------------------ |
| W1  | `stem` 长度 10–800 字；超长建议拆分                  |
| W2  | `analysis` 30–1200 字；过短可能缺步骤               |
| W3  | `tags` ≤8 个，且不含与 `knowledge_points` 完全重复的项 |
| W4  | `knowledge_points` 1–5 个，名称与教材目录一致         |
| W5  | LaTeX 花括号配平、`\left`/`\right` 成对            |
| W6  | 同一 `topic` 下难度分布大致均衡（1/2/3 各占 20%–50%）     |
| W7  | 允许图象题：题干可写“如图”，但必须附 `figures`（§3.4）；图只承载形状、位置等不可文字化的信息，关键条件仍要写进题干或解析 |

### 7.3 交付前自检脚本建议

```text
1) JSON.parse 全量通过
2) question_id 去重
3) 选择题答案 ⊆ 选项
4) 七个错因标签白名单过滤
5) 时间字段正则 ^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$
6) 禁用字符扫描：<script、javascript:、\(
```

## 8. JSON 骨架（占位符，不是题目内容）

```json
{
  "schema_version": "1.2",
  "question_id": "M-XXX-001",
  "subject": "math",
  "topic": "topic-name",
  "chapter": "第X章 章节名",
  "knowledge_points": ["知识点一", "知识点二"],
  "question_type": "single_choice",
  "stem": "（题干文本，公式写作 $x^{2}$）",
  "stem_plain": "（题干纯文本，x^{2}）",
  "options": [
    { "key": "A", "text": "（选项 A 文本）" },
    { "key": "B", "text": "（选项 B 文本）" },
    { "key": "C", "text": "（选项 C 文本）" },
    { "key": "D", "text": "（选项 D 文本）" }
  ],
  "answer": "A",
  "analysis": "（解析文本，说明关键步骤与结论）",
  "error_labels": ["formula_misuse"],
  "difficulty": 2,
  "tags": ["tag-one", "tag-two"],
  "source": {
    "type": "self_built",
    "url": null,
    "license_note": "自拟题，未使用外部素材"
  },
  "is_exam_question": false,
  "standard_solution": {
    "method": "（解法名称）",
    "nodes": [
      {
        "node_id": "n1",
        "goal": "（该步目标，动词开头）",
        "formula": "x^{2}",
        "depends_on": [],
        "common_errors": ["concept_misuse"],
        "pass_criteria": "（写对什么算过这一步）"
      }
    ],
    "answer": "A"
  },
  "full_derivation": [
    { "text": "（推导段落）", "latex": null }
  ],
  "review_status": "new",
  "created_at": "2026-12-05T10:00:00+08:00",
  "updated_at": "2026-12-05T10:00:00+08:00"
}
```

## 9. 交付格式

| 项   | 要求                                                              |
| --- | --------------------------------------------------------------- |
| 文件  | 一个专题一个 `.json` 文件，UTF-8 无 BOM；文件名 `{subject}-{topic}-{批次}.json` |
| 顶层  | JSON 数组，元素为 §1 对象；不要包 `{data: [...]}`                           |
| 数量  | 单文件 20–100 题；超过 100 拆文件                                         |
| 顺序  | 按 `question_id` 升序                                              |
| 禁止  | 注释、尾逗号、Markdown 代码块包裹、真实题目以外的说明文字                               |
| 附带  | 同目录一份 `README.txt`：生成模型、生成日期、题目数量、人工复核人                         |

## 10. 附：与当前 v4 题库的字段映射

当前系统的 `Question` 只消费下列字段；其余为**扩展字段**，导入器应保留原始 JSON，不要静默丢弃。

| 本规范字段                                                                       | v4 现有字段                    | 处理                                             |
| --------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------- |
| `question_id` / `subject` / `topic` / `chapter`                             | 同名                         | 直接映射                                           |
| `stem` / `stem_plain`                                                       | 同名                         | 直接映射                                           |
| `knowledge_points`                                                          | 同名                         | 直接映射（数组）                                       |
| `difficulty`                                                                | `difficulty: 1\|2\|3`      | 直接映射                                           |
| `source`                                                                    | 同名                         | 直接映射；当前 TS 类型仅允许 `type="self_built"`，用其他值需先扩类型 |
| `standard_solution`                                                         | 同名                         | 直接映射；`nodes[].pass_criteria` 判题必需              |
| `full_derivation`                                                           | 同名                         | 直接映射                                           |
| `answer`                                                                    | `standard_solution.answer` | 两处必须一致                                         |
| `analysis`                                                                  | 无独立字段                      | 可拼入 `full_derivation`，或作为展示字段存扩展               |
| `question_type` / `options`                                                 | 无                          | 扩展字段；当前判题按解答题处理                                |
| `error_labels`                                                              | 题库节点 `common_errors`       | 可作为常见错因参考，不替代节点级标签                             |
| `tags` / `is_exam_question` / `review_status` / `created_at` / `updated_at` | 无或运行态                      | 扩展字段；`is_exam_question` 必须在导入时转成图片/题目标记        |
