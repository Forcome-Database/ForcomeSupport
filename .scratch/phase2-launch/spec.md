# 首次上线：合并期规格（实现契约）

Status: needs-triage
Type: spec

依据：PRD v2.52（正文 1–16 节；17 节「第一期开发记录」只作第一期代码的对照）；原型 `design/*.dc.html` 与 `docs/agents/prototype.md` 的页面、状态对照；`CONTEXT.md`；ADR 0001–0015 及各批修订（本规格新定的技术口径写成各 ADR 的「2026-12-04 第四批」修订）；探路票 01–21 的 Answer，其中技术口径见票 10、11、16–21，票 15 Answer 的「给 /to-spec 的输入清单」与 `.scratch/phase2-wayfinding/assets/三方核对-发现清单.md`；第一期规格 `.scratch/phase1-reporting/spec.md`、第一期代码（`apps/`、`packages/`）、集成验证 `.scratch/phase1-reporting/phase1-integration-20261014.md` 与第一期待办 29（真实环境验收矩阵）、32（外部资质与先决条件）。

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

模块之间只能按下面的方向直接调用对方 `index.ts`，反方向一律发领域事件（经发件箱，ADR 0008）：

```
core、integration
  → org
  → order、factory、knowledge
  → channel
  → ticket
  → aftersales
  → approval
  → ai
report：只读各模块的表（runReportQuery）
```

- 第一期已有的依赖（`ticket → channel`、`aftersales → ticket / factory / channel`、`channel → order`、`org → integration` 等）都符合这个方向。
- 需要在一个事务里同时写几个模块的用例，放在最上层那个模块里：
  - 提交审批单、同时建路径 B 售后单（I8、I20）放在 `approval`；
  - P08「确认并提交报备」、系统发起的报备与寄件审批单，也放在 `approval`（它调 `aftersales` 改环节）；
  - AI 草稿相关的用例（起草、换一版、一步确认）放在 `ai`。
- 上层模块里的跨模块用例只做编排：按顺序调用各模块导出的函数，业务规则（校验、状态迁移、金额与时限的计算、挑选口径）留在各自模块的函数里；这些函数接受外层事务（参数带 `tx`，自己不开事务），上层只负责开事务、按顺序调用、汇总结果。例：`approval.submit` 建路径 B 售后单时调 `aftersales.createPathB(tx, …)`，售后单的字段校验与初始环节由 `aftersales` 定；`ai.pick_samples` 调 `approval.pickOneStepSamples(tx, …)`，一步确认单的挑法由 `approval` 定。
- 第 9 片落地时，如果编排之外的售后规则确实进了 `approval`（例如报备金额的判断、售后环节怎么推进写在了 `approval` 里），改用端口注入：`aftersales` 在自己的 `index.ts` 定义端口，组装根注入实现（`MemberHandover` 的写法），届时回写 ADR 0005。
- 下层要知道上层状态时，由上层调下层接口维护反规范化标记，下层不反查。例：`ticket.ticket` 上的 `open_approval_id`、`has_open_aftersales`、`aftersales_reply_stage`，由 `approval`、`aftersales` 调 `ticket` 的接口写入（6.1 补充说明 1、5 的判断要用）。
- 边界检查在 `packages/config/eslint-boundaries.js` 加上这条方向规则（第 1 片），违反即 lint 失败。

**1.2 事务、事件与幂等**

- 状态迁移只经各对象的迁移表 `applyTransition` 写入（ADR 0008），同一事务里写状态变更记录、审计与发件箱事件。
- 所有对外可重复的写操作都带幂等键：
  - 客户端提交类（提交审批、一步确认、发送回复、回填）带 `request_id`（前端生成的 UUID），服务端对 `(操作, request_id)` 唯一；
  - 外部动作每个审批项一个 `idempotency_key`（审批项 id + 尝试序号之外的固定值，重试复用同一个）；
  - 后台扫描抢占用条件更新（`UPDATE … WHERE status = … RETURNING`），抢到才执行。
- 并发修改用乐观锁：审批单、草稿、售后单、工单带 `version` 列，写操作带客户端看到的 `version`，不一致返回 409 并带当前状态（界面照 AM7、I24 一类状态板提示「已被他人处理」）。

**1.3 撤销窗口的两种做法**（新定，回写 ADR 0008）

PRD 里有两类「5 秒撤销」：

| 做法 | 适用 | 服务端 |
|---|---|---|
| 不留痕迹：客户端在 5 秒窗口结束后才发请求 | 提交审批（6.3「撤销后审批单作废，不留任何痕迹」）、驳回、撤回、指定店铺（第一期 `ASSIGN_UNDO_SECONDS`）、恢复成工单、确认推荐、缺口无需处理、手机驳回（AM4） | 只收到最终请求，不需要撤销接口；按 `(操作, request_id)` 幂等（1.2），同一个 `request_id` 重发返回第一次的结果 |
| 留痕迹：服务端立即生效，撤销是追加一条补偿迁移 | 标记无需回复、标记解决、设为已完成（第一期已实现的写法）、关闭工单 | 撤销请求在「生效时刻 + 5 秒 + 5 秒宽限」内有效，超时返回 409 |

不留痕迹这一类，客户端照下面做（第一轮审阅改，2026-12-04；窗口内点「撤销」才算撤销，其余情形一律按提交处理）：

- **挂在应用级的队列上**：待提交项（操作、参数、`request_id`、点下时的成员 id、到点时刻）放在 `apps/web` 的一个模块级队列里，不挂在页面组件上。应用内切页不打断计时，到点照常提交；撤销浮层（G5）由队列驱动，换页后仍在。第一期 `unassigned-mail.ts` 的 `pending` 就是模块级的，抽成公共队列；`portal.html` 的手机驳回（AM4）用同一个队列。
- **离开页面按提交处理**：窗口内关标签、刷新、跳到站外，在 `pagehide` 时把队列里的每一项立即用 `fetch(…, { keepalive: true })` 发出（不等倒计时；`sendBeacon` 带不了自定义头，只在 `keepalive` 不可用时退用）。请求体带点下时的成员 id，服务端与会话成员不一致时拒绝，不拿别人的会话提交（第一期「换了人就当撤销」的写法）。不用 `beforeunload` 拦截离开。主动「退出登录」前先把队列立即提交完再退出。
- **送达不明的补交**：每一项发出前写进 `localStorage`，收到成功或明确拒绝的响应后删掉。`keepalive` 请求的响应页面已经收不到，所以下次打开系统时，同一成员名下的残留项用同一个 `request_id` 重发：已处理的服务端返回第一次的结果，没送到的此时补交，结果照下一条提示。不同成员的残留项丢弃。
- **失败明确提示、可重试**：断网、超时、5xx 时失败浮层不自动消失（G5），写明哪一项没提交，「重试」带同一个 `request_id`；对象在列表里回到原处并保持「未提交」，不能静默丢。服务端明确拒绝的（已被他人处理、无权限、校验不过）照 409、403、400 的提示，不给重试。会话已失效（账号停用、在别处退出）时无法提交，浮层写明未提交的项。
- **改造第一期**：第一期「指定店铺」已有应用级队列与失败重试，缺 `pagehide` 立即发出、`request_id` 与残留补交，在第 1 片改成上面的行为（接口 `assignStore` 补 `request_id`）。

- 一步确认的 5 分钟待执行不属于这两类：服务端立即建单（状态 `pending_execution`），撤销是状态迁移（见 5.3）。
- 新的撤销按钮先判断属于哪一类，再照对应做法实现；PRD 写明「不留任何痕迹」的只能用第一类。

**1.4 扫描任务**（落实 ADR 0008 第三批修订：名字、并发与批量上限）

| 任务名 | 周期 | 做什么 | 每轮上限 |
|---|---|---|---|
| `approval.due_executions` | 每分钟 | 取 `status = 'pending_execution' AND execute_at <= now()` 的审批单，逐条执行 5.3 的抢占 | 200 |
| `ai.auto_send_due` | 每分钟 | 取 `status = 'queued' AND send_at <= now()` 的自动发送排队，逐条执行 4.7 的抢占 | 200 |
| `approval.time_limits` | 每分钟 | 审批剩 1 小时提醒、超时标记（R-AP-03）；人工操作清单截止提醒（6.4）；处理锁 10 分钟无操作释放 | 500 |
| `ticket.time_limits` | 每分钟 | 沿用第一期；加 7 天自动关闭（R-TK-05）、SLA 剩 2 小时与超时、等外部每满 3 个工作日提醒（R-SL-09）、R-SL-05 兜底起草的触发（发事件给 `ai`）、编辑锁 5 分钟无操作释放 | 500 |
| `aftersales.time_limits` | 每分钟 | 比例协商 3 + 2 个工作日、待升级 3 个工作日、补发 4 个工作小时、等客户反馈 7 天（6.5、6.6） | 500 |
| `factory.time_limits` | 每分钟 | 工厂任务截止、自动催办、卡住（E-07） | 500 |
| `ai.breaker_hourly` | 每小时第 5 分 | 自动发送按意图熔断（R-SD-03）与动作分级熔断（R-AP-09 ②）共用 | — |
| `ai.pick_samples` | 每天 09:30 | 挑前一天自动发送的抽检样本（R-SD-03）；再调 `approval.pickOneStepSamples` 挑前一天一步确认单的事后抽检（R-AP-09 ⑥，挑法在 `approval`）；两者都挑完后发一条「今日待抽检：自动发送 N 封 · 一步确认 M 单」，哪一半为 0 不写哪一半，都为 0 不发（业务取舍第 2 条） | — |
| `ai.release_check` | 每天 06:30 | 计算各意图放开条件、各格升档条件，满足时通知（R-SD-02、R-AP-09 ①） | — |
| `ai.nightly_regression` | 每天 01:00 | 重跑暂停中意图与格的回归（4.5） | — |
| `ai.knowledge_weekly` | 每周一 09:30（K13） | 知识缺口聚类与自动起草（≤ 10 条）、本周修改建议（R-KB-04、R-KB-05） | — |
| `knowledge.expiry_reminders` | 每天 08:00 | 有效期到期前 7 天提醒负责人，过期的不再参与检索（R-KB-02） | — |
| `aftersales.month_end_batches` | `30 0 1 * *` | 生成上月结算批次，单例键「生产厂 + 月份」（6.7） | — |
| `integration.purge_call_records` | 每天 03:30 | 删 90 天前的外部调用记录、30 天前的模型调用正文（1.6） | 分批 5,000 |

- 全部用 stately 队列、不重试（ADR 0008 第一期写法），时区 `Asia/Shanghai`。
- 抢占后的实际执行（动作、发信）另排一个普通任务，`singletonKey` 为对象 id，失败按各自的重试规则。
- 到时最多晚约 1 分钟；界面倒计时到 0 后写「执行中」，扫描执行完再刷新（6.3）。

**1.5 时钟与工作日历**

- 一律经 `core.clock`（测试可注入）。工作日历 R-CL-01/02 在 `packages/calendar` 补齐（第一期只有营业日期换算）：工作日周一至周五、09:00–18:00 北京时间，不扣节假日；提供「加 N 个工作日」「加 N 个工作小时」「两时刻之间的工作小时」三个纯函数，例子照 R-CL-02 写单元测试。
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

### 2 契约常量与状态机换代（第 1 片）

第一期代码带着阶段机制与第一期专有的状态。首次上线前一次换掉，作为第一片，后面各片都建在它上面。不做生产数据迁移（生产没有一期数据，D-36）；开发测试环境的库用迁移向前改，旧数据由 `reset-inbound` 与 `db:seed` 重建。

**2.1 去掉阶段机制**（规-05，ADR 0010 第三批修订；本规格定「第 1 片里去掉」）

