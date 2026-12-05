# 原型

原型在 `design/`，由 `design/spec` 下的脚本生成（示例数据唯一来源 `design/spec/data.py`）。它是生产系统的界面规格和验收依据，前端严格照做（规则见 `CLAUDE.md`「界面严格按原型」），不进入生产代码。

- **截图**：`design/spec/shots/<画板>.png`。页面是 1440 × 900 的整页截图，状态板是长图。做界面时先看它。
- **原文**：要逐字核对文案、数字或结构时，读同名的 `design/<画板>.dc.html`；口径以 PRD（`design/spec/prd_a.md`–`prd_d.md`）为准。
- **截图过时**：画板改过而截图没更新时，在 `design/spec` 下运行 `python check.py --shots <画板>.dc.html` 重新生成。
- **画面文字不带 PRD 规则号**：画面上与悬停里的文字照 PRD 的逐字文案写，不带 R-xx、D-xx、v2.xx 之类的编号；编号只写在状态板的「触发」「规格」说明、图注与脚本注释里（探路票 15 修-B19）。

原型画的是完整产品，即一、二期合成的首次上线版本（D-36）；PRD 正文不再分阶段。当期是首次上线（规格 `.scratch/phase2-launch/spec.md`，待办在同目录的 `issues/`）：前端的依据就是原型的页面画板与状态板本身，各页按 PRD 该页正文做成完整版；下表「当期（首次上线）」一列写这一页是新做，还是在第一期代码上改、改哪些。第一期只在开发测试环境用过的形态（第一阶段导航、各页「第一阶段」小节、I16–I18、S13、K19、K20 等过渡小样）收在 PRD 17 节「第一期开发记录」，下表「第一阶段与补充小样」一列指向它，首次上线时随对应的待办删掉；第二期过渡形态（原各页「第二阶段」小节、I19）已删去。第一期的全尺寸参照图已由原型画板取代，只留作追溯（见下方「第一期参照图」）。标「当期」的列与小节，每期开工时替换。

## 页面编号 → 画板

「上线」取自 PRD 17.2（第一期版 10.1）的阶段：一起 = 第一阶段起，二起 = 第二阶段起，三 = 第三阶段；只用来看第一期做了哪些页面，首次上线时全部上线（正文 10.1 已合为「上线」，D-36）。

