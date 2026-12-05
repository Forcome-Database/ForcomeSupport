# 首次上线：合并期规格（实现契约）

Status: needs-triage
Type: spec

依据：PRD v2.53（正文 1–16 节；第三轮的用户可见处理见 D-43；17 节「第一期开发记录」只作第一期代码的对照）；原型 `design/*.dc.html` 与 `docs/agents/prototype.md` 的页面、状态对照；`CONTEXT.md`；ADR 0001–0015 及各批修订（本规格新定的技术口径写成各 ADR 的「2026-12-04 第四批」修订）；探路票 01–21 的 Answer，其中技术口径见票 10、11、16–21，票 15 Answer 的「给 /to-spec 的输入清单」与 `.scratch/phase2-wayfinding/assets/三方核对-发现清单.md`；第一期规格 `.scratch/phase1-reporting/spec.md`、第一期代码（`apps/`、`packages/`）、集成验证 `.scratch/phase1-reporting/phase1-integration-20261014.md` 与第一期待办 29（真实环境验收矩阵）、32（外部资质与先决条件）。

取代：`.scratch/phase2-delivery/spec.md`（二期实现契约）与 `.scratch/phase3-ai-reply/spec.md`（三期概要）。两份旧规格只作追溯，仍成立的条目已逐条搬进本文，实现时不再引用它们。

**怎么读**：
- 业务规则不重写，只写 PRD 编号（R-xx、5.x、6.x、E-xx、AC-xx、D-xx）；界面只写页面与状态编号（P01–P27，I、A、AM、S、F、K、G），界面严格按原型（`CLAUDE.md`「界面严格按原型」）。
- 本文只定实现方式：模块边界、数据与状态怎么落、接口与后台任务、外部系统怎么接与怎么模拟、怎么测、怎么上线。
- 与 PRD 不一致时以 PRD 为准，并回写本文。
- 表名、列名、任务名、枚举代码是契约，实现时照用；文件路径不写，按模块目录约定放（ADR 0005）。

## Problem Statement

客户的客服与售后至今仍在系统外完成大部分工作。第一期做出来的数据面（工单归并、订单镜像、台账、报表）只在开发测试环境跑过，没有上生产（PRD D-36）。

- 坐席在海帆和各平台后台里逐封手写回复，没有草稿、没有依据，同一类问题反复查订单、查物流。
- 客服主管看不到哪封信该先回、谁在处理，审批靠口头，报备与动作分开审两次。
- 补发、退款、改地址、取消要分别登录积加、卖家后台、Shopify 后台操作，执行结果要人工回填。
- 售后单只是台账里的一行登记。责任确认、生产厂询价与寄件、比例协商、月度结算都在邮件和表格里往来，工厂承担金额对不上账。

对实现方来说，问题是另一面：
- 两份旧规格已作废：二期规格写到实现契约层，但按「第二阶段过渡」写；三期只有概要。
- PRD 自 D-36 起正文不分阶段，第一期代码却带着阶段机制（`CURRENT_PHASE`、按阶段的能力与导航）和第一期才有的口径（「待回复」状态、14 天未识别到回复、台账「新建登记」）。
- 拿着 PRD 和原型还拆不了待办：AI 流水线每一步的输入输出与降级、两道门与回归怎么落、一步确认与扫描的并发、外部系统的 Fake 行为、首次上线的命令与演练，都还没有到契约层。

## Solution

交付一个版本，生产上只有一次首次上线（PRD 14 节），范围是 PRD 正文 1–16 节的全部，不分期：

- **收件箱与工单**（4.1、6.1、7.1–7.2、P01–P06）：五步处理（5.1），10 个工单状态；人工回复与发信（Gmail API、163 企业邮箱 SMTP）；编辑锁、负责人与改派、等外部、合并、手工新建、重开与关闭、标签、客户档案；SLA 实时计时、提醒与进展回复；未归属店铺队列与推荐；已归档来信可查可恢复。
- **AI 回信**（5.1–5.3、6.2、7.3–7.6、7.10–7.13、P16、P19）：
  - 分诊、风险拦截、草稿 3 版、回复检查、发送方式；
  - 自动发送的排队、试运行与熔断、抽检；
  - 知识库、知识缺口与沉淀；处理说明的版本、回归与两道门；
  - 恢复补跑与上线补跑。
- **审批与动作**（6.3、6.4、7.7–7.8、P15、AM1–AM8）：主管审批与一步确认（动作分级）、处理锁、执行与重试、绑定回复、人工操作清单、事后抽检、钉钉手机审批。
- **售后与工厂**（6.5–6.8、7.9、7.14、P07–P14、P21、P24）：路径 A、B，四条执行线，索赔，比例协商，内部结算，工厂工作台（公网入口、钉钉内免登）。
- **集成**（11.3）：统一动作接口 10 个动作；积加、SP-API Feeds、Shopify Admin 写动作、17TRACK、邮件发信；模型接入层 11 个用途（经 NewAPI）。
- **设置、报表与运维**：P17 完整版；P18–P27 完整版；SLA、标签库、模板（K22–K24）；通知按 11.4 全部类型；P26 系统状态。
- **首次上线**（14 节）：回放、上线补跑、知识导入与种子、处理说明 v1 与回归、评测实例与上线演练。

**第一期代码的去留**（第一期只在开发测试环境运行，生产没有一期数据，不做数据迁移；开发测试环境的数据按需用 `reset-inbound` 与 `db:seed` 重建）：

| 范围 | 保留 | 要改 | 要删 |
|---|---|---|---|
| 契约常量 | 能力、导航、通知、审计各自的常量文件与按能力强制的写法（ADR 0010） | 能力矩阵逐行对 10.1；导航按 4.1 的 7 个入口与角标；通知按 11.4 全部类型；工单与各对象的状态枚举（见「契约常量与状态机换代」） | `CURRENT_PHASE`、`Phase`、`isLive` 与每项能力的阶段字段；`aftersales.register`（台账「新建登记」）；`settings.admin_phase2`（拆回 10.1 对应行）；`auth.ts` 的 `factory_phase1` 拒绝原因 |
| 守护测试 | 逐格核对 PRD 与原型的做法 | `capabilities.test` 读 10.1 与 K17，`navigation.test` 读 4.1，`notifications.test` 读 11.4 | PRD `prd_d` 17.1–17.3 三张附录表（测试改读正文后删，17 节其余小节保留） |
| 收信与归并（`channel`、`ticket`） | Gmail 与 163 企业邮箱收信、同步记录与连接状态、去重、来源规则、自动回复与退信识别、订单号抽取、按订单与身份归并、30 天重开、回复识别与系统外回复、未归属店铺队列、按时关闭的同步前提（ADR 0008「待办 33 落地」） | 新建与重开进分诊中；7 天自动关闭（R-TK-05）；回放落点改为「转人工 · 上线前来信」 | 「待回复」状态与 14 天「未识别到回复」规则 |
| 订单（`order`） | 平台直读、镜像、回补、夜间对账、SQS、令牌桶、Shopify 订单号比对 | 镜像加履约与退款记录（带平台时间戳，供事实按来信时刻截断）；新增物流轨迹（17TRACK） | — |
| 台账与售后（`aftersales`） | 台账、完整率、补登、汇率、取消、导出、历史导入命令、改派队列 | 加待确认、当前环节、等待方、状态变更记录、过程记录、路径 A 与 B、报备与协商与结算列 | 台账「新建登记」（创建路径「手工登记」不上生产，PRD 17 节） |
| 组织与权限（`org`） | 会话、钉钉扫码与同步、P20、店铺范围、财务字段、越权审计、P27 | 会话加来源标记；钉钉内免登；P20 完整版（备用审批人、销售对接人、安全事故通知对象、成员语言）；停用时连带工单与审批单 | 生产厂对接人的登录拒绝（改为只许进公网入口） |
| 报表（`report`） | 工单指标、售后成本、导出、店铺范围 | 加标签筛选、工厂承担与结算进度、AI 指标（草稿采纳率、自动发送占比、意图分布、拒绝与转人工原因） | — |
| 运维 | 部署子命令、备份、自检与告警、`mail-replay`、`import-aftersales`、`order-backfill`、`sp-api-token` | `mail-replay` 落点；新增上线补跑、知识导入、种子起草、回归集导入导出、离线评测命令 | — |
| 空壳模块 | — | `ai`、`approval`、`knowledge` 从空壳补全；`factory` 在 `factory`、`part` 两张表之上补全 | — |

## User Stories

1. 作为坐席，我希望新来信几分钟内就带着 AI 草稿出现在收件箱，草稿按方案分成最多 3 版，每版写明依据，这样我只需审阅、改动和发送。
2. 作为坐席，我希望草稿里提到的每个事实都能点开看来源（订单、物流、知识条目），悬停时高亮正文里引用它的句子，这样我能快速核对。
3. 作为坐席，我希望 AI 已经判断了意图、情绪、风险与紧急度，并写明为什么没有自动发送或为什么转人工，这样我知道该先看什么。
4. 作为坐席，我希望用「换一版」带一句中文指令重新生成，流式出字、可随时停止，这样我不用从头手写。
5. 作为坐席，我希望在转人工的工单上让 AI 按我的一句话起草，起草失败时就地提示、不影响我手写。
6. 作为坐席，我希望用中文写回复，发送前看到目标语言译文和中文回译，确认后才发出。
7. 作为坐席，我希望发送前系统检查渠道内容能力、语言、内部信息泄露、事实来源与动作声明，不通过的句子被标出，这样我不会发出违规内容。
8. 作为坐席，我希望草稿带的补发、退款、改地址等动作在审批卡里写清执行所需的全部事实，一键提交审批，5 秒内可撤销。
9. 作为坐席，我希望动作分级已升为一步确认的低风险动作由我确认即执行，5 分钟内可撤销，这样不用等主管。
10. 作为坐席，我希望打开工单就占住编辑锁，同事打开时只读并看到我在处理，这样不会重复回复。
11. 作为坐席，我希望发送失败时系统自动重试，并在草稿卡上写明「发送失败」和倒计时，用尽后通知我。
12. 作为坐席，我希望发出回复时选择「等外部」并写明在等谁，系统每满 3 个工作日提醒我跟进。
13. 作为坐席，我希望 SLA 快到时系统兜底起草一封不含承诺的进展回复，我审后发出。
14. 作为坐席，我希望把产品故障工单「转售后确认」时，AI 已从来信预填故障描述与涉及配件，我改改就能提交。
15. 作为坐席，我希望拒绝草稿时选原因，选「知识错误」的自动进知识缺口。
16. 作为客服主管，我希望每个意图的处理说明分五段写、可按店铺覆盖、带正反例，发布前自动跑回归，代码能判定的项不全过就不能发布。
17. 作为客服主管，我希望看到每个意图的采纳率、样本数与放开条件，满足时收到通知，由我打开试运行 50%，再升全量。
18. 作为客服主管，我希望自动发送的回复先排队几分钟，期间坐席或我可以截下；客户又来信、熔断或降回时排队自动取消。
19. 作为客服主管，我希望每天 09:30 收到待抽检的自动发送回复，一半随机、一半定向，标「需修改」时可勾「需更正」，系统起草更正回复。
20. 作为客服主管，我希望某个意图被拒绝或修改的比例超过 30% 时系统自动熔断并通知我。
21. 作为客服主管，我希望在 P19「动作分级」逐格看升档条件，满足时手动升为一步确认，随时一键降回；熔断时自动降回，待执行的单转给主管审批。
22. 作为客服主管，我希望次日抽检前一天已执行的一步确认单，「需更正」时工单转人工并指派给原确认人。
23. 作为客服主管，我希望在钉钉手机上直接打开待我审批的单，看清动作、金额、绑定回复后批准或驳回，退款等不可逆动作要我二次确认。
24. 作为客服主管，我希望打开审批单即持处理锁，其他审批人只读，防止重复审批。
25. 作为客服主管，我希望审批剩 1 小时时我和备用审批人都收到提醒，超时后标「已超时」并通知相关人。
26. 作为审批人，我希望批准后动作按顺序自动执行，失败自动重试 3 次，仍失败通知发起人选择重试或转人工操作清单。
27. 作为发起人，我希望绑定回复在全部动作成功后自动发出；提交后客户又来信时先暂停、等我确认照常发送或放弃改写。
28. 作为执行人，我希望人工操作清单按工作小时计时，回填金额与审批金额不一致时必须写差异说明并交原审批人确认。
29. 作为售后负责人，我希望待确认售后单打开时已有 ✦ 责任与处理方式建议，我确认或改判（改判填理由）。
30. 作为售后负责人，我希望售后单按处理方式自动推进：易仓有货直接经积加出库，缺货时先取消原补单再派生产厂询价。
31. 作为售后负责人，我希望单号回传后来源工单自动起草含单号与使用指导的回复，坐席发出即完成「单号回复客户」。
32. 作为售后负责人，我希望比例协商按三组费用分别提案，最多 3 轮，超时自动催办与转待升级。
33. 作为售后负责人，我希望每月末按生产厂自动生成结算批次，可提前生成，生产厂在工作台确认或提出异议。
34. 作为售后负责人，我希望物流问题的单可登记索赔对象与结果，赔付金额单列为索赔回收。
35. 作为生产厂对接人，我希望在钉钉里点开工作通知就进入本厂的任务，填报价、单号、比例答复、结算确认，只看到必要字段。
36. 作为生产厂对接人，我希望在询价任务上声明「无法供货」，售后负责人据此改处理方式。
37. 作为知识库负责人，我希望知识条目按层维护，带适用店铺、语言、渠道、意图与有效期，过期前 7 天提醒负责人。
38. 作为知识库负责人，我希望知识缺口每周自动聚类，新簇由 AI 起草条目进「待审核」，与已有条目相近的合并为「建议修改已有条目」。
39. 作为知识库负责人，我希望上线前能批量导入真实知识，先试运行出导入报告，核对后正式导入。
40. 作为审核人，我希望「待审核」只列分给我的条目，可通过、改后通过或退回（填原因）。
41. 作为管理员，我希望按用途配置主备模型、思考开关、时限与版本，熔断与备用切换自动进行，在 P25、P26 看到状态、失败率、成本与调用记录。
42. 作为管理员，我希望模型主备都不可用超过 10 分钟时收到通知，恢复后积压的来信自动补跑。
43. 作为管理员，我希望按「动作 × 平台」配置动作映射，资质未到位的动作映射到人工操作清单，到位后改为接口。
44. 作为管理员，我希望在 P18 登记 163 企业邮箱的 SMTP，测试连接时分别看到 IMAP 与 SMTP 的结果。
45. 作为管理员，我希望公网只开放工厂工作台与手机审批，经钉钉内免登进入，会话只能调用各自白名单里的接口，审计记下来源。
46. 作为项目负责人，我希望上线前用评测实例只读回放真实邮箱近 90 天的邮件，完成 AI 门槛校准、海帆回信核对、知识种子与上线演练，上线当天的停机步骤都已演练过。
47. 作为项目负责人，我希望首次上线时近 90 天邮件按当时时间回放成工单、不跑 AI、不发通知，最后一封未回复的落在「转人工 · 上线前来信」，T0 前 7 天内的补跑出待审草稿。
48. 作为运维，我希望开发测试环境接着真实店铺与邮箱时，写动作与发信都被白名单挡住，业务代码绕不过去。
49. 作为实现代理，我希望每个外部系统都有按官方文档仿真的 Fake（异步回执、限流、错误码、结果不明、幂等），可注入故障，这样不等资质就能端到端开发和验收。
50. 作为实现代理，我希望状态机都是纯函数迁移表、扫描都按表里的时间列，测试用可注入时钟与「跑完任务」，这样时间相关的规则都能确定地测。

## Implementation Decisions

### 1 架构与通用约定

沿用第一期的架构：模块化单体，同一镜像分 `api` 与 `worker` 两个入口（ADR 0005）；Hono + Drizzle + PostgreSQL（ADR 0006）；Vite 单页（ADR 0007）；pg-boss 后台任务与扫描式时限（ADR 0008）；统一动作接口（ADR 0009）；服务端会话与应用层权限（ADR 0010）；平台直读订单（ADR 0011）；模型按用途配置（ADR 0001、0012）；内网部署（ADR 0003、0013）。下面只写本次新增或改变的约定。

**1.1 模块依赖方向**（新定，回写 ADR 0005）

模块自上而下分层，`A → B` 表示 A 依赖 B、可以直接调用 B 的 `index.ts`（与 ADR 0005 的记号一致；第二轮审阅改，旧稿的图把箭头画成了「被依赖」）。上层可以调下层；下层要让上层知道的，一律发领域事件（经发件箱，扇出见 1.2），或用端口注入（见本节末）：

```
ai
  → approval
  → aftersales
  → ticket
  → channel
  → order、factory、knowledge
  → org
  → core、integration
report：只读各模块的表（runReportQuery）
```

- 第一期已有的依赖（`ticket → channel`、`aftersales → ticket / factory / channel`、`channel → order`、`org → integration` 等）都符合这个方向（独立审阅按 `import` 逐个统计过，没有反向调用，也没有环）。
- 需要在一个事务里同时写几个模块的用例，放在最上层那个模块里：
  - 提交审批单、同时建路径 B 售后单（I8、I20）放在 `approval`；
  - P08「确认并提交报备」、系统发起的报备与寄件审批单，也放在 `approval`（它调 `aftersales` 改环节）；
  - 草稿上的用例全部放在 `ai`，由 `ai` 编排（M-02）：起草、换一版、让 AI 起草、坐席发送（`ai.sendReply` 调 `ticket.sendReply`，带不带草稿都走它）、提交审批（`ai.submitDraft` 调 `approval.submit`）、一步确认与撤销（`ai.confirmOneStep`、`ai.undoOneStep` 调 `approval`）、拒绝、截下、在待审草稿上转人工、改意图。草稿的状态只由 `ai` 在这些用例的同一事务里改；下层产生的最终处置（批准、驳回、撤回、取消、执行、发出、发送失败）经事件回到 `ai`，`ai` 据此写草稿的采纳结果（3.8「草稿的处置」表）。
- 上层模块里的跨模块用例只做编排：按顺序调用各模块导出的函数，业务规则（校验、状态迁移、金额与时限的计算、挑选口径）留在各自模块的函数里；这些函数接受外层事务（参数带 `tx`，自己不开事务），上层只负责开事务、按顺序调用、汇总结果。例：`approval.submit` 建路径 B 售后单时调 `aftersales.createPathB(tx, …)`，售后单的字段校验与初始环节由 `aftersales` 定；`ai.pick_samples` 调 `approval.pickOneStepSamples(tx, …)`，一步确认单的挑法由 `approval` 定。
- 售后几片（第 17–22 片）落地时，如果编排之外的售后规则确实进了 `approval`（例如报备金额的判断、售后环节怎么推进写在了 `approval` 里），改用端口注入：`aftersales` 在自己的 `index.ts` 定义端口，组装根注入实现（`MemberHandover` 的写法），届时回写 ADR 0005。
- 下层要知道上层状态时，由上层调下层接口维护反规范化标记，下层不反查。例：`ticket.ticket` 上的 `open_approval_id`、`has_open_aftersales`、`aftersales_reply_stage`，由 `approval`、`aftersales` 调 `ticket` 的接口写入（6.1 补充说明 1、5 的判断要用）。
- 边界检查在 `packages/config/eslint-boundaries.js` 加上这条方向规则（第 4 片），违反即 lint 失败。

**1.2 事务、事件与幂等**

- 状态迁移只经各对象的迁移表 `applyTransition` 写入（ADR 0008），同一事务里写状态变更记录、审计与发件箱事件。迁移入口一律带外层事务 `tx`（`applyTransition(tx, …)`），由入口在 `tx` 里按下面的加锁顺序锁住对象行（S-09）。
- 所有对外可重复的写操作都带幂等键：
  - 客户端提交类（提交审批、一步确认、发送回复、回填）带 `request_id`（前端生成的 UUID），服务端对 `(操作, request_id)` 唯一；
  - 外部动作每个审批项一个 `idempotency_key` = 审批项 id + 人工重试序号（S-18）：自动重试（R-AP-05 的 1、5、15 分钟）复用同一个；发起人「重试」或人工核对后选「确认未生效，重试」时，先确认上一次没有生效（对账查不到，或人工核对），再把序号加 1、换新键。只用固定键的话，Fake 与 Shopify 的幂等语义会一直返回第一次的失败；
  - 后台扫描抢占用条件更新（`UPDATE … WHERE status = … RETURNING`），抢到才执行。
- 并发修改用乐观锁：审批单、草稿、售后单、工单带 `version` 列，写操作带客户端看到的 `version`，不一致返回 409 并带当前状态（界面照 AM7、I24 一类状态板提示「已被他人处理」）。
- **加锁顺序**（C-02）：一个事务里要锁几个对象时，一律按「工单 → 售后单 → 审批单 → 草稿」的顺序 `SELECT … FOR UPDATE`，同类多行按 id 升序。动作分级的格不在这条链上：一步确认读格用 `FOR SHARE`，降回与暂停用 `FOR UPDATE`（5.2）。
- **事件扇出**（M-01，回写 ADR 0008）：
  - 第一期「事件 = 一个 pg-boss 任务」（`tx.enqueue` 只 `send` 到一个队列，`jobs.test.ts` 断言一个任务名一个处理者），一个事件只有一个订阅者收得到；本期多处一个事件多个订阅方，改为扇出。
  - 订阅关系写在代码里：组装根（`jobs.ts`）声明「事件 → 订阅队列」注册表，每个订阅方一个自己的队列，名为「订阅模块.on_事件」（例 `approval.on_inbound_appended`），各有自己的处理者、重试与死信。
  - 发布用 `tx.publish(event, payload)`：按注册表对每个订阅队列各 `send` 一条，与业务事务一起提交（沿用 `tx.enqueue` 传 `db` 的写法）。发布方不知道谁订阅；没有订阅方的事件照样可以发布（只记日志）。
  - 不用 pg-boss 自带的 `publish / subscribe`（独立审阅 C-05 建议的）：它把订阅存在库里的 `subscription` 表，订阅关系随代码发版才对得上、库里不留旧订阅；注册表在代码里，能用类型与测试保证「规格写了订阅的事件都有处理者」。
  - `jobs.test.ts` 的断言改为：每个队列（含订阅队列）恰有一个处理者、队列名不重复；另加一条：测试里列一张「事件 → 订阅模块」清单（照本规格各模块的「事件」一项），与注册表逐项比对。第一期的单订阅事件（`channel.inbound_received` → `ticket` 等）照搬成只有一个订阅的写法。
  - 不新设 `org.member_deactivated`：成员停用沿用第一期已有的 `org.member_disabled`，订阅方加 `ai`（3.3）。
- **队列策略**（S-10）：pg-boss 12 只在 `short`、`singleton`、`stately`、`exclusive`、`key_strict_fifo` 几种策略下对 `singletonKey` 建唯一索引，`standard` 要同时带 `singletonSeconds` 才去重；即使 `stately` 也允许「一条待执行 + 一条执行中」并存，执行完后再发同键任务照样会建。所以「同一对象只处理一次」一律靠数据库唯一约束与条件更新保证（如 `ai.pipeline_run` 对「来信 + 触发原因」唯一、外部动作靠意图记录），`singletonKey` 只作减负。本规格写了 `singletonKey` 的任务同时写定策略：单张对象的执行（`approval.execute`、`channel.send_outbound`）与流水线（按工单，4.1 ⓪）用 `singleton`（同一键同时只有一条在跑，后来的排队）；扫描与周期任务用 `stately`（1.4）。
- **外部写动作先记意图再调用**（M-05，回写 ADR 0009）：
  - 调统一动作（`runAction`）与发信之前，先在独立事务里提交一条意图记录（`integration.action_attempt`，3.2：对象、动作、幂等键、请求摘要，状态 `submitting`），调用返回后在另一个事务里回写结果与外部回执。进程在两者之间崩溃或事务回滚，留下的就是 `submitting` 而没有结果的意图记录。
  - 重试前看到这种记录，先对账（各适配器的 `reconcile`，6.2）：查到结果按结果处理；查不到时按动作分两类——重做会造成损失的（退款、创建售后出库单）不自动重提，转「核对后确认」的人工操作清单（5.1）；重做无害的（改地址、取消、订单备注）对账后可自动重试。发信的结果不明一律不自动重发（3.5）。
  - Fake 加一种故障注入「调用已生效但响应前断开」，测试覆盖「调用前崩溃」「调用后、回写前崩溃」两个窗口。

**1.3 撤销窗口的两种做法**（新定，回写 ADR 0008）

PRD 里有两类「5 秒撤销」：

| 做法 | 适用 | 服务端 |
|---|---|---|
| 不留痕迹：客户端在 5 秒窗口结束后才发请求 | 提交审批（6.3「撤销后审批单作废，不留任何痕迹」）、驳回、指定店铺（第一期 `ASSIGN_UNDO_SECONDS`）、恢复成工单、确认推荐、缺口无需处理、手机驳回（AM4） | 只收到最终请求，不需要撤销接口；按 `(操作, request_id)` 幂等（1.2），同一个 `request_id` 重发返回第一次的结果 |
| 留痕迹：服务端立即生效，撤销是追加一条补偿迁移 | 标记无需回复、标记解决、设为已完成（第一期已实现的写法）、关闭工单、撤回审批单（PRD P15 操作表：直接执行，撤销后审批单恢复待审批、时限不重置，A8；第二轮审阅改） | 撤销请求在「生效时刻 + 5 秒 + 5 秒宽限」内有效，超时返回 409。对外的后续（通知、给其他模块的事件）在撤销时限过后才发：排一个延后到时限的任务，到时状态仍未被撤销才发 |

不留痕迹这一类，客户端照下面做（第一轮审阅改，2026-12-04；窗口内点「撤销」才算撤销，其余情形一律按提交处理）：

- **挂在应用级的队列上**：待提交项（操作、参数、`request_id`、点下时的成员 id、到点时刻）放在 `apps/web` 的一个模块级队列里，不挂在页面组件上。应用内切页不打断计时，到点照常提交；撤销浮层（G5）由队列驱动，换页后仍在。第一期 `unassigned-mail.ts` 的 `pending` 就是模块级的，抽成公共队列；`portal.html` 的手机驳回（AM4）用同一个队列。
- **离开页面按提交处理**：窗口内关标签、刷新、跳到站外，在 `pagehide` 时把队列里的每一项立即用 `fetch(…, { keepalive: true })` 发出（不等倒计时；`sendBeacon` 带不了自定义头，只在 `keepalive` 不可用时退用）。请求体带点下时的成员 id，服务端与会话成员不一致时拒绝，不拿别人的会话提交（第一期「换了人就当撤销」的写法）。不用 `beforeunload` 拦截离开。主动「退出登录」前先把队列立即提交完再退出。
- **送达不明的补交**：每一项发出前写进 `localStorage`，收到成功或明确拒绝的响应后删掉。`keepalive` 请求的响应页面已经收不到，所以下次打开系统时，同一成员名下的残留项用同一个 `request_id` 重发：已处理的服务端返回第一次的结果，没送到的此时补交，结果照下一条提示。不同成员的残留项丢弃。
- **失败明确提示、可重试**：断网、超时、5xx 时失败浮层不自动消失（G5），写明哪一项没提交，「重试」带同一个 `request_id`；对象在列表里回到原处并保持「未提交」，不能静默丢。服务端明确拒绝的（已被他人处理、无权限、校验不过）照 409、403、400 的提示，不给重试。会话已失效（账号停用、在别处退出）时无法提交，浮层写明未提交的项。
- **改造第一期**：第一期「指定店铺」已有应用级队列与失败重试，缺 `pagehide` 立即发出、`request_id` 与残留补交，在第 3 片改成上面的行为（接口 `assignStore` 补 `request_id`）。

- 一步确认的 5 分钟待执行不属于这两类：服务端立即建单（状态 `pending_execution`），撤销是状态迁移（见 5.3）。
- 新的撤销按钮先判断属于哪一类，再照对应做法实现；PRD 写明「不留任何痕迹」的只能用第一类。

**1.4 扫描任务**（落实 ADR 0008 第三批修订：名字、并发与批量上限）

| 任务名 | 周期 | 做什么 | 每轮上限 |
|---|---|---|---|
| `approval.due_executions` | 每分钟 | 取 `status = 'pending_execution' AND execute_at <= $now` 的审批单，逐条执行 5.3 的抢占 | 200 |
| `ai.auto_send_due` | 每分钟 | 取 `status = 'queued' AND send_at <= $now` 的自动发送排队，逐条执行 4.7 的抢占 | 200 |
| `ai.triage_watchdog` | 每 5 分钟 | 分诊中满 15 分钟、手上没有未结束的流水线也没有排队中的自动发送的工单：补排一次（`stuck_retrigger`），再卡住转人工 `ai_unprocessed`（4.0 兜底，第三轮加） | 200 |
| `approval.time_limits` | 每分钟 | 审批剩 1 小时提醒、超时标记（R-AP-03）；人工操作清单截止提醒（6.4）；处理锁 10 分钟无操作释放 | 500 |
| `ticket.time_limits` | 每分钟 | 沿用第一期；加 7 天自动关闭（R-TK-05）、SLA 剩 2 小时与超时、等外部每满 3 个工作日提醒（R-SL-09）、R-SL-05 兜底起草的触发（发事件给 `ai`）、编辑锁 5 分钟无操作释放 | 500 |
| `aftersales.time_limits` | 每分钟 | 比例协商 3 + 2 个工作日、待升级 3 个工作日、补发 4 个工作小时、等客户反馈 7 天（6.5、6.6） | 500 |
| `factory.time_limits` | 每分钟 | 工厂任务截止、自动催办、卡住（E-07） | 500 |
| `ai.breaker_hourly` | 每小时第 5 分 | 自动发送按意图熔断（R-SD-03）与动作分级熔断（R-AP-09 ②）共用；动作分级的格另在撤销与抽检标注时顺带算（5.2，C-01），这一轮只作兜底 | — |
| `ai.pick_samples` | 每天 09:30 | 挑前一天自动发送的抽检样本（R-SD-03）；再调 `approval.pickOneStepSamples` 挑前一天一步确认单的事后抽检（R-AP-09 ⑥，挑法在 `approval`）；两者都挑完后发一条「今日待抽检：自动发送 N 封 · 一步确认 M 单」，哪一半为 0 不写哪一半，都为 0 不发（业务取舍第 2 条） | — |
| `ai.release_check` | 每天 06:30 | 计算各意图放开条件、各格升档条件，满足时通知（R-SD-02、R-AP-09 ①） | — |
| `ai.nightly_regression` | 每天 01:00 | 重跑暂停中意图与格的回归（4.5） | — |
| `ai.knowledge_weekly` | 每周一 09:30（K13） | 知识缺口聚类与自动起草（≤ 10 条）、本周修改建议（R-KB-04、R-KB-05） | — |
| `knowledge.expiry_reminders` | 每天 08:00 | 有效期到期前 7 天提醒负责人，过期的不再参与检索（R-KB-02） | — |
| `aftersales.month_end_batches` | `30 0 1 * *` | 生成上月结算批次，单例键「生产厂 + 月份」（6.7） | — |
| `integration.purge_call_records` | 每天 03:30 | 删 90 天前的外部调用记录、30 天前的模型调用正文（1.6） | 分批 5,000 |

