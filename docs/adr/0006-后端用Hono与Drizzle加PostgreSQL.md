---
status: accepted
---

# 后端用 Node 24 + Hono + Drizzle + PostgreSQL 18，锁与实时推送都落在数据库上

后端技术栈（2026-09-24 用户同意）：

- **运行时与框架**：Node.js 24 LTS；Hono + `@hono/zod-openapi`。REST 接口直接用 `packages/contracts` 的 zod 模式声明，自动生成 OpenAPI 文档；前端用 `hono/client` 获得端到端类型。
- **数据库**：PostgreSQL 18，一个库；每个模块一个 schema，与 ADR 0005 的模块边界一一对应；`report` 使用只读角色。
- **数据访问与迁移**：Drizzle ORM，表结构写在各模块目录内；drizzle-kit 生成 SQL 迁移文件并提交进仓库，部署时先跑一次性的 `migrate` 容器。
- **数据约定**：主键用 UUIDv7，业务编号另设一列，由 `core` 在事务内生成；时间用 `timestamptz`（UTC）；金额用 `numeric(12,2)` + 币种，另存汇率与美元折算值；主表带 `version` 列做乐观锁；不做软删除，作废、取消用状态表示。
- **锁**：编辑锁（R-TK-06）与处理锁（R-AP-03）实现为数据库租约行（持锁人、加锁时间、最后活动时间），前端每 30 秒心跳，超时视为已释放，用单条 SQL 原子取锁。
- **审计**：应用层在同一事务内写入，记录操作人、角色、来源 IP 和完整的前后值；不用数据库触发器。
- **实时推送**：SSE。api 通过 PostgreSQL `LISTEN/NOTIFY` 获知变化，只推「某个对象变了」，前端收到后重新拉数据。
- **Compose 服务**：`caddy`（HTTPS、托管前端静态文件、外网路径白名单）、`api`、`worker`、`migrate`、`postgres`；附件存本地卷，经 `core` 的存储接口读写。是否加 Redis，由「讨论：后台任务与流程引擎」决定。

## Considered Options

- Fastify + tRPC：类型体验最好，但接口不是标准 REST，以后要把动作暴露为 MCP 工具或给外部调用，还得再包一层。
- NestJS：结构重，自带的模块系统与 ADR 0005 的 lint 边界重复。
- Prisma：有独立的 schema 语言，复杂查询要退回原生 SQL；Kysely 则需要自己写迁移。
- 锁和推送用 Redis：多一个有状态组件，要多备份一份；每天约 300 封来信的量级，数据库完全够用。
- WebSocket：双向通信在这里用不上；轮询会让锁释放和新来信有明显延迟。
- MinIO：社区版已砍掉管理界面，许可证改为 AGPL；本地卷加每日备份足够。

## Consequences

- 所有有状态的东西都在 PostgreSQL 和附件卷里，备份与恢复只需要处理这两处。
- `LISTEN/NOTIFY` 只在单个数据库内生效；api 扩成多个实例时，每个实例各自监听即可，不用改代码。
- 前端必须实现心跳和 SSE 断线重连；锁的剩余时间以服务端时间为准。

## 修订（2026-09-24，交叉审查复核，见 `.scratch/tech-plan/reviews/复核结论.md`）

- **锁的活动时间**：租约行的「最后活动时间」是最后一次**用户操作**的时间（编辑、点击、输入），不是心跳时间。前端心跳只证明连接仍在，并携带最后一次用户操作时间；服务端按它判断 5 分钟（R-TK-06）或 10 分钟（R-AP-03）无操作后释放。验收须覆盖「页面开着但不操作」的场景。
- **收信并发**：消息表对「邮箱 + Gmail 消息 ID」加唯一约束，冲突即视为重复；归并在事务内按「店铺 + 订单号」或「店铺 + 客户渠道身份」取 `pg_advisory_xact_lock` 后再查再写；归并任务幂等。
- Compose 服务中「是否加 Redis 由后台任务讨论决定」已由 ADR 0008 定为不加。

## 修订（2026-10-04，待办 01 落地）

