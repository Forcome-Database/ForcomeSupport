# 04: 撤销窗口与留痕迹操作的 settle

Status: resolved
Blocked by: 02, 03

规格：[首次上线：合并期规格](../spec.md) 实施切片第 3 片「事件扇出、队列策略、撤销与扫描基础」，拆法 ②（第 3 片拆成两张）；开工顺序见 [delivery-plan.md](../delivery-plan.md)。

依赖：02 工单状态机换代；03 事件扇出、队列策略与周期任务基础。第 3 片拆出的第二张。依赖 02：补偿迁移与 `deferPublish` 改的是第 02 张导出的 `applyTransition`（规格切片表第 3 片已订正：这部分另依赖第 2 片）。

依赖本张的：14、15、20、55、57（第 61 张依赖全部，不列）。

**What to build:** 用户点下可撤销的操作后，内容区右下角的撤销浮层给 5 秒撤销：不留痕迹的一类在窗口结束后才提交，切页、刷新、关标签都不会丢，也不会提交两次；留痕迹的一类立即生效，撤销是补偿迁移，对外的事件与通知等生效 10 秒后才发，撤销了就整组不发。第一期的「指定店铺」与台账「设为已完成」改用这两套公共写法。

## 规格落点

- 实施切片第 3 片「主要内容」中 1.3 与 G5 的部分
- 规格 1.3 撤销窗口的两种做法（不留痕迹：应用级公共队列、`pagehide` + `keepalive`、`localStorage` 残留补交、失败可重试带同一 `request_id`、服务端核对成员；留痕迹：`settled_at` + 各模块 `time_limits`、撤销带 `settled_at IS NULL`、补偿迁移从目标状态出发、`applyTransition` 的 `deferPublish` 与 `ticket.publishStatusChanged`）
- 规格 5.3 竞争表「撤销留痕迹操作 vs settle」「撤销留痕迹操作 vs 之后的迁移」两行
- 规格 Testing「撤销窗口（不留痕迹，1.3）」一条
- 要读的 ADR：ADR 0008（第四批修订：撤销窗口的两种做法）、ADR 0007。正文之后的修订按时间读到最后；有「修订（2026-12-04 第四批，合并期规格）」一节的以它为准，标「第五轮」的是定稿轮的改动。
- 规格是唯一的依据：本待办只写指针，表名、列名、任务名、枚举代码照规格原文用；与 PRD 不一致时以 PRD 为准（`CLAUDE.md`「实现依据」）。

## 覆盖的 PRD 条目

- —（基础；1.2–1.4、1.8）

## 负责的页面与画板

- `StatesAfterSales`：S15（设为已完成改走 settle）
- `GlobalStates`：G5
- 画板截图在 `design/spec/shots/<画板>.png`，逐字核对读同名 `design/<画板>.dc.html`；对照见 `docs/agents/prototype.md`。

## 负责的非终态（规格 1.8）

- 「留痕迹操作 · 已生效未 settle（标记无需回复、标记解决、关闭工单、撤回审批单、设为已完成）」（本张负责：机制）

## 验收

- [x] 第一期「指定店铺」改走不留痕迹的公共队列，`assignStore` 补 `request_id`；第一期台账「设为已完成」改走留痕迹的 settle
- [x] 浮层提示按 G5：普通浮层右上堆叠最多 3 条；可逆操作的撤销浮层固定在内容区右下、带倒计时，不占那 3 条的名额（PRD G5、ADR 0007）
- [x] 测试：前端单元测试（假时钟 + 假 `fetch`）：应用内切页后到点照常提交；`pagehide` 时立即发出、只发一次；残留项下次打开用同一个 `request_id` 重发；失败浮层的「重试」带同一个 `request_id`
- [x] 测试：服务端幂等测试：同一 `request_id` 返回第一次的结果；请求里的成员与会话不一致时拒绝
- [x] 测试：Playwright：「窗口内刷新页面」的用例
- [x] 测试：5.3 两行各一条两事务屏障测试：撤销与 settle 交错只有一方生效；补偿迁移在对象已不在目标状态时返回 409（C-1，用工单的一种留痕迹操作做机制测试）
- [x] 1.8「留痕迹操作 · 已生效未 settle（标记无需回复、标记解决、关闭工单、撤回审批单、设为已完成）」（机制）：掐掉正常推进（事件不发，或处理者抛错直到重试用尽），断言该行「兜底」一列的扫描把对象推进了或交给了人（「在人手上」的行断言队列、角标或通知）
- [x] 实现后用示例数据夹具渲染同一画面，按 1440 × 900 截图存到 `.scratch/phase2-launch/shots/`，与上面「负责的页面与画板」列出的原型画板逐块比对（结构、文案、字段与顺序、状态、交互、设计令牌），截图路径与核对结果写进本待办 Comments
- [x] `pnpm test:unit`、`pnpm test:integration`、`pnpm fixtures:verify`、`pnpm typecheck`、`pnpm lint` 通过；有迁移时 `pnpm db:verify` 通过
- [x] 没有改动本待办范围以外的行为：第一期已有的测试与守护测试照常通过（含「本期行为不变」的条目，见 delivery-plan）

