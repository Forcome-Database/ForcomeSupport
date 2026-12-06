#!/bin/bash
# 待办 19 的备份恢复演练（规格 3.7「pgvector」，S-19「带向量列与附件卷的整库备份与恢复」）。
# 在临时实例上做（Compose 项目 fs19-verify，源库 127.0.0.1:4517），不碰开发测试环境（forcome-staging-*）与共用开发库（4520）：
#   1. 用 deploy/postgres/Dockerfile 构建镜像（标签 fs19-verify-postgres:18），起源库（开着连续归档，同生产）；
#   2. 源库 = 第一期库（apps/server/test/fixtures/phase1-db）补跑迁移到最新（含 0040 CREATE EXTENSION vector），
#      再建一张带 vector(1536) 列与 HNSW 索引的表写 500 行；附件卷写 42 个文件（按内容哈希分目录、中文文件名、空文件），
#      其中按内容哈希存的 40 个照来信附件的存法（channel.attachment，合并期待办 09）各记一行附件记录；
#   3. 整库备份：备份服务执行 forcome-backup run manual（WAL-G 物理基础备份 → pg_dump 经 restic → 附件卷经 restic），记下快照 S1；
#   4. 备份之后再改：向量表加 100 行、改 10 行、删 5 行，写一行审计，切 WAL 段并等归档，记下快照 S2；
#   5. 物理恢复到另一个临时实例（physical）：forcome-restore prepare 取回基础备份，起库重放归档的 WAL 到最新、promote，
#      forcome-restore finish；与 S2 逐表核对（应当完全一致）；
#   6. 逻辑恢复到第三个临时实例（logical）：先建集群级角色 report_reader（pg_dump 不含角色），restic dump 出 pg_dump、pg_restore；
#      与 S1 逐表核对（core.backup_run 那一行例外：pg_dump 取快照时这次备份还没结束）；
#   7. 附件卷：restic restore（按 --path 选附件卷那份快照）到新卷，逐个文件核对大小、权限与 sha256；
#      两个恢复出来的库里每条附件记录（channel.attachment）的文件都在恢复出来的附件卷里，大小与 sha256 与记录对得上（待办 09）；
#   8. 两个恢复出来的库上：vector 扩展版本、HNSW 索引有效、按余弦距离取前 5 条走索引且与精确结果一致。
# 逐表核对 = 每张表（含 drizzle、pgboss）的行数与「全部行按文本排序后的 md5」，另比序列、索引定义与扩展。
# 结果写到 DRILL_OUT（默认临时目录）的 report.md；KEEP=1 时不删临时项目与卷。
# 在仓库根目录执行：bash .scratch/phase2-launch/drills/19-backup-restore/drill.sh
set -Eeuo pipefail
# Windows 的 Git Bash：容器里的路径（/backup-src 等）不能被改写成 Windows 路径；本机路径一律用 C:/… 的写法（pwd -W）。
# pnpm 要在没有这两个变量的环境里执行（见第 2 步的 migrate）
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

HERE=$(cd "$(dirname "$0")" && (pwd -W 2>/dev/null || pwd))
ROOT=$(cd "$HERE/../../../.." && (pwd -W 2>/dev/null || pwd))
OUT=${DRILL_OUT:-$(mktemp -d)}
mkdir -p "$OUT"
FIXTURE="$ROOT/apps/server/test/fixtures/phase1-db/phase1.sql.gz"
IMAGE=fs19-verify-postgres:18
WALG_LIBSODIUM_KEY=$(openssl rand -hex 32)
RESTIC_PASSWORD=$(openssl rand -hex 24)
export WALG_LIBSODIUM_KEY RESTIC_PASSWORD

dc() { docker compose -p fs19-verify -f "$HERE/compose.yml" --profile tools --profile targets "$@"; }
log() { printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$OUT/drill.log"; }
sql() {
  local svc=$1
  shift
  dc exec -T "$svc" psql -X -q -At -v ON_ERROR_STOP=1 -U forcome -d forcome "$@"
}
started=$(date +%s)
elapsed() { echo "$(($(date +%s) - $1)) 秒"; }

cleanup() {
  if [ "${KEEP:-0}" != 1 ]; then
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$IMAGE" >/dev/null 2>&1 || true
  fi
}
trap 'log "演练失败：第 $LINENO 行 $BASH_COMMAND"; cleanup' ERR

# 逐表核对用的快照：表的行数与内容 md5、序列、索引定义、扩展、向量检索的前 5 条
snapshot() {
  local svc=$1
  sql "$svc" <<'SQL'
SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(r::text, chr(10) ORDER BY r::text), %L)) FROM %I.%I r',
              'table ' || n.nspname || '.' || c.relname, '', n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('information_schema') AND n.nspname !~ '^pg_'
 ORDER BY n.nspname, c.relname