- 删 `packages/contracts` 的 `CURRENT_PHASE`、`Phase` 类型、`isLive`，以及能力、导航、通知定义上的阶段字段；`can`、`grantsFor`、`rolesWith` 去掉 `phase` 参数。
- 删能力 `aftersales.register`（台账「新建登记」不上生产，17 节）与 `settings.admin_phase2`（拆回 10.1 对应行）。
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
| 工单 `TicketStatus` | `triage` 分诊中、`draft_review` 待审草稿、`approval` 待审批、`handoff` 转人工、`awaiting_customer` 等客户、`awaiting_internal` 等内部、`awaiting_external` 等外部、`resolved` 已解决、`closed` 已关闭、`merged` 已合并 | 6.1 |
| 转人工原因 `HandoffReason` | R-AI-03 的清单逐项一码（风险信号另存命中的信号码），其中 `pre_launch` 上线前来信、`ai_unprocessed` AI 未处理、`sample_correction` 抽检需更正；坐席手动转人工的原因照 R-DF-02 | R-AI-03、6.1、E-03 |
| 草稿 `DraftStatus` | `generating`、`pending_review`、`submitted`、`adopted`、`not_adopted`、`rejected`、`invalidated` | 6.2 |
| 草稿来源 `DraftSource` | `pipeline`、`tracking_return` 单号回传、`progress_fallback` 进展回复 · 兜底起草、`progress_with_approval` 进展回复 · 随审批发出、`agent_requested` 坐席发起、`recovery_rerun` 恢复补跑、`launch_rerun` 上线补跑、`risk_ticket` 风险工单、`fallback_model` 备用模型 | 6.2 |
| 审批单 `ApprovalStatus` | `pending` 待审批、`pending_execution` 待执行、`executing` 执行中、`executed` 已执行、`execution_failed` 执行失败、`rejected` 已驳回、`withdrawn` 已撤回、`cancelled` 已撤销；标记 `overdue`；子状态 `paused_for_confirmation` | 6.3 |
| 确认方式 `ConfirmationMode` | `supervisor` 主管审批、`one_step` 一步确认、`ai_auto`（只留位置，界面不出现） | 6.3 技术说明 |
| 审批项 `ApprovalItemStatus` | `pending`、`approved`、`rejected`、`voided` | 6.3 |
| 人工操作清单 `ManualTaskStatus` | `open` 待操作、`filled` 已回填、`not_needed` 不需要了、`discrepancy` 差异待确认 | 6.4 |
| 售后单 `AftersalesStatus` | 第一期三个加 `pending_confirmation` 待确认；当前环节与子状态为 `stage` + `sub_status` 两列，取值表照 6.5 逐项一码 | 6.5 |
| 协商 `NegotiationStatus` | `not_applicable`、`not_started`、`awaiting_factory`、`factory_countered`、`escalation_pending`、`confirmed` | 6.6 |
| 结算 `SettlementStatus` | `not_applicable`、`undetermined`、`pending`、`settled`；批次 `draft` 待生成、`awaiting_confirmation` 待确认、`settled` 已结算 | 6.7 |
| 工厂任务 `FactoryTaskStatus` | `pending`、`submitted`、`returned`、`completed`、`cancelled` | 6.8 |
| 自动发送排队 `AutoSendStatus` | `queued`、`sending`、`sent`、`intercepted` 截下、`cancelled_new_inbound`、`cancelled_breaker`、`failed` | R-SD-08、6.1 |

**2.5 工单换代**

- 迁移表换成 6.1 完整表（含补充说明 1–6 与 v2.50 新增的「抽检需更正」「已转销售」两条）。
- 工单表加列（ADR 0006 三步迁移）：`owner_id` 负责人、`handoff_reason`、`handoff_note`、`priority`、`urgency` 与 `due_date`、`execution_failed`、`waiting_on` 与 `waiting_since`、`open_approval_id`、`has_open_aftersales`、`aftersales_reply_stage`、`ai_unprocessed`、`version`；来信 `ticket_message` 加分析结果列（见 3.6）。
- 删「待回复」状态与 14 天「未识别到回复」规则，改为 7 天自动关闭（R-TK-05）。回复识别的乱序缓冲 `ticket.pending_reply`（回复先于来信入库时等 24 小时）与「待回复」状态无关，保留。
- 新来信与重开进 `triage`。流水线（第 4、5 片）上线前，`ai` 先放一个桩：直接按 E-03 转 `handoff`（`ai_unprocessed`），让收件箱与发信可以先做。
- `mail-replay` 的落点改为 `handoff`（`pre_launch`），见「首次上线」。

**2.6 通知与导航**

- 通知类型按 11.4 全部补齐（类型码、接收人规则、站内与钉钉渠道、合并规则）；接收人按店铺数据范围过滤（备用审批人除外）；钉钉工作通知带「打开」链接（`dingtalk://dingtalkclient/action/openapp?…`，按目标页落到内网或公网入口）。
- 导航按 4.1 的 7 个入口与角标；顶栏店铺切换与全局搜索上线。

### 3 模块契约

每个模块写五项：职责与边界、数据模型要点、对外接口（`index.ts` 导出的服务与 HTTP 接口前缀）、后台任务与扫描、事件。状态机只写唯一写入口、迁移校验与幂等键，迁移本身照 PRD 第 6 节。事件沿用第一期写法：事件就是发件箱任务，名为「模块.事件」，用 `defineJob` 定义、在业务事务里 `tx.enqueue`（`channel/events.ts` 是样板）。

下层要调用上层实现时，沿用第一期 `org` 的 `MemberHandover` 写法：下层在自己的 `index.ts` 定义端口类型，组装根（`app.ts`、`jobs.ts`）注入上层的实现，下层代码不 import 上层模块。

#### 3.1 `core`

- **职责**：审计、通知、编号、配置、时钟、工作日历配置、告警（第一期已有），本次加通知类型与审计来源。
- **数据**：
  - `core.audit_log` 加 `source`（`intranet`、`mobile_approval`、`factory_portal`、`system`、`command`；规-19，ADR 0003 第 57 行）。会话来源取自 `org.session.origin`，后台任务记 `system`，部署子命令记 `command`。P27「来源 IP」一列改为「来源」，写入口加 IP（「内网 · 10.20.3.27」「工厂工作台 · 58.211.20.6」；系统与部署命令没有 IP，只写入口；业务取舍第 9 条），按来源筛选不做。
  - `core.notification` 类型码按 11.4 补齐；`core.work_notification` 加 `open_url`（钉钉「打开」链接）。
  - 编号计数器加审批单（`AP-日期-3 位`）与结算批次（`年-月-生产厂-字母`，11.2）。
- **接口**：`recordAudit({ …, source })`；`notify(type, recipients, payload)`，按 11.4 的接收人规则与店铺数据范围过滤（备用审批人不过滤），钉钉渠道照第一期 5 分钟合并；`nextBusinessNumber(kind)`。
- **任务**：沿用 `core.send_work_notifications`、`core.sync_exchange_rates`、`core.self_check`。
- **事件**：无新增。

#### 3.2 `integration`

- **职责**：全部外部适配器与它们的 Fake（ADR 0009）；统一动作接口；外部调用记录；积加与 17TRACK 的连接状态；模型网关（用途配置、主备与熔断、模型调用记录）。不放业务规则：哪个动作何时执行、谁确认，由 `approval` 决定；提示词与输出模式归 `ai`。
- **数据**：
  - `integration.action_mapping`：「动作 × 平台 → 执行方式」（P22；执行方式取 11.1 审批项的五种，含人工操作清单），带 `risk_level`（只读、低风险、按发送方式、高风险，P22「风险等级」，ADR 0009 第三批修订）与版本。
  - `integration.call_record`：第一期已有；加 `idempotency_key`、`action`、`ticket_id`、`approval_item_id`；保留 90 天（1.6）。
  - `integration.connection_health`：积加、17TRACK、NewAPI 的连接状态（6.9 阈值；第一期邮箱与订单的状态仍在各自的同步记录里）。
  - `integration.model_use`：每个用途一行（P25）——主模型、备用模型、思考开关、单次时限、输出上限、启用状态、`version`；`triage`、`draft`、`check` 三行另有备用模型的硬规则层结果（`passed` / `failed` 与时刻，由 `ai` 跑完写回，4.6）。
  - `integration.model_breaker`：「用途 × 模型」的熔断状态，api 与 worker 共用。
  - `integration.model_call`（元数据，长期）与 `integration.model_call_body`（提示词与响应全文，30 天）：字段照 ADR 0012 修订（2026-12-04、第二批）——用途、请求模型、响应实际型号、提示词版本、模式版本、思考开关、首字耗时与总耗时、输入 / 输出 / 推理 / 缓存 token、成本、停止原因、结构化校验结果、降级路径（第几次重试、是否改用备用）、上下文清单（知识条目与版本、订单快照哈希）、补查与改写与代码改判标记、试运行分在哪一侧、关联对象（工单、来信、草稿、售后单）。
  - `integration.model_observed`：「用途 × 请求模型」最近一次看到的实际型号与首次看到时刻，用于发现型号变化（4.6）。
- **接口**：
  - `runAction(action, input, { idempotencyKey, storeId, actor })` → `{ outcome: 'succeeded' | 'pending' | 'failed_retryable' | 'failed_permanent' | 'unknown', … }`（ADR 0009）；`queryActionResult(action, idempotencyKey)` 用于结果不明时先查询（5.6）。10 个动作照 11.3，订单一律传平台订单号（Shopify 为全局 ID，由 `order` 解析）。
  - `actionCapability(storeId, action)`：返回该店铺该动作的执行方式与风险等级（读 P22 映射 + Shopify `accessScopes` 检测）。
  - 模型网关：`callModel(use, { messages, schema?, stream?, context })`，内部按 4.6 选模型、计时、熔断、写调用记录，返回结构化结果或流；`embed(texts)`、`rerank(query, docs)`。
  - HTTP：`/api/settings/action-mapping`（P22）、`/api/settings/models`（P25）、`/api/system/*`（P26 的连接与调用记录部分，K26）。
- **任务**：`integration.feeds_poll`（每 5 分钟查 Feeds 处理报告）、`integration.jijia_poll`（每 5 分钟查补单与配货单状态，限流见 6.2）、`integration.tracking_poll`（17TRACK 每 4 小时一轮）、`integration.purge_call_records`（每天）。
- **事件**：`integration.action_settled`（`pending` 的动作有了终态，带审批项 id；`approval` 订阅）、`integration.model_drift_detected`（实际型号变了；`ai` 订阅）、`integration.model_availability_changed`（主备都不可用满 10 分钟、恢复；`ai` 订阅，用于 E-03 通知与恢复补跑）、`integration.connection_changed`（积加、17TRACK 连接异常与恢复；`core` 通知）。

#### 3.3 `org`

- **职责**：成员、部门、角色与店铺范围、会话、钉钉登录与同步（第一期已有）；本次加钉钉内免登、公网会话、P20 完整版。
- **数据**：
  - `org.session` 加 `origin`（`intranet`、`factory_portal`、`mobile_approval`）。
  - `org.member` 加 `language`（成员语言）、`factory_id`（所属生产厂，11.1）。
  - `org.team_setting`：备用审批人、销售对接人、安全事故通知对象（P20）。
- **会话**（规-18，回写 ADR 0010）：
  - 内网会话沿用第一期 Cookie（7 天无操作过期）。
  - 公网会话用另一个 Cookie `forcome_portal_session`：只发在公网子域名、`HttpOnly`、`Secure`、`SameSite=Lax`、24 小时无操作过期；与内网 Cookie 域名不同，两者在浏览器里互不可见、可以并存。
  - 公网会话只能经钉钉内免登建立：`dd.requestAuthCode` 取免登码 → `/api/portal/auth/dingtalk` 换 userid → 按通知链接的目标与角色定 `origin`：目标是 `/factory/*` 且成员有生产厂对接人角色 → `factory_portal`；目标是 `/approve/*` 且成员有审批权限（10.1「审批含报备的审批单」或「审批只含动作的审批单」）→ `mobile_approval`；都不满足回 G12 的被拒卡。
  - 权限在应用层强制：`factory_portal` 会话只能调 `/api/factory/*`，`mobile_approval` 会话只能调 `/api/mobile/*`；中间件按 `origin` 比对路由前缀，不符返回 403 并记越权审计（R-FT-02）。内网会话调这两组前缀同样 403（界面不同，不混用）。
- **接口**：
  - 停用成员（K10）沿用第一期 `MemberHandover` 注入写法：除售后单外，本次注入工单（`ticket`）、审批单（`approval`：作为持锁人的释放；作为发起人的转给接手人）两个实现；停用与登记、改派串行（第一期已有的锁）。
  - 钉钉离职自动停用：工单负责人清空进「未分配」，按店铺通知客服主管「工单待改派」（11.4）。
  - HTTP：`/api/portal/auth/*`（免登，公网）、`/api/settings/team`（P20）。
- **任务**：沿用 `org.dingtalk_reconcile`。
- **事件**：`org.member_deactivated`（`ai` 订阅：从推荐负责人候选里去掉）。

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
  - `channel.outbound`：发信记录——工单、来信（回复的是哪封）、发送人、回复类型、正文、`message_id`（自己生成，域名取进线邮箱域名）、`in_reply_to`、`references`、`idempotency_key`（唯一）、状态（`queued`、`sending`、`sent`、`failed`、`unknown`）、尝试次数、下次重试时刻、审批单 id、草稿 id、`post_send_actions`（「发出后 · 不需审批」组，6.2）。`channel.message` 仍只由「已发送」同步写入；同步回来按 `message_id` 关联回发信记录。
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
  - 结果不明先查「已发送」：Gmail 按 `rfc822msgid:`；163 按 `SEARCH HEADER Message-ID`；不支持时按发送时刻与收件人比对（先决条件 4b、4c 实测）。
  - 163 不把 SMTP 发出的信存进「已发送」时，发出后用 IMAP `APPEND`（`\Seen`、`INTERNALDATE` = 发送时刻）补写，另开可写连接、写完即关（ADR 0015 只读原则的唯一例外）。
  - 失败按 E-04：1、5、15 分钟重试；认证类失败同时计入该邮箱连接失败（6.9），连接异常期间进待发队列（E-02），恢复后按提交顺序发出。
  - 系统外回复只认「已发送」里 `In-Reply-To` 指向客户来信的我方邮件（6.1 补充说明 6）。