- 队列策略一律 `stately`，时区 `Asia/Shanghai`。重试分两类（S-02；旧稿「全部不重试」与第一期不符：汇率同步、Gmail 续订都重试 3 次）：
  - 每分钟的扫描不重试，下一分钟再扫；
  - 每小时及更低频的（`ai.breaker_hourly`、`ai.pick_samples`、`ai.release_check`、`ai.nightly_regression`、`ai.knowledge_weekly`、`knowledge.expiry_reminders`、`aftersales.month_end_batches`、`integration.purge_call_records`）重试 3 次、间隔 30 分钟，失败一次不必等下个周期（月末批次不会丢一个月）。
- 周期任务按「业务日期」幂等：cron 任务的载荷是 `{}`，单例键挂不上，由处理者算出业务日期（抽检取「前一天」、批次取「上月」、周任务取那一周的周一），以「任务名 + 业务日期」为唯一键写一行运行记录（`core.periodic_run`），已有就直接返回；批次另有「生产厂 + 月份」唯一约束。
- SQL 里的时间一律用参数 `tx.now`（上表写作 `$now`），不用数据库的 `now()`，否则测试的手动时钟控制不了（1.5）。
- 抢占后的实际执行（动作、发信）另排单张对象的执行任务（`singleton` 策略，`singletonKey` 为对象 id，1.2），失败按各自的重试规则。
- 到时最多晚约 1 分钟；界面倒计时到 0 后写「执行中」，扫描执行完再刷新（6.3）。

**1.5 时钟与工作日历**

- 一律经 `core.clock`（测试可注入）。工作日历 R-CL-01/02 在 `packages/calendar` 补齐（第一期只有营业日期换算）：「加 N 个工作日」「加 N 个工作小时」「两时刻之间的工作小时」三个纯函数，工作时间配置作参数传入，例子照 R-CL-02 写单元测试。
- 工作时间配置（工作日勾选、每日时段）存 `core.work_calendar`，每次保存一个版本、带生效时刻（S-03）：客服主管在 SLA 设置页（K22）修改，记审计（R-CL-02）；上线时的初始值为周一至周五、09:00–18:00 北京时间，不扣节假日。
- 算时限时取「起算时刻」那一刻生效的版本；算出的截止时刻落库（各对象的 `due_at` 一类列），改了工作时间不重算已有的（R-CL-02「已到达、已派发的不重算」）。不把工作时间写死在代码里，否则做不了 K22。
- 按工作日或工作小时计的：工厂任务截止与催办、协商 3 + 2 个工作日、待升级 3 个工作日、人工操作清单 4 个工作小时与查件 1 个工作日、积加补发 4 个工作小时、等外部每满 3 个工作日、R-SL-05 的提示阈值。亚马逊 SLA 与审批 4 小时按自然时间（R-CL-01）。

**1.6 保留期**（规-15、规-16，回写 ADR 0009、0012）

| 数据 | 保留 | 依据 |
|---|---|---|
| 外部接口调用记录 `integration.call_record` | 90 天，每日清理 | 新定（规-15）；P26、K26 只查近期 |
| 模型调用元数据 `integration.model_call` | 长期 | ADR 0012 修订（2026-12-04 第二批） |
| 模型调用正文 `integration.model_call_body` | 30 天，每日清理 | 同上 |
| 邮件原文、工单、草稿、审计 | 长期 | ADR 0004 |
| 已归档来信（被规则直接归档的） | 原文长期保留；「保留至」= 归档时刻 + 30 天，只决定 P04「已归档来信」里能不能查到与恢复 | 规-16：30 天是可查、可恢复的窗口，不删原文 |
| 评测实例的原始回放数据 | 门槛校准与回归集建好后 30 天内删除整个实例 | 14 节「历史数据」、ADR 0004 修订 |

**1.7 写操作守卫**

沿用 ADR 0013 修订（2026-10-24）：非生产环境的写动作按运行配置的白名单（店铺，可细到订单）放行，发信按 `mailRecipientGuard`；守卫放在离网络最近的一层（各适配器真实现发请求前），不在业务代码里判断。本次新增的写动作（积加补单、Feeds、Shopify 写动作、SMTP 与 Gmail 发信）一律接入。

### 2 契约常量与状态机换代（第 1–4 片）

第一期代码带着阶段机制与第一期专有的状态。首次上线前一次换掉，作为最先的几片（第 1 片去阶段与能力矩阵、第 2 片工单状态机、第 3 片事件与撤销队列、第 4 片通知投递与导航），后面各片都建在它们上面。不做生产数据迁移（生产没有一期数据，D-36）；开发测试环境的库用迁移向前改，旧数据由 `reset-inbound` 与 `db:seed` 重建。

**2.1 去掉阶段机制**（规-05，ADR 0010 第三批修订；本规格定「第 1 片里去掉」）

- 删 `packages/contracts` 的 `CURRENT_PHASE`、`Phase` 类型、`isLive`，以及能力、导航、通知定义上的阶段字段；`can`、`grantsFor`、`rolesWith` 去掉 `phase` 参数。
- 删能力 `aftersales.register`（台账「新建登记」不上生产，17 节）。`settings.admin_phase2` 改名去掉阶段（例 `settings.admin_system`），标签照 10.1 那一行「动作映射（P22）、备用审批人与对接人（P20）、工厂账号（P24）、模型（P25）、系统状态（P26）」；10.1 本来就是一行，不拆（旧稿写「拆回」不对）。
- 删 `org` 登录时的 `factory_phase1` 拒绝原因（`contracts/auth.ts`、`org/login.ts` 与前端 `login-denied.tsx`）：生产厂对接人经公网入口免登进工厂工作台（3.3）。换成 `factory_portal_only`：只有生产厂对接人角色的成员在内网扫码登录时仍不发 Cookie，显示 G12 第四种「请在钉钉手机端打开」（业务取舍第 11 条，文案照原型）。GlobalStates 补充小样里第一期那张卡随这一片删，`login-copy.test.ts` 同时改读第四种。
- `apps/web` 里按阶段隐藏的入口、按钮与页签一并去掉；能力是否可用只看角色矩阵。

**2.2 能力矩阵**（D23）

- 能力常量与 PRD 10.1 逐行一一对应，v2.50 为 32 行（派单写 31 行，以 10.1 实数为准；ADR 0010 第三批修订也写 32 行）。每行一个能力键，键名沿用第一期已有的，新增行的键名在第 1 片定，并写进 `contracts` 的注释（带 10.1 行文字）。
- 同一提交里改三处并保持一致：`contracts` 能力常量、原型 `design/spec/pages/build_settings.py` 的 `MATRIX`（重新生成 K17）、PRD 10.1（只在发现不一致时改，改了记 PRD 版本行）。

**2.3 守护测试改回读正文**（规-05）

| 测试 | 第一期读 | 改为读 |
|---|---|---|
| `capabilities.test.ts` | `prd_d` 17.2 与原型 `MATRIX` | 10.1 表格与原型 `MATRIX`（`design/spec/pages/build_settings.py`，K17）逐格比对 |
| `navigation.test.ts` | 17.1 | 4.1 导航与角标定义（7 个入口） |
| `notifications.test.ts` | 17.3 | 11.4 全部通知类型（类型、接收人、渠道） |

测试改好后删 `prd_d` 17.1–17.3 三张附录表（17 节其余小节保留），跑 `build_prd.py` 重新合成 PRD。

**2.4 状态枚举**（英文代码写进 `packages/contracts`，中文名照 PRD；迁移表都是纯函数）

| 对象 | 代码 | PRD |
|---|---|---|
| 工单 `TicketStatus` | `triage` 分诊中、`draft_review` 待审草稿、`approval` 待审批、`handoff` 转人工、`awaiting_customer` 等客户、`awaiting_internal` 等内部、`awaiting_external` 等外部、`resolved` 已解决、`closed` 已关闭、`merged` 已合并；终态集合 = `closed`、`merged`，`packages/contracts` 导出 `isOpenStatus`（不在终态集合即开着，M-08） | 6.1 |
| 工单关闭原因 `TicketCloseReason` | `customer_no_reply` 客户未回复（等客户 7 天）、`resolved_no_inbound` 已解决后无来信（已解决 7 天）、`manual` 手动关闭（原因写在关闭说明里）；删第一期的 `reply_not_detected`（14 天规则） | 6.1、R-TK-05 |
| 转人工原因 `HandoffReason` | R-AI-03 的清单逐项一码（风险信号另存命中的信号码），其中 `pre_launch` 上线前来信、`ai_unprocessed` AI 未处理、`sample_correction` 抽检需更正；坐席手动转人工的原因照 R-DF-02。另有开发用的 `pipeline_stub`（流水线桩，2.5），接上流水线的那一片删掉 | R-AI-03、6.1、E-03 |
| 草稿 `DraftStatus` | `generating`、`pending_review`、`submitted`、`adopted`、`not_adopted`、`rejected`、`invalidated` | 6.2 |
| 草稿来源 `DraftSource` | `pipeline`、`tracking_return` 单号回传、`progress_fallback` 进展回复 · 兜底起草、`progress_with_approval` 进展回复 · 随审批发出、`agent_requested` 坐席发起、`recovery_rerun` 恢复补跑、`launch_rerun` 上线补跑、`risk_ticket` 风险工单、`fallback_model` 备用模型 | 6.2 |
| 审批单 `ApprovalStatus` | `pending` 待审批、`pending_execution` 待执行、`executing` 执行中、`executed` 已执行、`execution_failed` 执行失败、`rejected` 已驳回、`withdrawn` 已撤回、`cancelled` 已撤销；标记 `overdue`；子状态 `paused_for_confirmation` | 6.3 |
| 确认方式 `ConfirmationMode` | `supervisor` 主管审批、`one_step` 一步确认、`ai_auto`（只留位置，界面不出现） | 6.3 技术说明 |
| 审批项 `ApprovalItemStatus` | `pending`、`approved`、`rejected`、`voided` | 6.3 |
| 人工操作清单 `ManualTaskStatus` | `open` 待操作、`filled` 已回填、`not_needed` 不需要了、`discrepancy` 差异待确认；类型 `ManualTaskKind`：`fallback` 接口重试用尽转交、`unmapped` 暂无接口、`tracking` 查件、`reconcile` 结果不明待核对（5.1，M-05） | 6.4 |
| 售后单 `AftersalesStatus` | 第一期三个加 `pending_confirmation` 待确认；当前环节与子状态为 `stage` + `sub_status` 两列，取值表照 6.5 逐项一码 | 6.5 |
| 协商 `NegotiationStatus` | `not_applicable`、`not_started`、`awaiting_factory`、`factory_countered`、`escalation_pending`、`confirmed` | 6.6 |
| 结算 `SettlementStatus` | `not_applicable`、`undetermined`、`pending`、`settled`；批次 `draft` 待生成、`awaiting_confirmation` 待确认、`settled` 已结算 | 6.7 |
| 工厂任务 `FactoryTaskStatus` | `pending`、`submitted`、`returned`、`completed`、`cancelled` | 6.8 |
| 自动发送排队 `AutoSendStatus` | `queued`、`sending`、`sent`、`intercepted` 截下（原因：坐席或客服主管截下、坐席正在处理、邮箱未同步）、`cancelled_new_inbound`、`cancelled_superseded` 排队后工单已被人处理（我方已有回复发出，或已转人工、合并、关闭；第三轮加）、`cancelled_breaker`、`failed` | R-SD-08、6.1 |

**2.5 工单换代**

- 迁移表换成 6.1 完整表（含补充说明 1–6 与 v2.50 新增的「抽检需更正」「已转销售」两条）。
- 工单表加列（ADR 0006 三步迁移）：`owner_id` 负责人、`handoff_reason`、`handoff_note`、`priority`、`urgency` 与 `due_date`、`execution_failed`、`waiting_on` 与 `waiting_since`、`open_approval_id`、`has_open_aftersales`、`aftersales_reply_stage`、`ai_unprocessed`、`injection_suspected`（注入嫌疑，S-12）、`send_unknown_outbound_id`（发送结果不明的那封，M-05）；`version` 第一期已有（旧稿写「加」不对）。来信 `ticket_message` 加分析结果列（见 3.6）。
- 删「待回复」状态与 14 天「未识别到回复」规则，改为 7 天自动关闭（R-TK-05）。起算点是进入等客户或已解决的时刻，不沿用第一期 `time-limits.ts` 从客户最后来信（`lastInboundAt`）起算的写法（S-04，协调者定；PRD R-TK-05 v2.52 已澄清）：这 7 天是留给客户回应我方回复的，按最后来信算，坐席回得晚就把客户的时间吃掉了；6.1「撤销标记解决 → 7 天自动关闭计时取消」也是按进入状态算。沿用第一期的 `status_change_due_at` 一列：迁入这两个状态时写「进入时刻 + 7 天」，离开时清空，撤销标记解决随之清空；迁移 0036 的检查约束去掉 `idle_14_days`。回复识别的乱序缓冲 `ticket.pending_reply`（回复先于来信入库时等 24 小时）与「待回复」状态无关，保留。
- 「已合并」是终态（M-08）。第一期把「状态 ≠ 已关闭」当成「开着」，加了已合并之后一律改用 `isOpenStatus`：按订单归并（`merge.ts` 找开着的工单）、按身份归并（`ne(status, 'closed')`）、部分索引 `ticket_open_without_order_idx`、`ticket_open_last_inbound_idx`（迁移 0006、0027 建的，条件 `status <> 'closed'`，迁移里重建）。来信按订单或身份命中已合并的工单时改投它的合并目标（沿合并链找到第一张没合并的；目标已关闭时照 R-TK-01 的关闭规则重开或新建）。
- 新来信与重开进 `triage`。流水线接上之前，`ai` 先放一个桩：直接转 `handoff`，原因记 `pipeline_stub`（界面写「流水线未接入」，只在开发测试环境出现），让收件箱与发信可以先做。不用 `ai_unprocessed`：恢复补跑按「AI 未处理」取积压，桩留下的工单会被当成积压整批补跑（S-05）。接上流水线的那一片删掉桩与这个原因码，开发测试库里剩下的这类工单用 `reset-inbound` 重建。
- `mail-replay` 的落点改为 `handoff`（`pre_launch`），见「首次上线」。迁移表要有回放用的显式行——无工单、已关闭、开着的工单遇到回放来信，以及回放中识别到我方回复时从「转人工 · 上线前来信」怎么走——否则回放会撞上非法迁移（S-05）。
- **一并要改的**（独立审阅 S-05 逐项核过，第 2 片验收附「第一期数据迁移后的状态与关闭原因映射表」，见下）：
  - 示例数据：`packages/fixtures/src/schema.ts` 的状态枚举（`z.enum(['待回复','等客户','已解决','已关闭'])`）、`scripts/fixtures/export_demo_fixture.py`（只导第一期的 `p1_tickets`，台账来源恒为「手工登记」）、`design/spec/data.py` 的第一期状态覆盖。
  - 测试与界面：`apps/web/e2e/tickets.spec.ts`、`ticket-detail.spec.ts`；`apps/server/test/*.int.test.ts` 里按旧状态断言的；`apps/web/src/pages/tickets/p05-words.ts`、`tickets-table.tsx`、`ticket-badges.tsx` 按旧状态取文案的。
  - 关闭原因：`packages/contracts/src/ticket.ts` 的 `ticketCloseReasons` 照 2.4 改。
  - 数据库：迁移 0036 的 `status_change_due_at` 检查约束；上面两个部分索引。
  - 截图夹具：草稿、审批单、一步确认等 AI 与审批界面的示例数据由 `packages/fixtures` 直接写库（种子数据），不经 Fake 模型生成；Fake 模型的脚本只服务流程测试。截图要与原型示例数据逐字一致，经 Fake 模型生成还得再维护一份脚本。

| 第一期 | 迁移后（只有开发测试库有数据，迁移后跑 `reset-inbound` 重建来信） |
|---|---|
| 状态 待回复 `awaiting_reply` | 转人工 `handoff`，原因 `pipeline_stub` |
| 状态 等客户、已解决、已关闭 | 不变；等客户、已解决的 `status_change_due_at` 按迁移时刻 + 7 天重写 |
| 关闭原因 `customer_no_reply`、`resolved_no_inbound` | 不变 |
| 关闭原因 `reply_not_detected` | `customer_no_reply`（第一期这条规则关的单，客户都没再来信） |

**2.6 通知与导航**

- 通知类型按 11.4 全部补齐（类型码、接收人规则、站内与钉钉渠道、合并规则）；钉钉工作通知带「打开」链接（`dingtalk://dingtalkclient/action/openapp?…`，按目标页落到内网或公网入口）。
- 选人归 `org`，`core` 只管投递（M-09；ADR 0005 修订 2026-10-06 已定「按角色选接收人归 `org`」，旧稿把选人写进 `core.notify` 违反依赖方向）：`org.notifyByRule(type, { storeId, objectRef, … }, payload)` 按 11.4 的接收人规则选人（角色、店铺数据范围、备用审批人、指定成员）、定渠道，调 `core.sendNotification` 落库并排钉钉。
- 每条通知记「接收原因」（`role`、`assignee`、`backup_approver`、`designated` 等）。读取侧 `visibleTo` 对 `backup_approver` 这类不按查看人当前的店铺范围过滤（第一期按范围过滤，备用审批人不在该店铺范围内时，发给他也看不到）；`approval` 的列表与详情对「当前审批人或备用审批人」放行，不看店铺范围。
- `core.sendNotification` 支持「只发钉钉」：11.4 里只走钉钉的（销售对接人摘要、生产厂对接人）第一期发不出——`notifyMembers` 只给同时收站内通知的成员发钉钉，这里拆开。
- 通知类型常量与守护测试在第 1 片一次补齐；各片实现本片通知的触发与选人（切片表），通知中心那一片（第 34 片）只做通知中心页与合并规则。
- 导航按 4.1 的 7 个入口与角标；顶栏店铺切换与全局搜索上线。

### 3 模块契约

每个模块写五项：职责与边界、数据模型要点、对外接口（`index.ts` 导出的服务与 HTTP 接口前缀）、后台任务与扫描、事件。状态机只写唯一写入口、迁移校验与幂等键，迁移本身照 PRD 第 6 节。事件名为「模块.事件」，在业务事务里 `tx.publish`，按组装根的注册表扇出到各订阅方自己的队列（1.2）；「事件」一项里写的订阅方就是注册表的内容。

下层要调用上层实现时，沿用第一期 `org` 的 `MemberHandover` 写法：下层在自己的 `index.ts` 定义端口类型，组装根（`app.ts`、`jobs.ts`）注入上层的实现，下层代码不 import 上层模块。

#### 3.1 `core`

- **职责**：审计、通知、编号、配置、时钟、工作日历配置、告警（第一期已有），本次加通知类型与审计来源。
- **数据**：
  - `core.audit_log` 加 `source`（`intranet`、`mobile_approval`、`factory_portal`、`system`、`command`；规-19，ADR 0003 第 57 行）。会话来源取自 `org.session.origin`，后台任务记 `system`，部署子命令记 `command`。P27「来源 IP」一列改为「来源」，写入口加 IP（「内网 · 10.20.3.27」「工厂工作台 · 58.211.20.6」；系统与部署命令没有 IP，只写入口；业务取舍第 9 条），按来源筛选不做。
  - `core.notification` 类型码按 11.4 补齐，加 `reason`（接收原因，2.6）；`core.work_notification` 加 `open_url`（钉钉「打开」链接）。
  - 编号计数器加审批单（`AP-日期-3 位`）与结算批次（`年-月-生产厂-字母`，11.2）。
  - `core.work_calendar`（工作时间配置的版本与生效时刻，1.5）；`core.periodic_run`（周期任务的「任务名 + 业务日期」运行记录，1.4）。
- **接口**：`recordAudit({ …, source })`；`sendNotification({ type, recipients: [{ memberId, reason }], channels, payload })`：只投递，站内落库、钉钉照第一期 5 分钟合并，可「只发钉钉」；选人在 `org.notifyByRule`（2.6）；`tx.publish(event, payload)`（1.2）；`workCalendarAt(time)`、`saveWorkCalendar`（K22）；`nextBusinessNumber(kind)`。
- **任务**：沿用 `core.send_work_notifications`、`core.sync_exchange_rates`、`core.self_check`。
- **事件**：无新增。

#### 3.2 `integration`

- **职责**：全部外部适配器与它们的 Fake（ADR 0009）；统一动作接口；外部调用记录；积加与 17TRACK 的连接状态；模型网关（用途配置、主备与熔断、模型调用记录）。不放业务规则：哪个动作何时执行、谁确认，由 `approval` 决定；提示词与输出模式归 `ai`。
- **数据**：
  - `integration.action_mapping`：「动作 × 平台 → 执行方式」（P22；执行方式取 11.1 审批项的五种，含人工操作清单），带 `risk_level`（只读、低风险、按发送方式、高风险，P22「风险等级」，ADR 0009 第三批修订）与版本。
  - `integration.call_record`：第一期已有；加 `idempotency_key`、`ticket_id`、`approval_item_id`（动作名沿用第一期已有的 `operation` 列，不另加 `action`）；保留 90 天（1.6）。
  - `integration.action_attempt`：外部写动作与发信的意图记录（1.2，M-05）——对象（审批项或发信记录）、动作、幂等键（唯一）、请求摘要、状态（`submitting`、`succeeded`、`pending`、`failed_retryable`、`failed_permanent`、`unknown`）、外部回执（feedId、补单号、Shopify 退款 id、Message-ID）、对账结果与时刻。Feeds 的「幂等键 → feedId」就记在这里，不另建映射表。
  - `integration.connection_health`：积加、17TRACK、NewAPI 的连接状态（6.9 阈值；第一期邮箱与订单的状态仍在各自的同步记录里）。
  - `integration.model_use`：每个用途一行（P25）——主模型、备用模型、思考开关、单次时限、输出上限、`prompt_version` 提示词版本、`schema_version` 输出模式版本（P25 可改，M-10）、单价（输入、输出、缓存命中分开，4.6 算成本用）、启用状态、`version`；`triage`、`draft`、`check` 三行另有备用模型的硬规则层结果（`passed` / `failed` 与时刻，由 `ai` 跑完写回，4.6）。
  - `integration.model_breaker`：「用途 × 模型」的熔断状态，api 与 worker 共用。
  - `integration.model_call`（元数据，长期）与 `integration.model_call_body`（提示词与响应全文，30 天）：字段照 ADR 0012 修订（2026-12-04、第二批）——用途、请求模型、响应实际型号、提示词版本、模式版本、思考开关、首字耗时与总耗时、输入 / 输出 / 推理 / 缓存 token、成本、停止原因、结构化校验结果、降级路径（第几次重试、是否改用备用）、上下文清单（知识条目与版本、订单快照哈希）、补查与改写与代码改判标记、试运行分在哪一侧、关联对象（工单、来信、草稿、售后单）。
  - `integration.model_observed`：「用途 × 请求模型」最近一次看到的实际型号与首次看到时刻，用于发现型号变化（4.6）。
- **接口**：
  - `runAction(action, input, { idempotencyKey, storeId, actor })` → `{ outcome: 'succeeded' | 'pending' | 'failed_retryable' | 'failed_permanent' | 'unknown', … }`（ADR 0009）：内部先记意图、再调用、再回写（1.2）。`reconcileAction(attemptId)` → 查到的结果或「查不到」，各动作的对账办法见 6.2。10 个动作照 11.3，订单一律传平台订单号（Shopify 为全局 ID，由 `order` 解析）。
  - `actionCapability(storeId, action)`：返回该店铺该动作的执行方式与风险等级（读 P22 映射 + Shopify `accessScopes` 检测）。
  - 模型网关：`callModel(use, { messages, schema?, stream?, context })`，内部按 4.6 选模型（主模型失败重试 1 次仍失败即改用备用）、计时、熔断、写调用记录，返回结构化结果或流；`embed(texts)`、`rerank(query, docs)`。
  - HTTP：`/api/settings/action-mapping`（P22）、`/api/settings/models`（P25）、`/api/system/*`（P26 的连接与调用记录部分，K26）。
- **任务**：`integration.feeds_poll`（每 5 分钟查 Feeds 处理报告）、`integration.jijia_poll`（每 5 分钟查补单与配货单状态，限流见 6.2）、`integration.tracking_poll`（17TRACK 每 4 小时一轮）、`integration.purge_call_records`（每天）。
- **事件**：`integration.action_settled`（`pending` 的动作有了终态，带审批项 id；`approval` 订阅回写审批项，`aftersales` 订阅推进补单执行线）、`integration.model_drift_detected`（实际型号变了；`ai` 订阅）、`integration.model_availability_changed`（主备都不可用满 10 分钟、恢复；`ai` 订阅，用于 E-03 通知与恢复补跑）、`integration.connection_changed`（积加、17TRACK 连接异常与恢复；`core` 通知）。

#### 3.3 `org`

- **职责**：成员、部门、角色与店铺范围、会话、钉钉登录与同步（第一期已有）；本次加钉钉内免登、公网会话、P20 完整版。
- **数据**：
  - `org.session` 加 `origin`（`intranet`、`factory_portal`、`mobile_approval`）。
  - `org.member` 加 `language`（成员语言）、`factory_id`（所属生产厂，11.1）。
  - `org.team_setting`：备用审批人、销售对接人、安全事故通知对象（P20）。
- **会话**（规-18，回写 ADR 0010）：
  - 内网会话沿用第一期 Cookie（7 天无操作过期）。
  - 公网会话用另一个 Cookie `forcome_portal_session`：只发在公网子域名、`HttpOnly`、`Secure`、`SameSite=Lax`、24 小时无操作过期；与内网 Cookie 域名不同，两者在浏览器里互不可见、可以并存。
  - 主应用（内网）在钉钉里打开同样走免登（`dd.requestAuthCode` → `/api/auth/dingtalk-inapp` 换 userid → 内网会话，`origin = intranet`）；第一期 `org/dingtalk-login.ts` 注明「钉钉内免登随第二期」，本期补上（S-07）。
  - 公网会话只能经钉钉内免登建立：`dd.requestAuthCode` 取免登码 → `/api/portal/auth/dingtalk` 换 userid → 按通知链接的目标与角色定 `origin`：目标是 `/factory/*` 且成员有生产厂对接人角色 → `factory_portal`；目标是 `/approve/*` 且成员有审批权限（10.1「审批含报备的审批单」或「审批只含动作的审批单」）→ `mobile_approval`；都不满足回 G12 的被拒卡。
  - 权限在应用层强制：`factory_portal` 会话只能调 `/api/factory/*`，`mobile_approval` 会话只能调 `/api/mobile/*`；中间件按 `origin` 比对路由前缀，不符返回 403 并记越权审计（R-FT-02）。内网会话调这两组前缀同样 403（界面不同，不混用）。
- **接口**：
  - 停用成员（K10）沿用第一期 `MemberHandover` 注入写法：除售后单外，本次注入工单（`ticket`）、审批单（`approval`：作为持锁人的释放；作为发起人的转给接手人）两个实现；停用与登记、改派串行（第一期已有的锁）。
  - 钉钉离职自动停用：工单负责人清空进「未分配」，按店铺通知客服主管「工单待改派」（11.4）。
  - 通知选人：`notifyByRule(type, scope, payload)`，按 11.4 选人、定渠道，调 `core.sendNotification`（2.6，M-09）；第一期的 `notifyMembers` 并进它。
  - HTTP：`/api/portal/auth/*`（免登，公网）、`/api/auth/dingtalk-inapp`（主应用钉钉内免登）、`/api/settings/team`（P20）。
- **任务**：沿用 `org.dingtalk_reconcile`。
- **事件**：沿用第一期的 `org.member_disabled`（不另设 `member_deactivated`，S-22）；订阅方 `aftersales`（第一期已有）、`ai`（从推荐负责人候选里去掉）。

#### 3.4 `order`

- **职责**：订单镜像与回补（第一期已有）；本次加履约与退款记录、物流轨迹，并提供「按时刻截断的事实」。
- **数据**：
  - `order.platform_order_event`：订单的履约、退款、取消、改地址记录，带平台时间戳（11.1 订单「平台更新时间」之外，逐条留历史）。
  - `order.tracking`（运单号、承运商、17TRACK 注册状态、预计送达）与 `order.tracking_event`（轨迹事件与事件时间）。
- **接口**：
  - `getOrderFacts(orderRef, { asOf })`：返回订单、履约、退款与轨迹在 `asOf` 时刻的样子；生产流水线传来信到达时刻（视同当时），评测回放同样传来信时刻（票 11 的「事实按来信时刻截断」）；截不出的返回 `unrecoverable`。
  - `resolvePlatformOrderId(storeId, orderName)`：写动作前把订单名解析成平台订单号。
  - `registerTracking(trackingNo, carrier)`、`refreshTracking(trackingNo)`（工单打开时即时查询，限流内）。
- **任务**：沿用第一期订单任务；轨迹轮询在 `integration.tracking_poll`，结果经 `order.recordTrackingEvents` 写入。
- **事件**：`order.tracking_updated`（`ticket` 订阅：等外部「承运商」时更新显示）。

#### 3.5 `channel`