| 页面 | 画板 | 上线 | 第一阶段与补充小样 | 当期（首次上线） |
|---|---|---|---|---|
| P01 收件箱 · 亚马逊工单 | `Main` | 二起 | 人工提交审批 I20、转售后确认 I21（底图为完整版收件箱，v2.46；I19 已删去，D-36）；拒绝与转人工的原因 I25，草稿审阅、提交审批（赶不上 SLA 时一并发出进展回复，D-38）、排队与抽检、转人工原因、草稿特殊情形、回复检查、用中文修改、单号回传与已归档来信 I26–I33（D-37；在 `StatesInboxAI`）；一步确认 I34（动作分级，D-39；在 `StatesInboxAI`） | 新做（第一期只做了顶栏外壳） |
| P02 收件箱 · 邮件工单 | `TicketEmail` | 二起 | 同 P01 | 新做 |
| P03 收件箱 · 转人工工单 | `TicketEscalated` | 二起 | 同 P01 | 新做 |
| P04 工单列表 | `Tickets` | 一起 | 第一阶段 I16、I17（PRD 17.5、17.6）；待抽检、等外部「已等 N 天」看 I24、I28（`StatesInboxAI`），已归档来信看 I33（`StatesInboxAI`） | 在第一期上改为完整版：「新建工单」、「更多」菜单、按来源等条件筛选、批量操作与导出，状态换成 10 个；未归属店铺看 I12、I14；过渡板 I16、I17 删掉 |
| P05 工单详情 · 全程记录 | `TicketDetail` | 一起 | 第一阶段 I18（PRD 17.5、17.6） | 在第一期上改为完整版：可回复、「更多」菜单与合并、导出记录，状态换成 10 个；过渡板 I18 删掉 |
| P06 客户档案 | `Customer` | 二起 | | 新做 |
| P07 售后单列表 | `AfterSalesList` | 二起 | 历史导入的进行中单 S16；新建售后单 S1 补充小样，批量催办 S10 补充小样 | 新做 |
| P08 确认责任与处理方式 | `AfterSalesConfirm` | 二起 | 收件人、路径 B 只读、手工新建的右栏 S1 补充小样 | 新做 |
| P09 售后单详情 · 易仓无货 | `AfterSalesTicket` | 二起 | 退回报价 S3 补充小样；生产厂无法供货之后 S5 补充小样 | 新做 |
| P10 售后单详情 · 易仓有货 | `AfterSalesInStock` | 二起 | 重开协商 S12 补充小样 | 新做 |
| P11 售后单详情 · 部分补偿 | `AfterSalesRefund` | 二起 | 更新索赔结果 S15 补充小样 | 新做 |
| P12 承担比例协商 | `AfterSalesNegotiation` | 二起 | | 新做 |
| P13 登记台账 | `AfterSalesLog` | 一起 | 第一阶段 S13–S15（PRD 17.5、17.6）；历史导入的进行中单 S16 | 在第一期上改为完整版：去掉「新建登记」，加售后单的待确认、当前环节、报备、协商与结算各列和索赔回收；过渡板 S13 删掉；S14 的编辑登记与 S15 沿用第一期（「设为已完成」改为可撤销的留痕迹操作） |
| P14 内部结算 | `AfterSalesSettlement` | 二起 | 结算异议与冲销 S9 补充小样 | 新做 |
| P15 审批 | `Actions` | 二起 | A1–A12（回填差异待确认看 A7 补充小样，店铺范围内无人可审看 A9 补充小样；已处理里的一步确认与事后抽检看 A12，D-39）；手机审批 AM1–AM8 在 `ApprovalMobile`（D-39） | 新做 |
| P16 知识库 | `KnowledgeBase` | 三 | K2、K11–K14，补充 K29（D-37，`StatesAdminAI`） | 新做 |
| P17 报表 | `Reports` | 一起 | 第一阶段 K19（PRD 17.5、17.6） | 在第一期上改为完整版：按标签筛选、工厂承担与结算进度、AI 指标、索赔回收、指标对比与导出（K5）；过渡板 K19 删掉；K3 不改 |
| P18 设置 · 渠道与店铺 | `Settings` | 一起 | 第一阶段 K20（PRD 17.5、17.6） | 在第一期上改：连接状态（含积加、17TRACK）、店铺抽屉 K8 换成带 SMTP 的完整版、签名；过渡板 K20 删掉 |
| P19 设置 · 处理规则 | `SettingsRules` | 三 | K9、K15、K16、K21，补充 K27（D-37，`StatesAdminAI`）；动作分级页签 K30（D-39，`StatesAdminAI`） | 新做 |
| P20 设置 · 团队与权限 | `SettingsTeam` | 一起 | 第一阶段见 PRD 17.5 的 P20、K10 第一阶段补充小样与 K17 补充小样 | 在第一期上改为完整版：角色权限页签 K17 随能力矩阵改；加备用审批人、销售对接人、安全事故通知对象、成员语言；停用成员连带工单与审批单（K10） |
| P21 工厂工作台 | `FactoryPortal` | 二起 | F1–F9（无法供货看 F2、F3 补充小样，已退回看 F3 补充小样） | 新做 |
| P22 设置 · 动作映射 | `SettingsActions` | 二起 | | 新做 |
| P23 设置 · 售后规则 | `SettingsAfterSales` | 二起 | | 新做 |
| P24 设置 · 工厂账号 | `SettingsFactory` | 二起 | 抽屉与停用对接人 K25 | 新做 |
| P25 设置 · 模型 | `SettingsModels` | 二起 | 模型编辑抽屉 K28（D-37，`StatesAdminAI`） | 新做 |
| P26 设置 · 系统状态 | `SettingsHealth` | 二起 | 外部调用记录 K26 | 新做 |
| P27 审计日志 | `AuditLog` | 一起 | K18；第一阶段对象类型见 PRD 17.5 的 P27 | 在第一期上改：「来源」列写入口加 IP（展开行「来源 IP」）；K18 不改 |
| 设置 · SLA、标签库、模板 | `StatesAdmin` 的 K22–K24（带设置外壳的整页，v2.42） | 二起 | | 新做 |
| 登录、登录被拒、站内通知 | `GlobalStates` 的 G11、G12、G10 | 一起 | | 在第一期上改：G11 加主应用钉钉内免登，G12 加第四种（生产厂对接人「请在钉钉手机端打开」），G10 补全通知类型、顶栏店铺切换与全局搜索（补充小样⑥⑦） |