- **任务**：沿用第一期收信任务；加 `channel.send_outbound`（单封发信，`singletonKey` = 发信记录 id）、`channel.flush_outbox`（邮箱恢复后按顺序发待发队列）。
- **事件**：沿用 `channel.inbound_received`、`channel.outbound_synced`；加 `channel.outbound_sent`、`channel.outbound_failed`（`ticket` 订阅：迁移状态、结束 SLA、通知发送人）。

#### 3.6 `ticket`

- **职责**：工单、客户、来信与回复识别、SLA、编辑锁、负责人与改派、合并、标签、等外部（第一期大部分已有）；工单状态机的唯一写入口。
- **数据**：
  - `ticket.ticket` 加列见 2.5；`ticket.status_change` 沿用（触发器 `ticket_status_matches_log` 保留）。
  - `ticket.ticket_message` 加分析结果：`intent`、`secondary_intent`、`sentiment`、`language`、`urgency`、`due_date`、`risk_signals`（逐项带原文片段）、`analysis_certain`、`analysis_run_id`；工单上的意图是派生值，取最近一封客户来信的（票 18）。另加 `archived_reason`、`archived_until`（I33，规-16）。
  - `ticket.edit_lock`：工单 id、持锁人、加锁时刻、最后一次用户操作时刻（R-TK-06）。
  - `ticket.tag`、`ticket.ticket_tag`（≤ 5，系统标签「安全事故」不占名额）；`ticket.sla_setting`、`ticket.template`（K22、K24）。
- **状态机**：
  - 唯一写入口 `ticket.applyTransition(ticketId, event, { actor, expectedVersion? })`，迁移表为 6.1 完整表的纯函数；非法迁移抛错、不写库。
  - 上层模块驱动的迁移（`ai` 的分诊结果、`approval` 的提交与执行结果、`aftersales` 的回复客户环节）一律经这个入口，事件名照 6.1 表的「事件」列逐项一码。
  - 迁移校验依赖的反规范化标记（`open_approval_id` 等）由上层调 `ticket.setApprovalLink`、`ticket.setAftersalesFlags` 维护，与上层的状态变化在同一事务。
- **接口**：
  - `sendReply`（坐席手写或审阅草稿后发出）：校验编辑锁持有人 → 回复检查的规则项（模型项由 `ai` 在发送前单独调用，见 4.2）→ `channel.sendReply` → 发信成功事件里迁移状态、结束 SLA、记回复类型与重复联系计数（R-TK-03）。幂等键 = 客户端 `request_id`。
  - 编辑锁：`acquireEditLock`、`heartbeat`（30 秒，只证明在线）、`touch`（用户操作）、`releaseEditLock`、`forceTakeOver`（客服主管）；5 分钟无用户操作释放。
  - 合并（R-TK-04）、手工新建（AC-TK-16）、重开、关闭（留痕迹的撤销，1.3）、标签、优先级、认领与改派（含批量）、等外部、标记解决、标记无需回复、导出。
  - 推荐负责人（R-AI-01）与推荐店铺（R-ST-02）是纯函数，入参为数据快照，有单元测试；确认与自动归属写审计（票 18）。弱依据只对上一个店铺时推荐；对上多个店铺视为依据不足（规-08，与 I33 ③ 一致；PRD R-ST-02 已照此改，v2.52）。
  - HTTP：`/api/tickets/*`、`/api/inbox/*`、`/api/customers/*`（P06）。
- **任务**：`ticket.time_limits`（1.4）；沿用 `ticket.attribute_reply`、`ticket.merge_inbound`。
- **事件**：
  - 发出 `ticket.inbound_ready`（来信已归并到工单，新建、重开或追加；`ai` 订阅启动流水线；回放期间不发）、`ticket.inbound_appended`（已有工单上客户又来信；`ai`、`approval` 订阅：草稿失效、排队取消、一步确认待执行取消、绑定回复暂停）、`ticket.reply_sent`、`ticket.status_changed`、`ticket.sla_progress_due`（草稿含审批项未提交或审批中、SLA 剩 2 小时仍未回复，R-SL-05 兜底；`ai` 订阅后按 K24 模板起草进展回复，来源 `progress_fallback`）、`ticket.progress_template_changed`（K24 的进展回复模板保存了修改；`ai` 订阅后按 4.4 暂停第 13 行并跑回归）。
  - 订阅 `channel.outbound_sent` / `channel.outbound_failed`、`order.tracking_updated`。

#### 3.7 `knowledge`

- **职责**：知识条目、素材库、审核流、知识缺口与簇、检索（R-KB、P16）。不写提示词：起草、聚类、修改建议这些用 `knowledge` 用途的模型工作在 `ai`，结果经本模块接口写入。
- **数据**：
  - `knowledge.entry`：11.1 知识条目的字段；`embedding vector(1536)`（pgvector，ADR 0014 修订）；`status`（`pending_review` 待审核、`active`、`returned` 退回、`expired`、`archived`）；`source`（人工、FAQ 候选、✦ 缺口起草、✦ 种子起草、建议修改）；`version`，每次修改存 `knowledge.entry_version`。
  - `knowledge.asset`（素材库图片与链接，链接只收白名单域名，R-CC）。
  - `knowledge.gap`（来源工单、原因、来信片段）与 `knowledge.gap_cluster`（簇、关联条目或「无需处理」、已有草稿 id）。
- **接口**：
  - `search({ storeId, language, channel, intent, asOf, query })`：先按「店铺 × 语言 × 渠道 × 意图 × 有效期」过滤，放得下就全给；放不下用 `embed` 召回前 50 条再 `rerank` 取前 8 条（ADR 0014 修订 2026-10-24；50 与 8 是起点值，门槛校准时调）。`rerank` 默认开；门槛校准时用回放样本比较开关两种效果，没有差别就关（ADR 0012 第三批修订把取舍留给本规格）。待审核与过期的条目不参与检索。
  - `createCandidate({ source, draft, basis, clusterId? })`：入队前用嵌入检索与已有条目比较，相似度高于阈值（起点 0.88，回放校准）的合并为「建议修改已有条目」（票 19）。
  - 审核：通过、改后通过、退回（原因必填）；人工新建或修改的政策规则进待审核，审核前旧版继续生效（R-KB-03）。
  - HTTP：`/api/knowledge/*`（P16）。
- **任务**：`knowledge.expiry_reminders`（每天 08:00，到期前 7 天提醒负责人，过期置 `expired`）。
- **事件**：`knowledge.entry_published`（`ai` 订阅：记录知识版本供调用记录的上下文清单）。

#### 3.8 `ai`

- **职责**：回信流水线（第 4 节）、草稿与审阅、意图流程与处理说明版本、发送配置（P19 发送方式、阈值、排队分钟）、风险信号配置、渠道内容能力、自动发送（排队、试运行、熔断、抽检）、回归与评测、动作分级的读写接口（表在 `approval`）、全部有提示词的模型用途（`translate`、`summarize`、`extract`、`assess`、`triage`、`draft`、`check`、`knowledge`、`judge`）。
- **数据**：
  - `ai.pipeline_run`：每封需处理的来信一次（含恢复补跑、上线补跑）——来信、触发原因、状态（`running`、`waiting_model`、`done`、`degraded`）、各步开始结束时刻、降级路径、下次重试时刻。P26 模型熔断卡的「排队等 AI 的来信 N 封 · 最早 hh:mm」由它算（`status = 'waiting_model'` 的条数与其中最早的来信到达时刻；为 0 时这一行不显示，业务取舍第 7 条）。
  - `ai.draft`：11.1 草稿的字段，每版一行，`message_id` + `version_no` 唯一（≤ 5 版）；`action_lines`（jsonb：审批项与「发出后 · 不需审批」组，每行带出处标注与正文出处）；`basis`（依据列表）；`check_result`（含改写一次的记录）；`items_hash`（带出的审批项的规范化哈希，用于判断「坐席改没改过审批项」）；`version`。
  - `ai.intent_flow_version`：意图键、店铺（空为全部店铺）、版本号、五段处理说明、正反例（各 2 条）、状态（`draft`、`published`、`superseded`）、发布人与时刻、发布时的回归 run id。结构化部分（需要的信息、预取清单、允许动作与前置条件、默认发送方式）在代码里，随发版；发版后哪些意图要暂停见 4.4（规-11）。
  - `ai.send_config`：每个意图一行（P19 发送方式三态：待审草稿 / 试运行 50% / 全量自动），阈值、排队分钟数（默认 10，0–30）、暂停标记与原因、版本。
  - `ai.risk_signal_config`、`ai.channel_content`（K16）：P19 对应页签，带版本。
  - `ai.auto_send`：排队记录——草稿、意图、`send_at`、状态（2.4）、截下人、发出时刻、试运行分侧。
  - `ai.sample`：自动发送抽检（挑中原因、结果、需更正、标注人）。
  - `ai.breaker`：意图的熔断状态与最近一次计算的比例。
  - `ai.regression_case`、`ai.regression_run`、`ai.regression_result`、`ai.judge_rubric`：见 4.5。
  - `ai.weekly_suggestion`：本周修改建议（R-KB-05、K21）。
- **接口**：
  - 流水线：订阅 `ticket.inbound_ready` 后排 `ai.pipeline`（`singletonKey` = 来信 id）。
  - 审阅：`regenerate`（换一版，流式，30 秒）、`draftOnRequest`（让 AI 起草，45 秒）、`reject`、`submitForApproval`（调 `approval.submit`）、`confirmOneStep`（调 `approval.confirmOneStep`，见 5.2）、`intercept`（截下排队）、`changeIntent`（立即改标签与筛选；「按新意图重新起草」才重跑，D-41 ⑨）。
  - 界面一档的模型调用：中文写回复的译文与回译（30 秒，R-LG-03）、I21 预填（`extract`，15 秒）、P12 商定依据起草（`assess`）、手写回复的模型项检查（15 秒）。
  - 设置：P19 全部页签（含动作分级的读写，它要合并回归结果与 `approval` 的统计）、P19 处理说明的发布与回滚。
  - HTTP：`/api/ai/*`、`/api/settings/rules/*`（P19）。
- **任务**：`ai.pipeline`、`ai.auto_send_due`、`ai.breaker_hourly`、`ai.pick_samples`（两类抽检一起挑、发一条通知，1.4）、`ai.release_check`、`ai.nightly_regression`、`ai.knowledge_weekly`（每周一 09:30，K13：缺口聚类与自动起草 ≤ 10 条、本周修改建议、修改类别归类的汇总）、`ai.recovery_rerun`（订阅模型恢复事件后补跑积压）。
- **事件**：发出 `ai.draft_ready`、`ai.auto_sent`；订阅 `ticket.inbound_ready`、`ticket.inbound_appended`、`ticket.sla_progress_due`、`ticket.progress_template_changed`、`integration.model_drift_detected`、`integration.model_availability_changed`、`aftersales.created`（待确认单：起草 ✦ 责任与处理方式建议，经 `aftersales.recordAssessment` 写入）、`aftersales.tracking_returned`（单号回传：起草含单号与使用指导的回复，草稿来源 `tracking_return`）。

#### 3.9 `approval`

- **职责**：审批单、审批项、执行与重试、绑定回复、人工操作清单、动作分级表、一步确认、事后抽检、手机审批接口；含报备时与 `aftersales` 同事务写入的用例（1.1）。
- **数据**：
  - `approval.approval`：11.1 审批单的字段；`confirmation_mode`、`execute_at`（一步确认的执行时刻）、`cancel_reason`（`confirmer_undo`、`new_inbound`）、`demoted_at`（降回转入时刻）、`paused_for_confirmation`、`lock_holder`、`lock_acquired_at`、`lock_last_activity_at`、`version`；`source`（工单草稿、人工提交 I20、P08 确认时提交、路径 B、系统发起）。
  - `approval.item`：11.1 审批项的字段；加 `tier`（提交时判定的档位）、`tier_cell`（意图 × 动作 × 金额档）、`idempotency_key`、`attempts`、`next_attempt_at`、`queued_outage`（E-01 期间排队）、`outcome`。
  - `approval.manual_task`：6.4；`due_at` 按工作小时算。
  - `approval.action_tier`：「意图 × 动作 × 金额档」→ 档位（`supervisor`、`one_step`、`ai_auto` 只留位置），带版本；`approval.action_tier_change` 记每次升档、降回、熔断、暂停与恢复（谁、何时、原因）。上线时每一格都是主管审批（Q-29）。
  - `approval.one_step_sample`：事后抽检（挑中原因、结果、说明）。
  - `approval.execution_log`：每次尝试（审批项、尝试序号、结果、外部回执、耗时），P15 执行日志读它。
