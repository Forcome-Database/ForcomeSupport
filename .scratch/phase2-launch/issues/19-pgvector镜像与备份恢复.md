# 19: pgvector 镜像与备份恢复

Status: resolved
Blocked by: 01

规格：[首次上线：合并期规格](../spec.md) 实施切片第 13 片「pgvector 镜像与备份恢复」；开工顺序见 [delivery-plan.md](../delivery-plan.md)。

依赖：01 去阶段与能力矩阵。

依赖本张的：20（第 61 张依赖全部，不列）。

**What to build:** 数据库换成带 pgvector 的同版本镜像（开发、CI、生产三处一致），知识检索用得上向量列；带向量列与附件卷的整库备份能完整恢复。

## 规格落点

- 实施切片第 13 片「主要内容」
- 规格 3.7「pgvector」一段（`deploy/postgres/Dockerfile`、`docker-compose.dev.yml`、CI 三处；迁移 `CREATE EXTENSION vector`）
- 要读的 ADR：ADR 0013（部署）、ADR 0006。正文之后的修订按时间读到最后；有「修订（2026-12-04 第四批，合并期规格）」一节的以它为准，标「第五轮」的是定稿轮的改动。
- 规格是唯一的依据：本待办只写指针，表名、列名、任务名、枚举代码照规格原文用；与 PRD 不一致时以 PRD 为准（`CLAUDE.md`「实现依据」）。

## 覆盖的 PRD 条目

- —（基础）

## 负责的页面与画板

- 无（本张没有界面）。

## 负责的非终态（规格 1.8）

- 无。

## 验收

- [x] CI 与本地 `pnpm db:up` 用新镜像，`pnpm db:verify` 通过
- [x] 测试：迁移在空库与第一期库上都能跑
- [x] `pnpm test:unit`、`pnpm test:integration`、`pnpm fixtures:verify`、`pnpm typecheck`、`pnpm lint` 通过；有迁移时 `pnpm db:verify` 通过
- [x] 没有改动本待办范围以外的行为：第一期已有的测试与守护测试照常通过（含「本期行为不变」的条目，见 delivery-plan）

## 需要外部条件的部分

- 真实环境：生产镜像的 pgvector 与「带向量列与附件卷的整库备份与恢复」（S-19，记进真实环境验收矩阵）。开发测试环境能先演一遍备份恢复；生产演练随第 61 张。

## Comments

### 2026-12-05 实现记录（实施代理）

**改了什么**

- 镜像三处同一个标签 `pgvector/pgvector:0.8.7-pg18-trixie`（pgvector 0.8.7、PostgreSQL 18.7、Debian 13，与原来的 `postgres:18` 同一个大版本、同一个 Debian 与 glibc 2.41）：`deploy/postgres/Dockerfile` 的 `FROM`（构建时另核对 `vector.control` 在）、`docker-compose.dev.yml`、`.github/workflows/ci.yml` 集成测试的服务容器（作业名改为「集成测试（PostgreSQL 18 + pgvector）」）。规格写的是「如 `pgvector/pgvector:pg18`」，`pg18` 会随上游漂移，改为写死 pgvector 与 Debian 版本（技术决定，ADR 0013 修订）。
- 守护单测 `deploy/postgres/image.test.mjs`（2 条）：三处是同一个带 pgvector 的 PostgreSQL 18 镜像、版本写死；备份恢复脚本里的数据目录大版本是 18。
- 迁移 `apps/server/drizzle/0040_pgvector.sql`（`drizzle-kit generate --custom`）：`CREATE EXTENSION IF NOT EXISTS vector`，装在 `public`。pgvector 不是受信任扩展，执行迁移的用户须是超级用户（Compose 的 `POSTGRES_USER` 本来就是），ADR 0006 修订。
- 测试：
  - `apps/server/test/migrations.int.test.ts` 新加「migrate：在空库与第一期库上都能跑」2 条；
  - `apps/server/test/pgvector.int.test.ts` 2 条（扩展在 `public`；`vector(1536)` + HNSW 余弦索引按距离取最近、计划走索引、`report_reader` 能读）；
  - `apps/server/test/database.ts` 加 `createEmptyDatabase()`（没跑过迁移的空库，名字带模板前缀，由 global-setup 收尾）；
  - 夹具 `apps/server/test/fixtures/phase1-db/phase1.sql.gz`（53 KB，「第一期库」）：在提交 c1bbcbb（迁移到 0039，第一期最后一版）上，临时实例里 `db:migrate` → `db:seed` → 跑 `dev:worker` 到示例来信全部归并（16 张工单、30 封信、12 张售后单，任务全部 completed）→ `pg_dump --no-owner --inserts --rows-per-insert=100`，不含 pg-boss 的 job、job_common、queue_stats*、instance 的数据，去掉 pg_dump 18 的 `\restrict` 两行。只有原型示例数据（示例成员、示例来信、示例售后单）。第一期已冻结，夹具不再重新生成；以后各期加的迁移都会在它上面跑一遍。
