# 12: 收件箱与工单的原型与 PRD 补齐

Type: task
Status: resolved
Blocked by: 06
Map: [第二期探路地图](../map.md)

## Question

按「收件箱与工单的遗留口径」的结论与 `../assets/四方对照-收件箱与工单.md` 第 2、3 节（对完整版仍有效的漂移与缺画元素），改原型源（`design/spec/pages/build_inbox.py`、`inbox_parts.py`、`build_tickets.py`、`build_states_inbox.py`、`build_ds.py`、`data.py`）与 PRD 文字，重新生成画板与截图，`check.py` 全部 OK。AFK，由代理完成；每处新增画面在 PRD 8A 对应状态行注明「下方为补充小样（…）」。

完成标准：报告里对完整版有效的条目逐条处理（改了 / 不改及理由）；`python check.py --shots` 涉及的画板 OK；PRD 合成页重新生成；提交。

## Answer

2026-12-04 完成，PRD v2.40，决策 D-31。依据：票 06 的五条裁决（用户 2026-10-24）与 `../assets/四方对照-收件箱与工单.md` 第 2、3 节。

处理条数：改了 30（第 2 节 12、第 3 节 18，其中 #19、#24 与 D16、D9 是同一处改动）· 不改 7 · 作废 2 · 待定 0。

文件简称：SI = `design/spec/pages/build_states_inbox.py`；TK = `build_tickets.py`；BI = `build_inbox.py`；IP = `inbox_parts.py`；DS = `design/spec/build_ds.py`；UI = `design/spec/ui.py`；DATA = `design/spec/data.py`；prd_a–d = `design/spec/prd_*.md`。

**作废**

- 第 1 节「第二阶段形态与完整版的差异」整节：D-30 合并交付后交付形态即完整版，不再做第二阶段形态。
- D8 致谢计为重复联系：只在第二阶段（没有识别致谢）成立，完整版有「识别为致谢」。

**第 2 节 漂移**

| 条目 | 处理 | 改在哪里 |
|---|---|---|
| D1 AI 内容缺 ✦ 与「生成时间 · 依据」 | 改了 | IP `ai_summary(meta)`；BI 的 P01 摘要（`SUMMARY_META`）、P03 并排译文（`zh_col`）与进展回复译文；SI 的 I19 来信译文、回复框英语译文与回译、I20 绑定回复英语译文、I21 底图译文 |
| D2「更多」菜单不全 | 改了（票 06 ④） | IP `more_menu(role, disabled)`；SI I22 ①；TK P05 标题区加「更多」；prd_c P01「工单「更多」菜单」（收件箱与 P05 共用一处定义）、P05、8A I22 |
| D4 P04 的列、排序、空列表与芯片 | 改了（票 06 ②） | TK P04 加来源、订单号两列（站点在「渠道与店铺」里），筛选加站点、来源，去掉右侧排序下拉；DATA `TICKET_LIST_ORDER` 按第一阶段 v2.32 排序；SI I10 筛选行同步；prd_c P04、8A I10 |
| D5 I8 写「提交后工单转『待审批』」 | 不改 | 对完整版正确 |
| D6 I11 写「分诊中」 | 不改 | 对完整版正确 |
| D7 P05 状态流转与 6.1 / D-27 不一致 | 改了 | TK P05 时间线与状态流转补分诊中、「新来信」「单号已回传」两次迁移（分诊中与其后状态写在同一步并旁注触发）；prd_c P05 |
| D9 P05 订单卡缺积加收件人 | 改了 | TK `order_card(recv=True)`；DATA `P2_SHIP_TO` 补 Oliver Grant 的订单；prd_c P05 |
| D10 我方回复卡的写法 | 改了（票 06 ⑤） | TK P05 回复卡「发送人 · 经〈进线邮箱〉· 时刻 · 回复类型」；SI I24 ③；prd_c P01「我方回复卡」、P05、8A I24 |
| D12「已做的排查」与预填文字 | 改了 | DATA `P2_ESCALATE['desc']` 只写来信里说了的事（`extract` 只读来信文字）；「已做的排查」示例保留排查树（完整版有排查树） |
| D13 转售后确认浮层标点 | 改了 | prd_c P03 改为「已转售后确认 S-… · 等王磊确认」 |
| D14 合并置灰悬停文案 | 改了 | prd_d AC-TK-10 改为悬停写原因（例同 P01） |
| D15 I9 横幅没写工单负责人 | 改了 | SI I9「工单负责人陈晨与客服主管周敏已收到通知」；prd_c I9 |
| D16 I20 面板缺几处 | 改了 | SI `resend_action` 加积加收件人行、`recv_missing()`、I20 ③ 补充小样（已有审批单的顶部提示、E-34 收件人必填）；prd_c I20 写产品成本取 SKU 成本表与 E-20 |
| D17 G7 编辑期间新来信 | 改了 | DS G7 与 I7 统一为「编辑期间客户又来了一封信」「你在回复框里写的内容已保留」；prd_c G7 |
| D18 角标示例 | 不改 | 完整版「3 + 1 = 4」有效 |
| 跨范围 A11「放弃后工单回到待审草稿」 | 不改 | 完整版正确；审批状态板归票 14 |