## 需要外部条件的部分

- 真实环境：Chrome、Edge 与钉钉内置浏览器里 `pagehide` + `keepalive` 的请求是否送达（Testing「必须在真实环境验证的」）。用假 `fetch` 与 Playwright 能验到发出与重发；送达率要在开发测试环境用三种浏览器各点一次，不阻塞开发。

## Comments

**实现记录**（2026-12-05，工作者会话 8b3555fd，分支 `Forcome-Database/fs-04-undo-settle`）

留痕迹一类（服务端）：
- `core/settle.ts`：`UNDO_WINDOW`（5 秒）、`SETTLE_AFTER`（5 秒窗口 + 5 秒宽限）、`withinUndoWindow`（≤ 10 秒接受撤销）、`isSettleDue` / `settleDueCondition`（> 10 秒才 settle，`$now` 传扫描时刻）、`UndoConflictError`（`app.ts` 统一映射为 409 `{ error: 'undo_conflict', message }`）。
- 迁移 0045：`core.client_request` 表；列 `ticket.status_change.settled_at` / `undone_at`、`ticket.ticket_message.no_reply_settled_at`、`aftersales.aftersales.settled_at`，各带一条部分索引和约束。迁移 0046：把已有数据按生效时刻回填为已 settle，不补发事件。
- `ticket/ticket-status.ts`：
  - `applyTransition` 返回 `statusChangeId`，新加两个选项：`deferPublish`；`compensates`（严格补偿指定的那一条）。
  - 可撤销的迁移（`UNDOABLE_EVENTS`：全部标记无需回复、标记解决、关闭工单）记下时 `settled_at` 留空，`ticket.status_changed` 等 settle 时才发。
  - 撤销事件（`undo_*`）按 C-1 从目标状态出发：最近一条迁移不是被撤销的那条时，409「工单已有新的变化」；那一条已 settle 时，409「已超过撤销时限，工单保持……」。撤销成功给原记录置 `undone_at`，补偿迁移本身不发事件。
  - 新导出 `publishStatusChanged(tx, statusChangeId)`，给撤回审批单补发事件用。
- `ticket/no-reply.ts`：
  - 撤销按协调者的决定走 C-1，见下「改了的断言」。
  - 撤销用条件更新，带 `no_reply_settled_at IS NULL`。
  - 新增 `settleNoReplyMarks`，发 `ticket.no_reply_marked`。
  - 来信行锁仍是第一期的 `.for('update')`，工单行改为 `lockForUpdate`。
- `ticket/time-limits.ts`：加第 4 步 settle（每轮最多 500 张，一张一个事务，先锁工单再 settle）。
- `ticket/events.ts`：新增 `ticket.status_changed`、`ticket.no_reply_marked`。
- `aftersales`：
  - 新增 `events.ts`（`aftersales.completed`）和 `time-limits.ts`（新扫描 `aftersales.time_limits`，每分钟，每轮 500 条，登记进 `jobs.ts`）。
  - `status.ts` 的撤销完成先 `lockForUpdate`，已 settle 的 409「已超过撤销时限，这张单保持已完成」。
  - 示例夹具与历史导入写入的已完成单直接记为已 settle。

