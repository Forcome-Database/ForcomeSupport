# 原型

原型在 `design/`，由 `design/spec` 下的脚本生成（示例数据唯一来源 `design/spec/data.py`）。它是生产系统的界面规格和验收依据，前端严格照做（规则见 `CLAUDE.md`「界面严格按原型」），不进入生产代码。

- **截图**：`design/spec/shots/<画板>.png`。页面是 1440 × 900 的整页截图，状态板是长图。做界面时先看它。
- **原文**：要逐字核对文案、数字或结构时，读同名的 `design/<画板>.dc.html`；口径以 PRD（`design/spec/prd_a.md`–`prd_d.md`）为准。
- **截图过时**：画板改过而截图没更新时，在 `design/spec` 下运行 `python check.py --shots <画板>.dc.html` 重新生成。

原型画的是完整产品，即一、二期合成的首次上线版本（D-36）；PRD 正文不再分阶段。第一期只在开发测试环境用过的形态（第一阶段导航、各页「第一阶段」小节、I16–I18、S13、K19、K20 等小样）收在 PRD 17 节「第一期开发记录」，下表「第一阶段」与「当期（第一期）」两列指向它；第二期过渡形态（原各页「第二阶段」小节、I19）已删去。状态板里的阶段画面是缩小的，当期页面另有全尺寸参照图（见下方「当期参照图」）。标「当期」的列与「当期参照图」一节，每期开工时替换。

## 页面编号 → 画板

「上线」取自 PRD 17.2（第一期版 10.1）的阶段：一起 = 第一阶段起，二起 = 第二阶段起，三 = 第三阶段；只用来看第一期做了哪些页面，首次上线时全部上线（正文 10.1 已合为「上线」，D-36）。

| 页面 | 画板 | 上线 | 第一阶段与补充小样 | 当期（第一期） |
|---|---|---|---|---|
| P01 收件箱 · 亚马逊工单 | `Main` | 二起 | 人工提交审批 I20、转售后确认 I21（底图为完整版收件箱，v2.46；I19 已删去，D-36）；拒绝与转人工的原因 I25，草稿审阅、提交审批（赶不上 SLA 时一并发出进展回复，D-38）、排队与抽检、转人工原因、草稿特殊情形、回复检查、用中文修改、单号回传与已归档来信 I26–I33（D-37；在 `StatesInboxAI`）；一步确认 I34（动作分级，D-39；在 `StatesInboxAI`） | 只参考顶栏外壳 |
| P02 收件箱 · 邮件工单 | `TicketEmail` | 二起 | 同 P01 | |
| P03 收件箱 · 转人工工单 | `TicketEscalated` | 二起 | 同 P01 | |
| P04 工单列表 | `Tickets` | 一起 | 第一阶段 I16、I17（PRD 17.5、17.6）；待抽检、等外部「已等 N 天」看 I24、I28（`StatesInboxAI`），已归档来信看 I33（`StatesInboxAI`） | ✓ `P04_Tickets`、`P04_Tickets_drill`、`P04_Tickets_unassigned`、`P04_Tickets_unassigned_empty`（未归属店铺队列与空队列，I17 补充小样③④）；下钻的芯片与计数行看 I16 ②，列表为空看 I10 与 I16 的说明（PRD 17.5 的 P04，v2.36），指定与撤销看 I17 其余补充小样 |
| P05 工单详情 · 全程记录 | `TicketDetail` | 一起 | 第一阶段 I18（PRD 17.5、17.6） | ✓ `P05_TicketDetail`、`P05_TicketDetail_awaiting`、`P05_TicketDetail_customer`、`P05_TicketDetail_closed`（待回复、等客户、已关闭，I18 补充小样③–⑤；其余写法与 G2/G3 看 I18 ⑥–⑧） |
| P06 客户档案 | `Customer` | 二起 | | |
| P07 售后单列表 | `AfterSalesList` | 二起 | 历史导入的进行中单 S16；新建售后单 S1 补充小样，批量催办 S10 补充小样 | |
| P08 确认责任与处理方式 | `AfterSalesConfirm` | 二起 | 收件人、路径 B 只读、手工新建的右栏 S1 补充小样 | |
| P09 售后单详情 · 易仓无货 | `AfterSalesTicket` | 二起 | 退回报价 S3 补充小样；生产厂无法供货之后 S5 补充小样 | |
| P10 售后单详情 · 易仓有货 | `AfterSalesInStock` | 二起 | 重开协商 S12 补充小样 | |
| P11 售后单详情 · 部分补偿 | `AfterSalesRefund` | 二起 | 更新索赔结果 S15 补充小样 | |
| P12 承担比例协商 | `AfterSalesNegotiation` | 二起 | | |
| P13 登记台账 | `AfterSalesLog` | 一起 | 第一阶段 S13–S15（PRD 17.5、17.6）；历史导入的进行中单 S16 | ✓ `P13_AfterSalesLog`、`P13_AfterSalesLog_agent`；筛选行、列表为空、列设置、合计行与导出看 S13 补充小样；抽屉与弹窗看 S14、S15 及 S14 补充小样（之二 · 汇率、之三 · 编辑登记）、S15 补充小样（含「改派负责人与待分配」） |
| P14 内部结算 | `AfterSalesSettlement` | 二起 | 结算异议与冲销 S9 补充小样 | |
| P15 审批 | `Actions` | 二起 | A1–A12（回填差异待确认看 A7 补充小样，店铺范围内无人可审看 A9 补充小样；已处理里的一步确认与事后抽检看 A12，D-39）；手机审批 AM1–AM8 在 `ApprovalMobile`（D-39） | |
| P16 知识库 | `KnowledgeBase` | 三 | K2、K11–K14，补充 K29（D-37，`StatesAdminAI`） | |
| P17 报表 | `Reports` | 一起 | 第一阶段 K19（PRD 17.5、17.6） | ✓ `P17_Reports`；指标对比、下钻、K3 与 K4、售后成本卡与导出看 K19 补充小样①–⑧ |
| P18 设置 · 渠道与店铺 | `Settings` | 一起 | 第一阶段 K20（PRD 17.5、17.6） | ✓ `P18_Settings`；店铺抽屉看 K8（进线邮箱逐行登记与 163 企业邮箱的行看 K8 补充小样，D-28），渠道卡的连接状态与回补行看 K20（163 企业邮箱卡看 K20 补充小样） |
| P19 设置 · 处理规则 | `SettingsRules` | 三 | K9、K15、K16、K21，补充 K27（D-37，`StatesAdminAI`）；动作分级页签 K30（D-39，`StatesAdminAI`） | |
| P20 设置 · 团队与权限 | `SettingsTeam` | 一起 | 第一阶段见 PRD 17.5 的 P20、K10 第一阶段补充小样与 K17 补充小样 | ✓ `P20_SettingsTeam`；角色权限页签看 K17，格内修改与保存栏看 K17 补充小样，停用成员看 K10 第一阶段补充小样 |
| P21 工厂工作台 | `FactoryPortal` | 二起 | F1–F9（无法供货看 F2、F3 补充小样，已退回看 F3 补充小样） | |
| P22 设置 · 动作映射 | `SettingsActions` | 二起 | | |
| P23 设置 · 售后规则 | `SettingsAfterSales` | 二起 | | |
| P24 设置 · 工厂账号 | `SettingsFactory` | 二起 | 抽屉与停用对接人 K25 | |
| P25 设置 · 模型 | `SettingsModels` | 二起 | 模型编辑抽屉 K28（D-37，`StatesAdminAI`） | |
| P26 设置 · 系统状态 | `SettingsHealth` | 二起 | 外部调用记录 K26 | |
| P27 审计日志 | `AuditLog` | 一起 | K18；第一阶段对象类型见 PRD 17.5 的 P27 | ✓ `P27_AuditLog`；可见范围看 K18 及其补充小样 |
| 设置 · SLA、标签库、模板 | `StatesAdmin` 的 K22–K24（带设置外壳的整页，v2.42） | 二起 | | |
| 登录、登录被拒、站内通知 | `GlobalStates` 的 G11、G12、G10 | 一起 | | ✓ |

