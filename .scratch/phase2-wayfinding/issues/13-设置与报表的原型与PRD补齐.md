# 13: 设置与报表的原型与 PRD 补齐

Type: task
Status: resolved
Blocked by: 07
Map: [第二期探路地图](../map.md)

## Question

按「设置与报表的遗留口径」的结论与 `../assets/四方对照-设置报表与全局.md` 第 2、3 节，改原型源（`design/spec/pages/build_settings.py`、`build_settings_more.py`、`build_states_admin.py`、`build_audit.py`、`build_approval_kb_reports.py` 的 P17 部分、`build_ds.py`、`build_map.py`、`data.py`）与 PRD 文字（P17、P18、P20、P22–P27、SLA / 标签库 / 模板、11.4、G4、G10），重新生成画板与截图，`check.py` 全部 OK。AFK。另把 `k22`–`k24` 做成带设置外壳的整页（报告改动清单第 17 条）。

完成标准：报告里对完整版有效的条目逐条处理（改了 / 不改及理由）；涉及画板 OK；PRD 合成页重新生成；提交。

## Answer

2026-12-04 完成，PRD v2.42，决策 D-33（① – ⑩ 对应票 07 的十条，⑪ 为其余漂移）。依据：票 07 的十条结论（用户 2026-10-24，均按建议）、`../assets/四方对照-设置报表与全局.md` 第 2、3 节，以及 Leader 2026-12-04 补定的一条（P17 比例未定，见 D41）。

处理条数：第 2 节 46 条（报告编号 D1–D50，其中 D9、D10、D26、D36 报告里没有这几个编号）——改了 40、不改 3、转票 20 两条、作废 1；第 3 节 17 条全部改了（与第 2 节同一处改动的已注明）；票 07 十条全部落地；待定 1（D23，见下）。

文件简称：BS = `design/spec/pages/build_settings.py`；BSM = `build_settings_more.py`；SA = `build_states_admin.py`；RP = `build_approval_kb_reports.py`；AU = `build_audit.py`；DS = `design/spec/build_ds.py`；MAP = `design/spec/build_map.py`；DATA = `design/spec/data.py`；prd_a–d = `design/spec/prd_*.md`。

**作废与转出**

- D33 P25 第三阶段用途灰显行：合并交付后全部用途启用，作废。
- D34 extract 调用量、D35 rerank：都在 P25 模型配置与用途数据里，按协调者的分工归票 20，本票没改。
- 第 1 节「第二阶段形态与完整版的差异」整节：合并交付后作废。

**票 07 的十条（D-33 ① – ⑩）**

| 条 | 落点 |
|---|---|
| ① 订单回补行保留 | BS `amazon_card` / `shopify_card` 加 `amazon_backfill_line()`、`shopify_backfill_line()`（写法同第一阶段）；prd_c P18 |
| ② 店铺配置各归一处 | BS 店铺表「覆盖项（只读）」列为链接、`RULE_LAYER` 重写；SA `k8` 去掉覆盖项字段、`k24` 去掉签名；DATA `TEMPLATES` 去掉两行签名模板、`STORE_OVERRIDES` 对齐；prd_b R-ST-04、4.2 设置菜单；prd_c P18、模板小节、8A K8、K24 |
| ③ 停用与钉钉离职名下事项 | SA `stop_dialog`（说明句、「随工单一并转交的审批单」一块、售后单提示带路径 B）；DATA `REASSIGN_NOTICES`；DS G10 ⑨；prd_c P20、8A K10；prd_d 11.4「工单待改派的写法」、AC-ST-02、AC-ST-05 |
| ④ 工单接手人限店铺范围 | SA `stop_dialog` 字段提示；prd_c P20、8A K10；prd_d AC-ST-02 |
| ⑤ 工厂承担卡 | RP 卡片（只在有财务权限时显示，下钻 P14）；prd_c P17；prd_b 4.4；MAP P17 → P14。比例未定见 D41 |
| ⑥ SKU 成本在 P24 | DATA `SKU_COST`；BS P24 成本列与「未填成本」；SA K25 抽屉填成本；prd_c P24、8A I20 |
| ⑦ SMTP 跟随 IMAP | DATA `QIYE_SMTP_DERIVE`；SA `mb_row` 与 `k8_more` 的 q_derive；prd_c P18 |
| ⑧ 错误日志去 P26 | BS `CALL_LOG_BTN`「查看调用记录」；BSM `p26_calls` 卡头「查看调用记录」；SA K26 外部调用记录抽屉；DATA `CALL_LOG_DEMO`；prd_c P18、P26；prd_b 4.4。P25 页内「查看失败记录」的写法归票 20，本票只在 P26 与 4.4 写了去向 |
| ⑨ 工作时间可编辑 | SA `k22` 工作时间卡（勾选工作日、时段输入、说明）；prd_b R-CL-01、R-CL-02；prd_c 新小节、8A K22 |
| ⑩ 语言抽屉、不分配生产厂对接人 | SA `k17_lang`；prd_c P20（删去「第一阶段」限定）、8A K17；P27 第二阶段动作「修改语言」 |

