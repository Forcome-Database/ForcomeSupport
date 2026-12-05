# 43: 备用模型硬规则层与 judge 漂移

Status: ready-for-agent
Blocked by: 41

规格：[首次上线：合并期规格](../spec.md) 实施切片第 35 片「备用模型硬规则层与 `judge` 漂移」；开工顺序见 [delivery-plan.md](../delivery-plan.md)。

依赖：41 回归与门（生产侧）。

**What to build:** 管理员在 P25 看到 `triage`、`draft`、`check` 三个用途的备用模型是否已过硬规则层（「硬规则层已过 · 日期」或「未过 · 已停用」）；改备用或备用的实际型号变了立即重跑，不过就停用备用并通知管理员。`judge` 的实际型号变了重算质量基线，期间不放开新意图。

## 规格落点

- 实施切片第 35 片「主要内容」
- 规格 4.6 模型接入层（实际型号变化）；ADR 0012 第四批修订「实际型号变化」「`judge` 的实际型号变了」
- 要读的 ADR：ADR 0012。正文之后的修订按时间读到最后；有「修订（2026-12-04 第四批，合并期规格）」一节的以它为准，标「第五轮」的是定稿轮的改动。
- 规格是唯一的依据：本待办只写指针，表名、列名、任务名、枚举代码照规格原文用；与 PRD 不一致时以 PRD 为准（`CLAUDE.md`「实现依据」）。

## 覆盖的 PRD 条目

- —（4.6）

## 负责的页面与画板

- `SettingsModels`：P25 设置 · 模型
- 画板截图在 `design/spec/shots/<画板>.png`，逐字核对读同名 `design/<画板>.dc.html`；对照见 `docs/agents/prototype.md`。

## 负责的非终态（规格 1.8）

- 无。

## 验收

- [ ] 测试：Fake 模型注入实际型号变化：主模型变了等同改模型（触发暂停）、备用变了重跑硬规则层
- [ ] 实现后用示例数据夹具渲染同一画面，按 1440 × 900 截图存到 `.scratch/phase2-launch/shots/`，与上面「负责的页面与画板」列出的原型画板逐块比对（结构、文案、字段与顺序、状态、交互、设计令牌），截图路径与核对结果写进本待办 Comments
- [ ] `pnpm test:unit`、`pnpm test:integration`、`pnpm fixtures:verify`、`pnpm typecheck`、`pnpm lint` 通过；有迁移时 `pnpm db:verify` 通过
- [ ] 没有改动本待办范围以外的行为：第一期已有的测试与守护测试照常通过（含「本期行为不变」的条目，见 delivery-plan）

## 需要外部条件的部分

- 无：全部可用 Fake 与示例数据验收。

## Comments