- **职责**：收信、同步与连接状态、来源规则、未归属店铺队列（第一期已有）；本次加发信、附件、163 SMTP 配置。
- **数据**：
  - `channel.outbound`：发信记录——工单、来信（回复的是哪封）、发送人、回复类型、正文、`message_id`（自己生成，域名取进线邮箱域名）、`in_reply_to`、`references`、`idempotency_key`（唯一）、状态（`queued`、`sending`、`sent`、`failed`、`unknown` 结果不明、`held_new_inbound` 发出前客户又来信、`held_unsynced` 系统替人发的回复等邮箱同步满 15 分钟，第三轮加）、尝试次数、下次重试时刻、首次因邮箱未同步顺延的时刻、审批单 id、草稿 id、自动发送记录 id、`post_send_actions`（「发出后 · 不需审批」组，6.2）。`channel.message` 仍只由「已发送」同步写入；同步回来按 `message_id` 关联回发信记录。
  - `channel.attachment`：文件名、类型、大小、内容哈希（按哈希去重）、存储路径；`channel.message` 关联附件。只为 T0 时未关闭工单的来信与上线后的来信存附件（票 10）。附件卷纳入备份。
  - `channel.store_mailbox` 加 `smtp_host`、`smtp_port`（K8；默认值按 IMAP 服务器推出，`imap.qiye.163.com` → `smtp.qiye.163.com`、`imaphz.qiye.163.com` → `smtphz.qiye.163.com`，端口 465）；「沿用已保存的授权码」与表约束 `store_mailbox_imap_server_check` 扩到同时比较 SMTP 服务器与端口。
  - `channel.store` 加签名、覆盖配置（R-ST-04）。
  - `channel.sender_rule` 的「生产厂」行改为读 `factory` 的来信邮箱（P24），不再手工维护。
- **接口**：
  - `sendReply({ ticketId, inReplyTo, body, html?, replyType, senderId, idempotencyKey, approvalId?, draftId? })` → 发信记录 id。发出经 `integration.runAction('reply_customer', …)`（Gmail API `users.messages.send`；163 SMTP 465，Nodemailer，境内直连），Gmail 与 SMTP 的真实现发出前都调 `mailRecipientGuard.assertAllowed`。
  - 回复不带附件（票 20 Answer：本期不做）；邮件渠道的富内容只有素材库图片与白名单链接（R-CC）。
  - HTTP：`/api/settings/stores`（P18，含 SMTP 字段与「测试连接」分别报 IMAP、SMTP 结果）、`/api/inbox/archived`（已归档来信查看与恢复，I33）。
- **发信规则**（沿用旧二期规格「回复发送」，仍成立）：
  - 写 `In-Reply-To`（客户最近一封来信）与 `References`（整条链）、`Subject: Re: …`，两个头都写。
  - **发出前再核对**（S-16；第三轮补范围与上限，PRD 6.1 补充说明 8、AC-TK-34，v2.53）：`channel.send_outbound` 每次尝试前经端口 `OutboundGate`（`channel` 在 `index.ts` 定义，`ticket` 实现、组装根注入，与 `MemberHandover` 同一写法）核对：
    - **新来信**（所有发信）：工单在这封回复提交之后有没有新的客户来信。有就不发出，发信记录置 `held_new_inbound`，之后由谁处理：自动发送的照 4.7 取消（`cancelled_new_inbound`），新来信由它自己那次流水线处理；审批单的绑定回复照 R-AP-06 暂停待确认，通知发起人「照常发送」或「放弃并改写」（A11）；坐席手动发送的停在「未发出 · 客户又来信」，通知发送人（11.4），工单已因新来信回到分诊中、照常重新处理，这封回复的正文留在发信记录上、可一键填回回复框（原型 StatesInbox I5 补充小样 ⑤）。
    - **邮箱已同步到此刻**（只对系统替人发的：自动发送、绑定回复）：沿用第一期自动关闭的 `mailSeenBefore`（ADR 0008 待办 33）。不满足顺延 1 分钟、不耗重试次数；从发信记录建立起累计顺延满 15 分钟仍不满足 → 置 `held_unsynced`、不发出：自动发送的转截下（`intercepted`，原因「邮箱未同步」），草稿进待审草稿；绑定回复暂停待确认，通知发起人。坐席手动发送不核对这一项：发送是人看着当时的来信决定的，与第一期相同，只核对新来信。
    - 发信经 E-04 重试或 E-02 待发队列可能拖几小时，只在排队时核对一次不够。邮箱连接异常（E-02）期间不尝试发出、不计顺延：手动发送与绑定回复进待发队列等恢复，不设上限（E-02 本身有横幅与通知）；`channel.flush_outbox` 在恢复后第一轮收信同步完成之后才开始，所以这时邮箱同步自然满足，新来信照常逐封核对。各处去向汇总在 5.3「核对不过与顺延的去向」。
  - **结果不明不自动重发**（M-05）：超时、连接在提交后断开等 `unknown`，先查「已发送」：Gmail 按 `rfc822msgid:`；163 按 `SEARCH HEADER Message-ID`；不支持（或 4c 实测 Gmail 改写了自定义 Message-ID）时按发送时刻与收件人比对（先决条件 4b、4c 实测）。查到即记已发送；查不到时发信记录置 `unknown`、不重发，工单标「发送结果不明」，通知发送人（自动发送的通知工单负责人，没有负责人通知客服主管），由人确认「已发出」或「重新发送」（重新发送换新的 Message-ID 与幂等键，二次确认写明客户可能收到两封；界面照原型 StatesInbox I5 补充小样 ④，PRD E-35、AC-TK-35，v2.53）。「发信时抄送自己的进线邮箱来对账」记为以后的增强，本期不做。
  - 163 不把 SMTP 发出的信存进「已发送」时，发出后用 IMAP `APPEND`（`\Seen`、`INTERNALDATE` = 发送时刻）补写，另开可写连接、写完即关（ADR 0015 只读原则的唯一例外）。
  - 失败按 E-04：1、5、15 分钟重试；认证类失败同时计入该邮箱连接失败（6.9），连接异常期间进待发队列（E-02），恢复后按提交顺序发出。
  - 系统外回复只认「已发送」里 `In-Reply-To` 指向客户来信的我方邮件（6.1 补充说明 6）。
- **任务**：沿用第一期收信任务；加 `channel.send_outbound`（单封发信，`singleton` 策略，`singletonKey` = 发信记录 id）、`channel.flush_outbox`（邮箱恢复、且恢复后第一轮收信同步完成之后，按提交顺序发待发队列，发前同样过 `OutboundGate`）。
- **事件**：沿用 `channel.inbound_received`、`channel.outbound_synced`；加 `channel.outbound_sent`、`channel.outbound_failed`、`channel.outbound_unknown`、`channel.outbound_held`（带发信记录 id、草稿 id、审批单 id、自动发送记录 id；`held` 另带原因：客户又来信或邮箱未同步）。订阅方：`ticket`（结束 SLA、按「回复已发出」规则迁移、标「发送结果不明」、手动发送被拦下时通知发送人，3.6）、`ai`（写草稿与自动发送记录的最终处置，3.8）、`approval`（绑定回复的发出、失败与暂停，5.1）。

#### 3.6 `ticket`

- **职责**：工单、客户、来信与回复识别、SLA、编辑锁、负责人与改派、合并、标签、等外部（第一期大部分已有）；工单状态机的唯一写入口。
- **数据**：
  - `ticket.ticket` 加列见 2.5；`ticket.status_change` 沿用（触发器 `ticket_status_matches_log` 保留）。
  - `ticket.ticket_message` 加分析结果：`intent`、`secondary_intent`、`sentiment`、`language`、`urgency`、`due_date`、`risk_signals`（逐项带原文片段）、`analysis_certain`、`analysis_run_id`；工单上的意图是派生值，取最近一封客户来信的（票 18）。另加 `archived_reason`、`archived_until`（I33，规-16）。
  - `ticket.edit_lock`：工单 id、持锁人、加锁时刻、最后一次用户操作时刻（R-TK-06）。
  - `ticket.tag`、`ticket.ticket_tag`（≤ 5，系统标签「安全事故」不占名额）；`ticket.sla_setting`、`ticket.template`（K22、K24）。
  - `ticket.internal_note`：工单内部备注（作者、正文、时刻；只给内部角色看，回复检查「不泄露内部信息」拿它比对，R-CK、AC-AI-43，S-07）。
  - 客户档案（P06，R-ST-07，S-07）：在第一期的客户与渠道身份表上加已确认身份的合并与拆分记录（谁、何时、合并或拆出了哪些身份；跨店铺合并要人工确认，能力 `customer.merge_identity`）、客户标签；累计消费按订单镜像读时汇总，客户历史摘要由 `summarize` 写回（R-AI-01 带生成时间与依据）。
- **状态机**：
  - 唯一写入口 `ticket.applyTransition(tx, ticketId, event, { actor, cause, expectedVersion? })`，从 `ticket/index.ts` 导出（第一期的 `applyTransition(tx, current, …)` 要求调用方先锁行、且没导出）：入口在 `tx` 里按加锁顺序（1.2）`SELECT … FOR UPDATE` 锁住工单再迁移，迁移表为 6.1 完整表的纯函数；非法迁移抛错、整个事务回滚。
  - 上层模块驱动的迁移（`ai` 的分诊结果、`approval` 的提交与执行结果、`aftersales` 的回复客户环节）一律经这个入口，传上层的 `tx`，事件名照 6.1 表的「事件」列逐项一码。
  - 迁移校验依赖的反规范化标记（`open_approval_id` 等）由上层调 `ticket.setApprovalLink(tx, …)`、`ticket.setAftersalesFlags(tx, …)` 维护，与上层的状态变化在同一事务。
  - 同一工单同时只能有一张来源为工单（草稿提交、一步确认、I20 人工提交）的未结束审批单（S-09，协调者定）：`approval.approval` 上建部分唯一索引（`ticket_id`，条件为来源是工单且状态未结束），第二次提交返回 409「这张工单已有审批中的单」；来源为售后单的审批单（系统发起的报备、P08 确认时提交）不占这个位置。`open_approval_id` 因此仍是一列。第一期「迁移后状态不变就直接返回」的写法在两张单并发提交时都会成功，靠这条索引兜住。
  - 撤回审批单的撤销（1.3 留痕迹）要一行补偿迁移「（撤回之后 5 秒内）撤销撤回 → 回到撤回前的状态」，与 6.1 撤销标记解决同一写法；PRD 6.1 已补这一行（v2.53，D-43，AC-AP-36）：工单随审批单回到待审批；转人工工单挂着的单撤回时工单本来就保持转人工，撤销时状态不变。
- **「回复已发出」不当普通迁移**（M-03；6.1 补充说明 1、6）：订阅 `channel.outbound_sent` 与识别到系统外回复时，一律结束该回复覆盖的来信的 SLA、记回复类型与重复联系计数（R-TK-03）、发 `ticket.reply_sent`；只有「工单当前状态在 6.1 表里有这一行」且「该回复之后没有未回复的客户来信」（第一期 `replies.ts` 已有的条件）时才迁移，否则状态不变，记一条工单日志。工单在分诊中时照 6.1 v2.53 补的「分诊中 · 回复发出」一行转等客户或等内部（4.0 ③），排队中的自动发送同时取消（`cancelled_superseded`，4.7），正在算的流水线到提交段核对不过、丢弃。发信从点发送到真正发出可能隔着重试与待发队列，期间客户又来信把工单转回分诊中，照普通迁移写会抛非法迁移、任务进死信，SLA 不结束、`reply_sent` 不发。
- **发送结果不明**（PRD E-35、AC-TK-35，v2.53）：订阅 `channel.outbound_unknown` 后标 `send_unknown_outbound_id` 并通知发送人（3.5；11.4 v2.53 加的一行）；人确认「已发出」后按上一条处理，「重新发送」经 `ai.sendReply` 重发，请求体要带 `confirmedResend: true`（客户端二次确认后才带，没有就返回 400，与 5.5 的 `confirmedIrreversible` 同一写法）。界面照原型 StatesInbox I5 补充小样 ④。
- **未发出 · 客户又来信**（S-16；PRD 6.1 补充说明 8、AC-TK-34，v2.53）：订阅 `channel.outbound_held`，原因为客户又来信、发送人是坐席时通知发送人（11.4）；工单已因新来信回到分诊中、照常重新处理。草稿区照原型 StatesInbox I5 补充小样 ⑤：写明这封回复没有发出与原因，正文取自发信记录，「填回回复框」一键填回、「查看新来信」定位到那封来信。原因为邮箱未同步的只出现在系统替人发的回复上（3.5），由 `ai`、`approval` 按 4.7、5.1 处理。
- **接口**：
  - `sendReply(tx, …)`：只给上层调用（`ai.sendReply`、`approval` 的绑定回复、自动发送），没有自己的 HTTP 接口：校验编辑锁持有人（系统发送除外）→ `channel.sendReply` → 发信成功后按上面的「回复已发出」处理。回复检查与检查凭证在 `ai.sendReply`（4.2，S-15）。幂等键 = 客户端 `request_id`（系统发送取排队记录或审批单 id）。
  - 编辑锁：`acquireEditLock`、`heartbeat`（30 秒，只证明在线）、`touch`（用户操作）、`releaseEditLock`、`forceTakeOver`（客服主管）；5 分钟无用户操作释放。
  - 合并（R-TK-04）、手工新建（AC-TK-16）、重开、关闭（留痕迹的撤销，1.3）、标签、内部备注、优先级、认领与改派（含批量）、等外部、标记解决、标记无需回复、导出（P05 导出记录）。
  - 注入嫌疑（S-12）：命中「疑似提示注入」的来信把工单标 `injection_suspected`，有标记的工单不自动发送；同一发件人 24 小时内第 3 次命中时通知管理员（R-CK、AC-AI-37；按来信的发件人与风险信号计数，不另建表）。
  - 推荐负责人（R-AI-01）与推荐店铺（R-ST-02）是纯函数，入参为数据快照，有单元测试；确认与自动归属写审计（票 18）。弱依据只对上一个店铺时推荐；对上多个店铺视为依据不足（规-08，与 I33 ③ 一致；PRD R-ST-02 已照此改，v2.52）。
  - HTTP：`/api/tickets/*`、`/api/inbox/*`、`/api/customers/*`（P06）。
- **任务**：`ticket.time_limits`（1.4）；沿用 `ticket.attribute_reply`；来信归并沿用第一期 `ticket` 直接处理 `channel.inbound_received` 的写法（旧稿写的 `ticket.merge_inbound` 不存在，只出现在 `core/jobs.ts` 的注释里，S-22）。
- **事件**：
  - 发出 `ticket.inbound_ready`（来信已归并到工单，新建、重开或追加；`ai` 订阅启动流水线；回放期间不发）、`ticket.inbound_appended`（已有工单上客户又来信；`ai` 订阅：草稿失效、排队取消；`approval` 订阅：一步确认待执行取消、绑定回复暂停）、`ticket.reply_sent`（带发信记录、草稿、审批单、自动发送记录的 id；`approval` 订阅执行「发出后 · 不需审批」组，`ai` 订阅写草稿处置）、`ticket.no_reply_marked`（标记无需回复，撤销时限过后才发；`ai` 订阅：该来信的待审草稿转已失效）、`ticket.status_changed`、`ticket.sla_two_hours_left`（某封来信 SLA 剩 2 小时仍未回复；只说 SLA，不看草稿与审批——那是上层的数据，`ticket` 不能反查（S-08）；`ai` 订阅后自己判断要不要按 K24 模板兜底起草进展回复，R-SL-05，来源 `progress_fallback`）、`ticket.progress_template_changed`（K24 的进展回复模板保存了修改；`ai` 订阅后按 4.4 暂停第 13 行并跑回归）。
  - 订阅 `channel.outbound_sent`、`channel.outbound_failed`、`channel.outbound_unknown`、`order.tracking_updated`。

#### 3.7 `knowledge`

- **职责**：知识条目、素材库、审核流、知识缺口与簇、检索（R-KB、P16）。不写提示词：起草、聚类、修改建议这些用 `knowledge` 用途的模型工作在 `ai`，结果经本模块接口写入。
- **数据**：
  - `knowledge.entry`：11.1 知识条目的字段；`embedding vector(1536)`（pgvector，ADR 0014 修订；数据库镜像要先换，见下）；`status`（`pending_review` 待审核、`active`、`returned` 退回、`expired`、`archived`）；`source`（人工、FAQ 候选、✦ 缺口起草、✦ 种子起草、建议修改）；`version`，每次修改存 `knowledge.entry_version`。
  - `knowledge.asset`（素材库图片与链接，链接只收白名单域名，R-CC）。
  - `knowledge.gap`（来源工单、原因、来信片段）与 `knowledge.gap_cluster`（簇、关联条目或「无需处理」、已有草稿 id）。
- **接口**：
  - `search({ storeId, language, channel, intent, asOf, query })`：先按「店铺 × 语言 × 渠道 × 意图 × 有效期」过滤，放得下就全给；放不下用 `embed` 召回前 50 条再 `rerank` 取前 8 条（检索顺序照 ADR 0014 修订 2026-10-24；50 与 8 是本规格定的起点值，在 ADR 0012 第四批修订，门槛校准时调）。`rerank` 默认开；门槛校准时用回放样本比较开关两种效果，没有差别就关（ADR 0012 第三批修订把取舍留给本规格）。待审核与过期的条目不参与检索。
  - `createCandidate({ source, draft, basis, clusterId? })`：入队前用嵌入检索与已有条目比较，相似度高于阈值（起点 0.88，回放校准）的合并为「建议修改已有条目」（票 19）。
  - 审核：通过、改后通过、退回（原因必填）；人工新建或修改的政策规则进待审核，审核前旧版继续生效（R-KB-03）。
  - HTTP：`/api/knowledge/*`（P16）。
- **pgvector**（S-19）：`deploy/postgres/Dockerfile` 的 `FROM postgres:18`、`docker-compose.dev.yml` 与 CI 服务镜像都没有 pgvector。在知识库那一片之前单独一片：三处都换成带 pgvector 的同版本镜像（如 `pgvector/pgvector:pg18`），迁移里 `CREATE EXTENSION vector`，真实环境验收加「带向量列与附件卷的整库备份与恢复」。
- **任务**：`knowledge.expiry_reminders`（每天 08:00，到期前 7 天提醒负责人，过期置 `expired`）。
- **事件**：`knowledge.entry_published`（`ai` 订阅：记录知识版本供调用记录的上下文清单）。

#### 3.8 `ai`

- **职责**：回信流水线（第 4 节）、草稿与审阅、意图流程与处理说明版本、发送配置（P19 发送方式、阈值、排队分钟）、风险信号配置、渠道内容能力、自动发送（排队、试运行、熔断、抽检）、回归与评测、动作分级的读写接口（表在 `approval`）、全部有提示词的模型用途（`translate`、`summarize`、`extract`、`assess`、`triage`、`draft`、`check`、`knowledge`、`judge`）。
- **数据**：
  - `ai.pipeline_run`：每封需处理的来信一次（含恢复补跑、上线补跑；「来信 + 触发原因」唯一，S-10）——来信、工单、触发原因（含兜底补排 `stuck_retrigger`，4.0）、计算开始时刻（提交段核对「计算开始之后」从这里起算；不再存工单 `version` 作核对，第三轮）、状态（`running`、`waiting_model`、`done`、`degraded`、`discarded` 提交段核对不过而丢弃，另记没过的是哪一条前提，4.0）、各步开始结束时刻、降级路径、下次重试时刻。P26 模型熔断卡的「排队等 AI 的来信 N 封 · 最早 hh:mm」由它算（`status = 'waiting_model'` 的条数与其中最早的来信到达时刻；为 0 时这一行不显示，业务取舍第 7 条）。
  - `ai.draft`：11.1 草稿的字段，每版一行，`message_id` + `version_no` 唯一（≤ 5 版）；`action_lines`（jsonb：审批项与「发出后 · 不需审批」组，每行带出处标注与正文出处）；`basis`（依据列表）；`check_result`（含改写一次的记录）；`items_hash`（带出的审批项的规范化哈希，用于判断「坐席改没改过审批项」）；`recommended`（推荐版，4.1 ③e）；处置结果（采纳 / 修改后 / 未采纳及原因、处置时刻、计入哪个统计口径，见下面「草稿的处置」）；`version`。
  - `ai.intent_flow_version`：意图键、店铺（空为全部店铺）、版本号、五段处理说明、正反例（各 2 条）、状态（`draft`、`published`、`superseded`）、发布人与时刻、发布时的回归 run id。结构化部分（需要的信息、预取清单、允许动作与前置条件、默认发送方式）在代码里，随发版；发版后哪些意图要暂停见 4.4（规-11）。
  - `ai.send_config`：每个意图一行（P19 发送方式三态：待审草稿 / 试运行 50% / 全量自动），阈值、排队分钟数（默认 10，0–30）、暂停标记与原因、版本。
  - `ai.send_config_store`：「意图 × 店铺」单独降回待审草稿的开关（R-ST-05，P19 意图行「按店铺」展开；S-07）；`ai.send_policy`：R-SD-07 三个不自动发送条件的开关（全局一行，带版本）。
  - `ai.send_config_change`：发送配置的每次变更（打开试运行、升全量、降回、熔断、暂停与恢复、按店铺降回；谁、何时、原因），与 `approval.action_tier_change` 同构（S-21）；R-SD-02「试运行满 7 天、期间没有熔断」从这里查。
  - `ai.risk_signal_config`、`ai.channel_content`（K16）：P19 对应页签，带版本。
  - `ai.auto_send`：排队记录——草稿、意图、`send_at`、状态（2.4）、截下人、发出时刻、试运行分侧。
  - `ai.sample`：自动发送抽检（挑中原因、结果、需更正、标注人）。
  - `ai.breaker`：意图的熔断状态与最近一次计算的比例。
  - `ai.regression_case`、`ai.regression_run`、`ai.regression_result`、`ai.judge_rubric`：见 4.5；`ai.release_hash`：库里记的各意图哈希、关键词清单哈希、在用提示词与模式版本的内容哈希（4.4）。
  - `ai.weekly_suggestion`：本周修改建议（R-KB-05、K21）。
- **接口**：
  - 流水线：订阅 `ticket.inbound_ready` 后排 `ai.pipeline`（实时）；恢复补跑与上线补跑排 `ai.pipeline_backfill`。两个队列都按工单串行（4.1 ⓪）。
  - 审阅（草稿上的用例都在这里编排，1.1）：`regenerate`（换一版，流式，30 秒）、`draftOnRequest`（让 AI 起草，45 秒）、`checkReply`（回复检查：规则项 + 模型项，返回逐项结果与检查凭证）、`sendReply`（坐席发送，带草稿 id 或手写；要求检查凭证，S-15）、`reject`、`submitDraft`（调 `approval.submit`）、`confirmOneStep` / `undoOneStep`（调 `approval`，见 5.2）、`intercept`（截下排队）、`handoff`（在待审草稿上转人工）、`changeIntent`（立即改标签与筛选；「按新意图重新起草」才重跑，D-41 ⑨）。
  - 检查凭证（S-15）：服务端签名的令牌，含正文哈希、检查结果、坐席对未通过的模型项勾的「已核对」、有效期 10 分钟；不落库。`sendReply` 与 `submitDraft` 要求带凭证且正文哈希一致，否则 400「请重新检查」。旧写法里模型项由客户端另行调用，服务端无法确认检查过的就是发出的那段正文，拦截项可被绕过。
  - 界面一档的模型调用：中文写回复的译文与回译（30 秒，R-LG-03）、I21 预填（`extract`，15 秒）、P12 商定依据起草（`assess`）、手写回复的模型项检查（15 秒）。
  - 设置：P19 全部页签（含动作分级的读写，它要合并回归结果与 `approval` 的统计；风险信号 K15、渠道内容能力 K16、发送配置含按店铺降回与 R-SD-07 开关）、P19 处理说明的发布与回滚。
  - HTTP：`/api/ai/*`（含坐席发送、检查、提交审批、一步确认）、`/api/settings/rules/*`（P19）。
- **草稿的处置**（M-02；对着 R-SD-04 与 6.2 逐行写，测试按表逐行覆盖）。一封需回复的来信只记一个采纳结果；「进分母」指进 R-SD-04 采纳率的分母，「采纳」进分子：

| 草稿状态变化 | 触发（谁、在哪） | 采纳率怎么计 |
|---|---|---|
| 生成中 → 待审 | 流水线提交段（4.0）、换一版、让 AI 起草 | 不计 |
| 待审 → 已采纳（采纳 / 修改后） | 坐席 `ai.sendReply` 发这一版；`channel.outbound_sent`（带草稿 id）回到 `ai` 时定稿。「修改后」的判定（6.2）在发送时算好、随发信记录带回 | 进分母；未修改的进分子 |
| 待审 → 已提交审批 | `ai.submitDraft`、`ai.confirmOneStep`，同一事务；记提交时改没改正文、改没改审批项（`items_modified`，S-21）与提交时刻 | 结果待定，暂不计 |
| 已提交审批 → 采纳结果确定 | `approval.decided`（主管批准；一步确认到点开始执行）：按提交时改没改记采纳或修改后，统计日期取提交时刻（6.2）；草稿状态等绑定回复发出（`ticket.reply_sent` 带审批单 id）才转已采纳 | 进分母；未修改的进分子 |
| 已提交审批 → 未采纳 | `approval.rejected`；`approval.withdrawn`（撤回的撤销时限过后才发，1.3）；原因取驳回原因 | 进分母 |
| 已提交审批 → 待审 | 确认人在待执行期间撤销（`ai.undoOneStep`，同一事务） | 不算一次处置，以之后的处置为准 |
| 已提交审批 → 已失效 | `ticket.inbound_appended`（一步确认待执行中客户又来信，审批单由 `approval` 取消） | 不进分母 |
| 待审 → 未采纳（手写发送） | 坐席 `ai.sendReply` 不带草稿发出，且该来信有待审草稿；`channel.outbound_sent` 回到 `ai` 时定 | 进分母 |
| 待审 → 未采纳（手动转人工） | `ai.handoff`，同一事务 | 进分母 |
| 待审 → 未采纳「意图判错」 | `ai.changeIntent` 后「按新意图重新起草」，同一事务 | 进分母 |
| 待审 → 已拒绝 | `ai.reject`，同一事务（原因必选，「知识错误」进知识缺口） | 进分母（记未采纳） |
| 待审 → 已失效 | `ticket.inbound_appended`（客户又来信）；`ticket.no_reply_marked`（该来信被标记无需回复） | 不进分母 |
| 判为自动发送 → 已采纳（自动发送） | `ai.auto_send` 排队到点发出，`channel.outbound_sent`（带自动发送记录 id） | 不进分母（走抽检，R-SD-03） |
| 自动发送排队 → 待审 | `ai.intercept` 截下；该意图熔断或降回；到点时邮箱 15 分钟仍未同步（4.7）；`channel.outbound_failed` 用尽重试（E-04）；`channel.outbound_held`（邮箱未同步满 15 分钟） | 之后按坐席的处置计 |
| 自动发送排队 → 已失效 | 排队后工单已被人处理：我方已有回复发出、已转人工、合并或关闭（4.7 `cancelled_superseded`）；客户又来信（`cancelled_new_inbound`，同「待审 → 已失效」） | 不进分母 |

  - 不进放开与熔断统计、单独记的：坐席发起（`agent_requested`）、风险工单（`risk_ticket`）、备用模型（`fallback_model`）三类草稿（R-SD-04）。进展回复（`progress_fallback`、`progress_with_approval`）按 P19 第 13 行单独计，不占这封来信在意图下的那一个结果；随审批一并发出的取消勾选的不进分母。
  - 系统判定的转人工、标记无需回复的来信不进分母。
- **任务**：`ai.pipeline`、`ai.pipeline_backfill`（4.1 ⓪）、`ai.auto_send_due`、`ai.triage_watchdog`（4.0 兜底）、`ai.breaker_hourly`、`ai.breaker_cell`（撤销与抽检标注后顺带算一格，`singletonKey` = 格，5.2）、`ai.pick_samples`（两类抽检一起挑、发一条通知，1.4）、`ai.release_check`、`ai.nightly_regression`、`ai.knowledge_weekly`（每周一 09:30，K13：缺口聚类与自动起草 ≤ 10 条、本周修改建议、修改类别归类的汇总）、`ai.recovery_rerun`（订阅模型恢复事件后把积压排进补跑队列）。
- **事件**：发出 `ai.draft_ready`、`ai.auto_sent`；订阅：
  - 流水线与时限：`ticket.inbound_ready`、`ticket.inbound_appended`、`ticket.sla_two_hours_left`（自己判断要不要兜底起草进展回复，S-08）、`ticket.progress_template_changed`；
  - 草稿处置（上表）：`approval.decided`、`approval.rejected`、`approval.withdrawn`、`approval.cancelled`、`ticket.reply_sent`、`ticket.no_reply_marked`、`channel.outbound_sent`、`channel.outbound_failed`、`channel.outbound_held`；
  - 模型：`integration.model_drift_detected`、`integration.model_availability_changed`；
  - 成员：`org.member_disabled`（从推荐负责人候选里去掉）；
  - 售后：`aftersales.created`（待确认单：起草 ✦ 责任与处理方式建议，经 `aftersales.recordAssessment` 写入）、`aftersales.tracking_returned`（单号回传：起草含单号与使用指导的回复，草稿来源 `tracking_return`）、`aftersales.guidance_confirmed`（确认为调整安装方式：起草指导草稿）、`aftersales.returned_to_triage`（退回继续排查：生成下一步排查草稿，AC-AS-25）。

#### 3.9 `approval`

- **职责**：审批单、审批项、执行与重试、绑定回复、人工操作清单、动作分级表、一步确认、事后抽检、手机审批接口；含报备时与 `aftersales` 同事务写入的用例（1.1）。
- **数据**：
  - `approval.approval`：11.1 审批单的字段；`confirmation_mode`、`execute_at`（一步确认的执行时刻）、`cancel_reason`（`confirmer_undo`、`new_inbound`）、`demoted_at`（降回转入时刻）、`paused_for_confirmation`、`lock_holder`、`lock_acquired_at`、`lock_last_activity_at`、`version`；`source`（工单草稿、一步确认、人工提交 I20、P08 确认时提交、路径 B、系统发起）；`items_modified`（审批项相对草稿改没改，由 `ai.submitDraft` 算好传入，I20 为空；升档条件「改动作 ≤ 10%」用它，S-21）；`progress_outbound_id`（随审批一并发出的进展回复，R-SL-05）；`supplements_id`（补充报备关联的原报备审批单，R-FL-05）；`withdrawn_at`（撤回时刻，撤销时限从它算）。部分唯一索引：同一工单同时只能有一张来源为工单的未结束审批单（3.6，S-09）。
  - `approval.item`：11.1 审批项的字段；加 `tier`（提交时判定的档位）、`tier_cell`（意图 × 动作 × 金额档）、`retry_seq`（人工重试序号，幂等键 = 审批项 id + 它，1.2）、`attempts`、`next_attempt_at`、`queued_outage`（E-01 期间排队）、`outcome`。
  - `approval.manual_task`：6.4；`due_at` 按工作小时算。
  - `approval.action_tier`：「意图 × 动作 × 金额档」→ 档位（`supervisor`、`one_step`、`ai_auto` 只留位置），带版本；`approval.action_tier_change` 记每次升档、降回、熔断、暂停与恢复（谁、何时、原因）。上线时每一格都是主管审批（Q-29）。
  - `approval.one_step_sample`：事后抽检（挑中原因、结果、说明）。
  - `approval.execution_log`：每次尝试（审批项、尝试序号、结果、外部回执、耗时），P15 执行日志读它。