## 当期参照图（第一期）

`design/spec/shots/phase1/<名称>.png`，1440 × 900 整页，示例数据与演示时刻同原型（2026-09-11 10:20）；逐字核对读 `design/spec/phase1/<名称>.dc.html`。画面与状态板同源，改了页面脚本或示例数据后在 `design/spec` 下运行 `python shot_phase1.py` 重新生成。上表「当期」列的名称即文件名。

## 规范与状态

| 内容 | 画板 |
|---|---|
| 设计规范：颜色、字体、间距、组件，以及与 shadcn/ui 的对应 | `DesignSystem` |
| 全局状态（G1–G12）：整页加载、无权限、找不到、断网、浮层提示、二次确认、并发、未保存离开、密度、站内通知（补充小样含顶栏店铺切换与全局搜索）、登录、登录被拒 | `GlobalStates` |
| 收件箱与工单的状态（I1–I24，I19 已删去；I16–I18 为第一期开发记录；I22–I24 为完整版补齐的「更多」菜单与负责人，标记解决、关闭、重开与新建，状态标记与我方回复卡，D-31） | `StatesInbox` |
| 收件箱与工单的状态 · AI 部分（I25–I34，D-37；v2.47 从 `StatesInbox` 拆出，编号不变，D-38；I34 一步确认，D-39） | `StatesInboxAI` |
| 审批 · 手机端（AM1–AM8：主管在钉钉手机上审批，375 宽，D-39） | `ApprovalMobile` |
| 审批（A1–A12）、售后（S1–S16；S13 与 S14 的新建登记为第一期开发记录，S16 为历史导入的进行中单）、工厂工作台（F1–F9）；A7、A9、S1、S3、S5、S9、S10、S12、S15、F2、F3 下方为完整版补齐的补充小样（D-34） | `StatesApproval`、`StatesAfterSales`、`StatesFactory` |
| 知识库、报表、设置的状态（K2–K26，K1 已删去；K22–K24 为 SLA、标签库、模板整页，K25 工厂账号的抽屉，K26 外部调用记录，D-33） | `StatesAdmin` |
| 知识库、报表、设置的状态 · AI 部分（K27–K30：处理规则、模型抽屉与知识库的补充，D-37；v2.47 从 `StatesAdmin` 拆出，编号不变，D-38；K30 动作分级页签，D-39） | `StatesAdminAI` |
| 页面之间的跳转（卡片标「第一阶段」的为第一期页面） | `PageMap` |
| 流程图：架构、生命周期、售后流程、决策逻辑、邮件流转 | `Architecture`、`LifeCycle`、`AfterSales`、`DecisionTree`、`EmailFlow` |

## 当期没有原型的界面（第一期）

- 开发登录页（只在非生产环境出现）。

这些界面用设计规范板、全局状态板和已做好页面的组件来拼，不自创样式。