**第 3 节 规格写了、原型没画**

| # | 处理 | 改在哪里 |
|---|---|---|
| 1 等外部与在等谁 | 改了 | SI I24 ①（队列行、标题区、P04 状态列）②（发送时勾选「发送后转『等外部』」）；TK `ticket_status`；DATA `WAIT_EXT_DEMO`。没有往 `TICKETS` 加工单（第一阶段的 `p1_tickets()` 与 `P1_STATUS` 按 `TICKETS` 逐张取，加了会动第一阶段参照与夹具），改为演示时刻之后的覆盖值；prd_c P01 发送、P04、I24 |
| 2 认领 | 改了 | IP `claim_owner`、`conv_head` 负责人为空时「未分配 · 认领」；SI I22 ② |
| 3 改派、调整优先级、强制接手 | 改了 | SI I22 ①（客服主管菜单）③（改派弹窗照 S15 写法）④（调整优先级与结果浮层）⑤（P04 批量改派选接手人）；DATA `REASSIGN_DEMO` |
| 4 批量条 | 改了 | SI I23 ③（添加标签选择器 ≤ 5、批量关闭选原因、结果浮层）；示例标签库只有 4 个，超限提示写进说明、不画 |
| 5 导出 | 不改 | P04、P05、P06 已有 |
| 6 执行失败标记 | 改了 | IP `fail_tag`；TK `ticket_status`；SI I24 ①；DATA `EXEC_FAIL_DEMO`（同 A5） |
| 7 发送失败与待发队列 | 改了 | SI I5 ② 待发队列、③ 重试用尽；DS G10 ⑧ 发送失败通知；DATA `QUEUED_SEND_DEMO`、`SEND_EXHAUSTED_AT`。G4 横幅的「待发队列」写法归票 13（报告「设置报表与全局」D45），I5 ② 只引用现有 G4 标题 |
| 8 系统外回复标 | 改了 | SI I24 ③；DATA `OUTSIDE_REPLY_DEMO`；prd_c P01「我方回复卡」 |
| 9 转人工 · 售后待回复小标 | 不改 | 只属于第二阶段（D-27 ① 的第二阶段写法）；完整版走分诊中生成单号回复草稿，见 P05 09-05 15:20。IP `manual_tag` 加了 `reason` 参数备用 |
| 10 标记解决 | 改了（票 06 ①） | SI I23 ①；prd_a D-20 ①；prd_b 6.1 撤销行；prd_c P01、G5 |
| 11 手工新建工单 | 改了 | SI I23 ⑤ 新建工单抽屉；TK `p04(h)` 作底图；DATA `NEW_TICKET_DEMO`；prd_c P04 |
| 12 人工重开、关闭选原因 | 改了 | SI I23 ②（关闭原因）④（重新打开弹窗，原因必填）；DATA `CLOSE_REASONS`、`REOPEN_DEMO`；prd_c P05 |
| 13 来信附件 | 改了 | IP `attach_tile`、`attach_strip`、`customer_msg(attachments)`；SI I21 底图、I24 ③ |
| 14 暂无译文与重试；用客户语言直接写 | 改了 | SI I4 ①「用中文写」置灰并悬停说明、② 补充小样；prd_c I4 |
| 16 强制接手 | 改了 | SI I6 ② 补充小样（客服主管视角）；DS G7 被强制接手的横幅；prd_c I6、G7 |
| 19 I20 已有审批单、E-34 | 改了 | 同 D16 |
| 20 店铺切换与全局搜索 | 改了（票 06 ③） | DS GlobalStates「G10 补充小样（完整版补齐，D-31）」⑥⑦；UI `_topbar(search_value)`；TK `drill_chip(prefix, ic)`；prd_b 4.1、4.4、4.3；prd_c G10 |
| 21 G10 第二期通知类型 | 改了 | DS G10 补充小样 ⑧；DATA `TICKET_NOTIFICATIONS` |
| 22 G4 积加与 17TRACK 横幅 | 不改 | 归票 13（报告「设置报表与全局」D45 与改动清单第 2 条，票 13 的范围含 G4、11.4） |
| 24 P05 订单卡积加收件人 | 改了 | 同 D9 |
| 25 I21 ✦ 抽取预填 | 改了 | SI `i21_dialog(prefill)`：故障描述与涉及配件加 ✦「15:52 从来信抽取 · 依据 2 封来信 · 可改」，配件值加「✦ 」，③ 模型不可用留空的补充小样；DATA `P2_ESCALATE` 加 `prefill_at`、`prefill_letters` |