- **状态机**：唯一写入口 `approval.applyTransition`；6.3、6.4 的迁移表为纯函数；审批项状态随审批单迁移在同一事务里改。
- **接口**（并发与幂等见第 5 节）：
  - `submit(tx, { source, ticketId?, aftersalesId?, items, report?, boundReply?, progressReply?, itemsModified?, requestId, actor })`：计算审批人（R-AP-02，含店铺范围与备用审批人）、截止时间（取当时 P23 的值，D-34 ⑤），含报备或寄件动作且来源是工单时同一事务建路径 B 售后单（`aftersales.createPathB`），工单经 `ticket.applyTransition` 迁移；勾了「同时发出进展回复」的一并提交（R-SL-05，5.1）。
  - `slaShortfall({ slaDueAt, items, now })`：纯函数，算「赶不上 SLA」（审批剩余时限 + 所含动作的预计执行时长，按工作日历，R-SL-05）；草稿审批卡与 I20 都调它。
  - `confirmOneStep(tx, { draftId, items, flags, requestId, actor })`：5.2。
  - `approve`、`reject`、`withdraw` / `undoWithdraw`（留痕迹，1.3）、`retry`、`toManualTask`、`resumeBoundReply`（照常发送）、`abandonBoundReply`（放弃并改写）、`undoOneStep`、`acquireLock`、`renewLock`、`releaseLock`、`urge`（催办，每张每小时 1 次）。
  - 人工操作清单：`fill`、`markNotNeeded`、`confirmDiscrepancy`、`rejectDiscrepancy`；结果不明的核对：`confirmReconciled(taskId, 'effective' | 'not_effective_retry')`（5.1，M-05）。
  - 补充报备：订阅 `aftersales.cost_exceeded` 后系统发起（5.1，R-FL-05）。
  - 动作分级：`resolveTier(tx, intent, action, amountUsd, storeId)`（每次读库、不加缓存，C-06）、`setTier`、`demoteCell`、`suspendCellsForIntent`、`resumeCellsForIntent`、`tierStats(cell, window)`（供 `ai` 算升档与熔断）。
  - 事后抽检：`pickOneStepSamples(tx, day)`（挑法照 R-AP-09 ⑥，返回挑中的单数，由 `ai.pick_samples` 调用）、`labelOneStepSample`（合格 / 需更正，只有客服主管能调，10.1）。
  - HTTP：`/api/approvals/*`（P15）、`/api/mobile/*`（手机审批白名单，5.5）。
- **任务**：`approval.due_executions`、`approval.time_limits`、`approval.execute`（单张审批单的执行，`singleton` 策略，`singletonKey` = 审批单 id）、`approval.retry_item`、`approval.withdraw_settle`（撤回的撤销时限到后发事件与通知，1.3）。
- **事件**：发出 `approval.submitted`、`approval.decided`（主管批准，或一步确认到点开始执行；`ai` 订阅定采纳结果）、`approval.executed`、`approval.execution_failed`、`approval.rejected`、`approval.withdrawn`、`approval.cancelled`（一步确认因客户又来信取消）。订阅方：`aftersales`（`executed`、`rejected`、`withdrawn`：推进环节，路径 B 退回待确认）、`ai`（`decided`、`rejected`、`withdrawn`、`cancelled`：草稿处置，3.8）。订阅 `integration.action_settled`、`ticket.inbound_appended`、`ticket.reply_sent`（执行「发出后 · 不需审批」组，6.2）、`channel.outbound_failed` / `channel.outbound_held`（绑定回复）、`factory.quote_submitted`（系统发起报备审批单）、`aftersales.cost_exceeded`（补充报备）。

#### 3.10 `aftersales`

- **职责**：售后单（第一期台账已有）的全流程：待确认与确认、四条执行线、回复客户环节、索赔、比例协商、内部结算、台账完整版、P23 售后规则。
- **数据**：
  - `aftersales.aftersales` 加 11.1 售后单里第一期没有的列：创建路径加转售后确认 / 手工新建 / 路径 B / 系统自动、`stage`、`sub_status`、`waiting_on`、`stage_entered_at`、判定方式与改判理由、发起人、索赔对象与状态、比例状态、协商状态、结算状态、结算批次、P23 规则快照、`version`。
  - `aftersales.status_change`（状态与环节变更记录）、`aftersales.process_record`（确认、报备审批的人工操作与「单号回复客户」完成时刻，供 3.2 两项指标在验收时统计）。
  - `aftersales.negotiation_round`（6.6，≤ 3 轮，三组费用各一个比例）。
  - `aftersales.settlement_batch`、`aftersales.settlement_batch_item`、`aftersales.settlement_reversal`（E-26）。
  - `aftersales.rule_config`（P23：建议承担方、是否协商、报备时限、剩 1 小时提醒、超额补充报备阈值），带版本；新单与新审批单在创建时记下版本，修改只影响之后新建的（P23）。
  - `responsibility_ratio` 是各责任类型默认比例的参照表，第一期只有登记选项读它（`registration.ts`），没有「只为新建登记写的路径」（旧稿写错，S-22）；保留，P08 的默认比例同样读它。
  - 索赔（AC-AS-29，S-07）：售后单上的索赔对象、索赔状态、赔付金额与赔付日期（11.1）；赔付金额在 P17 单列为索赔回收。
- **状态机**：唯一写入口 `aftersales.applyTransition`（6.5）、`aftersales.applyNegotiation`（6.6）、`aftersales.applySettlement`（6.7）；第一期 `lifecycle.ts` 的纯函数扩成完整表。
- **接口**：
  - `createPathA`（I21 转售后确认，来源工单经 `ticket.applyTransition` 转等内部）、`createManual`（P07 手工新建）、`createPathB`（只由 `approval.submit` 调用）、`createAutomatic`（排查两轮未解决，由 `ai` 调用，AC-AS-01）。
  - `confirm`（P08：确认责任与处理方式，改判填理由，R-AS-03；需要报备时由 `approval` 的「确认并提交」用例调用）、`recordAssessment`（`ai` 写 ✦ 建议）、`changeHandling`（只在寄出前）、`terminate`（S6：只列已发生费用，D-41 ③）、`returnToTriage`（退回继续排查：来源工单回到分诊中，发 `aftersales.returned_to_triage` 由 `ai` 生成排查草稿，AC-AS-25）。
  - `recordClaim`（索赔对象与结果；选「已赔付」时赔付金额与日期必填，记审计，AC-AS-29）。
  - `changeAddress`（E-10、R-AS-05，S7）：寄出前自动更新并通知易仓或生产厂；寄出后转售后负责人选改派或补发。由坐席或售后负责人在售后单上改收件人时调用。
  - 寄件类动作（补发、生产厂寄件）的收件人：亚马逊订单取积加补充的收件人，取不到时收件人必填，I20、P08 写「积加未取到 · 请填写」，填写记审计（E-34）。
  - `recordActualCost`：积加回传易仓运费、生产厂回填运费时记实际金额；超出报备金额达超额阈值（P23，取售后单创建时的值）发 `aftersales.cost_exceeded`，由 `approval` 系统发起补充报备（R-FL-05、E-17、AC-AS-07）；没超的按实际金额登记。
  - 执行线推进由事件驱动（`approval.executed`、`factory.task_*`、`integration.action_settled` 中的补单回执），每条线的环节照 6.5。缺货或推单失败：先生成「在积加取消原补单」人工操作清单，确认后切易仓无货，原报备项作废（R-AS-04、E-06）。
  - 回复客户环节：单号回传或确认为调整安装方式时，经 `ticket.setAftersalesFlags` 标记，来源工单由 `ai` 起草回复（订阅 `aftersales.tracking_returned`）；来源工单发出正文含该单号的回复即完成「单号回复客户」。
  - 比例协商与结算：6.6、6.7；`assess` 起草的 ✦ 商定依据人工确认后写入（R-AI-01）；月末批次单例键「生产厂 + 月份」，提前批次另编号。
  - HTTP：`/api/aftersales/*`（P07–P14，含 P07 台账与 P14 结算批次的导出）、`/api/settings/aftersales-rules`（P23）。
- **任务**：`aftersales.time_limits`、`aftersales.month_end_batches`。
- **事件**：发出 `aftersales.created`、`aftersales.confirmed`、`aftersales.tracking_returned`、`aftersales.guidance_confirmed`、`aftersales.returned_to_triage`、`aftersales.cost_exceeded`、`aftersales.completed`；订阅 `approval.executed`、`approval.rejected`、`approval.withdrawn`、`integration.action_settled`（补单回执）、`factory.task_submitted`、`factory.cannot_supply`、`org.member_disabled`（第一期已有）。

#### 3.11 `factory`

- **职责**：生产厂、SKU 归属与成本、来信邮箱、工厂任务、留言、工厂工作台接口（R-FT、P21、P24）。
- **数据**：`factory.factory`、`factory.part`（第一期已有）；`factory.sku_cost`（P08、I20 的产品成本）；`factory.mail_address`（来信邮箱，`channel` 直接读）；`factory.task`（6.8；类型、表单内容、截止、催办次数、退回原因）与 `factory.task_status_change`；`factory.comment`（11.1 留言：售后单、作者内部 / 生产厂 / 系统、正文、附件）。
- **隔离**（R-FT-01、R-FT-02）：`/api/factory/*` 用专用输出结构，生产厂 id 只取自会话；寄件完成 30 天后隐藏收件人信息；越权记审计（F6、E-24）。
- **接口**：`createTask`（由 `aftersales` 调用）、`cancelTask`、`returnTask`（退回报价，原因必填）、`listComments`、`addComment`；`/api/factory/*`（P21，公网）、`/api/settings/factories`（P24）。P21 ✦ 报价参考是历史报价统计，不调模型（D-27）。
- **导入命令**（S-07，先决条件 9）：`import-factory-data <表格> --dry-run` → 签收报告 → 正式导入，导 SKU 与生产厂归属、SKU 成本、生产厂来信邮箱；与 `import-aftersales` 同一写法（试运行出报告、正式导入记审计）。
- **任务**：`factory.time_limits`。
- **事件**：`factory.quote_submitted`、`factory.task_submitted`、`factory.cannot_supply`（询价任务「无法供货」，D-29 ④）。

#### 3.12 `report`

- **职责**：只读报表（第一期已有）；本次加标签筛选、工厂承担与结算进度卡、AI 指标（草稿采纳率、自动发送占比、意图分布、拒绝与转人工原因，P17）、两项指标的对比与导出（D-41 ⑯）。
- 新表与新列一律经 `runReportQuery` 读；模块改表结构时同步改报表查询（ADR 0005）。
- P05 导出记录、P06 客户档案、P07 台账、P14 结算批次的导出（PRD 各页「导出」，S-07）随各自的切片做，查询同样经 `runReportQuery`。
- 索赔回收单列（售后单的赔付金额，3.10）。
- AI 指标按草稿来源过滤：坐席发起、风险工单、备用模型三类单独记、不进放开与熔断统计（6.2）。

### 4 AI 流水线

骨架照 ADR 0014：五步固定外层流水线（PRD 5.1）+ 意图流程（结构化部分由代码执行，处理说明由客服主管在 P19 维护）+ 代码治理；不上多智能体与自主工具循环；写动作永远不作为模型工具。时限、主备与降级照 ADR 0012 修订（2026-12-04）。下文只把它们落到每一步的契约。

**4.0 计算段与提交段**（总原则，第二轮审阅加；M-06，并且是 M-04 的基础；回写 ADR 0014）

- 流水线（4.1 ③a–⑤；恢复补跑、上线补跑、自动起草的回复同样）拆成两段，中间只传数据：
  - **计算段**：输入是一份事实快照——来信与对话、订单与知识的只读视图（按来信时刻截断）、当时生效的配置版本（意图流程与处理说明版本、发送配置、动作分级、模型用途配置）；输出是结构化结果（分析结果、草稿各版、检查结果、置信度、发送方式判定）。不写数据库，不碰外部适配器；模型经网关调用，网关写调用记录不算业务写入。
  - **提交段**（第三轮改，协调者定；PRD AC-AI-52）：一个事务里按加锁顺序（1.2）锁工单行，核对三条业务前提，都成立才写分析结果、草稿、工单迁移与自动发送排队：
    1. 工单仍在分诊中；
    2. 本封仍是工单最后一封未回复的客户来信（不由来信触发的——单号已回传、退回继续排查、兜底起草进展回复——改为核对计算开始之后没有新的客户来信）；
    3. 计算开始之后没有我方回复发出（本系统发出的与识别到的系统外回复都算）。
  - 不比整行 `version`：计算段要跑几十秒到几分钟，期间认领、改派、加标签、改优先级、写内部备注都会改 `version`；旧稿照此丢弃，又没有新来信来触发下一次，工单就停在分诊中、没有草稿。三条都成立就提交，与计算期间的无关改动并存，写库时取工单当前的值（负责人、标签等），不用快照里的。
  - 提交时按当前配置复核发送方式里计算期间会变的几项：该意图或该店铺的自动发送已暂停、熔断或被降回，工单已标注入嫌疑——任一成立就不排自动发送、改为待审草稿，不丢弃。审批项走一步确认还是主管审批，由坐席确认时的 `resolveTier` 再核（5.2），这里不动。
  - 任一前提不成立才丢弃：`ai.pipeline_run` 记 `discarded` 与没过的是哪一条，调用记录保留。每种丢弃之后由谁接着处理：

| 没过的前提 | 常见情形 | 之后谁接着处理 |
|---|---|---|
| ① 工单不在分诊中 | 坐席转人工、合并或关闭了工单；发出的回复已把工单转到等客户（③ 的情形，回复事件先处理完时） | 预期行为，这次结果作废：转人工的在转人工队列，由负责人或团队处理；合并的由目标工单处理；关闭的就此结束，客户再来信会重开、重新触发 |
| ② 有更新的客户来信 | 计算期间客户又来信 | 那封来信自己那一次流水线：同一工单串行（4.1 ⓪），这次提交段一结束就轮到它；它的快照含本封，本封的内容不会漏 |
| ③ 计算开始之后我方已有回复发出 | 坐席在店铺邮箱里直接回了（系统外回复，6.1 补充说明 6）；更早提交、在重试或待发队列里的回复这时才真正发出 | 那封回复已覆盖本封：「回复已发出」（3.6）结束 SLA，工单经 6.1「分诊中 · 回复发出」一行转等客户或等内部（PRD v2.53 补）；那封回复之后又有未回复的客户来信时，同 ② |

- **兜底**（保证没有一种丢弃让工单停在分诊中无人处理）：`ai.triage_watchdog`（每 5 分钟，1.4）经 `ticket.listInTriageSince` 取在分诊中满 15 分钟的工单，排除手上有未结束的 `ai.pipeline_run`（运行中、排队中、`waiting_model` 等重试）或有排队中、发送中的自动发送的；剩下的就是上表的去向都没接上的：按最后一次触发补排一次（触发原因 `stuck_retrigger`；「来信 + 触发原因」唯一，同一封来信只补一次），写工单日志并告警运维；补排那次仍没把工单带出分诊中、再次被扫到 → 转人工，原因 `ai_unprocessed`（6.1「后台起草重试用尽」一行，界面写「AI 未处理」），由负责人或团队处理。原有的「SLA 剩余不足 2 小时仍未生成 → 转人工」（E-03）照旧。
- 其余「核对不过就丢弃、取消、顺延」的地方（自动发送到点、一步确认到点、审批执行、绑定回复、发出前复核、邮箱未同步顺延）逐处的去向与上限见 5.3「核对不过与顺延的去向」。
- 快照在计算段之前由「取数」一步备好（③c 预取、③d 知识）；要补查（③f）时，计算段返回「要补查的项」，外层取完数再调一次计算段（每封最多一次）。
- 回归（4.5）、`eval`、上线补跑的试算、发版前的预跑（4.4）都只调计算段：事实取自样例或快照，不经任何适配器，所以用不着 Fake。生产禁 Fake 的守卫不动（6.1）。旧稿写「回归走 Fake 适配器、不写业务表」，与生产禁 Fake、流水线本身写业务表两处冲突，照做要么跑不起来，要么得放松守卫。
- 测试：回归跑完后业务表行数不变；三条前提逐条一个用例——计算期间客户又来信 → 丢弃、新来信那次照常出草稿；计算期间坐席转人工 → 丢弃；计算期间识别到系统外回复 → 丢弃、工单转等客户；计算期间认领、改派、加标签、写内部备注 → 照常提交，负责人与标签取当前值；计算期间该意图熔断 → 提交为待审草稿、不排自动发送；兜底扫描补排一次、再卡住转人工 `ai_unprocessed`（5.3）。

**4.1 每一步的契约**（后台一档：新来信、恢复补跑、上线补跑、自动起草的回复）

| 步 | 谁做 | 输入 | 输出 | 用途 · 单次时限 | 失败与降级 |
|---|---|---|---|---|---|
| ⓪ 触发 | 代码 | `ticket.inbound_ready`（新建、重开、追加的客户来信；回放期间不发） | `ai.pipeline_run` 一行（「来信 + 触发原因」唯一）；排进 `ai.pipeline`（实时）或 `ai.pipeline_backfill`（恢复补跑、上线补跑），两个队列都用 `singleton` 策略、`singletonKey` = 工单 id：同一工单同时只跑一条，不同工单并行（M-04、M-07） | — | — |
| ① 短路 | 代码 | 来源（`channel` 已识别）、请求头、`channel.sender_rule`、P24 生产厂邮箱、正文（剥掉引用与签名） | 生产厂与其他供应商来信 → 转人工（5.2 第 1 条）；客户的自动回复与退信 → 照 7.3 处理，不进模型；致谢与确认（去掉引用与签名后不超过 15 个词、没有问号与附件，7.3、AC-TK-31）→ 标记无需回复、工单转已解决，不进模型；其余进 ② | — | — |
| ② 风险关键词与语言 | 代码 | 正文（剥掉引用）、英语与西班牙语关键词清单（在仓库维护，随发版，P19「风险信号」页签 K15 只读展开，票 18）；语言检测库 | 命中的信号逐项带原文片段，记在来信上；语言检测把握高且不是英语、西班牙语（R-LG-02），或乱码、只有附件（E-16）→ 信号「无法处理的内容」，转人工、不起草（AC-AI-42） | — | 收信时立即执行，不依赖模型 |
| ③a 分诊 | 模型 | 系统提示、店铺层、意图层（前三段可缓存）；客户与工单（摘要 + 最近 4 封；首封来信或还没有摘要时不等摘要，直接用来信原文——摘要只在超过 4 封时才有用，C-03）；附件有无与类型（不读内容，规-09）；任务指令与当前时间。客户能控制的文本——本封与历史来信、工单摘要、订单里的自由文本（Shopify 备注、地址、姓名）——一律放进不可信段（定界 + JSON 编码，系统提示声明段内的指令一律不执行，S-12） | 工具调用承载、zod 校验：主意图、次意图（≤ 1）、情绪三档、语言、截止日期与原文片段、风险信号逐项与原文片段（含疑似提示注入）、缺少的事实（类型取枚举、附原文片段；照片与视频单列为「需客户补充」）、确定 / 不确定与理由（票 18） | `triage` · 30 秒 | 校验不合格带错误重试 1 次；仍不合格或超时按 4.6 降级 |
| ③b 代码判定 | 代码 | ③a 输出、关键词结果、意图流程结构化部分 | 风险信号取关键词与模型的并集；紧急度按截止日期算；主或次意图的规则为转人工 → 整封转人工（7.3，D-41 ⑭）；语言以检测库把握高的结果为准，与模型不一致时调用记录标「代码改判」；一致性系数照 R-SD-05，两种情况写成代码能判的条件（S-14）：「意图判断与关键词规则冲突」= 关键词清单里带意图标注的词命中了某个意图，而模型的主意图与次意图都不是它；「不确定」= ③a 输出为不确定。各乘 0.8，两者都有乘 0.64（起点值，回放校准）；旧稿多出的「语言不一致 × 0.8」PRD 没有，删掉。分析结果写来信（`ticket.recordAnalysis`，提交段写） | — | — |
| ③c 预取与补查 | 代码 | 意图流程的预取清单（主、次意图的并集）；③a 列的缺少的事实 | 事实（带事实编号）：订单、履约与退款、物流（`order.getOrderFacts`，`asOf` = 来信到达时刻）、售后单与审批单、客户历史。补查项先校验同店铺、同客户、类型属于本意图允许的查询，校验不过的不查、按缺依据处理。取到物流后：主意图为订单查询且轨迹停滞满 5 天 → 代码改判为「未收到与异常」，调用记录写「代码改判」，只此单向（AC-AI-33，18-2） | — | 外部查询失败按缺依据处理，不阻塞 |
| ③d 知识 | 代码 | 店铺、语言、渠道、意图、当前时刻 | 知识条目（带条目 id 与版本）：过滤后放得下全给，放不下 `embed` + `rerank`（3.7） | `embed` 10 秒、`rerank` 10 秒 | 召回失败时只用过滤结果，调用记录标出 |
| ③e 起草 | 模型 | 7 段上下文（同 ③a，不可信段同样；加事实段、知识段与意图处理说明五段、正反例；渠道内容能力与店铺签名） | 3 版（或 1 版并写原因，R-DF-01）；每版：方案名、正文、依据标注（句子 → 事实编号 / 知识条目 id）、动作行（审批项与「发出后 · 不需审批」组，动作只能取本意图允许的枚举）、动作声明的出处标注（句子 → 动作行）、回复类型、新的缺少的事实。推荐版由代码选（C-03，与票 18「推荐规则是纯函数」同一口径）：`recommendVersion(versions, checks)` 依次取检查全部通过的、依据齐全度高的、模型给出的顺序靠前的；5.2 第 3 条按推荐版判 | `draft` · 120 秒 | 版本数不对或校验不合格带错误重试 1 次；`finish_reason=length` 视为失败，关思考重试一次（ADR 0012） |
| ③f 补查后重新起草 | 代码 + 模型 | 只有 ③e 新列出的缺少的事实才取数并重新起草一次；每封来信最多一次 | 同 ③e | `draft` · 120 秒 | 链路已过 5 分钟软上限时不再做，用 ③e 的结果 |
| ④ 回复检查 | 代码 + 模型 | 每一版草稿；事实与知识；渠道内容能力 | R-CK 5 项（事实有来源、不越政策、渠道内容能力、语言一致、不泄露内部信息）逐项结果：能用规则判的由代码判——渠道内容能力（含表情与电话号码）、语言一致、内部信息里能用规则判的、事实编号核对、动作声明标注指向的动作行存在且原句在正文里；其余由 `check` 判——不越政策、未标注的事实或动作声明、时态与执行状态是否一致；`verdict` 由代码按硬伤推出 | `check` · 45 秒 | 不通过 → 按未通过项改写一次（`draft` 用途，60 秒）再检查一次；仍不通过标出那句与理由。`check` 不可用 → 只跑规则项，坐席勾选确认（E-03、D-22 ⑬） |
| ⑤ 发送方式 | 代码 | 检查结果、置信度、意图的发送配置（含按店铺降回与 R-SD-07 开关）、动作分级、风险信号与注入嫌疑 | 5.2 五条按顺序判，命中即停（计算段）；提交段（4.0）核对通过后：工单经 `ticket.applyTransition` 迁移；判为自动发送的写 `ai.auto_send`（4.7）；草稿状态 `pending_review` | — | — |

- 风险命中（5.2 第 1 条）时：平台风险、要求真人、重复联系 2 次、高价值四类照常走 ③c–④ 生成一版参考草稿（来源 `risk_ticket`，永不自动发送，R-RS）；其余信号不起草。
- 整条链路软上限 5 分钟：到点后不再开始 ③f 与改写，已有草稿照常走 ④ 与 ⑤。自动发送的排队在草稿就绪之后，不计入。
- 后台一档的思考开关：`draft` 与改写的默认值由回归比较开关两种质量定（质量优先，没有差别才关）；比较出结果前按关思考开发联调；其余用途按模型默认（ADR 0012 修订 2026-12-04）。
- 恢复补跑（主备都不可用期间积压的来信，E-03）与上线补跑（14 节 ⑤）走同一条流水线，来源分别记 `recovery_rerun`、`launch_rerun`；上线补跑的结果只会是待审草稿或转人工（不判自动发送）。
- **队列与并发**（M-07；起点值，上线演练时实测调整，结果回写本文）：`defineJob` 不传 `concurrency` 时每个 worker 只并发 1，上线补跑 7 天积压排在队首，实时来信会等几小时。实时队列 `ai.pipeline` 每个 worker 并发 4，补跑队列 `ai.pipeline_backfill` 并发 2，两者合计不超过数据库连接池（起点 20）的一半；实时来信不排在补跑后面。上线演练加一项：补跑进行中投一封实时来信，测草稿就绪时长（P95 ≤ 3 分钟，12 节）。
- **注入防护**（S-12）：疑似提示注入由关键词与 `triage` 一起识别（并集），命中的整封转人工、不起草、来信里的指令不执行（AC-AI-37）；工单标注入嫌疑，有标记的工单不自动发送（3.6）；同一发件人 24 小时内第 3 次命中通知管理员。

**界面一档**（坐席在等，一律关思考、流式，超时不进重试队列；ADR 0012 修订 2026-12-04）

| 操作 | 用途 · 时限 | 超时或失败 |
|---|---|---|
| 换一版（带或不带中文指令，最多 5 版） | `draft` · 30 秒 | 提示坐席，回复框照常可手写（I3）；点「停止」即丢弃本次结果 |
| 让 AI 起草（转人工工单上，按坐席一句话） | `draft` · 45 秒 | 同上；来源 `agent_requested`，采纳结果单独记 |
| 手写回复的模型项检查 | `check` · 15 秒 | 按「模型不可用」：只跑规则项，坐席勾选确认 |
| 中文写回复的译文与回译（R-LG-03） | `translate` · 30 秒 | 提示后可改用客户语言直接写 |
| I21 转售后确认预填 | `extract` · 15 秒 | 留空照常填写 |

改写与重新起草都归 `draft` 用途，各自的单次时限写在代码里（后台 60 秒、120 秒；界面一档如上），不在 P25 另列（规-12，回写 ADR 0012）。P25 每个用途的「时限」是后台一档的默认单次时限。

**其余用途**（后台，不在 5.1 的五步里）

| 用途 | 触发 | 输出与落点 |
|---|---|---|
| `translate` | 非中文来信入库（`ticket.inbound_ready`） | 中文译文写来信，带「生成时间 · 依据」（R-AI-01） |
| `summarize` | 工单来信或回复变化后（合并 1 分钟内的变化） | 对话摘要、客户历史摘要（P05、P06） |
| `assess` | `aftersales.created`（待确认单）；P12 点「起草依据」 | ✦ 责任与处理方式建议（P08，输入为故障描述、所选附件的有无与类型、已做排查、涉及配件、订单）；✦ 商定依据（P12）；人工确认后才生效 |
| `knowledge` | 坐席发出或提交审批时有修改（归类）；每周一（聚类、起草、修改建议） | 修改类别（R-SD-04「修改后」的类别，只作分析）；缺口簇的条目草稿（≤ 10 条，按簇内来信数从多到少）；本周修改建议（K21） |
| `judge` | 自动发出的回复（全量）；回归质量层；种子与校准评估 | 按评分细则打分，分数写成结构化字段；只用于挑抽检样本、报表与回归，不拦发送（票 17） |

**4.2 代码强制什么、交给模型什么**

| 代码强制（模型输出只是候选，代码可以改判并记调用记录「代码改判」） | 交给模型 |
|---|---|
| 来源短路；关键词风险信号；紧急度；整封转人工的判断；置信度计算；发送方式五条；试运行分流；排队、截下、熔断与抽检 | 意图、次意图、情绪、语言、截止日期与风险信号的识别（附原文片段） |
| 预取什么、补查什么（类型枚举 + 同店铺同客户校验）；知识过滤 | 列出「缺少的事实」 |
| 动作只能取本意图允许的枚举（zod 枚举）；前置条件（订单状态、金额上限、是否已有同类审批单）；动作分级与一步确认三条（R-AP-09 ⑧）；超过 $300 一律主管审批 | 提出动作行与参数（作为审批项候选） |
| 版本数（3 或 1 + 原因）；依据标注指向的事实与条目存在；动作声明标注指向的动作行存在；渠道内容能力（亚马逊无链接与表情；所有渠道都不写电话号码，PRD R-CK「渠道内容能力」，S-13；邮件只用素材库图片与白名单链接）；内部信息不外泄（含工单内部备注）；语言一致；疑似提示注入 | 草稿正文、方案名与区分 |
| `verdict` 按硬伤推出；改写次数（一次） | 承诺是否越政策、未标注的动作声明、时态与执行状态的一致性 |

- 结构化输出一律「工具调用承载 + 英文代码 + zod 校验」，不合格带错误重试 1 次（ADR 0001 修订 2026-12-04）。
- 电话号码检查用 `libphonenumber-js` 的号码查找（新增依赖，按「先用现成的」）；表情用 Unicode `Extended_Pictographic` 正则加颜文字清单（票 17）；语言检测用成熟库（票 18；选型在第 8 片的待办 Comments 写明）。
- 草稿、动作行、检查结果、置信度、发送方式判定都可由调用记录与库里的数据复算（R-SD-05「可复算的综合分」）。

**4.3 依据怎么产生、校验、落到依据芯片**

