# 19: pgvector 镜像与备份恢复

Status: ready-for-agent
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

- [ ] CI 与本地 `pnpm db:up` 用新镜像，`pnpm db:verify` 通过
- [ ] 测试：迁移在空库与第一期库上都能跑
- [ ] `pnpm test:unit`、`pnpm test:integration`、`pnpm fixtures:verify`、`pnpm typecheck`、`pnpm lint` 通过；有迁移时 `pnpm db:verify` 通过
- [ ] 没有改动本待办范围以外的行为：第一期已有的测试与守护测试照常通过（含「本期行为不变」的条目，见 delivery-plan）

## 需要外部条件的部分

- 真实环境：生产镜像的 pgvector 与「带向量列与附件卷的整库备份与恢复」（S-19，记进真实环境验收矩阵）。开发测试环境能先演一遍备份恢复；生产演练随第 61 张。

## Comments