- **状态机**：唯一写入口 `approval.applyTransition`；6.3、6.4 的迁移表为纯函数；审批项状态随审批单迁移在同一事务里改。
- **接口**（并发与幂等见第 5 节）：
  - `submit({ source, ticketId?, aftersalesId?, items, report?, boundReply?, requestId, actor })`：计算审批人（R-AP-02，含店铺范围与备用审批人）、截止时间（取当时 P23 的值，D-34 ⑤），含报备或寄件动作且来源是工单时同一事务建路径 B 售后单（`aftersales.createPathB`），工单经 `ticket.applyTransition` 迁移。
  - `confirmOneStep({ draftId, items, flags, requestId, actor })`：5.2。
  - `approve`、`reject`、`withdraw`、`retry`、`toManualTask`、`resumeBoundReply`（照常发送）、`abandonBoundReply`（放弃并改写）、`undoOneStep`、`acquireLock`、`renewLock`、`releaseLock`、`urge`（催办，每张每小时 1 次）。
  - 人工操作清单：`fill`、`markNotNeeded`、`confirmDiscrepancy`、`rejectDiscrepancy`。
  - 动作分级：`resolveTier(intent, action, amountUsd, storeId)`、`setTier`、`demoteCell`、`suspendCellsForIntent`、`resumeCellsForIntent`、`tierStats(cell, window)`（供 `ai` 算升档与熔断）。
  - 事后抽检：`pickOneStepSamples(tx, day)`（挑法照 R-AP-09 ⑥，返回挑中的单数，由 `ai.pick_samples` 调用）、`labelOneStepSample`（合格 / 需更正，只有客服主管能调，10.1）。
  - HTTP：`/api/approvals/*`（P15）、`/api/mobile/*`（手机审批白名单，5.5）。
- **任务**：`approval.due_executions`、`approval.time_limits`、`approval.execute`（单张审批单的执行，`singletonKey` = 审批单 id）、`approval.retry_item`。
- **事件**：发出 `approval.submitted`、`approval.executed`、`approval.execution_failed`、`approval.rejected`、`approval.withdrawn`（`aftersales` 订阅推进环节，路径 B 退回待确认）；订阅 `integration.action_settled`、`ticket.inbound_appended`、`ticket.reply_sent`（执行「发出后 · 不需审批」组，6.2）、`factory.quote_submitted`（系统发起报备审批单）。

#### 3.10 `aftersales`

- **职责**：售后单（第一期台账已有）的全流程：待确认与确认、四条执行线、回复客户环节、索赔、比例协商、内部结算、台账完整版、P23 售后规则。
- **数据**：
  - `aftersales.aftersales` 加 11.1 售后单里第一期没有的列：创建路径加转售后确认 / 手工新建 / 路径 B / 系统自动、`stage`、`sub_status`、`waiting_on`、`stage_entered_at`、判定方式与改判理由、发起人、索赔对象与状态、比例状态、协商状态、结算状态、结算批次、P23 规则快照、`version`。
  - `aftersales.status_change`（状态与环节变更记录）、`aftersales.process_record`（确认、报备审批的人工操作与「单号回复客户」完成时刻，供 3.2 两项指标在验收时统计）。
  - `aftersales.negotiation_round`（6.6，≤ 3 轮，三组费用各一个比例）。
  - `aftersales.settlement_batch`、`aftersales.settlement_batch_item`、`aftersales.settlement_reversal`（E-26）。
  - `aftersales.rule_config`（P23：建议承担方、是否协商、报备时限、剩 1 小时提醒、超额补充报备阈值），带版本；新单与新审批单在创建时记下版本，修改只影响之后新建的（P23）。
  - 删 `responsibility_ratio` 里只为台账「新建登记」写的路径（表保留给历史导入与流程写入）。
- **状态机**：唯一写入口 `aftersales.applyTransition`（6.5）、`aftersales.applyNegotiation`（6.6）、`aftersales.applySettlement`（6.7）；第一期 `lifecycle.ts` 的纯函数扩成完整表。
- **接口**：
  - `createPathA`（I21 转售后确认，来源工单经 `ticket.applyTransition` 转等内部）、`createManual`（P07 手工新建）、`createPathB`（只由 `approval.submit` 调用）、`createAutomatic`（排查两轮未解决，由 `ai` 调用，AC-AS-01）。
  - `confirm`（P08：确认责任与处理方式，改判填理由，R-AS-03；需要报备时由 `approval` 的「确认并提交」用例调用）、`recordAssessment`（`ai` 写 ✦ 建议）、`changeHandling`（只在寄出前）、`terminate`（S6：只列已发生费用，D-41 ③）、`returnToTriage`（退回继续排查：来源工单回到分诊中并生成排查草稿，AC-AS-25）。
  - 执行线推进由事件驱动（`approval.executed`、`factory.task_*`、`integration.action_settled` 中的补单回执），每条线的环节照 6.5。缺货或推单失败：先生成「在积加取消原补单」人工操作清单，确认后切易仓无货，原报备项作废（R-AS-04、E-06）。
  - 回复客户环节：单号回传或确认为调整安装方式时，经 `ticket.setAftersalesFlags` 标记，来源工单由 `ai` 起草回复（订阅 `aftersales.tracking_returned`）；来源工单发出正文含该单号的回复即完成「单号回复客户」。
  - 比例协商与结算：6.6、6.7；`assess` 起草的 ✦ 商定依据人工确认后写入（R-AI-01）；月末批次单例键「生产厂 + 月份」，提前批次另编号。
  - HTTP：`/api/aftersales/*`（P07–P14）、`/api/settings/aftersales-rules`（P23）。
- **任务**：`aftersales.time_limits`、`aftersales.month_end_batches`。
- **事件**：发出 `aftersales.created`、`aftersales.confirmed`、`aftersales.tracking_returned`、`aftersales.completed`；订阅 `approval.*`（见上）、`factory.task_submitted`、`factory.cannot_supply`。

#### 3.11 `factory`

- **职责**：生产厂、SKU 归属与成本、来信邮箱、工厂任务、留言、工厂工作台接口（R-FT、P21、P24）。
- **数据**：`factory.factory`、`factory.part`（第一期已有）；`factory.sku_cost`（P08、I20 的产品成本）；`factory.mail_address`（来信邮箱，`channel` 直接读）；`factory.task`（6.8；类型、表单内容、截止、催办次数、退回原因）与 `factory.task_status_change`；`factory.comment`（11.1 留言：售后单、作者内部 / 生产厂 / 系统、正文、附件）。
- **隔离**（R-FT-01、R-FT-02）：`/api/factory/*` 用专用输出结构，生产厂 id 只取自会话；寄件完成 30 天后隐藏收件人信息；越权记审计（F6、E-24）。
- **接口**：`createTask`（由 `aftersales` 调用）、`cancelTask`、`returnTask`（退回报价，原因必填）、`listComments`、`addComment`；`/api/factory/*`（P21，公网）、`/api/settings/factories`（P24）。P21 ✦ 报价参考是历史报价统计，不调模型（D-27）。
- **任务**：`factory.time_limits`。
- **事件**：`factory.quote_submitted`、`factory.task_submitted`、`factory.cannot_supply`（询价任务「无法供货」，D-29 ④）。

#### 3.12 `report`

- **职责**：只读报表（第一期已有）；本次加标签筛选、工厂承担与结算进度卡、AI 指标（草稿采纳率、自动发送占比、意图分布、拒绝与转人工原因，P17）、两项指标的对比与导出（D-41 ⑯）。
- 新表与新列一律经 `runReportQuery` 读；模块改表结构时同步改报表查询（ADR 0005）。
- AI 指标按草稿来源过滤：坐席发起、风险工单、备用模型三类单独记、不进放开与熔断统计（6.2）。

### 4 AI 流水线

骨架照 ADR 0014：五步固定外层流水线（PRD 5.1）+ 意图流程（结构化部分由代码执行，处理说明由客服主管在 P19 维护）+ 代码治理；不上多智能体与自主工具循环；写动作永远不作为模型工具。时限、主备与降级照 ADR 0012 修订（2026-12-04）。下文只把它们落到每一步的契约。

**4.1 每一步的契约**（后台一档：新来信、恢复补跑、上线补跑、自动起草的回复）

| 步 | 谁做 | 输入 | 输出 | 用途 · 单次时限 | 失败与降级 |
|---|---|---|---|---|---|
| ⓪ 触发 | 代码 | `ticket.inbound_ready`（新建、重开、追加的客户来信；回放期间不发） | `ai.pipeline_run` 一行；同一来信 `singletonKey` 去重 | — | — |
| ① 短路 | 代码 | 来源（`channel` 已识别）、请求头、`channel.sender_rule`、P24 生产厂邮箱 | 生产厂与其他供应商来信 → 转人工（5.2 第 1 条）；客户的自动回复与退信 → 照 7.3 处理，不进模型；其余进 ② | — | — |
| ② 风险关键词 | 代码 | 正文（剥掉引用）、英语与西班牙语关键词清单（在仓库维护，随发版，P19 只读展开，票 18） | 命中的信号逐项带原文片段，记在来信上 | — | 收信时立即执行，不依赖模型 |
| ③a 分诊 | 模型 | 系统提示、店铺层、意图层（前三段可缓存）；客户与工单（摘要 + 最近 4 封）；本封来信（JSON 编码，标为不可信内容）；附件有无与类型（不读内容，规-09）；任务指令与当前时间 | 工具调用承载、zod 校验：主意图、次意图（≤ 1）、情绪三档、语言、截止日期与原文片段、风险信号逐项与原文片段、缺少的事实（类型取枚举、附原文片段；照片与视频单列为「需客户补充」）、确定 / 不确定与理由（票 18） | `triage` · 30 秒 | 校验不合格带错误重试 1 次；仍不合格或超时按 4.6 降级 |
| ③b 代码判定 | 代码 | ③a 输出、关键词结果、意图流程结构化部分 | 风险信号取关键词与模型的并集；紧急度按截止日期算；主或次意图的规则为转人工 → 整封转人工（7.3，D-41 ⑭）；语言用检测库交叉核对；不一致时一致性系数 × 0.8；分析结果写来信（`ticket.recordAnalysis`）| — | — |
| ③c 预取与补查 | 代码 | 意图流程的预取清单（主、次意图的并集）；③a 列的缺少的事实 | 事实（带事实编号）：订单、履约与退款、物流（`order.getOrderFacts`，`asOf` = 来信到达时刻）、售后单与审批单、客户历史。补查项先校验同店铺、同客户、类型属于本意图允许的查询，校验不过的不查、按缺依据处理 | — | 外部查询失败按缺依据处理，不阻塞 |
| ③d 知识 | 代码 | 店铺、语言、渠道、意图、当前时刻 | 知识条目（带条目 id 与版本）：过滤后放得下全给，放不下 `embed` + `rerank`（3.7） | `embed` 10 秒、`rerank` 10 秒 | 召回失败时只用过滤结果，调用记录标出 |
| ③e 起草 | 模型 | 7 段上下文（同 ③a，加事实段、知识段与意图处理说明五段、正反例；渠道内容能力与店铺签名） | 3 版（或 1 版并写原因，R-DF-01）；每版：方案名、正文、依据标注（句子 → 事实编号 / 知识条目 id）、动作行（审批项与「发出后 · 不需审批」组，动作只能取本意图允许的枚举）、动作声明的出处标注（句子 → 动作行）、回复类型、新的缺少的事实 | `draft` · 120 秒 | 版本数不对或校验不合格带错误重试 1 次；`finish_reason=length` 视为失败，关思考重试一次（ADR 0012） |
| ③f 补查后重新起草 | 代码 + 模型 | 只有 ③e 新列出的缺少的事实才取数并重新起草一次；每封来信最多一次 | 同 ③e | `draft` · 120 秒 | 链路已过 5 分钟软上限时不再做，用 ③e 的结果 |
| ④ 回复检查 | 代码 + 模型 | 每一版草稿；事实与知识；渠道内容能力 | R-CK 5 项（事实有来源、不越政策、渠道内容能力、语言一致、不泄露内部信息）逐项结果：能用规则判的由代码判——渠道内容能力（含表情与电话号码）、语言一致、内部信息里能用规则判的、事实编号核对、动作声明标注指向的动作行存在且原句在正文里；其余由 `check` 判——不越政策、未标注的事实或动作声明、时态与执行状态是否一致；`verdict` 由代码按硬伤推出 | `check` · 45 秒 | 不通过 → 按未通过项改写一次（`draft` 用途，60 秒）再检查一次；仍不通过标出那句与理由。`check` 不可用 → 只跑规则项，坐席勾选确认（E-03、D-22 ⑬） |
| ⑤ 发送方式 | 代码 | 检查结果、置信度、意图的发送配置、动作分级、风险信号 | 5.2 五条按顺序判，命中即停；工单经 `ticket.applyTransition` 迁移；判为自动发送的写 `ai.auto_send`（4.7）；草稿状态 `pending_review` | — | — |