**额外修正**（示例数据与文字类，代理自定）

- DATA `P2_SHIP_TO`：Sarah 的收件城市与订单镜像不一致（Evanston 改 Seattle, WA，与 `AMAZON_ORDERS_P1` 一致）；Oliver 用 Toronto, ON M5V 2T6。
- SI I23 触发说明：新建工单与批量操作不限客服主管（AC-TK-16 写的是坐席），改为「③⑤ 示例为客服主管周敏」。

**PRD**（v2.40，D-31）

- prd_a：表头 v2.40；变更记录 v2.40；决策 D-31（记票 06 五条与落点）；D-20 ① 可逆操作补「标记无需回复、标记解决」。
- prd_b：4.1 顶栏店铺范围与全局搜索；4.3 StatesInbox 改为 I1–I24，G10 注补充小样；4.4 全局搜索拆成「点某条」「查看全部」两行；6.1 加撤销「标记解决」。
- prd_c：P01 标题区、操作表（发送转等外部、转人工、关闭、标记解决、认领、改派等）、「工单「更多」菜单」与「我方回复卡」两段定义、状态行；P03 浮层标点；P04 筛选、排序、列、操作、状态；P05 标题区、回复卡、时间线、订单卡、状态流转、操作、状态；8A I4、I5、I6、I20、I21 补「下方为补充小样（v2.40，D-31）」，I9、I10 改写，新增 I22–I24；G5、G7 改写，G10 补「下方为补充小样」。
- prd_d：AC-TK-10。
- `design/forcome-blueprint-guide.html` 由 `python build_prd.py` 重新生成；`design/spec/WORKPLAN.md` 当前版本改 v2.40；`docs/agents/prototype.md` 改为 I1–I24 并注明 G10 补充小样。

### 补充修改（2026-12-04，Leader）

Leader 2026-12-04 按负责人「操作直观便捷」的要求，对本票汇报的 7 条体验问题拍板，PRD v2.41 记 D-32。下表的「落点」缩写同上（SI = `build_states_inbox.py`，TK = `build_tickets.py`，IP = `inbox_parts.py`，BI = `build_inbox.py`）。