## 第一期参照图

`design/spec/shots/phase1/<名称>.png`（1440 × 900 整页，`design/spec/shot_phase1.py` 生成，原文在 `design/spec/phase1/<名称>.dc.html`）画的是第一期按 PRD 17 节「第一阶段」做的 7 个页面。这 7 个页面首次上线都要改（见上表「当期」一列），所以 14 张参照图全部已由原型画板取代，不再作为核对依据，只留作追溯第一期代码当时照着做的样子：

| 第一期参照图 | 取代它的原型画板 |
|---|---|
| `P04_Tickets`、`P04_Tickets_drill`、`P04_Tickets_unassigned`、`P04_Tickets_unassigned_empty` | `Tickets`；I10、I12、I14、I22–I24 |
| `P05_TicketDetail`、`P05_TicketDetail_awaiting`、`P05_TicketDetail_customer`、`P05_TicketDetail_closed` | `TicketDetail`；I22–I24 |
| `P13_AfterSalesLog`、`P13_AfterSalesLog_agent` | `AfterSalesLog`；S11、S14–S16 |
| `P17_Reports` | `Reports`；K3–K5 |
| `P18_Settings` | `Settings`；K7、K8 |
| `P20_SettingsTeam` | `SettingsTeam`；K10、K17 |
| `P27_AuditLog` | `AuditLog`；K18 |

第一期已实现、本期不改的：没有整页不改；下面这些状态板（整块或其中第一期的部分）规格的「页面与画板反查」已逐块对过第一期代码，本期改到相关代码时保持原样。它们的依据是原型状态板本身，不看上面的参照图：

| 状态板 | 第一期代码 | 本期 |
|---|---|---|
| K3 报表加载中 | `pages/reports/reports-page.tsx` 的加载与失败 | 不改 |
| K18 审计日志的可见范围 | `pages/audit/p27-copy.ts` | 不改 |
| G1 整页加载 | `components/load-error.tsx`、`components/ui/skeleton.tsx` | 不改 |
| G3 找不到（404） | `pages/tickets/p05-copy.ts` | 不改 |
| G6 二次确认 | `components/ui/alert-dialog.tsx` | 不改 |
| G9 密度切换 | `components/app-shell.tsx` | 不改 |
| I10 搜索无结果 | `pages/tickets/p04-copy.ts`「没有符合条件的工单」 | 文案不改；P04 完整版加「来源」筛选 |
| S14 新建登记与编辑登记 | `pages/aftersales/registration-drawer.tsx` | 编辑登记不改；新建登记删掉 |
| S15 设为已完成、取消与补登 | `pages/aftersales/ledger-*.tsx` | 「设为已完成」改为可撤销的留痕迹操作，其余不改 |
| K4 报表无数据 | — | 随 P17 完整版改 |
| G2 无权限（403） | `components/forbidden.tsx` | 主应用不改；加公网入口的越权 |
| G8 未保存离开 | `components/unsaved-changes-dialog.tsx` | 表单类不改；加回复框草稿自动保存 |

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

## 当期没有原型的界面（首次上线）

- 开发登录页（只在非生产环境出现）。

这些界面用设计规范板、全局状态板和已做好页面的组件来拼，不自创样式。
