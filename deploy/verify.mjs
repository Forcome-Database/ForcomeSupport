// 部署配置的静态检查（CI 的镜像作业与 pnpm ci:local 执行，ADR 0013 修订）：
// Compose 文件按两份模板（开发测试 deploy/.env.example、生产 deploy/.env.production.example）都能完整插值；
// 前端镜像（caddy + 静态文件）能构建；Caddyfile 与公网站点的 Caddyfile.portal 能通过 caddy validate；公网站点的白名单
// （deploy/portal-check.mjs，待办 36：起一个临时的公网站点、api 换成替身，非白名单路径一律 404）；PostgreSQL 镜像（WAL-G、
// restic、supercronic 与备份恢复脚本，待办 28）能构建。不起本项目的服务，不需要环境文件。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { composeEnvironment } from './lib/compose.mjs';
import { mustRun } from './lib/process.mjs';

process.chdir(path.resolve(import.meta.dirname, '..'));

for (const example of ['deploy/.env.example', 'deploy/.env.production.example']) {
  const env = composeEnvironment({
    processEnv: process.env,
    envFileVars: parseEnv(readFileSync(example, 'utf8')),
    release: 'ci',
    lockText: readFileSync('pnpm-lock.yaml', 'utf8'),
  });
  // 带上 profile portal：公网站点（默认不起）的服务定义也一并插值
  mustRun(
    'docker',
    [
      'compose',
      '-f',
      'deploy/compose.yml',
      '--env-file',
      example,
      '--profile',
      'portal',
      'config',
      '-q',
    ],
    { env },
  );
}
mustRun('docker', [
  'build',
  '-f',
  'deploy/web/Dockerfile',
  '--target',
  'web',
  '-t',
  'forcome-web:ci',
  '.',
]);
// Caddyfile 的变量照 compose.yml 给 web 服务的写法：SITE_DEFAULT_SNI 为 SITE_IP，没填 SITE_IP 时为 SITE_HOST。
// 两条路径都校验：只按内网域名访问，与另外按 IP 访问（SITE_IP，内部 CA 给这个 IP 签证书）
for (const siteVars of [
  ['SITE_HOST=ci.forcome.internal', 'SITE_DEFAULT_SNI=ci.forcome.internal'],
  ['SITE_HOST=ci.forcome.internal', 'SITE_IP=10.0.8.21', 'SITE_DEFAULT_SNI=10.0.8.21'],
]) {
  mustRun('docker', [
    'run',
    '--rm',
    ...siteVars.flatMap((v) => ['-e', v]),
    'forcome-web:ci',
    'caddy',
    'validate',
    '--config',
    '/etc/caddy/Caddyfile',
  ]);
}
// 公网站点（Compose 的 portal 服务）：变量照 compose.yml 给 portal 服务的写法
mustRun('docker', [
  'run',
  '--rm',
  '-e',
  'PORTAL_HOST=portal.ci.forcome.test',
  'forcome-web:ci',
  'caddy',
  'validate',
  '--config',
  '/etc/caddy/Caddyfile.portal',
]);
mustRun(process.execPath, ['deploy/portal-check.mjs', 'forcome-web:ci']);
// 镜像里构建时就执行 wal-g --version 与 restic version（下载的二进制核对过校验和）
mustRun('docker', ['build', '-f', 'deploy/postgres/Dockerfile', '-t', 'forcome-postgres:ci', '.']);
console.log(
  '部署配置检查通过：Compose 文件（开发测试与生产）、前端镜像、Caddyfile、公网站点的白名单、PostgreSQL 镜像',
);