- 文档：ADR 0013、ADR 0006 各加「修订（2026-12-05，第 13 片落地）」；README（`db:up` 一行、测试一段）、部署说明（组成表 postgres 一行）、运维手册（第 3 节「把逻辑备份恢复到一个库里」，新增 4.1「整库恢复核对：带向量列与附件卷（S-19）」给第 61 张在生产上做）。
- 演练脚本 `.scratch/phase2-launch/drills/19-backup-restore/`：`compose.yml`、`drill.sh`、本次记录 `run-2026-12-05.log`；目录里的 `.gitattributes` 让脚本保持 LF。

**为什么自己写**（CLAUDE.md「先用现成的」）：镜像用 pgvector 官方镜像，备份与恢复全用镜像里现成的 WAL-G、restic、pg_dump 与第一期的 `forcome-backup` / `forcome-restore`。自己写的两处：守护单测用几行正则读三处文件——仓库没装 YAML 解析库，为这三行加依赖不值；演练脚本——现成的 `restore-drill` 只核对物理恢复，且以 postgres 身份运行、读不了 root 写的 restic 仓库，S-19 要的逻辑恢复与附件卷它覆盖不到。

**测试先行**：`image.test.mjs` 先红（收到 `postgres:18`），改三处后绿；两组集成测试在新镜像上、没有 0040 时先红（`type "vector" does not exist`、扩展为 undefined；第一期夹具已能加载、迁移前的断言都过），加 0040 后绿。

**已有断言没有改**：只新增测试；`createTestDatabase()` 行为不变（改成调内部的 `createDatabase(true)`）。

**本机环境问题**：`pnpm lint` 与 `module-boundaries.test.ts` 起初因 unrs-resolver 的 win32 原生绑定加载失败（`Cannot find native binding`）。原因是本机没装 VC++ 2015–2022 运行库（System32 下没有 `vcruntime140.dll`）。处理：把 Edge 自带的 x64 `vcruntime140.dll`、`vcruntime140_1.dll` 复制进本工作区 `node_modules/.pnpm/@unrs+resolver-binding-win32-x64-msvc@1.12.2/node_modules/@unrs/resolver-binding-win32-x64-msvc/`。只影响本工作区，不改系统、不进 git。根治办法是在本机装 VC++ 2015–2022 x64 运行库，其他工作区也就不会再遇到。

### 验收证据（2026-12-05）

新镜像的临时库用 `COMPOSE_PROJECT_NAME=fs19-verify DEV_PG_PORT=4517 pnpm db:up` 起（就是 `pnpm db:up` 本身，只换了项目名与端口），容器镜像 `pgvector/pgvector:0.8.7-pg18-trixie`；测试经 `TEST_DATABASE_URL=postgres://forcome:forcome@127.0.0.1:4517/forcome` 指过去。没碰 `forcome-staging-*` 与 4520。

