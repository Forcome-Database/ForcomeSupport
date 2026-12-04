# 14: 售后、审批与工厂的原型与 PRD 补齐

Type: task
Status: resolved
Blocked by: 08
Map: [第二期探路地图](../map.md)

## Question

按「售后、审批与工厂的遗留口径」的结论与 `../assets/四方对照-售后审批与工厂.md` 第 2、3 节，改原型源（`design/spec/pages/build_aftersales.py`、`as_common.py`、`build_ledger.py`、`build_approval_kb_reports.py` 的 P15 部分、`build_factory.py`、`build_states_approval.py`、`build_states_as.py`、`build_states_factory.py`、`data.py`）与 PRD 文字（6.4–6.8、P07–P15、P21、P23、11.4、13.x 的 AC 文案），补齐清单里的补充小样并调整状态板高度，重新生成画板与截图，`check.py` 全部 OK。AFK。

完成标准：报告里对完整版有效的条目逐条处理（改了 / 不改及理由）；涉及画板 OK；PRD 合成页重新生成；提交。

## Answer

2026-12-04 完成，PRD v2.43，决策 D-34（① – ⑨ 对应票 08 的九条，⑩ 为「全部日志」的去向（技术类，本票定），⑪ 为其余漂移）。依据：票 08 的九条结论（用户 2026-10-24，均按建议）、`../assets/四方对照-售后审批与工厂.md` 第 2、3 节，以及 Leader 2026-12-04 对 P14 合计的补定（同票 13 的 D-33 ⑤：合计只算已确认，比例未定单列、只列当月）。

处理条数：第 2 节 36 条（报告编号 D1–D38，报告里没有 D31、D32）——改了 33、不改 2（完整版有效）、作废 1；第 3 节 14 行全部改了（与第 2 节同一处改动的已注明）；票 08 九条全部落地。待定 0。

文件简称：BA = `design/spec/pages/build_aftersales.py`；BL = `build_ledger.py`；RP = `build_approval_kb_reports.py`；BF = `build_factory.py`；SAp = `build_states_approval.py`；SAs = `build_states_as.py`；SF = `build_states_factory.py`；DATA = `design/spec/data.py`；UI = `design/spec/ui.py`；MAP = `design/spec/build_map.py`。`as_common.py` 不用改。

**票 08 的九条（D-34 ① – ⑨）**

| 条 | 落点 |
|---|---|
| ① 无法供货之后 | SAs `s5_more`（FSH 侧横幅、当前卡点「在等 你：改处理方式或终止流程」、步骤条标红、P07 行黄条）；prd_b 4.1 售后角标、6.5「进行中」进入条件、6.8；prd_c P07、P09、8A S5；prd_d 11.4 新行、AC-AS-28 |
| ② 索赔结果 | SAs `s15_claim`（四种状态、已赔付时金额与日期必填及报错、浮层、并行条）；BL P13 默认隐藏列加「索赔回收」；DATA `CLAIM_DEMO`；prd_b R-AS-08；prd_c P11、P13、8A S15；prd_d AC-AS-29 |
| ③ 回填差异的确认 | SAp `a7_more`（原审批人「待我审批」里的「回填差异待确认」卡、不认可弹窗与报错）；prd_b 4.1 审批角标、6.4 新状态「差异待确认」、R-AP-08；prd_c P15「回填差异待确认」段、8A A7；prd_d 11.4 新行、AC-AP-19 |
| ④ 生产厂手动催办 | SAs S4 当前卡点「派发满 1 小时后才能催办（11:58 起）」、`s3_more` 退回后「满 1 小时后才能催办（11:55 起）」；prd_b 新增 R-FT-09；prd_c P09、8A S4；prd_d AC-AS-30 |
| ⑤ P23 报备规则 | DATA `FILING`、`FILING_LIMIT`、`FILING_REMIND`、`FILING_OVER`（取自 `FILING_RULES`，值不变）；RP 规则摘要与页头、SAp A1、A4、A10、BA P10「未超报备」、SF F4 都从这里取；prd_b 6.3、R-AP-02、R-AP-03、R-FL-05；prd_c P15、P23、8A A4、A10、F4；prd_d E-09、E-17、11.4、AC-AP-07 |
| ⑥ 手工新建单的 P08 右栏 | SAs `s1_more`（有来源工单、没有来源工单两种卡）；DATA `MANUAL_NEW_DEMO`；prd_c P08、8A S1；prd_d AC-AS-32 |
| ⑦ P07 筛选 | BA `p07_filters` 加「当前环节」「创建路径」；SAs `s16` 筛选芯片「创建路径：第一期手工登记、历史导入」；prd_c P07（取值与 11.1 的对应见下「本票自定」）、8A S16 |
| ⑧ P13「更多」 | SAs `s16` 的 P13 片段带 `BL.more_cell()`，表下说明；prd_b 4.4；prd_c P13、8A S16 |
| ⑨ P07 批量催办 | BA 批量条「向审批人周敏发站内与钉钉工作通知」；SAs `s10_more`（混选批量条、结果浮层分别计数、全部不能催时禁用）；DATA `URGE_DEMO`；prd_c P07、8A S10；prd_d AC-AS-31 |