- **工具链**：TypeScript 6.0（typescript-eslint 尚不支持 TypeScript 7 的原生编译器）；后端用 tsdown 打包成 `dist/api.mjs`、`dist/worker.mjs`、`dist/migrate.mjs`，工作区包打进包里，其余依赖留在 `node_modules`；本机开发用 tsx 直接运行源码。三个入口共用 `core` 的 `startRuntime(数据库地址, { role })` 组装数据库连接池与 pg-boss；`core` 不再单独导出建连接池、建任务队列的函数，避免绕开它。
- **schema 与迁移**：schema 名就是模块名（`order` 是 SQL 保留字，drizzle 自动加引号，手写 SQL 必须写成 `"order"`）。drizzle-kit 读 `apps/server/src/modules/*/schema.ts`，迁移在 `apps/server/drizzle/`，执行记录在 drizzle-kit 默认的 `drizzle.__drizzle_migrations`；手写 SQL（角色、授权等）用 `drizzle-kit generate --custom` 生成空迁移再填写。CI 的 `pnpm db:verify` 重新生成一次，迁移目录有变化即失败（改了表却没生成迁移）。
- **执行迁移的数据库用户**需要 CREATEROLE（或为超级用户），因为迁移要创建 `report_reader` 角色并授予自己；生产库开通时由运维按此授权。
- **数据约定的落地**：主键默认值用 PostgreSQL 18 内置的 `uuidv7()`；列助手 `primaryId`、`timestamptz`、`amount`、`currency`、`version` 由 `core` 导出，各模块建表一律使用。每个费用项另存的汇率、汇率日期与来源、冻结美元值（PRD 11.1 AfterSales）随售后台账待办（19、20）按 R-AS-08 一起定义列组合，届时补进 `core` 的列助手。集成测试逐表核对：时间列都是 timestamptz、JSON 列都是 jsonb、numeric 都是 (12,2)、有金额列的表必须有币种列、`version` 是非空整数且默认 1、主键是 UUIDv7 的 `id`；例外登记在测试里并写明原因。
- **乐观锁**：主表更新经 `core` 的 `updateWithVersion(tx, 表, { id, version }, 新值)`，只在版本一致时更新并把版本加 1；没命中抛 `OptimisticLockError`，接口统一返回 409（`{ error: 'optimistic_lock', message: '数据已被他人修改' }`，不带表名与行 ID）。数据不做物理删除，没命中即视为版本冲突。它按 id 更新，调用方要先在店铺范围内取到对象（拿到 version）再调用；店铺范围的编译期约束随 04 号待办加到各模块仓储。
- **report 只读角色**：迁移创建 `report_reader`（NOLOGIN），授予应用自己的数据库用户；对各模块 schema 有 USAGE、全部表的 SELECT 以及以后新表的默认 SELECT，读不到 `pgboss` 与 `drizzle`。`report` 模块经 `runReportQuery` 在只读事务里 `SET LOCAL ROLE report_reader` 后查询，不另设登录账号与口令。
- **审计表** `core.audit_log`：操作人姓名与角色在写入时快照；带对象所属店铺 `store_id`，供 PRD 10.2 的店铺范围过滤；动作写成「对象.动词」（如 `store.create`、`member.disable`、`auth.login`），对象类型取 `contracts` 的 `auditObjectTypeLabels`（与 P27 筛选一致）。`core` 只对外提供写入 `recordAudit`；不带店铺范围的读取函数只供 `core` 内部与测试，不从 `index.ts` 导出（ADR 0010），P27 的查询由 30 号待办按 10.2 实现。
- **事务的当前时间**：`core` 的 `transaction(runtime, fn)` 在事务开始时从可注入时钟取一次时间（`tx.now`），事务内的审计与业务写入共用；回放与测试换成手动时钟即可。
- **业务编号**：`core.business_number_counter` 按（编号种类，计数周期）upsert 加 1，并发事务在同一行上排队，事务回滚则号不被占用。

## 修订（2026-10-04，待办 02 落地）

- **前端调接口**不用 `hono/client`，改为 `fetch` + `contracts` 的 zod 模式解析，原因见 ADR 0007 修订（前端不能引用后端代码）；接口仍用 `@hono/zod-openapi` 以 `contracts` 的模式声明。
- **接口约定**：请求参数不符合模式返回 400（`{ error: 'invalid_request', message: '请求参数不对：…' }`），不存在的接口返回 404 的 JSON（`{ error: 'not_found', message: '接口不存在' }`），请求体不是合法 JSON 返回 400 `invalid_request`，框架抛出的其他 HTTP 错误为 `http_error`，错误码与说明的形状是 `contracts` 的 `apiErrorSchema`。
- **会话表** `org.session`（ADR 0010 修订）：令牌只存 SHA-256，`member_id` 有索引供停用时失效会话。

## 修订（2026-10-05，待办 07 落地）

- **表单字段级错误**：保存类接口判断出字段填错时，模块抛 `core` 的 `FieldValidationError(fields)`，接口统一返回 400 `{ error: 'invalid_request', message: '请按提示修改后再保存', fields }`；`fields` 的键是字段路径（如 `name`、`mailboxes.2`），值是写在字段下方的中文说明（「哪里错 + 怎么改」），形状见 `contracts` 的 `FieldErrors` 与 `apiErrorSchema.fields`。要查库的错误（店铺名、邮箱重复等）与表单本身能判断的错误在同一次响应里列全（K8：保存后定位到第一个错误）。请求体形状不符（类型不对）仍是不带 `fields` 的 400。
- **先查后写的唯一性**：「不能重复」要给出字段级错误，所以先查后写，并在事务级咨询锁下串行（店铺配置用 `pg_advisory_xact_lock(hashtext('channel.store_config'))`），表上另有唯一约束兜底（`lower(name)`、进线邮箱地址）。
- **编辑与乐观锁**：编辑接口先比版本号（不是最新的返回 409，表单是照旧版本填的，不拿别人改过的数据判断对错），再把表单本身的错误与查库的重复一次列全；更新经 `updateWithVersion`。
- 迁移 `0005_channel_store`：`channel.store`（店铺）、`channel.store_mailbox`（进线邮箱，地址小写、全表唯一）。

## 修订（2026-10-05，待办 10 落地）

- **参考数据用迁移写入**：所有环境都要有、内容相同的配置数据（第一个是来源规则表的平台通知与营销规则）由 `drizzle-kit generate --custom` 生成的自定义迁移写入（迁移 0009，`INSERT … ON CONFLICT DO NOTHING`），随 `migrate` 进入生产；示例数据夹具只用于非生产环境，不能承担这类数据。只在某些环境才有、或要等业务提供的内容（真实生产厂邮箱、其他供应商名单）拿到后另写迁移补。第一期没有维护页面，改规则也写迁移。
- **给已有数据的表加必填列分三步**：先在 `schema.ts` 里按可空加列并生成迁移（0008），再用自定义迁移给旧行补值（0009），最后改成 `.notNull()` 生成 `SET NOT NULL`（0010）——迁移在有数据的库（本机、开发测试环境）上也能执行，不依赖先清数据；三步都由 drizzle-kit 生成或登记，`pnpm db:verify` 照常通过。