**第 2 节 漂移**

| 条目 | 处理 | 改在哪里 |
|---|---|---|
| D1 SMTP 默认按 IMAP 推出 | 改了（⑦） | 同 ⑦；字段下写「按 IMAP 服务器推出；手动改过就不再跟着变」；已登记的行上线时按 IMAP 推出并视为已保存 |
| D2 SMTP 校验 | 改了 | SA `k8_more` q_smtp_err（SMTP 为空、端口 70000、授权码为空）；prd_c P18 校验 |
| D3 测试连接同时测 SMTP | 改了 | DATA `QIYE_ROW_TESTS_FULL`；SA `mb_row` 两行结果与「正在登录 IMAP 与 SMTP…」、q_tests_full；prd_c P18 |
| D4 恢复指引含 SMTP | 改了 | DATA `QIYE_GUIDE_FULL`（第一阶段的 `QIYE_GUIDE` 不变）；BS `qiye_card(err)`；prd_d E-02；prd_c 8A K7 |
| D5 回复待发队列的写法 | 改了：另起一行 | DATA `MAIL_SEND_QUEUE`；BS Gmail、163 异常卡单独一行；prd_c P18 |
| D6 错误日志去向 | 改了（⑧） | 同 ⑧ |
| D7 亚马逊卡按店铺 | 改了 | BS `amazon_card(err)`：按店铺一行原因 + `AMAZON_QUEUE`；prd_c P18 |
| D8 阈值 ⓘ | 改了 | BS `RULE_CARD_STATE`（第一阶段 `RULE_CARD_STATE_P1` 不变）；prd_c P18 |
| D11 三个入口 | 改了（②） | 同 ② |
| D12 示例数据对不上 | 改了 | DATA `STORE_OVERRIDES`：Forcome Direct「处理说明 1」「模板 1」、forcome.mx「SLA 12 小时」「模板 1」，与 `INTENT_GUIDE` 的覆盖、`SLA_OVERRIDES`、`TEMPLATES` 适用店铺一致 |
| D13 订单回补行 | 改了（①） | 同 ① |
| D14 积加、17TRACK 测试浮层 | 改了 | prd_c P18 操作 |
| D15 write_orders | 改了 | BS `write_scope_line()`；prd_c P18 |
| D16 17TRACK 位置 | 改了 | prd_c P18（原型本来就在积加之后、钉钉之前） |
| D17 备用审批人说明 | 改了 | BS P20 页头；prd_c P20；prd_d 10.1 表下备用审批人说明（同一句旧写法） |
| D18 停用时的审批单 | 改了（③） | 同 ③ |
| D19 接手人限店铺范围 | 改了（④） | 同 ④ |
| D20 钉钉离职时的审批单 | 改了（③） | 同 ③ |
| D21 语言怎么改 | 改了（⑩） | 同 ⑩ |
| D22 生产厂对接人 | 改了（⑩） | 同 ⑩ |
| D23 K17 照 10.1 逐字 | 不改，待定 | 先照 10.1 改了 BS `MATRIX`，守护测试 `capabilities.test.ts` 失败后还原：第一期 P20 角色权限页签由 `packages/contracts` 的能力常量逐字渲染，测试锁定 K17 与常量一致，并注明「K17 是 10.1 的缩写」（含第一期已上线的「○ 自己登记的」格）。改原型就得改第一期业务常量，超出本票范围。其中「提交审批单；提交时同时创建售后单（路径 B）」漏了「含报备或寄件动作时」（D-27 ③），意思有出入，建议第二期实现角色权限页签时把常量与 K17 一起改 |
| D24 P22 页头 | 改了 | BS P22 页头；prd_c P22 页头与说明卡 |
| D25 人工操作清单适配器 | 改了 | SA K7 的 P22 小样（适配器下拉：SP-API / 人工操作清单）；prd_c P22 操作 |
| D27 适配器标连接异常 | 改了 | SA K7 的 P22 小样（积加两行标「连接异常」）；prd_c P22 状态 |
| D28 P23 可编辑项 | 改了 | DATA `FILING_RULES` 加「可改」；BS P23 协商列带铅笔、报备规则只有时限、提醒、超额阈值带铅笔，时限与提醒分成两格；prd_c P23 |
| D29 影响新建的审批单与售后单 | 改了 | BS P23 页头；prd_c P23 |
| D30 P24 文案与顺序 | 改了 | BS P24 页头、卡内顺序 SKU → 成员 → 来信邮箱 → 卡底注，去掉页底注；prd_c P24 |
| D31 P24 抽屉与停用对接人 | 改了 | SA 新增 K25（三个抽屉 + 停用对接人弹窗）；prd_c P24、8A K25 |
| D32 SKU 成本 | 改了（⑥） | 同 ⑥ |
| D37 NewAPI 与发信配额 | 改了 | DATA `HEALTH['calls']` 加 Gmail messages.send、163 SMTP 发信、NewAPI 模型调用；BSM `p26_calls`；prd_c P26。163 每日上限按第二期规格先决条件 4b 实测值配置，原型 1,000 为示例 |
| D38 P27 审批单进 P15 | 改了 | prd_c P27；prd_b 4.4；MAP P27 → P15（AU 的 `OBJ_PAGE_ROLES` 原本就有） |
| D39 P27 售后单进详情 | 改了 | prd_c P27（待确认的进 P08、手工登记单进 P13，第一阶段都进 P13）；prd_b 4.4；MAP；AU 注释 |
| D40 P27 第二期对象与动作 | 改了 | prd_c P27 新增一条（审批单、工单、成员、设置、渠道） |
| D41 P17 工厂承担卡口径 | 改了（⑤ + Leader 补定） | 见下「Leader 2026-12-04 补定」 |
| D42 工厂承担卡附注 | 改了 | prd_c P17 收入原型三行附注 |
| D43 K4 文案 | 改了 | SA `k4`「调整时间、店铺、站点或标签后再看。」；prd_c 8A K4（第一阶段没有标签，写法不变） |
| D44 G10 空状态加「审批、」 | 改了 | DS `EMPTY_NOTE`；另画第一阶段写法（守护测试 `notification-copy.test.ts` 要求原型留第一阶段说明） |
| D45 G4 完整版写法 | 改了 | DATA `G4_BANNER_FULL`、`G4_BANNER_QIYE_FULL`、`G4_BANNER_AMAZON_FULL`、`G4_BANNER_JIJIA`、`G4_BANNER_TRACK`；DS G4 主图用完整版并附第一阶段写法（守护测试 `channel-alert-copy.test.ts` 要求）；SA K7；prd_c 8A G4、P18；prd_d E-33 |
| D46 E-33 草稿依据 | 不改 | 完整版有草稿，合并后有效 |
| D47 SLA 等写在 P19 小节 | 改了 | prd_c 新增「设置 · SLA、标签库、模板」小节（在 P26 与 P27 之间），P19 小节只留一句指向 |
| D48 模板「插入链接」 | 不改 | 完整版有，合并后有效 |
| D49 工作时间 | 改了（⑨） | 同 ⑨ |
| D50 页面地图 | 改了 | prd_b 4.4（P27 → P15、P17 → P14、P18 → P26、设置菜单含 SLA 等并写明 P19 与 P23 经菜单互相切换）；MAP（P17 → P14、P18 → P26、P27 → P08 / P15）。P19 ↔ P23 的边 MAP 原本就有 |