| # | 定下的改法 | 落点 |
|---|---|---|
| 1 | P04 去掉「来源」列；来源不是客户时在客户名旁显示徽标（生产厂、其他供应商），来源筛选保留。主题里的标签最多显示 1 个，其余收成「+N」，悬停看全部 | TK `TICKET_COLS`、`TICKET_TPL`（去掉 40px 来源列与一个列间距，客户列 92 → 104，主题列约宽 36px），新增 `tag_cell`、`customer_cell`；SI I24 ① 的 P04 局部表加一行生产厂来信（`data.FACTORY_TICKET_DEMO`，取自 `P1_EXTRA_TICKETS` 的生产厂来信，状态转人工、未分配，按票 18 已登记工厂来信转人工、不计 SLA）演示徽标，不改 P04 主表的张数；prd_c P04 表格列 |
| 2 | 标题区（P01–P03、P05）去掉「合并」，只留在「更多」菜单里；置灰时的悬停说明跟着留在菜单项上；AC-TK-10 随之改 | IP `conv_head` 默认动作去掉合并；BI P01、P03 与 TK P05 标题区去掉 `merge_btn`；SI 四处 `conv_head` 去掉合并，I11 触发改「打开它点「更多 → 合并」」；StatesAdmin 里缩小嵌入的 P02 随之没有合并（源未改，重新生成）；prd_c P01 标题区、操作表「合并（更多菜单）」、「更多」菜单定义、P02、P05 标题区，8A I11；prd_d AC-TK-10 |
| 3 | P05 状态流转默认只显示当前状态与最近 2 步，点「展开全程 · 共 N 步」看全部 | TK P05 状态流转取当前步与其前 2 步，下方「展开全程 · 共 7 步」；卡片右上写「预计 09-17 自动关闭」（原第 7 步「已关闭 · 预计」收进右上）；prd_c P05 状态流转 |
| 4 | 正常分诊不单列「分诊中」；只在分诊失败或停留超过 1 分钟时单列一步 | TK P05 的 `steps` 去掉「分诊中 →」前缀，触发写在状态后（「新建」「新来信」「单号已回传」等）；时间线 15:20 一条改为「单号已回传，需回复客户：生成单号回复草稿，工单转「待审草稿」」；prd_c P05 状态流转写明单列条件 |
| 5 | P04 状态列只写「等外部」，在等谁写进 SLA 列（「在等：承运商查件」） | TK `ticket_status(t, waiting=False)`、新增 `sla_cell`；SI I24 ① 局部表同步，I24 说明改写；prd_c P04 表格列、8A I24 |
| 6 | 状态板几种互斥情形用同一张工单时，在小标题里写明时刻，不换工单 | SI I5 ①②③ 小标题写 10:21、10:31、10:42（③ 注「接 ①」）；I24 ① 写「10:24 之后的等外部 · 在等谁；11:13 之后的执行失败」，② 写「10:24 发送时选「等外部」…（与 I5 的发送失败是另一种情形）」；prd_c 8A I24 |
| 7 | 单张工单改派改为「更多 → 改派」展开子菜单直接选人：每人一行「姓名（角色）」，右侧写当前未结工单数；范围说明「只列店铺范围包含 X 的在职坐席与客服主管」放在子菜单底部；点了即生效，浮层写变更前后并给 5 秒撤销。P04 批量改派保留选择器，一次改几张要看清 | `ui.menu()` 加 `active` 色调（浅底 + 右箭头，不影响原有输出）；IP `more_menu(active=)`、新增 `reassign_submenu`；SI I22 ③ 重画为「标题区 + 更多菜单（改派展开）+ 子菜单 + 改派成功撤销浮层」，删掉改派弹窗 `reassign_ticket_dialog`；④ 只留调整优先级浮层；⑤ 小标题注「一次改几张要看清，保留选择器」；prd_a D-20 ① 可逆操作补「单张工单改派」；prd_c P01 操作表改派行、「更多」菜单定义，8A I22，G5 可撤销清单 |

**PRD**（v2.41，D-32）：prd_a 表头、变更记录 v2.41、决策 D-32（插在 D-26 与 D-31 之间）、D-20 ①；prd_c P01、P02、P04、P05，8A I11、I22、I24，G5；prd_d AC-TK-10。`python build_prd.py` 已重跑，WORKPLAN 改 v2.41。各页「第一阶段」小节没动（负责人：做 13、14 时不顺手重排阶段小节）；P04 第一阶段小节与第一期代码仍有来源列，按一、二期合成一个版本上线，完整版以 D-32 ① 为准，等票 10 的 10-9 统一清理阶段写法时一并处理。

**对比截图**（改前取 `2c6fd16`，改后取本次提交；只截相关区域）：

- 第 1 条：`assets/shots/12补-1-P04列与标签-改前.png`、`assets/shots/12补-1-P04列与标签-改后.png`（徽标见第 5 条改后图第 3 行）
- 第 2 条：`assets/shots/12补-2-标题区合并-改前.png`、`assets/shots/12补-2-标题区合并-改后.png`（上为 P01 标题区，下为 P05 标题区右侧）
- 第 3、4 条：`assets/shots/12补-3-4-P05状态流转-改前.png`、`assets/shots/12补-3-4-P05状态流转-改后.png`（P05 右栏整列）
- 第 5 条：`assets/shots/12补-5-状态列与SLA列-改前.png`、`assets/shots/12补-5-状态列与SLA列-改后.png`（I24 ① 的 P04 局部表）
- 第 6 条：`assets/shots/12补-6-小标题时刻-改前.png`、`assets/shots/12补-6-小标题时刻-改后.png`（I5 ①②③ 与 I24 ①② 的小标题）
- 第 7 条：`assets/shots/12补-7-单张改派-改前.png`、`assets/shots/12补-7-单张改派-改后.png`

