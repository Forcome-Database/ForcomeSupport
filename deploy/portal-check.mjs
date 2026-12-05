// 公网站点的白名单核对（待办 36，ADR 0003 修订（第 26 片落地）；pnpm deploy:verify 在构建 forcome-web:ci 之后执行）：
// 用前端镜像起一个公网站点（Caddyfile.portal），api 换成回显请求路径的替身，逐个请求 lib/portal-site.mjs 的探测清单——
// 白名单里的页面给 portal.html、三组接口原样转给 api，其余（主应用的页面与资源、内网接口、健康检查、接口文档、开发登录、
// 前缀相近与路径穿越）一律 404、到不了 api；再核对公网入口的脚本里只出现三组接口前缀、资源长期缓存、证书域名是公网子域名。
// 只起两个临时容器与一个临时网络，结束后删除；不需要环境文件。
//
//   node deploy/portal-check.mjs [镜像]   镜像默认 forcome-web:ci
import https from 'node:https';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  PORTAL_PROBES,
  portalBundleApiProblems,
  portalProbeProblems,
  UPSTREAM_MARK,
} from './lib/portal-site.mjs';
import { capture, mustRun, run } from './lib/process.mjs';

process.chdir(path.resolve(import.meta.dirname, '..'));

const image = process.argv[2] ?? 'forcome-web:ci';
const tag = `forcome-portal-check-${process.pid}`;
const network = tag;
const upstream = `${tag}-upstream`;
const site = `${tag}-site`;
const PORTAL_HOST = 'portal.forcome.test';
const ROOT_CERT = '/data/caddy/pki/authorities/local/root.crt';

/** 原样发出一个请求（路径不经规整），只信任站点自己的内部 CA */
function request(port, ca, requestPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port,
        servername: PORTAL_HOST,
        ca,
        path: requestPath,
        method: 'GET',
        headers: { host: PORTAL_HOST },
        agent: false,
        timeout: 10_000,
      },
      (response) => {
        const certificate = /** @type {import('node:tls').TLSSocket} */ (
          response.socket
        ).getPeerCertificate();
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: /** @type {Record<string, string | undefined>} */ (response.headers),
            body,
            certificate,
          }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error(`请求 ${requestPath} 超时`)));
    req.on('error', reject);
    req.end();
  });
}

function cleanup() {
  run('docker', ['rm', '-f', site, upstream], { stdio: 'ignore' });
  run('docker', ['network', 'rm', network], { stdio: 'ignore' });
}

async function main() {
  mustRun('docker', ['network', 'create', network], { stdio: 'ignore' });
  // api 的替身：回显收到的请求路径（{uri}，含查询串），由此核对转给 api 的路径没被改写、没穿越出三组前缀
  mustRun('docker', [
    'run',
    '-d',
    '--name',
    upstream,
    '--network',
    network,
    '--network-alias',
    'upstream',
    '--entrypoint',
    'sh',
    image,
    '-c',
    `printf ':3000 {\\n\\trespond "${UPSTREAM_MARK}{uri}" 200\\n}\\n' > /tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile --adapter caddyfile`,
  ]);
  // 公网站点：与 Compose 的 portal 服务同一份配置与命令，只是 API_UPSTREAM 指到替身
  mustRun('docker', [
    'run',
    '-d',
    '--name',
    site,
    '--network',
    network,
    '-e',
    `PORTAL_HOST=${PORTAL_HOST}`,
    '-e',
    'API_UPSTREAM=upstream:3000',
    '-p',
    '127.0.0.1::443',
    image,
    'caddy',
    'run',
    '--config',
    '/etc/caddy/Caddyfile.portal',
    '--adapter',
    'caddyfile',
  ]);
  const port = Number(capture('docker', ['port', site, '443/tcp']).split('\n')[0].split(':').pop());

  // 等 caddy 生成内部 CA 并签好证书
  let ca = null;
  let first = null;
  for (let attempt = 1; attempt <= 30 && !first; attempt += 1) {
    try {
      ca ??= capture('docker', ['exec', site, 'cat', ROOT_CERT]);
      first = await request(port, ca, '/');
    } catch {
      await sleep(1_000);
    }
  }
  if (!first) {
    run('docker', ['logs', site]);
    throw new Error('公网站点没有起来（30 秒内握手不成功）');
  }

  const problems = [];
  const names = first.certificate?.subjectaltname ?? '';
  if (!names.includes(`DNS:${PORTAL_HOST}`)) {
    problems.push(`证书域名应为 ${PORTAL_HOST}，实际 ${names || '（无）'}`);
  }
  if (first.headers.server) problems.push(`响应头不应带 Server（实际 ${first.headers.server}）`);

  for (const probe of PORTAL_PROBES) {
    const response = await request(port, ca, probe.path);
    const found = portalProbeProblems(probe, response);
    problems.push(...found);
    const result =
      probe.expect === 'blocked'
        ? `${response.status}`
        : response.body.startsWith(UPSTREAM_MARK)
          ? `→ api ${response.body.slice(UPSTREAM_MARK.length).trim()}`
          : `${response.status} portal.html`;
    console.log(`${found.length === 0 ? '✓' : '✗'} ${probe.path.padEnd(48)} ${result}`);
  }

  // 静态资源：公网入口的资源经站点可取、长期缓存；脚本里只出现三组接口前缀。主应用的资源在镜像里，但站点不给
  const portalAssets = capture('docker', ['exec', site, 'ls', '/srv/portal-assets']).split('\n');
  const mainAssets = capture('docker', ['exec', site, 'ls', '/srv/assets']).split('\n');
  if (!portalAssets.some((file) => file.endsWith('.js'))) {
    problems.push('镜像里没有公网入口的脚本（/srv/portal-assets/*.js）');
  }
  for (const file of portalAssets) {
    const response = await request(port, ca, `/portal-assets/${file}`);
    if (response.status !== 200)
      problems.push(`/portal-assets/${file}：应为 200，实际 ${response.status}`);
    if (!(response.headers['cache-control'] ?? '').includes('immutable')) {
      problems.push(`/portal-assets/${file}：应长期缓存（immutable）`);
    }
    if (file.endsWith('.js')) problems.push(...portalBundleApiProblems(file, response.body));
  }
  for (const file of mainAssets.slice(0, 3)) {
    const response = await request(port, ca, `/assets/${file}`);
    if (response.status !== 404)
      problems.push(`/assets/${file}（主应用的资源）：应为 404，实际 ${response.status}`);
  }
  console.log(
    `公网入口的资源 ${portalAssets.length} 个可取；主应用的资源（抽查 ${Math.min(3, mainAssets.length)} 个）不给`,
  );

  if (problems.length > 0) {
    throw new Error(`公网站点的白名单核对不通过：\n${problems.join('\n')}`);
  }
  console.log(
    `公网站点的白名单核对通过：${PORTAL_PROBES.length} 个路径，放行的给 portal.html 或原样转给 api，其余 404`,
  );
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  cleanup();
}