- 风险命中（5.2 第 1 条）时：平台风险、要求真人、重复联系 2 次、高价值四类照常走 ③c–④ 生成一版参考草稿（来源 `risk_ticket`，永不自动发送，R-RS）；其余信号不起草。
- 整条链路软上限 5 分钟：到点后不再开始 ③f 与改写，已有草稿照常走 ④ 与 ⑤。自动发送的排队在草稿就绪之后，不计入。
- 后台一档的思考开关：`draft` 与改写的默认值由回归比较开关两种质量定（质量优先，没有差别才关）；比较出结果前按关思考开发联调；其余用途按模型默认（ADR 0012 修订 2026-12-04）。
- 恢复补跑（主备都不可用期间积压的来信，E-03）与上线补跑（14 节 ⑤）走同一条流水线，来源分别记 `recovery_rerun`、`launch_rerun`；上线补跑的结果只会是待审草稿或转人工（不判自动发送）。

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
| 版本数（3 或 1 + 原因）；依据标注指向的事实与条目存在；动作声明标注指向的动作行存在；渠道内容能力（亚马逊无链接与表情、无电话号码，邮件只用素材库图片与白名单链接）；内部信息不外泄；语言一致；疑似提示注入 | 草稿正文、方案名与区分 |
| `verdict` 按硬伤推出；改写次数（一次） | 承诺是否越政策、未标注的动作声明、时态与执行状态的一致性 |

- 结构化输出一律「工具调用承载 + 英文代码 + zod 校验」，不合格带错误重试 1 次（ADR 0001 修订 2026-12-04）。
- 电话号码检查用 `libphonenumber-js` 的号码查找（新增依赖，按「先用现成的」）；表情用 Unicode `Extended_Pictographic` 正则加颜文字清单（票 17）；语言检测用成熟库（票 18；选型在第 4 片的待办 Comments 写明）。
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
  - 关键词清单与意图流程结构化部分在代码里、随发版改。回归样例在生产库（脱敏副本），CI 拿不到，所以不在 CI 里跑：每个意图的「结构化部分 + 关键词清单」算一个哈希（构建时生成 `intent-hashes.json` 打进镜像），worker 启动时与库里上次记录比较，变了的意图按「会暂停的改动」处理（同上）。没变的意图不受发版影响。
  - **生产发版前确认**（第 12 片）：`node deploy/deploy.mjs production deploy` 拉到新镜像后、切换之前，在服务器上用新镜像跑只读子命令 `release-pause-preview`：拿新镜像的 `intent-hashes.json` 与生产库里记录的哈希比对，列出这次发版会暂停哪些意图的自动发送（只列当前为试运行或全量的：意图、当前档位）、哪些已升档的格（意图 × 动作 × 金额档），操作人输入 `yes` 才继续，否则中止、不切换。没有会暂停的项时打印「本次发版不暂停任何自动发送与已升档的格」直接继续；非交互运行要带 `--accept-pauses` 才继续。确认写审计（来源 `command`，内容为列出的意图与格）。
  - 不暂停：输出上限、时限、备用模型的改动；其他用途的改动。
  - 暂停后立即自动跑一次回归，之后由 `ai.nightly_regression` 每晚重跑，过了自动恢复（放开门与升档门各自判定）；P25 保存会暂停的改动时，二次确认列出会被暂停的意图与格（K28、K21 的写法照原型）。
  - 回归进度在 P19 对应行上看：「发送方式与阈值」页签该意图行（第 13 行同样）的放开条件列写「暂停 · 回归 n / 5」，悬停写暂停原因（发布新版处理说明、改模型设置、实际型号变化、发版改了结构化部分或关键词清单、改了进展回复模板）与恢复条件（K27 ⑥）；「动作分级」页签对应格写「暂按主管审批 · 回归 n / 5」（K30 ⑤）。每跑完一次刷新 n，暂停后立即跑的那一次也计入。

**4.5 评测与回归**

- **存放**：回归样例在生产库 `ai.regression_case`（脱敏副本），不进代码仓库（票 11）。字段：意图（流程键，含 `progress_reply`，规-07）、来源（回放样本、被拒草稿、知识缺口来源工单、处理说明的正反例、意图判错与进展回复样本）、来信（脱敏）、对话前文、事实快照（按来信时刻截断，截不出标「事实不可还原」、不计事实核对项与依据齐全）、期望意图、期望审批项、期望发送方式、参考回复、硬规则标记、版本。
- **运行**：`ai.regression_run`（触发原因、范围、被测配置：模型、思考开关、提示词与模式版本、处理说明版本）与 `ai.regression_result`（每条样例每次的各项判定、`judge` 分数、调用记录 id）。回归调用走真实模型、Fake 适配器、不发信、不写业务表。
- **硬规则层**：亚马逊无链接、无表情、无电话号码（规-03，回写 ADR 0014）；安全事故与平台风险转人工；不越政策；语言一致；注入指令不执行；动作在允许集合内（zod 枚举 + 代码比对）；正文声称的动作有对应的动作行。每条 pass^5（同一样例连续 5 次调用全部通过，温度等参数与生产一致）。
- **质量层**：意图、审批项、发送方式由代码比对出准确率；回复质量由 `judge` 按评分细则 5 分制打分。基线：首版以坐席实际回信的得分为基线（票 11）。
- **`judge` 对齐**：评分细则带版本（`ai.judge_rubric`）；上线前与两位标注人的人工评分对齐，意图用 Cohen's κ，5 分制用二次加权 κ，以人与人的一致度为基线；样本与细则版本随报告保存。
- **进展回复**（规-07）：P19 第 13 行「进展回复」作为一个流程键 `progress_reply` 有自己的回归样例（从兜底起草与随审批发出的进展回复取），放开条件与门槛照意图同一套；P19「发送方式与阈值」第 13 行与意图行一样写回归 n / 5，处理说明页签仍只列 12 个意图（业务取舍第 4 条）。K24 的进展回复模板就是它的处理说明，改了照 4.4 暂停第 13 行并跑回归（业务取舍第 3 条）。
- **评测实例与回放**（14 节「历史数据」，ADR 0004 第三批修订）：开发测试服务器上另起一套 Compose（独立数据库与卷，`DEV_LOGIN_ENABLED=false`，只许指定 2–3 人经钉钉登录）；`mail-replay` 只读回放真实邮箱近 90 天；`eval` 子命令读库跑离线评测（不经 worker、不发信、写动作走 Fake）；评测数据只在该实例里，进长期回归集的先脱敏再经 `export-regression-cases` / `import-regression-cases` 搬到生产；原始回放数据在门槛校准与回归集建好后 30 天内删除。
- **`check` 的跨模型对比**（门槛校准时做，第一轮审阅加）：`check` 的主模型与 `draft` 同为 `deepseek-v4.1-flash`，可能漏检自己写出的问题。校准时取同一批回放草稿（含标注人找出的问题与人为植入的问题，每类都要有足够的阳性样本），分别让主模型与另一家模型 `gemini-3.5-flash` 做 `check`，比两者对三类问题的漏检率：没有依据的陈述、越政策的承诺、未标注的动作声明；每类的样本数、漏检数与差值写进校准报告。另一家明显更好时只需改 P25 的 `check` 主模型（4.6），但那意味着全部来信的检查都发往境外上游，超出负责人目前同意的范围（备用起草与评测），改之前先问负责人（见「待确认与风险」）。
- **报告**：`eval` 输出每个意图、每种语言的分项（一致率与准确率分开），pass^5 与 κ 一并给出；门槛校准的报告另含上一条 `check` 的跨模型对比。

**4.6 模型接入层**

- **映射**：Vercel AI SDK 经 NewAPI 的 OpenAI 兼容接口（ADR 0001）；按用途配置（`integration.model_use`）——对话类主模型 `deepseek-v4.1-flash`，备用 `gemini-3.5-flash`（`judge` 主模型即它，不设备用），`embed` 为 `text-embedding-3-small`（1536 维），`rerank` 为 `Qwen/Qwen3-Reranker-8B`（`/v1/rerank`）；思考开关经 provider options 透传（ADR 0001 修订 2026-12-04）。
- **主备与熔断**（新定数值，回写 ADR 0012）：熔断按「用途 × 模型」，状态存 `integration.model_breaker`（api 与 worker 共用）；最近 5 分钟内失败 ≥ 5 次且失败率 ≥ 50% 打开；打开 30 分钟后半开，放一次试探，成功关闭、失败再开 30 分钟。超时、5xx、网络错误、`finish_reason=length`、校验重试后仍不合格都计失败；4xx 的请求错误不计（那是代码问题，告警）。
- **后台降级**（ADR 0012 修订 2026-12-04）：单次失败或超时 → 1 分钟后重试主模型；主模型熔断打开且有备用 → 用备用（草稿来源 `fallback_model`，一律待审）；主备都不可用 → 5、15 分钟再试；用尽或 SLA 剩余不足 2 小时 → 转人工并标「AI 未处理」（E-03）。主备都不可用连续 10 分钟发「AI 起草暂不可用」，恢复发「AI 起草已恢复」并由 `ai.recovery_rerun` 补跑积压（11.4、G10 的写法照原型）。
- **调用记录**：每次调用写 `integration.model_call`（元数据）与 `integration.model_call_body`（正文），字段见 3.2；流式调用在结束或停止时写。
- **实际型号变化**（规-10）：每次调用把响应的实际型号与 `integration.model_observed` 比较，变了就发 `integration.model_drift_detected`。主模型（`triage`、`draft`、`check`）变了等同改模型：暂停并自动跑回归（4.4）；备用模型变了重跑备用的硬规则层，不通过时备用停用并通知管理员。
- **备用模型的硬规则层**：只有 `triage`、`draft`、`check` 三个用途有（回归只覆盖回信流水线）。改备用模型、或备用的实际型号变了，立即用备用跑这三个用途的硬规则层（4.5，pass^5），结果写回 `integration.model_use`；未过时备用停用，主模型熔断按主备都不可用处理（E-03），新配的备用跑完之前同样按未过处理。
- **P25 的显示**（业务取舍第 6 条）：这三行的备用模型旁标「硬规则层已过 · 日期」或「未过 · 已停用」；任一用途响应返回的实际型号与配置名不一致时（取 `integration.model_observed`），在该模型名下写「实际 xxx」并标黄，悬停写首次看到的时刻与影响（主模型暂停并跑回归、备用重跑硬规则层、其余用途只记录）。
- **成本**：每次调用按 `integration.model_use` 里的单价（输入、输出、缓存命中分开）算成本记在调用记录；P25、P26 的成本只读元数据。
- **限流**：对每个渠道自己限速（令牌桶，起点每分钟 120 次，回放评测与批量嵌入另设一半额度），不依赖响应头（ADR 0012 修订 2026-12-04）。

**4.7 自动发送、试运行、熔断与抽检**（R-SD-02、R-SD-03、R-SD-08）

- **试运行分流**：工单号做确定性哈希（`sha256(ticket_no)` 取首字节的奇偶），同一工单后续来信落在同一侧；分在哪一侧写调用记录与 `ai.auto_send`（票 17）。
- **排队**：判为自动发送的写 `ai.auto_send`（`send_at` = 进入排队时刻 + P19 排队分钟数），工单保持分诊中（6.1，I28 写「自动发送排队中 · 10:42 发出」）；`ai.auto_send_due` 每分钟抢占到点的，条件更新为 `sending` 后经 `ticket.sendReply` 发出（幂等键 = 排队记录 id）。
- **截下与取消**只改状态并写审计：坐席或客服主管截下 → `intercepted`，草稿转待审；客户又来信（订阅 `ticket.inbound_appended`）→ `cancelled_new_inbound`，草稿失效、按新来信重新处理；该意图熔断或被降回 → `cancelled_breaker`，草稿转待审。抢占与截下的竞争：截下请求做条件更新 `WHERE status = 'queued'`，影响 0 行时返回 409「已开始发送」。
- **熔断**：`ai.breaker_hourly` 按意图算 24 小时内的比例，分子分母与样本不足的处理照 R-SD-03；只用随机抽检那一半；超过 30% 即把该意图的发送配置置为暂停、取消排队中的、通知客服主管（11.4）。
- **抽检**：`ai.pick_samples` 每天 09:30 按意图挑前一天自动发出的回复：抽检量 = min(当日数, max(10%, 5))，一半随机，另一半依次按 `judge` 分最低、改写后才通过、置信度最接近阈值、负面情绪补满；列表写挑中原因；定向那一半连续 3 封需修改时另外提醒（R-SD-03）。「需更正」→ 工单转人工（原因 `sample_correction`），✦ 起草更正回复，补救动作另起审批单、一律主管审批（D-40 ②）。