**本票自定（技术类与写法）**

- D-34 ⑩「全部日志」：进 P27，带「对象类型：审批单」与「今天」；prd_b 4.4、prd_c P15，MAP 给 P15 加到 P27 的边。
- 创建路径筛选值与 11.1 的对应：「路径 A」= 11.1 的系统自动、转售后确认；「第一期手工登记」= 11.1 的「手工登记（第一阶段台账）」；其余同名。11.1 与 `packages/contracts` 的枚举不动，筛选只是把两种合成一个选项显示。
- 工厂任务「已取消」的显示（D6）：移到「已完成 N 项」，带「已取消」徽标与原因，中栏只读；不新增通知类型。原型没画（报告标「低」），按 PRD 文字实现。

**与票 10 的衔接**（转 10-9）

- 票 10（Leader 2026-12-04）定了生产只有一次首次上线、第一期不单独上生产（10-1）；手工登记单的边界改用于登记表导入带进来的进行中单，当前环节「历史导入 · 待补登」（10-5）。本票按票 08 的用户结论（2026-10-24）把「第一期手工登记」写成创建路径的筛选值，也写成 S16 与 P13「更多」的对象。按约束，本票没改 10-24 的口径，也没提前做 10-9 的阶段清理。
- 10-9 清理时这三处要一起改：
  - 创建路径去掉「第一期手工登记」；
  - S16 的进行中单改为「历史导入 · 待补登」；
  - P13「更多」只对历史导入的进行中单显示。
- 涉及的位置：
  - PRD：prd_b 4.4、6.5「第一阶段手工登记的单在第二阶段」，prd_c P07、P13、8A S16，prd_a D-34 ⑦⑧；
  - 原型：SAs `s16`、DATA `P2_MANUAL_ROWS`。

**第 2 节逐条**

