/** 测试用 PostgreSQL 的管理连接；默认是本机 docker-compose.dev.yml 起的库 */
export const TEST_ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://forcome:forcome@127.0.0.1:4520/forcome';

/**
 * 同一实例上另一个库的连接串。测试库用完就删，提交时不等落盘（synchronous_commit = off）：
 * 可见性与约束照常，只是省掉每次提交的一次刷盘——几个测试进程同时跑时，磁盘排队比查询本身还慢
 */
export function databaseUrl(database: string): string {
  const url = new URL(TEST_ADMIN_URL);
  url.pathname = `/${database}`;
  url.searchParams.set('options', '-c synchronous_commit=off');
  return url.toString();
}