\gexec
SELECT 'sequence ' || schemaname || '.' || sequencename, coalesce(last_value::text, '—') FROM pg_sequences ORDER BY 1;
SELECT 'index ' || schemaname || '.' || indexname, md5(indexdef) FROM pg_indexes
 WHERE schemaname NOT IN ('information_schema') AND schemaname !~ '^pg_' ORDER BY 1;
SELECT 'extension ' || extname, extversion FROM pg_extension ORDER BY 1;
SQL
}

log "演练输出目录：$OUT"
dc down -v --remove-orphans >/dev/null 2>&1 || true

log "1. 构建镜像 $IMAGE（deploy/postgres/Dockerfile），起源库"
t=$(date +%s)
docker build -q -f "$ROOT/deploy/postgres/Dockerfile" -t "$IMAGE" "$ROOT" >/dev/null
dc up -d --wait postgres >/dev/null 2>&1
sql postgres -c "SELECT version()" | tee -a "$OUT/drill.log"
log "   用时 $(elapsed "$t")"

log "2. 源库：第一期库补跑迁移，建向量表，写附件卷"
t=$(date +%s)
# 第一期库的导出里有对 report_reader 的授权，角色是集群级的、不在导出里：新集群先建（同迁移 0001）
sql postgres -c "CREATE ROLE report_reader NOLOGIN; GRANT report_reader TO forcome"
gunzip -c "$FIXTURE" | sql postgres >/dev/null
(cd "$ROOT/apps/server" && env -u MSYS_NO_PATHCONV -u MSYS2_ARG_CONV_EXCL \
  DATABASE_URL=postgres://forcome:forcome@127.0.0.1:4517/forcome LOG_LEVEL=warn \
  pnpm exec tsx --env-file=dev.env src/migrate.ts) >>"$OUT/drill.log" 2>&1
sql postgres <<'SQL' | tee -a "$OUT/drill.log"
CREATE TABLE knowledge.s19_drill_entry (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  title text NOT NULL,
  embedding vector(1536) NOT NULL
);
CREATE INDEX s19_drill_entry_embedding ON knowledge.s19_drill_entry USING hnsw (embedding vector_cosine_ops);
SELECT setseed(0.19);
INSERT INTO knowledge.s19_drill_entry (title, embedding)
SELECT 'entry ' || i, (SELECT array_agg(random()::real) FROM generate_series(1, 1536) WHERE i > 0)::vector
  FROM generate_series(1, 500) i;
SELECT '迁移 ' || count(*) || ' 条，最后 ' || max(hash) FROM drizzle.__drizzle_migrations;
SELECT 'vector 扩展 ' || extversion FROM pg_extension WHERE extname = 'vector';
SELECT '向量表 ' || count(*) || ' 行，维数 ' || max(vector_dims(embedding)) FROM knowledge.s19_drill_entry;
SELECT '工单 ' || count(*) || ' 张，来信 ' || (SELECT count(*) FROM channel.message) || ' 封，售后单 '
       || (SELECT count(*) FROM aftersales.aftersales) || ' 张' FROM ticket.ticket;