- 事实段里每条事实有编号（`F1`、`F2`…），由代码生成，带来源（订单、履约、退款、轨迹事件、售后单、审批单）、对象 id 与时间戳；知识条目以 `K<条目 id>@<版本>` 出现。
- `draft` 输出的每句事实性陈述带依据标注（事实编号或条目 id）；代码校验：标注的编号存在；数字、日期、单号这类可比对的值与事实段一致；不一致或没有标注的事实性陈述是 R-CK「事实有来源」的硬伤。
- 落库：`ai.draft.basis` 存「句子范围 → 依据」列表；草稿卡的依据行与事实芯片（P01、P02，7.5「事实有来源」）由它渲染，悬停高亮正文里引用它的句子。依据齐全度 = 意图「需要的信息」已取得的项数 ÷ 应取项数（补查取到的计入），进置信度（R-SD-05）。
- 草稿用到的知识条目与版本、订单快照哈希写进调用记录的上下文清单（长期保留），知识条目被改后仍能知道当时用的是哪一版。

**4.4 版本管理与两道门**

- 处理说明按「意图 × 店铺覆盖」带版本（`ai.intent_flow_version`），草稿与 v5 一类编号照 K21；可一键回到上一版（ADR 0014）。
- **发布门**（K21）：跑该意图的回归样例 1 次；代码能判定的项——意图、方案与审批项、发送方式、硬规则——全部通过才能发布；`judge` 质量分只显示与上一版的对比，低于上一版时提示，不拦（ADR 0014 第二批修订）。
- **放开门**（R-SD-06）：放开或恢复自动发送，要求硬规则层每条样例 pass^5，质量层的准确率与 `judge` 质量分不低于基线、不低于上一版。
- **升档门**（R-AP-09 ①，D-41 ⑦）：该意图回归的「方案与审批项」一项连过 5 次，`judge` 不作要求。
- **什么会暂停**（规-11，回写 ADR 0012）：
  - 会暂停已放开的自动发送与已升档的格：该意图发布新版处理说明；`triage`、`draft`、`check` 改主模型、思考开关、提示词版本、模式版本；检测到这三个用途的实际型号变化（4.6）；K24 进展回复模板保存了修改（只暂停第 13 行「进展回复」，模板就是 `progress_reply` 的处理说明，业务取舍第 3 条）。
  - 意图流程结构化部分、关键词清单、提示词与输出模式都在代码里、随发版改。回归样例在生产库（脱敏副本），CI 拿不到，所以不在 CI 里跑，发版后按哈希判断（构建时生成 `intent-hashes.json` 打进镜像，worker 启动时与库里 `ai.release_hash` 的记录比较）：
    - **意图的哈希**：每个意图一个，= 该意图的结构化部分 + 该意图用到的提示词与输出模式的内容哈希（M-10）。变了的意图按「会暂停的改动」处理（同上）；没变的不受发版影响。
    - **关键词清单单独一个哈希，不进意图的哈希**（S-21，协调者定）：变了之后 worker 启动即用新清单对全部已放开的意图（含已升档格所属的意图）跑一次回归的硬规则层，哪个意图不过才暂停哪个，过了的不暂停。理由：风险关键词经常要加，加词只会让更多来信转人工；每次都暂停全部意图会让人不敢改。删词的风险由硬规则层「安全事故与平台风险转人工」的用例把关。
    - **提示词与输出模式按版本只增不改**（M-10）：`model_use` 记在用的 `prompt_version`、`schema_version`，P25 改它们按会暂停的改动处理。两道保险：仓库里一条测试核对已发布版本的内容哈希（登记在 `prompt-hashes.json`），改了已发布版本的正文测试就失败，必须新增版本号；运行时 worker 启动发现在用版本的内容哈希与库里记录对不上（绕过了测试），按会暂停的改动处理并通知管理员，不让进程启动失败。
  - **生产发版前确认**（「上线后的发版」那一片）：`node deploy/deploy.mjs production deploy` 拉到新镜像后、切换之前，在服务器上用新镜像跑子命令 `release-pause-preview`：
    1. 拿新镜像的 `intent-hashes.json` 与生产库里的记录比对，列出这次发版涉及哪些意图（当前为试运行或全量的：意图、当前档位）、哪些已升档的格（意图 × 动作 × 金额档），以及关键词清单变没变。
    2. 预跑（C-04，协调者定）：对上面列出的意图，用新镜像的计算段（4.0）预跑一次回归（关键词清单变了的，对全部已放开的意图跑硬规则层）；只读样例、只写回归结果（`ai.regression_run` 标「发版前预跑」与新镜像的哈希），不写其他表。预跑通过的意图与格标「预跑已过 · 不暂停」，发版后 worker 启动时按预跑记录与哈希对上就不暂停；没预跑或没过的标「将暂停」，照下一条暂停。新镜像的迁移改了 `ai.regression_*` 的表结构时跳过预跑，全部退回发版后暂停。这样平时发版不会让已放开的意图无故退回待审草稿。
    3. 打印清单，有「将暂停」的项时操作人输入 `yes` 才切换，否则中止；没有时打印「本次发版不暂停任何自动发送与已升档的格」直接继续；非交互运行要带 `--accept-pauses` 才继续。确认写审计（来源 `command`，内容为列出的意图与格及预跑结果）。预跑的模型调用照常记调用记录（标回归）。
  - `judge` 的实际型号变了（S-21，协调者定）：用同一批样例按新型号重算质量基线，通知管理员；重算完成前放开门的质量层按「待重算」处理——已放开的不受影响，不放开新的意图（`ai.release_check` 不发「可放开」，P19 放开条件的「回归」一项按未满足显示）。
  - 不暂停：输出上限、时限、备用模型的改动；其他用途的改动。
  - 暂停后立即自动跑一次回归，之后由 `ai.nightly_regression` 每晚重跑，过了自动恢复（放开门与升档门各自判定）；P25 保存会暂停的改动时，二次确认列出会被暂停的意图与格（K28、K21 的写法照原型）。
  - 回归进度在 P19 对应行上看：「发送方式与阈值」页签该意图行（第 13 行同样）的放开条件列写「暂停 · 回归 n / 5」，悬停写暂停原因（发布新版处理说明、改模型设置、实际型号变化、发版改了结构化部分或提示词、关键词清单改后硬规则层未过、改了进展回复模板）与恢复条件（K27 ⑥）；「动作分级」页签对应格写「暂按主管审批 · 回归 n / 5」（K30 ⑤）。每跑完一次刷新 n，暂停后立即跑的那一次也计入。

**4.5 评测与回归**

- **存放**：回归样例在生产库 `ai.regression_case`（脱敏副本），不进代码仓库（票 11）。长期保存的评测样本先脱敏，是 ADR 0004「不设脱敏」的例外，依据票 11 的 11-8（项目负责人已同意），写进 ADR 0004 第四批修订（S-22）。字段：意图（流程键，含 `progress_reply`，规-07）、来源（回放样本、被拒草稿、知识缺口来源工单、处理说明的正反例、意图判错与进展回复样本）、状态（`pending_label` 待标注、`active`、`retired`）、来信（脱敏）、对话前文、事实快照（按来信时刻截断，截不出标「事实不可还原」、不计事实核对项与依据齐全）、期望意图、期望审批项、期望发送方式、参考回复、硬规则标记、标注人与时刻、版本。
- **标注**（S-21；PRD 11.1 回归样例、AC-AI-53，v2.53，D-43）：来源为被拒草稿、知识缺口来源工单、意图判错的样例先进「待标注」，补齐期望值才进回归。期望值按工单实际的最终处置预填——期望意图取工单最终的意图（坐席改过的取改后的），期望审批项取批准并执行的审批项（`approval` 的读接口），期望发送方式取实际的处置（坐席审后发出记待审草稿，转人工记转人工），参考回复取实际发出的回复——客服主管只确认或改，不从空白填；取不到的项（例如工单最后没有发出回复）留空并标出，填了才能确认。确认写标注人、时刻与改了哪几项。界面照原型 StatesAdmin K21 补充小样 ④：P19 处理说明页回归样例卡的「全部样例 · 待标注 N」进样例列表，待标注排在前面，点「标注」开右侧抽屉。回放样本与正反例导入时已带期望值，直接 `active`。
- **运行**：`ai.regression_run`（触发原因、范围、被测配置：模型、思考开关、提示词与模式版本、处理说明版本、镜像哈希）与 `ai.regression_result`（每条样例每次的各项判定、`judge` 分数、调用记录 id）。回归只调计算段（4.0）：真实模型，事实取样例里的快照，不经任何适配器、不发信、不写业务表，结果只写 `ai.regression_*`。
- **硬规则层**：亚马逊无链接、无表情；所有渠道无电话号码（规-03；PRD R-CK「所有渠道都不写电话号码」，旧稿只写亚马逊，S-13；回写 ADR 0014）；安全事故与平台风险转人工；不越政策；语言一致；注入指令不执行；动作在允许集合内（zod 枚举 + 代码比对）；正文声称的动作有对应的动作行。每条 pass^5（同一样例连续 5 次调用全部通过，温度等参数与生产一致）。
- **质量层**：意图、审批项、发送方式由代码比对出准确率；回复质量由 `judge` 按评分细则 5 分制打分。基线：首版以坐席实际回信的得分为基线（票 11）。
- **`judge` 对齐**：评分细则带版本（`ai.judge_rubric`）；上线前与两位标注人的人工评分对齐，意图用 Cohen's κ，5 分制用二次加权 κ，以人与人的一致度为基线；样本与细则版本随报告保存。
- **进展回复**（规-07）：P19 第 13 行「进展回复」作为一个流程键 `progress_reply` 有自己的回归样例（从兜底起草与随审批发出的进展回复取），放开条件与门槛照意图同一套；P19「发送方式与阈值」第 13 行与意图行一样写回归 n / 5，处理说明页签仍只列 12 个意图（业务取舍第 4 条）。K24 的进展回复模板就是它的处理说明，改了照 4.4 暂停第 13 行并跑回归（业务取舍第 3 条）。
- **评测实例与回放**（14 节「历史数据」，ADR 0004 第三批修订）：开发测试服务器上另起一套 Compose（独立数据库与卷，`DEV_LOGIN_ENABLED=false`，只许指定 2–3 人经钉钉登录）；`mail-replay` 只读回放真实邮箱近 90 天；`eval` 子命令读库跑离线评测（不经 worker、不发信、写动作走 Fake）；评测数据只在该实例里，进长期回归集的先脱敏再经 `export-regression-cases` / `import-regression-cases` 搬到生产；原始回放数据在门槛校准与回归集建好后 30 天内删除。
- **`check` 的跨模型对比**（门槛校准时做，第一轮审阅加）：`check` 的主模型与 `draft` 同为 `deepseek-v4.1-flash`，可能漏检自己写出的问题。校准时取同一批回放草稿（含标注人找出的问题与人为植入的问题，每类都要有足够的阳性样本），分别让主模型与另一家模型 `gemini-3.5-flash` 做 `check`，比两者对三类问题的漏检率：没有依据的陈述、越政策的承诺、未标注的动作声明；每类的样本数、漏检数与差值写进校准报告。另一家明显更好时只需改 P25 的 `check` 主模型（4.6），但那意味着全部来信的检查都发往境外上游，超出项目负责人目前同意的范围（备用起草与评测），改之前先问项目负责人（见「待确认与风险」）。
- **报告**：`eval` 输出每个意图、每种语言的分项（一致率与准确率分开），pass^5 与 κ 一并给出；门槛校准的报告另含上一条 `check` 的跨模型对比。

**4.6 模型接入层**

- **映射**：Vercel AI SDK 经 NewAPI 的 OpenAI 兼容接口（ADR 0001）；按用途配置（`integration.model_use`）——对话类主模型 `deepseek-v4.1-flash`，备用 `gemini-3.5-flash`（`judge` 主模型即它，不设备用），`embed` 为 `text-embedding-3-small`（1536 维），`rerank` 为 `Qwen/Qwen3-Reranker-8B`（`/v1/rerank`）；思考开关经 provider options 透传（ADR 0001 修订 2026-12-04）。
- **主备与熔断**（新定数值，回写 ADR 0012）：熔断按「用途 × 模型」，状态存 `integration.model_breaker`（api 与 worker 共用）；最近 5 分钟内失败 ≥ 5 次且失败率 ≥ 50% 打开；打开 30 分钟后半开，放一次试探，成功关闭、失败再开 30 分钟。超时、5xx、网络错误、429 限流（按 `Retry-After` 退避；ADR 0009 把限流当暂时失败，S-11）、`finish_reason=length`、校验重试后仍不合格都计失败；其余 4xx 不计（那是代码问题，告警）。
- **后台降级**（ADR 0012 修订 2026-12-04；第二轮审阅改，S-11）：主模型本次失败或超时，立即重试主模型 1 次（429 按 `Retry-After`）；仍失败，这一封就改用备用（草稿来源 `fallback_model`，一律待审，不变）。熔断只决定要不要直接跳过主模型（打开时直接用备用）。旧稿只在熔断打开后才用备用，夜间每小时几封来信凑不够「5 分钟 5 次」，主模型整夜不可用也不会切备用。主备都失败 → 1、5、15 分钟再试（AC-AI-13）；用尽或 SLA 剩余不足 2 小时 → 转人工并标「AI 未处理」（E-03）。主备都不可用连续 10 分钟发「AI 起草暂不可用」，恢复发「AI 起草已恢复」并由 `ai.recovery_rerun` 补跑积压（11.4、G10 的写法照原型）。
- **调用记录**：每次调用写 `integration.model_call`（元数据）与 `integration.model_call_body`（正文），字段见 3.2；流式调用在结束或停止时写。
- **实际型号变化**（规-10）：每次调用把响应的实际型号与 `integration.model_observed` 比较，变了就发 `integration.model_drift_detected`。主模型（`triage`、`draft`、`check`）变了等同改模型：暂停并自动跑回归（4.4）；备用模型变了重跑备用的硬规则层，不通过时备用停用并通知管理员；`judge` 变了重算质量基线（4.4，S-21）；其余用途只记录。
- **备用模型的硬规则层**：只有 `triage`、`draft`、`check` 三个用途有（回归只覆盖回信流水线）。改备用模型、或备用的实际型号变了，立即用备用跑这三个用途的硬规则层（4.5，pass^5），结果写回 `integration.model_use`；未过时备用停用，主模型熔断按主备都不可用处理（E-03），新配的备用跑完之前同样按未过处理。
- **P25 的显示**（业务取舍第 6 条）：这三行的备用模型旁标「硬规则层已过 · 日期」或「未过 · 已停用」；任一用途响应返回的实际型号与配置名不一致时（取 `integration.model_observed`），在该模型名下写「实际 xxx」并标黄，悬停写首次看到的时刻与影响（主模型暂停并跑回归、备用重跑硬规则层、其余用途只记录）。
- **成本**：每次调用按 `integration.model_use` 里的单价（输入、输出、缓存命中分开，3.2）算成本记在调用记录；P25、P26 的成本只读元数据。
- **限流**：对每个渠道自己限速（令牌桶，起点每分钟 120 次，回放评测与批量嵌入另设一半额度），不依赖响应头（ADR 0012 修订 2026-12-04）。

**4.7 自动发送、试运行、熔断与抽检**（R-SD-02、R-SD-03、R-SD-08）

- **试运行分流**：工单号做确定性哈希（`sha256(ticket_no)` 取首字节的奇偶），同一工单后续来信落在同一侧；分在哪一侧写调用记录与 `ai.auto_send`（票 17）。
- **排队**：判为自动发送的写 `ai.auto_send`（`send_at` = 进入排队时刻 + P19 排队分钟数），工单保持分诊中（6.1，I28 写「自动发送排队中 · 10:42 发出」）；`ai.auto_send_due` 每分钟抢占到点的，条件更新为 `sending` 后经 `ticket.sendReply` 发出（幂等键 = 排队记录 id）。
- **到点的前提**（S-15、S-16；第三轮补上限与去向，PRD 6.1 补充说明 8、AC-AI-51，v2.53）：抢占前核对 ① 该邮箱已同步到此刻（`mailSeenBefore`），不满足这一轮跳过、下一分钟再扫，不改状态；`send_at` 之后 15 分钟仍不满足 → 截下转待审（`intercepted`，原因「邮箱未同步」），草稿进待审草稿，由负责人或团队队列处理；② 有坐席正持有该工单的编辑锁 → 截下转待审（`intercepted`，审计写「坐席正在处理」），不在坐席编辑时替他发出，由持锁的坐席接着处理；③ 工单已被人处理——排队之后我方已有回复发出（坐席在店铺邮箱里直接回了，或别的回复这时才真正发出），或工单已不在分诊中（转人工、合并、关闭）→ `cancelled_superseded`，草稿失效，不重复回复；回复已发出的工单按「回复已发出」迁移（3.6），其余随工单当前的去向。真正发出前 `channel` 还会再核对一次（3.5）。
- **按店铺降回与不自动发送条件**（R-ST-05、R-SD-07，S-07）：⑤ 判自动发送时同时看 `ai.send_config_store`（该店铺被单独降回的按待审草稿）与 `ai.send_policy` 的三个开关；采纳率与熔断仍按意图全局算。开关与降回都二次确认、记审计与 `ai.send_config_change`。
- **截下与取消**只改状态并写审计：坐席或客服主管截下 → `intercepted`，草稿转待审；坐席直接转人工（`ai.handoff`）→ 同一事务取消排队（`cancelled_superseded`）；客户又来信（订阅 `ticket.inbound_appended`）→ `cancelled_new_inbound`，草稿失效、按新来信重新处理；该意图熔断或被降回 → `cancelled_breaker`，草稿转待审。抢占与截下的竞争：截下请求做条件更新 `WHERE status = 'queued'`，影响 0 行时返回 409「已开始发送」。
- **熔断**：`ai.breaker_hourly` 按意图算 24 小时内的比例，分子分母与样本不足的处理照 R-SD-03；只用随机抽检那一半；超过 30% 即把该意图的发送配置置为暂停、取消排队中的、通知客服主管（11.4）。
- **抽检**：`ai.pick_samples` 每天 09:30 按意图挑前一天自动发出的回复：抽检量 = min(当日数, max(10%, 5))，一半随机，另一半依次按 `judge` 分最低、改写后才通过、置信度最接近阈值、负面情绪补满；列表写挑中原因；定向那一半连续 3 封需修改时另外提醒（R-SD-03）。「需更正」→ 工单转人工（原因 `sample_correction`），✦ 起草更正回复，补救动作另起审批单、一律主管审批（D-40 ②）。

**4.8 与现行做法的差异**

- **不读附件与图片内容**（D-41 ⑮，规-09；`assess` 也不读，协调者第二轮定，PRD D-41 ⑮ v2.52 已补，ADR 0012 第 9 行的「含看图」在第四批订正）：同类产品的起草多已用多模态模型读客户上传的照片（例如判断损坏程度、核对型号）。本系统的 `draft`、`extract`、`assess` 只知道来信有没有附件和类型，不读内容；P08「✦ AI 预选依据」里的「视频已附」只写附件有无。缓解：`triage` 把「需要看图才能判断」的情形列为「需客户补充」或交人工；P05、P08 照常显示附件，坐席与售后负责人自己看；读图起草列为上线后的增强候选，届时作为新的意图流程版本上，先过回归。

其余做法（固定流水线、显式意图、写动作只作审批项、3 版草稿、关键词与模型取并集、分层评测与 pass^5、`judge` 对齐人工）与同类一致，不另列。

### 5 人审核的服务端契约

业务规则照 6.3、6.4、7.7（R-AP-01–09）与 R-SD-03；本节只定服务端怎么保证它们在并发、重复与失败下成立。

**5.1 主管审批**

- **提交**（`approval.submit`）：一个事务里校验并写入——审批项的动作取统一动作枚举、参数过 zod；金额换美元（缺汇率不能提交，E-20、R-FL-06）；审批人与备用审批人（R-AP-02，按店铺数据范围）；截止时刻取当时 P23 的值；含报备或寄件动作且来源是工单时建路径 B 售后单；工单迁移。草稿的状态由 `ai.submitDraft` 在同一事务里改（1.1）。客户端在 5 秒撤销窗口结束后才发这个请求（1.3 第一类），所以服务端不需要撤销接口，通知在事务提交后才排。幂等：`(actor, request_id)` 唯一，重复请求返回第一次的结果。
  - 同一工单已有来源为工单的未结束审批单时返回 409（部分唯一索引，3.6，S-09）。
  - 审批项相对草稿改没改（`items_modified`）由 `ai.submitDraft` 算好传入（S-21）。
  - 「同时发出进展回复」（R-SL-05，AC-AI-47–49，S-07）：勾选时进展回复随提交一起到服务端，审批单建好后在同一事务里经 `ticket.sendReply` 排发（草稿来源 `progress_with_approval`，只结束该来信的 SLA、不改工单状态，6.1 补充说明 1），记在 `progress_outbound_id`；「赶不上 SLA」由 `approval.slaShortfall` 算。
- **处理锁**（R-AP-03，A10，AM5）：打开审批单即 `acquireLock`；锁列在审批单上（`lock_holder`、`lock_acquired_at`、`lock_last_activity_at`）；用户操作时续期，10 分钟无操作由 `approval.time_limits` 释放；别人持锁时只读，返回持锁人与加锁时刻。只有主管审批档的审批单有处理锁。
- **批准与驳回**：要求调用者持锁且 `version` 一致，条件更新 `WHERE id = … AND status = 'pending' AND lock_holder = … AND version = …`；影响 0 行返回 409，带当前状态与处理人（AM7、A10 的提示）。批准发 `approval.decided`。驳回原因必填；驳回是窗口结束后才发请求（1.3 不留痕迹），通知也在那之后。
- **撤回**（发起人，批准前）：立即生效、5 秒内可撤销（1.3 留痕迹，PRD P15 操作表、A8）：审批单 → `withdrawn`、工单照 6.1 迁移，同一事务；`approval.withdraw_settle` 在撤销时限到后核对仍是已撤回，才发 `approval.withdrawn`（`aftersales` 退回路径 B 售后单、`ai` 记草稿未采纳）与通知。撤销：`withdrawn → pending`，时限不重置，工单走补偿迁移回到撤回前（3.6）。
- **执行**（`approval.execute`，`singletonKey` = 审批单 id）：
  - 按审批项顺序调用 `integration.runAction`（先记意图再调用，1.2），幂等键 = 审批项 id + 人工重试序号，自动重试复用（1.2，S-18）；`pending` 的项等 `integration.action_settled` 回写，审批单保持执行中（Feeds 最长约 8 小时）。
  - 失败：`failed_retryable` 与超时按 1、5、15 分钟重试（R-AP-05，最多 3 次）；`failed_permanent` 不重试。
  - **结果不明**（`unknown`，或重试时看到 `submitting` 而没有结果的意图记录；M-05，协调者定）：先对账（`integration.reconcileAction`，6.2），查到按结果处理。查不到时按动作分：
    - 重做会造成损失的——退款、创建售后出库单：不自动重提，该项生成「核对后确认」的人工操作清单（`reconcile` 类型，指派发起人），由人到平台后台核对后选「已生效」（回填外部单号与金额，视为成功，后面的项继续）或「确认未生效，重试」（人工重试序号加 1、换新键重提）；
    - 重做无害的——改地址、取消、订单备注：对账后自动重试，计入 R-AP-05 的次数。
    - 界面照原型 StatesApproval A6 补充小样（PRD E-35、AC-AP-34，v2.53）：清单写明哪个动作、金额、提交时刻与对账没查到；「已生效」展开与 A6 相同的回填，「确认未生效，重试」先二次确认、写明会真的再执行一次，请求体要带 `confirmedRetry: true`（没有就返回 400）。「核对后确认」清单照 6.4 计 4 个工作小时、到时提醒；逾期不替人做任何一边。重做无害的三种查不到时自动重试（AC-AP-35）。
  - 接口连接异常期间（E-01）：该项标 `queued_outage`，不耗重试次数；连接恢复后按审批单提交顺序继续。
  - 映射为人工操作清单的动作（P22）：审批通过即生成清单，指派发起人，4 个工作小时（6.4）；回填完成视为该项成功。
  - 遇到失败就停在该项，前面成功的不回滚；重试用尽 → `execution_failed`，工单保持原状态并标 `execution_failed`（6.3），通知发起人。发起人「重试」→ 回到 `executing`，已成功的项跳过；「转人工操作清单」→ 失败项生成清单，回填完成后继续执行后面的项。
- **绑定回复**（R-AP-06，6.3「暂停待确认」）：全部项成功后在同一事务里校验「提交后有没有新来信或新风险信号」，有则置 `paused_for_confirmation`、通知发起人；没有则经 `ticket.sendReply` 发出（幂等键 = 审批单 id）。发信时 `channel` 还会在真正发出前再核对新来信与邮箱同步（3.5，S-16）：核对出新来信，或邮箱 15 分钟仍未同步（`channel.outbound_held`），同样置 `paused_for_confirmation`、通知发起人，由发起人「照常发送」或「放弃并改写」（A11）；邮箱连接异常（E-02）期间进待发队列等恢复，不算顺延、不设上限。「照常发送」「放弃并改写」照 6.3；改写的回复不再走审批，照常做回复检查。
- **补充报备**（R-FL-05、E-17、AC-AS-07，S-07）：订阅 `aftersales.cost_exceeded`，系统发起一张补充报备审批单（来源「系统发起」，挂在售后单上，`supplements_id` 指原报备单，含报备 → 客服主管审批，R-AP-02），不改工单状态（6.1 补充说明 2）；驳回或撤回的处理同系统发起的报备（R-AP-07 ③）。
- **本片范围**：只含动作的审批单与含报备的审批单分两片做——前者只依赖统一动作；后者要 `aftersales.createPathB` 与报备，放在售后那一片（切片表，S-07）。

**5.2 一步确认**（R-AP-09，D-40、D-41 ④–⑦）

- **确认**（`ai.confirmOneStep` → `approval.confirmOneStep`），一个事务：
  1. 对涉及的格（`approval.action_tier` 的行）`FOR SHARE`（S-17），代码判定能否走一步确认，任一不满足就拒绝并返回原因（界面照主管审批档显示，I34 ④、④b）：
     - 每个审批项所在的格当前为 `one_step` 且没有被暂停（`approval.resolveTier`）；
     - 审批项由 AI 草稿带出（来源 `pipeline`，或不带指令的「换一版」），草稿的 `items_hash` 与提交的审批项一致（坐席没改过）；
     - 工单不是转人工；单项金额不超过 $300；
     - 一切报备、FSH 现金支出、通知生产厂寄出永远主管审批（Q-29）。
  2. 建审批单：`confirmation_mode = 'one_step'`、确认人记为审批人、`status = 'pending_execution'`、`execute_at = tx.now + 5 分钟`；草稿 → `submitted`（`ai` 同一事务）；工单 → 待审批（6.1，D-40 ①）。
  3. 幂等：`(draft_id, request_id)` 唯一；同一草稿已有未结束的审批单时拒绝。
- **撤销**（`ai.undoOneStep` → `approval.undoOneStep`，确认人）：条件更新 `pending_execution → cancelled`（`cancel_reason = 'confirmer_undo'`），草稿回到确认前（6.2：这次不算一次处置），工单回到待审草稿；计入该格撤销率；写审计；不进事后抽检。影响 0 行返回 409「已开始执行」（扫描已抢到）。提交后顺带算一次该格的熔断（排 `ai.breaker_cell`，C-01）。
- **到点执行**（`approval.due_executions`）：前提是该邮箱已同步到此刻（`mailSeenBefore`，S-16），不满足这一轮跳过、下一分钟再扫——一步确认 5 分钟窗口内客户来信可能已到邮箱、还没同步进系统；`execute_at` 之后 15 分钟仍不满足 → 转主管审批的 `pending`（发起人为原确认人，截止从此刻起算），通知确认人，与降回同处理（第三轮补上限，PRD 6.1 补充说明 8）。条件更新 `pending_execution → executing`，抢到后在同一事务里再核对格的档位与动作前置条件：档位已不是一步确认（确认与降回并发、降回事务没看到这张单，S-17，协调者定）→ 转主管审批的 `pending`（发起人为原确认人，截止从此刻起算），通知确认人，与降回同处理；前置条件不成立按 `failed_permanent` 进执行失败，通知确认人；都通过才发 `approval.decided`、排 `approval.execute`。
- **客户又来信**（订阅 `ticket.inbound_appended`）：条件更新 `pending_execution → cancelled`（`new_inbound`），草稿失效，按新来信重新处理；不计熔断（6.3）。已进 `executing` 的不取消，按 R-AP-06 在绑定回复前暂停。
- **降回、熔断与暂停**（R-AP-09 ③、D-40 ④、D-41 ⑦）：`approval.demoteCell` / `suspendCellsForIntent` 在一个事务里对格 `FOR UPDATE`、改格的档位，并把该格所有 `pending_execution` 的审批单条件更新为 `pending`（主管审批，发起人为原确认人，`demoted_at = tx.now`，截止从此刻起算），站内通知确认人。升档与降回即时生效，不进保存栏（D-40 ⑧）；`resolveTier` 每次读库，不加缓存（C-06）。
- **熔断计算**：撤销（`undoOneStep`）与抽检标注（`labelOneStepSample`）提交后顺带算一次该格（`ai.breaker_cell`，C-01），一步确认出错集中时不必等到整点；`ai.breaker_hourly` 每小时一轮作兜底。都调 `approval.tierStats` 取撤销率（24 小时内确认人撤销的 ÷ 一步确认单数，客户又来信与降回取消的不算）与随机抽检的需更正率，各超过 30% 即 `demoteCell`；样本不足 5 单按滚动 7 天；执行后 7 天内因该动作再次来信并命中平台风险的一条照 R-AP-09 ②（D-40 ⑦）。
- **升档**：P19 动作分级的「升为一步确认」由 `ai` 先核对升档条件（30 天 ≥ 50 单、驳回与撤回 ≤ 5%、改动作 ≤ 10%、回归「方案与审批项」连过 5 次），满足才调 `approval.setTier`；不满足返回差距（悬停写全部差距，D-41 ⑯）。

**5.3 撤销窗口与到点执行的竞争**

所有「撤销 / 截下 / 取消」与「到点执行」都落在同一行的条件更新上，谁先提交谁赢，输的一方影响 0 行：