## 修订（2026-10-05，待办 19 落地）

- **费用项的一组列**：PRD 11.1 要求每个费用项保存原币、汇率、汇率日期与来源、冻结美元值。`core` 的 `feeColumns(键, 列名)` 一次定义一个费用项的列（第一期先有原币金额 `键` 与币种 `${键}Currency`，20 号待办在这里补汇率等列），表上用 `feeCurrencyCheck` 保证「有金额就有币种」（没登记的费用项两列都空）。售后单的四个费用项（产品成本、运费、额外赔偿、其他）与列的互换只在 `aftersales/fees.ts` 一处，读出时缺币种直接报错，不静默按美元处理。
- **日历日期用 `date`**：费用发生日、寄出日期是北京时间的日期而不是时刻，用 PostgreSQL `date`（drizzle `mode: 'string'`，`YYYY-MM-DD`）；「时间一律 timestamptz」只约束时刻。
- **承担比例只存工厂一侧**：三组各一个 `smallint`（`*_factory_pct`），CHECK 0–100；FSH 一侧 = 100 − 工厂，由 `contracts` 的 `ratioPairsOf` 写成两侧。
- **参考数据**（续 10 号待办的约定）：迁移 0012 写入集团内两家生产厂（FQD、FZJ）与 R-AS-02 的四类默认比例，所有环境相同；SKU 与生产厂的归属表要等业务提供（32 号待办），在那之前只在非生产环境随示例数据灌入（加载步骤 `factory.parts`），拿到后另写迁移。
- **带着既有编号写入的对象**：示例数据、历史导入沿用原编号写入后，用 `core` 的 `reserveBusinessNumbers(tx, 'aftersales', 序号)` 把全局递增的计数推到至少这个值（只用于不按日重置的编号），之后新发的号接在后面；`businessNumberSequence` 从编号里取序号。示例台账预留到原型用过的最大序号（含第一期丢弃的待确认单 S-20260911-0022，夹具字段 `aftersalesLastSequence`），以后补回那张单不会撞号。
- 迁移 `0011_aftersales_ledger`（售后单、默认比例、生产厂、配件）、`0012_aftersales_reference_data`（上面的参考数据）。

## 修订（2026-10-05，待办 20 落地）

- **费用项的汇率与冻结美元值**：`core` 的 `feeColumns` 补齐一个费用项的整组列——原币金额与币种、冻结美元值 `*_usd`（numeric(12,2)）、汇率 `*_rate`、汇率日期 `*_rate_date`（`date`）、来源 `*_rate_source`（欧洲央行 / Frankfurter / 手工修改）。汇率是「1 USD = 汇率 原币」，numeric(12,6)，不是金额（迁移测试的 `NUMERIC_COLUMNS_NOT_MONEY` 登记）。美元金额不折算：汇率三列为空、美元值等于原值；非美元按费用发生日取汇率，冻结美元值四舍五入到分。约束由 `feeChecks` 一次给出（`*_currency_check` 沿用原名、新增 `*_conversion_check`：美元值只跟着金额，汇率三列同有同无、只用于非美元且大于 0，美元金额的美元值等于原值，非美元有美元值就有汇率）。
- **「有金额就有美元值」由应用把关**：`aftersales/fees.ts` 的 `feesOf` 读出时缺美元值直接报错，不写进数据库约束——加列时开发与开发测试库里已有非美元的示例单（S-20260911-0020），迁移取不到它当时的汇率。加列分三步（续待办 10 的约定）：0013 按可空加列与约束（旧行全空能通过），0014 自定义迁移给美元金额补美元值，非美元的示例单由加载步骤 `aftersales.ledger` 按夹具补齐（只补缺美元值的行、只动汇率与美元值的列）；生产库此时没有台账数据。
- **汇率表** `core.exchange_rate`：日期 + 币种唯一，`rate` numeric(12,6)、来源（欧洲央行 / Frankfurter，`contracts` 的 `publishedRateSources`；费用项的来源另有「手工修改」，`rateSources`），只增不改（每日同步遇到已有的日期跳过），已保存的金额冻结了自己的汇率，后来的同步不回改（E-20）。「按日期取汇率」`exchangeRateOn` 取当天、缺失时取此前最近一个有汇率的日期，不取之后的。
- **十进制运算用 big.js**：EUR 交叉计算（6 位小数）、折算美元（到分）都四舍五入（ROUND_HALF_UP，不是银行家舍入），不经浮点；算法在 `contracts/exchange-rate.ts`（`crossRate`、`usdOf`、`normalizeRate`），前端抽屉的即时折算与后端冻结的值一致。`contracts` 以源码被打进后端产物，产物里对 big.js 的引用留在 `node_modules`，所以后端也直接依赖 big.js（同 zod）。
- **按日期取的汇率没有时**：保存时在该金额上报错、不保存（不存没有美元值的金额）；同步一次写入的行多（第一次是 1999 年起的全量，上万行），分批 INSERT，避开 PostgreSQL 一条语句 65535 个参数的上限。
- 迁移 `0013_exchange_rates`（汇率表、费用项的汇率与美元值列与约束）、`0014_aftersales_fee_usd_backfill`（美元金额补美元值）。