| 编号 | 处理 | 落点 / 理由 |
|---|---|---|
| D1 步骤条与当前环节无对照 | 改了 | prd_b 6.5 加「步骤条节点与当前环节」表（含 S4 的「取消原补单」、估算运费与金额提案不单独成环节、完成后的协商与结算环节） |
| D2 无法供货后的主状态 | 改了 | 票 08 ①，见上 |
| D3 11.4 缺无法供货通知 | 改了 | prd_d 11.4「生产厂无法供货」行；验收 AC-AS-28 |
| D4 无法供货按钮写法 | 改了 | prd_c P21 改为「左下危险描边按钮」（原型 BF、SF 本来就是危险描边） |
| D5「已退回」放错分组 | 改了 | BF `f_list` 按 `('待处理', '已退回')` 分进「需要你处理」；BF `returned_banner`；SF `f3_more` 第二块；prd_b 6.8、prd_c P21、8A F3 |
| D6「已取消」怎么显示 | 改了 | prd_b 6.8、prd_c P21（见「本票自定」）；原型未画 |
| D7 同一按钮两种叫法 | 改了 | SAs S3 按钮、阻塞说明、规格改为「退回报价」，prd_c 8A S3 同步；10.1 能力名「退回生产厂报价」不改——它是整组权限的描述，`packages/contracts/src/capabilities.ts` 与其测试逐字锁定，按钮名以 P09 为准 |
| D8 重开协商旁注 | 改了 | BA P10 用 `BATCH_PLAN_WORDS`，写「批次 09-30 月末生成前可用 · 原因必填」，与 prd_c 一致 |
| D9 重开协商弹窗 | 改了 | SAs `s12_more`（原因必填与报错、批次生成后禁用并悬停、重开后的并行条）；prd_c P10、8A S12 |
| D10 P14 不显示结算异议 | 改了 | SAs `s9_more` 批次卡「待确认」+「有异议」+ 理由 +「重新推送」；DATA `DISPUTE_DEMO`；prd_c P14、8A S9；prd_d E-30 |
| D11 冲销没画 | 改了 | SAs `s9_more` 下一批次卡与「冲销」行；DATA `REVERSAL_DEMO`；prd_c P14、8A S9；prd_d E-26 |
| D12 索赔结果 | 改了 | 票 08 ②，见上 |
| D13 回填差异的确认 | 改了 | 票 08 ③，见上 |
| D14 执行日志失败项不是红色 | 改了 | RP `exec_log` 失败项改红色（`x_c` 图标、`bad_bg` 底）；DATA `APPROVAL_LOG_TODAY` 10:12 一行 tone 改 `danger`。示例里这行按 `APPROVAL_LOG_OVERRIDE` 显示为「重试后成功」中性灰，所以 P15 画面不变 |
| D15「全部日志」去向 | 改了 | 见「本票自定」 |
| D16 A1「已处理 4」 | 改了 | SAp A1 页签「已处理」不带数字；prd_c 8A A1 |
| D17 坐席多一个「已处理」 | 改了 | SAp A8 去掉「已处理」页签；prd_c 8A A8 |
| D18 A5、A8、A11 与驳回行的第二阶段写法 | 作废 | 合并交付后完整版写法正确，报告已标作废 |
| D19 A9 只有一种转交原因 | 改了 | SAp `a9_scope`（店铺范围内除发起人外无人可审）；prd_c 8A A9；prd_d AC-AP-20 |
| D20 批量催办渠道与等生产厂行 | 改了 | 票 08 ⑨，见上 |
| D21 生产厂手动催办频率 | 改了 | 票 08 ④，见上 |
| D22 S4 时刻自相矛盾 | 改了 | SAs S4 当前卡点改为「10:58 派发询价」「11:58 起」；prd_c 8A S4 |
| D23 写死的 4 小时与 10% | 改了 | 票 08 ⑤，见上。P23 原型「5 格都可改」票 13 已改为只有时限、提醒、超额阈值可改 |
| D24 AC-AS-03 文案 | 改了 | prd_d AC-AS-03 改为「改选了 AI 预选以外的责任类型，请填写改判理由」 |
| D25 AC-AS-21 文案 | 改了 | prd_d AC-AS-21 改为「接受还价」 |
| D26 P08「李婷转售后确认 15:52」 | 改了 | prd_c P08「第二阶段」小节改为 10:05（只改时刻，小节未重排） |
| D27 P08 没有收件人 | 改了 | BA `recv_cell`、`p08_sections(recv_missing, recv_err)`；P08 主画面寄配件展开区加收件人行；SAs `s1_more` 积加未取到与报错；DATA `AS_RECIPIENT`；prd_c P08、8A S1 |
| D28 手工新建单的右栏与新建弹窗 | 改了 | 票 08 ⑥；新建售后单弹窗在 SAs `s1_more`；prd_c P07「操作」、P08 |
| D29 P08 只读形态没画 | 改了 | SAs `s1_more` 路径 B 被驳回后 P08 整页只读，横幅「等坐席重新提交」；prd_c P08、8A S1 |
| D30 P11 政策依据卡 | 不改 | 完整版有效（报告原注） |
| D33 P07 筛选 | 改了 | 票 08 ⑦，见上 |
| D34 S16 的列不是 P07 的列 | 改了 | SAs `s16` 拆成 P07 片段（列同 P07，「在等谁」写「售后负责人 王磊」）+ P13 片段（生产厂、协商、结算）；prd_c 8A S16 |
| D35 S16 单号撞号 | 改了 | DATA `P2_MANUAL_ROWS` 第一行改为 S-20260901-0008 · Chloe Martin（P07 已有 Noah Kim，换名避免同名） |
| D36 P13「更多」归谁用 | 改了 | 票 08 ⑧，见上 |
| D37 手机端多了铃铛 | 改了 | SF F9 顶栏去掉铃铛；prd_c 8A F9 |
| D38 F5 依据「排查两轮未解决」 | 不改 | 完整版有效（报告原注） |