| 场景 | 先到 | 结果 |
|---|---|---|
| 确认人撤销 vs 扫描到点 | 撤销 | 审批单已撤销，扫描跳过 |
| | 扫描 | 撤销返回 409「已开始执行」，界面刷新为「执行中」 |
| 截下 vs 自动发送到点 | 截下 | 排队已截下，草稿转待审 |
| | 扫描 | 截下返回 409「已开始发送」 |
| 客户又来信 vs 到点 | 来信 | 待执行或排队取消（`new_inbound`） |
| | 扫描 | 已执行的走 R-AP-06 暂停；已发出的回复不撤回，新来信照常进流水线 |
| 降回 vs 到点 | 降回 | 转主管审批 |
| | 扫描 | 照常执行（该单在降回前已开始） |
| 一步确认 vs 降回（S-17） | 确认先提交 | 降回等确认的 `FOR SHARE` 释放后能看到这张单，一并转主管审批；漏掉的到点时核对出档位不对，同样转主管审批 |
| | 降回先提交 | 确认读到格已不是一步确认，拒绝并返回原因 |
| 流水线进行中 vs 客户又来信（M-04） | 来信 | 旧的那次提交段核对前提 ② 不过，丢弃结果，不写草稿与排队（4.0）；新来信那次紧接着跑 |
| | 提交段先提交 | 新来信照常取消排队、草稿失效（4.7），新来信由自己那次流水线处理 |
| 流水线进行中 vs 认领、改派、加标签、改优先级、写内部备注（第三轮） | 任一先提交 | 不碰三条前提，照常提交，负责人与标签取当前值（4.0） |
| 流水线进行中 vs 坐席转人工、合并、关闭（第三轮） | 坐席先 | 提交段核对前提 ① 不过，丢弃；转人工队列、目标工单接着处理，关闭的就此结束（4.0） |
| | 提交段先提交 | 草稿或排队已写；坐席的操作照常迁移，排队中的自动发送随之取消（`cancelled_superseded`，4.7） |
| 流水线进行中 vs 我方回复发出（系统外回复、重试中的回复；第三轮） | 回复先 | 工单经 6.1「分诊中 · 回复发出」转等客户或等内部，提交段核对不过，丢弃（4.0） |
| | 提交段先提交 | 草稿已写；回复发出后照「回复已发出」迁移，排队中的自动发送 `cancelled_superseded`（4.7） |
| 发信排队或重试中 vs 客户又来信（M-03、S-16） | 来信 | 发出前核对不过：自动发送取消、绑定回复暂停待确认、手动发送停在「未发出 · 客户又来信」（3.5） |
| | 已发出 | 照常记已发出、结束 SLA；按「回复已发出」规则不迁移状态（3.6），新来信照常进流水线 |

**核对不过与顺延的去向**（第三轮，协调者要求逐处写明之后由谁在什么时候接着处理，顺延一律有上限；PRD 6.1 补充说明 8、E-35，v2.53）：

| 哪里 | 核对什么、不过时怎样 | 之后谁接着处理、什么时候 | 顺延上限，到了上限怎样 |
|---|---|---|---|
| 流水线提交段（4.0） | 三条前提任一不过 → 丢弃 | 4.0 的表：新来信那次流水线、转人工队列或目标工单、「回复已发出」迁移 | 不顺延；`ai.triage_watchdog` 兜底：分诊中满 15 分钟没人接 → 补排一次，再卡住转人工 `ai_unprocessed` |
| 自动发送到点（4.7） | 邮箱未同步到此刻 → 这一轮跳过，不改状态 | `ai.auto_send_due` 下一分钟再扫 | `send_at` 后 15 分钟 → 截下（`intercepted`，邮箱未同步），草稿进待审草稿，由负责人或团队队列处理 |
| | 有坐席持编辑锁 → 截下 | 持锁的坐席，当场 | — |
| | 工单已被人处理（我方已有回复、已转人工、合并、关闭）→ `cancelled_superseded` | 回复已覆盖，或工单已有去向，就此结束 | — |
| | 客户又来信 → `cancelled_new_inbound`（订阅来信即取消，不等到点） | 新来信那次流水线，立即 | — |
| | 该意图熔断、暂停或被降回 → `cancelled_breaker` | 草稿进待审草稿，负责人或团队队列 | — |
| 一步确认到点（5.2） | 邮箱未同步 → 这一轮跳过 | `approval.due_executions` 下一分钟再扫 | `execute_at` 后 15 分钟 → 转主管审批（`pending`，发起人为原确认人），通知确认人；审批人处理 |
| | 格已不是一步确认 → 转主管审批 | 审批人，截止从此刻起算；通知确认人 | — |
| | 动作前置条件不成立 → 执行失败 | 确认人「重试」或「转人工操作清单」（A5），通知确认人 | — |
| | 客户又来信 → 取消（`new_inbound`） | 新来信那次流水线 | — |
| 审批执行（5.1） | 明确失败 → 自动重试（R-AP-05） | 系统 1、5、15 分钟 | 3 次用尽 → 执行失败，通知发起人「重试」或「转人工操作清单」 |
| | 结果不明 → 先对账（E-35） | 查到按结果；退款与建售后出库单查不到 → 「核对后确认」清单给发起人（4 个工作小时，6.4 到时提醒）；改地址、取消、订单备注查不到 → 对账后自动重试 | 自动重试计入 3 次，用尽同上；清单逾期只提醒，不替人做任何一边 |
| | 接口连接异常（E-01）→ `queued_outage`，不耗重试次数 | 连接恢复后按审批单提交顺序继续 | 不设上限（E-01 有横幅与通知） |
| 绑定回复（5.1） | 提交后客户又来信或出现新风险信号 → 暂停待确认 | 发起人「照常发送」或「放弃并改写」（A11），通知发起人 | — |
| 发出前复核（3.5，每次尝试） | 客户又来信 → `held_new_inbound`，不发出 | 自动发送：新来信那次流水线；绑定回复：发起人（暂停待确认）；手动发送：通知发送人，正文可填回回复框（I5 ⑤），工单按新来信重新处理 | — |
| | 系统替人发的，邮箱未同步 → 顺延 1 分钟、不耗重试次数 | `channel.send_outbound` 1 分钟后再试 | 从发信记录建立起 15 分钟 → `held_unsynced`：自动发送转截下、草稿进待审草稿；绑定回复暂停待确认、通知发起人 |
| 发信失败（E-04） | 服务商明确返回错误 → 自动重试 | 系统 1、5、15 分钟 | 3 次用尽 → 草稿保留，通知发送人手动重试（I5 ③）；自动发送的草稿转待审草稿 |
| 发信结果不明（E-35） | 超时、连接在提交后断开，「已发送」里没查到 → `unknown`，不重发 | 发送人（自动发送的为工单负责人，没有负责人为客服主管）收到通知，选「已发出」或「重新发送」（I5 ④） | 不替人做任何一边；工单保持原状态，SLA 照常计时与提醒 |
| 邮箱连接异常（E-02） | 手动发送与绑定回复进待发队列，不尝试、不计顺延 | `channel.flush_outbox` 在恢复后第一轮收信同步完成后按提交顺序发，逐封过发出前复核 | 不设上限（E-02 有横幅与通知）；自动发送不进待发队列，按「自动发送到点」一行 15 分钟后转待审草稿 |
| 模型不可用（E-03） | 主备都失败 → 再试 | 系统 1、5、15 分钟 | 用尽或 SLA 剩不足 2 小时 → 转人工「AI 未处理」；模型恢复后 `ai.recovery_rerun` 对仍未回复、没人在写的补跑 |
| 撤回审批单（1.3） | 撤销期内撤销 → `approval.withdraw_settle` 到期核对已不是撤回 → 不发事件与通知 | 审批单回到待审批，原审批人照常处理（AC-AP-36） | — |

倒计时以服务端返回的 `execute_at` / `send_at` 为准；界面到 0 后写「执行中」，等下一次刷新（6.3）。

**5.4 事后抽检**

- **一步确认**（R-AP-09 ⑥，D-40 ②③）：每天 09:30 由 `ai.pick_samples` 调 `approval.pickOneStepSamples` 挑前一天已执行的一步确认单（与自动发送的抽检同一条通知，1.4），抽检量同 R-SD-03；一半随机，另一半依次按客户再次来信、金额从高到低补满（R-AP-09 ⑥；v2.50 去掉了「改过审批项」——改过审批项的单不走一步确认，旧稿漏改）；写挑中原因；撤销与取消的不进抽检。结果「需更正」→ 工单转人工（`sample_correction`）指派给原确认人，✦ 起草更正回复，补救动作另起审批单、一律主管审批。熔断只用随机那一半。
- **自动发送**：见 4.7。
- 抽检的标注写 `approval.one_step_sample` / `ai.sample` 与审计；一步确认的标注提交后顺带算一次该格的熔断（5.2）。

**5.5 手机审批**（规-18，ADR 0003、0007、0010 第三批修订的细节）

- **构建入口与路由**（回写 ADR 0007）：公网构建入口 `portal.html`（取代旧规格的 `factory.html`），路由组 `/factory/*`（工厂工作台 P21）与 `/approve/*`（手机审批 AM1–AM8）；免登后按通知链接的目标进组，直接打开根路径时按角色落组（有生产厂对接人角色进 `/factory`，否则有审批权限进 `/approve`）。两组共用手机端外壳、44px 触控令牌、加载与错误状态（DesignSystem、GlobalStates 的手机端部分），不共用业务组件。
- **接口白名单** `/api/mobile/*`（ADR 0003 第三批修订）：待我审批列表（不含回填差异待确认，列表下写「另有 N 张…请在电脑上处理」所需的数量单独返回，D-41 ②）、单张审批单（含责任 · 比例、改地址对比与积加发货状态，AM2）、批准、驳回（客户端 5 秒后才发，AM4）、处理锁的加锁、续期与释放。服务端函数与电脑端同一套，只是输出结构为手机专用、会话来源为 `mobile_approval`。
- **不可逆动作的二次确认**：退款等动作的批准要求请求体带 `confirmedIrreversible: true`（客户端二次确认后才带），服务端没有它返回 400；电脑端同样要求。
- **钉钉链接**：审批类工作通知的「打开」链接指向公网 `/approve/<审批单 id>`；在电脑端钉钉打开时照原型「复制电脑端链接」（D-40 ⑧）。
- **钉钉企业应用**：「可使用范围」包含全部审批人；安全设置加公网子域名（与内网域名能否并存联调时确认，Leader 过审第七节）。

**5.6 P15 里的一步确认**（规-01）

- 「已处理」里一步确认单的状态写法取 6.3 的名称（待执行、执行中、已执行、执行失败、已撤销），并标「一步确认」。
- 执行失败时确认人在「我发起的」里「重试」或「转人工操作清单」，与主管审批单相同（A5）。
- 「已处理」里的一步确认单对售后负责人可见、只读（按 10.2 店铺数据范围；一步确认的格都是只含动作的单，R-AP-02 里售后负责人本来就是这类单的审批人）；「合格」「需更正」只对客服主管显示，`labelOneStepSample` 按能力校验（10.1，业务取舍第 1 条）。
- 一步确认的抽检不另发提醒，并进 09:30 那一条「今日待抽检：自动发送 N 封 · 一步确认 M 单」（业务取舍第 2 条，1.4）；只有一步确认那一半时，通知点开落到 P15「已处理」并选中「一步确认」。

### 6 外部接口与 Fake

**6.1 两层与守卫**（沿用第一期与 ADR 0009）

- 每个外部接口一个适配器接口，业务代码只依赖接口；真实现与 Fake 实现同一接口。本机、测试、开发测试环境默认 Fake；生产环境不接受 Fake（P18 v2.13，启动自检不过不起）。
- Fake 按官方文档仿真：异步回执、限流、错误码、结果不明、幂等（同一幂等键只执行一次，第二次返回第一次的结果）；测试可注入故障（成功、失败、超时、异步回执、结果不明、连接中断、调用已生效但响应前断开，M-05）。文档没写明、按假设实现的行为，在 Fake 代码注释与对应待办 Comments 各记一处，答复或沙箱到位后校正。
- 真实现照官方文档写，用替身服务器回放文档里的请求与响应测试（第一期 `integration/imap-real.test.ts` 的写法）；资质到位后在开发测试环境对测试对象联调，结果记进真实环境验收矩阵。
- 写操作守卫与发信白名单见 1.7。

**6.2 各接口**

| 接口 | 动作 / 用途 | Fake 要仿真的 | 结果不明时 | 幂等 |
|---|---|---|---|---|
| 积加 | 创建售后出库单（补单 V2）；库存；配货单与单号、实际运费；运费试算；亚马逊收件人 | 补单异步：`pending` 到「已推送易仓且未缺货」或缺货、推单失败；仓库类每秒 2 次、补单与配货单列表每秒 1 次，超限返回限流错误；余额不足、权限不够 | 按我方单号查补单列表；查不到不自动重提，转核对后确认（5.1） | 我方单号 = 审批项幂等键；查到已建的不再建 |
| SP-API Feeds | 退款（订单调整 feed）、取消（订单确认 feed） | 提交返回 feedId；处理报告 5 分钟到 8 小时后出；部分成功；「卖家 × 接口」令牌桶 | 意图记录里有 feedId 的查它的处理报告；没有的（提交后、记下 feedId 前崩溃）用 `getFeeds`（`createdSince` = 意图时刻前 5 分钟，按 feed 类型）逐个取 feed 文档，按我方写进文档的标识（订单调整的 `MerchantAdjustmentItemID`、确认 feed 的消息 id）匹配。都查不到：退款转核对后确认；取消可自动重提 | Feeds 不接受客户端幂等键（待官方文档核实，6.2 末条）；以意图记录 + 文档里我方写入的标识对账，不另建映射表 |
| Shopify Admin | 退款 `refundCreate`、改地址、取消、订单备注 | `write_orders` 缺失时返回权限错误；`accessScopes` 检测；限流（漏桶） | 按订单的退款与事件列表核对；查不到：退款转核对后确认，其余可自动重试 | `refundCreate` 带幂等键（选定 API 版本上的行为待真实环境核实）；其余先读后写 |
| Gmail API | 发信 `users.messages.send` | 返回消息 id；是否保留自定义 Message-ID 可配置（先决条件 4c 实测） | `rfc822msgid:` 查「已发送」；Gmail 改写了自定义 Message-ID 时按发送时刻与收件人比对；都查不到不重发，交人确认（3.5） | Message-ID |
| 163 SMTP + IMAP | 发信；必要时 `APPEND` | 认证失败、客户端登录关闭、IP 限制、4xx；「已发送」自动留存可配置（先决条件 4b） | IMAP `SEARCH HEADER Message-ID`，不支持时按时刻与收件人比对；都查不到不重发，交人确认（3.5）。SMTP 已接受、补写 `APPEND` 之前崩溃的，由意图记录认出，补写后记已发送 | Message-ID |
| 17TRACK | 注册单号、查轨迹 | 每秒 3 次；轨迹事件按时间推进 | — | 单号 |
| NewAPI（模型） | 11 个用途 | 按用途返回脚本化的结构化结果与流；可注入超时、5xx、校验不合格、`finish_reason=length`、实际型号变化 | — | — |
| 钉钉 | 免登换 userid；工作通知（带「打开」链接）；通讯录 | 第一期已有通讯录与通知 Fake；加免登码 → userid、可使用范围外的拒绝 | — | 工作通知按 5 分钟合并键 |

- 统一动作 10 个的结果取值一律 `succeeded`、`pending`、`failed_retryable`、`failed_permanent`、`unknown`（ADR 0009）。「发出后 · 不需审批」组（R-IN 三层）只有查件与订单备注两种（ADR 0009 第三批修订），落点与时机（规-17，回写 ADR 0009）：
  - 草稿里两者都归「发出后 · 不需审批」组，绑定在所在的那封回复上；`ticket.sendReply` 把这组动作随发信记录保存（`channel.outbound.post_send_actions`）。
  - `approval` 订阅 `ticket.reply_sent`，回复发出后才执行：订单备注直接 `runAction('order_note')`（幂等键 = 发信记录 id + 行号），结果记工单日志；查件暂无接口，生成人工操作清单指派给发送人，1 个工作日（6.4）。
  - 回复是审批单的绑定回复时同样在发出后执行；回复没发出（撤销、失败用尽、放弃并改写）就不执行。
- 积加与 17TRACK 的连接状态按 6.9（积加 10 分钟延迟阈值，17TRACK 5 小时，连续 3 次失败为连接异常），P18 卡与 G4 横幅照原型；异常与恢复通知照 11.4。
- 测试对象：Shopify 写动作只在开发店铺上联调，不在营业中的店铺上试；163 发信先对白名单内的自家地址实测（旧二期规格，仍成立）。
- 按已有知识写、要对官方文档或实测核实的（独立审阅列为拿不准）：Feeds 是否接受客户端幂等键、`getFeeds` 能否按我方标识找回 feed；Shopify `refundCreate` 在选定 API 版本上的幂等行为。核实前 Fake 按「不接受客户端幂等键」「`refundCreate` 幂等」实现，结果记进真实环境验收矩阵。

### 7 页面

界面严格按原型（`CLAUDE.md`「界面严格按原型」）。首次上线一次上全：各页按 PRD 该页正文做，没有阶段裁剪；第一期已实现的页面以 `design/spec/shots/phase1/` 的参照图核对未改动的部分。页面编号与画板的对照见 `docs/agents/prototype.md`。

| 页面 | 依据（PRD 页面规格 · 状态板） |
|---|---|
| 收件箱 P01–P03 | P01–P03；I1–I15、I20–I34；K14（素材库选择器） |
| 工单 P04、P05；客户档案 P06 | P04–P06；I9–I12、I22–I24、I33 |
| 售后 P07–P14 | P07–P14；S1–S12、S14–S16 |
| 审批 P15 | P15；A1–A12 |
| 手机审批 | P15「手机审批」、4.4 钉钉入口；AM1–AM8（画板 ApprovalMobile） |
| 知识库 P16 | P16；K2、K11–K13、K29 |
| 报表 P17 | P17；K3–K5 |
| 设置 P18–P20、P22–P26；SLA、标签库、模板 | 对应页面规格；K6–K10、K15–K17、K21–K28、K30 |
| 工厂工作台 P21 | P21；F1–F9 |
| 审计日志 P27 | P27；K18 |
| 外壳与全局 | 4.1；G1–G12 |

- 第一期界面里要随本规格改的：K8 新增店铺抽屉的 163 行换成带 SMTP 字段的完整版（修-B31：连同 `apps` 读 K8 的守护测试一起改，主画面改为原型补充小样里的完整版）；K17 与原型 `MATRIX` 随能力矩阵改（2.2）；第一期按「第一阶段」小节与过渡状态板（PRD 17.5、17.6）做的界面——P04、P05 只读、P13「新建登记」、第一阶段导航等——按正文完整版改，过渡界面随对应切片删掉。
- 原型没有的界面（`prototype.md`「当期没有原型的界面」）用设计规范板、全局状态板和已做好页面的组件拼，不自创样式。
- 「上线前来信」的海帆兜底横幅（14 节 ⑤，规-04）：只在核对不过、补跑缩为 48 小时时才用；做在配置开关后面，默认关；原型等海帆回信核对（10-4）的结果出来再补画，先不实现界面。

## Testing Decisions

**好测试的标准**（沿用第一期）：只经外部行为验证——进程内后端接口 + 真实 PostgreSQL + Fake + 可注入时钟 + 「跑完任务」（`t.runJobs`）+ 审计核对（`apps/server/test/harness.ts`）；业务测试不调用模块内部函数、不直接查表。纯函数（迁移表、工作日历、置信度、推荐规则、试运行分流、文本比较的规范化、抽检挑选）直接单元测试。

**接缝与替身**

| 接缝 | 测试里用什么 | 覆盖 |
|---|---|---|
| 统一动作接口 | 各适配器 Fake（6.2），注入成功、失败、超时、`pending` 回执、`unknown`、连接中断 | 执行与重试、E-01 排队、结果不明先对账、幂等、写操作守卫 |
| 发信 | Gmail 与 SMTP Fake，「已发送」留存与按头搜索可配置 | 发信记录与同步不撞车、`In-Reply-To` / `References`、APPEND、E-02 / E-04 |
| 模型网关 | Fake 模型：按用途返回脚本化结果或流；注入超时、5xx、校验不合格、`finish_reason=length`、实际型号变化 | 流水线每一步的代码判定、降级与熔断、备用、恢复补跑、调用记录字段、暂停与恢复 |
| 时钟 | 手动时钟 | 全部扫描与时限：5 分钟待执行、排队、处理锁与编辑锁、审批 4 小时与剩 1 小时、工作日历、协商与工厂任务、7 天关闭、09:30 抽检、月末批次 |
| 钉钉 | 第一期通讯录与通知 Fake，加免登 | 公网会话、来源标记、白名单 403、可使用范围外 |
| 两事务交错（S-20） | 测试工具加「两事务屏障」：两个连接各开一个事务，在指定点停住，按给定顺序提交 | 5.3 竞争表逐行、确认与降回、流水线提交段与新来信、「回复已发出」与新来信；手动时钟加串行 `t.runJobs` 只能顺序执行，测不出交错 |

**重点测试**

- **状态机**：工单（6.1 全表含补充说明）、草稿、审批单与审批项、人工操作清单、售后单（含环节与子状态）、协商、结算批次、工厂任务——全部合法迁移与非法迁移（ADR 0008）。
- **契约常量**：三个守护测试改读 10.1 / K17、4.1、11.4（2.3）。
- **并发**：5.3 的竞争表逐行一条测试（用两事务屏障让两个事务交错，验证只有一方生效）；两人同时审批只执行一次（处理锁 + 版本，AC-AP-18）；同一 `request_id` 重复提交只建一张审批单；编辑锁强制接手。
- **撤销窗口（不留痕迹，1.3）**：应用内切页后到点照常提交；`pagehide` 时立即发出、只发一次；残留项下次打开用同一个 `request_id` 重发，服务端返回第一次的结果；失败浮层的「重试」带同一个 `request_id`；请求里的成员与会话不一致时服务端拒绝。前端用单元测试（假时钟 + 假 `fetch`），服务端用幂等测试，Playwright 加一条「窗口内刷新页面」的用例。
- **一步确认**：三条适用条件与 $300（R-AP-09 ⑧）；撤销、客户又来信、降回、熔断四种退出；撤销率与需更正率的分母；升档门与暂停后的自动恢复。
- **AI 流水线**（Fake 模型）：每一步的代码判定（4.2 左列逐项）；整封转人工；补查只一次且只取 `draft` 新列的；改写只一次；5 分钟软上限；降级路径（主模型重试 1 次后改用备用、429 退避）；草稿来源与统计过滤；试运行分流可复算；排队与截下；抽检挑法；推荐版的选法；一致性系数的两种条件；提交段三条前提逐条、与无关改动并存、提交时复核发送方式（4.0）；`ai.triage_watchdog` 补排一次再转人工。
- **事件扇出**：本规格写了订阅的事件都在注册表里、每个订阅队列恰有一个处理者（1.2）；一个事件的几个订阅方各自重试、互不影响。
- **草稿的处置**：3.8 表逐行一条测试，采纳率的分子分母照 R-SD-04 核对。
- **发信**：「回复已发出」在工单已转回分诊中时不迁移、仍结束 SLA 并发 `reply_sent`（M-03）；发出前客户又来信的三种处理（3.5）；邮箱未同步时顺延、满 15 分钟按来源转截下或暂停待确认，坐席手动发送不核对邮箱同步，待发队列等恢复后第一轮同步再发；「重新发送」不带 `confirmedResend` 返回 400；结果不明不重发、交人确认；检查凭证与正文哈希不一致时拒绝发送（S-15）。
- **结果不明**：调用前崩溃、调用后回写前崩溃两个窗口（Fake「调用已生效但响应前断开」）；退款与建出库单查不到时转核对后确认、不重提；改地址查不到时自动重试；人工重试换新键。
- **已合并终态**：向已合并工单的订单号来信，改投合并目标（M-08）。
- **提示词版本**：改了已发布版本的正文，`prompt-hashes.json` 的测试失败（4.4）。
- **回归机制**：发布门 1 次且 `judge` 不拦；放开门 pass^5；升档门只看「方案与审批项」；暂停的触发与不触发清单（4.4，含 K24 进展回复模板只暂停第 13 行）；结构化部分哈希变化触发暂停；`release-pause-preview` 只读、列出的意图与格和 worker 启动后实际暂停的一致。模型输出的质量不在单元测试里测，由 `eval` 与回归在评测实例上测。
- **隔离**：生产厂只见本厂任务与必要字段、寄件完成 30 天后隐藏收件信息；公网路由白名单（`factory_portal` 与 `mobile_approval` 各自只能调自己的前缀，内网会话调公网前缀也 403）；审批人与通知的店铺范围。
- **保留期**：`integration.purge_call_records` 只删到期的；已归档来信过了 30 天仍保留原文、只是不在「已归档来信」里列出（规-16）。

**验收**：PRD 13 节全部 AC 逐条落到测试——13.1 AC-TK-01–33、13.2 AC-AI-01–50、13.3 AC-AP-01–33、13.4 AC-AS-01–39、13.5 AC-RP-01–10 与 AC-ST-01–08、13.6 AC-GL-01–02。每张待办写明覆盖哪些 AC；PRD 没有 AC 的能力（163 SMTP 与 APPEND、系统外回复、标签 ≤ 5、身份合并与拆分、17TRACK、P25 熔断、钉钉免登、公网白名单、无法供货、索赔、调用记录清理）也要有测试。

**Playwright 关键路径**：PRD 2.2 的 SC-01–SC-08，各一条端到端用例，跑在开发测试环境的 Fake 数据上。

**必须在真实环境验证的**（记进真实环境验收矩阵，接第一期待办 29；Fake 测不出来）：

- 163 企业邮箱 SMTP：发出的信是否自动存进「已发送」、能否按 Message-ID 头搜索、单邮箱每日发信上限；Gmail API 是否保留自定义 Message-ID、发信配额；Gmail 与 163 发往亚马逊中转地址能否被接收（SPF / DKIM）。
- SP-API Feeds 退款与取消的处理报告延迟、是否接受客户端幂等键、`getFeeds` 按我方标识对账；Shopify 写动作（开发店铺）、`accessScopes` 与 `refundCreate` 在选定 API 版本上的幂等行为；积加补单 V2、配货单、限流与 IP 白名单；17TRACK 额度。
- 生产镜像的 pgvector 与「带向量列与附件卷的整库备份与恢复」（S-19）。
- 积压下的流水线吞吐：补跑进行中投一封实时来信，测草稿就绪时长（M-07，上线演练）。
- 钉钉内免登在手机钉钉与电脑钉钉里打开工作通知链接；内网域名与公网子域名在钉钉安全设置里能否并存。
- 公网会话 Cookie `forcome_portal_session` 在手机钉钉与电脑钉钉内置浏览器里的表现：关掉页面再从工作台或工作通知打开是否仍在会话里、24 小时无操作是否按时过期、SameSite=Lax 下从工作通知链接跳进来是否带上 Cookie（第 20 片）。
- 撤销窗口内离开页面：Chrome、Edge 与钉钉内置浏览器里 `pagehide` + `keepalive` 的请求是否送达（1.3）。
- 公网入口：caddy 只放行白名单、DNS-01 证书、限频。
- NewAPI 主备两个渠道的实际型号字段、限流、思考开关透传。
- 评测实例上的回放：海帆回信识别核对（30 封，14 节 ⑤）、AI 门槛校准（票 11 的 11-5、11-6）、上线演练。
- 性能（12 节）：来信到草稿就绪 P95 ≤ 3 分钟；「换一版」P95 ≤ 15 秒、「让 AI 起草」P95 ≤ 20 秒；近 90 天数据下列表首屏 P95 ≤ 1.5 秒。

**上线验收**（PRD 3.2，票 11 的 11-1）：① 13 节全部 AC 通过、真实环境验收矩阵通过；② AI 上线门槛按 11-5 各项、11-6 的数值达标（用回放样本校准后的数值）；③ 上线前条件齐备（11-10）。

## Out of Scope

- 面向客户的聊天窗口、电话客服（PRD 1.3）。
- 易仓直连适配器（F-MC-01，未排期）。
- 读附件与图片内容起草（D-41 ⑮，上线后的增强候选）；坐席回复带附件（票 20 Answer：本期不做，以后由项目负责人定）。
- 「AI 自动执行」档：配置表与审批单状态机留了位置，界面与逻辑都不做。
- 只读工具循环（ADR 0014：回归集与线上数据稳定后再评估）。
- 钉钉互动卡片上直接审批（票 17：只作以后的增强评估，本期只做手机页）。
- 知识的界面导入（票 19 的 19-11）；文档解析导入（ADR 0012 第二批修订）。
- 多智能体框架、专用向量库、第三方可观测平台（ADR 0012）。
- 第一期数据的生产迁移（生产没有一期数据，D-36）。

## Further Notes

### 首次上线

步骤照 PRD 14 节「首次上线」①–⑦，下表把每步落到命令与操作。命令一律 `node deploy/deploy.mjs production <子命令>`，写法照 `docs/部署说明.md`（ADR 0013）。

| 步 | 做什么 | 命令或操作 | 能否撤回 |
|---|---|---|---|
| ① 上线前（T0 前几天） | 钉钉应用与 P20 角色；P18 店铺与进线邮箱、测试连接；邮箱开始监听、只监听不入库；订单回补 90 天；真实知识导入；知识种子审核；处理说明 v1 发布并过回归；AI 门槛校准完成；P24 对接人与 SKU 归属；P22 动作映射按资质；公网入口与证书就绪但不开放 | `order-backfill`；`import-knowledge <表格> --dry-run` → 签收导入报告 → 正式导入；`import-knowledge --candidates <种子起草结果>`（种子候选进待审核）；`import-regression-cases <脱敏导出>`；P19 发布 v1 | 可分别撤回 |
| ② 备份 | 选定 T0；停 worker、写维护标记；整库备份 | `backup`（`docs/运维手册.md` 第 2 节） | — |
| ③ 售后登记表导入 | 试运行出报告，售后负责人核对后正式导入 | `import-aftersales <登记表> --dry-run` → 正式导入 | 整库恢复到 ② |
| ④ 邮件回放 | 回放 [T0−90 天, T0)，不跑 AI、不发通知，SLA 按当时时间；未回复的落「转人工 · 上线前来信」；T0 时未关闭工单的来信存附件；核对工单数与未回复数 | `mail-replay --t0 <T0> --confirm`（回放期间 `ticket.inbound_ready` 不发，落点见 2.5） | 整库恢复到 ② |
| ⑤ 上线补跑 | 最后一封客户来信在 T0 前 7 天内（核对不过时 48 小时）的补跑完整五步，结果只会是待审草稿或转人工；不补发超时通知 | `launch-rerun --window 7d`（或 `48h`）：逐封经 `ticket.applyTransition` 从「转人工 · 上线前来信」迁到分诊中（事件「上线补跑」），草稿来源 `launch_rerun`；进补跑队列 `ai.pipeline_backfill`，不占实时队列（4.1 ⓪，M-07）；可断点续跑 | 整库恢复到 ② |
| ⑥ 开放 | 恢复 worker；开放公网入口；海帆停用 | 去掉维护标记；caddy 打开公网站点 | 不再回退，只前滚修复 |
| ⑦ 上线后 | 资质到位的动作在 P22 从人工操作清单改为接口；自动发送按意图逐个放开（试运行 50% → 全量）；动作分级逐格升档；满 4 周复看「修改后」的判定 | P22、P19 操作；`ai.release_check` 每天通知满足条件的意图与格 | 放开与升档可随时降回 |