SQL
dc run --rm --no-deps -T files sh -eu <<'SH' >"$OUT/attachments-source.txt"
cd /attachments
i=1
while [ $i -le 40 ]; do
  head -c $(( (i * 37 % 1000) * 1024 + i )) /dev/urandom > /tmp/f
  h=$(sha256sum /tmp/f | cut -c1-64)
  mkdir -p "${h%"${h#??}"}"
  mv /tmp/f "${h%"${h#??}"}/$h"
  i=$((i + 1))
done
mkdir -p 示例
head -c 4096 /dev/urandom > 示例/退货标签.pdf
: > 示例/空文件.txt
chmod 640 示例/退货标签.pdf
find . -type f -exec stat -c '%a %s %n' {} + | sort -k3 | while read -r mode size name; do
  echo "$mode $size $(sha256sum "$name" | cut -c1-64) $name"
done
SH
# 按内容哈希存的文件照来信附件的存法各记一行附件记录（相对路径「哈希前两位/哈希」，同 apps/server 的 attachmentStoragePath）
awk '$4 ~ /^\.\/[0-9a-f][0-9a-f]\/[0-9a-f]+$/ && length($3) == 64 {
  q = sprintf("%c", 39)
  print "INSERT INTO channel.attachment (content_hash, content_type, size, storage_path, created_at) VALUES (" \
    q $3 q ", " q "application/octet-stream" q ", " $2 ", " q substr($4, 3) q ", now());"
}' "$OUT/attachments-source.txt" | sql postgres
log "   附件卷 $(wc -l <"$OUT/attachments-source.txt") 个文件，$(awk '{s+=$2} END {print s}' "$OUT/attachments-source.txt") 字节；\
附件记录 $(sql postgres -c 'SELECT count(*) FROM channel.attachment') 条；用时 $(elapsed "$t")"

log "3. 整库备份（备份服务 forcome-backup run manual）"
t=$(date +%s)
dc run --rm --no-deps -T backup forcome-backup run manual 2>&1 | tee -a "$OUT/drill.log" | grep -E '▶|备份完成|错误' || true
sql postgres -c "SELECT kind, succeeded, detail FROM core.backup_run ORDER BY started_at DESC LIMIT 1" | tee -a "$OUT/drill.log"
snapshot postgres >"$OUT/S1-source-after-backup.txt"
log "   用时 $(elapsed "$t")"

log "4. 备份之后再改（向量表加 100 行、改 10 行、删 5 行，写一行审计），切 WAL 段并等归档"
t=$(date +%s)
sql postgres <<'SQL'
SELECT setseed(0.42);
INSERT INTO knowledge.s19_drill_entry (title, embedding)
SELECT 'after ' || i, (SELECT array_agg(random()::real) FROM generate_series(1, 1536) WHERE i > 0)::vector
  FROM generate_series(1, 100) i;
UPDATE knowledge.s19_drill_entry SET embedding = (SELECT array_agg(0.01::real * g) FROM generate_series(1, 1536) g)::vector,
       title = title || ' (改)' WHERE title IN (SELECT 'entry ' || g FROM generate_series(11, 20) g);
DELETE FROM knowledge.s19_drill_entry WHERE title IN ('entry 1', 'entry 2', 'entry 3', 'entry 4', 'entry 5');
INSERT INTO core.audit_log (occurred_at, actor_type, actor_name, source, action, object_type, object_id)
VALUES (now(), 'system', '系统', 'system', 'store.create', 'store', 's19-after-backup');
SQL
wal=$(sql postgres -c "SELECT pg_walfile_name(pg_switch_wal())")
for _ in $(seq 1 120); do
  done_wal=$(sql postgres -c "SELECT coalesce(last_archived_wal, '') FROM pg_stat_archiver")
  [[ "$done_wal" > "$wal" || "$done_wal" == "$wal" ]] && break
  sleep 1
done
log "   切到的 WAL 段 $wal，已归档到 $done_wal"
snapshot postgres >"$OUT/S2-source-final.txt"
log "   用时 $(elapsed "$t")"

log "5. 物理恢复到临时实例 physical：取回基础备份，重放 WAL 到最新，promote"
t=$(date +%s)
dc run --rm --no-deps -T restore forcome-restore prepare 2>&1 | tee -a "$OUT/drill.log" | grep -E 'RESTORE_|取回|错误' || true
dc up -d physical >/dev/null 2>&1
for _ in $(seq 1 600); do
  [ "$(dc exec -T physical psql -X -At -U forcome -d forcome -c 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ] && break
  sleep 1
done
dc exec -T physical forcome-restore finish 2>&1 | tee -a "$OUT/drill.log"
dc logs physical 2>&1 | grep -E 'redo done|selected new timeline|archive recovery complete|database system is ready' | tee -a "$OUT/drill.log" || true
snapshot physical >"$OUT/P-physical.txt"
log "   用时 $(elapsed "$t")"

log "6. 逻辑恢复到临时实例 logical：建角色 report_reader，restic dump 出 pg_dump，pg_restore"
t=$(date +%s)
dc up -d --wait logical >/dev/null 2>&1
sql logical -c "CREATE ROLE report_reader NOLOGIN; GRANT report_reader TO forcome"
dc run --rm --no-deps -T -e PGPASSWORD=forcome backup sh -euc \
  'restic dump --no-lock --tag pg_dump latest /forcome.dump | pg_restore --exit-on-error --no-owner -h logical -U forcome -d forcome' \
  2>&1 | tee -a "$OUT/drill.log"
snapshot logical >"$OUT/L-logical.txt"
log "   用时 $(elapsed "$t")"

log "7. 附件卷：restic restore 到新卷，逐个文件核对"
t=$(date +%s)
dc run --rm --no-deps -T files sh -eu <<'SH' >"$OUT/attachments-restored.txt"
# /backup-src 下不止一个卷（还有 caddy_data，按字母序后备份，是 --tag volume 的 latest）：按 --path 取附件卷那份
restic restore --no-lock --tag volume --path /backup-src/attachments latest --target /restored >/dev/null
cd /restored/backup-src/attachments
find . -type f -exec stat -c '%a %s %n' {} + | sort -k3 | while read -r mode size name; do
  echo "$mode $size $(sha256sum "$name" | cut -c1-64) $name"
done
SH
log "   用时 $(elapsed "$t")"

log "8. 向量检索：两个恢复出来的库与源库"
for svc in postgres physical logical; do
  {
    echo "== $svc"
    sql "$svc" <<'SQL'
SELECT 'vector ' || extversion FROM pg_extension WHERE extname = 'vector';
SELECT 'hnsw 索引有效 ' || bool_and(i.indisvalid AND i.indisready) FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 's19_drill_entry_embedding';
SET enable_seqscan = off;
EXPLAIN (COSTS OFF) SELECT title FROM knowledge.s19_drill_entry
 ORDER BY embedding <=> (SELECT array_fill(0.5::real, ARRAY[1536])::vector) LIMIT 5;
SELECT '前 5 条（索引）' || string_agg(title, ', ') FROM (SELECT title FROM knowledge.s19_drill_entry
 ORDER BY embedding <=> (SELECT array_fill(0.5::real, ARRAY[1536])::vector) LIMIT 5) a;
RESET enable_seqscan;
SET enable_indexscan = off;
SELECT '前 5 条（精确）' || string_agg(title, ', ') FROM (SELECT title FROM knowledge.s19_drill_entry
 ORDER BY embedding <=> (SELECT array_fill(0.5::real, ARRAY[1536])::vector) LIMIT 5) a;
SQL
  } >>"$OUT/vector-check.txt"
done

log "9. 核对"
compare() {
  local name=$1 expected=$2 actual=$3
  if diff -u "$expected" "$actual" >"$OUT/diff-$name.txt"; then
    log "   $name：$(grep -c '^table ' "$actual") 张表、$(grep -c '^sequence ' "$actual") 个序列、$(grep -c '^index ' "$actual") 个索引、扩展 $(grep '^extension ' "$actual" | cut -d'|' -f1,2 | tr '\n' ' ')全部一致"
  else
    log "   $name：有差异（$OUT/diff-$name.txt）："
    grep '^[-+][a-z]' "$OUT/diff-$name.txt" | tee -a "$OUT/drill.log"
  fi
}
compare physical "$OUT/S2-source-final.txt" "$OUT/P-physical.txt"
# 逻辑备份是这次备份进行中取的快照：core.backup_run 里这次备份那一行还没有结束时刻与结果，单独核对，其余逐表比
grep -v '^table core.backup_run|' "$OUT/S1-source-after-backup.txt" >"$OUT/S1-without-backup-run.txt"
grep -v '^table core.backup_run|' "$OUT/L-logical.txt" >"$OUT/L-without-backup-run.txt"
compare logical "$OUT/S1-without-backup-run.txt" "$OUT/L-without-backup-run.txt"
log "   logical 的 core.backup_run（pg_dump 取快照时这次备份还没结束，应为 manual|开始|空|空）：$(sql logical -c \
  "SELECT kind || '|' || (started_at IS NOT NULL) || '|' || coalesce(finished_at::text, '空') || '|' || coalesce(succeeded::text, '空') FROM core.backup_run")"
if diff -u "$OUT/attachments-source.txt" "$OUT/attachments-restored.txt" >"$OUT/diff-attachments.txt"; then
  log "   附件卷：$(wc -l <"$OUT/attachments-restored.txt") 个文件的权限、大小与 sha256 全部一致"
else
  log "   附件卷：有差异（$OUT/diff-attachments.txt）"
fi
# 附件记录与恢复出来的附件卷（待办 09）：恢复出来的库里每条 channel.attachment 的文件都在，大小与 sha256 与记录一致
awk '{print $2, $3, $4}' "$OUT/attachments-restored.txt" | sort >"$OUT/attachments-restored-files.txt"
for svc in physical logical; do
  sql "$svc" -F ' ' -c "SELECT size, content_hash, './' || storage_path FROM channel.attachment" |
    sort >"$OUT/attachment-rows-$svc.txt"
  rows=$(wc -l <"$OUT/attachment-rows-$svc.txt")
  comm -23 "$OUT/attachment-rows-$svc.txt" "$OUT/attachments-restored-files.txt" >"$OUT/attachment-missing-$svc.txt"
  if [ "$rows" -gt 0 ] && [ ! -s "$OUT/attachment-missing-$svc.txt" ]; then
    log "   附件记录（$svc）：channel.attachment $rows 条，文件都在恢复出来的附件卷里，大小与 sha256 与记录一致"
  else
    log "   附件记录（$svc）：$rows 条，对不上的（大小 哈希 路径）："
    tee -a "$OUT/drill.log" <"$OUT/attachment-missing-$svc.txt"
  fi
done
cat "$OUT/vector-check.txt" | tee -a "$OUT/drill.log"

log "合计用时 $(elapsed "$started")"
cleanup
if [ "${KEEP:-0}" = 1 ]; then
  log "保留了临时项目 fs19-verify 与镜像 $IMAGE（KEEP=1）；看完后 docker compose -p fs19-verify -f $HERE/compose.yml --profile tools --profile targets down -v"
else
  log "已删除临时项目 fs19-verify（容器与卷）与镜像 $IMAGE"
fi