不留痕迹一类：
- 服务端：
  - `core/client-request.ts`：`runClientRequest` 按 (操作, `request_id`) 幂等、核对成员；新增 `assertSameMember`。
  - `channel`：`assignStore(tx, …)` 改为接收外层事务；接口经 `runClientRequest` 调用。
  - 新加中间件：先核对成员，再查能力与店铺范围（见下「出入」③）。
  - contracts：`assignStoreInputSchema` 加 `requestId`、`memberId`（`clientRequestFields`）；新增 `clientRequestMessages`。
- 前端：
  - 新增 `lib/deferred-submit.ts`，是应用级待提交队列，写法见 ADR 0007 同日修订。
  - `lib/api.ts`：`assignStore` 带 `keepalive`，新增 `callKeepalive`，不支持 keepalive 时退用 `sendBeacon`。
  - `pages/tickets/unassigned-mail.ts` 改用这个队列；入口 `main.tsx` 登记操作；`router.tsx` 的 `SignedIn` 在登录后 `resume`。
  - `lib/session.ts`：「退出登录」先 `flush`；删掉 `onSessionEnd`（撤销未提交项的旧机制，已没有使用者）。
  - `pages/aftersales/ledger-actions.tsx`：撤销完成遇到 409 改用 `showActionError`，浮层写「已刷新为最新内容，请核对后再操作。」，不给重试。

G5 与文档：
- 原型：`design/spec/build_ds.py` 改 G5 说明，重新生成 `design/GlobalStates.dc.html` 与 `design/spec/shots/GlobalStates.png`（只改了说明文字）。`DesignSystem` 重新生成后没有变化。
- ADR 0007、0008 各加「修订（2026-12-05，第 3 片落地：合并期待办 04）」一节。

为什么自己写队列、不用现成库：要的是四件事的组合——到点才提交、`pagehide` 时用 `keepalive` 立即发出、`localStorage` 残留补交、重试带同一个 `request_id`。已装的 TanStack Query 的 mutation 持久化（`persistQueryClient` 加 `resumePausedMutations`）只管离线时暂停的 mutation，不管窗口计时和 `pagehide`；也没有找到维护活跃、覆盖这个组合的库。队列只有约 300 行，用假时钟测试覆盖。

**改了的断言（改前 → 改后）**
- 第一期待办 17 的「标记无需回复」撤销被 C-1 取代（协调者决定，见 `.scratch/phase1-reporting/issues/17-P05工单详情与标记无需回复.md` 第 39 行与 ADR 0008「待办 17 落地」）：
  - 改前：撤销照样清掉标记；工单是已解决、撤销后又有未回复来信时，经 `transitionIfAllowed` 回到之前的状态；迁移表不允许时状态不变，200。
  - 改后：
    - 标记引起了迁移、工单之后又迁移了：409「工单已有新的变化」，标记保留、状态不动；
    - 标记没引起迁移：200，只清标记，不撤回别的来信的标记引起的迁移。
  - 第一期没有专门断言这一条（写在 `no-reply.ts` 文件头和 `transitionIfAllowed` 的写法里）；AC-P1-01（两封都标记、撤销第二封回到待回复）照旧通过。新口径的两种情况见 `undo-settle.int.test.ts`。
- `apps/web/e2e/unassigned-mail.spec.ts`：
  - 「不撤销」：请求体断言 `{ storeId }` → `{ storeId, requestId, memberId }`；另断言收到结果后 `localStorage` 已清。
  - 「撤销窗口内退出登录」：
    - 改前：还没提交的指定一律撤销，什么都不发；
    - 改后：退出前先立即提交（带周敏的成员 id），收到结果再退出，到点后不再发。依据规格 1.3「只有窗口内点『撤销』才算撤销，其余情形按提交处理」。
  - 「撤销窗口内另一个标签页换人登录」：
    - 改前：前端到点先查 `/api/me`，换了人就当作撤销；
    - 改后：到点照常提交，真实接口返回 403 `member_mismatch`；浮层写「指定店铺失败：登录的成员已更换，这项操作没有提交」「来信仍在未归属店铺队列里」，不给重试；真实队列里来信还在。
  - 「指定后 5 秒内撤销」：去掉等 `/api/me` 的两轮往返（不再查 `/api/me`）。