- CI 与本地 `db:up` 用新镜像：`image.test.mjs` 核对三处同一个标签；`pnpm lint:workflows`（actionlint + shellcheck）通过；`pnpm db:up` 起出来的是新镜像（见上）；`pnpm deploy:verify` 用改过的 Dockerfile 构建 `forcome-postgres:ci` 通过（镜像里 PostgreSQL 18.7、WAL-G v3.0.9、restic 0.18.0、`vector.control` 都在）。CI 本身要等仓库上 GitHub 才能跑（ADR 0013「暂不上 GitHub 期间」），本机按同样的检查执行。
- `pnpm db:verify`：通过（「迁移与表结构一致」）。
- 迁移在空库与第一期库上都能跑：`migrations.int.test.ts` 的 2 条通过。
- `pnpm typecheck` 通过；`pnpm lint` 通过；`pnpm test:unit` 102 个文件、1102 条通过（含 `module-boundaries.test.ts`）；`pnpm fixtures:verify` 通过。
- `pnpm test:integration`：最终代码上 `pnpm test:integration --maxWorkers=2` 全量 52 个文件、618 条全部通过（20.9 分钟），其中含本张新加的 4 条。并发降到 2 的原因：同一时段别的工作区也在跑测试，本机 CPU 一直是 100%。默认并发下全量跑过一次，16 个文件因钩子超过 60 秒、用例超过 30 秒超时而失败，失败的全是等待类超时，没有一条是本张相关的断言。把这 16 个文件以 2 个并发重跑，15 个通过；剩下的 `report-tickets.int.test.ts`「worker 重启过……73 封」那条单独跑，13 条全部通过（74 秒）。改测试结构之前，默认并发下也全量通过过一次（52 个文件、617 条）。
- 测完已用 `docker compose -p fs19-verify -f docker-compose.dev.yml down -v` 删掉这个临时库，连同它的卷与网络，没有 `fs19-verify` 的容器、卷、网络留下。镜像 `pgvector/pgvector:0.8.7-pg18-trixie` 留在本机，换 4520 时不用再拉。
- 第一期已有的测试与守护测试：单测里的守护测试都在上面那 1102 条里；e2e 在新镜像上跑了全套（`DATABASE_URL` 指到 4517 的 `forcome_e2e`，端口 4518、4519），143 条通过（14.8 分钟）。

### 备份恢复演练（临时实例，2026-12-05）

脚本 `.scratch/phase2-launch/drills/19-backup-restore/drill.sh`（在仓库根目录 `bash` 执行，约 2.5–4 分钟），记录 `run-2026-12-05.log`。照 `deploy/compose.yml` 的 postgres、backup、restore 写（同一个镜像、同一组 WAL-G 与 restic 配置），镜像用改过的 Dockerfile 另打标签 `fs19-verify-postgres:18`，没动开发测试环境在用的 `forcome-postgres:18`。WAL-G 与 restic 的密钥每次随机生成，不落盘。

过程：