**第 3 节逐行**

| 改动 | 处理 |
|---|---|
| 无法供货弹窗 | 改了：BF `unable_dialog(err)`，SF `f2_more`（错误态）；标题「确认无法供货？」，原因「无法供货的原因」0 / 200，为空报「请填写无法供货的原因」，按钮「取消」「确认无法供货」（危险），默认焦点在「取消」 |
| 无法供货之后 | 改了：SF `f3_more` 第一块（浮层「已提交：无法供货」、任务移到「已完成 9 项」、BF `unable_card` 只读结论）；BF `f_list(override=…)` |
| 报价被退回 | 改了：SF `f3_more` 第二块（「需要你处理」里带「已退回」、`task_head` 写退回时刻、BF `returned_banner`）；同 D5 |
| FSH 侧无法供货 | 改了：SAs `s5_more`；同 D2 |
| 退回报价弹窗与结果 | 改了：SAs `s3_more`（弹窗原因必填、退回后浮层、当前卡点「生产厂 FQD 重新报价（10:55 退回）」、步骤条回到「生产厂报价」）；DATA `RETURN_DEMO` |
| 重开协商 | 改了：同 D9 |
| 结算异议与冲销 | 改了：同 D10、D11 |
| 更新索赔结果 | 改了：同 D12 |
| P08 收件人、只读、选择来源工单 | 改了：同 D27、D28、D29 |
| 催办结果与禁用 | 改了：SAs `s10_more`；同 D20 |
| S16 改列、换号；P07 加「当前环节」 | 改了：同 D33、D34、D35 |
| 原审批人确认回填差异 | 改了：SAp `a7_more`；同 D13 |
| 店铺范围内无人可审 | 改了：SAp `a9_scope`；同 D19 |
| 小错（F9 铃铛、P10 月末、S4 时刻、日志红色、A1 计数） | 改了：同 D37、D8、D22、D14、D16 |

状态板高度：三张状态板的高度都已按内容自适应（`check.py` 无溢出），不用手调。补充小样的标题统一用 `cap()`，主图规格末尾加「下方为补充小样（…）」，PRD 8A 对应行同步。

**其余顺带修正**

- P14（Leader 2026-12-04 补定）：BL 指标 1 改为「工厂承担 · 已确认 $42.45」（4 单 · 按比例确认时间归月），未定组头写「只列当月 · 不并入合计、不进批次」，末行「合计 · 已确认 4 单」$42.45 +「比例未定 4 单 ≈ $87.49 单列在上方，不并入」；prd_c P14 写明过去的月份没有「比例未定」指标与分组。P13 合计行不改：台账按费用列全部单，拆解行本来就把已确认与未定分开写。
- 11.4「审批剩 1 小时、已超时」注明默认值取 P23；E-09、E-17 同样改为默认值。
- `docs/agents/prototype.md` 的 P07–P11、P14、P15、P21 行补上对应的补充小样；状态板行注明 D-34。

**PRD 改动摘要**（v2.43，D-34）

