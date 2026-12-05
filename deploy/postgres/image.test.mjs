import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * 数据库镜像三处一致（规格 3.7「pgvector」，S-19；待办 19）：生产与开发测试的自建镜像（deploy/postgres/Dockerfile 的 FROM）、
 * 本机开发库（docker-compose.dev.yml）、CI 集成测试的服务容器（.github/workflows/ci.yml）用同一个带 pgvector 的 PostgreSQL 18 镜像。
 * 标签写死 pgvector 版本与 Debian 版本（与 postgres:18 同为 trixie，glibc 一致，排序规则不会因换镜像而变），不用会漂移的 pg18。
 */
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

const PGVECTOR_PG18 = /^pgvector\/pgvector:\d+\.\d+\.\d+-pg18-trixie$/;

/** Dockerfile 的基础镜像（只有一个 FROM） */
function dockerfileBase() {
  const froms = [...read('deploy/postgres/Dockerfile').matchAll(/^FROM\s+(\S+)/gm)].map(
    (m) => m[1],
  );
  expect(froms).toHaveLength(1);
  return froms[0];
}

/** YAML 里某个服务块（按缩进截到下一个同级键）的 image */
function serviceImage(file, service) {
  const lines = read(file).split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `${service}:`);
  expect(start, `${file} 里没有服务 ${service}`).toBeGreaterThanOrEqual(0);
  const indent = lines[start].search(/\S/);
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (line.search(/\S/) <= indent) break;
    const image = line.match(/^\s+image:\s*['"]?([^'"\s]+)/);
    if (image) return image[1];
  }
  throw new Error(`${file} 的服务 ${service} 没有 image`);
}

describe('数据库镜像（S-19）', () => {
  it('开发、CI、生产三处用同一个带 pgvector 的 PostgreSQL 18 镜像，版本写死', () => {
    const images = {
      production: dockerfileBase(),
      dev: serviceImage('docker-compose.dev.yml', 'postgres'),
      ci: serviceImage('.github/workflows/ci.yml', 'postgres'),
    };
    expect(images.production).toMatch(PGVECTOR_PG18);
    expect(images).toEqual({
      production: images.production,
      dev: images.production,
      ci: images.production,
    });
  });

  it('备份与恢复脚本的数据目录与镜像的大版本一致（PostgreSQL 18）', () => {
    for (const script of ['forcome-backup', 'forcome-restore', 'forcome-restore-drill']) {
      const dirs = read(`deploy/postgres/bin/${script}`).match(/\/var\/lib\/postgresql\/\d+\//g);
      expect(new Set(dirs), script).toEqual(new Set(['/var/lib/postgresql/18/']));
    }
  });
});