## Comments

**检查**（在 `design/spec` 下，最后一次全部改完后运行）

```
$ PYTHONIOENCODING=utf-8 python check.py --shots StatesInbox.dc.html GlobalStates.dc.html Main.dc.html TicketEscalated.dc.html Tickets.dc.html TicketDetail.dc.html TicketEmail.dc.html Customer.dc.html DesignSystem.dc.html
StatesInbox.dc.html            1920x18767 OK
GlobalStates.dc.html           1920x7060 OK
Main.dc.html                   1440x900 OK
TicketEscalated.dc.html        1440x900 OK
Tickets.dc.html                1440x900 OK
TicketDetail.dc.html           1440x900 OK
TicketEmail.dc.html            1440x900 OK
Customer.dc.html               1440x900 OK
DesignSystem.dc.html           1920x8983 OK
```

- 源有变化的画板：StatesInbox、GlobalStates、Main、TicketEscalated、Tickets、TicketDetail；截图在 `design/spec/shots/` 同名 PNG。
- TicketEmail、Customer、DesignSystem 的 `.dc.html` 没变，`check.py` 重截的 PNG 只有渲染噪声，已还原为 HEAD。
- 其余画板脚本（售后、审批、知识库报表、审计、工厂、台账、设置、四块状态板、页面地图）全部重跑，`.dc.html` 无变化（`ui.menu()` 第 4 项悬停原因、`_topbar(search_value)` 默认值不改输出）。
- 新增与改动的画面逐块按变体截图核对（临时截图，不入库）：I4、I5、I6、I9、I10、I19、I20、I21、I22、I23、I24、G7、G10 补充小样，以及 P01、P03、P04、P05 整页。

**夹具与第一阶段**

- `pnpm fixtures:verify` → 「示例数据夹具与 data.py 一致」。导出脚本（`scripts/fixtures/export_demo_fixture.py`）读的是 `P1_*`、`AMAZON_ORDERS_P1`、`NOTIFICATIONS`、`STORES` 等常量；本票新增的常量都在 DATA「收件箱与工单的补充小样（票 12 …）」一节，与改动的 `P2_SHIP_TO`、`P2_ESCALATE`、`TICKET_LIST_ORDER` 一样不在导出范围。
- `python shot_phase1.py` 全部 OK；`design/spec/phase1/*.dc.html` 无变化，`shots/phase1/*.png` 只有抗锯齿噪声（最大差 37–102 灰度、每张几十到几百像素），已还原为 HEAD。第一阶段共用函数（`p04_p1`、`p05_p1`、`order_card` 默认参数、`p1_row`、`drill_chip` 默认参数、`ui._topbar` 默认参数等）默认输出不变。
- `pnpm exec vitest run --project unit` 指定的 15 个原型与契约守护测试（p04-copy、p05-copy、p13-copy、p17-copy、p18-copy、p20-copy、p27-copy、notification-copy、channel-alert-copy、login-copy、notifications、contracts 的 capabilities / navigation / notifications、fixtures demo）：`Test Files 15 passed (15)`，`Tests 234 passed (234)`。
- 全部单元测试：`Test Files 1 failed | 100 passed (101)`，`Tests 10 failed | 936 passed (946)`。失败的只有 `apps/server/test/module-boundaries.test.ts`，原因是本机加载 `unrs-resolver` 原生绑定失败（`resolver.win32-x64-msvc.node` 存在，加载报「The specified module could not be found」，缺系统运行库），与本票无关；本票没改 `apps/`、`packages/`。

**代理自定的小处**（组件库与版式细节）