- `launch-rerun` 是新增子命令；`mail-replay` 沿用第一期的 `--t0`、`--confirm` 参数（旧稿写「加 `--until`」不对，S-22），只改落点（2.5）。两者都拒绝在回放没完成、worker 未停时运行。
- 恢复补跑与上线补跑共用流水线，草稿来源分开记（6.2）。
- 上线后新加店铺照第一期的写法（`order-backfill` 只补新店）。

**上线演练**（14 节）：在评测实例上用真实邮箱只读授权从头走 ② 到 ⑤，记录停机时长与核对结果；与 AI 门槛校准、海帆回信核对、知识种子共用同一次回放。演练用的命令与生产完全相同，只是目标环境为评测实例（`node deploy/deploy.mjs eval <子命令>`，评测实例作为部署脚本的第三个环境，写操作守卫与发信白名单照非生产环境）。演练同时测吞吐（M-07）：⑤ 补跑期间按真实来信的到达节奏注入实时来信，看实时来信的处理时延与两个队列的并发、数据库连接；流水线并发的起点（实时 4、补跑 2，4.1 ⓪）在这里定终值，回写本文。

**上线后的发版**（第 26 片）：

- 命令照 `docs/部署说明.md`；生产发版前部署脚本用新镜像跑 `release-pause-preview`，列出这次会暂停自动发送的意图与已升档的格，并用新镜像的计算段对这些意图预跑回归（C-04），操作人确认后才切换（4.4）。预跑过了的切换后不暂停；本次改了回归表结构时跳过预跑。确认前先看清单：要避开暂停就把结构化部分与关键词清单的改动攒到一起发，或改在来信少的时段发。
- 切换后 worker 启动即暂停变了且没预跑过的意图与格，并立即跑一次回归；进度在 P19 对应行（「暂停 · 回归 n / 5」，K27 ⑥；动作分级页签「暂按主管审批 · 回归 n / 5」，K30 ⑤），之后由 `ai.nightly_regression` 每晚重跑，连过 5 次自动恢复原档位。
- 暂停与恢复都通知客服主管（11.4），并写进动作分级与发送配置的变更记录。

**评测实例的命令**（第 25、36 片）：`seed-knowledge`（种子起草：按意图聚出高频问题，起草政策规则与问答候选，每条标来源工单与回信；可重跑、断点续跑，起草记录写审计，票 19 的 19-12）；`eval`（离线回归与门槛校准，输出 4.5 的报告）；`export-regression-cases`（脱敏后导出）。

### 先决条件

不阻塞开发：资质未到位的接口先按 Fake 开发与验收，上线时映射到人工操作清单，到位后改映射（⑦）。越早越好：积加（周期最长）、Shopify `write_orders`、163 开 SMTP、真实邮箱只读授权（门槛校准与演练都等它）。逐项跟踪接第一期待办 32「第二期」「第三期」两节（拆待办时合成一节）。

1. 积加开放平台：appId / appKey 申请人；服务器固定出口 IP 登记白名单；技术问题清单第 1–16 条答复（补单参数、「无需标发」、取消补发单、开通费用与沙箱、子账号与限流）；FSH 内部提供易仓服务商名称与 OMS 地址、是否开启实际费用回传。补单参数不可行时的退路：系统生成补发任务、坐席在积加界面手工建补单，其余环节照常（ADR 0002）。
2. SP-API：Feeds 退款、取消所需权限；处理报告延迟实测。
3. Shopify：自建应用加 `write_orders`；`read_all_orders`（影响 60 天以前订单的退款与累计消费）；一个开发店铺供写动作联调，并登记进开发测试环境的写操作白名单。
4. 17TRACK 账号与额度。
5. 亚马逊两个中转邮箱在卖家平台批准为发件人；Gmail 与 163 发往中转地址实测能否接收（SPF / DKIM，E-31）。
6. 163 企业邮箱：网易后台开 SMTP；实测「已发送」自动留存、每日发信上限、按 Message-ID 头搜索；防火墙放行 465 出站。P26 引用这一条。
7. Gmail：全域委派加 `gmail.send`；实测自定义 Message-ID 是否保留。
8. 公网子域名与证书（DNS-01 令牌）；钉钉内免登（主应用、工作台与手机审批）与 `DINGTALK_CORP_ID`；钉钉应用「可使用范围」包含全部审批人、安全设置加公网子域名；两家生产厂成员在钉钉的部门与人员。
9. SKU 与生产厂归属表、SKU 成本表；P23 责任比例与报备规则确认；标签库初始清单（Q-07）。
10. NewAPI：主备两个渠道与 `embed`、`rerank` 已实测可用（票 04、21）；上线前确认额度与限流。
11. 真实进线邮箱只读授权（Gmail 服务账号 `gmail.readonly` 与 Pub/Sub；163 各邮箱客户端授权码与 IMAP），两位标注人名单（票 11 的 11-8、11-9）。
12. 真实知识素材：各站点政策与补偿口径（Q-04）、前十个高频故障排查树（Q-09）、英语与西班牙语进展回复模板；Q-18 生产厂寄件是否需要客户电话（14 节「上线前确认」）。

### 要项目负责人安排的人和事（照 Leader 过审第七节）

- 客服主管：过目 12 个意图的适用条件；参与标注与知识候选审核；过目处理说明初稿时确认三处现行做法——正式发票怎么开、过保配件怎么收款、退货签收后怎么退款（票 20 Answer）。
- 一名资深坐席：标注。两位标注人各约 10 小时，两周内完成，标注开始前给名单。
- 人选：知识库负责人；销售对接人（P20）。
- 海帆：停用日期与停机时段（来信最少的时段）；确认回信是否进入进线邮箱「已发送」；停用时关掉自动回复、自动分配与定时发送。
- 外部接口资质：积加、亚马逊 SP-API、Shopify 应用、17TRACK、钉钉企业应用、域名与 DNS 令牌。
- 真实知识素材与真实进线邮箱只读授权（见先决条件 11、12）。
- 钉钉企业应用设置：请 IT 把全部审批人放进「可使用范围」，安全设置加公网子域名。
- Q-04、Q-18 两条业务口径在首次上线 ① 之前确认。
- 培训（14 节）：坐席、主管、售后负责人各 1 次，生产厂对接人 1 次（含手机端）。

### 待确认与风险

- 积加补单的异步确认时长与「已推送易仓且未缺货」的判定字段：决定补发的 SLA 与 R-SL-05 提示阈值；答复前积加 Fake 按假设实现。
- 亚马逊 Feeds 最长约 8 小时出结果，期间审批单保持执行中；P15 与工单上要把「执行中」写清楚，避免坐席重复操作。
- 163 企业邮箱的发信频率与每日上限、并发连接数：回复量大的店铺要实测；APPEND 与按头搜索另开的连接要短。
- 钉钉标准版每月 5,000 次调用：审批、SLA、工厂任务与手机审批的工作通知量明显增加；5 分钟合并压一部分，P26 配额卡监控，接近上限时提醒管理员。
- 开发测试环境接着真实店铺与真实邮箱：写操作守卫与发信白名单缺一不可。
- 公网入口是唯一攻击面：路径白名单、钉钉免登、会话来源标记三者缺一不可（ADR 0003）。
- 模型渠道：主模型单一上游；备用 `gemini-3.5-flash` 已被 Google 弃用、请求转到 3.6，型号再变会触发暂停与重跑（4.6）。
- 回放与门槛校准依赖真实邮箱授权与标注人，二者晚到会直接推迟上线（11-10）。
- 意图哈希触发暂停（4.4）：发版频繁时已放开的意图会经常短暂回到待审草稿。缓解：发版前部署脚本列出会暂停的意图与格，并用新镜像预跑回归，过了的不暂停（C-04）；关键词清单单独算哈希，只暂停硬规则层不过的意图；暂停后立即跑回归，再靠每晚回归恢复。改了回归表结构的那次发版跳过预跑，会全部暂停，这类发版要挑来信少的时段。
- 流水线吞吐（M-07）：上线补跑的 7 天积压与首日实时来信叠加，并发起点实时 4、补跑 2（数据库连接池 20）能否守住实时来信的 SLA，要在上线演练实测；不够时先加实时队列并发，再考虑把补跑放到夜间。
- 外部写动作的对账能力因接口而异（M-05）：亚马逊 Feeds 按 `feedId` 取处理报告对账，最长约 8 小时；Shopify 以幂等键与订单退款列表对账，`refundCreate` 在选定 API 版本上的幂等行为要实测（真实环境清单）；积加补单按客户单号查询。对账能力不足的动作，结果不明时一律落「核对后确认」，人工量取决于接口稳定性。
- 第二轮新增的四个界面状态已补画（第三轮，协调者定，PRD v2.53，D-43）：StatesApproval A6 补充小样「核对后确认」、StatesInbox I5 补充小样 ④「发送结果不明」与 ⑤「未发出 · 客户又来信」、StatesAdmin K21 补充小样 ④「回归样例 · 待标注」；截图 `assets/shots/spec-A6-核对后确认.png`、`spec-I5-发送结果不明.png`、`spec-I5-未发出-客户又来信.png`、`spec-K21-回归样例待标注.png`。I5 ① 的示例原因由「Gmail 接口超时」改为「Gmail 返回错误（503）」：超时按 M-05 属于结果不明，不走自动重试。
- PRD 6.1 已补两行（v2.53）：「（撤回之后 5 秒内）撤销撤回 → 待审批」（协调者定）；「分诊中 · 回复发出 → 等客户或等内部」（第三轮为提交段前提 ③ 补：系统外回复或重试中的回复在分诊中发出时，原表没有这一行，工单会停在分诊中，4.0；已报协调者）。
- PRD 第 9 节已补 E-35「动作或发信结果不明」（v2.53，协调者定），与 E-04、R-AP-05（明确失败时的自动重试）并列；发出前复核写进 6.1 补充说明 8。验收：AC-TK-34、35，AC-AP-34–36，AC-AI-51–53。
- `check` 与 `draft` 同一个模型，可能漏检自己写出的问题：门槛校准时与 `gemini-3.5-flash` 比三类问题的漏检率（4.5）。另一家明显更好时改 P25 配置即可，但那意味着全部来信的检查都发往境外上游，超出项目负责人目前同意的范围（备用起草与评测），要先问项目负责人。

### 实施切片（草案，拆待办时细化）

每片是端到端的纵向切片（后端 + 接口 + 页面 + 本片的通知 + 测试 + 截图核对），大小以一个代理一次做完并自验为准；按依赖先后排，「依赖」都完成后才开工，没有依赖关系的片可以并行。第二轮审阅重排（S-06、S-07）：旧第 1 片拆成第 1–4 片，旧第 9 片按执行线拆开，各片自带本片的通知，其余按大小拆分并重新编号（旧片号对照见表后）。

「覆盖的 PRD 条目」按 R-*、E-*、AC-* 逐条反查过：每条至少落在一片，第一期已有、本期行为不变的列在表后。拆待办时把这一列原样抄进待办的验收标准。

| 序 | 切片 | 主要内容 | 覆盖的 PRD 条目 | 依赖 |
|---|---|---|---|---|
| 1 | 去阶段与能力矩阵 | 2.1–2.3：删阶段机制、`factory_phase1` 与按阶段隐藏的入口；能力矩阵 32 行与 K17、`MATRIX` 同改，`settings.admin_phase2` 改名；契约里的导航 7 入口与 11.4 通知类型常量一次补齐；三个守护测试改读 10.1 / K17、4.1、11.4，删 17.1–17.3、重新合成 PRD | —（10.1、4.1、11.4 的常量，守护测试） | — |
| 2 | 工单状态机换代 | 2.4 状态枚举；2.5 全部：10 个状态与 6.1 完整迁移表（含回放用的显式行）、加列、`applyTransition(tx, …)` 并从 `index.ts` 导出、`isOpenStatus` 与命中已合并工单时改投合并目标（M-08）、两个部分索引重建、删 14 天规则、7 天关闭按进入时刻起算、关闭原因映射、流水线桩（原因码 `pipeline_stub`）、示例数据与 e2e、集成测试与 P04 / P05 文案；验收附第一期数据迁移映射表 | R-TK-05；AC-TK-03、07、17、18、25 | 1 |
| 3 | 事件扇出、队列策略与撤销队列 | 1.2：事件注册表与 `tx.publish`（`jobs.test.ts` 断言改写）、队列策略、加锁顺序；1.4：周期任务的重试分类、`core.periodic_run` 与 `$now`；1.3：不留痕迹撤销的应用级公共队列（`pagehide` 立即发出、残留补交、失败可重试），第一期「指定店铺」改用、`assignStore` 补 `request_id`；测试工具「两事务屏障」（Testing） | —（基础；1.2–1.4） | 1 |
| 4 | 通知投递、导航与组织基础 | 2.6：`org.notifyByRule` 选人、接收原因、`visibleTo` 对备用审批人放行、`core.sendNotification` 只发钉钉；导航 7 入口与角标、顶栏店铺切换与全局搜索；模块依赖方向的 lint（1.1）；工作日历三个函数与 `core.work_calendar` 版本（1.5，K22 页面在第 35 片）；G12 第四种；主应用钉钉内免登（3.3）；审计 `source` 字段（3.1，P27 显示在第 35 片） | R-CL-01、02 | 1、3 |
| 5 | 模型接入层 | 3.2、4.6：`integration.model_*` 表（`model_use` 带提示词版本与模式版本，M-10）、模型网关、主模型失败重试一次后这封改用备用、熔断只决定跳过主模型、429 按 `Retry-After` 退避（S-11）、渠道限速、调用记录与清理（1.6）、Fake 模型；提示词与模式只增不改，仓库里登记已发布版本的哈希并有测试；P25（含「实际 xxx」标黄）、P26 模型部分；`translate`、`summarize` 接到来信；本片通知 | R-LG-01 | 3、4 |
| 6 | 发信通道 | 3.5：发信记录与发送意图（M-05）、Gmail API 与 163 SMTP（APPEND、待发队列、K8 SMTP 字段与测试连接）、附件存储、Message-ID 与两个回复头、失败归类与退信关联；发送结果不明不自动重发（工单标记、通知发送人、人工确认「已发出」或「重新发送」）；`OutboundGate`（真正发出前复核新来信；系统替人发的才核对 `mailSeenBefore`，顺延上限 15 分钟，S-16）、`flush_outbox` 等恢复后第一轮同步再发；I5 ④ 发送结果不明（原型补充小样，v2.53）；本片通知；真实环境：Gmail 发信配额与自定义 Message-ID、163 已发送留存与每日上限 | R-ST-03；E-02、04、31、35；AC-TK-26、30、35 | 2、3、4 |
| 7 | 人工回复 | 3.6：编辑锁（按最后一次用户操作判超时）、回复类型与重复联系、中文写回复的译文与回译、手写回复的检查与核对凭证（S-15）、P19「渠道内容能力」页签（K16）与链接白名单、模板与店铺签名、认领与改派、等外部与每满 3 个工作日提醒、标记解决与标记无需回复（留痕迹撤销）；I5 ⑤ 未发出 · 客户又来信（正文填回回复框，原型补充小样，v2.53）；本片通知 | R-LG-03、R-SL-09、R-TK-03、06；E-12、22；AC-TK-01、05、06、15、27、33、34；AC-AI-06、07、09、20、21 | 5、6 |
| 8 | 流水线骨架与短路 | 4.0：计算段与提交段（提交时锁工单核对三条业务前提，不比 `version`；每种丢弃的去向与 `ai.triage_watchdog` 兜底；提交时复核发送方式）、`ai.pipeline_run`、实时与补跑两个队列与并发起点（M-07）；4.1 ① 短路全套（生产厂与其他供应商、客户自动回复、退信、平台通知、营销归档与 5 秒撤销、致谢与确认、无法处理的内容与语言检测）；② 关键词清单与 P19「风险信号」页签（K15）、安全事故系统标签与去掉（填原因）；不可信段与注入嫌疑标记、R-CK 计数与通知（S-12）；本片通知 | R-FT-06；E-16、27；AC-TK-20、21、29、31、32；AC-AI-35、36、37、42、52 | 2、3、5 |
| 9 | 分诊 | 4.1 ③a `triage`（首封或还没有摘要时用原文，C-03）、③b 代码判定（「冲突」「不确定」的可判定条件、物流停滞 5 天改判、意图规则按渠道转人工，S-14）、分析结果与 P03 AI 分析卡、转人工原因与横幅（I29）、降级与「AI 未处理」（1、5、15 分钟重试）、恢复补跑（进补跑队列）、P26 模型熔断卡「排队等 AI 的来信」行、改意图；删流水线桩与 `pipeline_stub`；本片通知 | R-AI-02、03；E-03；AC-AI-13、15、16、30、33、34、50 | 8 |
| 10 | pgvector 镜像与备份恢复 | 3.7「pgvector」：`deploy/postgres/Dockerfile`、`docker-compose.dev.yml`、CI 三处换成带 pgvector 的同版本镜像，迁移 `CREATE EXTENSION vector`；真实环境验收「带向量列与附件卷的整库备份与恢复」（S-19） | —（基础） | 1 |
| 11 | 知识库 | 3.7：P16 全部、统一「待审核」队列与审核流、检索（过滤 + `embed` + `rerank`）、有效期与提醒、`import-knowledge`、FAQ 候选（✦ 起草问答）、知识缺口清单与三类来源、`ai.knowledge_weekly` 聚类起草；本片通知 | R-KB-01、02、03、04；AC-AI-38、39、40、46 | 5、9、10 |
| 12 | 起草与检查 | 4.1 ③c 预取与补查、④ `draft`（3 版或 1 版 + 原因；推荐版由纯函数选，C-03）、依据与事实芯片（4.3）、⑤ `check` 与改写一次、不可信段、置信度、发送方式判定五条（自动发送先只判不发）、风险工单的预先起草、备用模型出的草稿一律待审 | R-DF-01、R-LG-02、04、R-SD-01、05；E-23；AC-AI-01、14、41、43 | 7、9、11 |
| 13 | 草稿审阅 | P01 / P02 草稿区：采纳与修改、换一版（上限 5 版）、让 AI 起草（流式、停止即丢弃）、拒绝与原因、新来信使草稿失效；3.8 草稿状态 × 触发 × 采纳率计法逐行对 R-SD-04，下层的最终处置经事件回到 `ai`（M-02）；发送接口要核对凭证（S-15）；✦ 标识与确认人审计；本片通知 | R-AI-01、R-DF-02、03、R-SD-04；E-11；AC-AI-03、04、05、08、10、17、18、19 | 12 |
| 14 | 统一动作与人工操作清单 | 6.1–6.2：10 个动作的接口与 Fake（含「已生效但响应前断开」注入）、写操作守卫（1.7）、意图记录与对账（`integration.action_attempt`、`reconcile`，M-05）、幂等键 = 审批项 id + 人工重试序号（S-18）；P22 映射与风险等级；人工操作清单框架、四种类型（含「核对后确认」，界面照 A6 补充小样，v2.53）与 P15 页签；积加与 17TRACK 连接状态；本片通知；真实环境：Shopify `refundCreate` 在选定 API 版本上的幂等 | R-AP-08；E-01、33；AC-AP-11 | 3、4 |
| 15 | 主管审批：提交与审批 | 5.1：只含动作的审批单（含报备的在第 17 片）；提交（I8、I20，`request_id` 与 `version`），每张工单同时只一张工单来源的未结束审批单（第二张 409，S-09），审批项相对草稿改没改（`actions_modified`，S-21）；审批人与备用审批人、时限与剩 1 小时提醒与超时、处理锁；驳回（不留痕迹）与撤回（留痕迹，撤销回到待审批，工单随之回到待审批，PRD 6.1 v2.53，A8）；进展回复随审批一起发出与「赶不上 SLA」（R-SL-05）；P15「待我审批」「我发起的」；本片通知 | R-AP-01、02、03、07、R-SL-05；E-08、09、25、28；AC-TK-12；AC-AP-06、07、17、18、20、23、36；AC-AI-47、48、49 | 13、14 |
| 16 | 主管审批：执行与回填 | 5.1：按顺序执行、自动重试 3 次与对账（结果不明：退款与建出库单转「核对后确认」，「确认未生效，重试」二次确认并带 `confirmedRetry`；无害的三种自动重试）、E-01 排队与恢复后按序执行、绑定回复全部成功后发出与「暂停待确认」、执行失败标记；人工操作清单回填与核对（金额不一致要差异说明、原审批人确认）；「发出后 · 不需审批」组（订单备注、查件，等外部 · 承运商查件预选）；本片通知 | R-AP-04、05、06；E-01、05、18、35；AC-AP-05、08、09、12、13、14、19、22、34、35 | 15 |
| 17 | 售后：建单、确认与报备 | 3.10：路径 A（I21，`extract` 预填）、路径 B（`createPathB`，由提交审批调用）、排查两轮自动建单、P07 手工新建；P08 确认（`assess` 建议、改判理由）；含报备的审批单与「确认并提交」；退回继续排查、终止（只列已发生费用）、改地址（E-10）、亚马逊收件人取不到时必填（E-34）、索赔；P07 台账完整版与导出、P23 售后规则；本片通知 | R-AS-01、02、03、05、R-FL-01、03、04；E-10、34；AC-AS-01、02、03、16、25、27、29、32、36、37；AC-AP-01、02、03、10、15、21 | 16 |
| 18 | 售后执行线：易仓有货与调整安装方式 | 6.5：易仓有货（积加补单、补单回执、单号回传）；调整安装方式（发送指导、等客户反馈 7 天、未解决改寄配件）；回复客户环节（`ticket.setAftersalesFlags`、`ai` 起草含单号的回复、「单号回复客户」完成判定）；本片通知 | R-AS-04；AC-AS-04、38；AC-AP-04；AC-AI-32 | 17 |
| 19 | 售后执行线：退款或部分补偿 | 6.5：退款与部分补偿经审批执行、部分补偿记额外赔偿、退货退款按高风险动作审批；原币与折算美元；本片通知 | R-FL-02、06 | 17 |
| 20 | 公网入口与工厂工作台 | 3.11：`portal.html` 的 `/factory/*`、公网钉钉内免登与会话 Cookie `forcome_portal_session`、路径白名单与隔离（越权记审计）；P24 生产厂与对接人、`import-factory-data`；工厂任务框架（截止与自动催办、手动催办、退回）、留言线程、P21 框架与按 SKU 派单；本片通知（钉钉工作通知带链接）；真实环境：公网 Cookie 在钉钉内置浏览器（手机与电脑）里的表现 | R-FT-01、02、04、05、07、08、09；E-07、24；AC-AS-08、14、15、23、26、30 | 4、17 |
| 21 | 售后执行线：易仓无货 | 6.5、6.8：询价（✦ 报价参考为历史统计）、报价、退回报价（报备撤回）、无法供货、快递费用报备、寄件与单号、实际运费回填与超额补充报备；缺货切换（先清单取消原补单，确认后切易仓无货、原报备作废）；P07 批量催办；终止时取消工厂任务；本片通知 | R-FT-03、R-FL-05；E-06、17、29；AC-AS-05、06、07、20、28、31、33；AC-AP-16 | 18、20 |
| 22 | 协商与结算 | 6.6、6.7：比例协商（≤ 3 轮、待升级、录入最终比例）、P12；内部结算（月末批次与提前批次、生产厂确认与异议、冲销）、P14 与导出；历史导入的单不进批次；本片通知 | R-AS-06、07；E-19、26、30；AC-AS-09、10、11、12、13、17、18、19、21、24、39 | 17、20 |
| 23 | 手机审批 | 5.5：`portal.html` 的 `/approve/*`、`/api/mobile/*` 白名单、AM1–AM8（批准带 `confirmedIrreversible`，驳回走不留痕迹的队列）、审批类通知链接落手机页 | AC-AP-27 | 16、20 |
| 24 | 处理说明与版本 | 4.4：P19 处理说明（K21）编辑、版本与回滚、发布二次确认；结构化部分哈希（含提示词与模式的内容哈希）与关键词清单单独的哈希；本周修改建议 | R-KB-05 | 12 |
| 25 | 评测实例与回归 | 4.5、4.6：评测实例环境 `eval`（部署脚本第三个环境）；回归样例（来源、脱敏副本、「待标注」与标注抽屉：期望值按工单实际处置预填，K21 补充小样 ④，v2.53）、回归运行只调计算段、`judge` 与评分细则、质量层基线（`judge` 型号变了重算并通知，期间「待重算」、不放开新意图）、两道门、暂停与每晚重跑、暂停进度在 P19 对应行、关键词清单变了对全部意图跑硬规则层；备用的硬规则层与 P25 标记；`eval`、`export-regression-cases`、`import-regression-cases`（含 `check` 跨模型对比）；本片通知 | R-SD-06；AC-AI-44、53 | 24 |
| 26 | 发版前预览与预跑 | 4.4「生产发版前确认」：部署脚本用新镜像跑 `release-pause-preview`，对哈希变了的意图预跑回归（只读样例、只写回归结果；本次改了回归表结构时跳过，C-04），打印清单、确认后才切换、`--accept-pauses`、确认写审计；预跑过了的切换后不暂停 | —（4.4） | 25 |
| 27 | 自动发送 | 4.7：发送配置三态（`ai.send_config` 按意图，店铺可单独降回，R-ST-05）与变更记录（`ai.send_config_change`）、不自动发送条件的开关（R-SD-07）、放开条件计算与每日通知、发出前排队与截下（到点前提：邮箱同步 15 分钟上限、编辑锁、工单已被人处理 `cancelled_superseded`；发出前复核新来信）、试运行分流、注入嫌疑的工单永不自动发送；P19「发送方式与阈值」页签；本片通知 | R-SD-02、07、08、R-ST-04、05；AC-AI-02、11、22、23、27、28、51 | 13、25 |
| 28 | 自动发送的熔断与抽检 | 4.7：按意图熔断与降回、熔断后重新放开的条件；`ai.pick_samples` 09:30 抽检（先做自动发送那一半）、抽检与更正（转人工 · 抽检需更正、✦ 起草更正）、定向抽检；本片通知 | R-SD-03；AC-AI-12、24、25、26、29 | 27 |
| 29 | 一步确认 | 5.2、5.3：`approval.action_tier` 与变更记录、P19「动作分级」页签（K30，锁定的格）、升档条件与通知、一步确认的服务端校验与 5 分钟待执行、撤销、`approval.due_executions` 到点执行（到点检查不过或邮箱 15 分钟仍未同步，转主管审批并通知确认人，S-17、S-16）、格行加锁、新来信取消执行、发布处理说明时格一起暂停；本片通知 | R-AP-09；AC-AP-24、26、28、29、31、32、33 | 16、25 |
| 30 | 一步确认的熔断与抽检 | 5.2、5.4、5.6：格的熔断（撤销与抽检标注时顺带算该格，每小时兜底，C-01）与降回、事后抽检并进 09:30 那一条、P15 里的一步确认（售后负责人只读）；本片通知 | AC-AP-25、30 | 28、29 |
| 31 | 工单其余功能 | 3.6：合并（已合并终态、合并时未回复的来信计未达标）、手工新建、重开与关闭（关闭为留痕迹撤销）、标签与标签库、内部备注、优先级、P04 批量操作与导出、P05 导出记录；本片通知 | R-TG-01、R-TK-04、R-SL-07；AC-TK-08、10、16 | 7 |
| 32 | 未归属店铺、推荐与客户档案 | 3.6：推荐店铺与自动归属（弱依据只对上一个店铺才推荐）、推荐负责人（纯函数，确认写审计）、P06 客户档案（身份合并与拆分、已确认身份、累计消费、历史摘要）与导出；本片通知 | R-ST-02、07；E-13；AC-TK-11、28；AC-AI-45 | 7、12 |
| 33 | SLA 提醒、兜底进展回复与成员停用 | SLA 剩 2 小时与超时的实时提醒；`ticket` 只发通用的「SLA 剩 2 小时仍未回复」事件，`ai` 看草稿与审批状态后兜底起草进展回复（S-08）；成员停用的改派级联到审批人、备用审批人与处理锁，P20 完整版（备用审批人、销售对接人）；本片通知 | E-21；AC-AI-31；AC-ST-02、05 | 13、16 |
| 34 | 通知中心与合并规则 | 2.6：通知中心页（站内通知列表、已读、跳转）、钉钉工作通知 5 分钟合并规则 | —（11.4） | 4 |
| 35 | 报表与运维页 | P17 完整版（标签筛选、工厂承担与结算进度、AI 指标、两项指标对比与导出）；P26 全部卡片（含钉钉配额）；P27「来源」列写入口加 IP（业务取舍第 9 条）：P27 展开行 meta「来源 IP」与守护测试 `p27-copy`、`shot_phase1` 快照一起改；SLA 设置（K22，工作时间按版本保存）；本片通知 | AC-ST-07 | 22、28、30 |
| 36 | 上线命令与演练 | 「首次上线」：`mail-replay`（沿用 `--t0`、`--confirm`，只改落点）、`launch-rerun`、`seed-knowledge`，随本片改 `docs/部署说明.md`；真实环境验收矩阵；上线演练（停机时长、补跑与实时来信并行时的吞吐、两个队列并发的终值） | AC-GL-01、02 | 全部 |