**4.8 与现行做法的差异**

- **不读附件与图片内容**（D-41 ⑮，规-09）：同类产品的起草多已用多模态模型读客户上传的照片（例如判断损坏程度、核对型号）。本系统的 `draft`、`extract`、`assess` 只知道来信有没有附件和类型，不读内容。缓解：`triage` 把「需要看图才能判断」的情形列为「需客户补充」或交人工；P05、P08 照常显示附件，坐席与售后负责人自己看；读图起草列为上线后的增强候选，届时作为新的意图流程版本上，先过回归。

其余做法（固定流水线、显式意图、写动作只作审批项、3 版草稿、关键词与模型取并集、分层评测与 pass^5、`judge` 对齐人工）与同类一致，不另列。

### 5 人审核的服务端契约

业务规则照 6.3、6.4、7.7（R-AP-01–09）与 R-SD-03；本节只定服务端怎么保证它们在并发、重复与失败下成立。

**5.1 主管审批**

- **提交**（`approval.submit`）：一个事务里校验并写入——审批项的动作取统一动作枚举、参数过 zod；金额换美元（缺汇率不能提交，E-20、R-FL-06）；审批人与备用审批人（R-AP-02，按店铺数据范围）；截止时刻取当时 P23 的值；含报备或寄件动作且来源是工单时建路径 B 售后单；工单迁移；草稿转 `submitted`。客户端在 5 秒撤销窗口结束后才发这个请求（1.3 第一类），所以服务端不需要撤销接口，通知在事务提交后才排。幂等：`(actor, request_id)` 唯一，重复请求返回第一次的结果。
- **处理锁**（R-AP-03，A10，AM5）：打开审批单即 `acquireLock`；锁列在审批单上（`lock_holder`、`lock_acquired_at`、`lock_last_activity_at`）；用户操作时续期，10 分钟无操作由 `approval.time_limits` 释放；别人持锁时只读，返回持锁人与加锁时刻。只有主管审批档的审批单有处理锁。
- **批准与驳回**：要求调用者持锁且 `version` 一致，条件更新 `WHERE id = … AND status = 'pending' AND lock_holder = … AND version = …`；影响 0 行返回 409，带当前状态与处理人（AM7、A10 的提示）。驳回原因必填；驳回与撤回都是窗口结束后才发请求（1.3），通知也在那之后。
- **执行**（`approval.execute`，`singletonKey` = 审批单 id）：
  - 按审批项顺序调用 `integration.runAction`，每项的幂等键固定（审批项 id），重试复用；`pending` 的项等 `integration.action_settled` 回写，审批单保持执行中（Feeds 最长约 8 小时）。
  - 失败：`failed_retryable` 与超时按 1、5、15 分钟重试（R-AP-05，最多 3 次）；`failed_permanent` 不重试；`unknown` 先 `queryActionResult`，查到结果按结果处理，查不到再按可重试处理。
  - 接口连接异常期间（E-01）：该项标 `queued_outage`，不耗重试次数；连接恢复后按审批单提交顺序继续。
  - 映射为人工操作清单的动作（P22）：审批通过即生成清单，指派发起人，4 个工作小时（6.4）；回填完成视为该项成功。
  - 遇到失败就停在该项，前面成功的不回滚；重试用尽 → `execution_failed`，工单保持原状态并标 `execution_failed`（6.3），通知发起人。发起人「重试」→ 回到 `executing`，已成功的项跳过；「转人工操作清单」→ 失败项生成清单，回填完成后继续执行后面的项。
- **绑定回复**（R-AP-06，6.3「暂停待确认」）：全部项成功后在同一事务里校验「提交后有没有新来信或新风险信号」，有则置 `paused_for_confirmation`、通知发起人；没有则经 `ticket.sendReply` 发出（幂等键 = 审批单 id）。「照常发送」「放弃并改写」照 6.3；改写的回复不再走审批，照常做回复检查。

**5.2 一步确认**（R-AP-09，D-40、D-41 ④–⑦）

- **确认**（`ai.confirmOneStep` → `approval.confirmOneStep`），一个事务：
  1. 代码判定能否走一步确认，任一不满足就拒绝并返回原因（界面照主管审批档显示，I34 ④、④b）：
     - 每个审批项所在的格当前为 `one_step` 且没有被暂停（`approval.resolveTier`）；
     - 审批项由 AI 草稿带出（来源 `pipeline`，或不带指令的「换一版」），草稿的 `items_hash` 与提交的审批项一致（坐席没改过）；
     - 工单不是转人工；单项金额不超过 $300；
     - 一切报备、FSH 现金支出、通知生产厂寄出永远主管审批（Q-29）。
  2. 建审批单：`confirmation_mode = 'one_step'`、确认人记为审批人、`status = 'pending_execution'`、`execute_at = now() + 5 分钟`；草稿 → `submitted`；工单 → 待审批（6.1，D-40 ①）。
  3. 幂等：`(draft_id, request_id)` 唯一；同一草稿已有未结束的审批单时拒绝。
- **撤销**（`undoOneStep`，确认人）：条件更新 `pending_execution → cancelled`（`cancel_reason = 'confirmer_undo'`），草稿回到确认前（6.2：这次不算一次处置），工单回到待审草稿；计入该格撤销率；写审计；不进事后抽检。影响 0 行返回 409「已开始执行」（扫描已抢到）。
- **到点执行**（`approval.due_executions`）：条件更新 `pending_execution → executing`，抢到后在同一事务里再核对格的档位（被降回或暂停的已在 5.4 里转走，这里只防竞争）与动作前置条件，排 `approval.execute`；前置条件不成立按 `failed_permanent` 进执行失败，通知确认人。
- **客户又来信**（订阅 `ticket.inbound_appended`）：条件更新 `pending_execution → cancelled`（`new_inbound`），草稿失效，按新来信重新处理；不计熔断（6.3）。已进 `executing` 的不取消，按 R-AP-06 在绑定回复前暂停。
- **降回、熔断与暂停**（R-AP-09 ③、D-40 ④、D-41 ⑦）：`approval.demoteCell` / `suspendCellsForIntent` 在一个事务里改格的档位，并把该格所有 `pending_execution` 的审批单条件更新为 `pending`（主管审批，发起人为原确认人，`demoted_at = now()`，截止从此刻起算），站内通知确认人。升档与降回即时生效，不进保存栏（D-40 ⑧）。
- **熔断计算**：`ai.breaker_hourly` 调 `approval.tierStats` 取撤销率（24 小时内确认人撤销的 ÷ 一步确认单数，客户又来信与降回取消的不算）与随机抽检的需更正率，各超过 30% 即 `demoteCell`；样本不足 5 单按滚动 7 天；执行后 7 天内因该动作再次来信并命中平台风险的一条照 R-AP-09 ②（D-40 ⑦）。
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

倒计时以服务端返回的 `execute_at` / `send_at` 为准；界面到 0 后写「执行中」，等下一次刷新（6.3）。

**5.4 事后抽检**

- **一步确认**（R-AP-09 ⑥，D-40 ②③）：每天 09:30 由 `ai.pick_samples` 调 `approval.pickOneStepSamples` 挑前一天已执行的一步确认单（与自动发送的抽检同一条通知，1.4），抽检量同 R-SD-03；一半随机，另一半依次按客户再次来信、改过审批项、金额从高到低补满；写挑中原因；撤销与取消的不进抽检。结果「需更正」→ 工单转人工（`sample_correction`）指派给原确认人，✦ 起草更正回复，补救动作另起审批单、一律主管审批。熔断只用随机那一半。
- **自动发送**：见 4.7。
- 抽检的标注写 `approval.one_step_sample` / `ai.sample` 与审计。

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
- Fake 按官方文档仿真：异步回执、限流、错误码、结果不明、幂等（同一幂等键只执行一次，第二次返回第一次的结果）；测试可注入故障（成功、失败、超时、异步回执、结果不明、连接中断）。文档没写明、按假设实现的行为，在 Fake 代码注释与对应待办 Comments 各记一处，答复或沙箱到位后校正。
- 真实现照官方文档写，用替身服务器回放文档里的请求与响应测试（第一期 `integration/imap-real.test.ts` 的写法）；资质到位后在开发测试环境对测试对象联调，结果记进真实环境验收矩阵。
- 写操作守卫与发信白名单见 1.7。

**6.2 各接口**

| 接口 | 动作 / 用途 | Fake 要仿真的 | 结果不明时 | 幂等 |
|---|---|---|---|---|
| 积加 | 创建售后出库单（补单 V2）；库存；配货单与单号、实际运费；运费试算；亚马逊收件人 | 补单异步：`pending` 到「已推送易仓且未缺货」或缺货、推单失败；仓库类每秒 2 次、补单与配货单列表每秒 1 次，超限返回限流错误；余额不足、权限不够 | 按我方单号查补单列表 | 我方单号 = 审批项幂等键；查到已建的不再建 |
| SP-API Feeds | 退款（订单调整 feed）、取消（订单确认 feed） | 提交返回 feedId；处理报告 5 分钟到 8 小时后出；部分成功；「卖家 × 接口」令牌桶 | 查该幂等键对应 feedId 的处理报告，不重复提交 | 本地记 `idempotency_key → feedId` |
| Shopify Admin | 退款 `refundCreate`、改地址、取消、订单备注 | `write_orders` 缺失时返回权限错误；`accessScopes` 检测；限流（漏桶） | 按订单的退款与事件列表核对 | `refundCreate` 带幂等键；其余先读后写 |
| Gmail API | 发信 `users.messages.send` | 返回消息 id；是否保留自定义 Message-ID 可配置（先决条件 4c 实测） | `rfc822msgid:` 查「已发送」 | Message-ID |
| 163 SMTP + IMAP | 发信；必要时 `APPEND` | 认证失败、客户端登录关闭、IP 限制、4xx；「已发送」自动留存可配置（先决条件 4b） | IMAP `SEARCH HEADER Message-ID`，不支持时按时刻与收件人比对 | Message-ID |
| 17TRACK | 注册单号、查轨迹 | 每秒 3 次；轨迹事件按时间推进 | — | 单号 |
| NewAPI（模型） | 11 个用途 | 按用途返回脚本化的结构化结果与流；可注入超时、5xx、校验不合格、`finish_reason=length`、实际型号变化 | — | — |
| 钉钉 | 免登换 userid；工作通知（带「打开」链接）；通讯录 | 第一期已有通讯录与通知 Fake；加免登码 → userid、可使用范围外的拒绝 | — | 工作通知按 5 分钟合并键 |

- 统一动作 10 个的结果取值一律 `succeeded`、`pending`、`failed_retryable`、`failed_permanent`、`unknown`（ADR 0009）。「发出后 · 不需审批」组（R-IN 三层）只有查件与订单备注两种（ADR 0009 第三批修订），落点与时机（规-17，回写 ADR 0009）：
  - 草稿里两者都归「发出后 · 不需审批」组，绑定在所在的那封回复上；`ticket.sendReply` 把这组动作随发信记录保存（`channel.outbound.post_send_actions`）。
  - `approval` 订阅 `ticket.reply_sent`，回复发出后才执行：订单备注直接 `runAction('order_note')`（幂等键 = 发信记录 id + 行号），结果记工单日志；查件暂无接口，生成人工操作清单指派给发送人，1 个工作日（6.4）。
  - 回复是审批单的绑定回复时同样在发出后执行；回复没发出（撤销、失败用尽、放弃并改写）就不执行。
- 积加与 17TRACK 的连接状态按 6.9（积加 10 分钟延迟阈值，17TRACK 5 小时，连续 3 次失败为连接异常），P18 卡与 G4 横幅照原型；异常与恢复通知照 11.4。
- 测试对象：Shopify 写动作只在开发店铺上联调，不在营业中的店铺上试；163 发信先对白名单内的自家地址实测（旧二期规格，仍成立）。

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
| 统一动作接口 | 各适配器 Fake（6.2），注入成功、失败、超时、`pending` 回执、`unknown`、连接中断 | 执行与重试、E-01 排队、结果不明先查询、幂等、写操作守卫 |
| 发信 | Gmail 与 SMTP Fake，「已发送」留存与按头搜索可配置 | 发信记录与同步不撞车、`In-Reply-To` / `References`、APPEND、E-02 / E-04 |
| 模型网关 | Fake 模型：按用途返回脚本化结果或流；注入超时、5xx、校验不合格、`finish_reason=length`、实际型号变化 | 流水线每一步的代码判定、降级与熔断、备用、恢复补跑、调用记录字段、暂停与恢复 |
| 时钟 | 手动时钟 | 全部扫描与时限：5 分钟待执行、排队、处理锁与编辑锁、审批 4 小时与剩 1 小时、工作日历、协商与工厂任务、7 天关闭、09:30 抽检、月末批次 |
| 钉钉 | 第一期通讯录与通知 Fake，加免登 | 公网会话、来源标记、白名单 403、可使用范围外 |