- P04 14 列在 1440 宽放不下原来的 12px 列间距，收到 8px（`TICKET_GAP`）；P05 右栏卡片间距 10 → 8，放下订单卡收件人行与 7 步状态流转。
- 按钮下方的小面板（I22 ⑤ 批量改派、I23 ③ 添加标签）用 `popover()`，与下拉菜单同一套圆角、描边、阴影（shadcn Popover）；下拉内容复用 `build_states_as.option_list`。
- 改派弹窗照售后单改派（StatesAfterSales S15）的写法；「用中文写」置灰复用 `as_common.toggle_off_disabled`。
- G10 ⑦ 搜索面板 400px 宽，命中字样用 `accent_bg` / `accent_ink` 标出；芯片复用 P04 下钻芯片（`drill_chip` 加前缀与图标参数）。
- I23 ③ 两个弹层分开画，不同时展开；P05 状态流转把「分诊中」与其后状态合成一步，旁注触发。

**体验上的问题**（只记，不改；汇报单列）

1. Tickets（P04）：14 列后主题列只剩约 160px，标签挤压主题。建议标签放主题下方第二行，或来源只在非客户时作为徽标附在客户名旁、不单独占列。
2. Main / TicketEscalated / TicketDetail 标题区：「合并」既是标题区按钮又在「更多」菜单里，重复。建议只留一处（菜单里），标题区留给最常用的动作。改动属结构偏离，需要用户定。
3. TicketDetail（P05）右栏：加了收件人与 7 步状态流转后很满，关联与 AI 记录要滚动才看到。建议状态流转默认只显示当前状态与最近 2 步，展开看全程。
4. P05 状态流转：每封新来信都经过「分诊中」，长期工单的流转会很长。已合成「分诊中 → X」一步，仍建议只在分诊失败或停留超过 1 分钟时单列。
5. P04 状态列 70px 放不下「等外部 · 承运商查件」，只能截断加悬停。建议「在等谁」放进 SLA 列（等外部时该列本来只写「已回复」），或状态列加宽。
6. StatesInbox：I5 ①③、I24 ② 都用 Sarah Mitchell 的 B 版画互斥的几种情形，容易读成同一时刻。建议换用不同工单，或在小标题里写明时刻。
7. I22 ③ 改派要「打开弹窗 → 选人 → 确认」三步。按「审核步骤尽量少」，建议改派做成「更多 → 改派 →」子菜单直接选人，给 5 秒撤销（同关闭原因的写法）；改派可逆，D-20 ① 本来就主张可逆操作直接执行。

**补充修改的检查**（2026-12-04，在 `design/spec` 下）

```
$ PYTHONIOENCODING=utf-8 python check.py --shots Main.dc.html StatesAdmin.dc.html StatesInbox.dc.html TicketDetail.dc.html TicketEmail.dc.html TicketEscalated.dc.html Tickets.dc.html
Main.dc.html                   1440x900 OK
StatesAdmin.dc.html            1920x27820 OK
StatesInbox.dc.html            1920x18714 OK
TicketDetail.dc.html           1440x900 OK
TicketEmail.dc.html            1440x900 OK
TicketEscalated.dc.html        1440x900 OK
Tickets.dc.html                1440x900 OK
```

- 全部画板脚本（`pages/build_*.py`、`build_ds.py`、`build_map.py`、`build_canvas.py`）重跑；`.dc.html` 有变化的就是上面 7 块。StatesAdmin 的变化只在缩小嵌入的 P02 标题区少了「合并」。`design/canvas.json` 是 `build_canvas.py` 按各画板实际高度重写的（此前已过时，含票 12 正文与更早的高度变化）。Customer 的 `.dc.html` 没变，重截的 PNG 已还原。
- `python shot_phase1.py` 全部 OK，`design/spec/phase1/*.dc.html` 无变化，`shots/phase1/*.png` 只有渲染噪声，已还原。
- `pnpm fixtures:verify` →「示例数据夹具与 data.py 一致」（新加的 `FACTORY_TICKET_DEMO` 不在导出范围）。
- 15 个原型与契约守护测试：15 files、234 tests 全部通过。
- 代理自定的小处：子菜单当前项用 `ui.menu()` 新加的 `active` 色调（设计规范板 `subtle` 浅底 + `chev_r`），对应 shadcn `DropdownMenuSubTrigger` 的展开态；子菜单 264px 宽；改派撤销浮层复用 `toast(undo=5)`，与关闭、标记解决的写法一致。