- 台账撤销完成失败：
  - 改前：所有失败都给「立即重试」；
  - 改后：409（已被别人改过，或已 settle）写「已刷新为最新内容，请核对后再操作。」，不给重试（重试必然再 409）。`ledger-states.spec.ts`「撤销失败：数据已被他人修改」照旧通过。

**验收证据**
- ① 指定店铺走公共队列，`assignStore` 补 `request_id`；台账设为已完成走 settle：
  - 前端：`unassigned-mail.ts`；服务端：`channel/routes.ts`、`aftersales/time-limits.ts`；
  - 测试：`unassigned-mail.int.test.ts`「撤销窗口结束后的提交」6 条，`undo-settle.int.test.ts`「设为已完成的 settle」3 条。
- ② G5：e2e `ledger-states.spec.ts`「右上已有 3 条浮层时设为已完成」：右上 3 条失败浮层都在，右下撤销浮层可见、带倒计时；点「撤销」后单子回到进行中，右上仍是 3 条。截图见下。
- ③ 前端单元测试：`apps/web/src/lib/deferred-submit.test.ts`，9 条，用假定时器、假 `fetch`、假 `localStorage` 和假 `pagehide`，经真实的 `api.assignStore` 发请求：
  - 到点提交（应用内切页）；
  - `pagehide` 立即用 keepalive 发出、只发一次；
  - 残留项下次打开时用同一个 `request_id` 重发，别的成员的丢弃；
  - 断网后重试带同一个 `request_id`；
  - 另有：撤销、退出前提交、409 / 403 不重试、失败项在 pagehide 时补发。
- ④ 服务端幂等：`unassigned-mail.int.test.ts` 6 条：
  - 重放返回第一次的结果；
  - 第一次 409 的重放仍是 409；
  - 并发同一 `request_id`；
  - `member_mismatch`，含拿别人的 `request_id`；
  - 换上来的成员没有能力或店铺范围时仍是 `member_mismatch`、不记越权访问；
  - 缺字段返回 400。
- ⑤ Playwright「撤销窗口内刷新页面」：
  - 派发 pagehide 后立即发出一次（走 `sendBeacon` 退路，页面收不到响应，`localStorage` 留着这一项）；
  - 真的刷新时不再发；下次打开用同一个 `request_id`、带周敏的成员 id 补交，补交后 `localStorage` 清空，到点也不再发；
  - 真实队列里来信还在，说明什么都没真的提交；
  - 写法限制见 ADR 0007 修订；整个文件每条重复 3 遍跑，36 条全部通过。
- ⑥ 5.3 两事务屏障测试（`undo-settle.int.test.ts`，`interleave`）：
  - 「撤销 vs settle」：标记无需回复、设为已完成，各测两种先后；
  - 「撤销 vs 之后的迁移」：标记解决后客户又来信，再撤销 → 409；标记无需回复同理。
- ⑦ 1.8 兜底：生效后第一轮扫描掉了（处理者抛错），下一轮照样 settle 并发事件。标记无需回复、设为已完成各一条。
- ⑧ 截图：见下「截图与原型核对」。
- ⑨ 检查（本机，提交前）：结果见下「检查」。
- ⑩ 范围外行为：第一期已有的单元、集成、e2e 测试照常通过（结果同上）。除上面「改了的断言」列出的几条外，没有改别的断言。

**截图与原型核对**（e2e 环境：开发登录加示例数据夹具，1440 × 900；时钟冻结在撤销倒计时剩 4 秒；截图脚本是临时的，截完已删）

| 截图 | 画面 | 对照画板 |
|---|---|---|
| `.scratch/phase2-launch/shots/04-s15-complete-undo.png` | P13 台账（9 月示例），王磊把 S-20260911-0018（Laura Bennett）设为已完成后的撤销浮层 | `StatesAfterSales` S15 ① |
| `.scratch/phase2-launch/shots/04-g5-three-notices-and-undo.png` | 右上 3 条「设为已完成失败：网络不可用」，同时右下撤销浮层 | `GlobalStates` G5 |
| `.scratch/phase2-launch/shots/04-p04-assign-undo.png` | P04 未归属店铺，周敏把 Lucía Herrera 指定到 forcome.mx 后的撤销浮层（提交用接口桩） | `GlobalStates` G5、`StatesInbox` I17 ② |