**重点测试**

- **状态机**：工单（6.1 全表含补充说明）、草稿、审批单与审批项、人工操作清单、售后单（含环节与子状态）、协商、结算批次、工厂任务——全部合法迁移与非法迁移（ADR 0008）。
- **契约常量**：三个守护测试改读 10.1 / K17、4.1、11.4（2.3）。
- **并发**：5.3 的竞争表逐行一条测试（用手动时钟把扫描与撤销排在同一时刻，验证只有一方生效）；两人同时审批只执行一次（处理锁 + 版本，AC-AP-18）；同一 `request_id` 重复提交只建一张审批单；编辑锁强制接手。
- **撤销窗口（不留痕迹，1.3）**：应用内切页后到点照常提交；`pagehide` 时立即发出、只发一次；残留项下次打开用同一个 `request_id` 重发，服务端返回第一次的结果；失败浮层的「重试」带同一个 `request_id`；请求里的成员与会话不一致时服务端拒绝。前端用单元测试（假时钟 + 假 `fetch`），服务端用幂等测试，Playwright 加一条「窗口内刷新页面」的用例。
- **一步确认**：三条适用条件与 $300（R-AP-09 ⑧）；撤销、客户又来信、降回、熔断四种退出；撤销率与需更正率的分母；升档门与暂停后的自动恢复。
- **AI 流水线**（Fake 模型）：每一步的代码判定（4.2 左列逐项）；整封转人工；补查只一次且只取 `draft` 新列的；改写只一次；5 分钟软上限；降级路径；草稿来源与统计过滤；试运行分流可复算；排队与截下；抽检挑法。
- **回归机制**：发布门 1 次且 `judge` 不拦；放开门 pass^5；升档门只看「方案与审批项」；暂停的触发与不触发清单（4.4，含 K24 进展回复模板只暂停第 13 行）；结构化部分哈希变化触发暂停；`release-pause-preview` 只读、列出的意图与格和 worker 启动后实际暂停的一致。模型输出的质量不在单元测试里测，由 `eval` 与回归在评测实例上测。
- **隔离**：生产厂只见本厂任务与必要字段、寄件完成 30 天后隐藏收件信息；公网路由白名单（`factory_portal` 与 `mobile_approval` 各自只能调自己的前缀，内网会话调公网前缀也 403）；审批人与通知的店铺范围。
- **保留期**：`integration.purge_call_records` 只删到期的；已归档来信过了 30 天仍保留原文、只是不在「已归档来信」里列出（规-16）。

**验收**：PRD 13 节全部 AC 逐条落到测试——13.1 AC-TK-01–33、13.2 AC-AI-01–50、13.3 AC-AP-01–33、13.4 AC-AS-01–39、13.5 AC-RP-01–10 与 AC-ST-01–08、13.6 AC-GL-01–02。每张待办写明覆盖哪些 AC；PRD 没有 AC 的能力（163 SMTP 与 APPEND、系统外回复、标签 ≤ 5、身份合并与拆分、17TRACK、P25 熔断、钉钉免登、公网白名单、无法供货、索赔、调用记录清理）也要有测试。

**Playwright 关键路径**：PRD 2.2 的 SC-01–SC-08，各一条端到端用例，跑在开发测试环境的 Fake 数据上。

**必须在真实环境验证的**（记进真实环境验收矩阵，接第一期待办 29；Fake 测不出来）：

- 163 企业邮箱 SMTP：发出的信是否自动存进「已发送」、能否按 Message-ID 头搜索、单邮箱每日发信上限；Gmail API 是否保留自定义 Message-ID；Gmail 与 163 发往亚马逊中转地址能否被接收（SPF / DKIM）。
- SP-API Feeds 退款与取消的处理报告延迟；Shopify 写动作（开发店铺）与 `accessScopes`；积加补单 V2、配货单、限流与 IP 白名单；17TRACK 额度。
- 钉钉内免登在手机钉钉与电脑钉钉里打开工作通知链接；内网域名与公网子域名在钉钉安全设置里能否并存。
- 公网会话 Cookie `forcome_portal_session` 在手机钉钉与电脑钉钉内置浏览器里的表现：关掉页面再从工作台或工作通知打开是否仍在会话里、24 小时无操作是否按时过期、SameSite=Lax 下从工作通知链接跳进来是否带上 Cookie（第 10 片）。
- 撤销窗口内离开页面：Chrome、Edge 与钉钉内置浏览器里 `pagehide` + `keepalive` 的请求是否送达（1.3）。
- 公网入口：caddy 只放行白名单、DNS-01 证书、限频。
- NewAPI 主备两个渠道的实际型号字段、限流、思考开关透传。
- 评测实例上的回放：海帆回信识别核对（30 封，14 节 ⑤）、AI 门槛校准（票 11 的 11-5、11-6）、上线演练。
- 性能（12 节）：来信到草稿就绪 P95 ≤ 3 分钟；「换一版」P95 ≤ 15 秒、「让 AI 起草」P95 ≤ 20 秒；近 90 天数据下列表首屏 P95 ≤ 1.5 秒。

**上线验收**（PRD 3.2，票 11 的 11-1）：① 13 节全部 AC 通过、真实环境验收矩阵通过；② AI 上线门槛按 11-5 各项、11-6 的数值达标（用回放样本校准后的数值）；③ 上线前条件齐备（11-10）。

## Out of Scope

- 面向客户的聊天窗口、电话客服（PRD 1.3）。
- 易仓直连适配器（F-MC-01，未排期）。
- 读附件与图片内容起草（D-41 ⑮，上线后的增强候选）；坐席回复带附件（票 20 Answer：本期不做，以后由负责人定）。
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
| ④ 邮件回放 | 回放 [T0−90 天, T0)，不跑 AI、不发通知，SLA 按当时时间；未回复的落「转人工 · 上线前来信」；T0 时未关闭工单的来信存附件；核对工单数与未回复数 | `mail-replay --until <T0>`（回放期间 `ticket.inbound_ready` 不发，落点见 2.5） | 整库恢复到 ② |
| ⑤ 上线补跑 | 最后一封客户来信在 T0 前 7 天内（核对不过时 48 小时）的补跑完整五步，结果只会是待审草稿或转人工；不补发超时通知 | `launch-rerun --window 7d`（或 `48h`）：逐封经 `ticket.applyTransition` 从「转人工 · 上线前来信」迁到分诊中（事件「上线补跑」），草稿来源 `launch_rerun`；可断点续跑 | 整库恢复到 ② |
| ⑥ 开放 | 恢复 worker；开放公网入口；海帆停用 | 去掉维护标记；caddy 打开公网站点 | 不再回退，只前滚修复 |
| ⑦ 上线后 | 资质到位的动作在 P22 从人工操作清单改为接口；自动发送按意图逐个放开（试运行 50% → 全量）；动作分级逐格升档；满 4 周复看「修改后」的判定 | P22、P19 操作；`ai.release_check` 每天通知满足条件的意图与格 | 放开与升档可随时降回 |

- `launch-rerun` 是新增子命令；`mail-replay` 加 `--until` 与新落点。两者都拒绝在回放没完成、worker 未停时运行。
- 恢复补跑与上线补跑共用流水线，草稿来源分开记（6.2）。
- 上线后新加店铺照第一期的写法（`order-backfill` 只补新店）。

**上线演练**（14 节）：在评测实例上用真实邮箱只读授权从头走 ② 到 ⑤，记录停机时长与核对结果；与 AI 门槛校准、海帆回信核对、知识种子共用同一次回放。演练用的命令与生产完全相同，只是目标环境为评测实例（`node deploy/deploy.mjs eval <子命令>`，评测实例作为部署脚本的第三个环境，写操作守卫与发信白名单照非生产环境）。

**上线后的发版**（第 12 片）：

- 命令照 `docs/部署说明.md`；生产发版前部署脚本用新镜像跑 `release-pause-preview`，列出这次会暂停自动发送的意图与已升档的格，操作人确认后才切换（4.4）。确认前先看清单：要避开暂停就把结构化部分与关键词清单的改动攒到一起发，或改在来信少的时段发。
- 切换后 worker 启动即暂停变了的意图与格，并立即跑一次回归；进度在 P19 对应行（「暂停 · 回归 n / 5」，K27 ⑥；动作分级页签「暂按主管审批 · 回归 n / 5」，K30 ⑤），之后由 `ai.nightly_regression` 每晚重跑，连过 5 次自动恢复原档位。
- 暂停与恢复都通知客服主管（11.4），并写进动作分级与发送配置的变更记录。

**评测实例的命令**：`seed-knowledge`（种子起草：按意图聚出高频问题，起草政策规则与问答候选，每条标来源工单与回信；可重跑、断点续跑，起草记录写审计，票 19 的 19-12）；`eval`（离线回归与门槛校准，输出 4.5 的报告）；`export-regression-cases`（脱敏后导出）。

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

### 要负责人安排的人和事（照 Leader 过审第七节）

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
- 结构化部分哈希触发暂停（4.4）：发版频繁时已放开的意图会经常短暂回到待审草稿；发版前部署脚本列出会暂停的意图与格、确认后才继续，暂停后立即跑回归，再靠每晚回归恢复。
- `check` 与 `draft` 同一个模型，可能漏检自己写出的问题：门槛校准时与 `gemini-3.5-flash` 比三类问题的漏检率（4.5）。另一家明显更好时改 P25 配置即可，但那意味着全部来信的检查都发往境外上游，超出负责人目前同意的范围（备用起草与评测），要先问负责人。

### 实施切片（草案，拆待办时细化）

每片是端到端的纵向切片（后端 + 接口 + 页面 + 测试 + 截图核对），按依赖先后排；同一行的「依赖」都完成后才开工，没有依赖关系的片可以并行。