**Leader 2026-12-04 补定（D41，问协调者后答复）**

比例未定的单还没有确认时间，不属于任何结算月：只出现在当月（P17 本月卡与 P14 当月视图都列），按建议比例估算、写「≈」，单列一行（张数与 ≈ 金额），不并入已确认的合计、不进结算批次，确认后归入确认当月，过去月份不出现「比例未定」。依据是 6.7 的结算批次只收已确认比例的单，估算数与实数混在一个合计里，月底对账会对不上。这是展示口径，不改结算金额。

落点：RP 卡头只写已确认合计（$42.45 · 4 单），进度条只画已确认的两段（已结算 48%、待结算 52%），其下单列「比例未定 · 按建议比例估算，不并入已确认、不进批次 · 4 单 · ≈ $87.49」，分厂写「已确认 $35.15 · 未定 ≈ $87.49」；prd_c P17 新增一条口径；prd_a D-33 ⑤。P14 指标与末行合计仍把估算并进「工厂承担（含估算）」，属于售后，交票 14 按同一口径改。

**第 3 节 改动清单**

| # | 处理 | 改在哪里 |
|---|---|---|
| 1 163 SMTP | 改了 | 同 D1–D4 |
| 2 积加与 17TRACK 的异常与延迟 | 改了 | DATA `JIJIA_*`、`TRACK_*`、`G4_BANNER_JIJIA`、`G4_BANNER_TRACK`、通知与审计；BS `jijia_card(err)`、`track_card(st)`；SA K7（两卡、横幅、通知、P27 写法）；prd_d 11.4、E-33；prd_c G4（叠放排在 Shopify 之后） |
| 3 工单待改派 | 改了 | 同 ③；P27 工单「进入改派队列」写进 prd_c P27 |
| 4 钉钉工作通知带「打开」 | 改了 | DS G10 ⑩（卡片消息）；prd_d 11.4 钉钉一段（第二阶段起为卡片消息，合并通知点开自动展开铃铛） |
| 5 备用审批人说明 | 改了 | 同 D17 |
| 6 K10 审批单与店铺范围 | 改了 | 同 ③ ④ |
| 7 P18、P20、P22、P27 第二期写法 | 改了 | 同 D13、D24、D38–D40（报告里引的 D9、D26 没有这两个编号） |
| 8 P17 工厂承担卡 | 改了 | 同 D41–D43 |
| 9 P23 可编辑项 | 改了 | 同 D28 |
| 10 P22 人工操作清单 | 改了 | 同 D25 |
| 11 阈值、亚马逊卡、10.1 文字 | 改了阈值与亚马逊卡；10.1 文字不改 | 同 D7、D8；D23 见上 |
| 12 覆盖项唯一入口与示例数据 | 改了 | 同 D11、D12 |
| 13 P26 NewAPI 与发信配额 | 改了 | 同 D37 |
| 14 PageMap | 改了 | 同 D50 |
| 15 错误日志与失败记录去向 | 改了 | 同 ⑧ |
| 16 P24 文案与顺序；extract 调用量 | P24 改了；extract 转票 20 | 同 D30、D34 |
| 17 K22–K24 整页 | 改了 | SA `k22`–`k24` 用 `BS.spage` 带设置外壳，K23、K24 另画右侧抽屉叠在整页上；prd_c 8A K22–K24 |

