# 贡献指南

感谢你愿意改进这个项目。提交前请先读一遍下面的约定，尤其是「不可破坏的设计约束」。

## 开发环境

```bash
npm ci
cp .env.example .env
npm run dev        # 前端 5173 + BFF 8790
```

- Node.js ≥ 20；npm workspaces 管理 `apps/server` 与 `apps/web`。
- 可选：Python 3 + `sympy` + `antlr4-python3-runtime==4.11`，用于答案等价判定。
- 不配置模型密钥时自动进入演示模式，8 条内置样本可跑通全流程。

## 分支与提交

- 从 `main` 切分支：`feat/xxx`、`fix/xxx`、`docs/xxx`、`chore/xxx`。
- 提交信息用 Conventional Commits：`feat: ...`、`fix: ...`、`docs: ...`、`refactor: ...`、`test: ...`。
- 一个 PR 只做一件事；格式调整与逻辑修改分开提交，便于审阅。

## 不可破坏的设计约束

这些是产品口径，不是实现细节。改代码前请确认不会绕过：

1. 识别结果必须经学生确认才生效，服务端不得存在"置信度高就跳过确认"的分支。
2. 低置信、未检索到、无法判定必须如实标注并给出依据，禁止编造步骤、公式与结论。
3. 错因主标签固定七选一单选；自由补充字段仅本人可见、不入统计。
4. 首错步是第一处偏离标准解的步骤；其后连带错误记为次生错误，不计入主错点统计。
5. 公式统一 LaTeX；不擅自"纠正"模型输出，纠错规则必须可回滚并配回归样本。
6. 数据字段只增不删、不改语义。
7. 密钥只存服务端 `.env`；前端不得直连模型，统一走 `gateway.call(role=...)`。
8. 题库检索结果只作溯源印证，不整段复制入库；真题类内容不传生成式模型。

## 提交前自检

```bash
npm run typecheck
npm run build
npm run check:secrets

# 需要真实模型与运行中的服务
npm run test:e2e
npm run test:v4
npm run test:ocr
```

PR 描述里请附：改了什么、为什么改、如何验证、是否有已知缺口。涉及界面的改动请附 1440 与 375 两档截图。

## 不要提交

- `.env` 或任何真实密钥；提交前用 `git diff --cached | grep -i "sk-"` 自查。
- `node_modules/`、`dist/`、`data/`、`shots/`、数据库文件、日志。
- 与本项目无关的编辑器配置。

## 文档

- 新增模块时同步更新 `README.md` 的「功能」与「目录结构」。
- 设计与验证结论放 `docs/`，截图放 `docs/screenshots/`，README 使用相对路径引用。
- 文档中的命令与路径必须在干净克隆下可执行。
