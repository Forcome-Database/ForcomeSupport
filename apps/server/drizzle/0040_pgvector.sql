-- pgvector（规格 3.7「pgvector」，S-19；待办 19）：知识条目的 embedding vector(1536)（第 14 片知识库，待办 20）要用。
-- 数据库镜像带 pgvector（deploy/postgres/Dockerfile、docker-compose.dev.yml、CI 服务容器三处同一个标签）。
-- 扩展装在 public：类型 vector 与运算符按默认 search_path 解析，drizzle 生成的列写成不带 schema 的 vector(1536)；
-- 用法权限 PostgreSQL 默认授予 PUBLIC，report_reader 也能读向量列。
-- pgvector 不是受信任扩展（vector.control 没有 trusted），CREATE EXTENSION 要超级用户：执行迁移的用户是镜像的
-- POSTGRES_USER（超级用户）；生产库若改用非超级用户执行迁移，须由运维先以超级用户在本库建好扩展，这里 IF NOT EXISTS 即跳过（ADR 0006 修订）。
CREATE EXTENSION IF NOT EXISTS vector;