**额外修正**（代理自定）

- 亚马逊、Shopify 的完整版横幅与卡片写法：E-01 已规定积加、SP-API、Shopify 中断时「已批准的动作排队」，照它补 `G4_BANNER_AMAZON_FULL` 与 prd_c P18、8A G4 的 Shopify 一句（「已批准的退款、改地址、取消排队」）。K7 横幅按叠放顺序加了亚马逊一条。
- BS P18 店铺表列宽重分（覆盖项列放得下两项）；完整版 P18 整页 940 高（渠道卡多了回补与写权限行），P26 整页 980 高（外部调用多三行）；K10 底图与弹窗外框加高（弹窗多了审批单一块）。
- prd_c P18 设置菜单与 prd_b 4.2 的「模板（通知与签名模板）」改为「模板（进展回复与通知模板）」。
- SA 删掉没用到的 `report_page`（页头数据来源写法过时）；SPEC 的 K7、K8、K10、K17 说明跟着改；StatesAdmin 改为 K1–K26，新增 K26 外部调用记录。
- P17 数据来源一句：完整版「工单系统、登记台账、平台订单」与 RP 一致，第一阶段「工单（店铺邮箱）、平台订单、登记台账」是有意不同（只统计店铺邮箱），在 prd_c P17 状态一行写明。

**PRD**（v2.42，D-33）

- prd_a：表头 v2.42；变更记录 v2.42；决策 D-33（① – ⑪、理由、影响）。
- prd_b：R-ST-04、R-CL-01、R-CL-02；4.2 设置菜单；4.3 StatesAdmin K1–K26；4.4 P17、P18、P27 与设置菜单的跳转。
- prd_c：P17、P18、P19（指向）、P20、P22、P23、P24、P26、P27，新增「设置 · SLA、标签库、模板」小节；8A 的 I20、K4、K7、K8、K10、K17、K22–K26、G4、G10。
- prd_d：E-02、E-33；10.1 表下备用审批人说明；11.4（积加与 17TRACK、工单待改派、钉钉卡片消息）；AC-ST-02、AC-ST-05。
- `design/forcome-blueprint-guide.html` 由 `python build_prd.py` 重新生成；`design/spec/WORKPLAN.md` 当前版本改 v2.42；`docs/agents/prototype.md` 改为 K1–K26，P24、P26 行注 K25、K26，K22–K24 注明整页。