## 修订（2026-10-05，待办 21 落地）

- **迁移 0015**：售后单加取消原因与时刻（`cancel_reason`、`cancelled_at`）、确认保留的已产生费用（一个费用项一列布尔 `<费用项>_kept`，只在已取消的单上有值，没登记的项为空）、最近保存的人（`updated_by_name`，G7 横幅写谁改的）与完成时间索引。原登记的费用列取消时不动，售后成本视图（22）按保留项计、原登记额在悬停里。两条 CHECK 把关状态与时间：只有已完成的单有完成时间；只有已取消的单有取消原因、时刻与保留项（历史导入的单可以没有完成或取消时间）。
- **「适用字段是否齐全」不写成 SQL**：缺失字段与当月登记完整率都在应用层用 `contracts` 的 `missingFields` 判断（与前端同一条规则；坐席拿不到费用与比例，所以台账每行由后端算好 `missing`，只对已完成的单算）。当月按完成时间换成北京时间的本地时刻比月份（`completed_at AT TIME ZONE 'Asia/Shanghai'`），日界不随 UTC 走；历史导入不计。第一期台账量小，按月取已完成的单在应用层数，以后变慢再挪进视图。
- **编辑登记与补登一个接口**（`PATCH /api/aftersales/{单号}`，体 `{ version, changes?, rates? }`）：服务层把这次提交盖到原登记上，按 `contracts` 的 `registrationItems`（登记项清单，前后端共用）逐项比较。进行中按新建登记的规则整张校验（不适用的字段清空；改了原币金额、币种或费用发生日的项按费用发生日重新取汇率，没改的保留原来冻结的值）；已完成只认原来空着的、或按 R-AS-08 算缺的项（例如退款的额外赔偿登记成 0），其余已填的项改了报「已完成的单只能补登缺失的字段」，原值一律不动，只校验这次填的项。随保存一起改汇率在同一个事务里先改字段、再改汇率（同 `PUT …/rates` 的 `applyRateChanges`），版本只加一次，改字段与改汇率各记一条审计。

## 修订（2026-10-05，待办 22 落地）

- **视图**：用 drizzle 的 ``pgSchema(…).view(名, 列).as(sql`…`)`` 写在模块的 `schema.ts`，由 drizzle-kit 生成 `CREATE VIEW` 迁移（0016；`drizzle-kit generate --name …` 起个看得懂的名字，SQL 写成子查询 + 外层求和，迁移文件可读）。计算列在视图里显式 `::numeric(12, 2)`。迁移测试的数据约定（主键 UUIDv7、有金额就有币种列等）只针对基表，视图另有一条：金额列是冻结的美元值，numeric(12,2)、列名以 `_usd` 结尾、不带币种列。视图依赖的列以后改类型或删除时，迁移要先删视图再重建。`report_reader` 的默认授权对以后新建的视图同样生效（迁移测试按 relkind 'v' 核对）。
- **合计在应用层求和**：「缺字段」筛选在应用层判断（ADR 本文「待办 21 落地」），合计行也就在应用层用 big.js 把视图逐行的美元值相加；承担金额 `costShares` 逐行四舍五入到分（ROUND_HALF_UP），两方之和恒等于费用合计，合计行为各行之和。
- **默认的费用发生日按服务端时钟**：台账查询没给的一端由接口按注入的时钟取本月（`contracts` 的 `defaultFeeDateRange(businessDate(now))`），响应的 `range` 写这次按的起止，另带 `defaultRange`（本月），界面据它判断条件是否就是默认（选回本月时地址栏不写起止、不出「清除筛选」）；「今天」以服务端为准（演示的 `CLOCK_START`、测试的手动时钟都跟着走），前端不自己算。
- **导出文件**：exceljs（规格指定）在内存里同步生成，响应类型 `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`，文件名放 `Content-Disposition` 的 `filename*`（UTF-8 编码），行数放 `X-Export-Rows`（`contracts` 的 `EXPORT_ROWS_HEADER`），`Cache-Control: no-store`；不落盘、不留存。导出记一条审计：动作 `ledger.export`（「对象.动词」，报表随 25 为 `report.export`）、对象类型「导出」、对象 `aftersales.ledger`（「登记台账」），后值写文件名、筛选条件（含这次按的起止）、行数与是否含财务字段，店铺为筛选的店铺（没筛为空）。被拒的导出（店铺范围外 403、条件写错 400）没有文件，不记导出。exceljs 4.4 的几个间接依赖已标弃用（fstream、rimraf 2 等），只在生成文件时用，后续有维护更好的同类库再换。

## 修订（2026-10-06，待办 30 落地）