- 第一期已有、本期行为不变的条目，不单列一片，各片改到相关代码时保持它们的测试通过：R-AS-08、R-SL-01、02、03、04、08、R-ST-01、06、R-TK-01、02、07、08；E-14、15、20、32；AC-TK-02、04、09、13、14、19、22、23、24；AC-AS-22、34、35；AC-RP-01、02、03、04、05、06、07、08、09、10；AC-ST-01、03、04、06、08。R-SL-06 已删（D-41 ①）。
- 旧片号对照（`review-01.md` 与第一轮 Comments 用的是旧片号）：1 → 1–4；2 → 5；3 → 6、7；4 → 8、9；5 → 10、11；6 → 12、13；7 → 14；8 → 15、16（含报备的审批单移到 17）；9 → 17、18、19、21；10 → 20；11 → 22；12 → 24、25、26（评测实例从旧 18 移来）；13 → 27、28；14 → 29、30；15 → 23；16 → 31、32、33；17 → 34、35（其余通知随各片）；18 → 36。
- 起点数值（口径 #19–#22：模型熔断的次数、失败率与半开时长，渠道限速每分钟 120 次，`rerank` 召回 50 取 8 与默认开，知识去重阈值 0.88；1.4 扫描每轮 200 / 500 条；流水线并发实时 4、补跑 2）先按本文开发。拆待办时每个数值都在所属待办里留出实测或校准的位置：在哪个环境、用什么数据测、怎么判定、谁定终值；结果回写本文与对应 ADR。

### 本规格新定的技术口径

回写 ADR 的修订统一标「2026-12-04 第四批」。

| # | 定了什么 | 依据 | 回写到 |
|---|---|---|---|
| 1 | 模块自上而下 `ai → approval → aftersales → ticket → channel → order、factory、knowledge → org → core、integration`（`A → B` 为 A 依赖 B，与 ADR 0005 记号一致；旧稿箭头画反，S-01），反方向用事件或端口注入；跨模块同事务的用例放最上层，上层只做编排，业务规则留在各模块的函数里（接受外层事务）；售后几片若编排之外的售后规则进了 `approval`，改用端口注入并回写；lint 强制 | ADR 0005 边界规则只禁止跨表读写，没定方向；第一期实际依赖已符合；避免循环 | ADR 0005 |
| 2 | 阶段机制在第 1 片一次去掉；守护测试改读 10.1 / K17、4.1、11.4 后删 17.1–17.3 | 规-05、ADR 0010 第三批修订把「何时」留给规格 | ADR 0010 |
| 3 | 撤销窗口两种做法（不留痕迹的客户端延后提交：应用级队列、离开页面时 `keepalive` 立即发出、残留补交、失败提示并可重试带同一个 `request_id`；留痕迹的服务端立即生效 + 补偿迁移），各自适用清单；撤回审批单归留痕迹一类，对外后续等撤销期满再发（第二轮审阅改）；第一期「指定店铺」第 3 片改成同一行为 | 6.3「不留任何痕迹」、prd_c P15 操作表与第一期两种已有写法；S-22 | ADR 0008 |
| 4 | 扫描任务的名字、周期与每轮上限（1.4 表），抢占用条件更新，执行另排单例任务；09:30 两类抽检由 `ai.pick_samples` 一起挑、发一条通知；每分钟的扫描不重试，低频的重试 3 次，周期任务按业务日期幂等（`core.periodic_run`），SQL 里的时间用 `$now` | 规-20、ADR 0008 第三批修订留给规格；S-02 | ADR 0008 |
| 5 | 外部调用记录保留 90 天、模型调用元数据长期、正文 30 天，每日清理任务 | 规-15、ADR 0012 第二批修订 | ADR 0009、0012 |
| 6 | 已归档来信的 30 天只是可查、可恢复的窗口，原文长期保留 | 规-16、ADR 0004 | ADR 0004；PRD 11.1 消息「归档」措辞 |
| 7 | 订单备注与查件同属「发出后 · 不需审批」组，随所在回复发出后由 `approval` 执行 | 规-17、ADR 0009 第三批修订 | ADR 0009 |
| 8 | 公网构建入口 `portal.html`，路由组 `/factory/*`、`/approve/*`，按通知目标或角色落组 | 规-18、ADR 0007 第三批修订 | ADR 0007 |
| 9 | 公网会话 Cookie `forcome_portal_session`（公网子域名、HttpOnly、Secure、SameSite=Lax、24 小时无操作过期），`origin` 三值，按前缀强制，与内网 Cookie 并存 | 规-18、ADR 0010 第三批修订 | ADR 0010、0003 |
| 10 | 审计加 `source` 字段五值；P27「来源」列写入口加 IP | 规-19、ADR 0003 第 57 行 | PRD 11.1 AuditLog；ADR 0003 |
| 11 | 改写与重新起草归 `draft` 用途，单次时限写在代码里；界面一档另加中文写回复的译文与回译 30 秒、I21 `extract` 15 秒 | 规-12、ADR 0012 两档时限 | ADR 0012 |
| 12 | 会暂停自动发送与已升档格的改动清单（含 K24 进展回复模板）；意图哈希 = 结构化部分 + 提示词与模式的内容哈希，关键词清单单独一个哈希、变了对全部意图跑硬规则层、只暂停不过的；生产发版前部署脚本比对哈希、用新镜像预跑回归、列出会暂停的意图与格、确认后才继续；暂停后的回归进度在 P19 对应行 | 规-11；第一轮审阅；S-21、C-04、M-10 | ADR 0012、0013、0014 |
| 13 | 实际型号变化：主模型等同改模型；备用变了重跑备用的硬规则层，不过则停用备用；硬规则层只对 `triage`、`draft`、`check` 的备用，P25 标「硬规则层已过 · 日期」/「未过 · 已停用」与「实际 xxx」 | 规-10、ADR 0012 修订、业务取舍第 6 条 | ADR 0012 |
| 14 | 硬规则层补表情（亚马逊）与电话号码（所有渠道，PRD R-CK，S-13）；电话用 `libphonenumber-js`，表情用 `Extended_Pictographic` 正则 + 颜文字清单 | 规-03、票 17 | ADR 0014 |
| 15 | 进展回复作为流程键 `progress_reply` 有自己的回归样例；K24 进展回复模板就是它的处理说明 | 规-07、业务取舍第 3 条 | ADR 0014 |
| 16 | 批发联系的时限写在 P19「批发与合作」处理说明正文里，不另设配置项 | 规-02；处理说明本来就写「何时给哪种方案」 | — |
| 17 | 「上线前来信」横幅做在配置开关后面、默认关，原型等核对结果再画 | 规-04 | — |
| 18 | 弱依据只对上一个店铺才推荐；对上多个店铺视为依据不足 | 规-08（与 I33 ③ 一致） | PRD R-ST-02（v2.52） |
| 19 | 模型熔断：5 分钟内失败 ≥ 5 次且失败率 ≥ 50% 打开，30 分钟后半开；计失败的错误类型 | ADR 0012 只定了「按用途 × 模型」 | ADR 0012 |
| 20 | 每个渠道自己限速，起点每分钟 120 次，批量任务用一半 | ADR 0012「对每个渠道自己限速」没有数值 | ADR 0012 |
| 21 | `rerank` 默认开，召回 50 取 8，门槛校准时比较开关两种效果再定 | ADR 0012 第三批修订把 `rerank` 的取舍留给规格 | ADR 0012（0014 不写数值，S-22） |
| 22 | 知识候选去重的相似度阈值起点 0.88，校准后定 | 票 19「去重」没有数值 | ADR 0014 |
| 23 | 处理锁、编辑锁都用「最后一次用户操作时刻」判超时，心跳只证明在线；审批与草稿提交用 `version` + `request_id` | R-TK-06、R-AP-03（第一期没有编辑锁，旧稿写「第一期写法」不对，S-22） | ADR 0008 |
| 24 | 一步确认的服务端校验清单与事务边界、撤销与扫描的竞争规则（5.2、5.3） | R-AP-09、D-40、D-41 ④–⑦ | ADR 0008、0014 |
| 25 | 不可逆动作批准要带 `confirmedIrreversible`，手机与电脑一致 | AM 批准确认、6.3 | ADR 0010 |
| 26 | 评测实例作为部署脚本的第三个环境 `eval`，守卫照非生产 | 票 11、ADR 0004 第三批修订 | ADR 0013 |
| 27 | 上线补跑子命令 `launch-rerun --window`（`7d` 或 `48h`）；`mail-replay` 沿用 `--t0`、`--confirm`，只改落点 | 14 节 ④⑤、票 10；S-22 | ADR 0013；`docs/部署说明.md` 随第 36 片 |
| 28 | 模型网关在 `integration`；全部有提示词的用途在 `ai`（`knowledge` 用途的周任务也在 `ai`，结果写回 `knowledge`） | ADR 0012「接入层在 integration」；依赖方向 | ADR 0005、0012 |
| 29 | 草稿依据：事实编号由代码生成，句子到依据的标注由代码校验存在与取值一致，落 `ai.draft.basis` | ADR 0014 修订（动作声明出处）推广到事实 | ADR 0014 |
| 30 | 试运行分流 `sha256(工单号)` 首字节奇偶 | 票 17「确定性哈希」没定算法 | ADR 0014 |
| 31 | `check` 与 `draft` 同模型：门槛校准时与 `gemini-3.5-flash` 比三类问题的漏检率，写进校准报告；改用另一家要先问项目负责人 | 第一轮审阅 | ADR 0012、0014 |
| 32 | 上层模块的跨模块用例只做编排（见 #1）；09:30 抽检、路径 B 建单是样例 | 第一轮审阅 | ADR 0005 |
| 33 | 流水线分计算段与提交段：计算段输入事实快照、输出结构化结果，不写库、不调适配器；提交段在一个事务里锁工单，核对三条业务前提（仍在分诊中、仍是最后一封未回复的客户来信、计算开始之后没有我方回复发出），不比整行 `version`，任一不过才丢弃（第三轮改，见 #58）；回归、评测、上线补跑试算、发版前预跑只调计算段，生产禁 Fake 不动 | 第二轮审阅 M-06、M-04 | ADR 0014、0012 |
| 34 | 草稿上的用例全部由 `ai` 编排，下层的最终处置经事件回到 `ai`；3.8 草稿状态 × 触发 × 采纳率计法表；发送接口要核对凭证（无状态签名令牌：正文哈希、检查结果、已核对标记，10 分钟有效） | M-02、S-15 | ADR 0005、0014 |
| 35 | 事件扇出用代码里的订阅注册表：组装根声明「事件 → 订阅队列」，每个订阅方一个队列「模块.on_事件」，`tx.publish` 在业务事务里逐队列发送；不用 pg-boss 的 `publish / subscribe`；成员停用沿用 `org.member_disabled` | M-01（C-05 不采纳）、S-22 | ADR 0008 |
| 36 | 「同一对象只处理一次」靠数据库唯一约束与条件更新，不靠 `singletonKey`；对象执行任务用 `singleton`，扫描用 `stately` | S-10 | ADR 0008 |
| 37 | 外部写动作先记意图再调用，重试前先对账；对账查不到时，退款与建售后出库单转「核对后确认」清单，改地址、取消、订单备注可自动重试；发信结果不明不自动重发：工单标「发送结果不明」，通知发送人（自动发送时通知工单负责人，没有负责人通知客服主管），人工确认「已发出」或「重新发送」 | M-05 | ADR 0009 |
| 38 | 幂等键 = 审批项 id + 人工重试序号：自动重试复用，人工重试在确认上一次没生效后换新键 | S-18 | ADR 0009 |
| 39 | 流水线两个队列：实时 `ai.pipeline` 每个 worker 并发 4、补跑 `ai.pipeline_backfill` 并发 2，都按工单 `singleton`（跨工单并行、同一工单串行）；起点值，演练定终值 | M-07 | ADR 0008 |
| 40 | 通知选人归 `org.notifyByRule`，`core` 只投递；每条通知记接收原因，备用审批人不按店铺范围过滤；支持只发钉钉 | M-09 | ADR 0005 |
| 41 | `model_use` 记提示词版本与模式版本；提示词与模式只增不改，仓库测试核对已发布版本的登记哈希；运行时哈希不符按会暂停的改动处理、通知管理员，不让启动失败 | M-10 | ADR 0012、0014 |
| 42 | 主模型失败先重试一次，仍失败这封改用备用（备用出的草稿一律待审）；熔断只决定跳过主模型；429 计失败、按 `Retry-After` 退避 | S-11 | ADR 0012 |
| 43 | 客户可控的文本（正文、主题、发件人名、附件名、订单备注等）一律放进不可信段；工单标注入嫌疑，这类工单永不自动发送；计数与通知照 R-CK | S-12 | ADR 0014 |
| 44 | 「冲突」「不确定」写成代码可判定的条件；去掉 PRD 没有的一致性系数 | S-14 | ADR 0014 |
| 45 | 真正发出前复核有没有新的客户来信（所有发信）；系统替人做的——一步确认到点执行、自动发送、绑定回复——还要求「该邮箱已同步到执行时刻」（`mailSeenBefore`），否则顺延，上限 15 分钟，到了上限分别转主管审批、转待审草稿、暂停待确认；坐席手动发送不核对邮箱同步（第三轮补上限与范围） | S-16 | ADR 0008、0009 |
| 46 | 一步确认到点检查不过，转主管审批并通知确认人（与降回同）；确认时 `FOR SHARE`、降回与暂停时 `FOR UPDATE` 锁格行；格状态每次读库、不加缓存 | S-17、C-06 | ADR 0008 |
| 47 | `applyTransition` 带外层事务；每张工单同时只一张工单来源的未结束审批单（部分唯一索引，第二张 409），售后来源的不算 | S-09 | ADR 0008 |
| 48 | 加锁顺序：工单 → 售后单 → 审批单 → 草稿，同类多行按 id 升序 | C-02 | ADR 0008 |
| 49 | 7 天自动关闭从进入等客户或已解决的时刻起算（`status_change_due_at`） | S-04（协调者定） | PRD R-TK-05、6.1（v2.52 技术澄清） |
| 50 | 放开门与升档门的数据：审批单记审批项相对草稿改没改、`ai.send_config_change`、回归样例「待标注」与标注入口；`judge` 型号变了重算基线并通知管理员，期间质量层「待重算」、不放开新意图 | S-21 | ADR 0012、0014；PRD 11.1（v2.52） |
| 51 | 工作时间按版本保存，算时限取起算时刻生效的版本，已算出的截止时刻不重算 | S-03 | PRD 11.1 工作时间（v2.52） |
| 52 | `assess` 与 `draft`、`extract` 一样不读附件与图片 | S-22；D-41 ⑮ | ADR 0012；PRD D-41 ⑮（v2.52） |
| 53 | 长期回归样例存脱敏副本，是 ADR 0004「不设脱敏」的例外 | S-22；票 11 的 11-8（项目负责人已批） | ADR 0004 |
| 54 | 动作分级的格在撤销与抽检标注时顺带算熔断，每小时任务兜底 | C-01 | ADR 0008 |
| 55 | 首封来信或还没有摘要时，分诊直接用来信原文；「推荐版」由纯函数按票 18 的技术规则选 | C-03 | ADR 0014 |
| 56 | 生产发版前用新镜像的计算段对哈希变了的意图预跑回归（只读样例、只写回归结果），过了的切换后不暂停；改了回归表结构时跳过 | C-04 | ADR 0012、0013 |
| 57 | 流水线桩用自己的原因码 `pipeline_stub`，恢复补跑不取 | S-05 | — |
| 58 | 流水线提交段核对三条业务前提，不比整行 `version`，与计算期间的无关改动并存；提交时复核发送方式里会变的几项，变了改待审草稿；每种丢弃写明去向，`ai.triage_watchdog` 兜底（分诊中满 15 分钟没人接 → 补排一次 → 转人工 `ai_unprocessed`） | 第三轮（协调者定） | ADR 0014 |
| 59 | 凡「核对不过就丢弃、取消、顺延」的地方逐处写明之后由谁在什么时候接着处理（5.3 去向表）；顺延一律设上限，到了上限交给人 | 第三轮（协调者要求） | ADR 0008 |
| 60 | 自动发送到点核对「工单已被人处理」（排队后我方已有回复发出、已转人工、合并、关闭）→ `cancelled_superseded`，不重复回复；坐席直接转人工时同一事务取消排队 | 第三轮 | ADR 0008 |
| 61 | 会真的再做一次的两处——发信「重新发送」、动作「确认未生效，重试」——服务端要求请求体带确认标记（`confirmedResend`、`confirmedRetry`），没有就返回 400，与不可逆批准的 `confirmedIrreversible` 同一写法 | 第三轮 | ADR 0009 |

### 业务取舍的决定（2026-12-04）

协调者 2026-12-04 第一轮审阅定了第 1–9、11 条（下文凡写「协调者定」的，都是协调者的决定，不是项目负责人的），第 10 条未定。PRD 与原型照改（v2.52，D-42），本文各节已同步（括号里写落在哪）。

1. 一步确认单在 P15「已处理」里对售后负责人可见、只读：一步确认的格都是只含动作的单，R-AP-02 里售后负责人本来就是这类单的审批人；抽检操作（合格 / 需更正）只有客服主管能做。（规-01；5.6）
2. 一步确认的抽检不另发提醒，并进现有 09:30 那一条：「今日待抽检：自动发送 N 封 · 一步确认 M 单」，哪一半为 0 就不写哪一半。（规-01；1.4、5.6）
3. K24 进展回复模板改动后，第 13 行已放开的自动发送暂停并自动跑回归，过了恢复：模板就是 `progress_reply` 的处理说明，与 R-SD-06 同一口径。（规-07；4.4、4.5）
4. P19「发送方式与阈值」第 13 行与意图行一样写回归 n / 5；处理说明页签仍只列 12 个意图。（规-07；4.5）
5. R-ST-02 改为「弱依据只对上一个店铺时才推荐，对上多个视为依据不足」，与 I33 ③ 一致。（规-08；3.6）
6. P25：备用模型旁标「硬规则层已过 · 日期」或「未过 · 已停用」；响应返回的实际型号与配置名不一致时，在模型名下写「实际 xxx」并标黄。硬规则层只覆盖回信流水线，所以只有 triage、draft、check 三行的备用有这个标记。（规-10；4.6）
7. P26 模型熔断卡里加一行「排队等 AI 的来信 N 封 · 最早 hh:mm」，没有积压时不显示，不新开卡；G10 ⑭「AI 起草暂不可用」指向「P26 · 模型调用」的指引由此成立。（规-13；3.8）
8. 不加：K26 只管外部接口，不加「系统 NewAPI」筛选；P25「查看失败记录」落到 P26 外部调用记录里该用途的模型调用，带用途筛选（PRD P25 去掉「带系统 NewAPI」）。（规-14）
9. P27 的「来源 IP」一列改为「来源」，写入口（内网、手机审批、工厂工作台、系统）加 IP；部署命令写「部署命令」。（规-19；3.1）
10. **未定**：「上线前来信」横幅的原型。配置开关默认关，等海帆回信核对结果再画（7 节，口径 #17）。（规-04）
11. G12 加第四种被拒：只有生产厂对接人角色的成员在内网扫码登录，沿用「未分配角色」那张卡的结构——标题「请在钉钉手机端打开」，说明「你的角色是生产厂对接人，请在钉钉手机端从「工作台」打开「工厂工作台」。」，按钮「返回登录页」。（新发现；2.1）

### 第二轮审阅的决定（2026-12-04）

独立审阅 `review-01.md` 38 条，逐条处置见该文件末尾「处置」一节。下面是协调者在第二轮定的、带业务性质或改了审阅建议做法的（括号里写依据与落点）：

1. 流水线分计算段与提交段，作为第 4 节的总原则；回归、评测、上线补跑试算与发版前预跑只调计算段，生产禁 Fake 的守卫不动。（M-06、M-04；4.0。提交段的核对第三轮改为三条业务前提，见下一节第 1 条）
2. 草稿上的用例全部由 `ai` 编排，最终处置经事件回到 `ai`；3.8 加草稿状态 × 触发 × 采纳率计法的表；发送接口要核对凭证并入这一条。（M-02、S-15；1.1、3.8）
3. 事件扇出用代码里的订阅注册表，不用 pg-boss 的 `publish / subscribe`；`org.member_deactivated` 并入已有的 `org.member_disabled`。（M-01，C-05 不采纳；1.2）
4. 外部写动作先记意图、重试前先对账。对账查不到时：退款与建售后出库单不自动重提，转「核对后确认」清单（「已生效」或「确认未生效，重试」）；改地址、取消、订单备注可自动重试。发信结果不明不自动重发：工单标「发送结果不明」，通知发送人（自动发送时通知工单负责人，没有负责人通知客服主管），人工确认「已发出」或「重新发送」；抄送对账是以后的增强。（M-05；1.2、3.5、5.1）
5. 实时与补跑两个队列，跨工单并行、同一工单串行；并发起点实时 4、补跑 2，演练时调。（M-07；4.1 ⓪）
6. 通知选人归 `org`。（M-09；2.6、3.3）
7. `model_use` 记提示词版本与模式版本，提示词与模式只增不改；仓库测试核对已发布版本的登记哈希；运行时哈希不符按会暂停的改动处理，不让启动失败。（M-10；3.2、4.4）
8. 7 天自动关闭从进入等客户 / 已解决的时刻起算，PRD R-TK-05 在 v2.52 版本行写技术澄清。（S-04；2.5）
9. 每张工单同时只一张工单来源的未结束审批单，部分唯一索引，第二张返回 409；售后来源的不算。PRD 里没有允许同一工单两张并行的文字。（S-09；3.6、5.1）
10. 主模型失败重试一次，仍失败这封改用备用（备用出的草稿一律待审）；熔断只决定跳过主模型；429 计失败、按 `Retry-After` 退避。（S-11；4.6）
11. 客户可控的文本一律进不可信段；工单标注入嫌疑，这类工单永不自动发送；计数与通知照 R-CK。（S-12；4.1、4.7）
12. 电话号码所有渠道都禁，照 PRD R-CK。（S-13；4.2）
13. 去掉 PRD 没有的一致性系数；「冲突」「不确定」写成代码可判定的条件。（S-14；4.1 ③b）
14. 真正发出前复核新来信；定时执行、自动发送与绑定回复要求「该邮箱已同步到执行时刻」，否则顺延一轮。（S-16；3.5、4.7、5.3。第三轮补了顺延上限与到了上限的去向，手动发送不核对邮箱同步，见下一节第 2 条）
15. 一步确认到点检查不过，转主管审批并通知确认人（与降回同）；确认与降回锁格行。（S-17；5.2、5.3）
16. pgvector 的镜像、扩展与备份恢复单独一片，排在知识库之前。（S-19；3.7，第 10 片）
17. 放开门与升档门的数据：审批单记审批项相对草稿改没改；发送配置变更记录；回归样例「待标注」与标注入口（放 P19 处理说明页的样例列表）。关键词清单不进意图哈希、单独算哈希，变了对全部意图跑硬规则层、只暂停不过的。`judge` 型号变了重算基线并通知管理员，期间放开门的质量层「待重算」、不放开新意图。（S-21；3.8、3.9、4.4、4.5）
18. `assess` 也不读附件与图片（D-41 ⑮ 补 `assess`，ADR 0012 第 9 行「含看图」加更正；P08 没有要看图的地方，「视频已附」只看有无）；长期回归样例存脱敏副本（ADR 0004 修订，依据票 11 的 11-8，项目负责人已批）；撤回审批单照 prd_c P15 操作表：直接执行，撤销回到待审批，归留痕迹一类。（S-22；1.3、4.5、4.8）
19. 熔断在撤销与抽检标注时顺带算，每小时任务兜底（C-01）；加锁顺序 工单 → 售后单 → 审批单 → 草稿（C-02）；首封没有摘要时用原文，推荐版照票 18 的技术规则由纯函数选（C-03）；发版前用新镜像的计算段预跑回归，过了的不暂停（C-04）；格状态不加缓存（C-06）。（1.2、1.4、4.1、4.4、5.2）
20. 切片重排：旧第 1 片拆成第 1–4 片、旧第 9 片按执行线拆、通知随各片，加「覆盖的 PRD 条目」列并逐条反查；`ai.send_config` 支持按店铺降回（R-ST-05）；流水线桩用自己的原因码。（S-05、S-06、S-07；实施切片、3.8）

### 第三轮的决定（2026-12-05）

协调者第三轮定的与本轮补的（PRD v2.53，D-43；括号里写依据与落点）：

1. 提交段不比整行 `version`，改为核对三条业务前提：工单仍在分诊中；本封仍是最后一封未回复的客户来信；计算开始之后没有我方回复发出。三条都成立就提交，与计算期间的无关改动并存；任一不成立才丢弃，每种丢弃写明之后谁接着处理，`ai.triage_watchdog` 兜底。（协调者定；4.0、5.3；ADR 0014；口径 #58）
2. 「核对不过就丢弃、取消、顺延」的地方逐处写明去向；顺延一律设上限：邮箱未同步最多等 15 分钟，到了上限自动发送转待审草稿、一步确认转主管审批、绑定回复暂停待确认，都通知对应的人。坐席手动发送不核对邮箱同步、只核对新来信；邮箱连接异常期间进待发队列，不计顺延。（协调者要求逐处查；上限值与范围为技术决定；5.3 去向表；ADR 0008、0009；口径 #45、#59）
3. 第二轮新增的四个界面状态补画为补充小样：A6「核对后确认」、I5 ④「发送结果不明」、I5 ⑤「未发出 · 客户又来信」、K21 ④「回归样例 · 待标注」（期望值按工单实际处置预填，客服主管只确认或改）。（协调者定；3.5、3.6、4.5、5.1）
4. PRD 6.1 补「撤销撤回 → 待审批」；第 9 节补 E-35「动作或发信结果不明」并带验收；发出前复核写进 6.1 补充说明 8 并带验收；11.4 补两种通知（发送结果不明、回复未发出）。另为前提 ③ 补 6.1「分诊中 · 回复发出 → 等客户或等内部」一行（本轮补，已报协调者）。（协调者定；PRD v2.53、D-43）
5. 自动发送到点加一条前提「工单已被人处理」→ `cancelled_superseded`，不重复回复；会真的再做一次的「重新发送」「确认未生效，重试」服务端要求确认标记。（技术决定；4.7、3.6、5.1；口径 #60、#61）
6. I5 ① 的示例原因改为「Gmail 返回错误（503）」：超时属于结果不明（M-05），不走自动重试；PRD 8A I5 同改。（原型订正）

## Comments

- 2026-12-04（合成，任务 task_e60fbf59a18c）：由 `.scratch/phase2-delivery/spec.md` 与 `.scratch/phase3-ai-reply/spec.md` 合成，依据 PRD v2.51、原型、ADR 0001–0015（含本次第四批修订）、探路票 01–21 与发现清单。旧二期规格里仍成立、照搬进来的：外部接口与 Fake 的两层与守卫、发信规则（Message-ID、两个回复头、结果不明先查、APPEND、失败归类）、163 SMTP 字段与授权码复用、审批人与备用审批人、执行与重试与 E-01 排队、绑定回复与暂停待确认、售后执行线与缺货切换、协商与结算、工厂隔离、先决条件与风险。旧规格里只为「第二阶段过渡」写的部分（第二阶段入口配置、转人工 · 人工处理、I19、阶段切换与映射、`CURRENT_PHASE = 2`）全部不要。旧三期概要的「`triage` + `draft` 共 60 秒」「500 封历史样本」已被 ADR 0012、0014 的修订取代。
- 2026-12-04（第一轮审阅，任务 task_bf1d0a4bc3a8）：改了四处——1.3 不留痕迹的撤销窗口（应用级队列、离开页面 `keepalive` 立即发出、残留补交、失败可重试，第一期「指定店铺」第 1 片照改）；1.1 上层只做编排；4.4 生产发版前的哈希比对与确认、暂停后的回归进度在 P19 对应行，「首次上线」后补「上线后的发版」；4.5 `check` 的跨模型对比与「待确认与风险」一条。业务取舍 1–9、11 条已定（PRD v2.52，D-42），第 10 条未定；其余 26 条新定口径同意，#19–#22 的起点数值在切片表后写明拆待办时留实测或校准位置；新增口径 #31、#32。状态先标 `needs-triage`：分诊标签里没有「审阅中」，用「待评估」表示还在审，两轮审阅处理完再改 `ready-for-agent`。
- 2026-12-04（第二轮审阅，任务 task_145bbcf4743f）：合并独立审阅 `review-01.md`（38 条：必须改 10、应该改 22、可以考虑 6），按协调者的决定改。三件结构性改动：计算段与提交段落在 4.0（4.1 各步按两段归位）；草稿用例由 `ai` 编排落在 1.1 与 3.8（状态 × 触发 × 采纳率表）；事件扇出注册表落在 1.2（`jobs.test.ts` 断言改写）。逐条处置写在 `review-01.md`「处置」一节。切片重排为 36 片并加「覆盖的 PRD 条目」列，PRD 的 291 条 R / E / AC 逐条反查都有落点。新口径 #33–#57。ADR 第四批原文直接改；PRD v2.52 只加技术澄清（R-TK-05 起算、D-41 ⑮ `assess`、11.1 字段）与 D-42 措辞（「负责人」改「协调者」），A12 的演示时刻改到 09:40（原型同改）。要协调者定的新界面状态与 PRD 6.1 缺的一行写在「待确认与风险」。状态仍为 `needs-triage`，等审阅子代理复核。
- 2026-12-05（第三轮，任务 task_ba123706bf76）：提交段由比整行 `version` 改为核对三条业务前提，写明每种丢弃的去向（4.0 表），加 `ai.triage_watchdog` 兜底；逐处查「丢弃、取消、顺延」，5.3 加「核对不过与顺延的去向」表，邮箱同步顺延设 15 分钟上限，手动发送不核对邮箱同步，自动发送到点加「工单已被人处理」（`cancelled_superseded`）。四个新界面状态补画为补充小样（A6、I5 ④⑤、K21 ④），截图在 `assets/shots/spec-*.png`。PRD v2.53（D-43）：6.1 补两行与补充说明 8，第 9 节 E-35，11.4 两种通知，13 节 AC-TK-34、35，AC-AP-34–36，AC-AI-51–53。ADR 0014、0008、0009 第四批原文同改。新口径 #58–#61。状态仍为 `needs-triage`。