- prd_a：版本 v2.43，修订记录一行，D-34。
- prd_b：4.1（审批、售后角标）、4.4（P13「更多」、P15「全部日志」）、6.3、6.4（「差异待确认」）、6.5（进行中进入条件、步骤条对照表）、6.8（已退回、已取消、无法供货）、R-AP-02、R-AP-03、R-AP-08、R-FL-05、R-AS-08（索赔）、R-FT-09（新增）。
- prd_c：P07（筛选、批量催办、新建售后单弹窗、需我处理）、P08（收件人、手工新建右栏、状态、10:05）、P09（退回报价、无法供货之后、催办频率）、P10、P11（更新索赔结果）、P13（索赔回收列、「更多」）、P14（合计、异议与冲销）、P15（全部日志、规则摘要、回填差异待确认）、P21（危险描边、无法供货、已退回、已取消）、P23；8A 的 A1、A4、A7–A10、S1、S3–S5、S9、S10、S12、S15、S16、F2–F4、F9。
- prd_d：E-09、E-17、E-26、E-30；11.4 加两行；AC-AP-07、AC-AS-03、AC-AS-21 改文案；新增 AC-AP-19、AC-AP-20、AC-AS-28 – AC-AS-32。
- 「第一阶段」「第二阶段」小节没有重排，只改了 P08「第二阶段」的一个时刻（D26）与 P07「第二阶段衔接」的一个筛选写法（D-34 ⑦）。

### 补充修改（2026-12-04，Leader）

Leader 2026-12-04 对票 13、14 汇报的 7 条体验问题逐条定，PRD v2.44 记 D-35。落点缩写同上（另：ASC = `pages/as_common.py`）。

| # | 定下的改法 | 落点 |
|---|---|---|
| 1 | S10 筛选行放不下时换行，「清除筛选」始终可见，不删筛选芯片；P07 主画面同一行一并改成可换行 | SAs `s10` 筛选行 `wrap=True`；BA `p07_filters` 左侧芯片组可换行（P07 主画面 1440 宽下本来不裁，画面不变）；prd_c P07、8A S10 |
| 2 | P14 加「站点」筛选，与 P17 对齐，从 P17 下钻时带上站点 | BL P14 筛选行加「站点 全部」；prd_c P14 筛选、P17 工厂承担卡的下钻写法（去掉「P14 没有站点筛选」）；prd_b 4.4 P17 行 |
| 3 | P14 指标改成两格：「工厂承担 · 已确认」带已结算 / 待结算进度条与两个数字（写法同 P17 工厂承担卡）；「比例未定」不变 | 进度条与分项抽成 ASC `settle_progress()`，P17（RP）与 P14（BL）共用，P17 画面输出不变；BL 第一格左为金额与单数、右为进度条与两行分项；prd_c P14 指标 |
| 4 | A9 折叠卡的「备用审批人」横幅移到卡片顶部，与展开卡一致 | RP `ap_card_collapsed` 加 `banner` 参数（放在卡头下方；原 `extra_top` 仍是卡底的超时、提醒、处理锁行）；SAp `a9_scope` 改用 `banner`；PRD 8A A9 原本就写「卡片顶部」，不用改 |
| 5 | P25、P26 的第三阶段残留并入票 10 的 10-9 一起删 | 见票 10 Comments「10-9 执行记录」 |
| 6 | 1440×900 下要滚动的几页不改，记录保留 | 不改（P18 1440x940、P26 1440x980；P08 积加未取到收件人时超过 900） |
| 7 | 生产厂任务取消后通知对接人 | prd_d 11.4 那一行加「任务已取消」，另加写法段；prd_b 6.8「已取消」行；prd_c P21、8A S6；新增 AC-AS-33。StatesFactory 没有通知样例的画法，按约定只改 PRD。工厂任务没有独立编号（11.1、11.2），通知里的「任务」按工作台写法「类型 · 售后单号」（例「询价 · S-20260911-0019」），记入 D-35 ⑦ |

检查（在 `design/spec` 下）：

```
$ PYTHONIOENCODING=utf-8 python check.py --shots AfterSalesList.dc.html AfterSalesSettlement.dc.html StatesAfterSales.dc.html StatesApproval.dc.html Reports.dc.html
AfterSalesList.dc.html         1440x900 OK
AfterSalesSettlement.dc.html   1440x900 OK
StatesAfterSales.dc.html       1920x18006 OK
StatesApproval.dc.html         1920x5697 OK
Reports.dc.html                1440x900 OK
```

- `.dc.html` 有变化的是 AfterSalesList（只多了换行样式）、AfterSalesSettlement、StatesAfterSales（S10 筛选行换行后高 59px）、StatesApproval；Reports 的 `.dc.html` 不变（共用部件输出一致）。核对截图存在 `../assets/shots/14补-*.png`。
- `pnpm fixtures:verify` 一致；`shot_phase1.py` 全部 OK，第一阶段画板无变化；原型与契约守护测试 16 个文件全部通过。