- **审计动作登记表**：写审计只能用 `contracts` 的 `auditActions` 登记过的动作（叫法、对象类型、快照种类、筛选键）；每种快照的结构在 `contracts/audit.ts` 的 `auditSnapshotSchemas`（财务字段用 `financeField` 标出）。`core` 的 `recordAudit` 按登记表做类型检查：动作必须登记过、登记了对象类型的只能写那一种（越权访问可以是任何对象）、前后值要合快照结构。新增一种审计动作：登记动作与快照结构，并在 `contracts/audit-describe.ts` 补字段表（列哪些字段、顺序、写法）；没登记的动作与结构里没声明的键在 P27 一律不显示（失败封闭）。
- **对象名是写入时的快照**：`object_label` 写对象的编号或名称（售后单号、店铺名、「登记台账」等），P27 的「对象」列与对象编号搜索按它；越权访问的对象是店铺时写店铺名（`requireStores` 的 `objectLabel` 可给取名函数，只在越权时才查一次，`aftersales` 的 `storeAccessTarget`）。较早没写名字的店铺记录在显示时按 ID 补上店铺名。
- **按日期区间查时刻列**：北京时间没有夏令时，区间写成「≥ 起始日北京时间 0 点、< 截止日次日北京时间 0 点」（`calendar` 的 `startOfBusinessDate`、`addDays`），不在 SQL 里做时区换算。
- **P27 的查询**：`core.audit_log` 按时间倒序（同一时刻按 ID），一页 10 条，另一个计数查询给总条数与其中越权访问的条数；页码超过最后一页时给最后一页。对象编号搜索是 `ILIKE` 包含，`%` `_` `\` 按字面匹配。现有索引（时刻倒序、操作人、店铺、对象）够用，第一期不加。

## 修订（2026-10-06，待办 27 落地）

- **迁移 0017：导入记录 `aftersales.history_import`**：每张历史导入的售后单一行，只增不改（所以没有 `version`）。行标识 `source_key`（映射表 `rowKey` 各列的值）全表唯一：重跑时据此跳过已导入的行，并发的两次导入也只会成功一次；同模块的外键指向售后单，`aftersales_id` 也唯一。两个标注 `usd_assumed`（原表没有原币，按美元导入）、`fee_date_from_registered`（原表没有费用发生日，取原登记日期）落在这里——协调者 2026-10-06 决定标注只落数据层与导入报告，P13 本期不加新标识；缺的字段不另存，按 R-AS-08 随时算（台账「待回填」「缺 N 项」）。原表这一行的原值（表头 → 单元格文字）存 `jsonb`，连同来源文件、行号供追溯。
- **读表与映射表**：表格用已装的 exceljs 读（`.xlsx`；`.csv` 只收 UTF-8，Excel 默认另存的 GBK 直接报错），单元格只留文字、数值、日期、空——公式取计算结果，百分比格式的数值写成「50%」，Excel 的日期单元格按 UTC 给出的年月日时分就是原表看到的值，按北京时间理解。映射表是 JSON（随镜像打包，导入命令可用 `--mapping` 换一份），由 zod 严格校验：字段名写错、别名指向认不出的取值、默认状态写错，导入前就报错。
- **导入在一个事务里**：先取咨询锁（同一时间只跑一次导入）；店铺、负责人、生产厂与已导入的行标识开始时各查一次（同一事务连接上依次查，不并发）；每行一个保存点，坏行只回滚自己（编号也不占用），其余照常导入；试运行走同一条路径、最后抛出回滚，报告的单号与错误和正式导入一致。编号 `nextBusinessNumber(原登记日期北京时间 0 点)`，按原登记日期先后、同一天按原表行序发号，序号接在已有的单之后。金额按费用发生日（原表没有时取原登记日期）经 `convertFees` 折算，与新建登记同一套取汇率的规则（当天没有取此前最近一个有汇率的日期，都没有时整行不导入）。每张导入的单记一条审计 `aftersales.import`（P27 动作「历史导入」，操作人「系统」，后值为完整登记）。
- **导入期间新建登记要等**：售后单号的全局计数是一行，导入（含试运行）的事务从第一张单发号起一直占着它，直到提交或回滚；这期间 P13 新建登记保存时会等导入结束再拿号。选整体一个事务是为了试运行与正式导入走同一条路径、报告的单号一致，以及「一次导入」的原子语义；导入是上线前的一次性操作，几千行在本机几秒内完成，所以接受，并在 `docs/部署说明.md` 第 10 节提醒安排在无人登记的时段。以后若要在业务时段导入大表，改为分批提交（每批一个事务，试运行仍整体回滚）。

## 修订（2026-10-06，待办 06 落地）

- **迁移 0020 / 0021：成员的最近登录与最近修改人**：`org.member` 加 `last_login_at`、`changed_at`、`changed_by_name`（ADR 0010 修订）。0021 是 `drizzle-kit generate --custom` 的一次性数据修补：从 `core.audit_log` 取每人最后一条「登录」补最近登录、取最后一条成员记录补最近修改人。迁移里的一次性修补可以跨 schema 读（迁移由库的属主执行），代码里 `org` 仍不读 `core` 的表；只补空值，重跑无害。
- **整批保存的写法**：P20 的保存（`org/team.ts` 的 `saveTeam`）在一个事务里先取咨询锁、按 ID 一次取出这次改到的成员、比版本号，再逐人 `updateWithVersion`；字段错误用 `FieldValidationError` 的路径键「成员 ID.roles」，与表单的点分路径同一个约定，前端按键拆回每一格。

## 修订（2026-10-06，待办 11 落地）

- **订单镜像的表**（迁移 0023）：`order.platform_order`（UUIDv7 主键；「店铺 + 平台订单号」唯一，订单名是部分普通索引 `WHERE name IS NOT NULL`——平台保证店铺内唯一，但不在库里加唯一约束，万一撞名也不让整页写入失败、同步卡住，按订单名查时取平台更新时间最新的一笔；亚马逊没有订单名；商品行、收件地址、履约单号是 jsonb，类型在 `order/schema.ts`；总额 numeric(12,2) + 币种）、`order.order_sync`（店铺 × 数据源一行，唯一约束）。`integration.credential` 的密文、IV、认证标签是 `bytea`（drizzle 的 `customType`，在 JS 中是 Buffer）。`order` 是 SQL 保留字，手写 SQL 写成 `"order".platform_order`。

## 修订（2026-10-06，待办 12 落地）

- **迁移 0024**：`order.platform_order` 加亚马逊的列（`fulfillment_channel` MFN / AFN、`promised_ship_by`、`promised_delivery_by`），金额与币种改为可空（亚马逊待付款的订单还没有金额；CHECK `platform_order_total_pair` 要求两列同时有或同时没有）；`order.order_sync.source` 加 `amazon_orders`（取值由应用层枚举约束）；新表 `order.order_queue`（订单通知队列的拉取与检查记录，整个环境一个队列一行，UUIDv7 主键 + `name` 唯一）。

## 修订（2026-10-07，待办 16 落地）

- **迁移 0027**：`ticket.ticket_message` 加来信的 `source`、`channel`、`first_reply_at`、应回复来信的 `sla_due_at` 与 `sla_result`（取值由应用层枚举约束；CHECK `ticket_message_sla_pair` 要求两列同时有或同时没有——生产厂、其他供应商的来信与我方回复都没有），我方回复的 `auto_reply`（默认 false）；部分索引 `ticket_message_sla_pending_idx (sla_due_at) WHERE sla_result = 'pending'` 与 `ticket_open_last_inbound_idx (status, last_inbound_at) WHERE status <> 'closed'` 给每分钟扫描用；`ticket.status_change` 加 `channel_message_id`（触发的消息，跨模块不设外键）；新表 `ticket.pending_reply`（等来信的我方回复：`channel_message_id` 唯一、它回复的 Message-ID 数组 `reply_to`、`(mailbox, gmail_thread_id)` 索引；只存不满 24 小时的，表很小，按 `= ANY(reply_to)` 查不另建 GIN）。**迁移 0028**（自定义迁移）回填已部署的工单消息与状态变更记录。

## 修订（2026-10-14，待办 18 落地）

- **实时推送的落地**：业务事务里 `core` 的 `announceChange` 执行 `pg_notify('forcome_change', 内容)`——随事务提交送出、回滚不送，同一事务内容相同的只送一次；内容只说哪一类变了（`tickets`、`unassigned_mail`，站内通知 `notifications` 另带接收人的成员 id，NOTIFY 有 8000 字节上限，接收人每 100 个分一条）。api 进程用 `core` 的 `createChangeFeed(数据库地址)` 开一条专门的连接 LISTEN（不占连接池；第一位订阅者到来时才连，之后一直保持——还没人连过推送的测试与进程不占这条连接），连接出错或断开 5 秒后重连，重连上给所有订阅者送 `resync`（断开期间的变化可能漏了）；进程退出时先关它，各条推送随之结束（订阅时登记的关闭回调）；浏览器断开时立即退订，数据库连不上、还在等监听建立的连接也不挂着。
- **SSE 接口**：`GET /api/live`（`org/live.ts`，按会话与成员决定推什么，所以在 `org`）：Hono 的 `streamSSE`；开始监听后先发 `event: ready`（带 `retry: 5000`），之后每条变化发 `event: change`、`data: {"topic": …}`（`contracts/live.ts`），不带数据——浏览器让对应缓存失效后照常经各自的接口重新拉取（店铺范围、财务字段照常过滤）。工单只推给有「查看工单」能力的，未归属店铺队列只推给有「指定店铺」能力的，站内通知只推给接收人；不再按店铺范围细分（推送里没有数据，多拉一次无妨）。每 25 秒写一行注释心跳（`LIVE_HEARTBEAT_MS`，保住经代理的连接），顺带重新核对会话（见 ADR 0010「待办 18 落地」）。经 caddy 与 Vite 开发 / 预览服务器的代理照常流式转发（`text/event-stream` 不缓冲）。
- **测试**：主接缝里 `startTestHarness` 为每个测试库建同样的变化来源（`liveHeartbeatMs` 可调短），用例在进程内打开 `/api/live` 读事件流，写法见 `apps/server/test/live.int.test.ts`。

## 修订（2026-10-14，待办 24 落地）

- **报表口径视图与部分索引**：`ticket.customer_trigger_event`、`ticket.customer_letter`（迁移 0031，见 ADR 0005「待办 24 落地」）。报表按到达时间取一段期间，配两个部分索引：`ticket_message (received_at) WHERE direction = 'inbound' AND source = 'customer'`、`status_change (channel_message_id) WHERE` 新建或重开。视图只放口径、不做聚合；以后变慢再改物化视图（规格 report 一节）。
- **带参数的表达式不能在 GROUP BY 里重写一遍**：drizzle 把 `to_char(received_at AT TIME ZONE $1, …)` 这类表达式在 SELECT 与 GROUP BY 里各编一次参数号（`$1`、`$5`），PostgreSQL 认不出是同一列而报「must appear in the GROUP BY clause」。按选出的列分组时写序号（`groupBy(sql\`1, 2\`)`，`report/tickets.ts` 的每日工单量），或把时区等常量写成字面量。
- **日界**：报表按北京时间的日期归期，期间换成 [起始日 0 点, 截止日次日 0 点) 的时刻比较（`@forcome/calendar` 的 `startOfBusinessDate`），每日的分组用 `to_char(… AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`。

## 修订（2026-10-14，待办 33 落地）

- **迁移 0034–0036**（按时关闭的到期时刻与邮箱同步到的时刻，ADR 0008「待办 33 落地」）：照「给已有数据的表加列分三步」——0034 生成迁移加 `ticket.status_change.due_at` 与 `channel.mailbox_sync.synced_through`（都可空），0035 用 `--custom` 回填已有按时关闭的到期时刻（`synced_through` 不回填，下次同步成功时写上），0036 生成迁移加约束「按时关闭 ⇔ 有到期时刻、不晚于发生时刻」。

## 修订（2026-10-15，待办 35 落地）

- **迁移 0037–0039**（进线邮箱的服务商，ADR 0015「待办 35 落地」）：「加列分三步」也用于**改列名**——0037 生成迁移加新列（`store_mailbox.provider` / `imap_host` / `imap_port`、`mailbox_sync.imap_cursor` / `imap_backfill_cursor`、`message.provider_message_id` / `thread_id`、`mail_replay_item.provider_message_id`、`ticket.pending_reply.thread_id`，都可空）与表 `integration.mailbox_credential`；0038 用 `--custom` 回填（已有的进线邮箱为 `gmail`，消息标识与线程从 `gmail_*` 列抄过来，只补空值）；0039 生成迁移改为必填、把唯一键、主键与索引换到新列、删掉 `gmail_*` 列，加「163 企业邮箱要有服务器与端口」的约束。代码只读写新列；迁移的一次性回填跨 schema（`ticket.pending_reply`）同 0021 的做法。

## 修订（2026-12-05，第 13 片落地：合并期待办 19「pgvector 镜像与备份恢复」）

依据：合并期规格 3.7「pgvector」与第 13 片（S-19）；镜像、备份与恢复的部分见 ADR 0013 同日修订。

- **pgvector 扩展**：迁移 0040（`drizzle-kit generate --custom`）执行 `CREATE EXTENSION IF NOT EXISTS vector`，装在 `public`：类型 `vector` 与 `<=>` 等运算符按默认 search_path 解析，各模块 schema 里的向量列写成不带 schema 的 `vector(n)`（drizzle 的 `vector()` 列生成的就是这样）；类型与函数的使用权限 PostgreSQL 默认授予 PUBLIC，`report_reader` 读得到向量列。知识检索的写法（`vector(1536)` 列 + HNSW `vector_cosine_ops` 索引 + `ORDER BY embedding <=> 查询向量 LIMIT k`）由 `apps/server/test/pgvector.int.test.ts` 用临时表核对；`knowledge.entry` 等表与索引随第 14 片（待办 20）。
- **执行迁移的用户须是超级用户**：pgvector 不是受信任扩展（`vector.control` 没有 `trusted`），`CREATE EXTENSION vector` 要超级用户。修订（2026-10-04，待办 01 落地）的「执行迁移的数据库用户需要 CREATEROLE（或为超级用户）」改为：执行迁移的用户是超级用户——Compose 里是数据库镜像的 `POSTGRES_USER`，本来就是；生产库若改用非超级用户执行迁移，运维先以超级用户在库里建好扩展，0040 的 `IF NOT EXISTS` 即跳过。
- **迁移在空库与第一期库上都能跑**：`apps/server/test/migrations.int.test.ts` 各建一个空库（`test/database.ts` 的 `createEmptyDatabase`），一个直接执行全部迁移，一个先灌「第一期库」夹具 `apps/server/test/fixtures/phase1-db/phase1.sql.gz`（第一期最后一版迁移 0039 上灌示例数据、worker 把示例来信归并成工单之后的整库 `pg_dump`，只有原型示例数据）再执行；核对迁移全部执行完、vector 扩展装好、第一期的成员、店铺、进线邮箱、来信、工单、客户、售后单与审计的行数不变、再执行一次是空操作。以后各期加的迁移都会在第一期库上跑一遍——开发测试环境的库就是第一期库，部署时 migrate 先于 seed 与重放来信——加非空列却不回填之类的问题在这里失败。夹具冻结、不重新生成；某期的迁移有意删改第一期数据时，改这组断言并写明原因。

## 修订（第 2 片落地，2026-12-05，待办 02）

- **迁移 0042–0044**（工单状态机换代，ADR 0008「修订（第 2 片落地）」）：照「给已有数据的表加列分三步」——0042 生成迁移按可空加列（第 19 张、第 03 张先合入占用了 0040、0041，本张的三条随之改号为 0042–0044）（工单的负责人、转人工原因与说明、优先级、紧急度、执行失败、等外部、挂着的审批单、售后两个标记、AI 未处理、注入嫌疑、发送结果不明的那封、`status_change_due_at`、`merged_into_id` 自引用外键；来信的分析结果、归档与 `attached_at`）；0043 用 `--custom` 按「第一期数据迁移映射表」改写第一期数据（待办 02 Comments，重跑无害）；0044 生成迁移把 `attached_at` 改必填、重建两个「开着的工单」部分索引（终态为已关闭、已合并）、加到期时刻、合并到、等外部三条一致性约束与 7 天关闭的部分索引，重建工单量视图。
- **数据迁移改了带延迟约束触发器的表之后，要先当场核对再在同一批迁移里对它做 DDL**：drizzle 的 `migrate` 把待执行的迁移放在同一个事务里，0043 改了工单行，0007 的 `ticket_status_matches_log`（`DEFERRABLE INITIALLY DEFERRED`）留着待触发的检查，0044 在工单表上建索引就报 `cannot CREATE INDEX "ticket" because it has pending trigger events`——空库（测试库）里没有行被改、发现不了，有第一期数据的开发测试库才会遇到。0043 末尾 `SET CONSTRAINTS "ticket"."ticket_status_matches_log" IMMEDIATE`（当场核对、清掉待触发的事件）再 `… DEFERRED`（后面的迁移照常在提交时核对）。以后的数据迁移改了工单（或别的带延迟约束触发器的表）同样处理；集成测试 `ticket-states.int.test.ts`「第一期数据迁移映射」在只迁移到 0039 的新库里写入第一期数据再迁移到底，覆盖这条路径；第 19 张的 `migrations.int.test.ts`「第一期库」夹具（第一期示例数据归并成工单后的整库导出）也在这条路径上跑这三条迁移。

## 修订（第 9 片落地，2026-12-05，合并期待办 10）

依据：PRD R-TK-06、E-12，合并期规格 3.6 `ticket`「编辑锁」、3.8 `ai` 的回复检查与凭证，本 ADR「锁的活动时间」与 ADR 0008 第四批修订「锁」（口径 #23）。实现在 `apps/server/src/modules/ticket/edit-lock.ts`、`reply-composer.ts` 与 `apps/server/src/modules/ai/reply-*.ts`。

- **编辑锁的租约行**：`ticket.edit_lock` 一张工单一行（持锁人、加锁时刻、最后一次用户操作时刻、被强制接手的人），主键就是工单 id（不是业务实体，登记为「主键是 UUIDv7 的 id 列」的例外，`migrations.int.test.ts`），检查约束「最后操作不早于加锁」。超时在读时按时刻判（最后一次用户操作满 5 分钟视为已释放，不等扫描），每分钟的 `ticket.time_limits` 删掉超时的行并推送工单变化，让别人的只读横幅及时消失。
- **加锁、续期、强制接手先锁工单行**（`lockForUpdate`，加锁顺序照第四批修订：工单 → 售后单 → 审批单 → 草稿），与发送、合并等同一张工单的写操作串行；已关闭、已合并的工单拒绝（400）。别人持着、没超时时加锁 409，返回当前的锁（谁、从几点开始）。
- **心跳只证明在线**：`POST …/edit-lock/heartbeat { idleMs }` 只对自己持着、没超时的锁生效，把最后一次操作推到「此刻 − idleMs」且只进不退；心跳不加锁、不续回已超时的锁。前端还没有用户操作时报满 5 分钟（只进不退，不会因此提前释放）。
- **强制接手**：客服主管（`ticket.supervise`）在别人持着、没超时时可接手，接手人持锁、被接手的人记进 `takenOverFrom`（G7 横幅只给他看），记审计；没有别人在编辑 409「没有其他人在编辑这张工单」。
- **坐席手动发送要持锁**：`ticket.sendReply` 加 `manual`，手动发送在发送的同一事务里核对发送人持着没超时的编辑锁（`assertEditLockHolder`），系统发送（自动发送、随审批发出）不核对；发出后释放。恢复补跑与自动发送到点核对用 `hasActiveEditLock` 判「有没有人持编辑锁」。
- **回复框的状态是只读接口**：`GET /api/inbox/tickets/{number}/reply`（是否未关闭、编辑锁、发信邮箱与渠道、最近一封我方回复的发信状态、编辑期间又来的客户来信）没有副作用，自动选中时取它也不加锁（ADR 0007 第 5 片修订）。
- **`ai` 的接口放在 `/api/ai/tickets/{number}/…`**（`reply-check`、`replies`）：Hono 的子应用中间件作用于同前缀的所有路由，与 `ticket` 的 `/api/inbox/tickets/*` 共前缀会让两个模块的中间件互相套上；分开前缀后各模块只挂自己的中间件。发送接口先 `assertSameMember`（成员已更换 403）再查能力，`request_id` 经 `runClientRequest` 按「`ai.send_reply` + request_id」去重。

## 修订（第 9 片落地，2026-12-06，合并期待办 12）

依据：合并期规格 3.5 `channel`、3.6 `ticket`、3.7 `knowledge.asset`，协调者 2026-12-06 的决定（图片不存 bytea）。实现在迁移 0063（原 0057，三次合入主线时改号）。

- **新表**：`knowledge.asset`（图片素材只记内容哈希、类型与大小，文件按哈希存在附件卷；检查约束：图片必有哈希、不带网址，链接素材必有网址、不带哈希；匹配词与适用意图用 `text[]`）、`knowledge.link_whitelist`（域名一律小写的检查约束）、`ticket.template`（乐观锁 `version`，冲突走 G7）。
- **适用范围两列**：三张表都是 `platform`（null 为全部渠道）加 `store_ids uuid[]`（空数组为全部店铺），不用 jsonb、不另建关联表——一条配置的适用店铺随条目整体读写，取出后用 core 的 `scopeCovers` 判。
- **加列**：`channel.outbound.content`（jsonb，回复内容：正文、插入的素材 id 与链接，按 contracts `replyContentSchema`；第 21、22 张接着用）、`channel.outbound.inline_images`（jsonb，发出时内联图片的哈希、类型与 cid，发信任务（含失败重试）照它从附件卷取图）、`channel.store.signature`（选填，留空不接签名）。
- **素材图片的读接口** `GET /api/knowledge/assets/{id}/image` 要登录，按哈希从附件卷读文件，不经数据库传字节。