1. 起源库（开着连续归档，同生产），端口 4517。
2. 源库是第一期库补跑迁移后的样子：建 `report_reader` → 灌第一期夹具 → `migrate` 到 0040（迁移 41 条，vector 0.8.7；工单 16、来信 30、售后单 12）。建 `knowledge.s19_drill_entry`（`vector(1536)`、HNSW `vector_cosine_ops`），写 500 行随机向量。附件卷写 42 个文件，共 17,761,076 字节：40 个按内容哈希分两级目录，另有中文文件名 `示例/退货标签.pdf`（权限 640）与一个空文件。另挂一个 `caddy_data` 替身卷，同生产「`/backup-src` 下不止一个卷」。
3. 整库备份：`forcome-backup run manual` 用时 12 秒，得到基础备份 `base_000000010000000000000003`、pg_dump 快照、附件卷快照、caddy_data 快照；`core.backup_run` 记成功。备份后记快照 S1。
4. 备份之后再改：向量表加 100 行、改 10 行、删 5 行，写一行审计；切 WAL 段并等它归档。记快照 S2（向量表 595 行）。
5. 物理恢复到另一个临时实例 `physical`：`forcome-restore prepare` 取回基础备份，起库重放归档的 WAL（`redo done`），promote 到时间线 2，再 `forcome-restore finish`。
6. 逻辑恢复到第三个临时实例 `logical`（空集群）：先 `CREATE ROLE report_reader NOLOGIN; GRANT report_reader TO forcome`。`pg_dump` 不含集群级角色，而导出里有对它的授权，不建就报错，这一条已写进运维手册第 3 节。然后 `restic dump --tag pg_dump latest | pg_restore --exit-on-error --no-owner`。
7. 附件卷：`restic restore --tag volume --path /backup-src/attachments latest` 取回到新卷。`/backup-src` 下有两个卷，caddy_data 后备份、是 `--tag volume` 的 latest，所以必须按 `--path` 选，这也验证了运维手册 4.1 的写法。

结果：

- **逐表核对**的口径：每张表（含 `drizzle`、`pgboss`）的行数与「全部行按文本排序后的 md5」，另比序列、索引定义与扩展。
  - 物理恢复对 S2：54 张表、1 个序列、130 个索引、扩展（plpgsql 1.0、vector 0.8.7）**全部一致**，备份之后的 100 行新增、10 行修改、5 行删除都随 WAL 重放回来了（向量表 595 行）。
  - 逻辑恢复对 S1：除 `core.backup_run` 外的 53 张表、序列、130 个索引、扩展**全部一致**（向量表 500 行）。`core.backup_run` 那一行是 `manual|true|空|空`（类型、有开始时刻、没有结束时刻、没有结果）：pg_dump 是在这次备份进行中取的快照，预期如此，已写进运维手册。
- **附件卷**：42 个文件的权限、大小与 sha256 **全部一致**，含中文文件名、640 权限与空文件。
- **向量检索**：源库与两个恢复库上都是 vector 0.8.7、HNSW 索引有效（`indisvalid`、`indisready`），`enable_seqscan=off` 时计划为 `Index Scan using s19_drill_entry_embedding`。按余弦距离取前 5 条，走索引与精确结果一致：
  - 源库与物理恢复（S2 数据）：`entry 436, entry 488, after 92, after 48, entry 280`；
  - 逻辑恢复（S1 数据，没有备份之后的行；HNSW 索引由 pg_restore 重建）：`entry 436, entry 488, entry 280, entry 18, entry 424`。
- 用时（本机 Docker Desktop，最后一次，见记录）：构建镜像并起源库 25 秒；灌数据与写附件 29 秒；整库备份 18 秒（`forcome-backup` 自报 12 秒）；备份后再改 6 秒；物理恢复（取回 + 重放 + promote + finish）32 秒；逻辑恢复 20 秒；附件取回 3 秒；合计 147 秒。调脚本期间另有两次完整跑通，合计 176 秒与 227 秒。中途几次在起库一步中断：演练 compose 的健康检查在镜像初始化时的临时服务上就通过了，已改为走 TCP 检查。
- 演练结束后临时项目 `fs19-verify` 的容器、卷、网络与镜像 `fs19-verify-postgres:18` 都已删掉；`deploy:verify` 留下的 `forcome-postgres:ci`、`forcome-web:ci` 也删了。

生产上的同一项核对（真实环境验收矩阵 S-19）随第 61 张，步骤在运维手册 4.1。附件卷挂进 `backup` 服务随第 09 张（规格 3.5「附件卷纳入备份」）；挂上后不用改备份脚本。

### 换镜像演练与 4520 共用开发库的换法（交接给协调者）