## Comments

```
$ PYTHONIOENCODING=utf-8 python check.py --shots StatesAfterSales.dc.html StatesFactory.dc.html StatesApproval.dc.html AfterSalesList.dc.html AfterSalesConfirm.dc.html AfterSalesInStock.dc.html AfterSalesLog.dc.html AfterSalesSettlement.dc.html FactoryPortal.dc.html Actions.dc.html PageMap.dc.html
StatesAfterSales.dc.html       1920x17947 OK
StatesFactory.dc.html          1920x5858 OK
StatesApproval.dc.html         1920x5697 OK
AfterSalesList.dc.html         1440x900 OK
AfterSalesConfirm.dc.html      1440x900 OK
AfterSalesInStock.dc.html      1440x900 OK
AfterSalesLog.dc.html          1440x900 OK
AfterSalesSettlement.dc.html   1440x900 OK
FactoryPortal.dc.html          1440x900 OK
Actions.dc.html                1440x900 OK
PageMap.dc.html                1920x2666 OK
```

- 源有变化的画板是 AfterSalesList、AfterSalesConfirm、AfterSalesInStock、AfterSalesLog、AfterSalesSettlement、StatesAfterSales、StatesApproval、StatesFactory、PageMap 九张，截图在 `design/spec/shots/` 同名 PNG；`canvas.json` 随高度重排。FactoryPortal、Actions 的 `.dc.html` 没变（BF 的新函数只给状态板用；P15 的日志行被「重试后成功」覆盖），PNG 只有渲染噪声，已还原为 HEAD。
- 新增与改动的画面逐块按变体截图核对（临时截图，不入库）：A7、A9、S1、S3、S5、S9、S10、S12、S15、S16、F2、F3、F9，以及 P07、P08、P10、P13、P14 整页。核对中改过：F3 退回任务的卡头误用了询价的元信息（改用 `task_head`）；S1 小样的说明文字被 `kv` 右对齐（改为上下排列）；S5 的 P07 片段「当前环节」被截断（片段去掉「渠道与店铺」列）；S3 退回后的阻塞说明写成计时重启（改为「已等待 刚刚」+「满 1 小时后才能催办（11:55 起）」）；A9 小样卡片被裁切（放高）。供过目的存在 `../assets/shots/14-*.png`（15 张）。

**夹具与第一阶段**

- `pnpm fixtures:verify` →「示例数据夹具与 data.py 一致」。导出脚本读的常量本票只改了 `APPROVAL_LOG_TODAY` 一行的 tone（不进夹具）与 `P2_MANUAL_ROWS`（不进夹具）；新增常量（`FILING*`、`AS_RECIPIENT`、`*_DEMO`）不进夹具。
- `python shot_phase1.py` 全部 OK；`design/spec/phase1/*.dc.html` 无变化，`shots/phase1/*.png` 只有渲染噪声，已还原为 HEAD。DesignSystem 无变化。p13-copy 读的 S13–S15 第一阶段文字未动。
- 原型与契约守护测试（15 个指定文件 + `work-notification-copy`）：`Test Files 16 passed (16)`，`Tests 235 passed (235)`。
- 全部单元测试：`Test Files 1 failed | 100 passed (101)`，`Tests 10 failed | 936 passed (946)`。失败的只有 `apps/server/test/module-boundaries.test.ts`（本机加载 `unrs-resolver` 原生绑定失败，与本票无关，票 12、13 同）。

**组件库与样式**（代理自定，记在这里）

- 回填差异待确认卡用 warning 语气（黄底），结算异议批次卡用 danger 语气，冲销行的「冲销」芯片与金额用 danger 色；无法供货弹窗、退回报价弹窗、不认可弹窗都是 danger 语气 + 默认焦点在「取消」，照现有二次确认的写法。
- 补充小样标题在 StatesApproval 里另写一个 `cap()`（与 StatesAfterSales 同写法），没有抽到 `ui.py`。
- S5 补充小样里的 P07 片段为放下「当前环节」全文去掉了「渠道与店铺」列，属于片段裁剪，不是 P07 的列变化。