**待定**

- D23：K17「提交审批单」行缺「含报备或寄件动作时」，要连同 `packages/contracts` 的能力常量一起改，本票按约束没动，建议第二期实现 P20 角色权限页签时处理。

**补充修改**（2026-12-04，Leader）：P17 下钻 P14 时站点会丢、P14 四个指标里「已确认」与「已结算 + 待结算」重复——这两条由 Leader 定为 P14 加「站点」筛选、指标并成两格，随票 14 的补充修改一起做（PRD v2.44，D-35 ②③），见 [票 14](14-售后审批与工厂的原型与PRD补齐.md)「补充修改（2026-12-04，Leader）」。

## Comments

**检查**（在 `design/spec` 下，最后一次全部改完后运行）

```
$ PYTHONIOENCODING=utf-8 python check.py --shots GlobalStates.dc.html PageMap.dc.html Reports.dc.html Settings.dc.html SettingsActions.dc.html SettingsAfterSales.dc.html SettingsFactory.dc.html SettingsHealth.dc.html SettingsTeam.dc.html StatesAdmin.dc.html
GlobalStates.dc.html           1920x7505 OK
PageMap.dc.html                1920x2663 OK
Reports.dc.html                1440x900 OK
Settings.dc.html               1440x940 OK
SettingsActions.dc.html        1440x900 OK
SettingsAfterSales.dc.html     1440x900 OK
SettingsFactory.dc.html        1440x900 OK
SettingsHealth.dc.html         1440x980 OK
SettingsTeam.dc.html           1440x900 OK
StatesAdmin.dc.html            1920x34502 OK
```

- 源有变化的画板就是上面 10 张，截图在 `design/spec/shots/` 同名 PNG；`canvas.json` 随 P18、P26 的高度重排。
- DesignSystem 的 `.dc.html` 没变，`check.py` 重截的 PNG 只有渲染噪声，已还原为 HEAD。其余画板脚本全部重跑，`.dc.html` 无变化（AU 只改了注释）。
- 新增与改动的画面逐块按变体截图核对（临时截图，不入库）：K7、K8、K10、K17、K22–K26、G4、G10，以及 P17、P18、P20、P22、P23、P24、P26 整页。供过目的几张存在 `../assets/shots/13-*.png`：K7 完整版横幅、K10 停用成员、K22 SLA 整页、K25 工厂账号抽屉、K26 外部调用记录、P17 工厂承担卡、P18 店铺表覆盖项。

**夹具与第一阶段**

- `pnpm fixtures:verify` → 「示例数据夹具与 data.py 一致」。导出脚本读的常量本票都没改；新增的常量（`*_FULL`、`JIJIA_*`、`TRACK_*`、`SKU_COST`、`REASSIGN_NOTICES`、`CALL_LOG_DEMO` 等）与 `HEALTH` 的改动不进夹具。
- `python shot_phase1.py` 全部 OK；`design/spec/phase1/*.dc.html` 无变化，`shots/phase1/*.png` 只有渲染噪声，已还原为 HEAD。第一阶段用到的常量与函数参数（`QIYE_GUIDE`、`G4_BANNER*`、`RULE_CARD_STATE_P1`、`p18(phase1=True)` 的列宽、K20 小样）保持不变。
- `pnpm exec vitest run --project unit` 指定的 15 个原型与契约守护测试：`Test Files 15 passed (15)`，`Tests 234 passed (234)`。中途失败过 4 个，处理如下：`capabilities.test.ts`（K17 文案）→ 还原 `MATRIX`，见 D23；`channel-alert-copy.test.ts`（G4 第一阶段 Gmail 说明）→ G4 附第一阶段写法；`notification-copy.test.ts`（G10 第一阶段空状态）→ G10 ② 附第一阶段写法；`notifications.test.ts`（11.4「一起」的行）→ 「成员停用后其工单与售后单进入改派队列」一行恢复原文，工单待改派只写在 11.4 的说明段里。
- 全部单元测试：`Test Files 1 failed | 100 passed (101)`，`Tests 10 failed | 936 passed (946)`。失败的只有 `apps/server/test/module-boundaries.test.ts`（本机加载 `unrs-resolver` 原生绑定失败，与本票无关，票 12 同）。

**组件库与样式**（代理自定，记在这里）

- K26 抽屉宽 560（表格四列放得下错误说明），其余抽屉沿用 440；比例未定一行的色块用 `line_strong`，与原卡片一致。
- P17 工厂承担卡的进度条百分比改为占已确认金额的比例（48% / 52%），不再按含估算的合计算。