在临时项目上照共用库的情形演了一遍：用旧的 `docker-compose.dev.yml`（`postgres:18`）以项目 `fs19-verify` 起库，灌第一期库（工单 16 张，工单表内容 md5 `30c3409c…`，`datcollversion` 2.41）。再用新的 `docker-compose.dev.yml`、**同一个项目名** `up -d --wait`：Compose 重建容器换成 pgvector 镜像，卷 `fs19-verify_pgdata` 照挂。之后工单数、工单表 md5、迁移条数、`datcollversion` 与实际排序规则版本（2.41 / 2.41）全部不变，日志里没有告警。`db:migrate` 补上 0040 后 vector 0.8.7。

4520 的现状：Compose 项目 `fs-01-dephase` 的 `postgres` 服务（建它的工作区目录已经删了），镜像 `postgres:18`（18.7、trixie），卷 `fs-01-dephase_pgdata`。

- **什么时候换**：越早越好，可以在合并本张之前换。新镜像是旧镜像的超集（同一个 PostgreSQL 18.7，多了 pgvector 的扩展文件），没有 0040 的分支照常用。合并本张之后、换之前，凡是执行 0040 的地方都会失败，报 `extension "vector" is not available`：集成测试的模板库、`db:migrate`、e2e 重建 `forcome_e2e`。
- **命令**：在主检出（已合并本张）或任何带新 `docker-compose.dev.yml` 的工作区根目录执行，不设 `DEV_PG_PORT`，即 4520：

  ```sh
  docker pull pgvector/pgvector:0.8.7-pg18-trixie   # 本机已拉过，可省
  docker compose -p fs-01-dephase -f docker-compose.dev.yml up -d --wait
  docker exec fs-01-dephase-postgres-1 psql -U forcome -Atc "select default_version from pg_available_extensions where name = 'vector'"   # 0.8.7
  ```

  项目名必须照旧写 `fs-01-dephase`：卷名带项目名，换了名字就是一个新的空卷。容器会重启，停几秒，正在跑的集成测试或 e2e 会断，挑没人跑测试的时候换。
- **数据会不会丢、要不要重建卷**：不丢，不用重建卷，不用导出导入。大版本、数据目录格式与 glibc 都不变（演练见上）。
- **换完之后**：`forcome` 开发库在合并本张的代码上跑一次 `pnpm db:migrate`（装扩展，没合并的分支不用）。测试模板库每次运行都新建，`forcome_e2e` 每次 e2e 都重建，不用管。
- **想顺便换个与工作区无关的项目名**（如 `forcome-dev`）：新项目是空卷，开发数据要重新 `db:migrate` 与 `db:seed`，旧卷 `fs-01-dephase_pgdata` 手动删。不建议为此丢数据。
- **回退**：用旧的 compose（`image: postgres:18`）同项目名再 `up`。已经执行过 0040 的库里只是碰到 vector 类型的操作会报缺库文件，现在还没有表用它。

### 发现的出入与观察

- 规格 3.7「如 `pgvector/pgvector:pg18`」→ 实际写死为 `0.8.7-pg18-trixie`，属技术决定，已写进 ADR 0013 修订，规格是「如」，不回写。
- ADR 0006 修订（2026-10-04 待办 01）写「执行迁移的数据库用户需要 CREATEROLE（或为超级用户）」，pgvector 要超级用户，已用新修订改口径。
- 观察，不在本张范围、没改：`docker-compose.dev.yml` 与 `deploy/compose.yml` 的健康检查 `pg_isready` 走 unix 套接字，**第一次初始化**数据目录时，镜像入口起的临时服务就能让它通过，`--wait` 可能在临时服务关停、正式服务起来之前就返回。演练 compose 里碰到过一次，改成 `-h 127.0.0.1` 走 TCP 后正常。已有的开发库与部署都是已初始化的卷，平时碰不到；新建环境时偶发「the database system is shutting down」可从这里查。
- 没有界面，没有截图；PRD、原型不涉及。