逐项核对：
- S15 ① 文案，与 `design/StatesAfterSales.dc.html` 逐字一致：「S-20260911-0018 已完成」「缺 2 项，已标黄待回填」「4s」「撤销」，带主色倒计时条；单子是同一张（Laura Bennett，缺寄出日期、快递单号）。✔
- 撤销后台账回到进行中、不再标缺，界面即时可见；对外事件（`aftersales.completed`）等 settle 时才发，界面上不体现。✔
- G5 的两个容器：
  - 普通浮层在右上（顶栏下方，上 68、右 16），堆叠最多 3 条；
  - 撤销浮层在内容区右下（右 24、下 16），带倒计时，不占那 3 条的名额。
  - 截图里两者同时出现、互不挤占，与改过的 G5 说明一致。✔
- G5 浮层卡片样式（宽 360、12 圆角、1px 边线、md 阴影、图标、×、倒计时条）沿用第一期待办 21 的 `notify`，本张没改。✔
- 设计令牌：没有新样式，没有组件库带来的新视觉差异。✔

不属于本张、截图里与原型不同的块：
- 台账的失败浮层（断网）只有标题加「立即重试」，没有原型 G5 样例那样的说明行。这是第一期待办 21 的写法，本张没改。
- P04「到达」列「12-05 10:02」与 SLA 徽标挨得很近。这是第一期待办 15 的列宽，本张没碰。

**出入与处理**
- ① G5 的位置：待办原文写「右上角浮层给 5 秒撤销」「右上堆叠最多 3 条，可逆操作带『撤销』」；第一期已经做成两个容器（撤销在内容区右下）。问过协调者（msg_1dc3280d51b9），定为保持两个容器，处理如下：
  - 改了待办第 12、40 行；
  - 改了 `build_ds.py` 的 G5 说明（样例图不动），重新生成 `GlobalStates` 画板与截图，`DesignSystem` 没变；
  - 写了 ADR 0007 修订；
  - 加了 e2e「右上已有 3 条时撤销浮层仍在、可点」；
  - PRD 不改。
- ② 标记无需回复的撤销：第一期写法与 C-1 冲突，问过协调者，按 C-1 做（见上「改了的断言」），写了 ADR 0008 修订。
- ③ 成员核对的先后（技术类，自己定）：规格只写「服务端核对成员」，没写和能力、店铺范围检查谁先谁后。我定为先核对成员（中间件 `assertSameMember`）。否则换上来的成员没有指定店铺的能力（如王磊）时，会报「你的角色没有这项权限」；店铺在他范围外时，还会以他的名义记一条「越权访问被拒」，可那个人并没有做这项操作。已写进 ADR 0008 修订。
- ④ 页面卸载时还在途的 keepalive 请求会被浏览器接着发出，Playwright 的接口桩拦不住，扣住不回应的也会漏出去。前两版刷新用例因此真的指定了 e2e 库里的 Lucía（e2e 库每次启动重建，影响只在那一轮）：
  - 第一版直接刷新；
  - 第二版先扣住请求再刷新，单独跑能过，全量跑时偶发漏出。
  现在的写法让这条用例走 `sendBeacon` 退路、当场回应，刷新那一刻没有在途请求，记在 ADR 0007 修订里。第一版的结果也说明：真实刷新时请求确实发出、并在页面卸载后被服务端处理；下次打开确实用同一个 `request_id` 补交了。送达率仍按「需要外部条件的部分」在开发测试环境验证。
- ⑤ 本机环境：系统里没有 VC++ 运行库（`System32` 下没有 `vcruntime140.dll`），eslint 的 import 解析器（`unrs-resolver`）的原生绑定加载失败。`pnpm lint` 和 `module-boundaries.test.ts` 因此全部报「Cannot find native binding」。我只在这两条命令的 `PATH` 前加上 uv 带的 CPython 3.13 目录（里面有 `vcruntime140.dll`）就跑通了，没改任何文件。建议本机装 VC++ Redistributable。
- 规格与 PRD 没有需要回写的出入：1.3 写的全部做法都已落地，`ticket.publishStatusChanged` 也按规格的名字导出。