| 序 | 切片 | 主要内容 | 依赖 |
|---|---|---|---|
| 1 | 契约常量与状态机换代 | 2.1–2.6 全部：去掉阶段机制；能力矩阵 32 行与 K17、`MATRIX` 同改；三个守护测试改读正文、删 17.1–17.3；状态枚举；工单 10 个状态与完整迁移表、加列；删 14 天规则、改 7 天关闭；新来信进分诊中、流水线桩；导航 7 入口、通知全部类型；模块依赖方向的 lint 规则；工作日历补齐；G12 第四种（`factory_portal_only`）；撤销窗口的公共队列（1.3：应用级队列、`pagehide` 时 `keepalive` 立即发出、残留补交、失败可重试带同一个 `request_id`），第一期「指定店铺」改用它，`assignStore` 补 `request_id` | — |
| 2 | 模型接入层 | `integration.model_*` 五张表、模型网关、主备与熔断、调用记录与清理、Fake 模型、P25（含「实际 xxx」标黄）、P26 模型部分；`translate`、`summarize` 接到来信 | 1 |
| 3 | 发信与人工回复 | 发信记录、Gmail 与 163 SMTP（含 APPEND、待发队列、K8 SMTP 字段与测试连接）、附件存储、编辑锁、回复类型与重复联系、中文写回复的译文与回译、手写回复的检查、模板与店铺签名、认领与改派、等外部、标记解决 | 1、2 |
| 4 | 流水线 I：分诊 | 短路、关键词清单、`triage`、代码判定、分析结果与 P03 AI 分析卡、转人工原因与横幅（I29）、降级与「AI 未处理」、恢复补跑、P26 模型熔断卡的「排队等 AI 的来信」行、改意图 | 2、3 |
| 5 | 知识库 | P16 全部、审核流、检索（过滤 + `embed` + `rerank`）、有效期、`import-knowledge` | 2 |
| 6 | 流水线 II：起草与检查 | 预取与补查、`draft`（3 版）、依据与事实芯片、`check` 与改写一次、置信度、发送方式五条（自动发送先只判不发）、草稿审阅 P01 / P02、换一版、让 AI 起草、拒绝与知识缺口 | 4、5 |
| 7 | 统一动作与人工操作清单 | 10 个动作的接口与 Fake、写操作守卫、P22 映射与风险等级、人工操作清单框架与 P15 页签、积加与 17TRACK 连接状态 | 1 |
| 8 | 主管审批 | 审批单与审批项、提交（I8、I20）、审批人与备用审批人、时限与催办、处理锁、执行与重试、E-01 排队、绑定回复与暂停待确认、回填核对、P15、「发出后 · 不需审批」组 | 6、7 |
| 9 | 售后流程 | 路径 A（I21、`extract` 预填）与路径 B、P08 确认（`assess`）、四条执行线、缺货切换、回复客户环节、索赔、终止、台账完整版 | 8 |
| 10 | 工厂工作台与公网入口 | `portal.html` 的 `/factory/*`、钉钉内免登、公网会话、P21 四类任务、退回报价、无法供货、留言、隔离、P24；真实环境验证公网 Cookie 在钉钉内置浏览器（手机与电脑）里的表现：持久保存、24 小时无操作过期、SameSite=Lax 下从工作通知跳转带上 Cookie（Testing「必须在真实环境验证的」） | 9 |
| 11 | 协商与结算 | 6.6、6.7 全部；P12、P14；月末批次与提前批次、异议、冲销 | 9、10 |
| 12 | 处理说明与回归 | P19 处理说明（K21）、版本与回滚、回归样例与运行、`judge` 与评分细则、两道门、暂停与每晚重跑（含 K24 进展回复模板改动暂停第 13 行）、暂停后回归进度显示在 P19 对应行、本周修改建议、`eval` 与导入导出命令（含 `check` 跨模型对比）；结构化部分哈希、生产发版前的 `release-pause-preview` 与部署脚本确认（4.4、「上线后的发版」）；备用模型的硬规则层与 P25「硬规则层已过 · 日期」（4.6） | 6 |
| 13 | 自动发送 | 排队与截下、试运行分流、发送配置三态、放开条件计算与通知、熔断、抽检与更正、P19 发送方式 | 12、8 |
| 14 | 动作分级与一步确认 | `approval.action_tier`、P19 动作分级（K30）、一步确认的确认与撤销、待执行扫描、降回与熔断、事后抽检（并进 09:30「今日待抽检」）、P15 里的一步确认（售后负责人只读） | 13 |
| 15 | 手机审批 | `portal.html` 的 `/approve/*`、`/api/mobile/*` 白名单、AM1–AM8、审批类通知链接 | 8、10 |
| 16 | 其余工单功能 | 合并、手工新建、重开与关闭、标签与标签库、客户档案与身份合并拆分、SLA 实时提醒与兜底进展回复、未归属推荐与自动归属、已归档来信、P04 批量与导出、P20 完整版与停用改派 | 3、6 |
| 17 | 报表、通知与运维页 | P17 完整版、11.4 剩余通知、P26 全部卡片、P27「来源」列（入口加 IP）、P23、SLA 设置（K22） | 9、13 |
| 18 | 上线命令与演练 | `mail-replay` 新落点与 `--until`、`launch-rerun`、`seed-knowledge`、回归集导入导出、评测实例环境、真实环境验收矩阵、上线演练 | 全部 |

- 起点数值（口径 #19–#22：模型熔断的次数、失败率与半开时长，渠道限速每分钟 120 次，`rerank` 召回 50 取 8 与默认开，知识去重阈值 0.88；另有 1.4 扫描每轮 200 / 500 条）先按本文开发。拆待办时每个数值都在所属待办里留出实测或校准的位置：在哪个环境、用什么数据测、怎么判定、谁定终值；结果回写本文与对应 ADR。

### 本规格新定的技术口径

回写 ADR 的修订统一标「2026-12-04 第四批」。

| # | 定了什么 | 依据 | 回写到 |
|---|---|---|---|
| 1 | 模块依赖方向 `core / integration → org → order、factory、knowledge → channel → ticket → aftersales → approval → ai`，反方向用事件或端口注入；跨模块同事务的用例放最上层，上层只做编排，业务规则留在各模块的函数里（接受外层事务）；第 9 片若编排之外的售后规则进了 `approval`，改用端口注入并回写；lint 强制 | ADR 0005 边界规则只禁止跨表读写，没定方向；第一期实际依赖已符合；避免循环 | ADR 0005 |
| 2 | 阶段机制在第 1 片一次去掉；守护测试改读 10.1 / K17、4.1、11.4 后删 17.1–17.3 | 规-05、ADR 0010 第三批修订把「何时」留给规格 | ADR 0010 |
| 3 | 撤销窗口两种做法（不留痕迹的客户端延后提交：应用级队列、离开页面时 `keepalive` 立即发出、残留补交、失败提示并可重试带同一个 `request_id`；留痕迹的服务端立即生效 + 补偿迁移），各自适用清单；第一期「指定店铺」第 1 片改成同一行为 | 6.3「不留任何痕迹」与第一期两种已有写法 | ADR 0008 |
| 4 | 扫描任务的名字、周期与每轮上限（1.4 表），抢占用条件更新，执行另排单例任务；09:30 两类抽检由 `ai.pick_samples` 一起挑、发一条通知 | 规-20、ADR 0008 第三批修订留给规格 | ADR 0008 |
| 5 | 外部调用记录保留 90 天、模型调用元数据长期、正文 30 天，每日清理任务 | 规-15、ADR 0012 第二批修订 | ADR 0009、0012 |
| 6 | 已归档来信的 30 天只是可查、可恢复的窗口，原文长期保留 | 规-16、ADR 0004 | ADR 0004；PRD 11.1 消息「归档」措辞 |
| 7 | 订单备注与查件同属「发出后 · 不需审批」组，随所在回复发出后由 `approval` 执行 | 规-17、ADR 0009 第三批修订 | ADR 0009 |
| 8 | 公网构建入口 `portal.html`，路由组 `/factory/*`、`/approve/*`，按通知目标或角色落组 | 规-18、ADR 0007 第三批修订 | ADR 0007 |
| 9 | 公网会话 Cookie `forcome_portal_session`（公网子域名、HttpOnly、Secure、SameSite=Lax、24 小时无操作过期），`origin` 三值，按前缀强制，与内网 Cookie 并存 | 规-18、ADR 0010 第三批修订 | ADR 0010、0003 |
| 10 | 审计加 `source` 字段五值；P27「来源」列写入口加 IP | 规-19、ADR 0003 第 57 行 | PRD 11.1 AuditLog；ADR 0003 |
| 11 | 改写与重新起草归 `draft` 用途，单次时限写在代码里；界面一档另加中文写回复的译文与回译 30 秒、I21 `extract` 15 秒 | 规-12、ADR 0012 两档时限 | ADR 0012 |
| 12 | 会暂停自动发送与已升档格的改动清单（含 K24 进展回复模板）；结构化部分与关键词清单按哈希在发版后判断；生产发版前部署脚本比对哈希、列出会暂停的意图与格、确认后才继续；暂停后的回归进度在 P19 对应行 | 规-11；第一轮审阅 | ADR 0012、0013、0014 |
| 13 | 实际型号变化：主模型等同改模型；备用变了重跑备用的硬规则层，不过则停用备用；硬规则层只对 `triage`、`draft`、`check` 的备用，P25 标「硬规则层已过 · 日期」/「未过 · 已停用」与「实际 xxx」 | 规-10、ADR 0012 修订、业务取舍第 6 条 | ADR 0012 |
| 14 | 硬规则层补亚马逊无电话号码与表情；电话用 `libphonenumber-js`，表情用 `Extended_Pictographic` 正则 + 颜文字清单 | 规-03、票 17 | ADR 0014 |
| 15 | 进展回复作为流程键 `progress_reply` 有自己的回归样例；K24 进展回复模板就是它的处理说明 | 规-07、业务取舍第 3 条 | ADR 0014 |
| 16 | 批发联系的时限写在 P19「批发与合作」处理说明正文里，不另设配置项 | 规-02；处理说明本来就写「何时给哪种方案」 | — |
| 17 | 「上线前来信」横幅做在配置开关后面、默认关，原型等核对结果再画 | 规-04 | — |
| 18 | 弱依据只对上一个店铺才推荐；对上多个店铺视为依据不足 | 规-08（与 I33 ③ 一致） | PRD R-ST-02（v2.52） |
| 19 | 模型熔断：5 分钟内失败 ≥ 5 次且失败率 ≥ 50% 打开，30 分钟后半开；计失败的错误类型 | ADR 0012 只定了「按用途 × 模型」 | ADR 0012 |
| 20 | 每个渠道自己限速，起点每分钟 120 次，批量任务用一半 | ADR 0012「对每个渠道自己限速」没有数值 | ADR 0012 |
| 21 | `rerank` 默认开，召回 50 取 8，门槛校准时比较开关两种效果再定 | ADR 0012 第三批修订把 `rerank` 的取舍留给规格 | ADR 0012、0014 |
| 22 | 知识候选去重的相似度阈值起点 0.88，校准后定 | 票 19「去重」没有数值 | ADR 0014 |
| 23 | 处理锁、编辑锁都用「最后一次用户操作时刻」判超时，心跳只证明在线；审批与草稿提交用 `version` + `request_id` | R-TK-06、R-AP-03，第一期编辑锁写法 | ADR 0008 |
| 24 | 一步确认的服务端校验清单与事务边界、撤销与扫描的竞争规则（5.2、5.3） | R-AP-09、D-40、D-41 ④–⑦ | ADR 0008、0014 |
| 25 | 不可逆动作批准要带 `confirmedIrreversible`，手机与电脑一致 | AM 批准确认、6.3 | ADR 0010 |
| 26 | 评测实例作为部署脚本的第三个环境 `eval`，守卫照非生产 | 票 11、ADR 0004 第三批修订 | ADR 0013 |
| 27 | 上线补跑子命令 `launch-rerun --window`（`7d` 或 `48h`），`mail-replay --until` | 14 节 ④⑤、票 10 | ADR 0013；`docs/部署说明.md` 随第 18 片 |
| 28 | 模型网关在 `integration`；全部有提示词的用途在 `ai`（`knowledge` 用途的周任务也在 `ai`，结果写回 `knowledge`） | ADR 0012「接入层在 integration」；依赖方向 | ADR 0005、0012 |
| 29 | 草稿依据：事实编号由代码生成，句子到依据的标注由代码校验存在与取值一致，落 `ai.draft.basis` | ADR 0014 修订（动作声明出处）推广到事实 | ADR 0014 |
| 30 | 试运行分流 `sha256(工单号)` 首字节奇偶 | 票 17「确定性哈希」没定算法 | ADR 0014 |
| 31 | `check` 与 `draft` 同模型：门槛校准时与 `gemini-3.5-flash` 比三类问题的漏检率，写进校准报告；改用另一家要先问负责人 | 第一轮审阅 | ADR 0012、0014 |
| 32 | 上层模块的跨模块用例只做编排（见 #1）；09:30 抽检、路径 B 建单是样例 | 第一轮审阅 | ADR 0005 |

### 业务取舍的决定（2026-12-04）

负责人 2026-12-04 第一轮审阅定了第 1–9、11 条，第 10 条未定。PRD 与原型照改（v2.52，D-42），本文各节已同步（括号里写落在哪）。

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

## Comments

- 2026-12-04（合成，任务 task_e60fbf59a18c）：由 `.scratch/phase2-delivery/spec.md` 与 `.scratch/phase3-ai-reply/spec.md` 合成，依据 PRD v2.51、原型、ADR 0001–0015（含本次第四批修订）、探路票 01–21 与发现清单。旧二期规格里仍成立、照搬进来的：外部接口与 Fake 的两层与守卫、发信规则（Message-ID、两个回复头、结果不明先查、APPEND、失败归类）、163 SMTP 字段与授权码复用、审批人与备用审批人、执行与重试与 E-01 排队、绑定回复与暂停待确认、售后执行线与缺货切换、协商与结算、工厂隔离、先决条件与风险。旧规格里只为「第二阶段过渡」写的部分（第二阶段入口配置、转人工 · 人工处理、I19、阶段切换与映射、`CURRENT_PHASE = 2`）全部不要。旧三期概要的「`triage` + `draft` 共 60 秒」「500 封历史样本」已被 ADR 0012、0014 的修订取代。
- 2026-12-04（第一轮审阅，任务 task_bf1d0a4bc3a8）：改了四处——1.3 不留痕迹的撤销窗口（应用级队列、离开页面 `keepalive` 立即发出、残留补交、失败可重试，第一期「指定店铺」第 1 片照改）；1.1 上层只做编排；4.4 生产发版前的哈希比对与确认、暂停后的回归进度在 P19 对应行，「首次上线」后补「上线后的发版」；4.5 `check` 的跨模型对比与「待确认与风险」一条。业务取舍 1–9、11 条已定（PRD v2.52，D-42），第 10 条未定；其余 26 条新定口径同意，#19–#22 的起点数值在切片表后写明拆待办时留实测或校准位置；新增口径 #31、#32。状态先标 `needs-triage`：分诊标签里没有「审阅中」，用「待评估」表示还在审，两轮审阅处理完再改 `ready-for-agent`。
