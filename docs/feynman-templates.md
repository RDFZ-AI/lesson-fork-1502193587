# 费曼追问模板库（feynman-tpl-2.0.0）

> V4 §8.7 未随文档提供《费曼追问模块_实现任务书》，本文件是按 §8.7 口径自行设计的实现版，
> 供复核。所有问句由服务端 `render(模板, 槽位)` 拼装，**模型只填槽、不写句子**。

## 1. 硬约束（逐条可测）

| 约束 | 实现 | 校验点 |
|---|---|---|
| 第一人称 | 每条模板含「我」 | `validateQuestion` 检查 `text.includes('我')` |
| ≤60 字 | 槽位先裁剪再渲染 | `[...text].length <= 60` |
| 禁考官句式 | 模板里不出现「请解释/请说明/请指出/请回答」 | 命中即判不合格 |
| 必含本题 verbatim | 至少一个槽位值原样出现在问句里 | 与 goal/student_action/formula/misconception/mutation_to/prior_answer 比对 |
| 槽位缺失降级 | 首选 → 同方向次选 → T0 | `renderWithFallback` 返回 degraded 标记 |

## 2. 七类错因 → 提问方向

| 错因主标签 | 方向 `probe_type` | 首选模板 |
|---|---|---|
| 概念误用 | counterexample 反例 | A1_COUNTER |
| 条件遗漏 | boundary 边界 | A2_BOUNDARY |
| 符号错误 | causality 因果 | A3_CAUSAL |
| 公式误用 | causality 因果 | A3_CAUSAL |
| 跳步 | causality 因果 | A3_CAUSAL |
| 计算失误 | transfer 迁移 | A4_TRANSFER |
| 审题偏差 | boundary 边界 | A2_BOUNDARY |

## 3. 模板

| id | 轮次 | 模板（槽位用 `{}`） |
|---|---|---|
| A1_COUNTER | ask | 我没太懂「{goal}」。我按「{misconception}」想的，这样为什么不行？ |
| A2_BOUNDARY | ask | 如果题里把 {mutation_from} 换成 {mutation_to}，「{goal}」还成立吗？我拿不准。 |
| A3_CAUSAL | ask | 我没跟上「{goal}」这一步。你说「{student_action}」，怎么就推到「{formula}」了？ |
| A4_TRANSFER | ask | 我换个数字就懵了：把 {mutation_from} 换成 {mutation_to}，「{goal}」还一样做吗？ |
| T5_REASK | reask | 刚才你说「{prior_answer}」，我还是没懂{confusion_phrase}。就这一点再讲一遍行吗？{jargon_word} |
| T0_FALLBACK | fallback | 我没学过这道题。你能用大白话讲讲「{goal}」为什么要这么做吗？ |

槽位裁剪上限：goal 22 / formula 26 / student_action 18 / misconception 22 / prior_answer 12 /
confusion_phrase 10 / jargon_word 6。`goal` 渲染前去掉括号补充，避免出现半截括号。

## 4. 轮次规划（MAX_ROUNDS = 2）

```
第 1 轮必出：方向由 primary_label 映射，模板取该方向首选，缺槽位退同方向次选。
第 1 轮评分后：
  effective ∈ {partial, not_mastered} → 第 2 轮 T5（洞 = 四维里最弱的一维）
  jargon_flag = true                  → 第 2 轮 T5（洞 = 术语，强制「别用这个词」）
  verdict = uncertain                 → 第 2 轮 T0（换个更简单的问法）
  verdict = mastered 且无术语          → 结束（1 轮）
  verdict = mastered 但有术语          → 仍是 2 轮 T5（去术语重讲）
第 2 轮后一律结束；服务端断言第 2 轮模板 ∈ {T5, T0}。
全对题（primary_label 为空）：只 1 轮 T0，rounds_planned = 1。
```

第 2 轮的三槽（prior_answer / confusion_phrase / jargon_word）全部来自已落库数据的确定性映射，
**0 次模型调用**。

## 5. 术语闸门

- 词表：学科高频搪塞词（数理各 20–30 个），命中才把候选词交给评分器；
- 评分器同时返回「是否解释了这个词在本题的所指」，未解释 → `jargon_flag = true`；
- 未命中词表 → 直接 `false`，不额外调用模型；
- 后果：`mastered` 降为 `partial`、第 2 轮强制去术语重讲、`gap` 写明是哪个词。

## 6. 评分与判定

四维各取 0 / 0.5 / 1：概念 0.30、条件 0.25、因果 0.30、完整 0.15。

```
字数 < 10 或解析失败 → uncertain（不写状态）
合成分 ≥ 0.75 且 因果 ≥ 0.5 → mastered
合成分 ≥ 0.50 → partial
否则 → not_mastered
后置：jargon_flag 且 mastered → effective = partial
```

`patched = 第 1 轮未过 且 第 2 轮过`；
`memorized_recitation = 仅 reask 轮且两轮相似度 ≥ 0.85 且第 1 轮未过`；
状态回写只认第 2 轮的 `effective_verdict`，`uncertain` 不改状态。