**交接**（依赖本张的 14、15、20、55、57）
- 留痕迹操作的写法：
  - 对象记生效时刻，`settled_at` 留空；
  - 撤销：先 `withinUndoWindow`，再做带 `settled_at IS NULL` 的条件更新，0 行时抛 `UndoConflictError(中文说明)`；
  - 各模块的 `time_limits` 用 `settleDueCondition` 取候选，一个对象一个事务，`lockForUpdate` 后条件更新置 `settled_at`，同一事务里 `tx.publish`。参照 `aftersales/time-limits.ts`。
- 工单：
  - 第 55 张的关闭、撤销关闭直接用 `close` / `undo_close`：自动延后发事件，由 `ticket.time_limits` settle。
  - 第 20 张撤回审批单：
    - 撤回时用 `applyTransition(tx, id, 事件, { deferPublish: true, … })`，记下返回的 `statusChangeId`；
    - 撤销撤回用 `{ compensates: statusChangeId }`，工单之后又迁移时得到 409；
    - approval 自己 settle 时调 `ticket.publishStatusChanged(tx, statusChangeId)`。
- 不留痕迹的操作：
  - 前端：`deferredSubmits.register({ name, send, settled })`，再 `schedule(操作, 对象键, 参数, 成员 id, 毫秒)`，页面用 `pendingKeys(操作)` 隐藏排队中的对象。参照 `pages/tickets/unassigned-mail.ts`。
  - 后端：接口在能力检查之前挂 `assertSameMember` 中间件，处理函数里用 `runClientRequest(runtime, { operation: '模块.操作', requestId, memberId, sessionMemberId }, 结果 schema, (tx) => …)`；contracts 的请求体加 `clientRequestFields`。
- 事件：`ticket.status_changed { ticketId, statusChangeId, from, to, event }`、`ticket.no_reply_marked { ticketId, messageId }`、`aftersales.completed { aftersalesId, completedAt }`。现在都没有订阅方，`tx.publish` 只记 debug 日志；要用的待办把自己的订阅登记进 `eventRegistry`。
- 任务：新增 `aftersales.time_limits`（每分钟）；`ticket.time_limits` 加了第 4 步 settle。
- 表与列：`core.client_request`；`ticket.status_change.settled_at` / `undone_at`；`ticket.ticket_message.no_reply_settled_at`；`aftersales.aftersales.settled_at`。迁移号用到 0046，下一张从 0047 起。

**检查**（本机，提交前，最后一次改动之后跑）
- `pnpm typecheck` 通过。
- `pnpm lint` 通过：ESLint 与 Prettier 都过；本机 `PATH` 要先加 VC 运行库目录，见「出入」⑤。
- `pnpm test:unit`：106 个文件、1300 条通过，含 `deferred-submit.test.ts` 与 `module-boundaries.test.ts`。
- `pnpm test:integration`：61 个文件、706 条通过，含 `undo-settle.int.test.ts` 14 条、`unassigned-mail.int.test.ts` 26 条、`migrations.int.test.ts`。
  - 前一轮全量跑时 `report-tickets.int.test.ts`「worker 重启过……验收日的柱为 73」因 30 秒用例时限超时（30022ms）。
  - 我在 HEAD（a0da65c）的临时工作区与本分支交替量这一条：基线 18.3 秒、19.1 秒，本张 19.5 秒、19.7 秒。差别在波动范围内，是这条用例本来就离时限不远、负载高时偶发超时，不是本张带来的；临时工作区已删。
  - 再跑一轮全量全部通过。
- `pnpm fixtures:verify` 通过：「示例数据夹具与 data.py 一致」。
- `pnpm db:verify` 通过：「No schema changes」「迁移与表结构一致」。
- Playwright 全量：145 条通过（14.4 分钟）。前一轮全量里刷新用例的第二版漏出了真实请求（见「出入」④），改写后 `unassigned-mail.spec.ts` 每条重复 3 遍 36 条通过，再跑全量全部通过。
